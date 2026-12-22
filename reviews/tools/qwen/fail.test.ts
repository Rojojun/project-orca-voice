// 엔진이 죽고, 멈추고, 느리고, 내렸다 올리다 실패할 때의 첫 소리와 침묵, 끼어들기를 잰다. 가짜 엔진과 가짜 Claude만 쓴다.
// 가짜 프로그램은 fix-fakes.py로 낱말을 바꾼 사본(fake-qwen2, fake-claude2)을 쓴다.
// 사본의 daemon/test/에 넣고 실행한다: node --test --test-name-pattern=<이름> test/eval-fail.test.ts
import assert from "node:assert/strict"; import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs"; import { join, resolve } from "node:path";
import { describe, test } from "node:test"; import { setTimeout as sleep } from "node:timers/promises"; import { DaemonRig, alive } from "../testkit/daemon.ts"; import { newDir } from "../testkit/stt/tools.ts";
const FAKE = resolve(import.meta.dirname, "../testkit/fake-qwen2.mjs");
const mk = (t: any, plan: object, o: any = {}, qwen: object = {}, filler = true) => {
  const root = newDir("ev"), model = join(root, "plan.json"), voices = join(root, "voices.json"); const set = (p: object) => writeFileSync(model, JSON.stringify({ audioMs: 800, ...p })); set(plan);
  writeFileSync(voices, JSON.stringify({ voices: [{ id: "jackson", name: "잭슨", ref: "j.wav", text: "기준" }] }));
  const x: any = new DaemonRig(t, { more: true, rate: true, heard: true, playMs: 700, ...o, config: { bins: { claude: resolve(import.meta.dirname, "../testkit/fake-claude2.mjs") }, tts: { engine: "qwen" }, qwen: { python: FAKE, model, voices, ...qwen }, filler: { enabled: filler } } });
  const pids = () => (existsSync(model + ".log") ? readFileSync(model + ".log", "utf8").trim().split("\n") : []).flatMap((l) => JSON.parse(l).start ?? []);
  const phrases = () => { try { return readdirSync(join(x.data, "phrases")).flatMap((d) => readdirSync(join(x.data, "phrases", d))).length; } catch { return 0; } };
  return { x, set, pids, phrases };
};
/** 뗀 뒤의 소리를 [시작, 끝, 출처]로 */
const line = (x: any, up: number) => { const m = x.metrics(), out: any[] = []; for (const e of m) if (e.ev === "play_started" && e.at >= up) { const z = m.find((q: any) => q.ev === "play_ended" && q.id === e.id && q.at >= e.at); out.push([e.at - up, z ? z.at - up : null, e.source, e.turnId]); } return out; };
const lastUp = (x: any) => x.metrics().filter((e: any) => e.ev === "key" && !e.down).at(-1).at;
const gaps = (l: any[], until: number) => { let q = 0, g = 0; for (const [a, z] of l) { g = Math.max(g, Math.min(a, until) - q); q = z ?? until; if (a > until) break; } return Math.max(g, until - q); };
const say = async (x: any, text: string) => { const from = x.sent.length; x.hears(text); x.press(); await sleep(300); x.release(); await x.until(() => x.idleSince(from), text); return line(x, lastUp(x)); };
const show = (n: string, l: any[]) => console.log(`## ${n}: ${l.map(([a, z, s]) => `${s} ${a}~${z}`).join(", ")}`);

describe("평가", { concurrency: 4 }, () => {
  test("적재가 멈춤", async (t) => { const { x } = mk(t, { hangLoad: true }, {}, {}, true); const t0 = Date.now(); x.send({ t: "hello", proto: 1, appVersion: "시험", mic: "granted", more: true, rate: true, heard: true }); x.hears("안녕하세요 설명 부탁해요"); await sleep(1000); x.press(); await sleep(300); x.release(); while (x.of("ready").length === 0 && Date.now() - t0 < 50000) await sleep(20); console.log("## 적재가 멈춤: ready까지", Date.now() - t0, "ms, 그 전에 한 말의 소리", JSON.stringify(line(x, 0)), "화면", x.huds().join(" / ")); show("적재가 멈춤 1", await say(x, "안녕하세요 설명 부탁해요")); show("적재가 멈춤 2", await say(x, "그다음 설명 부탁해요")); assert.ok(x.of("play").length >= 2); });
  test("적재 실패", async (t) => { const { x } = mk(t, { failStart: true }); await x.start(); show("적재 실패", await say(x, "안녕하세요 설명 부탁해요")); assert.ok(x.of("play").length >= 1); });
  test("도중에 답이 없음", async (t) => { const { x, phrases, pids } = mk(t, {}); await x.start(); await x.until(() => phrases() > 20, "문구"); await sleep(1500);
    x.hears("x"); const l = await say(x, "벽돌처럼 답하지 않는 조금 긴 문장을 하나 읽어 달라고 부탁하는 말"); show("합성이 멈춤", l); console.log("   소리를 기다리며 낸 말", x.sent.filter((m: any) => m.t === "play_audio" && /-w\d+$/.test(m.id)).length, "번(기록 metrics.jsonl에는 재생 시각이 남지 않음)"); show("그다음 말", await say(x, "그럼 다음은 뭐야")); console.log("   엔진을 띄운 횟수", pids().length); });
  test("죽음", async (t) => { const { x, pids } = mk(t, {}, {}, {}, false); await x.start(); show("합성 중 죽음", await say(x, "꽝 하고 알려 줘")); await sleep(1500); const p = pids().at(-1)!; process.kill(p, "SIGKILL"); show("쉬는 중에 죽음", await say(x, "하나만 알려 줘")); await sleep(1500); show("다시 뜬 뒤", await say(x, "둘을 알려 줘")); assert.equal(x.of("play_audio").length > 0, true); });
  test("느림", async (t) => { const { x } = mk(t, { partMs: 3500, speed: 0.3 }, {}, {}, false); await x.start(); show("느림 1", await say(x, "하나 알려 줘")); show("느림 2", await say(x, "둘 알려 줘")); show("느림 3", await say(x, "셋 알려 줘")); });
  test("내렸다 올리다 실패", async (t) => { const { x, set, pids } = mk(t, {}, {}, { idleUnloadMs: 400 }, false); await x.start(); await say(x, "처음 말"); await x.until(() => pids().every((p: number) => !alive(p)), "내리기"); set({ failStart: true }); show("올리다 실패", await say(x, "그다음 말")); set({}); await sleep(4000); show("회복", await say(x, "셋째 말")); console.log("   띄운 횟수", pids().length); });
  test("내렸다 올리는 데 오래 걸림", async (t) => { const { x, set, pids } = mk(t, {}, {}, { idleUnloadMs: 400 }, false); await x.start(); await say(x, "처음 말"); await x.until(() => pids().every((p: number) => !alive(p)), "내리기"); set({ loadMs: 20000 }); show("올리는 데 20초", await say(x, "그다음 말")); });
  test("본답이 15초", async (t) => { const { x, phrases } = mk(t, {}); await x.start(); await x.until(() => phrases() >= 40, "문구"); await sleep(1500); x.hears("멈춰 있어 줄래 설명은 천천히 해 줘"); x.press(); await sleep(300); x.release(); await sleep(14500); const l = line(x, lastUp(x)); show("본답이 오지 않는 15초", l); console.log("   가장 긴 침묵", gaps(l, 14000), "ms"); });
  test("연속 끼어들기", async (t) => { const { x, phrases } = mk(t, { partMs: 150 }); await x.start(); await x.until(() => phrases() > 20, "문구"); await sleep(1000); const bad: string[] = [];
    for (let i = 0; i < 6; i++) { x.hears(`길게 ${i}번 말해 줘 두 조각`); x.press(); await sleep(320); x.release(); await sleep([400, 1200, 200, 2500, 60, 900][i]!); }
    const from = x.sent.length; await x.until(() => x.idleSince(from), "끝"); let press = 0, done = new Set<string>();
    for (const e of x.metrics()) { if (e.ev === "key" && e.down) { press++; } if (e.ev === "play_started") { if (done.has(e.turnId)) bad.push(e.id); } if (e.ev === "key" && e.down) for (const q of x.metrics()) if (q.ev === "play_started" && q.at < e.at) done.add(q.turnId); }
    console.log("## 연속 끼어들기: 누름", press, "옛 소리", bad, "문제", x.problems, "남은 임시 파일", readdirSync(join(x.data, "tmp"))); assert.deepEqual(bad, []); assert.deepEqual(x.problems, []); });
});
