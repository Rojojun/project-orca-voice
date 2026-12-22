import { readFileSync } from "node:fs"; import { parse, speak, firstAt } from "./show.ts";
const med = (a: number[]) => { a = [...a].sort((x, y) => x - y); const n = a.length; return n % 2 ? a[(n - 1) / 2]! : (a[n / 2 - 1]! + a[n / 2]!) / 2; };
const only = process.argv[2] === "all" ? null : process.argv[2]!.split(",").map(Number);
for (const f of process.argv.slice(3)) {
  const R = readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((d) => d.id !== 12 && (!only || only.includes(d.id))).sort((a, b) => a.id - b.id);
  const L = R.map((d) => speak(parse(d.raw).voice).join(" ").length);
  // 도구 앞말을 뺀 길이: 마지막 도구가 아닌 첫 도구 앞의 글을 뺀다(show_html 제외)
  const ch = R.map((d) => (d.ev.some((e: any) => e.show_html) ? "html" : "") + (parse(d.raw).notes.length ? "note" : "") || "voice");
  console.log(f, "문항", R.length, "| 음성 중앙값", med(L), "최대", Math.max(...L), "합", L.reduce((a, b) => a + b, 0), "| Sohee 중앙값", (med(L) * .169).toFixed(1) + "초", "| 첫 문장 중앙값", med(R.map(firstAt)), "| 끝 중앙값", med(R.map((d) => d.end - d.init)), "| 비용 합", R.reduce((a, d) => a + (d.cost ?? 0), 0).toFixed(2));
  console.log("  ", R.map((d, i) => `${d.id}:${L[i]}${ch[i] === "voice" ? "" : ch[i]![0]}`).join(" "));
}
