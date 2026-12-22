// Qwen 엔진과 조각 재생. 합성 프로세스는 가짜다(testkit/fake-qwen.mjs).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Player } from "../src/speech/player.ts";
import { SpeechQueue } from "../src/speech/queue.ts";
import { QwenEngine } from "../src/speech/qwen.ts";
import type { QwenOptions } from "../src/speech/qwen.ts";
import { quietPoint } from "../src/speech/quiet.ts";
import type { PlayEvent, TtsResult } from "../src/speech/types.ts";
import { DaemonRig, alive } from "../testkit/daemon.ts";
import { jsonl } from "../testkit/jsonl.ts";
import { newDir } from "../testkit/stt/tools.ts";

const FAKE = resolve(import.meta.dirname, "../testkit/fake-qwen.mjs");
const never = new AbortController().signal;

/** 기준 음성은 가짜 프로세스가 읽지 않는다. */
function voiceList(dir: string): string {
  const file = join(dir, "voices.json");
  const one = (id: string, name: string): object => ({ id, name, ref: `${id}.wav`, text: "기준 글" });
  writeFileSync(file, JSON.stringify({ voices: [one("friendly_m", "친근한 남성"), one("calm_f", "차분한 여성")] }));
  return file;
}

function setup(t: TestContext, plan: object = {}, more: Partial<QwenOptions> = {}) {
  const root = newDir("qwen");
  const model = join(root, "plan.json");
  writeFileSync(model, JSON.stringify(plan));
  const dir = join(root, "wav");
  const log: string[] = [];
  const engine = new QwenEngine({ dir, python: FAKE, model, voices: voiceList(root), log: (l) => log.push(l), restartMs: 20, ...more });
  t.after(() => engine.dispose());
  const lines = (): Record<string, unknown>[] => jsonl(`${model}.log`);
  return { engine, dir, log, lines, starts: () => lines().flatMap((l) => (typeof l.start === "number" ? [l.start] : [])), files: () => readdirSync(dir) };
}

async function until(ok: () => boolean, what: string): Promise<void> {
  for (const end = performance.now() + 5_000; !ok(); await sleep(5)) assert.ok(performance.now() < end, `오지 않음: ${what}`);
}

describe("Qwen 엔진", { concurrency: 6 }, () => {
  test("한 번 띄워 계속 쓰고, 문장을 조각으로 이어 준다", async (t) => {
    const x = setup(t);
    await x.engine.prepare();
    const a = await x.engine.synthesize("두 조각이에요.", never);
    assert.ok(a.ok);
    const b = await a.next;
    assert.ok(b?.ok);
    assert.equal(await b.next, null);
    assert.ok((await x.engine.synthesize("하나예요.", never)).ok);
    assert.equal(x.starts().length, 1);
    assert.equal(x.lines()[0]!.voice, "friendly_m", "정하지 않으면 목록의 첫 목소리");
  });

  test("목소리를 바꾸면 모델을 다시 올리지 않고 다음 문장부터 쓴다", async (t) => {
    const x = setup(t, {}, { voice: "calm_f" });
    await x.engine.synthesize("하나", never);
    const key = x.engine.voiceKey;
    assert.equal(x.engine.setVoice("friendly_m"), true);
    assert.equal(x.engine.setVoice("없는 목소리"), false);
    await x.engine.synthesize("둘", never);
    assert.deepEqual(x.lines().filter((l) => l.t === "say").map((l) => l.voice), ["calm_f", "friendly_m"]);
    assert.equal(x.starts().length, 1);
    assert.notEqual(x.engine.voiceKey, key, "저장한 맞장구가 섞이지 않는다");
    const y = setup(t, {}, { voice: "Yuna" });
    assert.equal(y.engine.voice, "friendly_m");
    assert.match(y.log.join(), /Yuna/);
    const z = setup(t, {}, { voices: "/없음/voices.json" });
    assert.deepEqual([z.engine.voice, z.engine.voices, z.engine.voiceKey], ["", [], "none"]);
  });

  test("합성 중에 취소하면 바로 끝나고, 다음 문장은 정상이며, 늦은 소리는 지운다", async (t) => {
    const x = setup(t, { partMs: 200 });
    await x.engine.prepare();
    const abort = new AbortController();
    const old = x.engine.synthesize("옛 문장이에요.", abort.signal);
    await sleep(50);
    const at = performance.now();
    abort.abort();
    assert.deepEqual(await old, { ok: false, reason: "aborted" });
    assert.ok(performance.now() - at < 30);
    const r = await x.engine.synthesize("새 문장이에요.", never);
    assert.ok(r.ok);
    assert.deepEqual(x.files(), [r.wav.split("/").at(-1)]);
  });

  test("빠르게 재생할수록 여유가 줄어들므로 더 모은 뒤 시작한다", async (t) => {
    const x = setup(t, { speed: 2 });
    const lead = async (rate: number): Promise<unknown> => {
      x.engine.rate = rate;
      await x.engine.synthesize("말이에요.", never, true);
      return x.lines().findLast((l) => l.t === "say")!.lead;
    };
    assert.deepEqual([await lead(1), await lead(1.15), await lead(1.6)], [240, 276, 960]);
  });

  test("문장마다 길이의 상한을 준다", async (t) => {
    const x = setup(t);
    await x.engine.synthesize("열 글자쯤 되는 말.", never);
    const say = x.lines().find((l) => l.t === "say")!;
    assert.ok((say.max as number) > 60 && (say.max as number) < 120, String(say.max)); // 프레임 하나가 80ms다.
  });

  test("도중에 죽으면 그 문장은 실패하고, 다시 띄운 뒤에는 정상이다", async (t) => {
    const x = setup(t);
    await x.engine.prepare();
    const r = await x.engine.synthesize("죽어", never);
    assert.partialDeepStrictEqual(r, { ok: false, reason: "engine_error" });
    assert.equal((await x.engine.synthesize("바로 다음", never)).ok, false, "다시 준비될 때까지 기다리게 하지 않는다");
    await until(() => x.log.filter((l) => l.startsWith("Qwen 준비됨")).length === 2, "다시 준비");
    assert.ok((await x.engine.synthesize("정상", never)).ok);
    assert.equal(x.starts().length, 2);
  });

  test("답하지 않으면 시간 초과로 끝내고 프로세스를 바꾼다", async (t) => {
    const x = setup(t, {}, { stallMs: 100, hungMs: 100 });
    await x.engine.prepare();
    assert.partialDeepStrictEqual(await x.engine.synthesize("먹통", never), { ok: false, reason: "timeout" });
    await until(() => x.starts().length === 2 && !alive(x.starts()[0]!), "프로세스 교체");
  });

  test("소리가 늦으면 글의 길이와 상관없이 그 문장만 포기하고, 답이 있으면 프로세스를 바꾸지 않는다", async (t) => {
    let now = 0;
    const x = setup(t, { partMs: 400 }, { stallMs: 100, hungMs: 200, now: () => now });
    await x.engine.prepare();
    const at = performance.now();
    const all = await Promise.all(["아주 긴 문장입니다. ".repeat(20), "뒤에 기다리던 문장", "그 뒤의 문장"].map((s) => x.engine.synthesize(s, never)));
    assert.ok(performance.now() - at < 250, "뒤의 문장도 함께 넘긴다");
    for (const r of all) assert.partialDeepStrictEqual(r, { ok: false, reason: "timeout" });
    const next = performance.now();
    assert.equal((await x.engine.synthesize("바로 다음", never)).ok, false);
    assert.ok(performance.now() - next < 50, "느린 동안에는 기다리게 하지 않는다");
    await sleep(500);
    assert.equal(x.starts().length, 1);
    assert.ok(alive(x.starts()[0]!));
    now = 30_001;
    writeFileSync(join(x.dir, "../plan.json"), "{}");
  });

  test("처음 쓰는 목소리를 데우는 시간은 한도에 넣지 않고, 너무 길면 그 문장만 포기한다", async (t) => {
    const x = setup(t, { warmMs: 300 }, { stallMs: 100, hungMs: 100 });
    await x.engine.prepare();
    x.engine.setVoice("calm_f");
    assert.ok((await x.engine.synthesize("새 목소리", never)).ok);
    const y = setup(t, { warmMs: 500 }, { stallMs: 100, hungMs: 100, loadWaitMs: 200 });
    await y.engine.prepare();
    y.engine.setVoice("calm_f");
    const at = performance.now();
    assert.partialDeepStrictEqual(await y.engine.synthesize("성급한 말", never), { ok: false, reason: "timeout" });
    assert.ok(performance.now() - at < 350);
    await until(() => y.log.some((l) => l.startsWith("새 목소리를 데웠습니다")), "데우기");
    assert.ok((await y.engine.synthesize("이제 되는 말", never)).ok);
    for (const z of [x, y]) assert.equal(z.starts().length, 1, "엔진을 다시 띄우지 않는다");
  });

  test("다른 프로그램이 모델을 쓰고 있으면 올리지 않고 바로 포기하며, 차례가 오면 올린다", async (t) => {
    const lock = join(newDir("lock"), "tts.lock");
    mkdirSync(lock);
    writeFileSync(`${lock}.pid`, String(process.pid));
    const x = setup(t, {}, { lock, lockWaitMs: 200 });
    await assert.rejects(x.engine.prepare(), /다른 프로그램/);
    for (const limit of [300, 60]) {
      const at = performance.now();
      assert.partialDeepStrictEqual(await x.engine.synthesize("말", never), { ok: false, reason: "timeout" });
      assert.ok(performance.now() - at < limit, "한 번만 기다린다");
    }
    assert.deepEqual(x.starts(), []);
    unlinkSync(`${lock}.pid`);
    await sleep(300);
    assert.deepEqual(x.starts(), [], "주인을 모르는 잠금은 건드리지 않는다");
    rmdirSync(lock);
    await until(() => x.starts().length === 1, "차례");
    assert.ok((await x.engine.synthesize("말", never)).ok);
    assert.equal(readFileSync(`${lock}.pid`, "utf8").trim(), String(x.engine.pid), "주인은 모델을 올린 프로세스다");
    await x.engine.dispose();
    assert.ok(!existsSync(lock) && !existsSync(`${lock}.pid`));
  });

  test("쓰지 않아 내리면 잠금도 풀고, 주인이 죽은 잠금은 풀고 쓴다. 남의 잠금은 풀지 않는다", async (t) => {
    const lock = join(newDir("lock"), "tts.lock");
    const dead = spawnSync("/usr/bin/true").pid;
    mkdirSync(lock);
    writeFileSync(`${lock}.pid`, `${dead}\n`);
    const x = setup(t, {}, { lock, idleUnloadMs: 150 });
    await x.engine.prepare();
    const pid = x.engine.pid!;
    await until(() => !existsSync(lock), "풀기");
    assert.equal(alive(pid), false, "모델이 내려간 뒤에 푼다");
    await x.engine.prepare();
    writeFileSync(`${lock}.pid`, String(process.pid)); // 다른 프로그램의 것이 되었다.
    await x.engine.dispose();
    assert.ok(existsSync(lock));
  });

  test("적재에 실패하거나 멈추면 prepare가 실패하고, 세 번 되풀이하면 그만둔다", async (t) => {
    const x = setup(t, { failStart: true }, { restartMs: 10 });
    await assert.rejects(x.engine.prepare(), /가짜 적재 실패/);
    assert.equal((await x.engine.synthesize("가", never)).ok, false);
    await until(() => x.log.some((l) => /시스템 음성으로 계속/.test(l)), "포기");
    await sleep(100);
    assert.equal(x.starts().length, 3);
    const y = setup(t, { hangLoad: true }, { loadMs: 300 });
    await assert.rejects(y.engine.prepare(), /300ms 안에/);
    const z = setup(t, {}, { python: "/nonexistent/python" });
    await assert.rejects(z.engine.prepare(), /ENOENT/);
  });

  test("쓰지 않으면 내리고, 다시 부르면 올린다. 올리는 데 오래 걸리면 그 문장만 포기한다", async (t) => {
    const x = setup(t, { loadMs: 400 }, { idleUnloadMs: 150, loadWaitMs: 100 });
    await x.engine.prepare();
    const [first] = x.starts();
    await until(() => !alive(first!), "내리기");
    assert.partialDeepStrictEqual(await x.engine.synthesize("성급한 말", never), { ok: false, reason: "timeout" });
    await x.engine.prepare();
    assert.ok((await x.engine.synthesize("이제 되는 말", never)).ok);
    assert.equal(x.starts().length, 2, "내린 것은 고장으로 세지 않는다");
  });

  test("재생보다 느리게 만들면 나누지 않고, 더 느리면 잠시 시스템 음성에 맡긴 뒤 다시 해 본다", async (t) => {
    let now = 0;
    const x = setup(t, { speed: 0.1 }, { now: () => now });
    const whole = (): unknown[] => x.lines().filter((l) => l.t === "say").map((l) => l.whole);
    const say = async (): Promise<boolean> => {
      const r = await x.engine.synthesize("말이에요.", never);
      if (r.ok) await r.next;
      return r.ok;
    };
    assert.equal(await say(), true);
    assert.equal(await say(), true);
    assert.deepEqual(whole(), [false, true]);
    assert.equal(await say(), false);
    now = 30_001;
    assert.equal(await say(), true);
  });

  test("앞 데몬이 남긴 소리를 지우고, 정리하면 프로세스가 남지 않는다", async (t) => {
    const x = setup(t);
    writeFileSync(join(x.dir, "qwen-1-2-0.wav"), "");
    writeFileSync(join(x.dir, "joined-1.wav"), "");
    const again = new QwenEngine({ dir: x.dir, python: FAKE, model: join(x.dir, "../plan.json"), voices: join(x.dir, "../voices.json") });
    assert.deepEqual(x.files(), ["joined-1.wav"]);
    await again.prepare();
    const pid = again.pid!;
    await again.dispose();
    assert.equal(alive(pid), false);
  });
});

// ---- 재생기 ----

const later = (parts: (TtsResult | null)[], ms = 0): TtsResult => {
  const [head, ...rest] = parts;
  assert.ok(head);
  return rest.length === 0 || !head.ok ? head : { ...head, next: sleep(ms).then(() => (rest[0] === null ? null : later(rest, ms))) };
};
const ok = (wav: string): TtsResult => ({ ok: true, wav });

function rig(synth: (t: string, s: AbortSignal) => Promise<TtsResult>, stored: (t: string) => string | undefined = () => undefined, still?: () => string | undefined) {
  const sent: string[] = [];
  const events: string[] = [];
  const removed: string[] = [];
  let now = 0;
  const player: Player = new Player({
    engine: { id: "f", kind: "file", prepare: async () => {}, dispose: async () => {}, synthesize: synth },
    now: () => now, stored, ...(still ? { still, stillMs: { first: 30, again: 60 } } : {}), removeWav: (p) => removed.push(p),
    send: (m) => sent.push(m.t === "play_audio" ? m.wav : m.t === "play" ? `글: ${m.text}` : "stop"),
    emit: (e) => queue.handle(e),
  });
  const queue: SpeechQueue = new SpeechQueue({ player, now: () => now, emit: (e) => events.push(e.t === "play_started" ? `${e.id} 시작` : `${e.id} ${e.outcome}`) });
  queue.beginTurn("t");
  const app = (t: "play_started" | "play_ended", id: string, outcome: "done" | "stopped" = "done"): void =>
    player.handle((t === "play_started" ? { t, id, at: now } : { t, id, at: now, outcome }) as PlayEvent);
  return {
    sent, events, removed, player, queue,
    tick: (ms: number) => (now += ms),
    start: (id: string) => app("play_started", id),
    end: (id: string, o: "done" | "stopped" = "done") => app("play_ended", id, o),
    add: (id: string, source: "main" | "filler" = "main") => queue.enqueue({ id, turnId: "t", text: id, source }),
  };
}

describe("조각 재생", () => {
  test("조각을 이어 재생하되 바깥에는 한 문장으로 보이고, 조각마다 지운다", async () => {
    const r = rig(async (t) => (t === "a" ? later([ok("a1"), ok("a2"), null]) : ok("b1")));
    r.add("a"); r.add("b");
    await sleep(5); r.start("a"); r.end("a");
    await sleep(5); r.start("a"); r.end("a");
    await sleep(5);
    assert.deepEqual(r.sent, ["a1", "a2", "b1"]);
    assert.deepEqual(r.events, ["a 시작", "a done"]);
    assert.deepEqual(r.removed, ["a1", "a2"]);
  });

  test("조각을 기다리는 사이에 멈추면 늦은 조각은 재생하지 않고 지운다", async () => {
    const r = rig(async () => later([ok("a1"), ok("a2"), ok("a3"), null], 30));
    r.add("a");
    await sleep(1); r.start("a"); r.end("a");
    r.queue.clear();
    await sleep(100);
    assert.deepEqual(r.sent, ["a1"]);
    assert.deepEqual(r.removed, ["a1", "a2", "a3"]);
  });

  test("앞 조각이 막 끝났을 때 멈추라고 했어도 다음 조각을 재생하지 않는다", async () => {
    const r = rig(async () => later([ok("a1"), ok("a2"), null]));
    r.add("a");
    await sleep(1); r.start("a");
    r.queue.hold();
    r.end("a"); // 앱은 stop을 받기 전에 끝까지 재생했다.
    await sleep(10);
    assert.deepEqual(r.sent, ["a1", "stop"]);
    r.queue.resume();
    await sleep(10);
    assert.equal(r.sent.at(-1), "a1", "끊긴 문장은 처음부터 다시 읽는다");
  });

  test("뒤 조각이 실패하면 그 문장을 시스템 음성으로 읽는다", async () => {
    const r = rig(async () => later([ok("a1"), { ok: false, reason: "engine_error" }]));
    r.add("a");
    await sleep(1); r.start("a"); r.end("a");
    await sleep(10);
    assert.deepEqual(r.sent, ["a1", "글: a"]);
  });

  test("저장한 소리는 합성하지 않고 재생하며 지우지 않는다", async () => {
    const r = rig(async () => assert.fail("합성하지 않는다"), (t) => `/store/${t}`);
    r.add("a");
    assert.deepEqual(r.sent, ["/store/a"]);
    r.start("a"); r.end("a");
    assert.deepEqual([r.events, r.removed], [["a 시작", "a done"], []]);
  });

  test("공백 문장은 본답의 소리가 준비될 때까지 이어지고, 준비되면 0.4초 안에 멈추며 뒤 조각은 버린다", async () => {
    const root = newDir("handover");
    const long = join(root, "long.wav");
    writeFileSync(long, tone(3_000, [500, 700]));
    const main = Promise.withResolvers<TtsResult>();
    const r = rig(async (t) => (t === "f" ? later([ok(long), ok("f2"), null]) : main.promise));
    r.add("f", "filler");
    await sleep(1); r.start("f"); r.tick(300);
    r.add("m");
    await sleep(20);
    assert.deepEqual(r.sent, [long], "본답을 만드는 동안에는 끊지 않는다");
    const at = performance.now();
    main.resolve(ok("m1"));
    await until(() => r.sent.includes("stop"), "멈춤");
    const ms = performance.now() - at;
    assert.ok(ms > 150 && ms < 450, `조용한 곳(200~400ms 뒤)에서 멈춰야 한다: ${ms}`);
    r.end("f", "stopped");
    await sleep(5);
    assert.deepEqual(r.sent, [long, "stop", "m1"]);
    assert.ok(r.removed.includes("f2"));
    r.start("m"); r.end("m");
    assert.deepEqual(r.events.slice(-2), ["m 시작", "m done"]);
  });

  test("막 보낸 공백 문장은 시작 알림이 오기 전에 본답이 와도 끊지 않는다. 아직 만드는 중이면 버린다", async () => {
    const r = rig(async (t) => (t === "f" ? ok("없는 파일") : new Promise(() => {})));
    r.add("f", "filler");
    await sleep(1);
    r.queue.dropWaitingFillers();
    r.add("m");
    await sleep(5);
    assert.deepEqual(r.sent, ["없는 파일"]);
    const making = rig(() => new Promise(() => {}));
    making.add("f", "filler");
    making.add("m");
    assert.deepEqual(making.events, ["f stopped"]);
  });

  test("본답의 소리가 늦으면 저장한 말로 메우고, 준비되면 조용한 곳에서 넘어간다. 바깥에는 본답만 보인다", async () => {
    const main = Promise.withResolvers<TtsResult>();
    const r = rig(() => main.promise, undefined, () => "기다림");
    r.add("m");
    await sleep(15);
    assert.deepEqual(r.sent, []);
    await until(() => r.sent.length === 1, "메우는 말");
    r.start("m-w1"); r.end("m-w1");
    await until(() => r.sent.length === 2, "한 번 더");
    r.start("m-w2");
    main.resolve(ok("m1"));
    await until(() => r.sent.includes("stop"), "멈춤");
    assert.deepEqual(r.sent, ["기다림", "기다림", "stop"], "멈춘 것을 확인하기 전에는 본답을 보내지 않는다");
    r.end("m-w2", "stopped");
    await until(() => r.sent.length === 4, "본답");
    assert.equal(r.sent[3], "m1");
    r.start("m"); r.end("m");
    await sleep(80);
    assert.equal(r.sent.length, 4);
    assert.deepEqual(r.events, ["m 시작", "m done"]);
    assert.deepEqual(r.removed, ["m1"], "저장한 말은 지우지 않는다");
  });

  test("메우는 말을 하는 중에 끼어들면 바로 그치고 늦은 본답은 나오지 않는다", async () => {
    for (const press of ["clear", "app"] as const) {
      const main = Promise.withResolvers<TtsResult>();
      const r = rig(() => main.promise, undefined, () => "기다림");
      r.add("m");
      await until(() => r.sent.length === 1, "메우는 말");
      r.start("m-w1");
      if (press === "clear") r.queue.clear();
      else r.end("m-w1", "stopped"); // 앱은 누르는 즉시 스스로 멈춘다.
      main.resolve(ok("m1"));
      await sleep(80);
      assert.deepEqual(r.sent, press === "clear" ? ["기다림", "stop"] : ["기다림"]);
      if (press === "app") r.queue.clear();
      await sleep(80);
      assert.equal(r.sent.includes("m1"), false);
      assert.deepEqual(r.removed, ["m1"]);
    }
  });

  test("소리가 제때 오면 메우지 않고, 메우는 중에 합성이 실패하면 시스템 음성으로 읽는다", async () => {
    const fast = rig(async () => ok("m1"), undefined, () => "기다림");
    fast.add("m");
    await sleep(60);
    assert.deepEqual(fast.sent, ["m1"]);
    const main = Promise.withResolvers<TtsResult>();
    const r = rig(() => main.promise, undefined, () => "기다림");
    r.add("m");
    await until(() => r.sent.length === 1, "메우는 말");
    r.start("m-w1");
    main.resolve({ ok: false, reason: "timeout" } as TtsResult);
    await until(() => r.sent.includes("stop"), "멈춤");
    r.end("m-w1", "stopped");
    await until(() => r.sent.length === 3, "시스템 음성");
    assert.equal(r.sent[2], "글: m");
  });

  test("넘기기로 한 뒤에 끼어들어도 바로 멈춘다", async () => {
    const r = rig(async (t) => (t === "f" ? ok("없는 파일") : new Promise(() => {})));
    r.add("f", "filler");
    await sleep(1); r.start("f");
    r.add("m");
    r.queue.clear();
    assert.deepEqual(r.sent, ["없는 파일", "stop"]);
  });

  test("미리 만든 스몰톡은 다시 합성하지 않고, 취소하면 지운다", async () => {
    const calls: string[] = [];
    const r = rig(async (t) => (calls.push(t), ok(`${t}.wav`)));
    assert.equal(await r.player.warm("a", never), true);
    r.add("a", "filler");
    await sleep(1);
    const abort = new AbortController();
    assert.equal(await r.player.warm("b", abort.signal), true);
    abort.abort();
    await sleep(1);
    assert.deepEqual([calls, r.sent, r.removed], [["a", "b"], ["a.wav"], ["b.wav"]]);
  });
});

describe("틈 없이 이어 붙이기(play_audio의 more)", () => {
  /** 앱이 more를 아는 재생기. 조각은 부르는 쪽이 하나씩 준다. */
  function streaming() {
    const sent: string[] = [];
    const events: string[] = [];
    const removed: string[] = [];
    let feed = Promise.withResolvers<TtsResult | null>();
    let aborted = false;
    const give = (r: Omit<TtsResult & { ok: true }, "next"> | TtsResult | null): void => {
      const now = feed;
      feed = Promise.withResolvers();
      now.resolve(r?.ok ? { ...r, next: feed.promise } : r);
    };
    const player: Player = new Player({
      engine: {
        id: "f", kind: "file", prepare: async () => {}, dispose: async () => {},
        synthesize: async (_, signal, stream) => {
          assert.equal(stream, true);
          signal.addEventListener("abort", () => (aborted = true));
          return (await feed.promise)!;
        },
      },
      now: () => 0, removeWav: (p) => removed.push(p), stream: () => true,
      send: (m) => sent.push(m.t === "play_audio" ? `${m.id} ${m.wav} ${m.more}` : m.t === "play" ? `${m.id} 글` : "stop"),
      emit: (e) => events.push(e.t === "play_started" ? `${e.id} 시작` : `${e.id} ${e.outcome}`),
    });
    const app = (t: "play_started" | "play_ended", id: string, outcome: "done" | "stopped" | "failed" = "done"): void =>
      player.handle((t === "play_started" ? { t, id, at: 0 } : { t, id, at: 0, outcome }) as PlayEvent);
    return { player, sent, events, removed, give, app, aborted: () => aborted, play: (id: string) => player.play({ id, turnId: "t", text: id, source: "main" }) };
  }

  test("오는 대로 보내고, 마지막 조각 뒤의 알림 한 번으로 끝낸다", async () => {
    const x = streaming();
    x.play("a");
    x.give(ok("a1")); await sleep(1);
    x.app("play_started", "a~1");
    x.give(ok("a2")); await sleep(1);
    x.give(null); await sleep(1);
    assert.deepEqual(x.sent, ["a~1 a1 true", "a~1 a2 true", "a~1  false"]);
    assert.deepEqual([x.events, x.removed], [["a 시작"], []]);
    x.app("play_ended", "a~1");
    assert.deepEqual([x.events, x.removed], [["a 시작", "a done"], ["a1", "a2"]]);
  });

  test("도중에 멈추면 만들기를 그치고, 늦게 온 조각은 보내지 않고 지운다", async () => {
    const x = streaming();
    x.play("a");
    x.give(ok("a1")); await sleep(1);
    x.app("play_started", "a~1");
    x.player.stop();
    x.give(ok("a2")); await sleep(1);
    x.app("play_ended", "a~1", "stopped");
    await sleep(1);
    assert.deepEqual(x.sent, ["a~1 a1 true", "stop"]);
    assert.deepEqual(x.removed.toSorted(), ["a1", "a2"]);
    assert.deepEqual(x.events, ["a 시작", "a stopped"]);
    assert.equal(x.aborted(), true);
    // 같은 문장을 다시 읽을 때 앞 재생의 늦은 알림에 속지 않는다.
    x.play("a");
    x.give(ok("b1")); await sleep(1);
    x.app("play_ended", "a~1", "stopped");
    assert.equal(x.sent.at(-1), "a~2 b1 true");
    assert.equal(x.events.length, 2);
  });

  test("도중에 합성이 실패하면 들려준 데서 맺고, 그 문장을 시스템 음성으로 읽는다", async () => {
    const x = streaming();
    x.play("a");
    x.give(ok("a1")); await sleep(1);
    x.app("play_started", "a~1");
    x.give({ ok: false, reason: "timeout" }); await sleep(1);
    x.app("play_ended", "a~1");
    assert.deepEqual(x.sent, ["a~1 a1 true", "a~1  false", "a~2 글"]);
    x.app("play_started", "a~2");
    x.app("play_ended", "a~2");
    assert.deepEqual([x.events, x.removed], [["a 시작", "a done"], ["a1"]]);
  });

  test("앱이 재생에 실패하면 그 문장을 끝내고 나머지를 버린다", async () => {
    const x = streaming();
    x.play("a");
    x.give(ok("a1")); await sleep(1);
    x.app("play_started", "a~1");
    x.app("play_ended", "a~1", "failed");
    x.give(ok("a2")); await sleep(1);
    assert.deepEqual(x.events, ["a 시작", "a failed"]);
    assert.deepEqual(x.removed.toSorted(), ["a1", "a2"]);
  });
});

/** 24kHz 소리. quiet 구간(ms)만 조용하다. */
function tone(ms: number, quiet: [number, number]): Buffer {
  const n = 24 * ms;
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0, "latin1");
  b.write("WAVEfmt ", 8, "latin1");
  b.writeUInt32LE(24_000, 24);
  b.write("data", 36, "latin1");
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) if (i < quiet[0] * 24 || i > quiet[1] * 24) b.writeInt16LE(Math.round(Math.sin(i / 9) * 9000), 44 + i * 2);
  return b;
}

test("끊기 좋은 곳: 조용한 구간을 고르고, 곧 끝나면 끝까지 두고, 못 읽으면 바로 멈춘다", () => {
  const f = join(newDir("quiet"), "a.wav");
  writeFileSync(f, tone(2_000, [500, 600]));
  const at = quietPoint(f, 300, 400)!;
  assert.ok(at >= 200 && at <= 300, String(at));
  assert.equal(quietPoint(f, 1_700, 400), null);
  assert.equal(quietPoint("/없음.wav", 0, 400), 0);
});

// ---- 데몬 전체 ----

const daemon = (t: TestContext, plan: object = {}, options: ConstructorParameters<typeof DaemonRig>[1] = {}, qwen: object = {}, tts: object = { engine: "qwen" }) => {
  const root = newDir("qwen-daemon");
  const model = join(root, "plan.json");
  writeFileSync(model, JSON.stringify({ audioMs: 60, ...plan }));
  const x = new DaemonRig(t, { ...options, config: { tts, qwen: { python: FAKE, model, voices: voiceList(root), ...qwen }, filler: { enabled: false } } });
  const pids = (): number[] => jsonl<{ start?: number }>(`${model}.log`).flatMap((l) => l.start ?? []);
  const said = (): Record<string, unknown>[] => jsonl<Record<string, unknown>>(`${model}.log`).filter((l) => l.t === "say");
  return { x, pids, said, tmp: () => readdirSync(join(x.data, "tmp")) };
};

describe("Qwen을 쓰는 데몬", { concurrency: 4 }, () => {
  test("준비될 때 올려 두고, 답을 WAV로 재생하고 지운다", async (t) => {
    const { x, pids, tmp } = daemon(t);
    await x.start();
    assert.equal(pids().length, 1);
    await x.talk("두 조각");
    assert.equal(x.of("play_audio").length, 2);
    assert.equal(x.of("play").length, 0);
    await x.until(() => tmp().length === 0, "WAV 지우기");
    assert.deepEqual(x.problems, []);
    assert.deepEqual(x.sent[0], { t: "config", hotkey: "ctrl+shift+space", maxRecordMs: 60_000, voice: "auto",
      voices: [{ id: "friendly_m", name: "친근한 남성" }, { id: "calm_f", name: "차분한 여성" }], voiceId: "friendly_m",
    });
  });

  test("메뉴에서 고른 목소리로 다음 말부터 읽고, 설정에 남긴다", async (t) => {
    const { x, said } = daemon(t);
    await x.start();
    await x.talk("하나");
    x.send({ t: "voice", id: "calm_f" });
    await x.until(() => x.of("voice").length === 1, "바뀐 목소리");
    await x.talk("둘");
    x.send({ t: "voice", id: "없는 목소리" });
    await x.until(() => x.of("voice").length === 2, "그대로인 목소리");
    assert.deepEqual(x.of("voice").map((m) => m.id), ["calm_f", "calm_f"]);
    assert.deepEqual(said().map((m) => m.voice), ["friendly_m", "calm_f"]);
    const saved = JSON.parse(readFileSync(join(x.dir, "config.json"), "utf8")) as { tts: object; dataDir: string };
    assert.deepEqual(saved.tts, { engine: "qwen", voice: "calm_f" });
    assert.equal(saved.dataDir, x.data, "다른 설정은 그대로다");
  });

  test("말로 바꾼 목소리도 다음 문장부터 쓰고, 앱의 메뉴와 설정에 남긴다", async (t) => {
    const { x, said } = daemon(t);
    await x.start();
    await x.talk('도구호출 set_speech {"voice":"차분한 여성 목소리"}');
    assert.deepEqual(x.tools().map((r) => r.isError), [false], x.tools()[0]?.text);
    assert.deepEqual(x.of("voice").map((m) => m.id), ["calm_f"]);
    assert.deepEqual(said().map((m) => m.voice), ["calm_f"]);
    assert.equal((JSON.parse(readFileSync(join(x.dir, "config.json"), "utf8")) as { tts: { voice: string } }).tts.voice, "calm_f");
  });

  test("합성하는 중에 끼어들면 옛 소리가 나오지 않는다", async (t) => {
    const { x, tmp } = daemon(t, { partMs: 400 });
    await x.start();
    x.hears("옛 질문");
    x.press(); x.release();
    await x.until(() => x.metrics().some((m) => m.ev === "sentence"), "옛 문장");
    await sleep(100);
    const from = x.sent.length;
    await x.talk("새 질문");
    assert.equal(x.sent.slice(from).filter((m) => m.t === "play_audio").length, 1);
    await x.until(() => tmp().length === 0, "WAV 지우기");
  });

  test("more를 아는 앱에는 틈 없이 이어 보내고, 끼어들면 나머지를 그치고 새 답만 들린다", async (t) => {
    const { x, tmp } = daemon(t, { partMs: 60 }, { more: true, playMs: 80 });
    await x.start();
    await x.talk("두 조각");
    const audio = x.of("play_audio");
    assert.deepEqual(audio.map((m) => m.more), [true, true, false]);
    assert.equal(new Set(audio.map((m) => m.id)).size, 1);
    const plays = x.metrics().filter((m) => m.ev === "play_started" || m.ev === "play_ended");
    assert.deepEqual(plays.map((m) => m.ev), ["play_started", "play_ended"]);
    for (const m of plays) assert.match(m.id, /^t\d+-1$/); // 이어 붙이려고 붙인 번호는 기록에 남지 않는다.
    x.hears("두 조각을 또");
    x.press(); x.release();
    await x.until(() => x.of("play_audio").length === 4, "둘째 답의 첫 조각");
    const heard = x.heard.length;
    await x.talk("새 질문");
    assert.equal(x.heard.length - heard, 1, "옛 답의 둘째 조각이 들리면 안 된다");
    await x.until(() => tmp().length === 0, "WAV 지우기");
    assert.deepEqual(x.problems, []);
  });

  test("이어 붙이는 도중에 합성 프로세스가 죽거나 멈춰도 대화가 이어진다", async (t) => {
    const { x, tmp } = daemon(t, {}, { more: true });
    await x.start();
    assert.equal((await x.talk("반쪽")).at(-1), "답이에요: 반쪽.");
    await x.talk("그다음 질문");
    await x.until(() => tmp().length === 0, "WAV 지우기");
    assert.deepEqual(x.problems, []);
  });

  test("빠르기: 앱에 알리고, 메뉴에서 고르면 범위 안으로 맞춰 설정에 남긴다", async (t) => {
    const { x } = daemon(t, {}, { more: true, rate: true });
    await x.start();
    assert.equal(x.of("config")[0]!.rate, 1.15);
    x.send({ t: "rate", rate: 1.3 });
    x.send({ t: "rate", rate: 9 });
    await x.until(() => x.of("rate").length === 2, "바뀐 빠르기");
    assert.deepEqual(x.of("rate").map((m) => m.rate), [1.3, 1.6]);
    const saved = JSON.parse(readFileSync(join(x.dir, "config.json"), "utf8")) as { speechRate: number; tts: object };
    assert.equal(saved.speechRate, 1.6);
    assert.deepEqual(saved.tts, { engine: "qwen" }, "목소리 설정은 그대로다");
  });

  test("합성 프로세스가 죽거나 뜨지 않아도 시스템 음성으로 대화가 이어진다", async (t) => {
    const { x } = daemon(t);
    await x.start();
    assert.deepEqual(await x.talk("오류"), ["답이에요: 오류."]); // play로 읽은 문장만 heard에 남는다
    const y = daemon(t, { failStart: true }).x;
    await y.start();
    assert.deepEqual(await y.talk("안녕"), ["답이에요: 안녕."]);
  });

  test("앞 버전의 기본 설정으로 띄워도 잭슨으로 말한다", async (t) => {
    const { x, said } = daemon(t, {}, { config: {} }, {}, { engine: "system", voice: "auto" });
    await x.start();
    await x.talk("안녕");
    assert.equal(x.of("play_audio").length, 1);
    assert.equal(x.of("play").length, 0);
    assert.equal(said().length, 1);
    assert.match(readFileSync(join(x.dir, "config.json"), "utf8"), /"engine":"system","voice":"auto"/, "사용자의 파일은 고치지 않는다");
  });

  test("적재가 멈춰도 9초 안에 준비되고, 누르면 바로 시스템 음성으로 답한다", async (t) => {
    const { x } = daemon(t, { hangLoad: true });
    await x.start();
    const ready = x.metrics().find((m) => m.ev === "ready")!; // 앱이 인사한 때부터. 프로세스를 띄우는 시간은 부하에 따라 달라 빼고 잰다.
    assert.ok(ready.ms < 9_000, `${ready.ms}ms`);
    const from = performance.now();
    assert.deepEqual(await x.talk("안녕"), ["답이에요: 안녕."]);
    assert.ok(performance.now() - from < 2_000, `${performance.now() - from}ms`);
  });

  test("합성이 멈추면 4초 안에 시스템 음성으로 읽는다", async (t) => {
    const { x } = daemon(t);
    await x.start();
    assert.deepEqual(await x.talk('그대로 "먹통입니다. 그다음 문장입니다."'), ["먹통입니다.", "그다음 문장입니다."]);
    const m = x.metrics();
    const ms = m.find((e) => e.ev === "play_started")!.at - m.find((e) => e.ev === "sentence")!.at;
    assert.ok(ms < 4_000, `${ms}ms`);
    await x.until(() => x.of("play_audio").length > 0 || /Qwen이 꺼져 다시 띄웁니다/.test(x.stderr), "프로세스 교체");
  });

  test("다른 프로그램이 모델을 쓰고 있으면 1초 안에 시스템 음성으로 말하고, 끝나면 잭슨으로 돌아온다", async (t) => {
    const lock = join(newDir("lock"), "tts.lock");
    mkdirSync(lock);
    writeFileSync(`${lock}.pid`, String(process.pid));
    const { x, pids } = daemon(t, {}, {}, { lock });
    await x.start();
    const wait = (): number => {
      const m = x.metrics();
      return m.findLast((e) => e.ev === "play_started")!.at - m.findLast((e) => e.ev === "sentence")!.at;
    };
    assert.deepEqual(await x.talk("하나"), ["답이에요: 하나."]);
    assert.ok(wait() < 1_000, `${wait()}ms`);
    assert.deepEqual(pids(), [], "모델을 둘 올리지 않는다");
    unlinkSync(`${lock}.pid`);
    rmdirSync(lock);
    await x.until(() => pids().length === 1, "차례");
    await x.talk("둘");
    assert.equal(x.of("play_audio").length, 1);
    // 데몬이 강제로 죽어도 다음 데몬이 잠금을 풀고 쓴다.
    x.child.kill("SIGKILL");
    await x.until(() => !alive(pids()[0]!), "합성 프로세스의 끝");
    assert.ok(existsSync(lock));
    const y = daemon(t, {}, {}, { lock });
    await y.x.start();
    await y.x.talk("셋");
    assert.equal(y.x.of("play_audio").length, 1);
  });

  for (const [how, stop] of [["quit", (x: DaemonRig) => x.send({ t: "quit" })], ["SIGKILL", (x: DaemonRig) => x.child.kill("SIGKILL")]] as const) {
    test(`${how}으로 끝나도 합성 프로세스가 남지 않는다`, async (t) => {
      const { x, pids } = daemon(t, { partMs: 1_000 });
      await x.start();
      x.hears("안녕");
      x.press(); x.release();
      await x.until(() => x.metrics().some((m) => m.ev === "sentence"), "합성 중");
      stop(x);
      await x.until(() => pids().length === 1 && !alive(pids()[0]!), "합성 프로세스 끝");
    });
  }

  test("쉬면 내리고, 누르는 순간 다시 올린다", async (t) => {
    const { x, pids } = daemon(t, {}, {}, { idleUnloadMs: 100 });
    await x.start();
    await x.until(() => !alive(pids()[0]!), "내리기");
    x.press();
    await x.until(() => pids().length === 2, "올리기");
    x.release();
  });
});
