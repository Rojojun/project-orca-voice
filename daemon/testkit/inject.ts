// 마이크 대신 WAV를 넣어 실제 데몬과 대화한다(scripts/inject.sh). 소리는 음량 0으로 재생한다.
//
// 이 프로그램이 앱과 데몬 사이에 선다. 재생과 Apple 인식은 설치된 앱을 --stdio-test로 띄워 맡기고,
// 단축키와 녹음 메시지는 여기서 만든다. 녹음의 길이만큼 "누르고" 있으므로 모델 적재 시간도 실제와 같이 흐른다.
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { loadConfig } from "../src/config.ts";
import { LineReader } from "../src/protocol.ts";
import type { AppMessage, DaemonMessage } from "../src/protocol.ts";
import { RATE, readWav } from "../src/stt/wav.ts";

const USAGE = `scripts/inject.sh [옵션] <wav> [<wav> …]
  WAV(16kHz 모노 16비트)를 차례로 말한다. 앞 답변이 끝나면 다음 것을 넣는다.
  @1500:<wav>     앞 답변이 들리기 시작하고 1500ms 뒤에 끼어든다.
옵션
  --cold          말하기 전마다 whisper-server를 내려 둔다.
  --tail <ms>     뗀 뒤 녹음이 도착할 때까지의 시간. 기본 300 (실제 앱에서 잰 값보다 크게 잡음)
  --out <폴더>    결과를 둘 폴더. 기본은 새 임시 폴더
  ORCA_VOICE_CONFIG가 있으면 그 설정을, 없으면 결과 폴더에 새로 만든 설정을 쓴다.`;

type Turn = { wav: string; bargeMs: number | null };
type Played = { id: string; text: string; /** 파일 앞의 들리지 않는 시간 */ leadMs?: number; startedAt?: number; endedAt?: number; outcome?: string };
type Result = { wav: string; keyUpAt: number; heard: string | null; played: Played[] };

const args = process.argv.slice(2);
const turns: Turn[] = [];
let cold = false;
let tailMs = 300;
let out = "";
while (args.length > 0) {
  const a = args.shift()!;
  if (a === "--cold") cold = true;
  else if (a === "--tail") tailMs = Number(args.shift());
  else if (a === "--out") out = resolve(args.shift() ?? "");
  else if (a.startsWith("-")) fail(USAGE);
  else {
    const m = /^@(\d+):(.+)$/.exec(a);
    turns.push({ wav: resolve(m?.[2] ?? a), bargeMs: m ? Number(m[1]) : null });
  }
}
if (turns.length === 0 || !Number.isFinite(tailMs)) fail(USAGE);
for (const t of turns) if (!existsSync(t.wav)) fail(`파일이 없습니다: ${t.wav}`);
const APP = process.env.ORCA_VOICE_TEST_APP ?? join(homedir(), "Library/Application Support/orca-voice/OrcaVoice.app/Contents/MacOS/OrcaVoice");
if (!existsSync(APP)) fail("앱이 없습니다. scripts/build-app.sh를 먼저 실행하세요.");

if (out === "") out = mkdtempSync(join(tmpdir(), "orca-voice-inject-"));
mkdirSync(out, { recursive: true });
let configFile = process.env.ORCA_VOICE_CONFIG;
if (!configFile) {
  configFile = join(out, "config.json");
  const idle = cold ? { stt: { whisper: { idleUnloadMs: 500 } } } : {};
  writeFileSync(configFile, JSON.stringify({ hotkey: "ctrl+shift+f19", dataDir: join(out, "data"), ...idle }, null, 2));
}
const config = loadConfig({ env: { ORCA_VOICE_CONFIG: configFile } });
// 시험 앱도 단축키를 등록한다. 사용자의 실제 단축키를 차지하지 않는 조합일 때만 띄운다.
if (config.hotkey !== "ctrl+shift+f19") fail(`시험 설정의 hotkey는 ctrl+shift+f19여야 합니다: ${configFile}`);

// ---- 앱과 데몬 ----

const main = resolve(import.meta.dirname, "../src/main.ts");
// 앱이 띄울 때와 같은 최소 환경. 터미널에만 있는 변수에 기대는 문제를 드러낸다.
const env = {
  HOME: homedir(), USER: process.env.USER, LOGNAME: process.env.LOGNAME, TMPDIR: process.env.TMPDIR,
  PATH: "/usr/bin:/bin:/usr/sbin:/sbin", ORCA_VOICE_CONFIG: configFile,
  ...Object.fromEntries(Object.entries(process.env).filter(([k]) => k.startsWith("ORCA_VOICE_FAKE_"))), // bins.orca를 가짜로 바꿨을 때 쓴다.
};
const errors = openSync(join(out, "stderr.log"), "a");
const daemon = spawn(config.bins.node, [main], { stdio: ["pipe", "pipe", errors], env });
const app = spawn(APP, ["--stdio-test", "--data-dir", join(out, "app")], { stdio: ["pipe", "pipe", errors], env });
const toDaemon = (m: AppMessage): void => write(daemon, m);
const toApp = (m: DaemonMessage): void => write(app, m);

let ready = false;
/** 앱이 재생하는 빠르기 */
let rate = 1;
let recording = false;
let hud = "";
let current: Result | null = null;
const results: Result[] = [];
const played = new Map<string, Played>();
const startedAt = Date.now();
const wavs = new Set<string>();
const problems: string[] = [];
let playing: string | null = null;

lines(daemon, (m: DaemonMessage) => {
  switch (m.t) {
    case "ready":
      ready = true;
      note("준비됨");
      break;
    case "hud":
      hud = m.state;
      if (m.state === "thinking" && m.text !== undefined && current && current.heard === null) {
        current.heard = m.text;
        note(`알아들은 말: ${m.text}`);
      }
      break;
    case "config":
    case "rate":
      if (m.rate !== undefined) rate = m.rate;
      break;
    case "play":
    case "play_audio":
      if (recording) {
        toDaemon({ t: "play_ended", id: m.id, at: Date.now(), outcome: "stopped" }); // 앱도 듣는 동안에는 재생하지 않는다.
        return;
      }
      if (m.t === "play") played.set(m.id, { id: m.id, text: m.text });
      else if (!played.has(m.id) && m.wav !== "") played.set(m.id, { id: m.id, text: m.wav, leadMs: leadMs(m.wav) }); // 이어지는 조각은 같은 소리다.
      break;
    case "error":
      note(`데몬 오류: ${m.message}`);
      if (m.fatal) problems.push(m.message);
      break;
  }
  if (m.t !== "bye") toApp(m);
});
lines(app, (m: AppMessage) => {
  if (m.t === "play_started" || m.t === "play_ended") {
    const p = played.get(m.id);
    if (p && m.t === "play_started") {
      if (playing !== null) problems.push(`소리가 겹침: ${playing}, ${m.id}`);
      if (recording) problems.push(`듣는 중에 재생: ${m.id}`);
      playing = m.id;
      p.startedAt = m.at;
      current?.played.push(p);
      note(`▶ ${p.text}`);
    } else if (p && m.t === "play_ended") {
      if (playing === m.id) playing = null;
      p.endedAt = m.at;
      p.outcome = m.outcome;
      if (m.outcome !== "done") note(`■ ${m.outcome}`);
    }
  }
  if (m.t !== "mic") toDaemon(m);
});
const gone = (name: string) => (code: number | null) => {
  if (!finishing) problems.push(`${name}이 먼저 끝남: ${code}`);
};
let finishing = false;
daemon.on("exit", gone("데몬"));
app.on("exit", gone("앱"));

// ---- 진행 ----

await until(() => ready, 60_000, "준비");
for (const [i, turn] of turns.entries()) {
  if (turn.bargeMs !== null && current) {
    const last = current as Result;
    await until(() => last.played.length > 0, 60_000, "끼어들 답변");
    await sleep(turn.bargeMs);
  } else if (cold) {
    await until(() => !whisperRunning(), 10_000, "whisper-server 내리기");
  } else if (i > 0) {
    await sleep(500);
  }
  await speak(turn.wav, i);
  if (turns[i + 1]?.bargeMs == null) await until(() => hud === "idle" && !recording, 180_000, "답변 끝");
}
finishing = true;
toDaemon({ t: "quit" });
await Promise.race([new Promise((r) => daemon.on("exit", r)), sleep(6_000)]);
if (daemon.exitCode === null) problems.push("데몬이 6초 안에 끝나지 않음");
app.stdin!.end();
await report();
process.exit(problems.length > 0 ? 1 : 0);

async function speak(source: string, i: number): Promise<void> {
  const ms = ((await readWav(source)).length / RATE) * 1000;
  const wav = join(out, `rec-${i + 1}.wav`); // 데몬이 인식한 뒤 지우므로 사본을 준다.
  copyFileSync(source, wav);
  wavs.add(wav);
  recording = true;
  note(`누름: ${basename(source)} (${(ms / 1000).toFixed(1)}초)`);
  toDaemon({ t: "key", down: true, at: Date.now() });
  toApp({ t: "stop" }); // 앱은 누르는 즉시 스스로 재생을 멈춘다.
  await sleep(ms);
  const keyUpAt = Date.now();
  current = { wav: source, keyUpAt, heard: null, played: [] };
  results.push(current);
  hud = "";
  toDaemon({ t: "key", down: false, at: keyUpAt });
  recording = false;
  await sleep(tailMs);
  toDaemon({ t: "recorded", wav, ms: Math.round(ms), peakRms: 0.2 });
}

/** 답변마다 재생된 문장을 같은 목소리로 다시 만들어 파일로 남긴다. 앱은 재생한 소리를 저장하지 않는다. */
async function report(): Promise<void> {
  console.log("\n결과");
  const metrics = join(config.dataDir, "metrics.jsonl");
  const seen = readFileSync(metrics, "utf8").trim().split("\n").map((l) => JSON.parse(l) as { ev: string; at: number; name?: string; tools?: string[] });
  for (const [i, r] of results.entries()) {
    const file = join(out, `answer-${i + 1}.wav`);
    const text = r.played.map((p) => p.text).join(" ");
    const files = r.played.some((p) => p.leadMs !== undefined); // 데몬이 만든 소리는 다시 만들지 않는다.
    if (text !== "" && !files) {
      execFileSync("/usr/bin/say", ["-v", "Yuna", "-o", file, "--data-format=LEI16@16000", "-f", "-"], { input: text });
    }
    const first = r.played[0]?.startedAt;
    console.log(`${i + 1}. 넣은 파일: ${r.wav}`);
    console.log(`   알아들은 말: ${r.heard ?? "(없음)"}`);
    const until = results[i + 1]?.keyUpAt ?? Infinity;
    const used = seen.filter((m) => m.ev === "tool" && m.at >= r.keyUpAt && m.at < until).map((m) => m.name!.replace("mcp__orca__", ""));
    console.log(`   부른 도구: ${used.join(", ") || "(없음)"}`);
    console.log(`   답: ${text || "(없음)"}`);
    console.log(`   뗀 뒤 첫 소리: ${first === undefined ? "(없음)" : `${first - r.keyUpAt}ms`}`);
    for (const p of r.played) {
      const at = `${p.startedAt! - r.keyUpAt}~${p.endedAt === undefined ? "?" : p.endedAt - r.keyUpAt}ms`;
      console.log(`     ${at} ${p.outcome ?? "끝을 모름"}: ${p.text}`);
    }
    if (text !== "" && !files) console.log(`   답의 음성 파일: ${file}`);
  }
  writeFileSync(join(out, "result.json"), JSON.stringify(results));
  console.log(`음성 Claude의 도구: ${seen.findLast((m) => m.ev === "session")?.tools?.join(", ") ?? "(모름)"}`);
  console.log(`재생 기록: ${metrics}`);
  for (const w of wavs) if (existsSync(w)) problems.push(`녹음이 남음: ${w}`);
  if (whisperRunning()) problems.push("whisper-server가 남음");
  console.log(problems.length === 0 ? "문제 없음" : `문제: ${problems.join(" / ")}`);
}

// ---- 도구 ----

/** 소리가 들리기 시작하는 곳. 가장 큰 소리의 3%를 넘는 첫 표본까지의 시간 */
function leadMs(wav: string): number {
  const b = readFileSync(wav);
  const n = (b.length - 44) >> 1;
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(b.readInt16LE(44 + i * 2)));
  let i = 0;
  while (i < n && Math.abs(b.readInt16LE(44 + i * 2)) <= peak * 0.03) i++;
  return Math.round(((i / b.readUInt32LE(24)) * 1000) / rate);
}

function whisperRunning(): boolean {
  const ps = execFileSync("/bin/ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 1 << 26 })
    .split("\n").map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l)).filter((m) => m !== null);
  const shells = new Set(ps.filter((m) => Number(m[2]) === daemon.pid).map((m) => m[1]));
  return ps.some((m) => shells.has(m[2]!) && m[3]!.startsWith(config.stt.whisper.server));
}

function write(p: ChildProcess, m: AppMessage | DaemonMessage): void {
  if (p.stdin!.writable) p.stdin!.write(JSON.stringify(m) + "\n");
}

function lines<T>(p: ChildProcess, on: (m: T) => void): void {
  const reader = new LineReader();
  p.stdin!.on("error", () => {});
  p.stdout!.setEncoding("utf8").on("data", (s: string) => reader.push(s).forEach((l) => on(JSON.parse(l) as T)));
}

async function until(done: () => boolean, ms: number, what: string): Promise<void> {
  for (const end = Date.now() + ms; !done(); await sleep(20)) {
    if (problems.length > 0 || Date.now() > end) {
      daemon.kill();
      app.kill();
      fail(`${what}: ${problems.join(" / ") || "시간 초과"}\n기록: ${out}`);
    }
  }
}

function note(text: string): void {
  console.log(`${((Date.now() - startedAt) / 1000).toFixed(2).padStart(7)}  ${text}`);
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
