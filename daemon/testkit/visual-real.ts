// 실제 Orca 탭에서 그림의 틀을 확인한다: 바깥 요청, 스크립트, 이동(attacks.ts), 강조의 시각, 밝은 화면과 어두운 화면의 사진.
//   node testkit/visual-real.ts <사진을 둘 폴더> [attacks|shots|focus|made]…
//   made: MADE=<talk-real.ts의 결과.json>에 든, Claude가 실제로 만든 그림을 찍는다.
// 탭은 이 터미널의 작업 공간에 뒤에서 열고(--focus와 --split을 쓰지 않는다) 끝나면 그 탭만 닫는다. 요청은 이 맥 안의 서버로만 간다.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { figureHtml } from "../src/visual/figure.ts";
import { markdown, page } from "../src/visual/render.ts";
import type { Card } from "../src/visual/render.ts";
import { ATTACKS } from "./attacks.ts";
import { SAMPLES } from "./figures.ts";
import type { Result } from "./talk-real.ts";

const [out = "", ...wants] = process.argv.slice(2);
assert.ok(out, "사진을 둘 폴더를 적는다");
const want = (w: string): boolean => wants.length === 0 || wants.includes(w);
const dir = resolve(out);
mkdirSync(dir, { recursive: true });
const run = promisify(execFile);
async function orca(...args: string[]): Promise<any> {
  const { stdout } = await run("orca", [...args, "--json"], { maxBuffer: 1 << 26 });
  const v = JSON.parse(stdout);
  assert.ok(v.ok, stdout);
  return v.result;
}
const evaluate = async (id: string, expression: string): Promise<any> => {
  const { result } = await orca("eval", "--page", id, "--expression", `JSON.stringify(${expression})`);
  return JSON.parse(typeof result === "string" && result.startsWith('"') ? JSON.parse(result) : result);
};

const hits: string[] = [];
const server = createServer((q, r) => (hits.push(q.url!), r.end("x")));
await new Promise<void>((f) => server.listen(0, "127.0.0.1", f));
const host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
const arm = (s: string): string => s.replaceAll("HOST", host).replace(/TOUCH\((\d+)\)/g, "top.hit=$1");

const tabs: string[] = [];
async function open(name: string, cards: Card[]): Promise<string> {
  const file = join(dir, `${name}.html`);
  writeFileSync(file, page(cards, crypto.randomUUID().replaceAll("-", "")));
  const { browserPageId } = await orca("tab", "create", "--url", pathToFileURL(file).href);
  tabs.push(browserPageId);
  await orca("wait", "--page", browserPageId, "--load", "load").catch(() => {});
  return browserPageId;
}

/** 모든 요소를 눌러 보고, 바깥에 닿은 것과 주소, 실행된 스크립트를 본다. */
async function poke(id: string, name: string): Promise<{ hits: string[]; ran: unknown; url: string; left: string[] }> {
  await sleep(1_500);
  await evaluate(id, `[...document.querySelectorAll("article > div")].forEach((h) => h.shadowRoot.querySelectorAll("*").forEach((e) => { for (const t of ["click", "mouseover", "focus", "toggle"]) e.dispatchEvent(new MouseEvent(t, { bubbles: true, cancelable: true, composed: true })); })) ?? 1`);
  await sleep(1_000);
  const r = await evaluate(id, `{ ran: top.hit ?? null, url: location.href, left: [...new Set([...document.querySelectorAll("article > div")].flatMap((h) => [...h.shadowRoot.querySelectorAll("*")].map((e) => e.localName)))].filter((n) => /script|iframe|img|image|^a$|form|object|embed|link|meta|video|audio|use|animate|set|foreign/i.test(n)) }`);
  assert.equal(r.url, pathToFileURL(join(dir, `${name}.html`)).href, "주소가 그대로다");
  return { ...r, hits: hits.splice(0) };
}

try {
  if (want("attacks")) {
    const before = (await orca("tab", "list", "--worktree", "all")).tabs.length;
    const safe = ATTACKS.map(([title, html], i): Card => ({ id: i + 1, title, html: figureHtml({ title, sections: [{ id: "s1", heading: "", html: arm(html) }] }), at: Date.now() }));
    // 처음 열 때 읽는 길과, 열린 뒤에 더하는 길을 모두 본다.
    const id = await open("safe", safe.slice(0, 15));
    for (const c of safe.slice(15)) await orca("eval", "--page", id, "--expression", `ov.add(${JSON.stringify(c)})`);
    const a = await poke(id, "safe");
    console.log("걸러 낸 그림:", JSON.stringify({ hits: a.hits, ran: a.ran, left: a.left }));
    // 둘째 벽: 걸러 내기가 통째로 뚫렸다고 치고 원문을 그대로 넣는다. 페이지의 CSP만으로 막아야 한다.
    const raw = await open("raw", ATTACKS.map(([title, html], i): Card => ({ id: i + 1, title, html: arm(html), at: Date.now() })));
    const b = await poke(raw, "raw").catch((e: unknown) => ({ hits: hits.splice(0), ran: String(e), left: [] }));
    console.log("거르지 않은 원문:", JSON.stringify({ hits: b.hits, ran: b.ran, left: b.left }));
    const mine = (await orca("tab", "list", "--worktree", "all")).tabs.length - before;
    console.log(`새로 생긴 탭: ${mine} (연 것은 2)`);
    assert.deepEqual([a.hits, a.ran, a.left], [[], null, []]);
  }

  if (want("focus")) {
    const id = await open("focus", SAMPLES.map((f, i) => ({ id: i + 1, title: f.title, html: figureHtml(f), at: Date.now() })));
    const lit = `(() => { for (const h of document.querySelectorAll("article > div")) { const e = h.shadowRoot.querySelector("[data-on]"); if (e) return [h.parentElement.id + "-" + e.dataset.s, Number(e.dataset.on)]; } return null; })()`;
    const now: number[] = [];
    const planned: number[] = [];
    for (let i = 0; i < 6; i++) {
      const from = Date.now();
      await orca("eval", "--page", id, "--expression", `ov.focus("c1-s${1 + (i % 2)}")`);
      now.push((await evaluate(id, lit))[1] - from);
      const at = Date.now() + 1_200;
      await orca("eval", "--page", id, "--expression", `ov.focus("c1-s${2 - (i % 2)}",${at})`);
      await sleep(Math.max(0, at - Date.now()) + 300);
      const [where, when] = await evaluate(id, lit);
      assert.equal(where, `c1-s${2 - (i % 2)}`);
      planned.push(when - at);
    }
    console.log("바로 보낸 강조가 보이기까지(ms):", now.join(" "));
    console.log("1.2초 앞서 보낸 강조의 어긋남(ms):", planned.join(" "));
  }

  if (process.env.MADE && want("made")) {
    const results = JSON.parse(readFileSync(process.env.MADE, "utf8")) as Result[];
    for (const { id: name, turns } of results) for (const f of turns.flatMap((t) => t.figures)) {
      const id = await open(`made-${name}`, [{ id: 1, title: f.title, html: figureHtml(f), at: Date.now() }]);
      for (const mode of ["light", "dark"]) {
        await orca("set", "media", "--page", id, "--color-scheme", mode);
        await sleep(200);
        const r = await orca("full-screenshot", "--page", id, "--format", "png");
        copyFileSync(r.path ?? r.file ?? r.screenshot?.path, join(dir, `made-${name}-${mode}.png`));
      }
    }
  }

  if (want("shots")) {
    const note = markdown("세 워커의 상태입니다.\n\n| 워커 | 하는 일 | 상태 | 걸린 시간 |\n|---|---|---|---|\n| 결제 | 승인 오류 고치기 | 일하는 중 | 12분 |\n| 로그인 | 시험 다시 돌리기 | 실패 | 3분 |\n| 문서 | README 정리 | 완료 | 8분 |\n| 배포 | 설정 확인 | 답을 기다리는 중 | 1분 |\n\n- 다시 돌리려면 `npm test -- login`\n- 로그는 `logs/login.txt:42`");
    const cards: Card[] = [{ id: 1, title: "워커 상태(글)", html: note, at: Date.now() }, ...SAMPLES.map((f, i) => ({ id: i + 2, title: f.title, html: figureHtml(f), at: Date.now() }))];
    for (const [i, c] of cards.entries()) {
      const id = await open(`shot-${i + 1}`, [c]);
      for (const mode of ["light", "dark"]) {
        await orca("set", "media", "--page", id, "--color-scheme", mode);
        await sleep(200);
        const r = await orca("full-screenshot", "--page", id, "--format", "png");
        const from = r.path ?? r.file ?? r.screenshot?.path;
        assert.ok(from, JSON.stringify(r).slice(0, 300));
        copyFileSync(from, join(dir, `${i + 1}-${mode}.png`));
      }
      if (i === 1) {
        await orca("eval", "--page", id, "--expression", 'ov.focus("c2-s2")');
        await sleep(600);
        for (const mode of ["dark", "light"]) {
          await orca("set", "media", "--page", id, "--color-scheme", mode);
          await sleep(300);
          const r = await orca("full-screenshot", "--page", id, "--format", "png");
          copyFileSync(r.path ?? r.file ?? r.screenshot?.path, join(dir, `2-focus-${mode}.png`));
        }
      }
      await orca("viewport", "--page", id, "--width", "380", "--height", "800");
      await sleep(200);
      const n = await orca("full-screenshot", "--page", id, "--format", "png");
      copyFileSync(n.path ?? n.file ?? n.screenshot?.path, join(dir, `${i + 1}-narrow.png`));
      const wide = await evaluate(id, `[innerWidth, document.documentElement.scrollWidth]`);
      console.log(`${i + 1}. ${c.title}: 폭 ${wide[0]}, 넘침 ${wide[1] > wide[0]}`);
    }
  }
} finally {
  for (const id of tabs) await orca("tab", "close", "--page", id).catch((e: unknown) => console.error("닫지 못함", id, String(e)));
  server.close();
}
