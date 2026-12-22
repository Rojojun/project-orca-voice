import { existsSync, readFileSync } from "node:fs"; import { ChannelSplitter } from "./channel.ts";
const cut = (s: string, r: () => number) => { const o = []; for (let i = 0; i < s.length;) { const n = 1 + Math.floor(r() * 9); o.push(s.slice(i, i + n)); i += n; } return o; };
let k = 5; const rnd = () => (k = (k * 16807) % 2147483647) / 2147483647;
const go = (parts: string[]) => { const c = new ChannelSplitter(); const o = [...parts.flatMap((p) => c.push(p)), ...c.flush()]; return { voice: o.filter((x) => x.t === "voice").map((x: any) => x.s).join(""), notes: o.filter((x) => x.t === "note") as any[] }; };
let n = 0, bad = 0; const eq = (name: string, a: unknown, b: unknown) => { n++; if (JSON.stringify(a) !== JSON.stringify(b)) { bad++; console.log("다름:", name, JSON.stringify(a).slice(0, 200), "≠", JSON.stringify(b).slice(0, 200)); } };
for (const f of ["base", "new", "new2"]) for (const l of readFileSync(f + ".jsonl", "utf8").trim().split("\n")) { const raw = JSON.parse(l).raw, whole = go([raw]); for (let i = 0; i < 20; i++) eq(f, go(cut(raw, rnd)), whole); eq("태그가 샘", /<\/?note/i.test(whole.voice), false); eq("글 수", whole.notes.length, (raw.match(/<note/g) ?? []).length); }
const T: [string, string, string, string[]][] = [
  ["닫지 않음", "결론이에요.\n<note title=\"가\">\n- 하나\n- 둘", "결론이에요.\n", ["가|- 하나\n- 둘"]],
  ["닫다가 끊김", "결론.\n<note title=\"가\">하나\n</no", "결론.\n", ["가|하나"]],
  ["제목 없음", "결론.<note>하나</note>끝.", "결론.끝.", ["메모|하나"]],
  ["대문자, 홑따옴표, 빈칸", "가.< Note title='나' >하나</ NOTE >다.", "가.다.", ["나|하나"]],
  ["여는 태그에서 끊김", "결론이에요.\n<note tit", "결론이에요.\n", []],
  ["닫는 태그만", "결론.</note>끝.", "결론.끝.", []],
  ["글 안의 부등호와 코드", "가.<note title=\"나\">`a < b` 와 `Map<K, V>`</note>끝.", "가.끝.", ["나|`a < b` 와 `Map<K, V>`"]],
  ["음성의 부등호", "a < b 이고 <b>굵게</b> 예요.", "a < b 이고 <b>굵게</b> 예요.", []],
  ["두 개", "가.<note title=\"1\">x</note>나.<note title=\"2\">y</note>다.", "가.나.다.", ["1|x", "2|y"]],
  ["글만 있음", "<note title=\"가\">x</note>", "", ["가|x"]],
];
for (const [name, raw, voice, notes] of T) for (const parts of [[raw], [...raw], cut(raw, rnd)]) { const r = go(parts); eq(name, [r.voice, r.notes.map((x) => x.title + "|" + x.body)], [voice, notes]); }
console.log("확인", n, "다름", bad);
