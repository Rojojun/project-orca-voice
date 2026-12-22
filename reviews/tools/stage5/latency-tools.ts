// 실제 whisper-server, 실제 Claude, 실제 Orca(읽기만). 앱은 가짜: 재생 시작 지연 START, 녹음 도착 300ms. 소리와 마이크, 설치된 앱을 쓰지 않는다.
import { spawn } from "node:child_process"; import { mkdirSync, writeFileSync, copyFileSync, statSync, readFileSync } from "node:fs"; import { loadavg } from "node:os";
const D = process.env.DAEMON!, dir = process.cwd() + "/lat-" + Date.now(); mkdirSync(dir); const START = Number(process.env.START ?? 60); const sleep = (n: number) => new Promise((r) => setTimeout(r, n));
writeFileSync(dir + "/c.json", JSON.stringify({ dataDir: dir + "/data" }));
const ch = spawn(process.execPath, [D + "/src/main.ts"], { env: { HOME: process.env.HOME, USER: process.env.USER, LOGNAME: process.env.LOGNAME, TMPDIR: process.env.TMPDIR, PATH: "/usr/bin:/bin:/usr/sbin:/sbin", ORCA_VOICE_CONFIG: dir + "/c.json" }, stdio: ["pipe", "pipe", "pipe"] });
let err = ""; ch.stderr.on("data", (d) => (err += d)); const send = (m: any) => ch.stdin.write(JSON.stringify(m) + "\n");
let ready = false, hud = "", heard = "", up = 0, plays: { at: number; text: string }[] = [], buf = "";
ch.stdout.on("data", (d) => { const l = (buf + d).split("\n"); buf = l.pop()!; for (const x of l.filter(Boolean)) on(JSON.parse(x)); });
function on(m: any) {
  if (m.t === "ready") ready = true; if (m.t === "hud") { hud = m.state; if (m.state === "thinking" && m.text) heard ||= m.text; }
  if (m.t === "apple_stt") setTimeout(() => send({ t: "apple_stt", reqId: m.reqId, ok: false, error: "x" }), 250);
  if (m.t === "play" || m.t === "play_audio") setTimeout(() => { const at = Date.now(); plays.push({ at: at - up, text: m.text ?? m.wav }); send({ t: "play_started", id: m.id, at }); const ms = plays.length > 1 ? 40 : (m.text ?? "").length * 126; setTimeout(() => send({ t: "play_ended", id: m.id, at: Date.now(), outcome: "done" }), ms); }, START);
  if (m.t === "activate") console.log("!! activate"); if (m.t === "error") console.log("오류", m.message);
}
const until = async (f: () => any, ms: number) => { for (const e = Date.now() + ms; Date.now() < e; await sleep(10)) if (f()) return true; return false; };
send({ t: "hello", proto: 1, appVersion: "x", mic: "granted" }); await until(() => ready, 30000); await sleep(1500);
const F: number[] = [], S: number[] = [];
for (const [i, w] of process.argv.slice(2).entries()) {
  const ms = ((statSync(w).size - 44) / 32000) * 1000, rec = `${dir}/r${i}.wav`; copyFileSync(w, rec); plays = []; heard = ""; hud = "";
  send({ t: "key", down: true, at: Date.now() }); await sleep(ms); up = Date.now(); send({ t: "key", down: false, at: up }); await sleep(300); send({ t: "recorded", wav: rec, ms: Math.round(ms), peakRms: 0.2 });
  await until(() => hud === "idle", 40000); const f = plays[0]?.at ?? NaN, s = plays[1]?.at ?? NaN; F.push(f); S.push(s);
  const mt = readFileSync(dir + "/data/metrics.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((x) => x.at >= up); const tools = mt.filter((x) => x.ev === "tool_done").map((x) => `${x.name} ${x.ms}ms`);
  console.log(`${i + 1} 부하 ${loadavg()[0]!.toFixed(1)} | ${heard} | 첫 소리 ${f} | 다음 문장 ${s} (${s - f} 뒤) | ${tools.join(", ")} | 첫 문장: ${plays[0]?.text}`); await sleep(300);
}
const med = (a: number[]) => { const b = a.filter(Number.isFinite).sort((x, y) => x - y); return b.length % 2 ? b[(b.length - 1) / 2] : (b[b.length / 2 - 1]! + b[b.length / 2]!) / 2; };
console.log("첫 소리 중앙값", med(F), "| 다음 문장까지 더 걸린 시간 중앙값", med(S.map((s, i) => s - F[i]!)), "|", dir);
send({ t: "quit" }); await until(() => ch.exitCode !== null, 6000); console.log("데몬 종료", ch.exitCode, err.split("\n").slice(-4).join(" / ").slice(0, 300)); process.exit(0);
