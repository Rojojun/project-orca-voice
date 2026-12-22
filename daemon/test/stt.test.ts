// 가짜 서버와 가짜 앱으로 하는 STT 시험. 실제 모델은 stt-real.test.ts에서 쓴다.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { loadConfig } from "../src/config.ts";
import type { Config } from "../src/config.ts";
import { AppleEngine } from "../src/stt/apple.ts";
import type { AppleSttRequest } from "../src/stt/apple.ts";
import { createStt, sttEngines } from "../src/stt/index.ts";
import type { Stt } from "../src/stt/index.ts";
import { isPhantom, mergeTerms, toResult } from "../src/stt/normalize.ts";
import type { SttMode, SttResult } from "../src/stt/types.ts";
import { RATE, encodeWav, joinWavs, measure, readWav } from "../src/stt/wav.ts";
import { WhisperEngine, buildPrompt } from "../src/stt/whisper.ts";
import { jsonl, replaceFile } from "../testkit/jsonl.ts";
import { newDir, noise } from "../testkit/stt/tools.ts";

const FAKE = resolve(import.meta.dirname, "../testkit/fake-whisper.mjs");
const dir = newDir("stt");
let files = 0;

/** 크기가 오르내려 말처럼 보이는 소리 */
function voice(seconds = 1): Int16Array {
  return Int16Array.from({ length: RATE * seconds }, (_, i) =>
    Math.round(Math.sin(i / 8) * 8000 * Math.max(0, Math.sin(i / 1500))));
}
function wav(samples = voice()): string {
  const path = join(dir, `${++files}.wav`);
  writeFileSync(path, encodeWav(samples));
  return path;
}

type Plan = { text?: string; crash?: number; hang?: boolean; status?: number; failStart?: boolean };
type Line = { start?: number; args?: string[]; request?: number; prompt?: string; bytes?: number; crash?: number; disconnected?: number };
class Fake {
  model = join(dir, `${++files}.json`);
  constructor(plan: Plan) {
    this.plan(plan);
  }
  plan(p: Plan): void {
    replaceFile(this.model, JSON.stringify(p));
  }
  lines(): Line[] {
    return jsonl<Line>(`${this.model}.log`);
  }
  starts(): number[] {
    return this.lines().flatMap((l) => l.start ?? []);
  }
  requests(): Line[] {
    return this.lines().filter((l) => l.request !== undefined);
  }
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function until(ok: () => boolean, what: string): Promise<void> {
  for (const end = performance.now() + 5_000; !ok(); await sleep(10)) assert.ok(performance.now() < end, `기다려도 되지 않음: ${what}`);
}

const cleanups: (() => Promise<void>)[] = [];
after(async () => {
  for (const c of cleanups) await c();
});
function whisper(fake: Fake, more: { idleUnloadMs?: number; requestTimeoutMs?: number; startTimeoutMs?: number } = {}): WhisperEngine {
  const e = new WhisperEngine({ server: FAKE, model: fake.model, idleUnloadMs: 60_000, ...more });
  cleanups.push(() => e.dispose());
  return e;
}
const opt = (mode: SttMode = "command", terms: string[] = [], signal = new AbortController().signal) => ({ mode, terms, signal });
const text = (r: SttResult): string => (r.ok ? r.text : `(${r.reason})`);

describe("WAV", () => {
  test("쓴 것을 그대로 읽고, 모르는 조각은 건너뛴다", async () => {
    const samples = voice(0.1);
    assert.deepEqual(await readWav(wav(samples)), samples);
    const b = encodeWav(samples);
    const extra = Buffer.from("FLLR\x03\0\0\0abc\0", "latin1"); // 홀수 길이 조각에는 한 바이트가 더 붙는다.
    const path = join(dir, "extra.wav");
    writeFileSync(path, Buffer.concat([b.subarray(0, 36), extra, b.subarray(36)]));
    assert.deepEqual(await readWav(path), samples);
  });
  test("형식이 다르거나 깨진 파일은 거부한다", async () => {
    const stereo = encodeWav(voice(0.1));
    stereo.writeUInt16LE(2, 22);
    const path = join(dir, "bad.wav");
    for (const b of [stereo, Buffer.from("not a wav file"), encodeWav(voice(0.1)).subarray(0, 30), Buffer.alloc(0)]) {
      writeFileSync(path, b);
      await assert.rejects(readWav(path));
    }
  });
  test("여러 녹음을 차례로 잇는다", async () => {
    const [a, b] = [voice(0.1), noise("white", 0.1, 1)];
    const out = join(dir, "joined.wav");
    await joinWavs([wav(a), wav(b)], out);
    assert.deepEqual(await readWav(out), Int16Array.from([...a, ...b]));
  });
  test("일정한 소음과 말을 가른다", () => {
    for (const kind of ["white", "brown"] as const) {
      for (const rms of [0.01, 0.1, 0.4]) assert.equal(measure(noise(kind, rms, 2)).steady, true, `${kind} ${rms}`);
    }
    assert.equal(measure(voice()).steady, false);
    const mixed = noise("brown", 0.05, 2);
    voice(0.3).forEach((v, i) => (mixed[16_000 + i]! += v));
    assert.equal(measure(mixed).steady, false, "긴 소음 속의 짧은 말");
    assert.deepEqual(measure(new Int16Array(RATE)), { peakRms: 0, steady: false });
    assert.deepEqual(measure(new Int16Array(0)), { peakRms: 0, steady: false });
  });
});

describe("결과 다듬기", () => {
  test("공백을 정리하고 글자가 없으면 no_speech", () => {
    assert.deepEqual(toResult("  워커들\n 뭐 해? ", 5), { ok: true, text: "워커들 뭐 해?", ms: 5 });
    for (const raw of ["", " \n", " .", "...?!"]) assert.deepEqual(toResult(raw, 5), { ok: false, reason: "no_speech" });
  });
  test("용어를 고치지 않는다", () => assert.equal(text(toResult("git staish 봐 줘", 1)), "git staish 봐 줘"));
  test("지어낸 문구는 전체가 같을 때만", () => {
    for (const t of [" 감사합니다.", "고맙습니다", "Thank you.", "So.", "*sad*", "(음악) [BLANK_AUDIO]"]) assert.equal(isPhantom(t), true, t);
    for (const t of ["감사합니다 이제 워커 멈춰 줘", "승인", "소넷", "(음악) 꺼 줘"]) assert.equal(isPhantom(t), false, t);
  });
});

describe("용어 프롬프트", () => {
  const base = loadConfig({ env: { ORCA_VOICE_CONFIG: join(dir, "config-terms.json") } }).stt.terms;
  test("기본 용어가 모두 들어가고 별칭이 뒤에 붙는다", () => {
    const p = buildPrompt(mergeTerms(base, ["blog", "feature-login", "Orca", "blog"]));
    for (const t of [...base, "blog", "feature-login"]) assert.ok(p.includes(t), t);
    assert.equal(p.split("blog").length, 2);
  });
  test("300자를 넘지 않고, 오래 쓰지 않은 별칭부터 빠진다", () => {
    const aliases = Array.from({ length: 50 }, (_, i) => `별칭-${i}-입니다`);
    const p = buildPrompt(mergeTerms(base, aliases));
    assert.ok(p.length <= 300 && p.length > 280, String(p.length));
    for (const t of base) assert.ok(p.includes(t), t);
    const kept = aliases.filter((a) => p.includes(a));
    assert.ok(kept.length > 0 && kept.length < 50);
    assert.deepEqual(kept, aliases.slice(0, kept.length));
  });
});

describe("Whisper 엔진", () => {
  test("한 서버를 계속 쓰고, 127.0.0.1에만 열며, 앞뒤에 무음을 붙인다", async () => {
    const fake = new Fake({ text: " 워커들\n 뭐 해?\n" });
    const e = whisper(fake);
    await Promise.all([e.prepare(), e.prepare()]);
    assert.equal(text(await e.transcribe(wav(), opt("command", ["nginx"]))), "워커들 뭐 해?");
    await e.transcribe(wav(), opt());
    assert.equal(fake.starts().length, 1);
    const args = fake.lines()[0]!.args!;
    assert.equal(args[args.indexOf("--host") + 1], "127.0.0.1");
    assert.equal(fake.requests()[0]!.bytes, 44 + RATE * 2 * 2);
    assert.match(fake.requests()[0]!.prompt!, /nginx/);
  });
  test("승인 모드에는 프롬프트를 넣지 않는다", async () => {
    const fake = new Fake({ text: "승인합니다" });
    await whisper(fake).transcribe(wav(), opt("approval", ["nginx"]));
    assert.equal(fake.requests()[0]!.prompt, "");
  });
  test("서버가 죽으면 다시 띄우고 한 번 재시도한다", async () => {
    const fake = new Fake({ text: "다시 됨", crash: 1 });
    assert.equal(text(await whisper(fake).transcribe(wav(), opt())), "다시 됨");
    assert.equal(fake.starts().length, 2);
  });
  test("쉬는 동안 서버가 죽어도 다음 인식이 된다", async () => {
    const fake = new Fake({ text: "됨" });
    const e = whisper(fake);
    await e.prepare();
    process.kill(fake.starts()[0]!, "SIGKILL");
    assert.equal(text(await e.transcribe(wav(), opt())), "됨");
    assert.equal(fake.starts().length, 2);
  });
  test("두 번 죽으면 engine_error, 세 번째는 없다", async () => {
    const fake = new Fake({ crash: 9 });
    assert.equal(text(await whisper(fake).transcribe(wav(), opt())), "(engine_error)");
    assert.equal(fake.starts().length, 2);
  });
  test("모델을 읽지 못하면 prepare가 이유와 함께 실패하고, 고치면 다시 된다", async () => {
    const fake = new Fake({ failStart: true });
    const e = whisper(fake);
    await assert.rejects(e.prepare(), /가짜 적재 실패/);
    fake.plan({ text: "됨" });
    await e.prepare();
    const missing = new WhisperEngine({ server: "/없는/서버", model: "x", idleUnloadMs: 1_000 });
    await assert.rejects(missing.prepare(), /띄우지 못함/);
    await missing.dispose();
  });
  test("서버의 오류 응답과 읽을 수 없는 녹음은 engine_error", async () => {
    const fake = new Fake({ status: 500 });
    const e = whisper(fake);
    assert.equal(text(await e.transcribe(wav(), opt())), "(engine_error)");
    assert.equal(fake.requests().length, 1);
    assert.equal(text(await e.transcribe("/없는/파일.wav", opt())), "(engine_error)");
  });
  test("취소하면 바로 aborted이고 서버에도 끊긴 것이 전해진다", async () => {
    const fake = new Fake({ hang: true });
    const e = whisper(fake);
    const stop = new AbortController();
    const r = e.transcribe(wav(), opt("command", [], stop.signal));
    await until(() => fake.requests().length === 1, "요청 도착");
    stop.abort();
    assert.equal(text(await r), "(aborted)");
    await until(() => fake.lines().some((l) => l.disconnected !== undefined), "끊김");
    assert.equal(text(await e.transcribe(wav(), opt("command", [], stop.signal))), "(aborted)");
    assert.equal(fake.requests().length, 1);
  });
  test("답이 없으면 timeout이고, 그 서버는 버린다", async () => {
    const fake = new Fake({ hang: true });
    const e = whisper(fake, { requestTimeoutMs: 3_000 }); // 둘째 요청은 이 안에 서버를 새로 띄운다. 바쁜 컴퓨터에서도 넘지 않게 둔다.
    await e.prepare();
    assert.equal(text(await e.transcribe(wav(), opt())), "(timeout)");
    await until(() => !alive(fake.starts()[0]!), "서버 종료");
    fake.plan({ text: "됨" });
    assert.equal(text(await e.transcribe(wav(), opt())), "됨");
  });
  test("쓰지 않으면 내리고, 다음에 다시 띄운다. 쓰는 동안에는 내리지 않는다", async () => {
    const fake = new Fake({ text: "됨" });
    const e = whisper(fake, { idleUnloadMs: 300 });
    await e.prepare();
    const first = fake.starts()[0]!;
    for (let i = 0; i < 4; i++) {
      await sleep(120);
      await e.prepare(); // 누를 때마다 시간이 다시 시작된다.
    }
    assert.ok(alive(first));
    await until(() => !alive(first), "내려감");
    assert.equal(text(await e.transcribe(wav(), opt())), "됨");
    assert.equal(fake.starts().length, 2);
  });
  test("dispose하면 서버가 남지 않는다. 띄우는 중이어도 같다", async () => {
    const fake = new Fake({ text: "됨" });
    const e = whisper(fake);
    await e.prepare();
    await e.dispose();
    assert.equal(alive(fake.starts()[0]!), false);
    await assert.rejects(e.prepare(), /이미 정리한/);

    const fake2 = new Fake({ text: "됨" });
    const e2 = whisper(fake2);
    const starting = assert.rejects(e2.prepare());
    await sleep(30);
    await e2.dispose();
    await starting;
    await sleep(300);
    for (const pid of fake2.starts()) assert.equal(alive(pid), false);
  });
  for (const how of ["SIGKILL", "SIGTERM", "exit"] as const) {
    test(`데몬이 ${how}로 끝나도 서버가 남지 않는다`, async () => {
      const fake = new Fake({ text: "됨" });
      const child = spawn(process.execPath, [
        resolve(import.meta.dirname, "../testkit/stt/hold-server.ts"), FAKE, fake.model, how === "exit" ? "exit" : "wait",
      ], { stdio: ["ignore", "pipe", "inherit"] });
      const exited = new Promise((r) => child.on("exit", r));
      if (how !== "exit") {
        await new Promise((r) => child.stdout.once("data", r));
        assert.ok(alive(fake.starts()[0]!));
        child.kill(how);
      }
      await exited;
      await until(() => !alive(fake.starts()[0]!), "서버 종료");
    });
  }
});

describe("Apple 엔진", () => {
  const make = (timeoutMs = 1_000) => {
    const sent: AppleSttRequest[] = [];
    return { sent, e: new AppleEngine({ send: (m) => sent.push(m), timeoutMs }) };
  };
  test("요청 번호로 답을 짝짓는다", async () => {
    const { sent, e } = make();
    const [a, b] = [e.transcribe("/a.wav", opt()), e.transcribe("/b.wav", opt())];
    assert.deepEqual(sent.map((m) => [m.t, m.wav]), [["apple_stt", "/a.wav"], ["apple_stt", "/b.wav"]]);
    e.handle({ t: "apple_stt", reqId: sent[1]!.reqId, ok: true, text: "둘" });
    e.handle({ t: "apple_stt", reqId: "모르는 번호", ok: true, text: "셋" });
    e.handle({ t: "apple_stt", reqId: sent[0]!.reqId, ok: true, text: "하나" });
    assert.deepEqual([text(await a), text(await b)], ["하나", "둘"]);
  });
  test("빈 글은 no_speech, 실패는 engine_error, 답이 없으면 timeout, 취소는 aborted", async () => {
    const { sent, e } = make(50);
    const answer = (m: object): void => e.handle({ t: "apple_stt", reqId: sent.at(-1)!.reqId, ok: true, ...m });
    let r = e.transcribe("/a.wav", opt());
    answer({ text: "" });
    assert.equal(text(await r), "(no_speech)");
    r = e.transcribe("/a.wav", opt());
    answer({ ok: false, error: "모델 없음" });
    assert.deepEqual(await r, { ok: false, reason: "engine_error", detail: "모델 없음" });
    assert.equal(text(await e.transcribe("/a.wav", opt())), "(timeout)");
    const stop = new AbortController();
    r = e.transcribe("/a.wav", opt("command", [], stop.signal));
    stop.abort();
    assert.equal(text(await r), "(aborted)");
    r = e.transcribe("/a.wav", opt());
    await e.dispose();
    assert.equal(text(await r), "(aborted)");
  });
});

describe("엔진 고르기와 공통 처리", () => {
  let configs = 0;
  const configOf = (stt: object): Config => {
    const file = join(dir, `config-${++configs}.json`);
    writeFileSync(file, JSON.stringify({ stt }));
    return loadConfig({ env: { ORCA_VOICE_CONFIG: file }, log: () => {} });
  };
  /** 등록 한 줄로 더한 가짜 엔진과, apple이 정한 대로 답하는 가짜 앱 */
  type AppleReply = { ok: boolean; text?: string; afterMs?: number; never?: boolean };
  function setup(result: SttResult | (() => SttResult), apple: AppleReply = { ok: false }, engineMs = 0) {
    const calls: { engine: number; apple: number } = { engine: 0, apple: 0 };
    sttEngines.fake = () => ({
      id: "fake",
      prepare: async () => {},
      transcribe: async () => {
        calls.engine++;
        if (engineMs > 0) await sleep(engineMs);
        return typeof result === "function" ? result() : result;
      },
      dispose: async () => {},
    });
    const stt: Stt = createStt({
      config: configOf({ engine: "fake" }).stt,
      send: (m) => {
        calls.apple++;
        const { afterMs = 0, never = false, ...reply } = apple;
        if (!never) setTimeout(() => stt.handle({ t: "apple_stt", reqId: m.reqId, ...reply }), afterMs);
      },
    });
    return { stt, calls };
  }
  after(() => {
    delete sttEngines.fake;
  });

  test("등록 한 줄로 더한 엔진을 설정으로 고른다", async () => {
    const { stt, calls } = setup({ ok: true, text: "가짜 결과", ms: 1 });
    assert.equal(stt.id, "fake");
    assert.equal(text(await stt.transcribe(wav(), opt())), "가짜 결과");
    assert.deepEqual(calls, { engine: 1, apple: 1 });
  });
  const said = (t: string): SttResult => ({ ok: true, text: t, ms: 1 });
  const altOf = (r: SttResult): unknown => (r.ok ? r.alt : r.reason);
  test("Apple이 다르게 들었으면 주 결과에 참고로 붙인다", async () => {
    const r = await setup(said("푸시 하지만."), { ok: true, text: "푸시하지 마" }).stt.transcribe(wav(), opt());
    assert.equal(text(r), "푸시 하지만.");
    assert.deepEqual(altOf(r), { engine: "apple", text: "푸시하지 마" });
  });
  test("같거나, Apple이 비었거나 실패하면 alt가 없다", async () => {
    for (const apple of [{ ok: true, text: "워커 멈춰줘" }, { ok: true, text: "" }, { ok: false }]) {
      const main = apple.text === "" ? "멈춰." : "워커 멈춰 줘.";
      const r = await setup(said(main), apple).stt.transcribe(wav(), opt());
      assert.equal(text(r), main);
      assert.ok(r.ok && !("alt" in r));
    }
  });
  test("두 엔진을 동시에 부르고, 주 엔진이 끝난 뒤에는 0.3초까지만 기다린다", async () => {
    const timed = async (apple: AppleReply): Promise<[SttResult, number]> => {
      const { stt } = setup(said("워커 상태 알려 줘"), apple, 300);
      const at = performance.now();
      return [await stt.transcribe(wav(), opt()), performance.now() - at];
    };
    const [[same, sameMs], [late, lateMs], [none, noneMs]] = await Promise.all([
      timed({ ok: true, text: "다른 글", afterMs: 280 }), timed({ ok: true, text: "다른 글", afterMs: 400 }), timed({ ok: true, never: true }),
    ]);
    assert.ok(altOf(same) && sameMs < 520, `동시: ${sameMs}`);
    assert.ok(altOf(late), `조금 늦음: ${lateMs}`);
    assert.equal(altOf(none), undefined);
    assert.equal(text(none), "워커 상태 알려 줘");
    assert.ok(noneMs >= 590 && noneMs < 1_000, `답 없음: ${noneMs}`);
    assert.ok(none.ok && none.ms >= 590, "ms는 기다린 시간을 포함한다");
  });
  test("기다리는 동안 취소하면 aborted", async () => {
    const stop = new AbortController();
    const { stt } = setup(said("워커 상태 알려 줘"), { ok: true, never: true });
    const r = stt.transcribe(wav(), opt("command", [], stop.signal));
    setTimeout(() => stop.abort(), 50);
    assert.equal(text(await r), "(aborted)");
  });
  test("Apple이 말을 못 들었으면 다섯 글자부터 버리고 짧은 말은 남긴다", async () => {
    const heard = async (t: string, apple: AppleReply) => text(await setup(said(t), apple).stt.transcribe(wav(), opt()));
    for (const nothing of [{ ok: true, text: "" }, { ok: true, text: "." }]) {
      for (const t of ["-댕이, 워커 세 개.", "자막 제공 및"]) assert.equal(await heard(t, nothing), "(no_speech)", t);
      for (const t of ["응.", "네.", "멈춰.", "워커 멈춰."]) assert.equal(await heard(t, nothing), t);
    }
    // Apple을 쓸 수 없으면 주 결과를 믿는다.
    for (const broken of [{ ok: false }, { ok: true, never: true }]) assert.equal(await heard("워커 세 개 띄워 줘.", broken), "워커 세 개 띄워 줘.");
  });
  test("Apple이 지어낸 문구나 뜻 없는 한 글자만 들었으면 말을 못 들은 것으로 본다", async () => {
    for (const t of ["So.", "you", "아.", "그.", "어", "음...", "이"]) {
      const apple = { ok: true, text: t };
      assert.equal(altOf(await setup(said("자막 제공 및"), apple).stt.transcribe(wav(), opt())), "no_speech", t);
      const short = await setup(said("멈춰."), apple).stt.transcribe(wav(), opt());
      assert.ok(short.ok && !("alt" in short), t);
    }
    // 다른 한 글자는 말로 본다. 주 엔진이 실패했을 때도 뜻 없는 글자는 명령이 되지 않는다.
    assert.deepEqual(altOf(await setup(said("자막 제공 및"), { ok: true, text: "네." }).stt.transcribe(wav(), opt())), { engine: "apple", text: "네." });
    assert.equal(text(await setup({ ok: false, reason: "timeout" }, { ok: true, text: "아." }).stt.transcribe(wav(), opt())), "(no_speech)");
  });
  test("Apple에는 앞뒤에 0.3초 무음을 붙인 임시 파일을 주고, 어떻게 끝나도 지운다", async () => {
    const samples = voice();
    const path = wav(samples);
    type Case = { main?: SttResult; mainMs?: number; answer?: object; throws?: boolean; stopMs?: number; dispose?: boolean; want: string };
    const cases: Record<string, Case> = {
      "답이 옴": { answer: { ok: true, text: "워커 멈춰 줘" }, want: "워커 멈춰 줘" },
      "앱이 실패": { answer: { ok: false, error: "x" }, want: "워커 멈춰 줘" },
      "보내기 실패": { throws: true, want: "워커 멈춰 줘" },
      "답이 없음": { want: "워커 멈춰 줘" },
      "주 엔진이 말을 못 들음": { main: { ok: false, reason: "no_speech" }, want: "(no_speech)" },
      "주 엔진 실패": { main: { ok: false, reason: "engine_error" }, answer: { ok: true, text: "애플 결과" }, want: "애플 결과" },
      "주 엔진이 도는 중 취소": { mainMs: 100, stopMs: 30, want: "(aborted)" },
      "Apple을 기다리는 중 취소": { stopMs: 30, want: "(aborted)" },
      "정리": { dispose: true, want: "워커 멈춰 줘" },
    };
    for (const [name, c] of Object.entries(cases)) {
      let given = "";
      setup(c.main ?? said("워커 멈춰 줘"), undefined, c.mainMs);
      const stt: Stt = createStt({
        config: configOf({ engine: "fake" }).stt,
        send: (m) => {
          given = m.wav;
          assert.equal(statSync(given).mode & 0o777, 0o600);
          const b = readFileSync(given);
          const pad = Buffer.alloc(RATE * 0.3 * 2);
          assert.deepEqual(b, encodeWav(new Int16Array(Uint8Array.from(Buffer.concat([pad, encodeWav(samples).subarray(44), pad])).buffer)), name);
          if (c.throws) throw new Error("끊김");
          if (c.answer) setTimeout(() => stt.handle({ t: "apple_stt", reqId: m.reqId, ok: true, ...c.answer }), 5);
        },
      });
      const stop = new AbortController();
      const r = stt.transcribe(path, opt("command", [], stop.signal));
      if (c.stopMs !== undefined) setTimeout(() => stop.abort(), c.stopMs);
      if (c.dispose) {
        await until(() => given !== "", "요청");
        await stt.dispose();
        assert.equal(existsSync(given), false, `${name}: dispose 뒤`);
      }
      assert.equal(text(await r), c.want, name);
      assert.notEqual(given, "", name);
      assert.notEqual(given, path, name);
      assert.equal(existsSync(given), false, name);
      assert.ok(existsSync(path), "원래 녹음은 지우지 않는다");
    }
  });
  test("임시 파일을 만들지 못하면 Apple 없이 주 결과를 쓴다", async () => {
    const { stt, calls } = setup(said("워커 멈춰 줘"), { ok: true, text: "다른 글" });
    const old = process.env.TMPDIR;
    process.env.TMPDIR = join(dir, "없는 폴더");
    try {
      const r = await stt.transcribe(wav(), opt());
      assert.equal(text(r), "워커 멈춰 줘");
      assert.equal(altOf(r), undefined);
    } finally {
      if (old === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = old;
    }
    assert.equal(calls.apple, 0);
  });
  test("목록에 없는 이름은 기록하고 whisper를 쓴다", () => {
    const file = join(dir, "config-cloud.json");
    const logs: string[] = [];
    for (const engine of ["cloud", "toString", 3]) {
      writeFileSync(file, JSON.stringify({ stt: { engine } }));
      assert.equal(loadConfig({ env: { ORCA_VOICE_CONFIG: file }, log: (l) => logs.push(l) }).stt.engine, "whisper");
    }
    assert.equal(logs.filter((l) => l.includes("stt.engine")).length, 3);
  });
  test("apple을 고르면 앱에 부탁하고, 실패해도 두 번 묻지 않는다", async () => {
    let asked = 0;
    const stt: Stt = createStt({
      config: configOf({ engine: "apple" }).stt,
      send: (m) => (asked++, stt.handle({ t: "apple_stt", reqId: m.reqId, ok: false, error: "x" })),
    });
    assert.equal(text(await stt.transcribe(wav(), opt())), "(engine_error)");
    assert.equal(asked, 1);
  });
  test("무음과 일정한 소음은 엔진에 보내지 않는다", async () => {
    const { stt, calls } = setup({ ok: true, text: "감사합니다", ms: 1 });
    for (const s of [new Int16Array(32_000), new Int16Array(0), noise("white", 0.1, 2), noise("brown", 0.1, 2), noise("white", 0.001, 1)]) {
      assert.equal(text(await stt.transcribe(wav(s), opt())), "(no_speech)");
    }
    assert.deepEqual(calls, { engine: 0, apple: 0 });
  });
  test("지어낸 문구는 Apple도 말을 들었을 때만 믿는다", async () => {
    const said: SttResult = { ok: true, text: "감사합니다.", ms: 1 };
    assert.equal(text(await setup(said, { ok: true, text: "감사합니다" }).stt.transcribe(wav(), opt())), "감사합니다.");
    assert.equal(text(await setup(said, { ok: true, text: "" }).stt.transcribe(wav(), opt())), "(no_speech)");
    assert.equal(text(await setup(said, { ok: false }).stt.transcribe(wav(), opt())), "(no_speech)");
  });
  test("엔진이 실패하면 Apple로 받아 적는다", async () => {
    for (const reason of ["engine_error", "timeout"] as const) {
      assert.equal(text(await setup({ ok: false, reason }, { ok: true, text: "애플 결과" }).stt.transcribe(wav(), opt())), "애플 결과");
      assert.equal(text(await setup({ ok: false, reason }).stt.transcribe(wav(), opt())), `(${reason})`);
    }
    for (const reason of ["no_speech", "aborted"] as const) {
      const { stt } = setup({ ok: false, reason }, { ok: true, text: "애플 결과" });
      assert.equal(text(await stt.transcribe(wav(), opt())), `(${reason})`);
    }
  });
  test("승인은 Apple로 대신하지 않는다", async () => {
    const { stt, calls } = setup({ ok: false, reason: "engine_error" }, { ok: true, text: "승인합니다" });
    assert.equal(text(await stt.transcribe(wav(), opt("approval"))), "(engine_error)");
    assert.equal(calls.apple, 0);
    const other = setup(said("승인합니다"), { ok: true, text: "승인 안 합니다" });
    assert.deepEqual(await other.stt.transcribe(wav(), opt("approval")), said("승인합니다"));
    assert.equal(other.calls.apple, 0);
  });
  test("whisper-server를 띄우지 못해도 Apple로 받아 적는다", async () => {
    const fake = new Fake({ failStart: true });
    const config = configOf({ whisper: { server: FAKE, model: fake.model } });
    const stt: Stt = createStt({
      config: config.stt,
      send: (m) => stt.handle({ t: "apple_stt", reqId: m.reqId, ok: true, text: "애플 결과" }),
    });
    assert.equal(stt.id, "whisper");
    assert.equal(text(await stt.transcribe(wav(), opt())), "애플 결과");
    await stt.dispose();
  });
  test("녹음을 읽을 수 없으면 engine_error", async () => {
    const { stt, calls } = setup({ ok: true, text: "x", ms: 1 });
    assert.equal(text(await stt.transcribe("/없는/파일.wav", opt())), "(engine_error)");
    assert.equal(calls.engine, 0);
  });
});
