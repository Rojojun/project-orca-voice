// 앞서 모은 실제 답변과 어긴 형식을 구현의 Channel에 무작위로 잘라 넣는다. D=<사본의 daemon> node chcheck.ts
import { readFileSync } from "node:fs"; const D = process.env.D + "/";
const { Channel } = await import(D + "src/speech/channel.ts"), { speakable } = await import(D + "src/speech/speakable.ts");
const C = import.meta.dirname + "/../channels/"; let k = 11, n = 0, bad = 0;
const rnd = () => (k = (k * 16807) % 2147483647) / 2147483647, sq = (s: string) => s.replace(/\s+/g, "");
const cut = (s: string) => { const o: string[] = []; for (let i = 0; i < s.length;) { const m = 1 + Math.floor(rnd() * 12); o.push(s.slice(i, i + m)); i += m; } return o; };
const go = (parts: string[]) => { const c = new Channel(), o = [...parts.flatMap((p) => c.push(p)), ...c.flush()]; return { voice: o.filter((x: any) => x.t === "sentence").map((x: any) => x.text), notes: o.filter((x: any) => x.t === "note").map((x: any) => ({ t: x.title, b: x.body, m: x.marked })) }; };
const eq = (name: string, a: unknown, b: unknown) => { n++; if (JSON.stringify(a) !== JSON.stringify(b)) { bad++; if (bad < 25) console.log("다름:", name, "\n   ", JSON.stringify(a).slice(0, 260), "\n   ", JSON.stringify(b).slice(0, 260)); } };
for (const f of ["base", "new", "new2", "new3"]) for (const l of readFileSync(C + f + ".jsonl", "utf8").trim().split("\n")) { const j = JSON.parse(l), raw = j.raw.replace(/⟦[^⟧]*⟧/g, ""), whole = go([raw]); for (let i = 0; i < 25; i++) eq(f + j.id, go(cut(raw)), whole); const v = whole.voice.map(speakable).join(" "); eq(f + j.id + " 새어 나옴", /<\s*\/?\s*note|```|\|\s*-{2,}/i.test(v), false); eq(f + j.id + " 표시한 글 수", whole.notes.filter((x) => x.m).length, (raw.match(/<note/g) ?? []).length); }
const T: [string, string, string, string[]][] = [
  ["닫지 않음", "결론입니다.\n<note title=\"가\">\n- 하나\n- 둘", "결론입니다.", ["가|- 하나- 둘"]], ["닫다가 끊김", "결론.\n<note title=\"가\">하나\n</no", "결론.", ["가|하나"]],
  ["제목 없음", "결론.<note>하나</note>끝.", "결론.끝.", ["메모|하나"]], ["대문자, 홑따옴표, 빈칸", "가.< Note title='나' >하나</ NOTE >다.", "가.다.", ["나|하나"]],
  ["여는 태그에서 끊김", "결론입니다.\n<note tit", "결론입니다.", []], ["닫는 태그만", "결론.</note>끝.", "결론.끝.", []],
  ["글 안의 부등호와 코드", "가.<note title=\"나\">`a < b` 와 `Map<K, V>`</note>끝.", "가.끝.", ["나|`a<b`와`Map<K,V>`"]], ["음성의 부등호", "a < b 이고 <b>굵게</b> 입니다.", "a<b이고<b>굵게</b>입니다.", []],
  ["두 개", "가.<note title=\"1\">x</note>나.<note title=\"2\">y</note>다.", "가.나.다.", ["1|x", "2|y"]], ["글만 있음", "<note title=\"가\">x</note>", "", ["가|x"]],
  ["새것: 글 안의 표와 코드 울타리", "가.<note title=\"나\">\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```sh\nls | wc\n```\n</note>끝.", "가.끝.", ["나||a|b||---|---||1|2|```shls|wc```"]],
  ["새것: 표시 없는 코드를 닫지 않음", "이렇게 합니다.\n```sh\nrm x\n", "이렇게합니다.", ["메모|```shrmx"]],
  ["새것: 속성이 더 있음", "가.<note id=\"3\" title=\"나\">x</note>끝.", "가.끝.", ["나|x"]], ["새것: 줄을 바꾼 여는 표시", "가.<note\ntitle=\"나\">x</note>끝.", "가.끝.", ["나|x"]],
  ["새것: 글 안에서 또 엶", "가.<note title=\"나\">x<note title=\"다\">y</note>끝.", "가.끝.", ["나|x<notetitle=\"다\">y"]],
];
for (const [name, raw, voice, notes] of T) for (const parts of [[raw], [...raw], cut(raw), cut(raw), cut(raw)]) { const r = go(parts); eq(name, [sq(r.voice.join("")), r.notes.map((x: any) => sq(x.t + "|" + x.b))], [sq(voice), notes.map(sq)]); }
console.log("확인", n, "다름", bad);
