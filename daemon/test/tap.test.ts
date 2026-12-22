// 톡 눌러 말하기(D15). 상태 기계는 가짜 시계로, 데몬은 가짜 앱을 붙여 시험한다.
import assert from "node:assert/strict";
import { join } from "node:path";
import { describe, test } from "node:test";
import { DEFAULTS } from "../src/config.ts";
import { SAY, step } from "../src/machine.ts";
import type { MachineEvent, StateName, TimerName } from "../src/machine.ts";
import { parseAppLine, toMachineEvent } from "../src/protocol.ts";
import { DaemonRig } from "../testkit/daemon.ts";
import { CONFIG, Driver } from "../testkit/driver.ts";

const d = () => new Driver();
const CUES = { ...CONFIG, backchannel: true };

/** 가짜 시계. 상태 기계가 건 타이머를 시각에 맞춰 울린다. */
class Clock {
  x: Driver;
  #timers = new Map<TimerName, { at: number; key: string }>();
  constructor(x: Driver) {
    this.x = x;
  }
  send(e: MachineEvent): this {
    this.x.send(e);
    for (const f of this.x.fx) {
      if (f.t === "start_timer") this.#timers.set(f.name, { at: this.x.now + f.ms, key: f.key });
      if (f.t === "cancel_timer") this.#timers.delete(f.name);
    }
    return this;
  }
  /** ms만큼 흐르는 동안 때가 된 타이머를 차례로 울린다. */
  pass(ms: number): this {
    const until = this.x.now + ms;
    for (;;) {
      const next = [...this.#timers].filter(([, t]) => t.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      const [name, { at, key }] = next;
      this.#timers.delete(name);
      this.x.now = at;
      this.send({ t: "timer", name, key });
    }
    this.x.now = until;
    return this;
  }
}

describe("톡의 뜻은 누른 순간의 상태가 정한다", () => {
  // 쉬는 중의 톡만 듣기를 시작한다. 나머지는 지금까지처럼 멈춤이나 취소다.
  const table: [StateName, (x: Driver) => Driver, boolean, StateName][] = [
    ["Idle", (x) => x, true, "Listening"],
    ["Transcribing", (x) => x.key().rec(), false, "Idle"],
    ["Thinking", (x) => x.thinking(), false, "Idle"],
    ["Speaking", (x) => x.speaking(), false, "Idle"],
    ["Asking", (x) => x.asking().started(), false, "Speaking"],
    ["AwaitAnswer", (x) => x.awaiting(), false, "Speaking"],
    ["Judging", (x) => x.judging(), false, "Speaking"],
    ["Grace", (x) => x.grace(), false, "Speaking"],
    ["Executing", (x) => x.executing(), false, "Idle"],
  ];
  for (const [from, setup, on, after] of table) {
    test(`${from}: ${on ? "듣기 시작" : "멈춤"}`, () => {
      const x = setup(d()).is(from);
      x.key().tapped();
      assert.deepEqual(x.fx, [{ t: "listen", at: x.now, on }]);
      if (on) return void x.is(after);
      x.tap().is(after); // 앱은 on이 거짓이면 짧은 녹음을 바로 끝낸다.
      assert.equal(x.all.some((e) => e.t === "execute"), from === "Executing");
    });
  }

  test("승인 절차의 톡은 언제나 취소이고, 실행으로 이어지지 않는다", () => {
    for (const setup of [(x: Driver) => x.asking().started(), (x: Driver) => x.awaiting(), (x: Driver) => x.judging(), (x: Driver) => x.grace()]) {
      const x = setup(d()).key().tapped().tap();
      assert.equal(x.all.filter((e) => e.t === "cancel_action").length, 1);
      assert.deepEqual(x.executed(), []);
    }
  });

  test("판정이나 유예 중에 멈추면 취소했다고 한 번 말한다. 새로 말하면 그 말에 바로 답한다", () => {
    for (const setup of [(x: Driver) => x.judging(), (x: Driver) => x.grace()]) {
      const said = (x: Driver): string[] => x.all.flatMap((e) => (e.t === "enqueue" ? [e.text] : [])).filter((s) => /취소/.test(s));
      // 톡, 말 없이 길게 누름, 앱이 조용하다고 한 녹음
      for (const stop of [(x: Driver) => x.tap(), (x: Driver) => x.rec().sttFail("no_speech"), (x: Driver) => x.silence(), (x: Driver) => x.rec().key().tap()]) {
        const x = setup(d()).key();
        assert.deepEqual(said(x), []);
        stop(x).is("Speaking");
        assert.deepEqual(said(x), [SAY.cancelled]);
        x.played().is("Idle").key().tap().is("Idle"); // 다음 톡에는 되풀이하지 않는다.
        assert.deepEqual([said(x), x.executed()], [[SAY.cancelled], []]);
      }
      const lost = setup(d()).key().rec().sttFail("engine_error").is("Speaking");
      assert.deepEqual(said(lost), [SAY.answerNotHeard]);
      const mic = setup(d()).key().send({ t: "mic_error", reason: "failed" });
      assert.deepEqual(said(mic), [`${SAY.micFailed} ${SAY.cancelled}`]);
      const more = setup(d()).key().rec().stt("그 전에 로그부터 보여 줘").is("Thinking");
      assert.deepEqual([said(more), more.executed()], [[], []]);
      more.main("m1").started("m1").key().tap().is("Idle");
      assert.deepEqual(said(more), []);
    }
  });

  test("누르지 않은 톡과 늦은 톡은 듣기를 시작하지 않는다", () => {
    assert.equal(d().tapped().one("listen").on, false);
    assert.equal(d().key().rec().tapped().one("listen").on, false);
  });
});

describe("듣는 동안과 끝난 뒤", () => {
  test("말이 끝나면 길게 눌러 말한 것과 똑같이 받아 적고 답한다", () => {
    const x = new Driver(CUES).key().tapped().rec(4_200).is("Transcribing");
    assert.notEqual(x.one("backchannel").turnId, null);
    x.stt("워커들 뭐 해?").is("Thinking");
    assert.equal(x.one("send_turn").text, "워커들 뭐 해?");
  });

  test("아무 말이 없으면 말하지 않고 쉬는 상태로 돌아가며 녹음을 지운다", () => {
    const x = new Driver(CUES).key().tapped().silence().is("Idle").none("enqueue", "transcribe", "backchannel", "sound");
    assert.equal(x.get("discard_wav").length, 1);
    assert.equal(x.one("hud").state, "idle");
  });

  test("소리는 있었지만 말이 아니었어도 조용히 그만둔다. 길게 눌렀을 때는 지금처럼 알린다", () => {
    d().key().tapped().rec(3_000).sttFail("no_speech").is("Idle").none("enqueue");
    assert.equal(d().key().rec(3_000).sttFail("no_speech").is("Speaking").one("enqueue").text, "잘 듣지 못했습니다.");
    // 받아쓰기가 고장 난 것은 숨기지 않는다.
    assert.equal(d().key().tapped().rec(3_000).sttFail("engine_error").one("enqueue").text, "잘 듣지 못했습니다.");
  });

  test("앞의 톡이 다음에 길게 누른 말에 영향을 주지 않는다", () => {
    const x = d().key().tapped().silence().key().rec().sttFail("no_speech");
    assert.equal(x.one("enqueue").text, "잘 듣지 못했습니다.");
    const y = d().key().tapped().send({ t: "mic_error", reason: "failed" }).is("Speaking").played().is("Idle");
    assert.equal(y.key().rec().sttFail("no_speech").one("enqueue").text, "잘 듣지 못했습니다.");
  });

  test("듣는 동안 온 소식과 승인 요청은 기다렸다가, 조용히 그만두면 바로 꺼낸다", () => {
    const x = d().key().tapped().notice("워커가 끝났어요").propose().is("Listening");
    assert.deepEqual(x.fx, []);
    x.silence().is("Asking").played().is("AwaitAnswer");
  });

  test("60초를 채우면 앞부분까지만 들었다고 말한다", () => {
    const x = d().key().tapped().rec(60_000).stt("긴 말").is("Thinking");
    assert.match(x.one("enqueue").text, /앞부분까지만/);
  });
});

describe("가짜 시계로 이어 본 한 번의 대화", () => {
  test("톡으로 묻고, 듣다가 톡으로 멈추고, 다시 톡으로 묻는다", () => {
    const x = d();
    const c = new Clock(x);
    const tap = () => {
      c.send({ t: "key_down", at: x.now }).pass(90);
      c.send({ t: "tapped", at: x.now });
      return x.one("listen").on;
    };
    assert.equal(tap(), true);
    c.pass(30_000); // 오래 말해도 상태 기계의 타이머가 끊지 않는다.
    x.is("Listening");
    c.send({ t: "recorded", wav: "/a", ms: 30_090, peakRms: 0.1 }).pass(900);
    x.stt("설명해 줘").main("m1", "첫 문장입니다.").started("m1").is("Speaking");
    c.pass(400);
    assert.equal(tap(), false);
    x.ended("m1", "stopped");
    c.send({ t: "recorded", wav: "/b", ms: 90, peakRms: 0.01 });
    x.is("Idle");
    c.pass(200);
    assert.equal(tap(), true);
    c.send({ t: "recorded", wav: "/c", ms: 2_500, peakRms: 0.1 });
    x.is("Transcribing");
    c.pass(10_000); // 받아쓰기가 오지 않으면 전과 같이 10초 뒤에 안내한다.
    assert.equal(x.is("Speaking").one("enqueue").text, "잘 듣지 못했습니다.");
  });

  test("승인을 기다리는 동안의 톡은 취소이고, 20초를 다 보내도 실행되지 않는다", () => {
    const x = d().awaiting();
    const c = new Clock(x);
    c.send({ t: "key_down", at: x.now }).send({ t: "tapped", at: x.now }).send({ t: "recorded", wav: "/a", ms: 90, peakRms: 0 }).pass(200_000);
    assert.deepEqual(x.executed(), []);
    assert.equal(x.last("cancel_action").why, "tap");
  });

  test("말이 끝나고 0.5초 안의 톡은 그 말을 멈추려던 것이라 듣기를 시작하지 않는다. 길게 누르면 듣는다", () => {
    const ended = () => d().speaking().done().ended("m1").is("Idle");
    for (const [after, on] of [[0, false], [499, false], [500, true]] as const) {
      const x = ended();
      x.now += after;
      assert.equal(x.key().tapped().one("listen").on, on, `${after}ms`);
      if (!on) x.tap().is("Idle").none("transcribe", "enqueue");
    }
    ended().key().rec().is("Transcribing");
  });

  test("tapped를 섞은 무작위 이벤트에서도 톡은 쉬는 중에 누른 때에만 듣기를 시작한다", () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) % n;
    let on = 0;
    for (let round = 0; round < 300; round++) {
      let s = d().state;
      let pressedFrom: StateName | null = null;
      let [spokenAt, at] = [-Infinity, 0];
      for (let n = 0; n < 100; n++) {
        const i = (at += [10, 300, 900][rnd(3)]!);
        const events: MachineEvent[] = [
          { t: "key_down", at: i }, { t: "tapped", at: i }, { t: "tapped", at: i },
          { t: "recorded", wav: `/${i}`, ms: [90, 900][rnd(2)]!, peakRms: 0.1, ...(rnd(3) === 0 ? { silent: true } : {}) },
          { t: "stt_result", reqId: s.sttReqId ?? "", result: rnd(2) ? { ok: true, text: "말", ms: 1 } : { ok: false, reason: "no_speech" } },
          { t: "turn_done", turnId: s.turn?.id ?? "" }, { t: "notice", id: "n", text: "소식" },
          { t: "action_proposed", actionId: `a${i}`, question: "할까요?", label: "push" },
          { t: "play_ended", id: s.speech[0]?.id ?? "", at: i, outcome: "done" },
          { t: "judged", actionId: s.action?.id ?? "", verdict: "approve" },
          { t: "timer", name: "grace", key: s.timers.grace ?? "" },
        ];
        const e = events[rnd(events.length)]!;
        const listening = s.name === "Listening" || s.name === "ConfirmListening";
        if (e.t === "key_down" && !listening) pressedFrom = s.name === "Idle" && i - spokenAt < 500 ? "Speaking" : s.name;
        if (e.t === "play_ended" && s.speech.some((x) => x.id === e.id)) spokenAt = i;
        const r = step(s, e);
        for (const f of r.effects) {
          if (f.t !== "listen") continue;
          assert.equal(f.on, s.name === "Listening" && pressedFrom === "Idle", `${s.name}, 누른 때 ${pressedFrom}`);
          if (f.on) on++;
        }
        s = r.state;
      }
    }
    assert.ok(on > 100, `듣기를 시작한 경우가 너무 적다: ${on}`);
  });
});

test("승인을 묻는 창에는 읽지 않는 대상의 자세한 정보도 보이고, 실행하지 않은 일은 했다고 말하지 않는다", () => {
  const x = d().send({ t: "action_proposed", actionId: "a1", question: "push할까요?", label: "push", detail: "/r.git ← main" }).is("Asking");
  assert.equal(x.one("hud").text, "push할까요?\n/r.git ← main");
  assert.equal(x.one("enqueue").text, "push할까요?");
  const y = d().executing().send({ t: "action_done", actionId: "a1", ok: false, message: "그사이 대상이 바뀌었습니다.", skipped: true });
  assert.equal(y.one("enqueue").text, "push하지 않았습니다. 그사이 대상이 바뀌었습니다.");
});

test("프로토콜: tap과 recorded의 새 필드를 읽고, 옛 모양도 그대로 받는다", () => {
  const read = (o: object) => {
    const p = parseAppLine(JSON.stringify(o));
    assert.equal(p.kind, "message", JSON.stringify(p));
    return p.kind === "message" ? toMachineEvent(p.msg) : null;
  };
  assert.deepEqual(read({ t: "tap", at: 5 }), { t: "tapped", at: 5 });
  assert.deepEqual(read({ t: "recorded", wav: "/a", ms: 5000, peakRms: 0, silent: true }), { t: "recorded", wav: "/a", ms: 5000, peakRms: 0, silent: true });
  assert.deepEqual(read({ t: "recorded", wav: "/a", ms: 900, peakRms: 0.1, silent: false, quietMs: 1800 }), { t: "recorded", wav: "/a", ms: 900, peakRms: 0.1 });
  assert.equal(parseAppLine('{"t":"tap"}').kind, "invalid");
  assert.equal(parseAppLine('{"t":"recorded","wav":"/a","ms":1,"peakRms":0,"silent":"yes"}').kind, "invalid");
});

describe("데몬", () => {
  test("쉬는 중의 톡에는 듣자고, 말하는 중의 톡에는 멈추자고 답하고, 말끝까지의 시간을 기록한다", async (t) => {
    const x = await new DaemonRig(t, { playMs: 2_000 }).start();
    x.hears("안녕");
    x.press();
    x.send({ t: "tap", at: 11 });
    await x.until(() => x.of("listen").length === 1, "listen");
    assert.deepEqual(x.of("listen")[0], { t: "listen", at: 11, on: true });
    const wav = x.release(4_000);
    x.send({ t: "recorded", wav, ms: 1, peakRms: 0, quietMs: 1_830 }); // 겹쳐 온 녹음은 상태 기계가 버린다.
    await x.until(() => x.of("play").length > 0, "답");
    x.press();
    x.send({ t: "tap", at: 12 });
    await x.until(() => x.of("listen").length === 2, "listen");
    assert.deepEqual(x.of("listen")[1], { t: "listen", at: 12, on: false });
    x.release(90);
    await x.until(() => x.huds().at(-1) === "idle", "쉬는 상태");
    assert.deepEqual(x.metrics().filter((m) => m.ev === "endpoint").map((m) => m.ev === "endpoint" && m.quietMs), [1_830]);
  });

  test("아무 말이 없으면 받아쓰기를 부르지 않고 소리도 내지 않는다", async (t) => {
    const x = await new DaemonRig(t).start();
    x.press();
    x.send({ t: "tap", at: 1 });
    await x.until(() => x.of("listen").length === 1, "listen");
    x.send({ t: "key", down: false, at: Date.now() });
    x.send({ t: "recorded", wav: join(x.dir, "none.wav"), ms: 5_100, peakRms: 0.002, silent: true });
    await x.until(() => x.huds().at(-1) === "idle", "쉬는 상태");
    assert.deepEqual([...x.of("play"), ...x.of("play_audio"), ...x.of("sound")], []);
    assert.equal(x.whisper().some((l) => l.request !== undefined), false);
  });

  test("톡의 경계를 설정에서 바꾸면 앱에 알린다", async (t) => {
    const x = await new DaemonRig(t, { config: { tapMs: 400 } }).start();
    assert.equal(x.of("config")[0]!.tapMs, 400);
    assert.equal(DEFAULTS.tapMs, 300); // 기본값은 앱이 이미 안다.
  });
});
