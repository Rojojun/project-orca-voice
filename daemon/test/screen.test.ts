// 글을 보여 주는 화면 하나: 파일, Orca 탭, 앞으로 가져오기, 그리기(proposals/002-channels.md 4절). orca는 가짜다.
import assert from "node:assert/strict";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { classify } from "../src/policy/classify.ts";
import type { Mine } from "../src/policy/classify.ts";
import { Runner } from "../src/policy/run.ts";
import { cardsIn, markdown, page } from "../src/visual/render.ts";
import { Screen } from "../src/visual/screen.ts";
import { FAKE_ORCA, FakeOrca, replies, spaceId } from "../testkit/orca.ts";
import type { Replies } from "../testkit/orca.ts";
import { newDir } from "../testkit/stt/tools.ts";

const on = (): AbortSignal => new AbortController().signal;
function rig(world: Replies = replies({}), dir = newDir("screen")) {
  const orca = new FakeOrca(dir, world);
  const logs: string[] = [];
  const x = { shown: 0 };
  const open = (): Screen => new Screen({
    runner: new Runner({ bins: { orca: FAKE_ORCA, git: "/x", gh: "/x", curl: "/x" }, cwd: dir, env: { ...process.env, ...orca.env }, log: (l) => logs.push(l) }),
    dataDir: dir, log: (l) => logs.push(l), onShown: () => x.shown++,
  });
  const file = join(dir, "visuals/screen.html");
  return { x, dir, orca, logs, open, screen: open(), file, titles: () => cardsIn(readFileSync(file, "utf8")).map((c) => c.title), kinds: () => orca.changes().map((c) => c.split(" ").slice(0, 2).join(" ").replace(/ --page$/, "")) };
}
const note = (title: string, body = "내용"): { title: string; body: string } => ({ title, body });

describe("화면 하나", { concurrency: 4 }, () => {
  test("글 셋을 이어 더하면 탭은 하나이고 셋이 순서대로 있다. 데몬을 다시 띄워도 새 탭이 생기지 않는다", async () => {
    const r = rig();
    assert.deepEqual(await Promise.all(["ㄱ", "ㄴ", "ㄷ"].map((t) => r.screen.add(note(t), false, on()))), [true, true, true]);
    assert.deepEqual(r.titles(), ["ㄱ", "ㄴ", "ㄷ"]);
    assert.equal(r.orca.tabs().length, 1);
    assert.equal(await r.open().add(note("ㄹ"), false, on()), true);
    assert.deepEqual(r.titles(), ["ㄱ", "ㄴ", "ㄷ", "ㄹ"]);
    assert.equal(r.orca.tabs().length, 1);
    assert.deepEqual(r.orca.tabs()[0]!.cards, cardsIn(readFileSync(r.file, "utf8")).map((c) => c.id));
    assert.equal(r.orca.changes().filter((c) => c.startsWith("tab create")).length, 1);
  });

  test("부탁하지 않은 갱신은 앞으로 가져오지 않는다. 처음 여는 때만 --focus를 쓴다", async () => {
    const r = rig();
    for (const t of ["ㄱ", "ㄴ", "ㄷ"]) await r.screen.add(note(t), false, on());
    const [first, ...rest] = r.orca.changes();
    assert.match(first!, /^tab create .*--split right --focus/);
    assert.ok(rest.length >= 2);
    for (const c of rest) assert.doesNotMatch(c, /--focus|activate|switch/);
    assert.equal(r.x.shown, 0);
  });

  test("보여 달라고 했으면 더한 뒤에 앞으로 가져온다", async () => {
    const r = rig();
    await r.screen.add(note("ㄱ"), false, on());
    await r.screen.add(note("ㄴ"), true, on());
    assert.match(r.orca.changes().at(-2)!, /^eval /);
    assert.match(r.orca.changes().at(-1)!, /^tab switch --page \S+ --focus/);
    assert.equal(r.x.shown, 1);
  });

  test("다른 작업 공간으로 옮겼으면 거기에 다시 열고 옛 탭을 닫는다. 남의 탭은 건드리지 않는다", async () => {
    const spaces = [{ name: "a", path: "/work/a", active: true }, { name: "b", path: "/work/b", active: false }];
    const r = rig(replies({ spaces }));
    await r.screen.add(note("ㄱ"), false, on());
    const foreign = { browserPageId: "page-남", url: "https://example.com/screen.html", worktreeId: spaceId("/work/a"), cards: [] };
    r.orca.setTabs([foreign, ...r.orca.tabs()]);
    r.orca.answer(replies({ spaces: [{ ...spaces[0]!, active: false }, { ...spaces[1]!, active: true }] }));
    assert.equal(await r.screen.add(note("ㄴ"), false, on()), true);
    assert.deepEqual(r.orca.tabs().map((t) => [t.url === foreign.url, t.worktreeId, t.cards.length]), [[true, spaceId("/work/a"), 0], [false, spaceId("/work/b"), 2]]);
  });

  test("미리 읽어 둔 상태는 한 번만 쓰고, 그사이 탭이 닫혔어도 새로 연다", async () => {
    const r = rig();
    const reads = (): number => r.orca.calls().filter((a) => a[1] === "list").length;
    r.screen.prepare();
    assert.equal(await r.screen.add(note("ㄱ"), false, on()), true);
    assert.equal(reads(), 1);
    assert.equal(await r.screen.add(note("ㄴ"), false, on()), true);
    assert.equal(reads(), 2);
    r.screen.prepare();
    await r.screen.add(note("ㄷ"), false, on());
    r.screen.prepare();
    while (reads() < 4) await new Promise((f) => setTimeout(f, 20));
    await new Promise((f) => setTimeout(f, 200));
    r.orca.setTabs([]);
    assert.equal(await r.screen.add(note("ㄹ"), false, on()), true);
    assert.deepEqual(r.orca.tabs().map((t) => t.cards.length), [4]);
  });

  test("사용자가 탭을 닫았으면 다시 열고 앞의 글도 보인다", async () => {
    const r = rig();
    await r.screen.add(note("ㄱ"), false, on());
    r.orca.setTabs([]);
    assert.equal(await r.screen.add(note("ㄴ"), false, on()), true);
    assert.equal(r.orca.tabs()[0]!.cards.length, 2);
  });

  test("더하지 못하면 false이고, 글은 파일에 남아 다음에 함께 보인다", async () => {
    const r = rig();
    await r.screen.add(note("ㄱ"), false, on());
    r.orca.answer({ ...replies({}), $tabs: { error: { code: "browser_eval_error", message: "x" } } as never });
    assert.equal(await r.screen.add(note("ㄴ"), false, on()), false);
    assert.match(r.logs.join("\n"), /화면에 더하지 못함/);
    r.orca.answer(replies({}));
    assert.equal(await r.screen.add(note("ㄷ"), false, on()), true);
    assert.deepEqual([r.titles(), r.orca.tabs().map((t) => t.cards.length)], [["ㄱ", "ㄴ", "ㄷ"], [3]]);
  });

  test("끊긴 턴의 글은 파일에도 탭에도 더하지 않는다", async () => {
    const r = rig();
    const stop = new AbortController();
    const first = r.screen.add(note("ㄱ"), false, on());
    const second = r.screen.add(note("ㄴ"), false, stop.signal);
    stop.abort();
    assert.deepEqual([await first, await second], [true, false]);
    assert.deepEqual(r.titles(), ["ㄱ"]);
  });

  test("최근 30개만 두고, 파일은 나만 읽을 수 있으며 임시 파일이 남지 않는다", async () => {
    const r = rig();
    const old = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, title: `${i + 1}`, html: "", at: 1 }));
    writeFileSync(r.file, page(old, "n"));
    await r.open().add(note("새 글"), false, on());
    assert.deepEqual([r.titles().length, r.titles()[0], r.titles().at(-1)], [30, "2", "새 글"]);
    assert.equal(statSync(r.file).mode & 0o777, 0o600);
    assert.equal(existsSync(`${r.file}.new`), false);
  });
});

test("탭 명령은 우리 주소와 우리 탭에만, 식은 카드 더하기와 옮겨 가기에만 허락한다", () => {
  const none: ReadonlySet<string> = new Set();
  const url = "file:///d/visuals/screen.html";
  const m: Mine = { desk: null, terminals: none, dispatches: none, questions: none, commands: none, gitDirs: none, store: "/d", screen: { url, pages: new Set(["p1"]) } };
  const card = JSON.stringify({ id: 1, title: '"); fetch("x', html: "<p>a</p>", at: 2 });
  const W = "id:repo-1::/work/a";
  for (const a of [
    ["tab", "create", "--url", url, "--worktree", W, "--split", "right", "--focus"], ["tab", "switch", "--page", "p1", "--focus"], ["tab", "close", "--page", "p1"],
    ["eval", "--page", "p1", "--expression", `ov.add(${card})`], ["eval", "--page", "p1", "--expression", 'ov.focus("c1-s2")'],
  ]) {
    assert.equal(classify("orca", a, m).do, "run", a.join(" "));
    assert.notEqual(classify("orca", a).do, "run", `화면이 없을 때: ${a.join(" ")}`);
  }
  for (const a of [
    ["tab", "create", "--url", "https://example.com", "--worktree", W], ["tab", "create", "--url", `${url}?x`, "--worktree", W], ["tab", "create", "--url", url], ["tab", "create", "--url", url, "--worktree", "active"],
    ["tab", "switch", "--page", "p2"], ["tab", "close", "--page", "p2"], ["tab", "close"], ["tab", "close", "--page", "p1", "--all"],
    ["eval", "--page", "p2", "--expression", `ov.add(${card})`], ["eval", "--expression", `ov.add(${card})`],
    ...["1", "ov.add(1)", "ov.add({})", `ov.add(${card});alert(1)`, `ov.add(${card}),fetch("x")`, `ov.add( ${card})`, "ov.add(fetch('x'))", 'ov.focus("a");x("b")', "ov.focus(document)", 'ov.add({"id":1,"title":"a","html":"b","at":2,"__proto__":{}})'].map((e) => ["eval", "--page", "p1", "--expression", e]),
  ]) assert.notEqual(classify("orca", a, m).do, "run", a.join(" "));
});

describe("그리기", () => {
  const cases: [string, string, string][] = [
    ["문단과 강조", "가 **나** *다* `a<b`\n라", "<p>가 <strong>나</strong> <em>다</em> <code>a&#60;b</code><br>라</p>"],
    ["제목", "# 가\n## 나", "<h3>가</h3>\n<h4>나</h4>"],
    ["목록", "- 가\n  - 나\n- [x] 다", "<ul><li>가<ul><li>나</li></ul></li><li>☑ 다</li></ul>"],
    ["번호", "3. 가\n4. 나", '<ol start="3"><li>가</li><li>나</li></ol>'],
    ["표", "| 이름 | 값 |\n|---|---|\n| `a|b` | |\n", '<div class="wide"><table><thead><tr><th>이름</th><th>값</th></tr></thead><tbody><tr><td><code>a|b</code></td><td></td></tr></tbody></table></div>'],
    ["코드", "```ts\n<a> && b\n```\n끝", "<pre><code>&#60;a&#62; &#38;&#38; b</code></pre>\n<p>끝</p>"],
    ["닫지 않은 코드", "```\n**x**", "<pre><code>**x**</code></pre>"],
    ["인용과 줄", "> 가\n\n---", "<blockquote><p>가</p></blockquote>\n<hr>"],
    ["링크는 글자로만", "[문서](https://a.b/c) ![](x.png)", "<p>문서 (https://a.b/c) x.png</p>"],
    ["곱셈은 강조가 아니다", "2 * 3 * 4", "<p>2 * 3 * 4</p>"],
  ];
  for (const [name, md, want] of cases) test(name, () => assert.equal(markdown(md), want));

  test("넣은 HTML은 모두 글자가 된다", () => {
    const bad = ["<script>alert(1)</script>", '<img src=x onerror="a()">', "- <b>x</b>", "| <i>a</i> |\n|--|\n| <a href=x>y</a> |", "`<svg onload=a()>`", "**<b>**", "> <iframe>", "```\n</code></pre><script>\n```", "# <h1 onclick=a>", "[<b>](javascript:a())"];
    const ok = /<\/?(?:p|br|h[3-6]|ul|ol|li|strong|em|del|code|pre|blockquote|hr|table|thead|tbody|tr|th|td|div)(?: (?:class="wide"|start="\d+"))?>/g;
    for (const md of bad) assert.doesNotMatch(markdown(md).replace(ok, ""), /[<>]/, md);
  });

  test("카드의 내용이 파일의 표시를 닫지 못하고, 그대로 되읽힌다", () => {
    const cards = [{ id: 1, title: "</script><script>x", html: "<p>a</p><!-- <script>", at: 5 }];
    const html = page(cards, "N");
    assert.equal(html.match(/<script/g)!.length, 3);
    assert.deepEqual(cardsIn(html), cards);
    assert.match(html, /default-src 'none'.*script-src 'nonce-N'/);
    for (const broken of ["", "x", html.replace('"id":1', '"id":"1"'), html.replace("[{", "[[{")]) assert.deepEqual(cardsIn(broken), []);
  });

});
