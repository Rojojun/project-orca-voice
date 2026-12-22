// 음성과 글을 나누는 규칙(proposals/002-channels.md 5절의 "형식을 어겼을 때"와 "화면에 더하지 못했을 때").
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { Channel } from "../src/speech/channel.ts";
import type { Note, Piece } from "../src/speech/channel.ts";
import { SCREEN_SAY, TurnOutput } from "../src/speech/output.ts";
import { speakable } from "../src/speech/speakable.ts";
import { asksForScreen } from "../src/visual/ask.ts";

const show = (pieces: Piece[]): string[] => pieces.map((p) => (p.t === "sentence" ? p.text : `[${p.title}${p.marked ? "" : "?"}] ${p.body}`));
function read(text: string, cut: (left: number) => number = (n) => n): string[] {
  const c = new Channel();
  const out: Piece[] = [];
  for (let i = 0; i < text.length; ) {
    const n = Math.max(1, cut(text.length - i));
    out.push(...c.push(text.slice(i, i + n)));
    i += n;
  }
  out.push(...c.flush());
  assert.equal(c.writing, null);
  return show(out);
}

const CASES: [string, string, string[]][] = [
  ["지킨 형식", '끝났습니다.\n<note title="결과">\n- a\n- b\n</note>\n화면에 적었습니다.', ["끝났습니다.", "[결과] - a\n- b", "화면에 적었습니다."]],
  ["표시만 없는 보통 글", "a < b이고 c > d입니다. 끝입니다.", ["a < b이고 c > d입니다.", "끝입니다."]],
  ["닫지 않음", '끝입니다.\n<note title="ㄱ">\n내용입니다. 더 있습니다.', ["끝입니다.", "[ㄱ] 내용입니다. 더 있습니다."]],
  ["닫다가 끊김", '끝입니다.\n<note title="ㄱ">\n내용\n</no', ["끝입니다.", "[ㄱ] 내용"]],
  ["여는 표시에서 끊김", '끝입니다.\n<note tit', ["끝입니다."]],
  ["여는 표시의 앞부분에서 끊김", "끝입니다. <no", ["끝입니다."]],
  ["닫는 표시만 있음", "끝입니다.</note> 다음입니다.", ["끝입니다.", "다음입니다."]],
  ["대문자", '<NOTE TITLE="ㄱ">a</Note>끝입니다.', ["[ㄱ] a", "끝입니다."]],
  ["빈칸", '< note  title = "ㄱ" >a< / note >끝입니다.', ["[ㄱ] a", "끝입니다."]],
  ["홑따옴표", "<note title='ㄱ'>a</note>", ["[ㄱ] a"]],
  ["굽은 따옴표", "<note title=“ㄱ ㄴ”>a</note>", ["[ㄱ ㄴ] a"]],
  ["따옴표 없음", "<note title=ㄱ ㄴ>a</note>", ["[ㄱ ㄴ] a"]],
  ["제목 없음", "<note>a</note>", ["[메모] a"]],
  ["빈 제목", '<note title="">a</note>', ["[메모] a"]],
  ["제목 안의 부등호", '<note title="a > b">c</note>', ["[a > b] c"]],
  ["따옴표를 닫지 않음", '<note title="ㄱ>\na\n</note>\n끝입니다.', ["[ㄱ] a", "끝입니다."]],
  ["비슷한 다른 표시", "<notebook>은 다릅니다.", ["<notebook>은 다릅니다."]],
  ["표시를 설명하는 글", "`<note>`는 표시입니다.", ["`<note>`는 표시입니다."]],
  ["코드로 끝나고 줄을 바꾸지 않은 글", '찾습니다.\n<note title="ㄱ">\n`lsof -i :8080`</note>\n화면에 적었습니다. 되살릴 수 없습니다.', ["찾습니다.", "[ㄱ] `lsof -i :8080`", "화면에 적었습니다.", "되살릴 수 없습니다."]],
  ["코드 블록에 붙은 닫는 표시", '찾습니다.\n<note title="ㄱ">\n```sh\nls\n```</note>\n화면에 적었습니다.', ["찾습니다.", "[ㄱ] ```sh\nls\n```", "화면에 적었습니다."]],
  ["코드에 붙은 여는 표시", '바꾼 파일은 `src/a.ts`<note title="ㄱ">\n- a\n</note>\n화면에 적었습니다.', ["바꾼 파일은 `src/a.ts`", "[ㄱ] - a", "화면에 적었습니다."]],
  ["코드 블록에 붙은 여는 표시", '이렇습니다.\n```sh\nls\n```<note title="ㄱ">a</note>', ["이렇습니다.", "[메모?] ```sh\nls\n```", "[ㄱ] a"]],
  ["짝이 없는 백틱 다음 줄의 표시", '백틱(`)입니다.\n<note title="ㄱ">a</note>', ["백틱(`)입니다.", "[ㄱ] a"]],
  ["글 다음에 표시를 설명하는 글", '<note title="ㄱ">`a</note>\n`<note>`는 표시입니다.', ["[ㄱ] `a", "`<note>`는 표시입니다."]],
  ["줄을 바꾼 여는 표시", '끝입니다.<note\n title="ㄱ">a</note>', ["끝입니다.", "[ㄱ] a"]],
  ["꺾쇠를 닫지 않은 여는 표시", "<note\n본문입니다.\n</note>끝입니다.", ["[메모] 본문입니다.", "끝입니다."]],
  ["글만 있음", '<note title="ㄱ">a</note>', ["[ㄱ] a"]],
  ["내용이 없음", '<note title="ㄱ"></note>', ["[ㄱ] "]],
  ["스스로 닫음", "<note/>끝입니다.", ["끝입니다."]],
  ["글 안의 코드와 부등호", '<note title="ㄱ">\n```html\n<b>x</b> a < b\n```\n</note>', ["[ㄱ] ```html\n<b>x</b> a < b\n```"]],
  ["글 둘", '<note title="ㄱ">a</note>\n<note title="ㄴ">b</note>', ["[ㄱ] a", "[ㄴ] b"]],
  ["표시 없는 코드", "이렇습니다.\n```sh\nls -la\n```\n끝입니다.", ["이렇습니다.", "[메모?] ```sh\nls -la\n```", "끝입니다."]],
  ["표시 없는 표", "이렇습니다.\n| a | b |\n|---|---|\n| 1 | 2 |\n\n끝입니다.", ["이렇습니다.", "[메모?] | a | b |\n|---|---|\n| 1 | 2 |", "끝입니다."]],
];

describe("음성과 글 나누기", () => {
  for (const [name, text, want] of CASES) {
    test(name, () => assert.deepEqual(read(text).map((s) => s.trimEnd()), want.map((s) => s.trimEnd())));
  }

  test("스트림을 어떻게 잘라도 결과가 같고, 표시가 소리로 새지 않는다", () => {
    let seed = 7;
    const random = (): number => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (const [name, text] of CASES) {
      const whole = read(text);
      assert.deepEqual(read(text, () => 1), whole, name);
      for (let i = 0; i < 60; i++) assert.deepEqual(read(text, () => 1 + Math.floor(random() * 9)), whole, name);
      if (!/비슷한|설명/.test(name)) for (const s of whole.filter((x) => !x.startsWith("["))) assert.doesNotMatch(s, /<\s*\/?\s*note/i, name);
    }
  });
});

type Job = { note: Note; done: (ok: boolean) => void; signal: AbortSignal };
function rig(waitMs = 10_000) {
  const jobs: Job[] = [];
  const said: string[] = [];
  const holds: boolean[] = [];
  const missed = new Set<string>();
  const out = new TurnOutput({
    add: (note, signal) => new Promise((done) => jobs.push({ note, done, signal })),
    say: (t) => speakable(t) !== "" && said.push(t) > 0,
    hold: (on) => void holds.push(on),
    missed: (title) => (missed.add(title), () => missed.delete(title)),
    waitMs,
  });
  const text = (s: string): void => {
    const c = new Channel();
    out.push([...c.push(s), ...c.flush()]);
  };
  return { jobs, said, holds, missed, out, text, tick: () => sleep(1) };
}
const NOTE = '결론입니다.\n<note title="ㄱ">a</note>\n화면에 표를 적었습니다.';

describe("화면을 가리키는 말", () => {
  test("더해졌다는 답이 온 뒤에만 나온다. 그동안 스몰톡을 막는다", async () => {
    const x = rig();
    x.text(NOTE);
    let ended: boolean | null = null;
    void x.out.end().then((v) => (ended = v));
    await x.tick();
    assert.deepEqual([x.said, x.holds, ended], [["결론입니다."], [true], null]);
    x.jobs[0]!.done(true);
    await x.tick();
    assert.deepEqual([x.said, x.holds, ended], [["결론입니다.", "화면에 표를 적었습니다."], [true, false], true]);
    assert.equal(x.missed.size, 0);
  });

  test("실패하면 그 말을 버리고 띄우지 못했다고 말한다. 여러 번 실패해도 한 번만 말한다", async () => {
    const x = rig();
    x.text(NOTE);
    x.text('<note title="ㄴ">b</note>\n아래에 더 적었습니다.');
    x.jobs[0]!.done(false);
    x.jobs[1]!.done(false);
    assert.equal(await x.out.end(), true);
    assert.deepEqual(x.said, ["결론입니다.", SCREEN_SAY.failed]);
    assert.deepEqual([...x.missed], ["ㄱ", "ㄴ"]);
  });

  test("정한 시간 안에 답이 없으면 실패로 본다. 늦게라도 더해지면 알릴 것에서 뺀다", async () => {
    const x = rig(20);
    x.text(NOTE);
    assert.equal(await x.out.end(), true);
    assert.deepEqual(x.said, ["결론입니다.", SCREEN_SAY.failed]);
    assert.deepEqual([...x.missed], ["ㄱ"]);
    x.jobs[0]!.done(true);
    await x.tick();
    assert.deepEqual([...x.missed], []);
  });

  test("글만 있고 음성이 없으면 더해진 뒤 데몬이 말한다", async () => {
    const x = rig();
    x.text('<note title="ㄱ">a</note>');
    const end = x.out.end();
    await x.tick();
    assert.deepEqual(x.said, []);
    x.jobs[0]!.done(true);
    assert.equal(await end, true);
    assert.deepEqual(x.said, [SCREEN_SAY.onlyNote]);
  });

  test("도구 앞의 말은 글을 가리키는 음성으로 치지 않는다", async () => {
    const x = rig();
    x.text("로그를 보겠습니다.");
    x.out.tool();
    x.text('<note title="ㄱ">a</note>');
    x.jobs[0]!.done(true);
    await x.out.end();
    assert.deepEqual(x.said, ["로그를 보겠습니다.", SCREEN_SAY.onlyNote]);
  });

  test("표시 없는 표나 코드는 더해진 뒤 적었다고 말하고, 뒤의 말은 실패해도 버리지 않는다", async () => {
    for (const ok of [true, false]) {
      const x = rig();
      x.text("이렇습니다.\n```sh\nls\n```\n위험하지는 않습니다.");
      assert.deepEqual(x.said, ["이렇습니다."]);
      x.jobs[0]!.done(ok);
      await x.out.end();
      assert.deepEqual(x.said, ["이렇습니다.", ok ? SCREEN_SAY.wrote : SCREEN_SAY.failed, "위험하지는 않습니다."]);
    }
  });

  test("내용이 없는 글은 더하지 않고 적었다고 말하지도 않는다", async () => {
    const x = rig();
    x.text('<note title="ㄱ"></note>화면에 적었습니다.');
    await x.out.end();
    assert.deepEqual([x.jobs.length, x.said], [0, [SCREEN_SAY.failed]]);
  });

  test("중단하면 붙잡은 말을 버리고, 더하지 않은 글을 알린다", async () => {
    const x = rig();
    x.text(NOTE);
    const end = x.out.end();
    x.out.cancel();
    assert.equal(await end, false);
    assert.equal(x.jobs[0]!.signal.aborted, true);
    assert.deepEqual([x.said, [...x.missed], x.holds], [["결론입니다."], ["ㄱ"], [true, false]]);
    x.jobs[0]!.done(false);
    x.text("더 있습니다.");
    await x.tick();
    assert.deepEqual(x.said, ["결론입니다."]);
  });
});

test("화면으로 보여 달라는 말만 알아듣는다", () => {
  for (const t of ["화면으로 보여 줘", "그거 화면에 띄워 줘", "표로 정리해 줘", "글로 적어 줘", "차이를 화면에 좀 적어 줄래?", "로그 보여줘"]) assert.equal(asksForScreen(t), true, t);
  for (const t of ["로그인 화면 고치는 워커 어때?", "화면에 띄우지 말고 말로 해 줘", "말로만 설명해 줘", "지금 뭐 하고 있어?", "화면 없이 알려 줘", "표가 왜 깨졌지?"]) assert.equal(asksForScreen(t), false, t);
});
