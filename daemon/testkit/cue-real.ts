// 맞장구 판단을 규칙과 실제 Haiku로 재서 기대값과 비교한다: node testkit/cue-real.ts
// 답이 끝난 뒤에 미리 정하므로 뗀 뒤의 지연에는 들지 않는다. released()가 쓰는 시간만 그 지연이다.
import { homedir } from "node:os";
import { mustBeQuiet, ruleCue } from "../src/filler/cue.ts";
import { field, Haiku } from "../src/filler/haiku.ts";
import { DEFAULTS } from "../src/config.ts";
import { CUE_CASES, HELD_OUT } from "./cue-cases.ts";
import type { CueCase } from "./cue-cases.ts";
import { newDir } from "./stt/tools.ts";

const { model, effort } = DEFAULTS.filler;
const make = (): Haiku => new Haiku({ claude: `${homedir()}/.local/bin/claude`, model, effort, dataDir: newDir("cue-real"), env: process.env, log: (l) => console.log(l) });
const judge = async (haiku: Haiku, c: CueCase): Promise<{ rule: string; raw: string; app: string; ms: number }> => {
  const rule = ruleCue(c.history);
  const at = performance.now();
  // 규칙이 막는 경우도 Haiku에게 물어, 규칙 없이는 어땠을지 함께 본다.
  const raw = /^(think|listen|none)$/.exec(field(await haiku.ask({ ask: "cue", history: c.history.map(({ user, answer }) => ({ user, answer })) }), "cue") ?? "")?.[1] ?? "?";
  const ms = Math.round(performance.now() - at);
  return { rule, raw, app: mustBeQuiet(c.history) ? "none" : raw === "?" ? rule : raw, ms };
};
const right = (c: CueCase, x: string): boolean => (x !== "none") === (c.want === "yes") && x !== "?";

const times: number[] = [];
await Promise.all(([["처음 정한 사례", CUE_CASES], ["새 사례", HELD_OUT]] as const).map(async ([name, cases]) => {
  const haiku = make();
  haiku.start();
  const out: string[] = [];
  const n = { rule: 0, raw: 0, app: 0, mood: 0, yes: 0 };
  for (const c of cases) {
    const r = await judge(haiku, c);
    times.push(r.ms);
    for (const k of ["rule", "raw", "app"] as const) if (right(c, r[k])) n[k]++;
    if (c.want === "yes") {
      n.yes++;
      if (r.app === c.mood) n.mood++;
    }
    out.push(`${right(c, r.app) ? " " : "✗"} 기대 ${(c.mood ?? c.want).padEnd(6)} 규칙 ${r.rule.padEnd(6)} Haiku ${r.raw.padEnd(6)} 앱 ${r.app.padEnd(6)} ${String(r.ms).padStart(5)}ms  ${c.name}`);
  }
  haiku.dispose();
  console.log(`\n## ${name} ${cases.length}개\n${out.join("\n")}\n맞음: 규칙만 ${n.rule}, Haiku만 ${n.raw}, 앱(규칙이 막고 Haiku가 정함) ${n.app} / ${cases.length}. 느낌까지 맞음 ${n.mood}/${n.yes}`);
}));
times.sort((a, b) => a - b);
console.log(`\nHaiku 판단 시간: 중앙값 ${times[times.length >> 1]}ms, 최대 ${times.at(-1)}ms (${times.length}회)`);
process.exit(0);
