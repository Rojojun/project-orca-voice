// stage9b/timeline.ts에서 불만, 부정, 하소연만 남기고 새 문장 셋을 더한 것. 기다리는 동안 들리는 것의 시간표. 데몬은 진짜, 앱·Claude·합성·받아쓰기는 가짜, 저장한 말은 실제 잭슨의 소리 길이다. 소리는 내지 않는다.
//   D=<사본의 daemon> node timeline.ts <결과.json> [가짜|진짜]…   진짜: Haiku만 실제로 부른다.
// 사본의 testkit/fake-claude.mjs에 FAKE_PLAN, fake-whisper.mjs에 ms를 더한 뒤에 쓴다.
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
const D = process.env.D + "/", [out, ...want] = process.argv.slice(2);
const { DaemonRig } = await import(D + "testkit/daemon.ts"), { newDir } = await import(D + "testkit/stt/tools.ts");
const { ALL, fileName } = await import(D + "src/filler/phrases.ts"), { QwenEngine } = await import(D + "src/speech/qwen.ts");
const VOICE = readdirSync(D + "../vendor/phrases").find((n) => n.startsWith("jackson"))!, name = new Map(ALL.map((t: string) => [fileName(t), t]));
const ANSWER = "야간 요금 작업이 표를 잠가서 배포가 멈췄습니다. 지금은 옛 판이 그대로 돌고 있습니다. 다시 하려면 그 작업이 끝난 뒤가 좋습니다.";
const ask = "어젯밤 배포가 왜 멈췄는지 기록에서 찾아 줘.", w = (ms: number) => [...(ms ? [{ wait: ms }] : []), { text: ANSWER }];
type Case = { id: string; ask: string; plan: object[]; haiku: "가짜" | "진짜" | "없음" };
const tools = [{ wait: 1300 }, { text: "기록부터 보겠습니다. " }, { tool: "Grep", ms: 300 }, { wait: 3000 }, { tool: "Read", ms: 300 }, { wait: 4000 }, { text: ANSWER }];
const draw = [{ wait: 1500 }, { text: "메모리는 두 주 사이에 세 배로 늘었습니다. " }, { tool: "mcp__orca__show_html", ms: 12_000 }, { wait: 2500 }, { text: "두 번째 칸을 보시면 됩니다." }];
const CASES: Case[] = [
  ...[0, 3, 8, 15, 30, 70].map((s): Case => ({ id: `기다림 ${s}초`, ask, plan: w(s * 1000), haiku: "가짜" })),
  { id: "Haiku가 없을 때 15초", ask, plan: w(15_000), haiku: "없음" },
  { id: "w1 상태 부탁", ask: "워커들 지금 뭐 하고 있는지 좀 봐 줘.", plan: [{ wait: 900 }, { tool: "mcp__orca__list_state", ms: 200 }, { wait: 5000 }, { text: ANSWER }], haiku: "진짜" },
  { id: "w2 도구 둘", ask, plan: tools, haiku: "진짜" },
  { id: "w2 15초", ask, plan: w(15_000), haiku: "진짜" },
  { id: "w3 고민", ask: "테스트가 너무 느려서 요즘 좀 지치네.", plan: w(10_000), haiku: "진짜" },
  { id: "w4 고민", ask: "환불 로직을 새로 짜는 게 맞나 모르겠어.", plan: w(10_000), haiku: "진짜" },
  { id: "w5 불만", ask: "아니 그거 말고, 내가 그 얘기 한 적 없잖아.", plan: w(8000), haiku: "진짜" },
  { id: "w6 짧은 대답", ask: "응.", plan: w(6000), haiku: "진짜" },
  { id: "w7 부정", ask: "정산 폴더는 건드리지 마.", plan: w(8000), haiku: "진짜" },
  { id: "w8 그림", ask: "메모리 그래프 하나 그려 줘.", plan: draw, haiku: "진짜" },
  { id: "x1 불만", ask: "아까 답이 너무 길었어.", plan: w(10_000), haiku: "진짜" },
  { id: "x2 부정", ask: "그 파일은 열어 보지 마.", plan: w(10_000), haiku: "진짜" },
  { id: "x3 하소연", ask: "하루 종일 회의만 했더니 너무 피곤하다.", plan: w(10_000), haiku: "진짜" },
].filter((c) => /^(?:w[3-7]|x)/.test(c.id)).filter((c) => want.length === 0 || want.includes(c.haiku) || (c.haiku === "없음" && want.includes("가짜")));
const SAY = ["배포 기록을 살펴보고 있습니다.", "멈춘 곳을 찾고 있습니다.", "앞뒤 기록을 견주어 보는 중입니다.", "기록의 순서를 정리하고 있습니다.", "빠진 줄이 없는지 확인하고 있습니다."];

async function one(c: Case) {
  const after: (() => void)[] = [], dir = newDir("timeline"), [model, voices] = [join(dir, "plan.json"), join(dir, "voices.json")];
  writeFileSync(model, JSON.stringify({ audioMs: 2600, partMs: 350 }));
  writeFileSync(voices, JSON.stringify({ voices: [{ id: "v", name: "시험", ref: "a.wav", text: "기준 글" }] }));
  const store = join(dir, "data/phrases", new QwenEngine({ dir: join(dir, "x"), voices }).voiceKey); mkdirSync(store, { recursive: true });
  for (const f of readdirSync(join(D, "../vendor/phrases", VOICE))) if (f.endsWith(".wav")) copyFileSync(join(D, "../vendor/phrases", VOICE, f), join(store, f));
  const claude = join(dir, "claude"); // Haiku만 진짜로 보낸다.
  writeFileSync(claude, `#!/bin/sh\n${c.haiku === "진짜" ? `case "$*" in *haiku*) exec '${join(homedir(), ".local/bin/claude")}' "$@";; esac\n` : ""}exec '${process.execPath}' '${D}testkit/fake-claude.mjs' "$@"\n`); chmodSync(claude, 0o755);
  const apple = () => c.ask.replace(/[.,]/g, "");
  const x = new DaemonRig({ after: (f: () => void) => after.push(f) } as any, { dir, apple, realTime: true, heard: true, playMs: 1500, env: { FAKE_PLAN: JSON.stringify(c.plan), ...(c.haiku === "가짜" ? { FAKE_HAIKU: JSON.stringify({ ms: 800, say: SAY }) } : {}) }, config: { tts: { engine: "qwen", voice: "v" }, qwen: { python: D + "testkit/fake-qwen.mjs", model, voices }, bins: { claude, orca: D + "testkit/orca.ts" } } });
  const at: { at: number; m: any }[] = [], push = x.sent.push.bind(x.sent); x.sent.push = (m: any) => (at.push({ at: Date.now(), m }), push(m));
  try {
    await x.start(); await sleep(c.haiku === "진짜" ? 8000 : 1500);
    x.hears(c.ask, { ms: 900 }); const n = x.sent.length; x.press(); await sleep(300); x.release(); const up = Date.now();
    await x.until(() => x.idleSince(n), "답의 끝", 120_000); await sleep(100);
    const says: Record<string, string> = {}; for (const l of existsSync(`${model}.log`) ? readFileSync(`${model}.log`, "utf8").split("\n").filter(Boolean) : []) { const o = JSON.parse(l); if (o.t === "say") says[o.id] = o.text; }
    const wavs: Record<string, string> = {}; for (const { m } of at) if (m.t === "play_audio" && m.wav && !wavs[m.id]) wavs[m.id] = m.wav;
    const ms = x.metrics().filter((e: any) => e.at >= up - 5), text = (id: string) => { const b = basename(wavs[id] ?? ""); return b === "pulse.wav" ? "·" : (name.get(b) ?? says[/^qwen-\d+-(\d+)-/.exec(b)?.[1] ?? ""] ?? b); };
    const s = ms.filter((e: any) => e.ev === "play_started").map((e: any) => ({ from: e.at - up, to: (ms.find((f: any) => f.ev === "play_ended" && f.id === e.id)?.at ?? e.at) - up, source: e.source, text: text(e.id) }));
    const tick = at.find((a) => a.at >= up && a.m.t === "sound"); if (tick) s.unshift({ from: tick.at - up, to: tick.at - up + 80, source: "tick", text: "(신호음)" });
    return { ...c, plan: undefined, sounds: s, cue: ms.filter((e: any) => e.ev === "cue").map((e: any) => [e.cue, e.from, e.played]), from: ms.filter((e: any) => e.ev === "filler").map((e: any) => e.from), problems: x.problems };
  } catch (e) { return { ...c, error: String(e), sounds: [], stderr: x.stderr.slice(-400) }; } finally { x.child.kill("SIGTERM"); await sleep(1500); after.forEach((f) => f()); }
}
const results: any[] = []; let n = 0;
await Promise.all(Array.from({ length: 6 }, async () => { for (let i = n++; i < CASES.length; i = n++) results[i] = await one(CASES[i]!); }));
writeFileSync(out!, JSON.stringify(results, null, 1));
for (const r of results) {
  console.log(`\n## ${r.id} [Haiku ${r.haiku}] "${r.ask}"${r.error ? " 오류 " + r.error + r.stderr : ""}`); if (r.error) continue;
  const first = r.sounds.findIndex((s: any) => s.source === "main"), till = r.sounds.slice(0, first + 1), gaps = r.sounds.map((s: any, i: number) => s.from - (i ? Math.max(...r.sounds.slice(0, i).map((x: any) => x.to)) : 0));
  let dots = 0; const flush = () => { if (dots) console.log(`           · 진행음 ${dots}번`); dots = 0; };
  for (const [i, s] of r.sounds.entries()) { if (s.source === "pulse") { dots++; continue; } flush(); console.log(`  ${(s.from / 1000).toFixed(1).padStart(5)}~${(s.to / 1000).toFixed(1)}  [${s.source}] ${s.text}`); }
  const talk = till.filter((s: any) => s.source === "filler"), voice = r.sounds.filter((s: any) => s.source !== "pulse" && s.source !== "tick"), vg = voice.slice(1).map((s: any, i: number) => s.from - voice[i].to);
  console.log(`  가장 긴 침묵 ${Math.max(...gaps)}ms, 말과 말 사이 최대 ${Math.max(0, ...vg)}ms, 본답 전의 말 ${talk.length}번(되풀이 ${talk.length - new Set(talk.map((s: any) => s.text)).size}), 진행음 ${r.sounds.filter((s: any) => s.source === "pulse").length}번, 맞장구 ${JSON.stringify(r.cue)}, 채움 ${r.from}, 겹침 ${r.problems.length}`);
}
process.exit(0);
