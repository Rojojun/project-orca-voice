import { readFileSync } from "node:fs"; import { speak, parse } from "./show.ts";
// 앞 음성이 끝난 뒤 화면을 가리키는 말이 나올 수 있을 때까지의 빈 시간(Sohee 169ms/글자, 합성 시간은 뺌)
for (const f of process.argv.slice(2)) for (const d of readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)).sort((a, b) => a.id - b.id)) {
  const at = (n: number) => d.ev.find((e: any) => e.n >= n)?.at ?? d.end; const h = d.ev.find((e: any) => e.show_html), c = d.raw.indexOf("</note>");
  if (c < 0 && !h) continue; const cutAt = c >= 0 ? c : d.raw.indexOf("⟦도구 show_html⟧"); const lastTool = Math.max(0, d.raw.slice(0, cutAt).lastIndexOf("⟧") + 1);
  const pre = speak(parse(d.raw.slice(lastTool, c >= 0 ? d.raw.indexOf("<note") : cutAt)).voice).join(" "); const start = pre ? at(lastTool + Math.min(pre.length, 25)) : NaN, end = start + pre.length * 169; const shown = c >= 0 ? at(c + 7) : h.at + 800; const after = d.raw.slice(c >= 0 ? c + 7 : cutAt + 14).trim(); const pt = at(d.raw.indexOf(after) + Math.min(after.length, 20));
  console.log(d.which, "#" + d.id, c >= 0 ? "글" : "HTML", "앞 음성", pre.length + "자", "음성 끝", Math.round(end - d.init), "화면", shown - d.init, "가리킬 말", pt - d.init, "| 빈 시간", pre ? Math.max(0, Math.round(pt - end)) : "앞 음성 없음");
}
