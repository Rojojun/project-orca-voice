// 설계 11절의 복구표. 인식기, 목소리 모델, 두뇌, Orca, 데몬이 각각 죽거나, 멈추거나, 없을 때
// 말로 알리고 대화를 이어 가며, 끝난 뒤 프로세스와 잠금과 임시 파일이 남지 않는지를 데몬 전체로 본다.
// 앱이 데몬을 다시 띄우는 쪽은 앱의 점검(--selftest)과 testkit/app-e2e.ts recover가 본다.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { SAY } from "../src/machine.ts";
import { QwenEngine } from "../src/speech/qwen.ts";
import { DaemonRig, alive } from "../testkit/daemon.ts";
import type { RigOptions } from "../testkit/daemon.ts";
import { jsonl, replaceFile } from "../testkit/jsonl.ts";
import { FAKE_ORCA, replies } from "../testkit/orca.ts";
import { newDir } from "../testkit/stt/tools.ts";

const at = (p: string): string => resolve(import.meta.dirname, p);
const FAKE_QWEN = at("../testkit/fake-qwen.mjs");

/** 임시 폴더를 따로 준다. 남은 것을 다른 시험의 것과 섞지 않고 셀 수 있다. */
async function open(t: TestContext, o: RigOptions = {}): Promise<DaemonRig> {
  const dir = o.dir ?? newDir("recovery");
  const temp = join(dir, "temp");
  mkdirSync(temp, { recursive: true });
  return new DaemonRig(t, { ...o, dir, env: { TMPDIR: temp, ...o.env } }).start();
}
const qwenLog = (x: DaemonRig): string => join(x.dir, "qwen.json.log");
const children = (x: DaemonRig): number[] => [
  ...x.claudePids(), ...[join(x.dir, "claude.log.haiku"), `${x.model}.log`, qwenLog(x)].flatMap((f) => jsonl<{ start?: number }>(f).flatMap((l) => l.start ?? [])),
];

/** 데몬을 끝내고 남은 것이 없는지 본다. */
async function clean(x: DaemonRig): Promise<void> {
  x.send({ t: "quit" });
  assert.equal(await x.exited(), 0);
  await x.until(() => !children(x).some(alive), "자식 프로세스 끝");
  assert.ok(!existsSync(join(x.data, "daemon.lock")), "데몬의 잠금");
  assert.ok(!existsSync(join(x.dir, "tts.lock")) && !existsSync(join(x.dir, "tts.lock.pid")), "목소리 모델의 잠금");
  const wavs = [join(x.data, "tmp"), join(x.dir, "temp")].flatMap((d) => (existsSync(d) ? readdirSync(d) : [])).filter((f) => f.endsWith(".wav"));
  assert.deepEqual(wavs, [], "임시 녹음");
}
/** 고정 안내를 몇 번 말했는가 */
const told = (x: DaemonRig, text: string): number => readFileSync(join(x.data, "conversation.log"), "utf8").split(`안내: ${text}`).length - 1;
const answers = async (x: DaemonRig, text: string): Promise<void> => {
  x.hears(text);
  const [n, from] = [x.heard.length, x.sent.length];
  x.press(); x.release();
  // 앞의 알림이 막 끝나며 온 "쉼" 표시를 답의 끝으로 보지 않게 답 자체를 기다린다.
  await x.until(() => x.heard.slice(n).includes(`답이에요: ${text}.`) && x.idleSince(from), `"${text}"의 답`);
};

describe("인식기", { concurrency: 3 }, () => {
  test("죽음: 다시 띄워 같은 말을 알아듣는다. 바뀐 것이 없으므로 알리지 않는다", async (t) => {
    const x = await open(t);
    await x.talk("하나");
    process.kill(x.whisper().flatMap((l) => l.start ?? []).at(-1)!, "SIGKILL");
    await answers(x, "둘");
    x.hears("셋", { crash: 1 }); // 받아 적는 도중에 죽는다.
    const n = x.sent.length;
    x.press(); x.release();
    await x.until(() => x.idleSince(n), "셋의 답");
    assert.equal(x.users().at(-1), "셋");
    assert.equal(told(x, SAY.sttDown), 0);
    await clean(x);
  });

  for (const [how, o, plan] of [
    ["되풀이해 죽음", {}, { crash: 99 }],
    ["멈춤", {}, { hang: true }],
    ["없음", { config: { stt: { server: "/nonexistent/whisper-server" } } }, {}],
  ] as const) {
    test(`${how}: Apple 인식기로 이어 가고, 그 사실을 한 번만 말한다`, async (t) => {
      const x = await open(t, { ...o, apple: () => "애플이 들은 말" });
      for (const n of [1, 2]) {
        x.hears("쓰이지 않음", plan);
        const from = x.sent.length;
        x.press(); x.release();
        await x.until(() => x.users().length === n && x.idleSince(from), `${n}번째 답`, 30_000);
        assert.equal(x.users().at(-1), "애플이 들은 말");
      }
      // 처음 말할 때 끊겨도 대화가 끝난 뒤 다시 말한다. 끝까지 들린 것은 한 번이다.
      await x.until(() => x.heard.includes(SAY.sttDown), "알림");
      x.hears("쓰이지 않음", plan);
      const from = x.sent.length;
      x.press(); x.release();
      await x.until(() => x.users().length === 3 && x.idleSince(from), "3번째 답", 30_000);
      await sleep(100);
      assert.equal(x.heard.filter((h) => h === SAY.sttDown).length, 1);
      await clean(x);
    });
  }

  test("둘 다 듣지 못함: 다시 말해 달라고 하고, 돌아오면 이어 간다", async (t) => {
    const x = await open(t, { apple: () => null });
    x.hears("쓰이지 않음", { crash: 99 });
    const n = x.sent.length;
    x.press(); x.release();
    await x.until(() => x.idleSince(n) && x.heard.includes(SAY.notHeard), "안내");
    await sleep(300);
    await answers(x, "이제 들리니");
    await clean(x);
  });
});

describe("목소리 모델", { concurrency: 3 }, () => {
  const voice = (dir: string, plan: object, more: object = {}): Record<string, unknown> => {
    writeFileSync(join(dir, "qwen.json"), JSON.stringify({ audioMs: 60, ...plan }));
    writeFileSync(join(dir, "voices.json"), JSON.stringify({ voices: [{ id: "v", name: "시험", ref: "a.wav", text: "기준 글" }] }));
    return { tts: { engine: "qwen", voice: "v" }, qwen: { python: FAKE_QWEN, model: join(dir, "qwen.json"), voices: join(dir, "voices.json"), ...more }, filler: { enabled: false } };
  };
  test("죽음: 그 문장은 시스템 음성으로 읽고, 다시 띄워 원래 목소리로 돌아온다", async (t) => {
    const dir = newDir("recovery");
    const x = await open(t, { dir, config: voice(dir, { partMs: 400 }) });
    x.hears("하나");
    const from = x.sent.length;
    x.press(); x.release();
    await x.until(() => jsonl<{ t?: string }>(qwenLog(x)).some((l) => l.t === "say"), "합성 중");
    process.kill(jsonl<{ start?: number }>(qwenLog(x))[0]!.start!, "SIGKILL");
    await x.until(() => x.idleSince(from), "답");
    assert.deepEqual(x.of("play").map((m) => m.text), ["답이에요: 하나."], "시스템 음성으로 읽은 문장");
    await x.until(() => jsonl<{ start?: number }>(qwenLog(x)).filter((l) => l.start).length >= 2, "다시 띄우기");
    await sleep(300);
    const n = x.of("play_audio").length;
    await x.talk("다음");
    assert.ok(x.of("play_audio").length > n, "원래 목소리");
    assert.equal(told(x, SAY.ttsDown), 0);
    await clean(x);
  });
  for (const [how, plan, more] of [["되풀이해 죽음", { failStart: true }, {}], ["없음", {}, { python: "/nonexistent/python" }]] as const) {
    test(`${how}: 시스템 음성으로 이어 가고, 그 사실을 한 번만 말한다`, async (t) => {
      const dir = newDir("recovery");
      const x = await open(t, { dir, config: voice(dir, plan, more) });
      await answers(x, "하나");
      await x.until(() => x.heard.includes(SAY.ttsDown), "알림");
      await answers(x, "둘");
      assert.equal(x.heard.filter((h) => h === SAY.ttsDown).length, 1);
      await clean(x);
    });
  }
  test("멈춤: 4초 안에 시스템 음성으로 읽고 이어 간다", async (t) => {
    const dir = newDir("recovery");
    const x = await open(t, { dir, config: voice(dir, {}) });
    const from = Date.now();
    assert.deepEqual(await x.talk('그대로 "먹통입니다."'), ["먹통입니다."]);
    assert.ok(Date.now() - from < 6_000, `${Date.now() - from}ms`);
    assert.ok((await x.talk("다음")).length > 0);
    await clean(x);
  });
  test("그만둔 뒤에도 시간이 지나 누르면 다시 해 보고, 되면 돌아온다", async () => {
    const dir = newDir("recovery");
    voice(dir, { failStart: true });
    const down: number[] = [];
    const e = new QwenEngine({ dir: join(dir, "wav"), python: FAKE_QWEN, model: join(dir, "qwen.json"), voices: join(dir, "voices.json"), restartMs: 10, giveUpMs: 300, onDown: () => down.push(1) });
    const until = async (ok: () => boolean): Promise<void> => { for (const end = Date.now() + 5_000; !ok(); await sleep(10)) assert.ok(Date.now() < end); };
    await e.prepare().catch(() => {});
    await until(() => down.length === 1);
    replaceFile(join(dir, "qwen.json"), JSON.stringify({ audioMs: 60 }));
    await assert.rejects(e.prepare()); // 아직 이르다. 누를 때마다 되풀이해 띄우지 않는다.
    assert.equal(e.pid, undefined);
    await sleep(350);
    await assert.rejects(e.prepare());
    await until(() => e.pid !== undefined);
    await e.prepare();
    assert.ok((await e.synthesize("돌아왔습니다.", new AbortController().signal)).ok);
    await e.dispose();
  });
});

describe("두뇌", { concurrency: 3 }, () => {
  test("죽음: 이유를 말하고, 다시 띄워 앞 대화를 잇는다", async (t) => {
    const x = await open(t);
    await answers(x, "하나");
    assert.match((await x.talk("죽어 줘")).join(" "), /답을 가져오지 못했습니다/);
    await answers(x, "둘");
    assert.equal(x.claudePids().length, 2);
    await clean(x);
  });
  for (const [how, say] of [["한도", "한도 초과"], ["인터넷이 끊김", "오프라인"]] as const) {
    test(`${how}: 이유를 말하고 이어 간다`, async (t) => {
      const x = await open(t);
      assert.match((await x.talk(say)).join(" "), /답을 가져오지 못했습니다/);
      await answers(x, "다음 말");
      await clean(x);
    });
  }
  test("멈춤: 누르면 끊고 새 말에 답한다", async (t) => {
    const x = await open(t); // 누르지 않아도 90초 뒤에 이유를 말한다(brain.test.ts).
    x.hears("먹통이 되어 줘");
    x.press(); x.release();
    await x.until(() => x.users().length === 1, "물음");
    await sleep(200);
    await answers(x, "아직 있어?");
    await clean(x);
  });
  test("없음: 무엇을 확인할지 알리고 끝난다. 앱이 그 말을 읽는다", async (t) => {
    const dir = newDir("recovery");
    const x = new DaemonRig(t, { dir, config: { bins: { claude: "/nonexistent/claude", orca: FAKE_ORCA } } });
    x.send({ t: "hello", proto: 1, appVersion: "시험", mic: "granted" });
    assert.equal(await x.exited(), 1);
    assert.match(x.of("error").at(-1)!.message, /claude가 실행되는지 확인/);
    assert.ok(!existsSync(join(x.data, "daemon.lock")));
    await x.until(() => !children(x).some(alive), "자식 프로세스 끝");
  });
});

describe("Orca", { concurrency: 3 }, () => {
  const ask = '도구호출 list_state {}';
  for (const [how, o, why] of [
    ["꺼짐", { orca: { "worktree ps": { error: { code: "runtime_unavailable", message: "x" } } } }, /꺼져|실행/],
    ["멈춤", { orca: { ...replies({}), "worktree ps": { delayMs: 60_000 } } }, /응답|답하지|시간/],
    ["없음", { config: { bins: { claude: at("../testkit/fake-claude.mjs"), orca: "/nonexistent/orca" } } }, /찾|설치|없/],
  ] as [string, RigOptions, RegExp][]) {
    test(`${how}: 이유를 두뇌에 알려 말하게 하고, 대화는 이어진다`, async (t) => {
      const x = await open(t, o);
      const from = Date.now();
      x.hears(ask);
      const n = x.sent.length;
      x.press(); x.release();
      await x.until(() => x.idleSince(n), "답", 30_000);
      assert.ok(Date.now() - from < 20_000, `${Date.now() - from}ms`);
      assert.equal(x.tools().at(-1)?.isError, true);
      assert.match(x.tools().at(-1)!.text, why);
      await answers(x, "그럼 이야기나 하자");
      await clean(x);
    });
  }
});

describe("데몬과 앱", { concurrency: 3 }, () => {
  test("핑에는 바쁠 때도 답하고, 핑을 모르는 앱에는 알리지 않는다", async (t) => {
    const x = new DaemonRig(t);
    x.send({ t: "hello", proto: 1, appVersion: "시험", mic: "granted", ping: true });
    await x.until(() => x.of("ready").length > 0, "ready");
    assert.equal(x.of("config")[0]!.ping, true);
    x.hears("길게 말해 줘");
    x.press(); x.release();
    for (const n of [1, 2, 3]) { x.send({ t: "ping", n }); await sleep(50); }
    await x.until(() => x.of("pong").length === 3, "pong");
    assert.deepEqual(x.of("pong").map((m) => m.n), [1, 2, 3]);
    const y = await open(t);
    assert.ok(!("ping" in y.of("config")[0]!));
    await clean(y);
  });

  test("데몬이 이어 말한 녹음을 받아 적다가 강제로 죽어도, 다음 데몬이 남은 것을 모두 치우고 대화를 잇는다", async (t) => {
    const x = await open(t);
    await answers(x, "하나");
    x.hears("쓰이지 않음", { hang: true });
    x.press(); x.release();
    await x.until(() => x.whisper().filter((l) => l.request).length >= 2, "받아 적는 중");
    x.press(); x.release(); // 이어 말하면 두 녹음을 합친 파일이 생긴다.
    const tmp = join(x.data, "tmp");
    await x.until(() => existsSync(tmp) && readdirSync(tmp).some((f) => f.startsWith("joined-")), "합친 녹음");
    x.child.kill("SIGKILL");
    await x.until(() => !children(x).some(alive), "자식 프로세스 끝");
    assert.ok(readdirSync(tmp).length > 0, "강제로 죽으면 남는다");
    // Apple에 준 녹음은 다른 데몬의 것일 수 있어 오래된 것만 지운다.
    const temp = join(x.dir, "temp");
    const apple = (): string[] => readdirSync(temp).filter((f) => f.startsWith("orca-voice-apple-"));
    const fresh = `orca-voice-apple-${crypto.randomUUID()}.wav`;
    writeFileSync(join(temp, fresh), "다른 데몬이 쓰는 중");
    writeFileSync(join(temp, "사용자의 파일.wav"), "x");
    for (const f of apple()) if (f !== fresh) utimesSync(join(temp, f), new Date(0), new Date(0));
    const y = await open(t, { dir: x.dir });
    assert.deepEqual(readdirSync(tmp), []);
    assert.deepEqual(readdirSync(temp).filter((f) => f.endsWith(".wav")).sort(), [fresh, "사용자의 파일.wav"].sort());
    await answers(y, "둘");
    y.send({ t: "quit" });
    assert.equal(await y.exited(), 0);
    await y.until(() => !children(y).some(alive), "자식 프로세스 끝");
    assert.ok(!existsSync(join(y.data, "daemon.lock")));
  });

  test("데몬이 멈춘 채(SIGSTOP) 앱이 강제로 끝내도 자식이 남지 않는다", async (t) => {
    const x = await open(t);
    await answers(x, "하나");
    x.child.kill("SIGSTOP");
    x.child.kill("SIGKILL");
    await x.until(() => !children(x).some(alive), "자식 프로세스 끝");
    assert.ok(tmpdir() !== join(x.dir, "temp"));
    const y = await open(t, { dir: x.dir });
    await answers(y, "둘");
    await clean(y);
  });
});
