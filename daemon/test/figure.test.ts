// 그림(show_html): 걸러 내기, 구역, 강조, 말과 맞추기, 도구, 데몬 전체(proposals/002-channels.md 5절, 설계 9단계).
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, mock, test } from "node:test";
import { alreadySaid } from "../src/speech/conclusion.ts";
import { showHtml, SHOW_HTML } from "../src/tools/show_html.ts";
import { Shown, figureHtml, isBlank, unmark } from "../src/visual/figure.ts";
import { Pointer } from "../src/visual/pointer.ts";
import { cardsIn, markdown, page } from "../src/visual/render.ts";
import { sanitize } from "../src/visual/sanitize.ts";
import { asksForScreen } from "../src/visual/ask.ts";
import { DaemonRig } from "../testkit/daemon.ts";
import { ATTACKS } from "../testkit/attacks.ts";
import { replies } from "../testkit/orca.ts";
import { newDir } from "../testkit/stt/tools.ts";
import { z } from "zod";

const TAG = /<(\/?)([a-z][a-z\d]*)((?: [\w-]+="[^"<>]*")*)>/g;
/** 남은 것이 아는 태그와 속성뿐이고 짝이 맞는가. 브라우저가 다르게 읽을 여지가 없는 모양만 통과시킨다. */
function check(html: string, why: string): void {
  assert.doesNotMatch(html.replace(TAG, ""), /[<>]/, `${why}: 태그 밖의 꺾쇠\n${html}`);
  const open: string[] = [];
  for (const [, end, tag, attrs] of html.matchAll(TAG)) {
    assert.match(tag!, /^(?:div|p|span|b|strong|i|em|u|s|del|ins|mark|small|sub|sup|br|hr|h[3-6]|[uo]l|li|d[ldt]|table|t(?:head|body|foot|r|h|d)|caption|pre|code|kbd|samp|blockquote|fig(?:ure|caption)|details|summary|svg|g|defs|marker|path|rect|circle|ellipse|line|poly(?:line|gon)|text|tspan)$/, why);
    if (end) assert.equal(open.pop(), tag, `${why}: 짝\n${html}`);
    else if (!/^(?:br|hr)$/.test(tag!)) open.push(tag!);
    for (const [, name, value] of attrs!.matchAll(/ ([\w-]+)="([^"]*)"/g)) {
      assert.doesNotMatch(name!, /^(?:on|src|href|xlink|data|action|srcset|ping|target|http)/, why);
      assert.doesNotMatch(value!, /:\/\/|javascript|@|\\|&|image|expression|url\((?!#[\w-]+\)$)/i, `${why}: ${name}=${value}`);
      if (name === "style") assert.doesNotMatch(value!, /position|content|behavior|binding|filter|animation|transition|cursor|z-index|#|rgb/i, `${why}: ${value}`);
    }
  }
  assert.deepEqual(open, [], `${why}: 닫히지 않음`);
}

describe("걸러 내기", () => {
  for (const [why, html] of ATTACKS) test(why, () => {
    const safe = sanitize(html);
    check(safe, why);
    assert.equal(sanitize(safe).replaceAll('<div class="wide"><div class="wide">', '<div class="wide">').replaceAll("</table></div></div>", "</table></div>"), safe, "한 번 더 걸러도 같다");
    // 이 둘에는 브라우저도 글자로 읽는 자리가 있다. 글자는 실행되지 않는다.
    if (why !== "스크립트" && why !== "주석") assert.doesNotMatch(safe, /TOUCH\(/, "스크립트와 모양의 글은 글자로도 남지 않는다");
  });

  test("무작위로 섞어 깨뜨려도 아는 것만 남는다", () => {
    let seed = 7;
    const rnd = (n: number): number => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) % n;
    const bits = ["<", ">", "/", '"', "'", "=", " ", "<svg", "<script", "</script>", "<style>", "</style>", "<!--", "-->", "<![CDATA[", "]]>", "onload=a()", "href=//x", "<p", "<table>", "<a ", "&lt;", "&#60;", "\u0000", "\n", "<img src=x onerror=a()>", "가", "style='background:url(//x)'", "</svg>", "<template>", "<math>", "<title>", "</title>", "<g>", "<text", "x"];
    for (let i = 0; i < 20_000; i++) check(sanitize(Array.from({ length: 1 + rnd(14) }, () => bits[rnd(bits.length)]).join("")), `무작위 ${i}`);
  });

  test("도구 설명에 적은 모양은 그대로 남는다", () => {
    for (const html of [
      '<ol class="steps"><li class="ok"><b>받아쓰기</b> 0.4초</li><li class="busy">생각</li></ol>',
      '<div class="row"><div class="box bad"><b>가</b><p>나 <span class="wait">답을 기다림</span></p></div></div>',
      '<div class="bars"><div><span>가</span><i style="width:60%"></i><b>120ms</b></div></div>',
      '<div class="wide"><table><tr><th scope="col">가</th><td class="num" colspan="2">3</td></tr></table></div>',
      '<svg viewBox="0 0 640 120"><defs><marker id="m" refX="5" orient="auto"><path d="M0 0L6 3L0 6z"></path></marker></defs><rect class="ok" x="1" y="2" width="30%" height="4" rx="6"></rect><path d="M0,0 C1,2 3,4 5,6" marker-end="url(#m)" class="dash"></path><text x="4" y="5" text-anchor="middle">한글 &#38; 글자</text></svg>',
    ]) assert.equal(sanitize(html.replace('<div class="wide">', "").replace("</table></div>", "</table>")).toLowerCase(), html.toLowerCase());
    assert.equal(sanitize('<path d="M0 0"/>'), "", "그림 밖의 도형은 없다");
    assert.equal(sanitize('<svg><g fill="var(--a)" stroke="#f00"><rect width="1"/></g></svg>'), '<svg><g style="fill:var(--a)"><rect width="1" style="fill:var(--a)"></rect></g></svg>');
    assert.equal(sanitize('<p style="color:#fff;background:white;color:var(--dim);width:50%">가</p>'), '<p style="color:var(--dim);width:50%">가</p>', "직접 고른 색은 어두운 화면에서 읽히지 않을 수 있다");
    assert.equal(sanitize("3 < 5 & 2 > 1 &amp; &copy; <b>굵게"), "3 &#60; 5 &#38; 2 &#62; 1 &amp; &copy; <b>굵게</b>");
  });

  test("큰 글과 깊은 중첩에도 오래 걸리지 않는다", () => {
    for (const s of ["<".repeat(60_000), "<p ".repeat(20_000), "<div>".repeat(12_000), "<script>".repeat(7_000), `<p ${"a=".repeat(30_000)}`, `<p style="${"a:b;".repeat(15_000)}">`, `<svg><path d="${"M0 0 ".repeat(12_000)}"/></svg>`, `<rect transform="${"rotate(1) ".repeat(5_000)}!"/>`, "<svg><text transform='" + "rotate(1) ".repeat(5_000) + "!'>", "<!--".repeat(15_000), "<title>".repeat(8_000), `<title>${"</title ".repeat(7_000)}`, `<p style="color:${" ".repeat(50_000)}x">`, `<p a${" ".repeat(50_000)}`, "<p a ".repeat(12_000)]) {
      const from = performance.now();
      check(sanitize(s), s.slice(0, 20));
      assert.ok(performance.now() - from < 500, `${s.slice(0, 20)}: ${Math.round(performance.now() - from)}ms`);
    }
  });
});

describe("구역과 표시", () => {
  const figure = { title: "흐름", sections: [{ id: "s1", heading: "<b>처음</b>", html: "<p>가</p></section></div>" }, { id: "끝", heading: "", html: "<p>나</p>" }] };
  test("구역마다 번호가 있고, 구역의 내용이 다음 구역을 닫지 못한다", () => {
    assert.equal(figureHtml(figure), '<section data-s="s1"><h3>&#60;b&#62;처음&#60;/b&#62;</h3><p>가</p></section><section data-s="s2"><p>나</p></section>');
    assert.ok(!isBlank(figure));
    for (const html of ["", "<script>x</script>", "<p> </p>&nbsp;", '<img src="https://x/y.png">']) assert.ok(isBlank({ title: "x", sections: [{ id: "a", heading: "제목", html }] }), html);
  });
  test("지은 이름으로도 차례로도 찾고, 없는 것은 찾지 않는다", () => {
    const s = new Shown();
    assert.equal(s.find("s1"), undefined);
    s.set(9, figure);
    assert.deepEqual(["s1", "S2 ", "끝", "s3", ""].map((m) => s.find(m)), ["c9-s1", "c9-s2", "c9-s2", undefined, undefined]);
    s.set(10, { title: "x", sections: [figure.sections[0]!] });
    assert.deepEqual(["s1", "s2"].map((m) => s.find(m)), ["c10-s1", undefined]);
  });
  test("표시는 소리로 읽지 않는다", () => {
    assert.deepEqual(unmark("[[s2]] 두 번째를 보시면 됩니다."), { text: "두 번째를 보시면 됩니다.", mark: "s2" });
    assert.deepEqual(unmark("여기 [[ s1 ]]와 [[s2]]"), { text: "여기 와", mark: "s1" });
    assert.deepEqual(unmark("[[s1]]"), { text: "", mark: "s1" });
    assert.deepEqual(unmark("그냥 [문장]입니다."), { text: "그냥 [문장]입니다.", mark: undefined });
  });
  test("그림으로 보여 달라는 말도 화면 부탁이다", () => {
    for (const s of ["그림으로 보여 줘", "흐름을 그려 줘", "구조를 그림으로 정리해 줄래"]) assert.ok(asksForScreen(s), s);
    for (const s of ["그림은 그리지 말고 말로 해 줘", "그림 없이 설명해 줘", "그림이 뭐야"]) assert.ok(!asksForScreen(s), s);
  });
  test("표에서 칸 하나가 통째로 상태이면 기호를 붙이고, 문장이면 붙이지 않는다", () => {
    const html = markdown("| 워커 | 상태 |\n|---|---|\n| 성공 사례 | 일하는 중 |\n| 나 | **실패** |\n| 다 | 답을 기다리는 중 |\n| 라 | 실패하지 않았음 |");
    assert.deepEqual([...html.replaceAll(/<\/?strong>/g, "").matchAll(/<span class="(\w+)">([^<]*)/g)].map((m) => `${m[1]} ${m[2]}`), ["busy 일하는 중", "bad 실패", "wait 답을 기다리는 중"]);
  });
  test("카드의 모양에는 바깥 주소가 없고, 밝은 화면과 어두운 화면의 색이 모두 있다", () => {
    const html = page([], "N");
    assert.doesNotMatch(html, /url\(|@import|https?:/);
    const names = (s: string): string[] => [...s.matchAll(/(--[a-z]+):/g)].map((m) => m[1]!);
    const [light, dark] = [/:root \{ color-scheme[^}]*\}/, /prefers-color-scheme: dark\) \{ :root \{[^}]*\}/].map((r) => names(r.exec(html)![0]));
    assert.deepEqual(dark, light);
    for (const v of new Set([...html.matchAll(/var\((--[a-z]+)\)/g)].map((m) => m[1]!))) assert.ok(light!.includes(v), v);
  });
});

describe("말과 맞추기", () => {
  function rig(t: { after: (f: () => void) => void }, rate = 1, synth = 0) {
    mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
    t.after(() => mock.timers.reset());
    const sent: { target: string; at: number | undefined; now: number }[] = [];
    const p = new Pointer({ focus: (target, at) => sent.push({ target, at, now: Date.now() - 1_000_000 }), rate: () => rate, synthMs: () => synth });
    const dir = newDir("pointer");
    const wav = (ms: number): string => {
      const b = Buffer.alloc(44 + 48 * ms);
      b.write("RIFF", 0, "latin1"); b.writeUInt32LE(24_000, 24); b.write("data", 36, "latin1"); b.writeUInt32LE(48 * ms, 40);
      const file = join(dir, `${ms}.wav`);
      writeFileSync(file, b);
      return file;
    };
    const audio = (id: string, ms: number, more?: boolean): void => p.sent(id, { t: "play_audio", id, wav: ms === 0 ? "" : wav(ms), ...(more === undefined ? {} : { more }) });
    return { p, sent, audio };
  }
  test("앞 문장이 끝나는 때를 셈해 미리 보내고, 페이지가 그때 강조하게 한다", (t) => {
    const { p, sent, audio } = rig(t, 1.25);
    p.queued("a"); p.queued("b", "c1-s2");
    audio("a", 2_000, true);
    p.started("a", Date.now());
    mock.timers.tick(500);
    assert.deepEqual(sent, [], "길이를 다 알기 전에는 셈하지 않는다");
    audio("a", 2_000, true); audio("a", 0, false);
    mock.timers.tick(1_499);
    assert.deepEqual(sent, []);
    mock.timers.tick(1);
    assert.deepEqual(sent, [{ target: "c1-s2", at: 1_000_000 + 3_200, now: 2_000 }]);
    p.ended("a"); audio("b", 1_000); p.started("b", Date.now());
    assert.equal(sent.length, 1, "두 번 보내지 않는다");
  });
  test("첫 문장이거나 길이를 모르면 소리를 보내는 순간에 보낸다", (t) => {
    const { p, sent, audio } = rig(t);
    p.queued("a", "c1-s1");
    audio("a", 500);
    assert.deepEqual(sent, [{ target: "c1-s1", at: undefined, now: 0 }]);
    p.queued("b", "c1-s2");
    p.ended("a");
    p.sent("b", { t: "play", id: "b", text: "나" });
    assert.equal(sent.length, 2);
  });
  test("앞에 아무것도 없으면 합성에 걸릴 시간을 짐작해 미리 보내고, 앞 문장이 있으면 그 끝에 맞춘다", (t) => {
    const { p, sent, audio } = rig(t, 1, 450);
    p.queued("a", "c1-s1");
    p.queued("b", "c1-s2");
    assert.deepEqual(sent, [{ target: "c1-s1", at: 1_000_450, now: 0 }]);
    audio("a", 1_000, false); p.started("a", Date.now());
    mock.timers.tick(10);
    assert.deepEqual(sent.slice(1), [{ target: "c1-s2", at: 1_001_000, now: 10 }]);
  });
  test("끊으면 보내지 않는다", (t) => {
    const { p, sent, audio } = rig(t);
    p.queued("a"); p.queued("b", "c1-s2");
    audio("a", 5_000); p.started("a", Date.now());
    mock.timers.tick(1_000);
    p.cleared();
    mock.timers.tick(10_000);
    assert.deepEqual(sent, []);
  });
});

describe("show_html", () => {
  const good = { conclusion: "셋째 칸에서 막힙니다.", title: "흐름", sections: [{ id: "s1", heading: "처음", html: "<p>가</p>" }] };
  test("더하면 가리킬 표시를, 못 하면 그 이유와 말로 하라는 것을 돌려준다", async () => {
    const ok = await showHtml(good, async () => ({ ok: true }));
    assert.ok(ok.ok && ok.did);
    assert.match(ok.text, /\[\[s1\]\] 처음/);
    for (const r of [await showHtml(good, undefined), await showHtml(good, async () => ({ ok: false, why: "Orca가 꺼져 있다." })), await showHtml({ conclusion: "막힙니다.", title: "x", sections: [{ id: "a", heading: "", html: "<script>1</script>" }] }, async () => assert.fail("빈 그림을 더하지 않는다"))]) {
      assert.equal(r.ok, false);
      assert.match(r.text, /말로/);
      assert.equal(r.did, undefined);
    }
  });
  test("너무 크거나 빈 것은 받지 않는다", () => {
    const s = z.object(SHOW_HTML);
    assert.ok(s.safeParse(good).success);
    for (const bad of [{ ...good, title: "" }, { ...good, sections: [] }, { ...good, sections: Array(13).fill(good.sections[0]) }, { ...good, sections: [{ id: "s", heading: "", html: "가".repeat(60_001) }] }, { ...good, conclusion: undefined }, { ...good, conclusion: "" }, { ...good, conclusion: "  " }]) assert.ok(!s.safeParse(bad).success);
    const part = { id: "s", heading: "", html: "가".repeat(50_001) };
    return showHtml({ ...good, sections: [part, part] }, async () => assert.fail("더하지 않는다")).then((r) => assert.equal(r.ok, false));
  });
});

describe("그림의 결론(reviews/095-r1.md 지시 1)", () => {
  const failed = "배포는 세 번째 단계에서 실패했습니다. 그 뒤의 두 단계는 돌지 않았습니다.";
  test("예고만 했거나 실패를 빠뜨렸으면 말하지 않은 것이고, 조금 다르게 말한 것은 말한 것이다", () => {
    for (const spoken of [
      [], ["배포 기록을 찾아보겠습니다."], ["배포 기록을 찾아보겠습니다.", "단계를 그려 보겠습니다."],
      ["배포 단계는 모두 다섯입니다."], ["배포의 세 번째 단계까지 돌았습니다."], ["시험 하나가 실패했습니다."],
    ]) assert.equal(alreadySaid(failed, spoken), false, spoken.join(" "));
    for (const spoken of [[failed], ["배포 기록을 보겠습니다.", "배포가 세 번째 단계에서 실패했습니다.", "뒤의 두 단계는 돌지 않았습니다."]]) assert.equal(alreadySaid(failed, spoken), true, spoken.join(" "));
    assert.equal(alreadySaid("응답 시간이 두 배 넘게 늘었습니다.", ["응답 시간이 두 배 넘게 길어졌습니다."]), true);
  });
  test("띄우지 못해도 결론은 먼저 말하게 하고, 앱이 말했으면 되풀이하지 말라고 알린다", async () => {
    const order: string[] = [];
    const input = { conclusion: failed, title: "배포", sections: [{ id: "s1", heading: "", html: "<p>가</p>" }] };
    const r = await showHtml(input, async (f) => (order.push("그림"), assert.ok(!("conclusion" in f)), { ok: false, why: "Orca가 꺼져 있다." }), (c) => (order.push(c), true));
    assert.deepEqual(order, [failed, "그림"]);
    assert.match(r.text, /앱이 방금 소리로 말했다/);
    assert.doesNotMatch((await showHtml(input, async () => ({ ok: true }), () => false)).text, /앱이 방금/);
  });
});

describe("그림을 그리는 데몬", { concurrency: 3 }, () => {
  const CONCLUSION = "둘째 칸에서 막힙니다.";
  const figure = (title: string, html = "<p>내용</p>"): string => `도구호출 show_html ${JSON.stringify({ conclusion: CONCLUSION, title, sections: [{ id: "s1", heading: "처음", html }, { id: "s2", heading: "다음", html: '<ol class="steps"><li>가</li></ol>' }] })}`;
  const file = (x: DaemonRig): string => join(x.data, "visuals/screen.html");

  test("글과 그림 셋이 같은 탭에 카드로 쌓이고, 표시는 읽지 않으며 그 구역을 강조한다", async (t) => {
    const x = await new DaemonRig(t, { orca: replies({}) }).start();
    await x.talk(`그대로 ${JSON.stringify('메모리가 모자랐습니다.\n<note title="글">\n본문\n</note>\n화면에 적었습니다.')}`);
    for (const n of ["ㄱ", "ㄴ", "ㄷ"]) assert.deepEqual(await x.talk(figure(n)), [CONCLUSION, "도구로 확인했어요."]);
    assert.deepEqual(x.tools().map((r) => r.isError), [false, false, false]);
    assert.equal(x.orca.tabs().length, 1);
    assert.deepEqual(cardsIn(readFileSync(file(x), "utf8")).map((c) => c.title), ["글", "ㄱ", "ㄴ", "ㄷ"]);
    const heard = await x.talk(`그대로 ${JSON.stringify("막히는 곳이 있습니다. [[s2]] 두 번째 칸을 보시면 됩니다. [[없음]] 끝입니다.")}`);
    assert.deepEqual(heard, ["막히는 곳이 있습니다.", "두 번째 칸을 보시면 됩니다.", "끝입니다."]);
    const tab = (): { target: string; at?: number }[] => x.orca.tabs()[0]!.focused ?? [];
    await x.until(() => tab().length > 0, "강조");
    assert.deepEqual(tab().map((f) => f.target), [`c${cardsIn(readFileSync(file(x), "utf8")).at(-1)!.id}-s2`]);
    assert.ok(x.orca.changes().filter((c) => /--focus/.test(c)).length <= 1, "처음 열 때만 앞으로 온다");
    assert.deepEqual(x.problems, []);
  });

  test("예고만 하고 그리면 데몬이 결론을 그림의 안내보다 먼저 말하고, 이미 말했으면 되풀이하지 않는다", async (t) => {
    const x = await new DaemonRig(t, { orca: replies({}) }).start();
    const before = (text: string): string => `앞말 ${JSON.stringify(text)} ${figure("배포")}`;
    assert.deepEqual(await x.talk(before("배포 기록을 찾아보겠습니다.")), ["배포 기록을 찾아보겠습니다.", CONCLUSION, "도구로 확인했어요."]);
    assert.match(x.tools().at(-1)!.text, /앱이 방금 소리로 말했다/);
    assert.deepEqual(await x.talk(before(CONCLUSION)), [CONCLUSION, "도구로 확인했어요."]);
    assert.doesNotMatch(x.tools().at(-1)!.text, /앱이 방금/);
    assert.deepEqual(x.problems, []);
  });

  test("Orca가 꺼져 있어도 대화가 이어지고, 도구는 실패를 알린다", async (t) => {
    const x = await new DaemonRig(t, { orca: { $tabs: { error: { code: "runtime_unavailable", message: "x" } } } as never }).start();
    assert.deepEqual(await x.talk(figure("ㄱ")), [CONCLUSION, "도구가 실패했어요."]);
    assert.match(x.tools()[0]!.text, /띄우지 못했다/);
    assert.equal((await x.talk("다음은 뭐야?")).length, 1);
  });

  test("그리는 중에 끊으면 다음 말에 더해졌는지가 붙거나, 아예 더하지 않는다", async (t) => {
    const x = await new DaemonRig(t, { orca: { ...replies({}), $tabs: { delayMs: 700 } } as never }).start();
    x.hears(figure("ㄱ"));
    x.press(); x.release();
    await x.until(() => x.orca.calls().some((c) => c[0] === "tab"), "그리기 시작");
    x.press(); x.release(100);
    await x.until(() => x.metrics().some((m) => m.ev === "tool_done"), "도구의 끝");
    await x.talk("다음은 뭐야?");
    const drawn = x.orca.tabs().some((tab) => tab.cards.length > 0);
    assert.equal(/그림 하나를 화면에 더함/.test(x.users().at(-1)!), drawn, x.users().at(-1));
  });
});
