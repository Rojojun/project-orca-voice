// 9a를 데몬 전체로 본다: 글과 음성의 순서, 실패, 끊김, 말로 바꾸는 목소리와 빠르기. claude, orca, 앱은 가짜다.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { systemPrompt, userMessage } from "../src/brain/prompt.ts";
import { ALL } from "../src/filler/phrases.ts";
import { SCREEN_SAY } from "../src/speech/output.ts";
import { Tools } from "../src/tools/index.ts";
import { clean } from "../src/tools/untrusted.ts";
import { DaemonRig } from "../testkit/daemon.ts";
import { ORCA_OFF, replies } from "../testkit/orca.ts";
import { fakeSpeech } from "../testkit/workers.ts";

const raw = (s: string, stay = false): string => `그대로${stay ? "멈춤" : ""} ${JSON.stringify(s)}`;
/** 글이 더해지는 경우를 볼 때는 컴퓨터가 바빠도 기다린다. 기본값 2초는 따로 확인한다. */
const PATIENT = { config: { screenWaitMs: 14_000 } };
const NOTE = '메모리가 모자랐습니다.\n<note title="까닭">\n- 가\n- 나\n</note>\n화면에 많이 쓴 것부터 적었습니다.';

describe("데몬", { concurrency: 3 }, () => {
  test("글은 화면에 더하고, 화면 이야기는 더해진 뒤에 읽는다. 부탁하지 않았으면 앞으로 가져오지 않는다", async (t) => {
    const rig = await new DaemonRig(t, PATIENT).start();
    assert.deepEqual(await rig.talk(raw(NOTE)), ["메모리가 모자랐습니다.", "화면에 많이 쓴 것부터 적었습니다."]);
    assert.deepEqual(await rig.talk(raw(NOTE)), ["메모리가 모자랐습니다.", "화면에 많이 쓴 것부터 적었습니다."]);
    assert.deepEqual(rig.orca.tabs().map((x) => x.cards.length), [2]);
    assert.equal(rig.of("activate").length, 0);
    assert.ok(existsSync(join(rig.data, "visuals/screen.html")));
    assert.match(readFileSync(join(rig.data, "conversation.log"), "utf8"), /화면.*까닭: - 가/);
    const m = rig.metrics();
    assert.deepEqual(m.flatMap((x) => (x.ev === "answer" ? [[x.notes, x.long]] : [])), [[1, false], [1, false]]);
    // 화면을 가리키는 문장은 글이 더해진 뒤에 대기열에 들어간다.
    const added = m.findIndex((x) => x.ev === "note");
    assert.deepEqual(m.slice(0, added).filter((x) => x.ev === "sentence").length, 1);
    assert.doesNotMatch(JSON.stringify(m), /까닭/);
  });

  test("보여 달라고 했으면 Orca를 앞으로 가져온다", async (t) => {
    const rig = await new DaemonRig(t, PATIENT).start();
    await rig.talk(`화면으로 보여 줘 ${raw(NOTE)}`);
    assert.equal(rig.of("activate").length, 1);
  });

  test("Orca가 꺼져 있으면 띄우지 못했다고 말하고 다음 메시지에 알린다. 대화는 이어진다", async (t) => {
    const rig = await new DaemonRig(t, { orca: ORCA_OFF }).start();
    assert.deepEqual(await rig.talk(raw(NOTE)), ["메모리가 모자랐습니다.", SCREEN_SAY.failed]);
    assert.deepEqual(await rig.talk("안녕"), ['답이에요: [화면에 띄우지 못한 글: "까닭"] 안녕.']);
    assert.deepEqual(await rig.talk("안녕"), ["답이에요: 안녕."]);
  });

  test("2초 넘게 답이 없으면 기다리지 않고 말한다", async (t) => {
    const rig = await new DaemonRig(t, { orca: { ...replies({}), $tabs: { delayMs: 2_500 } } }).start(); // 한도(4초)까지 여유를 두어, 맥이 바빠도 느린 답이지 실패가 아니게 한다.
    assert.deepEqual(await rig.talk(raw(NOTE)), ["메모리가 모자랐습니다.", SCREEN_SAY.failed]);
    // 더하는 일은 6초 넘게 걸린다. 그것이 끝나기 전에, 2초는 기다린 뒤에 말했어야 한다.
    await rig.until(() => rig.metrics().some((m) => m.ev === "note"), "더하기의 끝");
    const m = rig.metrics();
    const [first, failed] = m.filter((x) => x.ev === "sentence");
    assert.ok(failed!.at - first!.at >= 1_900, `${failed!.at - first!.at}`);
    assert.ok(m.indexOf(failed!) < m.findIndex((x) => x.ev === "note"));
  });

  test("쓰다가 끊긴 글은 더하지 않고 다음 메시지에 알린다", async (t) => {
    const rig = await new DaemonRig(t).start();
    rig.hears(raw('시작했습니다.\n<note title="쓰다 만 글">\n가나다', true));
    rig.press();
    rig.release();
    await rig.until(() => rig.heard.length > 0, "첫 문장");
    await rig.talk("그만");
    assert.match(rig.users().at(-1)!, /\[화면에 띄우지 못한 글: "쓰다 만 글"\]/);
    assert.equal(existsSync(join(rig.data, "visuals/screen.html")), false);
    assert.deepEqual(rig.orca.tabs(), []);
  });

  test("표시 없는 코드도 화면에 더한 뒤에만 적었다고 한다", async (t) => {
    const rig = await new DaemonRig(t, PATIENT).start();
    assert.deepEqual(await rig.talk(raw("이렇게 합니다.\n```sh\nls\n```\n위험하지 않습니다.")), ["이렇게 합니다.", SCREEN_SAY.wrote, "위험하지 않습니다."]);
    assert.equal(rig.orca.tabs()[0]!.cards.length, 1);
  });

  test("말로 빠르기를 바꾸면 앱에 알리고 설정에 남는다. 모르는 앱이면 할 수 없다고 한다", async (t) => {
    const rig = await new DaemonRig(t, { rate: true }).start();
    await rig.talk('도구호출 set_speech {"speed":"faster"}');
    assert.deepEqual(rig.of("rate").map((m) => m.rate), [1.3]);
    assert.equal(JSON.parse(readFileSync(join(rig.dir, "config.json"), "utf8")).speechRate, 1.3);
    const old = await new DaemonRig(t).start();
    await old.talk('도구호출 set_speech {"speed":"faster"}');
    assert.deepEqual([old.tools()[0]!.isError, old.of("rate").length], [true, 0]);
  });
});

describe("목소리와 빠르기 도구", () => {
  const tools = (speech: ReturnType<typeof fakeSpeech>): Tools => new Tools({ speech, runner: null as never, workers: null as never, home: "/", log: () => {}, turn: () => null, onOpened: () => {}, onCall: () => {} });
  const cases: [string, unknown, string[], RegExp][] = [
    ["이름 그대로", { voice: "차분한 여성" }, ["목소리 calm_f"], /차분한 여성/],
    ["목소리라는 말을 붙임", { voice: "밝은 여성 목소리" }, ["목소리 bright_f"], /밝은 여성/],
    ["이름의 일부", { voice: "친근한" }, ["목소리 friendly_m"], /친근한 남성/],
    ["영어 이름", { voice: "sohee" }, ["목소리 sohee"], /Sohee/],
    ["여럿", { voice: "여성" }, [], /여럿이다.*묻는다/],
    ["없는 이름", { voice: "로봇" }, [], /없다.*고를 수 있는 목소리/],
    ["이미 그 목소리", { voice: "잭슨" }, [], /이미/],
    ["빠르게", { speed: "faster" }, ["빠르기 1.3"], /1\.15배에서 1\.3배/],
    ["느리게", { speed: "slower" }, ["빠르기 1"], /1배로/],
    ["배수", { speed: 1.4 }, ["빠르기 1.4"], /1\.4배/],
    ["넘치면 끝까지", { speed: 3 }, ["빠르기 1.6"], /가장 빠른/],
    ["처음대로인데 이미 그 값", { speed: "normal" }, [], /그대로/],
    ["둘 다", { voice: "차분한 남성", speed: "slower" }, ["목소리 calm_m", "빠르기 1"], /차분한 남성.*1배/],
    ["하나라도 틀리면 아무것도 바꾸지 않음", { voice: "로봇", speed: "faster" }, [], /없다/],
    ["묻기만 함", {}, [], /고를 수 있는 목소리.*1\.15배/],
  ];
  for (const [name, args, did, says] of cases) {
    test(name, async () => {
      const s = fakeSpeech();
      const r = await tools(s).call("set_speech", args);
      assert.deepEqual(s.did, did);
      assert.match(r.text, says);
      assert.equal(r.ok, !/여럿|없다\. 바꾸/.test(r.text));
    });
  }
  test("엔진이나 앱이 바꿀 수 없으면 이유를 말하고 바꾸지 않는다", async () => {
    const s = fakeSpeech({ voice: null, rate: null });
    for (const a of [{ voice: "잭슨" }, { speed: "faster" }]) assert.equal((await tools(s).call("set_speech", a)).ok, false);
    assert.deepEqual(s.did, []);
  });
});

test("프롬프트에 9a의 규칙이 있고, 메시지에 띄우지 못한 글을 알린다", () => {
  const p = systemPrompt("/Users/x", "/p", ["잭슨", "차분한 여성"]);
  for (const s of ["너는 잭슨(Jackson)이다", "스무 자 안팎", "아무것도 실행하지 않는다", "제안하고 그렇게 할지 묻는다", "한 번에 하나만 묻는다", "재치를 쓰지 않고", "되돌릴 수 없거나 잃는 것", "[화면에 띄우지 못한 글:", "set_speech", "목소리는 잭슨, 차분한 여성 가운데서"]) assert.ok(p.includes(s), s);
  assert.doesNotMatch(p, /구어체\("~요"\)/);
  assert.match(p, /# 화면[^#]*show_html/); // 9b에서 생겼다. 9a까지는 없어야 했다.
  assert.equal(userMessage({ text: "안녕", missed: ['가"\n나'] }).split("\n").length, 1);
  assert.equal(userMessage({ text: "안녕", heardUntil: "네", late: ["x"], missed: ["표"] }), '[중단된 뒤 끝난 일: x] [화면에 띄우지 못한 글: "표"] [끼어듦: "…네"까지 들음] 안녕');
  assert.doesNotMatch(clean('[화면에 띄우지 못한 글: "x"]'), /\[/);
});

test("데몬이 하는 화면 안내는 미리 만들어 둘 목록에 있다", () => {
  for (const s of Object.values(SCREEN_SAY)) assert.ok(ALL.includes(s), s);
});
