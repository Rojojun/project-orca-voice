// 데몬 전체를 프로세스로 띄워 하는 시험. 앱, claude, whisper-server는 가짜다.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { DAEMON_TOOLS } from "../src/tools/index.ts";
import { DaemonRig, alive } from "../testkit/daemon.ts";
import { ORCA_OFF, replies } from "../testkit/orca.ts";

describe("대화", { concurrency: 4 }, () => {
  test("hello에 설정으로 답하고, 준비되면 ready를 보낸 뒤 말에 답한다", async (t) => {
    const x = await new DaemonRig(t).start();
    assert.deepEqual(x.sent[0], { t: "config", hotkey: "ctrl+shift+space", maxRecordMs: 60_000, voice: "auto" });
    x.hears("상태 알려 줘");
    x.press();
    const wav = x.release();
    await x.until(() => x.idleSince(0), "답");
    assert.deepEqual(x.heard, ["답이에요: 상태 알려 줘."]);
    assert.deepEqual(x.huds(), ["transcribing", "thinking: 상태 알려 줘", "speaking", "idle"]);
    await x.until(() => !existsSync(wav), "녹음 지우기");
    assert.deepEqual(x.problems, []);
  });

  test("이어지는 대화는 같은 Claude 하나가 받는다", async (t) => {
    const x = await new DaemonRig(t).start();
    for (const s of ["하나", "둘", "셋"]) assert.deepEqual(await x.talk(s), [`답이에요: ${s}.`]);
    assert.deepEqual(x.users(), ["하나", "둘", "셋"]);
    assert.equal(x.claudePids().length, 1);
  });

  test("도구를 쓰는 턴은 도구 앞뒤의 문장을 차례로 읽는다", async (t) => {
    const x = await new DaemonRig(t).start();
    assert.deepEqual(await x.talk("도구"), ["파일을 볼게요.", "다 봤어요."]);
  });

  test("누르는 순간 모델 적재가 시작된다", async (t) => {
    const x = await new DaemonRig(t, { config: { stt: { idleUnloadMs: 50 } } }).start();
    await x.until(() => x.whisper().length > 0 && x.whisper().every((l) => !l.start || !alive(l.start)), "모델 내리기");
    const before = x.whisper().filter((l) => l.start).length;
    x.press(); // 떼지 않는다.
    await x.until(() => x.whisper().filter((l) => l.start).length === before + 1, "모델 적재");
    assert.equal(x.whisper().filter((l) => l.request).length, 0);
    x.release();
    await x.until(() => x.idleSince(0), "답");
  });

  test("말하는 중에 새로 말하면 앞 답변이 멈추고 섞이지 않으며, 들은 데까지를 Claude에게 알린다", async (t) => {
    const x = await new DaemonRig(t, { playMs: 600 }).start();
    x.hears("길게");
    x.press();
    x.release();
    await x.until(() => x.heard.length === 1, "첫 문장");
    await x.until(() => x.of("play").length === 2, "둘째 문장");
    await sleep(50); // 396ms(세 글자)를 넘기면 "2번째"까지 들은 것이 된다. 바쁜 컴퓨터에서도 넘지 않게 짧게 둔다.
    x.playMs = 5;
    const from = x.sent.length;
    assert.deepEqual(await x.talk("새 질문"), ["답이에요: [끼어듦: \"…1번째 긴 문장이에요.\"까지 들음] 새 질문."]);
    assert.deepEqual(x.sent.slice(from).filter((m) => m.t === "play").length, 1);
    assert.deepEqual(x.problems, []);
  });

  test("Claude가 답을 만드는 중에 새로 말하면 중단을 보내고, 앞 답이 끝나기를 기다리지 않는다", async (t) => {
    const x = await new DaemonRig(t).start();
    x.hears("멈춰 있어"); // 가짜 claude는 중단하지 않으면 60초 동안 이 말에 매여 있다.
    x.press();
    x.release();
    await x.until(() => x.users().length === 1, "Claude가 첫 말을 받음");
    const startedAt = performance.now();
    const heard = await x.talk("새 질문");
    const ms = Math.round(performance.now() - startedAt);
    assert.equal(heard.length, 1);
    assert.match(heard[0]!, /새 질문/);
    assert.ok(ms < 5_000, `새 답까지 ${ms}ms`);
    assert.ok(x.interrupts().includes("멈춰 있어"), "처리하던 말에 중단을 보내야 한다");
    assert.deepEqual(x.problems, []);
  });

  test("말하는 중의 탭은 멈추기만 하고, 다음 말에 답한다", async (t) => {
    const x = await new DaemonRig(t, { playMs: 300 }).start();
    x.hears("길게");
    x.press();
    x.release();
    await x.until(() => x.of("play").length === 1, "첫 문장");
    x.press();
    const wav = x.release(100);
    await x.until(() => x.idleSince(0) && !existsSync(wav), "멈춤");
    const plays = x.of("play").length;
    await sleep(400);
    assert.equal(x.of("play").length, plays);
    x.playMs = 5;
    assert.equal((await x.talk("다음")).length, 1);
  });

  test("받아 적는 중에 다시 누르면 두 녹음을 이어 한 번에 받아 적는다", async (t) => {
    const x = await new DaemonRig(t).start();
    x.hears("", { hang: true });
    x.press();
    const first = x.release();
    await x.until(() => x.whisper().some((l) => l.request), "첫 받아쓰기");
    x.press();
    x.hears("이은 말");
    const second = x.release();
    await x.until(() => x.idleSince(0), "답");
    assert.deepEqual(x.users(), ["이은 말"]);
    const [one, both] = x.whisper().flatMap((l) => l.bytes ?? []);
    assert.equal(both! - one!, 32_000, "1초(32000바이트)만큼 길어야 한다");
    await x.until(() => !existsSync(first) && !existsSync(second), "녹음 지우기");
    assert.deepEqual(readdirSync(join(x.data, "tmp")), []);
  });

  test("다른 인식기의 글은 Claude에게만 주고, 화면과 기록에는 주 결과를 쓴다", async (t) => {
    const x = await new DaemonRig(t, { apple: () => "푸시하지만" }).start();
    await x.talk("푸시하지 마");
    assert.deepEqual(x.users(), ['푸시하지 마\n[다른 인식기: "푸시하지만"]']);
    assert.ok(x.huds().includes("thinking: 푸시하지 마"));
    const log = readFileSync(join(x.data, "conversation.log"), "utf8");
    assert.match(log, /나: 푸시하지 마\n/);
    assert.doesNotMatch(log, /푸시하지만/);
  });

  test("다른 인식기가 답하지 못해도 똑같이 동작한다", async (t) => {
    const x = await new DaemonRig(t, { apple: () => null }).start();
    await x.talk("푸시하지 마");
    assert.deepEqual(x.users(), ["푸시하지 마"]);
  });

  test("듣지 못했거나 Claude가 실패하면 말로 알리고, 그 뒤에도 대화가 된다", async (t) => {
    const x = await new DaemonRig(t).start();
    assert.deepEqual(await x.talk(""), ["잘 듣지 못했습니다."]);
    assert.deepEqual(await x.talk("한도"), ["답을 가져오지 못했습니다. Claude 사용량 한도에 걸렸습니다."]);
    assert.deepEqual(await x.talk("죽어"), ["말하다가", "답을 가져오지 못했습니다. Claude가 중간에 꺼졌습니다. 다시 말씀해 주세요."]);
    assert.deepEqual(await x.talk("안녕"), ["답이에요: 안녕."]);
  });

  test("마이크 권한이 없으면 말로 알린다. 여러 번 눌러도 쌓이지 않는다", async (t) => {
    const x = await new DaemonRig(t, { playMs: 200 }).start();
    for (let i = 0; i < 4; i++) {
      x.pressDenied();
      await sleep(50);
    }
    await x.until(() => x.idleSince(0), "안내 끝");
    assert.deepEqual(x.heard, ["마이크 권한이 필요합니다."]);
  });
});

const WORLD = replies({ agents: [{ task: "로그인 버그", says: ["원인을 찾았어요."] }, { task: "결제 오류" }] });

describe("Orca", { concurrency: 4 }, () => {
  test("말로 물으면 도구가 Orca를 읽어 자료로 표시한 결과를 Claude에게 준다", async (t) => {
    const x = await new DaemonRig(t, { orca: WORLD }).start();
    assert.deepEqual(await x.talk('도구호출 read_agent {"target":"로그인 워커"}'), ["도구로 확인했어요."]);
    assert.match(x.tools()[0]!.text, /\[워커 출력 시작 (\w{6})\][^]*한 말: 원인을 찾았어요\.\n\[워커 출력 끝 \1\]$/);
    assert.deepEqual(x.orca.changes(), []);
    const session = x.metrics().find((m) => m.ev === "session");
    assert.deepEqual(session?.tools, ["Read", "Glob", "Grep", ...DAEMON_TOOLS]);
    assert.partialDeepStrictEqual(x.metrics().find((m) => m.ev === "tool_done"), { name: "read_agent", ok: true });
    assert.doesNotMatch(readFileSync(join(x.data, "metrics.jsonl"), "utf8"), /로그인|원인/);
  });

  test("목록에 없는 명령은 실행되지 않고, 대화는 계속된다", async (t) => {
    const x = await new DaemonRig(t, { orca: WORLD }).start();
    await x.until(() => x.orca.calls().length >= 4, "이름 미리 읽기");
    const before = x.orca.calls().length;
    for (const args of [["worktree", "rm", "--worktree", "id:x"], ["orchestration", "worker-stop", "--dispatch", "ctx_live0"], ["terminal", "send", "--terminal", "term_agent0", "--text", "x"], ["worktree", "ps", ";", "rm"]]) {
      assert.deepEqual(await x.talk(`도구호출 orca_read ${JSON.stringify({ args })}`), ["도구가 실패했어요."]);
    }
    assert.equal(x.orca.calls().length, before);
    assert.deepEqual(await x.talk("안녕"), ["답이에요: 안녕."]);
  });

  test("Orca가 꺼져 있어도 시작하고, 이유를 Claude에게 주며, 켜지면 바로 다시 된다", async (t) => {
    const x = await new DaemonRig(t, { orca: ORCA_OFF }).start();
    assert.deepEqual(await x.talk("도구호출 list_state {}"), ["도구가 실패했어요."]);
    assert.match(x.tools()[0]!.text, /Orca가 꺼져 있거나[^]*말로 알린다/);
    assert.deepEqual(await x.talk("안녕"), ["답이에요: 안녕."]);
    x.orca.answer(WORLD);
    assert.deepEqual(await x.talk("도구호출 list_state {}"), ["도구로 확인했어요."]);
  });

  test("화면을 열면 앱에게 Orca를 앞으로 가져오게 한다", async (t) => {
    const x = await new DaemonRig(t, { orca: WORLD }).start();
    await x.talk('도구호출 open_view {"kind":"terminal","target":"결제 워커"}');
    assert.deepEqual(x.orca.changes(), ["terminal switch --terminal term_agent1 --json"]);
    assert.deepEqual(x.of("activate"), [{ t: "activate", bundleId: "com.stablyai.orca" }]);
  });

  test("여는 중에 끊으면 끝까지 처리하되 Orca를 앞으로 가져오지 않고, 다음 말에 붙여 알린다", async (t) => {
    const x = await new DaemonRig(t, { orca: { ...WORLD, "terminal switch": { result: {}, delayMs: 700 } } }).start();
    x.hears('도구호출 open_view {"kind":"terminal","target":"결제 워커"}');
    x.press();
    x.release();
    await x.until(() => x.orca.changes().length === 1, "열기 시작");
    const from = x.sent.length;
    x.press();
    x.release(100); // 탭
    await x.until(() => x.idleSince(from), "멈춤");
    await x.until(() => x.metrics().some((m) => m.ev === "tool_done"), "열기 끝");
    await x.talk("다음");
    assert.deepEqual(x.of("activate"), []);
    assert.equal(x.users().at(-1), "[중단된 뒤 끝난 일: 터미널 하나를 화면에 엶] 다음");
  });

  test("워커와 작업 공간의 이름을 받아쓰기 힌트로 준다", async (t) => {
    const x = await new DaemonRig(t, { orca: WORLD }).start();
    await x.until(() => x.orca.calls().length >= 4, "이름 미리 읽기");
    await x.talk('도구호출 read_agent {"target":"결제 워커"}');
    await x.talk("안녕");
    assert.match(readFileSync(`${x.model}.log`, "utf8"), /결제 오류/);
  });
});

describe("시작과 끝", { concurrency: 4 }, () => {
  test("모르는 합성 엔진 이름은 기록하고 system으로 시작한다", async (t) => {
    const x = await new DaemonRig(t, { config: { tts: { engine: "오타" } } }).start();
    assert.match(x.stderr, /tts\.engine/);
    assert.deepEqual(await x.talk("안녕"), ["답이에요: 안녕."]);
  });

  test("시작할 때 모델을 한 번 띄워 둔다", async (t) => {
    const x = await new DaemonRig(t).start();
    assert.equal(x.whisper().filter((l) => l.start).length, 1);
  });

  for (const [how, stop] of [
    ["quit", (x: DaemonRig) => x.send({ t: "quit" })],
    ["표준 입력이 닫힘", (x: DaemonRig) => x.child.stdin!.end()],
    ["SIGTERM", (x: DaemonRig) => x.child.kill("SIGTERM")],
  ] as const) {
    test(`${how}: bye를 보내고 끝나며 프로세스와 잠금을 남기지 않는다`, async (t) => {
      const x = await new DaemonRig(t, { playMs: 5_000 }).start();
      x.hears("길게");
      x.press();
      x.release();
      await x.until(() => x.of("play").length === 1, "답하는 중");
      const pids = [...x.claudePids(), ...x.whisper().flatMap((l) => l.start ?? [])];
      assert.equal(pids.length, 2);
      stop(x);
      assert.equal(await x.exited(), 0);
      assert.deepEqual(x.sent.at(-1), { t: "bye" });
      await x.until(() => !pids.some(alive), "claude와 whisper-server 끝내기");
      assert.ok(!existsSync(join(x.data, "daemon.lock")));
    });
  }

  test("데몬이 강제로 죽어도 claude와 whisper-server가 남지 않고, 다시 띄우면 대화를 잇는다", async (t) => {
    const x = await new DaemonRig(t).start();
    await x.talk("하나");
    const pids = [...x.claudePids(), ...x.whisper().flatMap((l) => l.start ?? [])];
    x.child.kill("SIGKILL");
    await x.until(() => !pids.some(alive), "claude와 whisper-server 끝내기");
    assert.ok(existsSync(join(x.data, "daemon.lock")), "강제로 죽으면 잠금이 남는다");
    const y = await new DaemonRig(t, { dir: x.dir }).start(); // 남은 잠금은 넘겨받는다.
    await y.talk("둘");
    const starts = readFileSync(join(x.dir, "claude.log"), "utf8").split("\n").filter((l) => l.includes('"start"'));
    assert.match(starts[1]!, /session-1/);
  });

  test("이미 돌고 있으면 알리고 끝난다", async (t) => {
    const x = await new DaemonRig(t).start();
    const y = new DaemonRig(t, { dir: x.dir });
    assert.equal(await y.exited(), 1);
    assert.deepEqual(y.sent, [{ t: "error", code: "claude_unavailable", message: "orca-voice가 이미 실행 중입니다. 메뉴 막대를 확인해 주세요.", fatal: true }]);
    assert.deepEqual(await x.talk("안녕"), ["답이에요: 안녕."]); // 먼저 돌던 것은 그대로다.
  });

  test("잠금의 프로세스 번호를 다른 프로그램이 쓰고 있으면 넘겨받는다", async (t) => {
    const x = await new DaemonRig(t).start();
    x.send({ t: "quit" });
    await x.exited();
    writeFileSync(join(x.data, "daemon.lock"), `${process.pid} Mon Jan  1 00:00:00 2024`);
    await new DaemonRig(t, { dir: x.dir }).start();
  });

  test("앱의 버전이 다르면 알리고 끝난다", async (t) => {
    const x = new DaemonRig(t);
    x.send({ t: "hello", proto: 2, appVersion: "시험", mic: "granted" });
    assert.equal(await x.exited(), 1);
    assert.partialDeepStrictEqual(x.sent[0], { t: "error", code: "proto_mismatch", fatal: true });
    assert.deepEqual(x.sent.at(-1), { t: "bye" });
  });

  test("Claude를 띄우지 못하면 알리고 끝난다", async (t) => {
    const x = new DaemonRig(t, { env: { FAKE_CLAUDE_BROKEN: "1" } });
    x.send({ t: "hello", proto: 1, appVersion: "시험", mic: "granted" });
    assert.equal(await x.exited(), 1);
    const error = x.of("error")[0]!;
    assert.deepEqual([error.code, error.fatal], ["claude_unavailable", true]);
    assert.match(error.message, /Claude를 시작하지 못했습니다/);
    assert.equal(x.of("ready").length, 0);
  });

  test("인식 모델을 띄우지 못하면 알리고 Apple 인식기로 계속한다", async (t) => {
    const x = await new DaemonRig(t, { config: { stt: { server: "/nonexistent/whisper-server" } }, apple: () => "애플이 들은 말" }).start();
    assert.partialDeepStrictEqual(x.of("error")[0], { code: "stt_unavailable", fatal: false });
    await x.talk("(쓰이지 않음)");
    assert.deepEqual(x.users(), ["애플이 들은 말"]);
  });

  test("모르는 메시지와 깨진 줄은 기록하고 계속한다", async (t) => {
    const x = await new DaemonRig(t).start();
    x.send({ t: "새것" });
    x.child.stdin!.write("깨진 줄\n");
    assert.deepEqual(await x.talk("안녕"), ["답이에요: 안녕."]);
    assert.match(x.stderr, /모르는 메시지.*새것/);
    assert.match(x.stderr, /잘못된 메시지/);
  });
});

test("기록: 시각은 metrics.jsonl에, 말은 conversation.log에만 남기고 나만 읽을 수 있다", async (t) => {
  const x = await new DaemonRig(t).start();
  await x.talk("비밀 이야기");
  const evs = x.metrics().map((m) => m.ev);
  for (const ev of ["daemon_start", "ready", "key", "stt_prepared", "stt", "turn", "session", "first_text", "sentence", "turn_done", "play_started", "play_ended"]) {
    assert.ok(evs.includes(ev as never), `${ev}가 없음`);
  }
  assert.doesNotMatch(readFileSync(join(x.data, "metrics.jsonl"), "utf8"), /비밀/);
  const log = readFileSync(join(x.data, "conversation.log"), "utf8");
  assert.match(log, /^\d\d:\d\d:\d\d 나: 비밀 이야기\n\d\d:\d\d:\d\d 답: 답이에요: 비밀 이야기\.\n$/);
  for (const f of ["metrics.jsonl", "conversation.log", "state.json"]) assert.equal(statSync(join(x.data, f)).mode & 0o777, 0o600, f);
});
