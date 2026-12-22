// 화면에 보일 HTML을 만든다(proposals/002-channels.md 4~5절). 글에는 워커의 출력이 섞일 수 있으므로
// 마크다운은 모두 이스케이프한 뒤 필요한 태그만 만들고, 링크는 글자로만 둔다.

export type Card = {
  /** 화면에서 카드를 가리키는 번호. 같은 번호를 두 번 더해도 하나다. */
  id: number;
  title: string;
  html: string;
  /** 적은 시각(ms) */
  at: number;
};

export function escape(s: string): string {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// ---- 마크다운 ----

const FENCE = /^\s*(`{3,}|~{3,})\s*([\w+-]*)/;
const ITEM = /^(\s*)(?:[-*+]|(\d{1,9})[.)])\s+(.*)$/;
const RULE = /^\s*([-*_])(?:\s*\1){2,}\s*$/;
const HEADING = /^\s*(#{1,6})\s+(.*?)\s*#*\s*$/;
const TABLE = /^\s*\|/;
const DIVIDER = /^\s*\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)*\|?\s*$/;
const QUOTE = /^\s*>\s?/;

export function markdown(md: string): string {
  return blocks(md.replace(/\r\n?/g, "\n").split("\n"));
}

function blocks(lines: string[]): string {
  const out: string[] = [];
  let i = 0;
  const take = (ok: (l: string) => boolean): string[] => {
    const from = i;
    while (i < lines.length && ok(lines[i]!)) i++;
    return lines.slice(from, i);
  };
  while (i < lines.length) {
    const line = lines[i]!;
    const fence = FENCE.exec(line);
    if (line.trim() === "") i++;
    else if (fence) {
      i++;
      const end = new RegExp(`^\\s*${fence[1]![0]}{${fence[1]!.length},}\\s*$`);
      const code = take((l) => !end.test(l));
      i++; // 닫는 줄. 없으면 끝까지가 코드다.
      out.push(`<pre><code>${escape(code.join("\n"))}</code></pre>`);
    } else if (RULE.test(line)) {
      i++;
      out.push("<hr>");
    } else if (HEADING.test(line)) {
      i++;
      const [, marks, text] = HEADING.exec(line)!;
      const level = Math.min(6, marks!.length + 2); // 카드의 제목이 h2다.
      out.push(`<h${level}>${inline(text!)}</h${level}>`);
    } else if (TABLE.test(line) || (line.includes("|") && DIVIDER.test(lines[i + 1] ?? "") && lines[i + 1]!.includes("|"))) {
      out.push(table(take((l) => l.includes("|") && l.trim() !== "")));
    } else if (QUOTE.test(line)) out.push(`<blockquote>${blocks(take((l) => QUOTE.test(l)).map((l) => l.replace(QUOTE, "")))}</blockquote>`);
    else if (ITEM.test(line)) out.push(list(take((l) => ITEM.test(l) || /^\s+\S/.test(l))));
    else {
      const text = [line, ...(i++, take((l) => l.trim() !== "" && ![FENCE, RULE, HEADING, TABLE, QUOTE, ITEM].some((r) => r.test(l))))];
      out.push(`<p>${text.map((l) => inline(l.trim())).join("<br>")}</p>`);
    }
  }
  return out.join("\n");
}

/** 첫 줄과 같은 깊이의 줄이 항목이고, 더 들여 쓴 줄은 그 항목의 안이다. */
function list(lines: string[]): string {
  const first = ITEM.exec(lines[0]!)!;
  const depth = first[1]!.length;
  const items: { text: string; inside: string[] }[] = [];
  for (const l of lines) {
    const m = ITEM.exec(l);
    if (m && m[1]!.length <= depth) items.push({ text: m[3]!, inside: [] });
    else items.at(-1)!.inside.push(l);
  }
  const html = items.map(({ text, inside }) => {
    const box = /^\[([ xX])\]\s+/.exec(text);
    const head = (box ? (box[1] === " " ? "☐ " : "☑ ") : "") + inline(box ? text.slice(box[0].length) : text);
    const indent = Math.min(...inside.map((l) => /^\s*/.exec(l)![0].length));
    return `<li>${head}${inside.length > 0 ? blocks(inside.map((l) => l.slice(indent))) : ""}</li>`;
  }).join("");
  const start = Number(first[2] ?? 1);
  return first[2] === undefined ? `<ul>${html}</ul>` : `<ol${start === 1 ? "" : ` start="${start}"`}>${html}</ol>`;
}

/** 칸 하나가 통째로 상태를 말하면 기호와 색을 붙인다. 아닌 말에 붙이지 않게, 정해 둔 낱말로 끝나거나 조사 없이 끝날 때만 본다. */
const STATES: [string, RegExp][] = [
  ["bad", /^(?:실패(?:함|했습니다)?|오류|멈춤|끊김|failed|error)$/i],
  ["wait", /^(?:대기(?: 중)?|(?:사람의 |사용자의 )?(?:답|승인|응답|질문)(?:을|를)? ?(?:기다리는 중|기다림|대기)|답 필요|blocked|waiting)$/i],
  ["busy", /^(?:(?:일하는|진행|작업|실행|도는) ?중|진행|working|running)$/i],
  ["ok", /^(?:성공(?:함)?|통과|완료(?:됨)?|끝남|마침|정상|done|passed|ok)$/i],
  ["off", /^(?:쉬는 중|쉼|건너뜀|꺼짐|안 함|돌지 않음|skipped|idle)$/i],
];

function table(lines: string[]): string {
  const cells = (l: string): string[] => {
    const s = l.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
    // 백틱 안의 세로줄과 "\|"는 칸을 나누지 않는다.
    return (s.match(/(?:`[^`]*`|\\\||[^|])+|(?<=\|)(?=\|)|^(?=\|)|(?<=\|)$/g) ?? []).map((c) => c.trim().replaceAll("\\|", "|"));
  };
  const cell = (c: string): string => {
    const plain = c.replace(/\*\*|`/g, "").trim();
    const state = STATES.find(([, r]) => plain.length <= 20 && r.test(plain))?.[0];
    return state === undefined ? `<td>${inline(c)}</td>` : `<td><span class="${state}">${inline(c)}</span></td>`;
  };
  const row = (l: string, tag: "th" | "td"): string => `<tr>${cells(l).map((c) => (tag === "td" ? cell(c) : `<th>${inline(c)}</th>`)).join("")}</tr>`;
  const headed = lines.length > 1 && DIVIDER.test(lines[1]!);
  const head = headed ? `<thead>${row(lines[0]!, "th")}</thead>` : "";
  const body = lines.slice(headed ? 2 : 0).filter((l) => !DIVIDER.test(l)).map((l) => row(l, "td")).join("");
  return `<div class="wide"><table>${head}<tbody>${body}</tbody></table></div>`;
}

function inline(text: string): string {
  return text.split(/(`+[^`]+`+)/).map((part, i) => {
    if (i % 2 === 1) return `<code>${escape(part.replace(/^`+|`+$/g, "").trim())}</code>`;
    return escape(part)
      .replace(/!?\[([^\]]*)\]\(([^)\s]*)[^)]*\)/g, (_, name: string, url: string) => (name === "" || name === url ? url : `${name} (${url})`))
      .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, "<strong>$1</strong>")
      .replace(/(?<![*\w])\*(?=[^\s*])([^*]+?)(?<=\S)\*(?![*\w])/g, "<em>$1</em>")
      .replace(/~~(?=\S)(.+?)(?<=\S)~~/g, "<del>$1</del>");
  }).join("");
}

// ---- 틀 ----

/**
 * 카드 안의 모양. 카드마다 shadow DOM에 넣어 서로에게 번지지 않게 한다. 글(마크다운)과 그림(show_html)이 함께 쓴다.
 * 상태는 색만으로 알리지 않는다. 기호와 글자가 함께 있다. 색은 밝은 화면과 어두운 화면에서 따로 고른 것이다.
 */
const CARD_CSS = `
:host { display: block; overflow-wrap: anywhere; }
* { box-sizing: border-box; }
h3, h4, h5, h6 { margin: 1.3em 0 .4em; font-size: 1.05em; line-height: 1.4; }
p, ul, ol, dl, pre, blockquote, figure, .wide, .row, .bars, svg { margin: .7em 0; }
:first-child, style + * { margin-top: 0; } :last-child { margin-bottom: 0; }
ul, ol { padding-left: 1.5em; } li { margin: .25em 0; } li > ul, li > ol { margin: .25em 0; }
code { font: .88em/1.5 ui-monospace, Menlo, "Apple SD Gothic Neo", monospace; background: var(--code); padding: .1em .35em; border-radius: 4px; }
pre { background: var(--code); padding: .8em 1em; border-radius: 6px; overflow-x: auto; }
pre code { background: none; padding: 0; white-space: pre; overflow-wrap: normal; }
blockquote { border-left: 3px solid var(--line); padding-left: .9em; color: var(--dim); margin-left: 0; }
.wide { overflow-x: auto; }
table { border-collapse: collapse; min-width: 50%; }
th, td { overflow-wrap: break-word; text-align: left; vertical-align: top; padding: 8px 18px 8px 0; border-bottom: 1px solid var(--line); }
th { font-weight: 600; font-size: .88em; color: var(--dim); white-space: nowrap; border-bottom-color: var(--dim); }
td:first-child { font-weight: 500; } .num { text-align: right; font-variant-numeric: tabular-nums; }
hr { border: 0; border-top: 1px solid var(--line); margin: 1em 0; }
dt { font-weight: 600; } dd { margin: 0 0 .5em; } figcaption, .dim { color: var(--dim); } figcaption { font-size: .88em; }
section { padding: .7rem .9rem; margin: 0 -.9rem .4rem; border-radius: 10px; scroll-margin: 4rem; transition: background .2s, box-shadow .2s; }
section[data-on] { background: var(--tint); box-shadow: inset 4px 0 0 var(--mark); }
:is(span, b, strong, td, li):is(.ok, .busy, .wait, .bad, .off)::before { display: inline-grid; place-items: center; width: 1.35em; height: 1.35em; margin-right: .4em; border-radius: 50%; font-size: .78em; font-weight: 700; line-height: 1; vertical-align: .08em; color: var(--bg); }
.ok::before { content: "✓"; background: var(--ok); } .busy::before { content: "▸"; background: var(--busy); } .wait::before { content: "?"; background: var(--wait); }
.bad::before { content: "✕"; background: var(--bad); } .off::before { content: "–"; background: var(--dim); }
span:is(.ok, .busy, .wait, .bad, .off) { white-space: nowrap; }
.row { display: grid; grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr)); gap: .7rem; }
.box { border: 1px solid var(--line); border-radius: 8px; padding: .7em .9em; margin: 0; }
.box:is(.ok, .busy, .wait, .bad) { border-left-width: 4px; } .box.ok { border-left-color: var(--ok); } .box.busy { border-left-color: var(--busy); } .box.wait { border-left-color: var(--wait); } .box.bad { border-left-color: var(--bad); }
.box:is(.ok, .busy, .wait, .bad, .off)::before { content: none; }
.big { font-size: 1.9em; font-weight: 650; line-height: 1.2; }
.steps { list-style: none; padding: 0; counter-reset: n; }
.steps > li { counter-increment: n; position: relative; margin: 0; padding: .15em 0 1.1em 2.7em; }
.steps > li::before { content: counter(n) !important; position: absolute; left: 0; top: .1em; display: grid; place-items: center; width: 1.8em; height: 1.8em; margin: 0; border-radius: 50%; font-size: .85em; font-weight: 700; color: var(--bg); background: var(--mark); }
.steps > li.ok::before { background: var(--ok); } .steps > li.busy::before { background: var(--busy); } .steps > li.wait::before { background: var(--wait); } .steps > li.bad::before { background: var(--bad); } .steps > li.off::before { background: var(--dim); }
.steps > li:not(:last-child)::after { content: ""; position: absolute; left: .7em; top: 1.9em; bottom: .1em; border-left: 2px solid var(--line); }
.bars { display: grid; grid-template-columns: auto minmax(5rem, 1fr) auto; gap: .5em .9em; align-items: center; } .bars > div { display: contents; }
.bars i::before { content: none !important; } .bars i { height: .95em; min-width: 2px; border-radius: 0 4px 4px 0; background: var(--a); }
.bars i.ok { background: var(--ok); } .bars i.bad { background: var(--bad); } .bars i.wait { background: var(--wait); }
.bars > div > :last-child { text-align: right; font-variant-numeric: tabular-nums; font-weight: 500; }
svg { display: block; width: 100%; height: auto; max-height: 34rem; font-size: 14px; stroke-width: 1.5; }
svg :is(text, tspan) { fill: var(--ink); stroke: none; } svg text.dim { fill: var(--dim); }
svg :is(rect, circle, ellipse, polygon) { fill: var(--code); stroke: var(--line); }
svg :is(path, line, polyline) { fill: none; stroke: var(--dim); } svg .dash { stroke-dasharray: 5 4; }
svg marker :is(path, polygon) { fill: var(--dim); stroke: none; }
svg :is(rect, circle, ellipse, polygon).ok { stroke: var(--ok); } svg :is(rect, circle, ellipse, polygon).busy { stroke: var(--busy); } svg :is(rect, circle, ellipse, polygon).wait { stroke: var(--wait); } svg :is(rect, circle, ellipse, polygon).bad { stroke: var(--bad); }
svg .strong { stroke-width: 3; } svg text.strong { font-weight: 700; }
@media (prefers-reduced-motion: reduce) { section { transition: none; } }
`;

const PAGE_CSS = `
:root { color-scheme: light dark; --bg: #fbfbfa; --ink: #1d2024; --dim: #626a73; --line: #d5d9de; --code: #eef0f2; --mark: #0b7a75; --tint: #e3f2f0; --ok: #087f1f; --busy: #2370cd; --wait: #a35a00; --bad: #c62f30; --a: #257de0; --b: #f47230; --c: #00b894; }
@media (prefers-color-scheme: dark) { :root { --bg: #17191c; --ink: #e7e9ec; --dim: #9aa3ad; --line: #3b4148; --code: #23272c; --mark: #4cc2b8; --tint: #1b302f; --ok: #3fc455; --busy: #6aabf1; --wait: #f2b340; --bad: #f07f80; --a: #338ced; --b: #e76624; --c: #00a888; } }
body { margin: 0; background: var(--bg); color: var(--ink); font: 17px/1.65 -apple-system, "Apple SD Gothic Neo", sans-serif; word-break: keep-all; }
main { max-width: 46rem; margin: 0 auto; padding: 1.5rem 1.25rem 40vh; }
article { padding: 1.1rem 0 1.4rem; border-bottom: 1px solid var(--line); scroll-margin-top: .5rem; }
article > div { contain: content; padding: 0 .9rem; margin: 0 -.9rem; }
header { display: flex; gap: .8rem; align-items: baseline; justify-content: space-between; margin-bottom: .5rem; }
h2 { margin: 0; font-size: 1.2rem; line-height: 1.4; }
time { color: var(--dim); font-size: .82rem; white-space: nowrap; font-variant-numeric: tabular-nums; }
article:last-child h2 { color: var(--mark); }
`;

export const MAX_CARDS = 30;

/** ov.add가 돌려준 번호가 맞으면 더해진 것이다. 탭은 뒤에 있어도 돌아가므로 보고 있다는 뜻은 아니다. */
const SCRIPT = `
const css = document.getElementById("css").textContent, main = document.querySelector("main");
let lit = null, later;
// 카드에는 링크도 폼도 없다. 걸러 내기를 지나온 것이 있어도 눌러서 이 화면을 떠나지 못하게 한다.
addEventListener("click", (e) => { if (e.composedPath().some((n) => /^(?:a|area|button|input|form)$/i.test(n.localName ?? ""))) e.preventDefault(); }, true);
addEventListener("submit", (e) => e.preventDefault(), true);
globalThis.ov = {
  add(c) {
    if (document.getElementById("c" + c.id)) return c.id;
    const a = document.createElement("article"), h = document.createElement("header"), t = document.createElement("h2"), w = document.createElement("time"), b = document.createElement("div");
    a.id = "c" + c.id;
    t.textContent = c.title;
    w.textContent = new Date(c.at).toLocaleTimeString("ko-KR", { hour: "numeric", minute: "2-digit" });
    b.attachShadow({ mode: "open" }).innerHTML = "<style>" + css + "</style>" + c.html;
    h.append(t, w); a.append(h, b); main.append(a);
    while (main.children.length > ${MAX_CARDS}) main.firstElementChild.remove();
    a.scrollIntoView({ block: "start" });
    return c.id;
  },
  // "c1"은 카드, "c1-s2"는 그 카드의 두 번째 구역. at(유닉스 ms)이 있으면 그때까지 기다렸다 강조한다.
  focus(id, at = 0) {
    const [card, part] = id.split("-"), a = document.getElementById(card);
    const el = part ? a?.lastElementChild.shadowRoot.querySelector('[data-s="' + part + '"]') : a;
    if (!el) return false;
    clearTimeout(later);
    const go = () => {
      lit?.removeAttribute("data-on");
      if (part) (lit = el).dataset.on = Date.now();
      el.scrollIntoView({ block: part ? "nearest" : "start" });
    };
    const ms = at - Date.now();
    if (ms > 0) later = setTimeout(go, ms); else go();
    return true;
  },
};
for (const c of JSON.parse(document.getElementById("cards").textContent)) ov.add(c);
`;

/** 파일 하나로 끝나는 페이지. 바깥에는 아무것도 부탁하지 않는다. */
export function page(cards: Card[], nonce: string): string {
  const csp = `default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'`;
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>잭슨의 메모</title>
<style>${PAGE_CSS}</style>
</head>
<body>
<main></main>
<script type="text/plain" id="css">${CARD_CSS}</script>
<script type="application/json" id="cards">${JSON.stringify(cards).replaceAll("<", "\\u003c")}</script>
<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>
`;
}

/** 앞서 만든 파일에서 카드를 되찾는다. 파일이 깨졌으면 빈 화면으로 시작한다. */
export function cardsIn(html: string): Card[] {
  const json = /<script type="application\/json" id="cards">([^<]*)<\/script>/.exec(html)?.[1];
  if (json === undefined) return [];
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter(isCard) : [];
  } catch {
    return [];
  }
}

export function isCard(v: unknown): v is Card {
  if (typeof v !== "object" || v === null || Array.isArray(v)) return false;
  const c = v as Card;
  return Object.keys(v).sort().join() === "at,html,id,title" && Number.isSafeInteger(c.id) && c.id > 0 && Number.isSafeInteger(c.at) && typeof c.title === "string" && typeof c.html === "string";
}
