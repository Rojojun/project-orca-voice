import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { Player, createTtsEngine, ttsEngines } from "../src/speech/player.ts";
import { SpeechQueue, applySpeechEffect } from "../src/speech/queue.ts";
import { MS_PER_CHAR, speakable } from "../src/speech/speakable.ts";
import { SentenceSplitter } from "../src/speech/splitter.ts";
import type { PlayEvent, SpeechItem, SpeechSource, TtsEngine, TtsResult } from "../src/speech/types.ts";

// ---- 문장 분할 ----

/** 통째로, 한 글자씩, 세 글자씩 넣어 결과가 모두 같은지 확인한다. */
function split(text: string): string[] {
  const run = (n: number) => {
    const s = new SentenceSplitter();
    const out: string[] = [];
    for (let i = 0; i < text.length; i += n) out.push(...s.push(text.slice(i, i + n)));
    return [...out, ...s.flush()];
  };
  const whole = run(Math.max(1, text.length));
  assert.deepEqual(run(1), whole);
  assert.deepEqual(run(3), whole);
  return whole;
}

describe("문장 분할", () => {
  test("마침표, 물음표, 느낌표, 줄바꿈에서 끊는다", () => {
    assert.deepEqual(split("워커가 둘이에요. 하나는 끝났습니다. 더 볼까요? 좋아요! 네\n다음 줄"), [
      "워커가 둘이에요.", "하나는 끝났습니다.", "더 볼까요?", "좋아요!", "네", "다음 줄",
    ]);
    assert.deepEqual(split("끝났어요.이어서 봅니다.정말요?네"), ["끝났어요.", "이어서 봅니다.", "정말요?", "네"]);
  });
  test("소수점에서 끊지 않는다", () => {
    assert.deepEqual(split("평균 3.5초이고 최대 12.75초예요. 끝."), ["평균 3.5초이고 최대 12.75초예요.", "끝."]);
  });
  test("파일 확장자에서 끊지 않는다", () => {
    assert.deepEqual(split("machine.ts와 개요.md를 고쳤어요. main.test.ts도요."), ["machine.ts와 개요.md를 고쳤어요.", "main.test.ts도요."]);
  });
  test("버전 번호와 도메인에서 끊지 않는다", () => {
    assert.deepEqual(split("v2.1.355를 써요. nginx.org를 보세요."), ["v2.1.355를 써요.", "nginx.org를 보세요."]);
  });
  test("번호 목록과 줄임말에서 끊지 않고, 닫는 따옴표는 앞 문장에 붙인다", () => {
    assert.deepEqual(split("1. 빌드해요.\n2. 시험해요."), ["1. 빌드해요.", "2. 시험해요."]);
    assert.deepEqual(split("도구(e.g. orca)를 써요."), ["도구(e.g. orca)를 써요."]);
    assert.deepEqual(split('"끝났어요." 라고 해요. "됐어요."라고도 해요.'), ['"끝났어요."', "라고 해요.", '"됐어요."라고도 해요.']);
  });
  test("첫 문장만, 40자를 넘을 때만 쉼표에서 끊는다", () => {
    const long = "지금 돌고 있는 워커는 모두 세 개이고 그중 로그인 워커가 가장 오래됐는데, 아직 시험을 돌리는 중이에요.";
    assert.deepEqual(split(long), ["지금 돌고 있는 워커는 모두 세 개이고 그중 로그인 워커가 가장 오래됐는데,", "아직 시험을 돌리는 중이에요."]);
    assert.deepEqual(split(`네. ${long}`), ["네.", long]);
    assert.deepEqual(split("네, 짧은 문장이에요."), ["네, 짧은 문장이에요."]);
    const numbers = "이번 시험에서 처리한 요청은 모두 합쳐서 정확히 1,234,567건이었고 실패한 것은 없었습니다.";
    assert.deepEqual(split(numbers), [numbers]);
  });
  test("코드 블록과 표는 통째로 한 조각이다", () => {
    assert.deepEqual(split("이렇게요.\n```ts\nconst a = 1. ;\n\nfoo();\n```\n됐어요."), ["이렇게요.", "```ts\nconst a = 1. ;\n\nfoo();\n```", "됐어요."]);
    assert.deepEqual(split("표예요.\n| a | b |\n|---|---|\n| 1. | 2 |\n끝이에요."), ["표예요.", "| a | b |\n|---|---|\n| 1. | 2 |", "끝이에요."]);
  });
  test("문장이 끝난 것이 확실해지는 즉시 내보내고, flush 뒤에는 새 답으로 시작한다", () => {
    const s = new SentenceSplitter();
    assert.deepEqual(s.push("끝났어요."), []);
    assert.deepEqual(s.push(" "), ["끝났어요."]);
    assert.deepEqual(s.push("더 있어요"), []);
    assert.deepEqual(s.flush(), ["더 있어요"]);
    assert.deepEqual(s.flush(), []);
    assert.deepEqual(split("...\n---\n네."), ["네."]);
  });
});

describe("듣기 좋게 바꾸기", () => {
  const cases: [string, string, string][] = [
    ["코드 블록은 읽지 않는다", "```ts\nfoo()\n```", ""],
    ["표", "| a | b |\n|---|---|\n| 1 | 2 |", ""],
    ["절대 경로", "/Users/me/dev/orca/machine.ts를 고쳤어요.", "machine.ts를 고쳤어요."],
    ["상대 경로", "daemon/src/speech/queue.ts예요.", "queue.ts예요."],
    ["홈 경로와 공백", "`~/Library/Application Support/orca-voice/config.json`에 있어요.", "config.json에 있어요."],
    ["경로가 아닌 빗금", "읽기/쓰기/실행, 2026/12/22, feature/login", "읽기/쓰기/실행, 2026/12/22, feature/login"],
    ["URL", "https://www.example.com:8080/a/b?c=1#d를 보세요.", "example.com를 보세요."],
    ["링크", "[공식 문서](https://nginx.org/en/docs/)를 보세요.", "공식 문서를 보세요."],
    ["커밋 해시", "커밋 a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0을 올렸어요. 9f8e7d6이에요.", "커밋 a1b2을 올렸어요. 9f8e이에요."],
    ["해시가 아닌 수", "요청 12345678건", "요청 12345678건"],
    ["마크다운", "## **중요**: `git rebase`를 *먼저* ~~안~~ 해요", "중요: git rebase를 먼저 안 해요"],
    ["목록과 인용", "- [ ] 할 일\n> 인용", "할 일 인용"],
    ["밑줄 있는 이름", "snake_case_name과 2 * 3", "snake_case_name과 2 * 3"],
    ["읽을 것 없음", "---", ""],
  ];
  for (const [name, input, expected] of cases) {
    test(name, () => assert.equal(speakable(input), expected));
  }
});

// ---- 대기열과 재생기 ----

type Sent = { t: string; id?: string; text?: string; wav?: string };

/** 가짜 앱까지 붙인 재생 경로. 엔진만 바꿔 같은 시나리오를 돌린다. */
class Rig {
  now = 10_000;
  sent: Sent[] = [];
  events: PlayEvent[] = [];
  removed: string[] = [];
  queue: SpeechQueue;
  player: Player;
  /** 앱이 재생 중인 문장 */
  playing: string | null = null;
  overlap = false;

  constructor(engine: TtsEngine) {
    this.player = new Player({
      engine,
      now: () => this.now,
      removeWav: (p) => this.removed.push(p),
      emit: (e) => this.queue.handle(e),
      send: (m) => {
        this.sent.push(m);
        if (m.t === "stop") return;
        if (this.playing) this.overlap = true;
        this.playing = m.id;
      },
    });
    this.queue = new SpeechQueue({ player: this.player, now: () => this.now, emit: (e) => this.events.push(e) });
    this.queue.beginTurn("t1");
  }
  add(id: string, source: SpeechSource = "main", text = `${id} 문장입니다.`, turnId = "t1"): void {
    this.queue.enqueue({ id, turnId, text, source });
  }
  start(id: string): void {
    assert.equal(this.playing, id);
    this.player.handle({ t: "play_started", id, at: this.now });
  }
  end(id: string, outcome: "done" | "stopped" | "failed" = "done"): void {
    assert.equal(this.playing, id);
    this.playing = null;
    this.player.handle({ t: "play_ended", id, at: this.now, outcome });
  }
  plays(): string[] {
    return this.sent.filter((m) => m.t !== "stop").map((m) => m.id!);
  }
  stops(): number {
    return this.sent.filter((m) => m.t === "stop").length;
  }
  log(): string[] {
    return this.events.map((e) => (e.t === "play_started" ? `${e.id} 시작 ${e.at}` : `${e.id} ${e.outcome} ${e.at}`));
  }
}

const text = (): TtsEngine => createTtsEngine("system");

/** 파일을 만드는 가짜 엔진 */
function fakeFile(synth?: (t: string, signal: AbortSignal) => Promise<TtsResult>) {
  const calls: string[] = [];
  const aborted: string[] = [];
  const engine: TtsEngine = {
    id: "fake-file",
    kind: "file",
    prepare: async () => {},
    dispose: async () => {},
    synthesize: async (t, signal) => {
      calls.push(t);
      signal.addEventListener("abort", () => aborted.push(t));
      return synth ? synth(t, signal) : { ok: true, wav: `/tts/${t}.wav` };
    },
  };
  return { engine, calls, aborted };
}

describe("재생 대기열", () => {
  test("앞 문장이 끝난 뒤에만 다음 문장을 보낸다", () => {
    const r = new Rig(text());
    r.add("a"); r.add("b"); r.add("c");
    assert.deepEqual(r.plays(), ["a"]);
    r.start("a"); r.end("a");
    r.start("b"); r.end("b", "failed"); // 실패해도 다음으로 넘어간다.
    assert.deepEqual(r.plays(), ["a", "b", "c"]);
  });
  test("다른 턴의 문장은 재생하지 않는다", () => {
    const r = new Rig(text());
    r.add("x", "main", "다른 턴", "t0");
    r.add("a"); r.add("b"); r.start("a");
    r.queue.beginTurn("t2");
    r.add("late"); r.add("late-f", "filler");
    r.add("n", "main", "새 답", "t2");
    assert.equal(r.stops(), 1);
    r.end("a", "stopped");
    assert.deepEqual(r.plays(), ["a", "n"]);
  });
  test("주 답변이 오면 시작하지 않은 공백 문장을 모두 버린다", () => {
    const r = new Rig(text());
    r.add("f1", "filler"); r.start("f1"); r.add("f2", "filler"); r.add("f3", "filler");
    r.add("m1"); r.end("f1");
    assert.deepEqual(r.plays(), ["f1", "m1"]);
    const s = new Rig(text()); // 앱에 보냈지만 재생 시작을 듣지 못한 문장도 버린다.
    s.add("f1", "filler"); s.add("m1");
    assert.equal(s.stops(), 1);
    s.end("f1", "stopped");
    assert.deepEqual(s.plays(), ["f1", "m1"]);
  });
  test("재생 중인 공백 문장은 1.5초 넘게 남았으면 멈추고, 아니면 끝까지 둔다", () => {
    const run = (elapsed: number) => {
      const r = new Rig(text());
      r.add("f1", "filler", "가".repeat(20));
      r.start("f1");
      r.now += elapsed;
      r.add("m1");
      assert.deepEqual(r.plays(), ["f1"]); // 어느 쪽이든 끝나기 전에는 주 답변을 틀지 않는다.
      return r.stops();
    };
    const limit = 20 * MS_PER_CHAR - 1_500; // 이때 꼭 1.5초가 남는다.
    assert.equal(run(limit - 1), 1);
    assert.equal(run(limit), 0);
  });
  test("주 답변이 있으면 늦은 공백 문장을 받지 않고, 다 읽은 뒤에는 받는다", () => {
    const r = new Rig(text());
    r.add("m1"); r.add("f1", "filler"); r.start("m1"); r.add("f2", "filler"); r.end("m1");
    assert.deepEqual(r.plays(), ["m1"]);
    r.add("f3", "filler");
    assert.deepEqual(r.plays(), ["m1", "f3"]);
  });
  test("보관하면 공백 문장은 버리고, 풀면 끊긴 문장부터 다시 읽는다", () => {
    const r = new Rig(text());
    r.add("m1"); r.add("m2"); r.start("m1");
    r.queue.hold(); r.end("m1", "stopped"); r.add("m3");
    assert.deepEqual(r.plays(), ["m1"]);
    r.queue.resume(); r.start("m1"); r.end("m1"); r.end("m2");
    assert.deepEqual(r.plays(), ["m1", "m1", "m2", "m3"]);
    const f = new Rig(text());
    f.add("f1", "filler"); f.start("f1"); f.queue.hold(); f.end("f1", "stopped"); f.queue.resume();
    assert.deepEqual(f.plays(), ["f1"]);
  });
  test("보관하는 순간 다 읽은 문장은 다시 읽지 않는다", () => {
    const r = new Rig(text());
    r.add("m1"); r.add("m2"); r.start("m1"); r.queue.hold(); r.end("m1", "done"); r.queue.resume();
    assert.deepEqual(r.plays(), ["m1", "m2"]);
  });
  test("멈춘 것이 끝나기 전에 풀거나 새로 넣어도 겹치지 않는다", () => {
    const r = new Rig(text());
    r.add("m1"); r.start("m1"); r.queue.hold(); r.queue.resume();
    assert.deepEqual(r.plays(), ["m1"]);
    r.end("m1", "stopped");
    assert.deepEqual(r.plays(), ["m1", "m1"]);
    r.queue.clear(); r.add("m2");
    assert.deepEqual(r.plays(), ["m1", "m1"]);
    r.end("m1", "stopped");
    assert.deepEqual(r.plays(), ["m1", "m1", "m2"]);
    assert.equal(r.overlap, false);
  });
  test("앱이 먼저 멈춘 것을 알려도 hold가 오기 전에 다음 문장을 틀지 않는다", () => {
    const r = new Rig(text());
    r.add("m1"); r.add("m2"); r.start("m1"); r.end("m1", "stopped");
    assert.deepEqual(r.plays(), ["m1"]);
    r.queue.hold(); r.queue.resume();
    assert.deepEqual(r.plays(), ["m1", "m1"]);
    const c = new Rig(text());
    c.add("m1"); c.add("m2"); c.start("m1"); c.end("m1", "stopped"); c.queue.clear(); c.add("m3");
    assert.deepEqual(c.plays(), ["m1", "m3"]);
  });
  test("상태 기계의 효과를 실행하고, focus가 재생기까지 간다", () => {
    const played: SpeechItem[] = [];
    const q = new SpeechQueue({
      now: () => 0, emit: () => {},
      player: { play: (i) => played.push(i), stop: () => {}, prefetch: () => {} },
    });
    assert.equal(applySpeechEffect(q, { t: "send_turn", turnId: "t1", text: "", origin: "user" }), false);
    assert.equal(applySpeechEffect(q, { t: "enqueue", id: "a", turnId: "t1", text: "가", source: "main", focus: "s1" }), true);
    assert.deepEqual(played, [{ id: "a", turnId: "t1", text: "가", source: "main", focus: "s1" }]);
    for (const t of ["hold_queue", "resume_queue", "clear_queue"] as const) assert.equal(applySpeechEffect(q, { t }), true);
    assert.equal(applySpeechEffect(q, { t: "sound", name: "x" }), false);
  });
});

describe("TTS 엔진 교체", () => {
  test("등록 목록에 더한 엔진을 id로 고르고, 모르는 id는 오류다", () => {
    const { engine } = fakeFile();
    assert.equal(createTtsEngine("fake-file", { ...ttsEngines, "fake-file": () => engine }), engine);
    assert.equal(createTtsEngine("system").kind, "text");
    assert.throws(() => createTtsEngine("없음"), /모르는 TTS 엔진/);
    assert.throws(() => createTtsEngine("toString"), /모르는 TTS 엔진/);
  });

  test("text형은 play, file형은 play_audio를 보내고 메시지 형식은 표와 같다", async () => {
    const a = new Rig(text());
    a.add("m1", "main", "안녕");
    assert.deepEqual(a.sent, [{ t: "play", id: "m1", text: "안녕" }]);
    const b = new Rig(fakeFile().engine);
    b.add("m1", "main", "안녕");
    await tick();
    assert.deepEqual(b.sent, [{ t: "play_audio", id: "m1", wav: "/tts/안녕.wav" }]);
  });

  test("재생 시각, 중단, 보관, 다시 읽기, 실패가 두 종류에서 똑같이 처리된다", async () => {
    const scenario = async (engine: TtsEngine) => {
      const r = new Rig(engine);
      r.add("m1"); r.add("m2"); r.add("m3"); await tick();
      r.now = 1; r.start("m1"); r.now = 2; r.end("m1"); await tick();
      r.now = 3; r.start("m2"); r.queue.hold(); r.now = 4; r.end("m2", "stopped"); await tick();
      r.queue.resume(); await tick();
      r.now = 5; r.start("m2"); r.now = 6; r.end("m2"); await tick();
      r.now = 7; r.start("m3"); r.now = 8; r.end("m3", "failed"); await tick();
      r.add("m4"); await tick();
      r.now = 9; r.start("m4"); r.queue.clear(); r.now = 10; r.end("m4", "stopped"); await tick();
      assert.equal(r.overlap, false);
      return { log: r.log(), plays: r.plays(), stops: r.stops() };
    };
    const a = await scenario(text());
    const b = await scenario(fakeFile().engine);
    assert.deepEqual(b, a);
    assert.deepEqual(a.log, [
      "m1 시작 1", "m1 done 2", "m2 시작 3", "m2 시작 5", "m2 done 6", "m3 시작 7", "m3 failed 8", "m4 시작 9",
    ]);
    assert.equal(a.stops, 2);
  });

  test("현재 문장을 재생하는 동안 다음 문장 하나를 미리 만들고, 재생이 끝난 WAV를 지운다", async () => {
    const f = fakeFile();
    const r = new Rig(f.engine);
    r.add("a", "main", "가"); r.add("b", "main", "나"); r.add("c", "main", "다");
    await tick();
    assert.deepEqual(f.calls, ["가", "나"]);
    r.start("a"); r.end("a"); await tick();
    assert.deepEqual(f.calls, ["가", "나", "다"]); // "나"를 두 번 만들지 않는다.
    assert.deepEqual(r.plays(), ["a", "b"]);
    assert.deepEqual(r.removed, ["/tts/가.wav"]);
    r.queue.clear(); r.end("b", "stopped"); await tick();
    assert.deepEqual(r.removed.toSorted(), ["/tts/가.wav", "/tts/나.wav", "/tts/다.wav"].toSorted());
    assert.deepEqual(f.aborted, ["다"]);
  });

  test("만드는 중에 멈추면 합성을 취소하고 앱에 아무것도 보내지 않으며, 늦은 WAV는 지운다", async () => {
    const gate = Promise.withResolvers<TtsResult>();
    const f = fakeFile((t) => (t === "가" ? gate.promise : Promise.resolve({ ok: true, wav: "/tts/새.wav" })));
    const r = new Rig(f.engine);
    r.add("a", "main", "가");
    r.queue.clear();
    assert.deepEqual(f.aborted, ["가"]);
    r.add("b", "main", "새 답");
    gate.resolve({ ok: true, wav: "/tts/늦음.wav" });
    await tick();
    assert.deepEqual(r.sent, [{ t: "play_audio", id: "b", wav: "/tts/새.wav" }]);
    assert.deepEqual(r.removed, ["/tts/늦음.wav"]);
  });

  test("합성에 실패하거나 엔진이 예외를 던지면 시스템 음성으로 그 문장을 읽는다", async () => {
    for (const synth of [
      async (): Promise<TtsResult> => ({ ok: false, reason: "engine_error" }),
      async (): Promise<TtsResult> => { throw new Error("고장"); },
    ]) {
      const r = new Rig(fakeFile(synth).engine);
      r.add("a", "main", "가");
      await tick();
      assert.deepEqual(r.sent, [{ t: "play", id: "a", text: "가" }]);
      r.start("a"); r.end("a");
      assert.deepEqual(r.removed, []);
    }
  });
});
