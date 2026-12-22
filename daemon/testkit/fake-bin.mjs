// test/fakes/*가 함께 쓰는 가짜 명령. 받은 인자를 ORCA_VOICE_FAKE_LOG 파일에 JSON 한 줄로 적는다.
// ORCA_VOICE_FAKE_REPLIES가 가리키는 JSON 파일이 있으면 거기에 적힌 답을 낸다. 모양은 testkit/orca.ts에 있다.
// (test/ 안에 두면 node --test가 시험 파일로 실행하므로 여기에 둔다.)
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const log = process.env.ORCA_VOICE_FAKE_LOG;
if (!log) {
  console.error("가짜 명령: ORCA_VOICE_FAKE_LOG가 없습니다");
  process.exit(64);
}
const [, self, ...args] = process.argv;
appendFileSync(log, JSON.stringify({ cmd: basename(self), args, cwd: process.cwd() }) + "\n");

const file = process.env.ORCA_VOICE_FAKE_REPLIES;
if (file) {
  const replies = JSON.parse(readFileSync(file, "utf8"));
  const line = args.join(" ");
  const key = Object.keys(replies).filter((k) => line === k || line.startsWith(`${k} `)).sort((a, b) => b.length - a.length)[0];
  const { result, error, raw, code, delayMs } = key === undefined && replies.$tabs && /^(?:tab|eval)$/.test(args[0]) ? browser(replies.$tabs) : key === undefined ? { error: { code: "invalid_argument", message: `가짜에 없는 명령: ${line}` } } : replies[key];
  if (delayMs) await sleep(delayMs);
  process.stdout.write(raw ?? JSON.stringify(error ? { ok: false, error } : { ok: true, result }));
  process.exitCode = code ?? (error ? 1 : 0);
}

/** Orca의 브라우저 탭. 탭마다 주소, 작업 공간, 더해진 카드의 번호를 기억한다. 페이지처럼 처음 열 때 파일의 카드를 읽는다. */
function browser({ delayMs, error }) {
  if (error) return { error, delayMs };
  const at = `${file}.tabs`;
  const tabs = existsSync(at) ? JSON.parse(readFileSync(at, "utf8")) : [];
  const flag = (name) => args[args.indexOf(name) + 1];
  // 시험이 언제 읽어도 빈 파일이 보이지 않게 한 번에 바꾼다.
  const done = (result) => (writeFileSync(`${at}.${process.pid}`, JSON.stringify(tabs)), renameSync(`${at}.${process.pid}`, at), { result, delayMs });
  const command = args[0] === "eval" ? "eval" : args[1];
  if (command === "list") return done({ tabs: tabs.map(({ cards, ...t }) => t) });
  if (command === "create") {
    const url = flag("--url");
    const cards = JSON.parse(/id="cards">([^<]*)</.exec(readFileSync(fileURLToPath(url), "utf8"))[1]).map((c) => c.id);
    const browserPageId = `page-${process.pid}`;
    tabs.push({ browserPageId, url, worktreeId: flag("--worktree").slice(3), cards });
    return done({ browserPageId });
  }
  const tab = tabs.find((t) => t.browserPageId === flag("--page"));
  if (!tab) return { error: { code: "browser_tab_not_found", message: "Browser page was not found" }, delayMs };
  if (command === "switch") return done({ switched: true });
  if (command === "close") return tabs.splice(tabs.indexOf(tab), 1), done({ closed: true });
  const focus = /^ov\.focus\("([\w-]+)"(?:,(\d+))?\)$/.exec(flag("--expression"));
  if (focus) {
    (tab.focused ??= []).push({ target: focus[1], ...(focus[2] ? { at: Number(focus[2]) } : {}), got: Date.now() });
    return done({ result: "true", origin: tab.url });
  }
  const card = JSON.parse(/^ov\.add\((.*)\)$/s.exec(flag("--expression"))[1]);
  if (!tab.cards.includes(card.id)) tab.cards.push(card.id);
  return done({ result: String(card.id), origin: tab.url });
}
