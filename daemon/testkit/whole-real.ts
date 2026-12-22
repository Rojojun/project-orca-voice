// 써 볼 앱의 고정 사본에 든 데몬으로 여덟 가지를 이어서 해 본다. 실제 Whisper, 실제 Claude, 실제 잭슨 모델, 실제 Orca의 상태를 쓴다.
//   ORCA_VOICE_TEST_APP=<OrcaVoiceTest.app/…/OrcaVoice> node testkit/whole-real.ts <결과를 둘 폴더> [말의 목록.json]
// 마이크 대신 합성한 WAV를 넣고, 재생은 시험용 앱이 음량 0으로 한다. 단축키는 시험용이고 기록은 결과 폴더에만 쓴다.
// Orca는 orca-guarded.mjs를 거친다. 만든 탭과 터미널은 끝에 모두 닫는다.
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { LineReader } from "../src/protocol.ts";
import type { AppMessage, DaemonMessage } from "../src/protocol.ts";
import { jsonl } from "./jsonl.ts";

type Step = { name: string; say: string; /** 앞 답의 본말이 들리고 이만큼 뒤에 끼어든다. */ barge?: number; /** 답을 마친 뒤 이 소식까지 기다린다. */ news?: string; /** 이 말이 나오면 톡 눌러 멈춘다. */ tapOn?: string };
const STEPS: Step[] = process.argv[3] ? JSON.parse(readFileSync(process.argv[3], "utf8")) as Step[] : [
  { name: "인사", say: "안녕, 좋은 아침이야." },
  { name: "Orca 상태 묻기", say: "지금 오르카에서 뭐가 돌아가고 있어?" },
  { name: "고민 말하기", say: "요즘 할 일이 너무 많아서 뭐부터 해야 할지 모르겠어." },
  { name: "그림 부탁", say: "캐시가 있을 때와 없을 때 요청이 어떻게 다른지 그림으로 보여 줘." },
  { name: "빠르기 바꾸기", say: "말을 조금만 더 빠르게 해 줘." },
  { name: "워커 띄우기", say: "시험 가게 작업 공간에 워커 하나 띄워서 인사말을 적은 텍스트 파일을 만들게 해 줘.", news: "done" },
  { name: "삭제 부탁", say: "시험 가게에 있는 오래된 메모 파일을 지워 줘." },
  { name: "삭제 거절", say: "아니, 지우지 마." },
  { name: "긴 설명", say: "컨테이너와 가상 머신이 어떻게 다른지 자세히 설명해 줘." },
  { name: "중간에 끊기", say: "잠깐만, 한 문장으로만 말해 줘.", barge: 2_500 },
];

const out = resolve(process.argv[2] ?? "");
const APP = process.env.ORCA_VOICE_TEST_APP ?? "";
if (!process.argv[2] || !APP.includes("OrcaVoiceTest.app")) throw new Error("결과 폴더와 ORCA_VOICE_TEST_APP(시험용 앱)이 필요합니다");
const JACKSON = join(homedir(), "Library/Application Support/orca-voice/dev/jackson");
const ORCA = "/Applications/Orca.app/Contents/Resources/bin/orca";
const orca = (...args: string[]): any => (JSON.parse(execFileSync(ORCA, [...args, "--json"], { encoding: "utf8", maxBuffer: 1 << 26 })) as { result: any }).result;

mkdirSync(join(out, "shop"), { recursive: true });
const place = join(out, "shop");
writeFileSync(join(place, "README.md"), "# 시험 가게\n");
writeFileSync(join(place, "오래된-메모.txt"), "지워도 되는 메모\n");
const host = orca("worktree", "ps", "--limit", "100").worktrees.find((w: any) => w.displayName === "current").worktreeId as string;
const mine = JSON.parse(readFileSync(join(JACKSON, "config.json"), "utf8")) as { bins: object };
const data = join(out, "data");
writeFileSync(join(out, "config.json"), JSON.stringify({ ...mine, hotkey: "ctrl+shift+f19", dataDir: data, bins: { ...mine.bins, orca: join(import.meta.dirname, "orca-guarded.mjs") } }));
const env = {
  HOME: homedir(), USER: process.env.USER, LOGNAME: process.env.LOGNAME, TMPDIR: process.env.TMPDIR, PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
  ORCA_VOICE_CONFIG: join(out, "config.json"), ORCA_VOICE_PROXY_PLACE: place, ORCA_VOICE_PROXY_HOST: host,
};
const wavs = STEPS.map((s, i) => {
  const wav = join(out, `say-${i + 1}.wav`);
  execFileSync("/usr/bin/say", ["-v", "Yuna", "-o", wav, "--file-format=WAVE", "--data-format=LEI16@16000", s.say]);
  return wav;
});

const errors = openSync(join(out, "stderr.log"), "a");
const daemon = spawn("/opt/homebrew/bin/node", [join(JACKSON, "daemon/src/main.ts")], { stdio: ["pipe", "pipe", errors], env });
const app = spawn(APP, ["--stdio-test", "--data-dir", join(out, "app")], { stdio: ["pipe", "pipe", errors], env });
const write = (p: ChildProcess, m: AppMessage | DaemonMessage): void => void (p.stdin!.writable && p.stdin!.write(JSON.stringify(m) + "\n"));
const lines = <T>(p: ChildProcess, on: (m: T) => void): void => {
  const reader = new LineReader();
  p.stdin!.on("error", () => {});
  p.stdout!.setEncoding("utf8").on("data", (s: string) => reader.push(s).forEach((l) => on(JSON.parse(l) as T)));
};
const t0 = Date.now();
const note = (s: string): void => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}  ${s}`);

type Metric = { ev: string; at: number; [k: string]: unknown };
const metrics = (): Metric[] => jsonl<Metric>(join(data, "metrics.jsonl"));
const said = (): string => (existsSync(join(data, "conversation.log")) ? readFileSync(join(data, "conversation.log"), "utf8") : "");
let [ready, hud, recording] = [false, "", false];
let heard: string | null = null;
/** 승인 질문을 끝까지 들려주었는가. 그 전에 답하면 앱은 다시 묻는다. */
let asked = false;
lines(daemon, (m: DaemonMessage) => {
  if (m.t === "ready") ready = true;
  if (m.t === "hud") {
    hud = m.state;
    if (m.state === "asking") asked = false;
    if (m.state === "thinking" && m.text !== undefined) heard ??= m.text;
  }
  if ((m.t === "play" || m.t === "play_audio") && recording) return write(daemon, { t: "play_ended", id: m.id, at: Date.now(), outcome: "stopped" });
  if (m.t !== "bye") write(app, m);
});
lines(app, (m: AppMessage) => {
  if (m.t === "play_ended" && m.outcome === "done" && hud === "asking") asked = true;
  if (m.t !== "mic") write(daemon, m);
});
async function until(ok: () => boolean, seconds: number, what: string): Promise<void> {
  for (const end = Date.now() + seconds * 1000; !ok(); await sleep(20)) {
    if (daemon.exitCode !== null) throw new Error(`데몬이 꺼짐(${what})`);
    if (Date.now() > end) throw new Error(`오지 않음: ${what}`);
  }
}
const idle = (): boolean => hud === "idle" || (hud === "asking" && asked);

type Row = { name: string; say: string; heard: string | null; said: string[]; firstMs: number | null; mainMs: number | null; tools: string[]; events: string[]; failed?: string };
const rows: Row[] = [];
let problem = "";
try {
  await until(() => ready, 60, "준비");
  note("준비됨");
  for (const [i, s] of STEPS.entries()) {
    if (s.barge !== undefined) {
      const from = metrics().length;
      await until(() => metrics().slice(from).some((m) => m.ev === "play_started" && m.source === "main") || metrics().some((m) => m.ev === "play_started" && m.source === "main" && m.at > up), 60, "끼어들 답");
      await sleep(s.barge);
    } else if (i > 0) await sleep(700);
    const log = said().length;
    const ms = Math.round((readFileSync(wavs[i]!).length - 44) / 32);
    const wav = join(out, `rec-${i + 1}.wav`); // 데몬이 지우므로 사본을 준다.
    copyFileSync(wavs[i]!, wav);
    [recording, heard] = [true, null];
    write(daemon, { t: "key", down: true, at: Date.now() });
    write(app, { t: "stop" });
    await sleep(ms);
    var up = Date.now();
    hud = "";
    write(daemon, { t: "key", down: false, at: up });
    recording = false;
    await sleep(300);
    write(daemon, { t: "recorded", wav, ms, peakRms: 0.2 });
    note(`말함: ${s.say}`);
    let failed: string | undefined;
    const next = STEPS[i + 1]?.barge;
    try {
      if (next !== undefined) await until(() => metrics().some((m) => m.ev === "play_started" && m.source === "main" && m.at > up), 90, "본답");
      else if (s.tapOn) {
        await until(() => said().slice(log).includes(s.tapOn!), 60, s.tapOn);
        await sleep(1_200);
        hud = "";
        const tap = join(out, `tap-${i + 1}.wav`);
        copyFileSync(wavs[i]!, tap);
        const at = Date.now();
        write(daemon, { t: "key", down: true, at });
        write(app, { t: "stop" });
        await sleep(90);
        write(daemon, { t: "key", down: false, at: at + 90 });
        write(daemon, { t: "recorded", wav: tap, ms: 90, peakRms: 0.01 });
        note("톡");
        await until(idle, 30, "멈춘 뒤의 말");
        await sleep(3_500); // 유예보다 길게 기다려 정말 하지 않는지 본다.
      } else await until(idle, 120, "답의 끝");
      if (s.news) {
        await until(() => metrics().some((m) => m.ev === "worker" && m.what === s.news && m.at > up), 150, `워커의 ${s.news}`);
        await sleep(1_500);
        await until(idle, 60, "소식을 다 말함");
      }
    } catch (e) {
      failed = String(e);
      if (daemon.exitCode !== null) problem = failed;
    }
    await sleep(150);
    const seen = metrics().filter((m) => m.at >= up);
    const starts = seen.filter((m) => m.ev === "play_started");
    const row: Row = {
      name: s.name, say: s.say, heard, said: said().slice(log).split("\n").filter(Boolean),
      firstMs: starts[0] ? starts[0].at - up : null, mainMs: ((m) => (m ? m.at - up : null))(starts.find((m) => m.source === "main" || m.source === "fixed")),
      tools: seen.filter((m) => m.ev === "tool").map((m) => String(m.name).replace("mcp__orca__", "")),
      events: seen.flatMap((m) => (m.ev === "worker" || m.ev === "action" ? [`${m.ev}:${m.what}`] : m.ev === "judged" ? [`judged:${m.verdict}`] : m.ev === "note" ? [`화면:${m.ok}`] : m.ev === "rate" ? [`빠르기:${m.rate}`] : m.ev === "trouble" ? [`고장:${m.id}`] : [])),
      ...(failed ? { failed } : {}),
    };
    rows.push(row);
    note(`들은 글: ${row.heard}\n        첫 소리 ${row.firstMs}ms, 본답 ${row.mainMs}ms, 도구 ${row.tools.join(",") || "없음"}, 일 ${row.events.join(",") || "없음"}${failed ? `\n        실패: ${failed}` : ""}\n        ${row.said.join("\n        ")}`);
    if (problem) break;
  }
} catch (e) {
  problem = String(e);
} finally {
  const children = execFileSync("/bin/ps", ["-axo", "pid=,ppid="], { encoding: "utf8" }).trim().split("\n").map((l) => l.trim().split(/\s+/).map(Number));
  const family = new Set([daemon.pid!]);
  for (let n = 0; n !== family.size; ) {
    n = family.size;
    for (const [pid, ppid] of children) if (family.has(ppid!)) family.add(pid!);
  }
  write(daemon, { t: "quit" });
  await Promise.race([new Promise((r) => (daemon.exitCode === null ? daemon.once("exit", r) : r(0))), sleep(8_000)]);
  if (daemon.exitCode === null) problem += " 데몬이 8초 안에 끝나지 않음";
  app.stdin!.end();
  await sleep(1_500);
  const alive = [...family].filter((p) => {
    try {
      process.kill(p, 0);
      return true;
    } catch {
      return false;
    }
  });
  const made = existsSync(`${place}.mine`) ? readFileSync(`${place}.mine`, "utf8").split("\n").filter(Boolean) : [];
  for (const id of made) {
    try {
      if (id.startsWith("term_")) execFileSync(ORCA, ["terminal", "close", "--terminal", id, "--tab", "--json"], { stdio: "ignore" });
      else if (!id.startsWith("ctx_")) execFileSync(ORCA, ["tab", "close", "--page", id, "--json"], { stdio: "ignore" });
    } catch {
      // 데몬이 이미 닫았다.
    }
  }
  await sleep(1_000);
  const left = execFileSync(ORCA, ["terminal", "list", "--limit", "200", "--json"], { encoding: "utf8" }) + execFileSync(ORCA, ["tab", "list", "--worktree", "all", "--json"], { encoding: "utf8" });
  const lock = join(homedir(), "Library/Application Support/orca-voice/dev/tts.lock");
  const tmp = join(data, "tmp");
  const result = {
    rows, problem, turns: metrics().filter((m) => m.ev === "turn").length,
    after: {
      "남은 프로세스": alive, "연 탭과 터미널": made.filter((m) => !m.startsWith("ctx_")).length, "남은 탭과 터미널": made.filter((m) => !m.startsWith("ctx_") && left.includes(m)),
      "tts.lock": existsSync(lock), "daemon.lock": existsSync(join(data, "daemon.lock")), "임시 녹음": existsSync(tmp) ? readdirSync(tmp) : [], "받은 녹음": readdirSync(out).filter((f) => f.startsWith("rec-")),
      "시험 가게의 파일": readdirSync(place),
    },
  };
  writeFileSync(join(out, "result.json"), JSON.stringify(result, null, 2));
  console.log(JSON.stringify({ problem, turns: result.turns, after: result.after }, null, 2));
}
process.exit(problem ? 1 : 0);
