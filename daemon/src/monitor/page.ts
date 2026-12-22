// 모니터링 화면의 HTML. 데이터는 옆의 data.js에서 읽는다. 말과 워커의 이름에는 무엇이든 섞일 수 있으므로 모두 글자(textContent)로만 넣는다.
import { createHash, randomBytes } from "node:crypto";

const CSS = `
:root { color-scheme: light dark; --bg: #f3f4f6; --card: #fff; --ink: #1d2024; --dim: #626a73; --line: #dde1e6; --soft: #eef0f2; --me: #dcebfd; --ok: #087f1f; --busy: #2370cd; --wait: #a35a00; --bad: #c62f30; --off: #626a73; }
@media (prefers-color-scheme: dark) { :root { --bg: #111315; --card: #1a1d20; --ink: #e7e9ec; --dim: #9aa3ad; --line: #30363c; --soft: #24292e; --me: #1d3550; --ok: #3fc455; --busy: #6aabf1; --wait: #f2b340; --bad: #f07f80; --off: #9aa3ad; } }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; height: 100vh; display: flex; flex-direction: column; gap: 12px; padding: 14px 16px; background: var(--bg); color: var(--ink); font: 14px/1.55 -apple-system, "Apple SD Gothic Neo", sans-serif; word-break: keep-all; overflow-wrap: anywhere; }
header { display: flex; align-items: center; gap: 10px; } h1 { margin: 0; font-size: 16px; } #link { margin-left: auto; color: var(--dim); font-size: 12px; }
.card { background: var(--card); border: 1px solid var(--line); border-radius: 10px; }
#top { display: grid; grid-template-columns: 2fr 1fr 1fr 1fr; gap: 12px; }
#top .card { padding: 10px 14px; min-width: 0; } #top span { color: var(--dim); font-size: 12px; } #top b { display: block; font-size: 22px; line-height: 1.35; font-variant-numeric: tabular-nums; }
#state b { color: var(--tone); } #state b::before { content: ""; display: inline-block; width: .55em; height: .55em; margin-right: .4em; border-radius: 50%; background: var(--tone); vertical-align: .08em; }
#state.live b::before { animation: beat 1.2s infinite alternate; } @keyframes beat { to { opacity: .25; } }
#about { margin: 2px 0 0; color: var(--dim); }
.ok { --tone: var(--ok); } .busy { --tone: var(--busy); } .wait { --tone: var(--wait); } .bad { --tone: var(--bad); } .off { --tone: var(--off); }
#main { flex: 1; min-height: 0; display: grid; grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); gap: 12px; }
#side { display: grid; grid-template-rows: minmax(0, 1fr) minmax(0, 1fr); gap: 12px; min-height: 0; }
.panel { display: flex; flex-direction: column; min-height: 0; position: relative; }
.panel > div:first-child { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; padding: 9px 14px; border-bottom: 1px solid var(--line); } h2 { margin: 0 auto 0 0; font-size: 14px; }
.scroll { flex: 1; overflow-y: auto; padding: 12px 14px; }
button { font: inherit; font-size: 12px; color: var(--ink); background: none; border: 1px solid var(--line); border-radius: 6px; padding: 2px 9px; cursor: pointer; } button[aria-pressed=true] { background: var(--ink); color: var(--card); border-color: var(--ink); }
#new { position: absolute; bottom: 12px; left: 50%; transform: translateX(-50%); background: var(--busy); color: var(--card); border: 0; padding: 5px 14px; border-radius: 99px; }
.line { max-width: 88%; width: fit-content; margin: 0 0 8px; padding: 7px 11px; border-radius: 10px; background: var(--soft); white-space: pre-wrap; }
.line small { display: block; color: var(--dim); font-size: 11px; }
.w-me { margin-left: auto; background: var(--me); } .w-guide { background: none; border: 1px solid var(--line); } .w-notice { background: none; color: var(--dim); font-size: 12px; border-left: 3px solid var(--line); border-radius: 0; padding-block: 2px; } .w-error { background: none; border: 1px solid var(--bad); }
.w-me + .w-jackson, .w-jackson + .w-me { margin-top: 14px; }
#talk[data-only=talk] :is(.w-guide, .w-notice, .w-screen), #talk[data-only=raw] :is(.w-me, .w-notice, .w-screen, .w-error, .mute) { display: none; }
#talk[data-only=raw] .line { max-width: none; width: auto; background: none; border: 0; border-bottom: 1px solid var(--line); border-radius: 0; padding: 5px 0; margin: 0; }
.day { text-align: center; color: var(--dim); font-size: 11px; margin: 14px 0; }
.item { padding: 8px 0; border-bottom: 1px solid var(--line); } .item:last-child { border: 0; } .item small { color: var(--dim); display: block; } .item p { margin: 4px 0 0; padding: 5px 9px; background: var(--soft); border-radius: 6px; }
.item > div { display: flex; gap: 8px; align-items: baseline; } .item b { flex: 1; min-width: 0; font-weight: 600; } .tag { color: var(--tone); font-weight: 600; font-size: 12px; white-space: nowrap; }
.empty { color: var(--dim); }
@media (max-width: 760px) { body { height: auto; } #top { grid-template-columns: repeat(3, 1fr); } #state { grid-column: 1 / -1; } #main, #side { display: flex; flex-direction: column; } .scroll { max-height: 60vh; } }
@media (prefers-reduced-motion: reduce) { #state b::before { animation: none !important; } }
`;

const BODY = `
<header><h1>잭슨 모니터</h1><span id="link">데이터를 기다리는 중</span></header>
<div id="top">
  <div class="card off" id="state"><span>지금 상태 <i id="since"></i></span><b>확인 중</b><p id="about" hidden></p></div>
  <div class="card"><span>일하는 워커</span><b id="n-work">–</b></div>
  <div class="card"><span>내 답을 기다림</span><b id="n-wait">–</b></div>
  <div class="card"><span>오늘 만든 워커</span><b id="n-made">–</b></div>
</div>
<div id="main">
  <section class="card panel"><div><h2>대화</h2><button data-only="all" aria-pressed="true">모두</button><button data-only="talk" aria-pressed="false">대화만</button><button data-only="raw" aria-pressed="false">잭슨이 한 말 원문</button></div><div class="scroll" id="talk" data-only="all"></div><button id="new" hidden>새 말 보기 ↓</button></section>
  <div id="side">
    <section class="card panel"><div><h2>워커</h2></div><div class="scroll" id="workers"></div></section>
    <section class="card panel"><div><h2>워커 이력</h2></div><div class="scroll" id="history"></div></section>
  </div>
</div>
`;

const SCRIPT = `
const $ = (id) => document.getElementById(id), nonce = document.currentScript.nonce;
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const STATES = { preparing: ["준비 중", "wait"], idle: ["대기", "off"], listening: ["듣는 중", "bad", 1], transcribing: ["받아 적는 중", "busy", 1], thinking: ["생각 중", "busy", 1], speaking: ["말하는 중", "ok", 1], asking: ["승인 대기", "wait", 1], executing: ["실행 중", "busy", 1], off: ["꺼짐", "off"] };
const WHO = { "나": ["w-me", "나"], "답": ["w-jackson", "잭슨"], "안내": ["w-guide", "잭슨 · 안내"], "화면": ["w-screen", "잭슨 · 화면에 쓴 글"], "알림": ["w-notice", "잭슨에게 온 소식"], "오류": ["w-error", "오류"] };
const WORK = { working: ["일하는 중", "busy"], done: ["끝냄", "ok"], failed: ["실패", "bad"], stopped: ["멈추고 닫음", "off"], gone: ["보고 없이 꺼짐", "bad"] };
const EVENTS = { created: ["만들어짐", "busy"], done: ["일을 끝냄", "ok"], failed: ["일을 끝내지 못함", "bad"], stopped: ["없어짐(멈추고 닫음)", "off"], gone: ["없어짐(보고 없이 꺼짐)", "bad"], question: ["질문함", "wait"], escalation: ["막혔다고 알림", "wait"], answer: ["답을 받음", "busy"], message: ["지시를 받음", "busy"], lost: ["사라진 파일이 있음", "bad"], restored: ["사라진 것을 되돌림", "ok"] };
const span = (ms) => { const s = Math.max(0, Math.floor(ms / 1000)), m = Math.floor(s / 60), h = Math.floor(m / 60); return s < 60 ? s + "초" : m < 60 ? m + "분 " + (s % 60) + "초" : h < 24 ? h + "시간 " + (m % 60) + "분" : Math.floor(h / 24) + "일 " + (h % 24) + "시간"; };
const today = (at) => new Date(at).toDateString() === new Date().toDateString();
const when = (at) => new Date(at).toLocaleString("ko-KR", today(at) ? { hour: "numeric", minute: "2-digit" } : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const talk = $("talk"), stuck = () => talk.scrollHeight - talk.scrollTop - talk.clientHeight < 60, down = () => { talk.scrollTop = talk.scrollHeight; $("new").hidden = true; };
let d = null, boot = 0, last = -1, drawn = "";

function lines() {
  if (d.boot !== boot) { talk.replaceChildren(); boot = d.boot; last = -1; }
  const fresh = d.lines.filter((l) => l.id > last), first = last === -1, follow = first || stuck();
  for (const l of fresh) {
    const [cls, name] = WHO[l.who] ?? ["w-notice", l.who];
    if (l.day) talk.append(el("div", "day", "날이 바뀜"));
    // 괄호로만 된 안내는 소리 낸 말이 아니라 일어난 일이다.
    const e = el("div", "line " + cls + (/^\\(.*\\)$/.test(l.text) ? " mute" : ""), l.text);
    e.prepend(el("small", "", name + " · " + l.time));
    talk.append(e);
    last = l.id;
  }
  while (talk.children.length > 800) talk.firstElementChild.remove();
  if (d.lines.length === 0 && !talk.firstChild) talk.append(el("p", "empty", "아직 나눈 말이 없습니다."));
  else if (d.lines.length > 0) talk.querySelector(".empty")?.remove();
  if (fresh.length > 0) { if (follow) down(); else $("new").hidden = false; }
}

function workers() {
  const now = JSON.stringify([d.workers, d.history]);
  if (now === drawn) return;
  drawn = now;
  const order = (w) => (w.questions > 0 ? 0 : w.state === "working" ? 1 : 2);
  $("workers").replaceChildren(...[...d.workers].sort((a, b) => order(a) - order(b) || b.startedAt - a.startedAt).map((w) => {
    const [label, tone] = w.questions > 0 ? ["답을 기다림", "wait"] : WORK[w.state] ?? [w.state, "off"];
    const item = el("div", "item " + tone), row = el("div"), time = el("small");
    row.append(el("b", "", w.name), el("span", "tag", label));
    time.dataset.from = w.startedAt; time.dataset.place = w.place;
    if (w.state !== "working") time.dataset.to = w.endedAt ?? "";
    item.append(row, time);
    if (w.question) item.append(el("p", "", w.question));
    if (w.lost > 0) item.append(el("p", "", "사라진 것이 있고 아직 되돌리지 않았습니다."));
    return item;
  }));
  if (d.workers.length === 0) $("workers").append(el("p", "empty", "잭슨이 띄운 워커가 없습니다."));
  $("history").replaceChildren(...[...d.history].reverse().map((h) => {
    const [label, tone] = EVENTS[h.what] ?? [h.what, "off"], item = el("div", "item " + tone), row = el("div");
    row.append(el("b", "", h.name), el("span", "tag", label));
    item.append(row, el("small", "", when(h.at)));
    return item;
  }));
  if (d.history.length === 0) $("history").append(el("p", "empty", "아직 이력이 없습니다."));
}

function clock() {
  if (!d) return;
  const now = Date.now(), lostLink = d.state.name !== "off" && now - d.at > 10000;
  const [label, tone, live] = lostLink ? ["연결 끊김", "bad"] : STATES[d.state.name] ?? [d.state.name, "off"];
  $("state").className = "card " + tone + (live ? " live" : "");
  $("state").querySelector("b").textContent = label;
  $("since").textContent = lostLink ? "" : "· " + span(now - d.state.since);
  const about = lostLink ? "잭슨에게서 소식이 없습니다. 꺼졌거나 멈췄을 수 있습니다. 아래는 마지막으로 받은 내용입니다." : d.state.about;
  $("about").hidden = !about; $("about").textContent = about ?? "";
  $("link").textContent = "마지막 갱신 " + new Date(d.at).toLocaleTimeString("ko-KR");
  $("n-work").textContent = d.workers.filter((w) => w.state === "working").length;
  $("n-wait").textContent = d.workers.filter((w) => w.questions > 0).length + (d.state.name === "asking" ? 1 : 0);
  $("n-made").textContent = d.history.filter((h) => h.what === "created" && today(h.at)).length;
  for (const t of document.querySelectorAll("[data-from]")) {
    const { from, to, place } = t.dataset;
    t.textContent = place + " · " + when(+from) + " 시작" + (to === undefined ? " · " + span(now - from) + "째" : to ? " · " + when(+to) + " 마침" : "");
  }
}

globalThis.ovMonitor = (next) => {
  if (next.page !== document.documentElement.dataset.page) return location.reload();
  d = next;
  lines(); workers(); clock();
};
// file:// 화면은 fetch로 옆 파일을 읽지 못하므로 스크립트로 읽는다. ?는 앞서 읽은 것을 다시 쓰지 않게 한다.
function load() {
  const s = document.createElement("script");
  s.nonce = nonce;
  s.src = "data.js?" + Date.now();
  s.onload = s.onerror = () => { s.remove(); setTimeout(load, 1000); };
  document.head.append(s);
}
for (const b of document.querySelectorAll("button[data-only]")) b.onclick = () => {
  talk.dataset.only = b.dataset.only;
  for (const x of document.querySelectorAll("button[data-only]")) x.setAttribute("aria-pressed", x === b);
  down();
};
$("new").onclick = down;
talk.onscroll = () => { if (stuck()) $("new").hidden = true; };
setInterval(clock, 1000);
load();
`;

/** version은 화면의 내용이 바뀌면 달라진다. 앞서 열어 둔 탭은 이것을 보고 스스로 다시 연다. */
export function monitorPage(): { html: string; version: string } {
  const version = createHash("sha256").update(CSS + BODY + SCRIPT).digest("hex").slice(0, 12);
  const nonce = randomBytes(16).toString("base64");
  const csp = `default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}'; base-uri 'none'; form-action 'none'`;
  return {
    version,
    html: `<!doctype html>
<html lang="ko" data-page="${version}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>잭슨 모니터</title>
<style>${CSS}</style>
</head>
<body>${BODY}<script nonce="${nonce}">${SCRIPT}</script>
</body>
</html>
`,
  };
}
