// 말(WAV)로 실제 워커를 띄우고, 질문에 답하고, 끝났다는 소식을 듣는다. 실제 인식, 실제 Claude, 실제 Orca를 쓰고 소리는 내지 않는다.
//   node testkit/voice-worker-real.ts [말한 글의 목록.json]
// 앱은 띄우지 않는다. 시험용 폴더는 Orca에 등록하지 않고 orca-proxy.mjs가 작업 공간처럼 보이게 한다. 만든 터미널은 모두 닫는다.
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { DEFAULTS } from "../src/config.ts";
import { LineReader } from "../src/protocol.ts";
import type { DaemonMessage } from "../src/protocol.ts";

type Step = { say: string } | { wait: string; seconds: number };
const steps: Step[] = process.argv[2] ? JSON.parse(readFileSync(process.argv[2], "utf8")) as Step[] : [
  { say: "시험 가게 작업 공간에 워커 하나 띄워서 인사말 파일을 만들게 해 줘. 존댓말로 쓸지 반말로 쓸지는 만들기 전에 나한테 물어보라고 해." },
  { wait: "question", seconds: 60 },
  { say: "존댓말로 써 달라고 해." },
  { wait: "done", seconds: 60 },
];
const root = realpathSync(mkdtempSync(join(tmpdir(), "orca-voice-say-")));
const place = join(root, "shop");
mkdirSync(place);
writeFileSync(join(place, "README.md"), "# 시험 가게\n");
const orca = DEFAULTS.bins.orca;
const list = JSON.parse(execFileSync(orca, ["worktree", "ps", "--limit", "100", "--json"], { encoding: "utf8" })) as { result: { worktrees: { worktreeId: string; displayName: string }[] } };
const host = list.result.worktrees.find((w) => w.displayName === "current")!.worktreeId;
const vendor = resolve(import.meta.dirname, "../../vendor");
writeFileSync(join(root, "config.json"), JSON.stringify({
  dataDir: join(root, "data"), bins: { orca: resolve(import.meta.dirname, "orca-proxy.mjs") },
  stt: { whisper: { server: join(vendor, "whisper.cpp/build/bin/whisper-server"), model: join(vendor, "models/ggml-large-v3-turbo-q5_0.bin") } },
}));
const env = { HOME: homedir(), USER: process.env.USER, LOGNAME: process.env.LOGNAME, TMPDIR: process.env.TMPDIR, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", ORCA_VOICE_CONFIG: join(root, "config.json"), ORCA_VOICE_PROXY_PLACE: place, ORCA_VOICE_PROXY_HOST: host };
const daemon = spawn(process.execPath, [resolve(import.meta.dirname, "../src/main.ts")], { env, stdio: ["pipe", "pipe", "pipe"] });
const log = (s: string): void => console.log(`[${(performance.now() / 1000).toFixed(1)}] ${s}`);
const send = (m: object): void => void daemon.stdin.write(JSON.stringify(m) + "\n");
daemon.stderr.setEncoding("utf8").on("data", (s: string) => log(`데몬 기록: ${s.trim()}`));
let [ready, idle, recording] = [false, true, false];
const reader = new LineReader();
daemon.stdout.setEncoding("utf8").on("data", (s: string) => {
  for (const l of reader.push(s)) {
    const m = JSON.parse(l) as DaemonMessage;
    if (m.t === "ready") ready = true;
    if (m.t === "hud") idle = m.state === "idle";
    if (m.t === "hud" && m.state === "thinking" && m.text) log(`알아들은 말: ${m.text}`);
    if (m.t === "apple_stt") send({ t: "apple_stt", reqId: m.reqId, ok: false, error: "없음" });
    if (m.t === "play") {
      if (!recording) log(`▶ ${m.text}`);
      send({ t: "play_started", id: m.id, at: Date.now() });
      setTimeout(() => send({ t: "play_ended", id: m.id, at: Date.now(), outcome: recording ? "stopped" : "done" }), 300);
    }
  }
});
const until = async (ok: () => boolean, seconds: number, what: string): Promise<void> => {
  for (const end = performance.now() + seconds * 1000; !ok(); await sleep(50)) if (performance.now() > end) throw new Error(`오지 않음: ${what}`);
};
const seen = (what: string): number => (existsSync(join(root, "data/metrics.jsonl")) ? readFileSync(join(root, "data/metrics.jsonl"), "utf8").split("\n").filter((l) => l.includes(`"ev":"worker"`) && l.includes(`"what":"${what}"`)).length : 0);
const waited = new Map<string, number>();
try {
  send({ t: "hello", proto: 1, appVersion: "시험", mic: "granted" });
  await until(() => ready, 60, "준비");
  log("준비됨");
  for (const [i, s] of steps.entries()) {
    if ("wait" in s) {
      const n = (waited.get(s.wait) ?? 0) + 1;
      waited.set(s.wait, n);
      await until(() => seen(s.wait) >= n, s.seconds, s.wait);
      log(`(${s.wait})`);
      await sleep(500);
      await until(() => idle, 60, "소식을 말함");
      continue;
    }
    const wav = join(root, `say-${i}.wav`);
    execFileSync("/usr/bin/say", ["-v", "Yuna", "-o", wav, "--file-format=WAVE", "--data-format=LEI16@16000", s.say]);
    const ms = Math.round((readFileSync(wav).length - 44) / 32);
    copyFileSync(wav, `${wav}.copy`); // 데몬이 녹음을 지운다.
    [recording, idle] = [true, false];
    send({ t: "key", down: true, at: Date.now() });
    await sleep(Math.min(ms, 1_500));
    send({ t: "key", down: false, at: Date.now() });
    recording = false;
    send({ t: "recorded", wav, ms, peakRms: 0.2 });
    log(`말함: ${s.say}`);
    await until(() => idle, 90, "답");
  }
} catch (e) {
  log(String(e));
} finally {
  send({ t: "quit" });
  await Promise.race([new Promise((r) => daemon.once("exit", r)), sleep(6_000)]);
  if (daemon.exitCode === null) daemon.kill("SIGKILL");
  const mine = existsSync(`${place}.terminals`) ? readFileSync(`${place}.terminals`, "utf8").split("\n").filter(Boolean) : [];
  for (const h of mine) {
    try {
      execFileSync(orca, ["terminal", "close", "--terminal", h, "--tab", "--json"], { stdio: "ignore" });
    } catch {
      // 데몬이 이미 닫았다.
    }
  }
  await sleep(2_000);
  const left = execFileSync(orca, ["terminal", "list", "--limit", "200", "--json"], { encoding: "utf8" });
  log(`만든 터미널 ${mine.length}개, 남은 것 ${mine.filter((h) => left.includes(h)).length}개`);
  const metrics = readFileSync(join(root, "data/metrics.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as Record<string, unknown>);
  log(`일어난 일: ${metrics.flatMap((m) => (m.ev === "worker" ? [`${m.what}${m.ms ? ` ${m.ms}ms` : ""}`] : m.ev === "tool" ? [String(m.name).replace("mcp__orca__", "")] : m.ev === "held" ? [`승인 대기 ${m.name}`] : [])).join(" → ")}`);
  log(`Claude에게 보낸 메시지: ${metrics.filter((m) => m.ev === "turn").length}번`);
  for (const f of readdirSync(place)) if (f !== ".claude") log(`파일 ${f}: ${JSON.stringify(readFileSync(join(place, f), "utf8").slice(0, 200))}`);
  log(`결과 폴더: ${root}`);
}
process.exit(0);
