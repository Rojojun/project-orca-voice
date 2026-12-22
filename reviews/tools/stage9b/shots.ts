// Claude가 만든 그림을 실제 Orca 탭에서 찍고, 글자의 겹침, 잘림, 넘침, 대비를 계산한다. 탭은 뒤에서 열고 연 것만 닫는다.
//   D=<사본의 daemon> node shots.ts <draw.ts의 결과.json> <사진을 둘 폴더>
import { execFile } from "node:child_process"; import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path"; import { pathToFileURL } from "node:url"; import { promisify } from "node:util"; import { setTimeout as sleep } from "node:timers/promises";
const D = process.env.D + "/", [from, dir] = process.argv.slice(2); mkdirSync(dir!, { recursive: true });
const { figureHtml } = await import(D + "src/visual/figure.ts"), { page } = await import(D + "src/visual/render.ts");
const orca = async (...a: string[]) => { const v = JSON.parse((await promisify(execFile)("orca", [...a, "--json"], { maxBuffer: 1 << 26 })).stdout); if (!v.ok) throw new Error(JSON.stringify(v).slice(0, 300)); return v.result; };
const CHECK = `(() => { const R = document.querySelector("article > div").shadowRoot, out = { 겹침: [], 그림밖: [], 상자밖: [], 넘침: [], 낮은대비: [], 흐린선: [], 가장작은글자: 99, 최저대비: 99 };
const c = document.createElement("canvas").getContext("2d", { willReadFrequently: true }), rgb = (v) => { if (v === "none") return [0,0,0,0]; c.clearRect(0,0,1,1); c.fillStyle = v; c.fillRect(0,0,1,1); return [...c.getImageData(0,0,1,1).data]; };
const lum = (p) => { const f = p.slice(0,3).map((x) => (x /= 255) <= .03928 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4); return .2126*f[0] + .7152*f[1] + .0722*f[2]; }, con = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x + .05) / (y + .05); };
const bgOf = (e) => { for (let n = e; n; n = n.parentElement ?? n.getRootNode().host) { const b = rgb(getComputedStyle(n).backgroundColor); if (b[3] > 200) return b; } return rgb(getComputedStyle(document.body).backgroundColor); };
const note = (t, size, r) => { out.가장작은글자 = Math.min(out.가장작은글자, Math.round(size * 10) / 10); out.최저대비 = Math.min(out.최저대비, Math.round(r * 100) / 100); if (r < 4.5) out.낮은대비.push(t.slice(0, 20) + " " + r.toFixed(2)); };
for (const svg of R.querySelectorAll("svg")) { const S = svg.getBoundingClientRect(), T = [...svg.querySelectorAll("text")].filter((t) => t.textContent.trim()), B = T.map((t) => t.getBoundingClientRect()), shapes = [...svg.querySelectorAll("rect,circle,ellipse,polygon")].filter((e) => !e.closest("marker"));
 for (const e of svg.querySelectorAll("path,line,polyline")) { const m = e.closest("marker"), v = rgb(getComputedStyle(e)[m ? "fill" : "stroke"]); if (v[3] < 200) continue; const k = (m ? "화살촉 " : "선 ") + con(v, bgOf(svg)).toFixed(2); if (con(v, bgOf(svg)) < 3 && !out.흐린선.includes(k)) out.흐린선.push(k); }
 T.forEach((t, i) => { const b = B[i], n = t.textContent.trim(); if (b.left < S.left - 1 || b.right > S.right + 1 || b.top < S.top - 1 || b.bottom > S.bottom + 1) out.그림밖.push(n);
  for (let j = i + 1; j < T.length; j++) { const o = B[j], w = Math.min(b.right, o.right) - Math.max(b.left, o.left), h = Math.min(b.bottom, o.bottom) - Math.max(b.top, o.top); if (w > 2 && h > 4) out.겹침.push(n + " × " + T[j].textContent.trim()); }
  const cx = (b.left + b.right) / 2, cy = (b.top + b.bottom) / 2, holds = shapes.filter((e) => { const r = e.getBoundingClientRect(); return r.left <= cx && r.right >= cx && r.top <= cy && r.bottom >= cy; }), box = holds.at(-1);
  if (box) { const r = box.getBoundingClientRect(); if (r.width > 40 && (b.left < r.left - 1 || b.right > r.right + 1)) out.상자밖.push(n + " (" + Math.round(Math.max(r.left - b.left, b.right - r.right)) + "px)"); }
  const f = box && rgb(getComputedStyle(box).fill), cs = getComputedStyle(t); note(n, parseFloat(cs.fontSize) * (S.width / (svg.viewBox.baseVal.width || S.width)), con(rgb(cs.fill), f && f[3] > 200 ? f : bgOf(svg))); }); }
const walk = document.createTreeWalker(R, NodeFilter.SHOW_TEXT); for (let n; (n = walk.nextNode()); ) { const e = n.parentElement; if (!n.data.trim() || e.closest("svg,style")) continue; const cs = getComputedStyle(e); note(n.data.trim(), parseFloat(cs.fontSize), con(rgb(cs.color), bgOf(e))); const g = document.createRange(); g.selectNodeContents(n); const b = g.getBoundingClientRect(); if (b.right > innerWidth + 1 && !e.closest(".wide,pre")) out.넘침.push(n.data.trim().slice(0, 30)); }
for (const e of R.querySelectorAll(".wide,pre")) if (e.scrollWidth > e.clientWidth + 1) out.넘침.push("(옆으로 밀어 봄) " + e.className); if (document.documentElement.scrollWidth > innerWidth) out.넘침.push("(페이지)"); return JSON.stringify(out); })()`;
const evaluate = async (id: string, e: string) => { let r = (await orca("eval", "--page", id, "--expression", e)).result; while (typeof r === "string") r = JSON.parse(r); return r; };
const tabs: string[] = [], figs = JSON.parse(readFileSync(from!, "utf8")).flatMap((r: any, i: number) => r.turns.flatMap((t: any) => t.figures.map((f: any) => ({ name: `${r.id}-${i}`, f }))));
try {
  for (const { name, f } of figs) {
    const file = join(dir!, `${name}.html`); writeFileSync(file, page([{ id: 1, title: f.title, html: figureHtml(f), at: Date.now() }], crypto.randomUUID().replaceAll("-", "")));
    const { browserPageId: id } = await orca("tab", "create", "--url", pathToFileURL(file).href); tabs.push(id); await orca("wait", "--page", id, "--load", "load").catch(() => {});
    for (const [w, mode] of [[1000, "light"], [1000, "dark"], [380, "light"]] as [number, string][]) {
      await orca("viewport", "--page", id, "--width", String(w), "--height", "900"); await orca("set", "media", "--page", id, "--color-scheme", mode); await sleep(300);
      const s = await orca("full-screenshot", "--page", id, "--format", "png"); copyFileSync(s.path ?? s.file ?? s.screenshot?.path, join(dir!, `${name}-${w}-${mode}.png`));
      console.log(name, w, mode, JSON.stringify(await evaluate(id, CHECK)));
    }
    await orca("tab", "close", "--page", id); tabs.splice(tabs.indexOf(id), 1);
  }
} finally { for (const id of tabs) await orca("tab", "close", "--page", id).catch((e) => console.error("닫지 못함", id, String(e))); }
