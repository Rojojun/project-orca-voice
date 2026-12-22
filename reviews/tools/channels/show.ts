import { readFileSync } from "node:fs"; import { SentenceSplitter } from "./splitter.ts"; import { speakable } from "./speakable.ts";
export function parse(raw: string) { const notes: any[] = []; const voice = raw.replace(/<note(?:\s+title="([^"]*)")?>([\s\S]*?)<\/note>/g, (_, t, b) => (notes.push({ t, b: b.trim() }), "\n⟦글⟧\n")); return { voice, notes }; }
export const speak = (v: string) => { const s = new SentenceSplitter(); const o: string[] = []; for (const p of v.split(/⟦[^⟧]*⟧/)) o.push(...[...s.push(p), ...s.flush()].map(speakable).filter(Boolean)); return o; };
export function firstAt(d: any) { const s = new SentenceSplitter(); let n = 0; const flat = d.raw; for (const e of d.ev) { if (e.n) { const got = s.push(flat.slice(n, e.n)); n = e.n; if (got.length) return e.at - d.init; } else if (e.tool && n) { if (s.flush().length) return e.at - d.init; } } return d.end - d.init; }
if (import.meta.main) for (const f of process.argv.slice(2)) for (const d of readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l)).sort((a, b) => a.id - b.id)) {
  const { voice, notes } = parse(d.raw), s = speak(voice), chars = s.join(" ").length, html = d.ev.filter((e: any) => e.show_html);
  console.log(`\n#${d.id} [${d.which}] ${d.kind}: ${d.ask}\n  음성 ${chars}자 (Sohee ${(chars * .169).toFixed(1)}초) 첫 문장 ${firstAt(d)}ms 끝 ${d.end - d.init}ms 토큰 ${d.out} $${d.cost?.toFixed(3)}\n  ▶ ${voice.trim().replace(/\s*\n\s*/g, " ⏎ ")}`);
  for (const n of notes) console.log(`  글「${n.t}」 ${n.b.length}자\n` + n.b.split("\n").map((l: string) => "    | " + l).join("\n"));
  for (const h of html) console.log(`  HTML「${h.show_html.title}」 ${JSON.stringify(h.show_html).length}자, ${h.at - d.init}ms에 부름: ` + h.show_html.sections.map((x: any) => `${x.heading}: ${x.html.replace(/<style[\s\S]*?<\/style>/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 260)}`).join(" ‖ "));
}
