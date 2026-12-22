import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { initialState, step } from "../src/machine.ts";
import type { Effect, MachineEvent, StateName } from "../src/machine.ts";
import { MS_PER_CHAR } from "../src/speech/speakable.ts";
import { CONFIG, Driver } from "../testkit/driver.ts";

const d = () => new Driver();
const LONG = "worktree는 한 저장소에서 폴더를 여러 개 두고 따로 작업하는 기능입니다.";

describe("상태 그림의 화살표", () => {
  // [출발, 도착, 이유, 출발 상태까지, 화살표를 일으키는 이벤트]
  const arrows: [StateName, StateName, string, (x: Driver) => Driver, (x: Driver) => Driver][] = [
    ["Idle", "Listening", "누름", (x) => x, (x) => x.key()],
    ["Idle", "Thinking", "워커 소식을 꺼냄", (x) => x, (x) => x.notice()],
    ["Idle", "Asking", "승인 대기를 꺼냄", (x) => x, (x) => x.propose()],
    ["Idle", "Speaking", "미뤄 둔 실행 결과를 꺼냄", (x) => x.executing().key().tap(), (x) => x.result(true)],
    ["Listening", "Transcribing", "뗌, 0.3초 이상", (x) => x.key(), (x) => x.rec(300)],
    ["Listening", "Idle", "탭", (x) => x.key(), (x) => x.rec(299)],
    ["Listening", "Speaking", "마이크 오류 안내", (x) => x.key(), (x) => x.send({ t: "mic_error", reason: "denied" })],
    ["Transcribing", "Listening", "누름, 앞 녹음 보관", (x) => x.key().rec(), (x) => x.key()],
    ["Transcribing", "Thinking", "텍스트 있음", (x) => x.key().rec(), (x) => x.stt("안녕")],
    ["Transcribing", "Thinking", "무음이고 하던 추론이 있음", (x) => x.thinking().key().rec(), (x) => x.sttFail("no_speech")],
    ["Transcribing", "Speaking", "무음을 안내", (x) => x.key().rec(), (x) => x.sttFail("no_speech")],
    ["Transcribing", "Speaking", "실패를 안내", (x) => x.key().rec(), (x) => x.sttFail("engine_error")],
    ["Transcribing", "Speaking", "끊긴 문장부터 다시 읽음", (x) => x.speaking().key().rec(), (x) => x.sttFail("no_speech")],
    ["Thinking", "Listening", "누름", (x) => x.thinking(), (x) => x.key()],
    ["Thinking", "Speaking", "문장 재생 시작", (x) => x.thinking().main("m1"), (x) => x.started("m1")],
    ["Thinking", "Idle", "말 없이 턴 끝", (x) => x.thinking(), (x) => x.done()],
    ["Speaking", "Listening", "누름", (x) => x.speaking(), (x) => x.key()],
    ["Speaking", "Thinking", "대기열 비었고 턴 진행 중", (x) => x.speaking(), (x) => x.ended("m1")],
    ["Speaking", "Idle", "대기열 비었고 턴 끝", (x) => x.speaking().done().is("Speaking"), (x) => x.ended("m1")],
    ["Asking", "AwaitAnswer", "질문 재생 완료", (x) => x.asking().started(), (x) => x.ended()],
    ["Asking", "ConfirmListening", "누름, 끝까지 못 들음", (x) => x.asking().started(), (x) => x.key()],
    ["AwaitAnswer", "ConfirmListening", "누름", (x) => x.awaiting(), (x) => x.key()],
    ["AwaitAnswer", "Speaking", "20초 무응답, 취소 안내", (x) => x.awaiting(), (x) => x.fire("answer")],
    ["ConfirmListening", "Judging", "뗌, 0.3초 이상", (x) => x.awaiting().key(), (x) => x.rec(300)],
    ["ConfirmListening", "Speaking", "탭, 취소 안내", (x) => x.awaiting().key(), (x) => x.rec(299)],
    ["ConfirmListening", "Speaking", "마이크 오류, 취소 안내", (x) => x.awaiting().key(), (x) => x.send({ t: "mic_error", reason: "failed" })],
    ["Judging", "Grace", "승인", (x) => x.judging(), (x) => x.judged("approve")],
    ["Judging", "Asking", "다시 묻기", (x) => x.judging(), (x) => x.judged("ambiguous")],
    ["Judging", "Speaking", "거절", (x) => x.judging(), (x) => x.judged("reject")],
    ["Judging", "Speaking", "무음", (x) => x.judging(), (x) => x.judged("no_speech")],
    ["Judging", "Speaking", "실패", (x) => x.judging(), (x) => x.judged("failed")],
    ["Judging", "Speaking", "5초 초과", (x) => x.judging(), (x) => x.fire("judge")],
    ["Judging", "Transcribing", "다른 지시, 대기 작업 취소", (x) => x.judging(), (x) => x.judged("other")],
    ["Judging", "Listening", "누름, 대기 작업 취소", (x) => x.judging(), (x) => x.key()],
    ["Grace", "Listening", "누름, 취소", (x) => x.grace(), (x) => x.key()],
    ["Grace", "Executing", "3초 경과", (x) => x.grace().played(), (x) => x.fire("grace")],
    ["Executing", "Speaking", "성공 안내", (x) => x.executing(), (x) => x.result(true)],
    ["Executing", "Speaking", "실패 안내", (x) => x.executing(), (x) => x.result(false, "거부됐어요.")],
    ["Executing", "Speaking", "120초 초과 안내", (x) => x.executing(), (x) => x.fire("exec")],
    ["Executing", "Listening", "누름, 실행은 계속", (x) => x.executing(), (x) => x.key()],
  ];
  for (const [from, to, why, setup, act] of arrows) {
    test(`${from} → ${to}: ${why}`, () => {
      const x = setup(d()).is(from);
      act(x).is(to);
      // Judging, Grace를 떠나며 취소하는 화살표는 cancel_action을 반드시 낸다. 실행은 Grace → Executing에서만.
      assert.equal(x.get("execute").length, to === "Executing" ? 1 : 0);
      const cancels =
        ["AwaitAnswer", "ConfirmListening", "Judging", "Grace"].includes(from) &&
        ["Speaking", "Transcribing", "Listening"].includes(to);
      assert.equal(x.get("cancel_action").length, cancels ? 1 : 0);
    });
  }
});

describe("Idle에서 꺼내는 순서", () => {
  test("승인 대기, 미뤄 둔 실행 결과, 워커 소식 순으로 한 번에 하나만 꺼낸다", () => {
    const x = d().executing("a1").key().rec().stt("다른 얘기");
    x.notice("소식 하나").propose("a2", "삭제").result(true).is("Thinking").none("enqueue", "send_turn");
    x.done().is("Asking");
    assert.equal(x.one("enqueue").text, "a2: 삭제할까요?");
    x.none("send_turn").played().fire("answer").is("Speaking").played().is("Speaking");
    assert.equal(x.one("enqueue").text, "push했습니다.");
    x.none("send_turn").played().is("Thinking");
    assert.equal(x.one("send_turn").text, "[알림] 소식 하나");
  });

  test("다른 상태에서 온 소식과 승인 요청은 모두 쌓인다", () => {
    const setups: ((x: Driver) => Driver)[] = [
      (x) => x.key(), (x) => x.key().rec(), (x) => x.thinking(), (x) => x.speaking(), (x) => x.asking("z"),
      (x) => x.awaiting("z"), (x) => x.awaiting("z").key(), (x) => x.judging("z"), (x) => x.grace("z"), (x) => x.executing("z"),
    ];
    for (const setup of setups) {
      const x = setup(d());
      const before = x.state.name;
      x.notice("소식").is(before);
      assert.deepEqual(x.fx, []);
      x.propose("a9").is(before);
      assert.deepEqual(x.fx, []);
      assert.equal(x.state.notices.length, 1);
      assert.equal(x.state.proposals.length, 1);
    }
  });
});

describe("정한 동작 표", () => {
  test("Transcribing 중에 누르면 받아쓰기를 취소하고 두 녹음을 이어 붙인다", () => {
    const x = d().key().rec();
    const first = x.one("transcribe");
    x.key();
    assert.equal(x.one("cancel_transcribe").reqId, first.reqId);
    assert.equal(x.one("cancel_timer").name, "stt");
    x.none("discard_wav");
    // 취소한 받아쓰기의 늦은 결과는 무시한다.
    x.send({ t: "stt_result", reqId: first.reqId, result: { ok: true, text: "늦은 결과", ms: 1 } }).is("Listening");
    assert.deepEqual(x.fx, []);
    x.rec();
    assert.deepEqual(x.one("transcribe").wavs, [...first.wavs, "/w/2.wav"]);
    assert.notEqual(x.one("transcribe").reqId, first.reqId);
    x.send({ t: "stt_result", reqId: first.reqId, result: { ok: true, text: "늦은 결과", ms: 1 } }).is("Transcribing");
    x.stt("이어 붙인 말");
    assert.equal(x.one("send_turn").text, "이어 붙인 말");
    assert.deepEqual(x.get("discard_wav").map((e) => e.wav), ["/w/1.wav", "/w/2.wav"]);
  });

  test("Transcribing 중에 누른 것이 탭이면 두 녹음을 모두 버린다", () => {
    const x = d().key().rec().key().tap().is("Idle").none("transcribe");
    assert.deepEqual(x.get("discard_wav").map((e) => e.wav), ["/w/1.wav", "/w/2.wav"]);
  });

  test("Thinking 중의 탭은 추론을 중단하고 Idle로 간다", () => {
    const x = d().thinking();
    const turn = x.turnId();
    x.key().none("interrupt_turn").tap().is("Idle");
    assert.equal(x.one("interrupt_turn").turnId, turn);
    x.main("late").is("Idle");
    assert.deepEqual(x.fx, []);
  });

  test("Idle 중의 워커 소식은 [알림]으로 보내고 공백 채우기를 하지 않는다", () => {
    const x = d().notice("로그인 워커가 끝났어요").is("Thinking");
    const turn = x.one("send_turn");
    assert.equal(turn.text, "[알림] 로그인 워커가 끝났어요");
    assert.equal(turn.origin, "notice");
    x.none("filler").filler("f1").none("enqueue");
    x.key().rec().sttFail("no_speech").is("Thinking");
    assert.equal(x.all.some((e) => e.t === "filler"), false);
    const y = d().notice("[알림] 이미 붙음");
    assert.equal(y.one("send_turn").text, "[알림] 이미 붙음");
  });

  test("판정이 5초 안에 오지 않으면 취소하고, 늦은 승인은 무시한다", () => {
    const x = d().judging().fire("judge").is("Speaking");
    assert.equal(x.one("cancel_action").why, "judge_timeout");
    x.judged("approve").is("Speaking");
    assert.deepEqual(x.fx, []);
  });

  test("판정 중에 누르면 답을 버리고 대기 작업을 취소한다", () => {
    const x = d().judging().key().is("Listening");
    x.one("cancel_action");
    assert.equal(x.one("discard_wav").wav, x.last("judge").wav);
    x.judged("approve").is("Listening");
    assert.deepEqual(x.executed(), []);
  });

  test("다른 지시면 작업을 취소하고 같은 녹음을 다시 받아 적어 새 발화로 보낸다", () => {
    const x = d().judging();
    const { wav } = x.last("judge");
    x.judged("other").is("Transcribing").none("discard_wav");
    x.one("cancel_action");
    assert.deepEqual(x.one("transcribe").wavs, [wav]);
    x.stt("그것 말고 테스트 먼저 돌려 줘").is("Thinking");
    assert.equal(x.one("send_turn").origin, "user");
    assert.equal(x.one("discard_wav").wav, wav);
  });

  test("질문을 끊고 한 거절은 받아들인다", () => {
    const x = d().asking().started().key().rec().judged("reject").is("Speaking");
    assert.equal(x.one("cancel_action").why, "rejected");
  });

  for (const v of ["approve", "ambiguous"] as const) {
    test(`질문을 끊고 한 ${v}는 질문을 처음부터 다시 한다`, () => {
      const x = d().asking().started().key().rec().judged(v).is("Asking");
      assert.equal(x.one("enqueue").text, "a1: push할까요?");
      x.none("cancel_action").played().key().rec().judged("approve").is("Grace");
    });
  }

  test("다시 묻기는 끊고 답한 것까지 합쳐 한 번뿐이다", () => {
    const x = d().asking().started().key().rec().judged("approve").played().key().rec().judged("ambiguous").is("Speaking");
    x.one("cancel_action");
    const y = d().judging().judged("ambiguous").started().key().rec().judged("approve").is("Speaking");
    y.one("cancel_action");
    assert.deepEqual([...x.executed(), ...y.executed()], []);
  });

  test("실행 결과를 고정 문구로 말하고, 실패하면 이유를 붙인다", () => {
    const ok = d().executing().result(true);
    assert.equal(ok.one("enqueue").text, "push했습니다.");
    assert.equal(ok.one("cancel_timer").name, "exec");
    assert.equal(d().executing().result(false, "원격이 거부했어요.").one("enqueue").text, "push가 실패했습니다. 원격이 거부했어요.");
    assert.equal(d().executing("a1", "업로드 확인").result(false).one("enqueue").text, "업로드 확인이 실패했습니다.");
  });

  test("120초를 넘기면 그렇게 말하고, 결과는 미뤄 둔 실행 결과로 한 번 알리며, 다시 실행하지 않는다", () => {
    const x = d().executing().fire("exec").is("Speaking");
    assert.match(x.one("enqueue").text, /아직 끝나지 않았습니다/);
    x.result(true).is("Speaking").none("enqueue");
    x.played().is("Speaking");
    assert.equal(x.one("enqueue").text, "push했습니다.");
    x.none("send_turn").played().is("Idle").result(true, "", "a1").is("Idle");
    assert.deepEqual(x.executed(), ["a1"]);
  });

  test("실행 중에 누르면 실행은 계속되고 결과는 대화가 끝난 뒤 말한다", () => {
    const x = d().executing().key().is("Listening").none("cancel_action", "cancel_timer");
    x.rec().stt("다른 질문").result(true).is("Thinking").none("enqueue");
    x.main("m1").played("m1").done().is("Speaking");
    assert.equal(x.one("enqueue").text, "push했습니다.");
  });

  test("대화하는 동안 120초가 지나면 끝난 뒤 알리고, 그 전에 결과가 오면 결과만 말한다", () => {
    const x = d().executing().key().rec().stt("다른 질문").fire("exec").is("Thinking").done().is("Speaking");
    assert.match(x.one("enqueue").text, /아직/);
    const y = d().executing().key().rec().stt("다른 질문").fire("exec").result(true).done().is("Speaking");
    assert.equal(y.one("enqueue").text, "push했습니다.");
    y.played().is("Idle");
  });
});

describe("끼어들기 표", () => {
  test("말하는 중의 탭: 멈추고 남은 문장을 버리고 추론을 중단한다", () => {
    const x = d().speaking().main("m2").key();
    x.one("hold_queue");
    x.ended("m1", "stopped").tap().is("Idle");
    x.one("interrupt_turn");
    x.one("clear_queue");
  });

  test("말하는 중, 다 끝난 턴이면 탭해도 중단할 추론이 없다", () => {
    d().speaking().done().key().tap().is("Idle").none("interrupt_turn").one("clear_queue");
  });

  test("말하는 중의 새 발화: 글자가 나올 때까지 추론을 두고, 나오면 중단하고 들은 데까지 붙여 보낸다", () => {
    const x = d().speaking("m1", LONG);
    const old = x.turnId();
    x.now += 25 * MS_PER_CHAR; // 25글자쯤 읽은 시점
    x.key().ended("m1", "stopped").rec().none("interrupt_turn", "clear_queue");
    x.main("m2").is("Transcribing");
    assert.equal(x.one("enqueue").id, "m2");
    x.stt("그럼 삭제는?").is("Thinking");
    assert.equal(x.one("interrupt_turn").turnId, old);
    x.one("clear_queue");
    const turn = x.one("send_turn");
    assert.equal(turn.text, "그럼 삭제는?");
    assert.equal(turn.heardUntil, "worktree는 한 저장소에서 폴더를 여러");
    const order = x.fx.map((e) => e.t);
    assert.ok(order.indexOf("interrupt_turn") < order.indexOf("send_turn"));
    assert.ok(order.indexOf("clear_queue") < order.indexOf("send_turn"));
  });

  test("말하는 중의 무음: 보관한 문장을 풀어 끊긴 문장부터 다시 읽고 추론을 계속한다", () => {
    const x = d().speaking().main("m2").key().ended("m1", "stopped").rec().sttFail("no_speech").is("Speaking");
    x.one("resume_queue");
    x.none("interrupt_turn", "clear_queue", "enqueue").played("m1").is("Speaking").played("m2").is("Thinking").done().is("Idle");
  });

  test("말하는 중에 받아쓰기가 실패하면 안내를 먼저 하고 끊긴 문장부터 이어 읽는다", () => {
    const x = d().speaking().main("m2").key().ended("m1", "stopped").rec().sttFail("engine_error").is("Speaking");
    assert.deepEqual(x.get("enqueue").map((e) => e.text), ["잘 듣지 못했습니다.", "m1 문장입니다.", "m2 문장입니다."]);
    x.none("interrupt_turn");
  });

  test("들은 데까지: 탭으로 멈춘 뒤의 다음 메시지에도 한 번만 붙고, 다 들었으면 붙지 않는다", () => {
    const x = d().speaking("m1", "앞 문장입니다.").ended("m1").main("m2").started("m2").key().tap();
    x.thinking();
    assert.equal(x.last("send_turn").heardUntil, "앞 문장입니다.");
    x.done().thinking();
    assert.equal("heardUntil" in x.last("send_turn"), false);
    const y = d().speaking().done().ended("m1").thinking();
    assert.equal("heardUntil" in y.last("send_turn"), false);
  });

  test("생각하는 중의 탭: 공백 문장을 버리고 중단한다", () => {
    const x = d().thinking().filler("f1").started("f1").key().ended("f1", "stopped").tap().is("Idle");
    x.one("interrupt_turn");
    x.one("clear_queue");
  });

  test("생각하는 중의 새 발화: 공백 문장을 멈추고, 텍스트면 중단, 무음이면 추론을 계속한다", () => {
    const x = d().thinking().filler("f1").started("f1").key();
    x.one("hold_queue");
    assert.equal(x.one("filler").on, false);
    x.ended("f1", "stopped").filler("f2").none("enqueue").rec().stt("새 말").is("Thinking");
    x.one("interrupt_turn");
    assert.equal("heardUntil" in x.one("send_turn"), false); // 공백 문장은 답변이 아니다.

    const y = d().thinking().filler("f1").started("f1").key().rec().sttFail("no_speech").is("Thinking");
    y.one("resume_queue");
    assert.equal(y.one("filler").on, true);
    y.none("interrupt_turn").main("m1").started("m1").is("Speaking");
  });

  test("받아 적는 중: 앞 녹음과 이어 붙이고, 그사이의 추론은 그대로 둔다", () => {
    const x = d().speaking().key().rec().key().rec().none("interrupt_turn");
    assert.equal(x.one("transcribe").wavs.length, 2);
  });

  test("승인 질문 중: 멈추고, 승인이라고 해도 다시 묻고, 탭은 취소다", () => {
    const x = d().asking().started().key().is("ConfirmListening");
    x.one("clear_queue");
    x.rec().judged("approve").is("Asking").none("execute");
    d().asking().started().key().tap().is("Speaking").one("cancel_action");
  });

  test("승인 판정 중과 유예 중: 작업을 취소하고 새 발화를 듣는다", () => {
    for (const x of [d().judging(), d().grace().started(), d().grace().played()]) {
      x.key().is("Listening").one("cancel_action");
      x.rec().stt("다른 얘기").is("Thinking");
      assert.deepEqual(x.executed(), []);
    }
    d().grace().started().key().one("clear_queue");
    assert.equal(d().grace().played().key().one("cancel_timer").name, "grace");
  });

  test("실행 중의 탭: 실행은 계속하고 결과를 나중에 말한다", () => {
    const x = d().executing().key().tap().is("Idle").none("cancel_action").result(false, "거부됐어요.").is("Speaking");
    assert.equal(x.one("enqueue").text, "push가 실패했습니다. 거부됐어요.");
  });
});

describe("타이머 표", () => {
  test("stt: Transcribing에 들어오면 10초, 울리면 안내하고 Idle", () => {
    const x = d().key().rec();
    assert.deepEqual([x.one("start_timer").name, x.one("start_timer").ms], ["stt", 10_000]);
    x.fire("stt").is("Speaking");
    x.one("cancel_transcribe");
    x.one("discard_wav");
    assert.equal(x.one("enqueue").text, "잘 듣지 못했습니다.");
    x.played().is("Idle");
  });
  test("answer: AwaitAnswer에 들어오면 20초, 울리면 취소", () => {
    const x = d().asking().none("start_timer").played();
    assert.deepEqual([x.one("start_timer").name, x.one("start_timer").ms], ["answer", 20_000]);
    assert.equal(x.fire("answer").is("Speaking").one("cancel_action").why, "no_answer");
  });
  test("judge: Judging에 들어오면 5초, 울리면 취소", () => {
    const x = d().judging();
    assert.deepEqual([x.one("start_timer").name, x.one("start_timer").ms], ["judge", 5_000]);
    x.fire("judge").is("Speaking").one("cancel_action");
  });
  test("grace: 유예 안내의 재생이 끝난 뒤에 3초, 울리면 실행", () => {
    const x = d().grace().none("start_timer").started().none("start_timer").ended();
    assert.deepEqual([x.one("start_timer").name, x.one("start_timer").ms], ["grace", 3_000]);
    assert.equal(x.fire("grace").is("Executing").one("execute").actionId, "a1");
  });
  test("exec: Executing에 들어오면 120초, 울리면 아직이라고 말한다", () => {
    const x = d().executing();
    assert.deepEqual([x.one("start_timer").name, x.one("start_timer").ms], ["exec", 120_000]);
    assert.match(x.fire("exec").one("enqueue").text, /^아직 끝나지 않았습니다/);
  });
  test("설정한 시간이 쓰인다", () => {
    const x = new Driver({ tapMs: 500, approval: { answerMs: 11, graceMs: 2000, judgeMs: 13, execMs: 14 } });
    x.key().rec(499).is("Idle");
    x.executing();
    const ms = x.all.filter((e) => e.t === "start_timer").map((e) => [e.name, e.ms]);
    assert.deepEqual(ms, [["answer", 11], ["judge", 13], ["grace", 2000], ["exec", 14]]);
    assert.ok(x.all.some((e) => e.t === "enqueue" && e.text.includes("2초 뒤에 push합니다")));
  });
});

describe("늦게 온 것은 무시한다", () => {
  test("취소되었거나 key가 다른 타이머", () => {
    const cases: [Driver, "stt" | "answer" | "judge" | "grace" | "exec"][] = [
      [d().key().rec().stt("안녕"), "stt"],
      [d().awaiting().key(), "answer"],
      [d().judging().judged("approve"), "judge"],
      [d().grace().played().key(), "grace"],
      [d().executing().result(true), "exec"],
    ];
    for (const [x, name] of cases) {
      const before = x.state;
      x.send({ t: "timer", name, key: x.key_(name) });
      assert.deepEqual(x.fx, [], name);
      assert.deepEqual(x.state, before);
    }
    const y = d().grace().played().send({ t: "timer", name: "grace", key: "다른 key" }).is("Grace");
    assert.deepEqual(y.executed(), []);
  });

  test("첫 받아쓰기의 타이머는 이어 말한 받아쓰기를 끊지 않는다", () => {
    const x = d().key().rec();
    const { key } = x.one("start_timer");
    x.key().rec().send({ t: "timer", name: "stt", key }).is("Transcribing");
    assert.deepEqual(x.fx, []);
  });

  test("다른 턴의 문장, 턴 끝, 턴 실패", () => {
    const x = d().thinking();
    const old = x.turnId();
    x.key().rec().stt("새 질문");
    const before = x.state;
    const late: MachineEvent[] = [
      { t: "sentence", turnId: old, id: "x", text: "늦은 답", source: "main" },
      { t: "sentence", turnId: old, id: "y", text: "늦은 공백", source: "filler" },
      { t: "turn_done", turnId: old },
      { t: "turn_failed", turnId: old, message: "중단됨" },
    ];
    for (const e of late) {
      x.send(e);
      assert.deepEqual(x.fx, []);
      assert.deepEqual(x.state, before);
    }
  });

  test("턴이 끝난 뒤의 공백 문장, 모르는 재생, 기다리지 않은 녹음", () => {
    const x = d().speaking().done().filler("f1").none("enqueue");
    x.ended("모르는 번호").is("Speaking");
    x.rec().is("Speaking");
    x.one("discard_wav");
  });
});

describe("재생 실패(평가 001-r2 1단계 지시)", () => {
  test("일반 문장이면 다음 문장으로 넘어간다", () => {
    const x = d().speaking().main("m2").ended("m1", "failed").is("Speaking").none("clear_queue");
    x.played("m2").is("Thinking");
    d().thinking().main("m1").done().ended("m1", "failed").is("Idle"); // 시작도 못 한 경우
  });
  test("승인 질문이면 작업을 취소한다", () => {
    const x = d().asking().ended(undefined, "failed").is("Speaking");
    assert.equal(x.one("cancel_action").why, "question_not_played");
    x.none("start_timer");
  });
  test("유예 안내면 실행하지 않고 취소한다", () => {
    const x = d().grace().started().ended(undefined, "failed").is("Speaking");
    assert.equal(x.one("cancel_action").why, "grace_not_played");
    x.none("start_timer").played().is("Idle");
    assert.deepEqual(x.executed(), []);
  });
});

describe("문장과 안내", () => {
  test("유예 안내에 label과 시간이 들어간다", () => {
    const x = d().grace("a1", "push");
    assert.equal(x.one("enqueue").text, "승인으로 들었습니다. 3초 뒤에 push합니다. 멈추려면 단축키를 누르세요.");
  });

  test("enqueue에 턴 번호와 focus가 그대로 담긴다", () => {
    const x = d().thinking();
    x.send({ t: "sentence", turnId: x.turnId(), id: "m1", text: "여기를 보세요.", source: "main", focus: "sec-2" });
    assert.deepEqual(x.one("enqueue"), {
      t: "enqueue", id: "m1", turnId: x.turnId(), text: "여기를 보세요.", source: "main", focus: "sec-2",
    });
    x.main("m2");
    assert.equal("focus" in x.one("enqueue"), false);
    x.started("m1").key().rec().sttFail("timeout"); // 다시 넣을 때도 유지된다.
    assert.equal(x.get("enqueue")[1]!.focus, "sec-2");
  });

  test("주 답변이 대기 중이면 공백 문장을 받지 않고, 시작하지 않은 공백 문장은 버린다", () => {
    d().thinking().main("m1").filler("f1").none("enqueue");
    d().thinking().filler("f1").main("m1").played("m1").is("Thinking");
  });

  test("주 모델이 실패하면 공백 채우기를 끄고 이유를 말한다", () => {
    const x = d().thinking();
    x.send({ t: "turn_failed", turnId: x.turnId(), message: "사용량 한도에 닿았어요." });
    assert.equal(x.one("filler").on, false);
    assert.equal(x.one("enqueue").source, "fixed");
    assert.match(x.one("enqueue").text, /사용량 한도에 닿았어요/);
    x.started().is("Speaking").ended().is("Idle");
  });

  test("마이크 권한이 없으면 권한을, 열지 못했으면 실패를 안내하고 하던 답을 이어 읽는다", () => {
    const x = d().speaking().key().send({ t: "mic_error", reason: "denied" }).is("Speaking");
    assert.deepEqual(x.get("enqueue").map((e) => e.text), ["마이크 권한이 필요합니다.", "m1 문장입니다."]);
    assert.equal(d().key().send({ t: "mic_error", reason: "failed" }).one("enqueue").text, "마이크를 열지 못했습니다.");
    d().send({ t: "mic_error", reason: "denied" }).is("Idle"); // 누르지 않았으면 말하지 않는다.
  });

  test("같은 안내가 나오는 중에 다시 눌러도 안내는 하나만 남고, 끊긴 답은 이어 읽는다", () => {
    const x = d().speaking("m1").main("m2");
    for (let i = 0; i < 4; i++) x.key().send({ t: "mic_error", reason: "denied" }).started(x.last("enqueue").id);
    assert.deepEqual(x.state.speech.map((s) => s.text), ["마이크 권한이 필요합니다.", "m1 문장입니다.", "m2 문장입니다."]);
    // 다른 안내는 지우지 않는다.
    x.key().send({ t: "mic_error", reason: "failed" });
    assert.deepEqual(x.state.speech.map((s) => s.text).slice(0, 2), ["마이크를 열지 못했습니다.", "마이크 권한이 필요합니다."]);
  });

  test("60초를 채운 녹음은 처리하고 앞부분까지만 들었다고 말한다", () => {
    const x = d().key().rec(60_000).stt("아주 긴 말");
    assert.equal(x.one("send_turn").text, "아주 긴 말");
    assert.match(x.one("enqueue").text, /앞부분까지만/);
    d().key().rec(59_999).stt("긴 말").none("enqueue");
  });

  test("다른 인식기의 글은 메시지에만 붙고, 없으면 붙지 않는다", () => {
    const heard = (alt?: { engine: string; text: string }) => {
      const x = d().key().rec();
      const result = { ok: true as const, text: "푸시하지 마", ms: 900, ...(alt ? { alt } : {}) };
      return x.send({ t: "stt_result", reqId: x.last("transcribe").reqId, result }).one("send_turn");
    };
    const { alt, ...rest } = heard({ engine: "apple", text: "푸시하지만" });
    assert.equal(alt, "푸시하지만");
    assert.deepEqual(heard(), rest);
  });

  test("빈 텍스트는 무음으로 다룬다", () => {
    const x = d().key().rec().stt("  ").is("Speaking").none("send_turn");
    assert.equal(x.one("enqueue").text, "잘 듣지 못했습니다.");
  });

  test("앱의 stopped가 key_down보다 먼저 와도 끼어들기로 처리한다", () => {
    const x = d().speaking("m1", LONG);
    x.now += 25 * MS_PER_CHAR;
    x.ended("m1", "stopped").is("Speaking");
    x.now += 5_000;
    x.key().rec().stt("그럼 삭제는?");
    assert.equal(x.one("send_turn").heardUntil, "worktree는 한 저장소에서 폴더를 여러");
    // 승인 절차에서는 실행으로 이어지지 않고, key_down이 오지 않으면 취소된다.
    const y = d().grace().started().ended(undefined, "stopped").is("Grace");
    assert.equal(y.one("start_timer").name, "answer");
    y.fire("answer").is("Speaking");
    y.one("cancel_action");
    const z = d().asking().started().ended(undefined, "stopped").is("Asking").key().rec().judged("approve").is("Asking");
    assert.deepEqual([...y.executed(), ...z.executed()], []);
  });
});

test("표시 상태: 단계마다 정해진 이름을 보내고, 승인 질문은 글로도 띄운다", () => {
  const x = d().thinking().main("m1").started("m1").done().ended("m1").executing().result(true).ended();
  const states = x.all.filter((e) => e.t === "hud").map((e) => e.state);
  assert.deepEqual(states, [
    "transcribing", "thinking", "speaking", "idle", // 대화. "듣는 중"은 앱이 첫 버퍼 때 스스로 표시한다.
    "asking", "transcribing", "asking", "executing", "speaking", "idle", // 승인
  ]);
  assert.equal(d().asking().one("hud").text, "a1: push할까요?");
});

describe("성질", () => {
  test("step은 순수하다: 입력을 고치지 않고 같은 입력에 같은 결과를 낸다", () => {
    const s = d().speaking().state; // 얼려 둔 상태
    const e: MachineEvent = { t: "key_down", at: 5 };
    assert.deepEqual(step(s, e), step(s, e));
    const c = structuredClone(CONFIG);
    const init = initialState(c);
    c.approval.graceMs = 0;
    assert.equal(init.config.approval.graceMs, 3000);
  });

  test("무작위 이벤트 20만 개: 질문을 끝까지 듣고 승인하고 유예가 지난 작업만 한 번씩 실행된다", () => {
    let seed = 20261222;
    const rnd = (n: number) => {
      seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
      return Math.floor((seed / 0x80000000) * n);
    };
    const pick = <T>(xs: readonly T[]): T => xs[rnd(xs.length)]!;
    let executed = 0;
    for (let round = 0; round < 1000; round++) {
      const x = d();
      let n = 0;
      // 상태 기계와 따로 세는 승인 진행도: 질문을 다 들음 → 누름 → 녹음 → 승인 → 안내를 다 들음
      const questions = new Map<string, string>();
      let progress = 0;
      const trace: string[] = [];
      let current = "";
      const proposed = new Map<string, string>();
      for (let i = 0; i < 200; i++) {
        const lastSpeech = x.all.findLast((e): e is Extract<Effect, { t: "enqueue" }> => e.t === "enqueue");
        const acts: (() => MachineEvent)[] = [
          () => ({ t: "key_down", at: i * 100 }),
          () => ({ t: "recorded", wav: `/w/${i}`, ms: pick([100, 900]), peakRms: 0.1 }),
          () => ({ t: "mic_error", reason: "failed" }),
          () => ({ t: "stt_result", reqId: x.state.sttReqId ?? "r0", result: pick([{ ok: true, text: "말", ms: 1 }, { ok: false, reason: "no_speech" }, { ok: false, reason: "engine_error" }] as const) }),
          () => ({ t: "sentence", turnId: x.state.turn?.id ?? "t0", id: `m${i}`, text: "답입니다.", source: pick(["main", "filler"] as const) }),
          () => ({ t: "turn_done", turnId: x.state.turn?.id ?? "t0" }),
          () => ({ t: "play_started", id: x.state.speech[0]?.id ?? "s0", at: i * 100 }),
          () => ({ t: "play_ended", id: x.state.speech[0]?.id ?? lastSpeech?.id ?? "s0", at: i * 100, outcome: pick(["done", "done", "done", "stopped", "failed"] as const) }),
          () => ({ t: "notice", id: "n", text: "소식" }),
          () => ({ t: "action_proposed", actionId: `a${++n}`, question: `질문 a${n}`, label: "push" }),
          () => ({ t: "judged", actionId: x.state.action?.id ?? "a0", verdict: pick(["approve", "approve", "approve", "reject", "ambiguous", "other"] as const) }),
          () => ({ t: "action_done", actionId: x.state.running[0]?.id ?? "a0", ok: true, message: "" }),
          () => { const t = pick(["stt", "answer", "judge", "grace", "exec"] as const); return { t: "timer", name: t, key: x.state.timers[t] ?? "없음" }; },
        ];
        // 승인 절차를 끝까지 가는 경우가 충분하도록 넷 중 셋은 다음 단계의 이벤트를 고른다.
        const next: Partial<Record<StateName, number>> = { Asking: 7, AwaitAnswer: 0, ConfirmListening: 1, Judging: 10, Grace: x.state.timers.grace ? 12 : 7 };
        const guided = next[x.state.name];
        const e = guided !== undefined && rnd(4) ? acts[guided]!() : pick(acts)();

        if (e.t === "action_proposed") proposed.set(e.question, e.actionId);
        if (e.t === "play_ended" && questions.has(e.id)) {
          const q = questions.get(e.id)!;
          questions.delete(e.id); // 재생 하나의 끝은 한 번뿐이다. 그 뒤에 겹쳐 온 것은 세지 않는다.
          if (e.outcome !== "done") progress = 0;
          else if (q.startsWith("안내")) progress = progress === 4 ? 5 : 0;
          else { current = proposed.get(q)!; progress = 1; }
        } else if (e.t === "key_down") {
          // 답을 녹음하는 중에 겹쳐 온 key_down은 새 누름이 아니다.
          if (progress !== 2) progress = progress === 1 ? 2 : 0;
        } else if (e.t === "recorded") {
          if (progress === 2) progress = e.ms >= 300 ? 3 : 0;
        } else if (e.t === "judged") {
          // 판정을 기다릴 때 온 것만 답이다. 유예 중에 겹쳐 온 판정은 아무 일도 하지 않아야 한다.
          if (progress === 3) progress = e.verdict === "approve" && e.actionId === current ? 4 : 0;
        } else if (e.t === "mic_error" && progress === 2) {
          progress = 0;
        }
        trace.push(`${x.state.name} p${progress} ${JSON.stringify(e)}`);
        x.send(e);
        for (const f of x.fx) {
          if (f.t === "enqueue" && proposed.has(f.text)) questions.set(f.id, f.text);
          if (f.t === "enqueue" && f.text.startsWith("승인으로 들었습니다")) questions.set(f.id, "안내");
          if (f.t === "execute") {
            assert.ok(e.t === "timer" && e.name === "grace");
            assert.equal(progress, 5, `승인 절차를 모두 거치지 않고 실행됐다\n${trace.slice(-14).join("\n")}`);
            assert.equal(f.actionId, current);
            progress = 0;
            executed++;
          }
        }
      }
      const ids = x.executed();
      assert.equal(new Set(ids).size, ids.length, "같은 작업이 두 번 실행됐다");
    }
    assert.ok(executed > 300, `실행까지 간 경우가 너무 적다: ${executed}`);
  });
});
