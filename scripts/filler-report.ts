// inject.sh가 남긴 폴더들에서 뗀 뒤 첫 소리, 본답 첫 소리, 가장 긴 침묵을 따로 센다.
//   node scripts/filler-report.ts <inject 결과 폴더> …
// 진행음(p)은 침묵만 막으므로 첫 소리로 세지 않는다. 맞장구는 침묵을 메울 뿐 본답을 앞당기지 않는다. 그래서 둘을 한 숫자로 합치지 않는다.
// 이어 붙인 소리 안에서 다음 조각이 늦어 생긴 빈틈은 보이지 않는다(앱은 끊긴 것을 알리지 않는다).
import { readFileSync } from "node:fs";
import { join } from "node:path";

type Played = { id: string; startedAt?: number; endedAt?: number; leadMs?: number };
type Row = { first: number | null; main: number | null; silence: number | null; /** 맞장구의 끝부터 다음 소리까지(D29) */ gap: number | null; kinds: string };
const rows: Row[] = [];
for (const dir of process.argv.slice(2)) {
  const results = JSON.parse(readFileSync(join(dir, "result.json"), "utf8")) as { keyUpAt: number; heard: string | null; played: Played[] }[];
  const lines = readFileSync(join(dir, "data/metrics.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as { ev: string; id?: string; source?: string });
  const source = new Map(lines.filter((l) => l.ev === "play_started").map((l) => [l.id, l.source]));
  for (const r of results) {
    const sounds = r.played.filter((p) => p.startedAt !== undefined)
      .map((p) => ({ from: p.startedAt! + (p.leadMs ?? 0) - r.keyUpAt, to: (p.endedAt ?? p.startedAt!) - r.keyUpAt, source: source.get(p.id.replace(/~\d+$/, "")) ?? "?" }));
    const main = sounds.findIndex((s) => s.source !== "filler" && s.source !== "pulse");
    // 뗀 때부터 본답이 들리기 시작할 때까지 소리가 없던 가장 긴 시간
    const until = main < 0 ? sounds : sounds.slice(0, main + 1);
    const silence = until.length === 0 ? null : Math.max(...until.map((s, i) => s.from - (until[i - 1]?.to ?? 0)));
    const cue = r.played.findIndex((p) => p.id.endsWith("-cue"));
    const after = cue < 0 ? undefined : sounds[cue + 1];
    rows.push({ gap: after ? after.from - sounds[cue]!.to : null, first: sounds.find((s) => s.source !== "pulse")?.from ?? null, main: sounds[main]?.from ?? null, silence, kinds: sounds.map((s) => s.source[0]).join("") });
  }
}
const median = (xs: number[]): number | undefined => {
  const s = xs.toSorted((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? s[m] : Math.round((s[m - 1]! + s[m]!) / 2);
};
for (const [i, r] of rows.entries()) console.log(`${String(i + 1).padStart(2)}. 첫 소리 ${r.first}ms, 본답 ${r.main}ms, 가장 긴 침묵 ${r.silence}ms, 맞장구 뒤 공백 ${r.gap ?? "-"}ms, 순서 ${r.kinds}`);
for (const [name, key] of [["첫 소리", "first"], ["본답 첫 소리", "main"], ["가장 긴 침묵", "silence"], ["맞장구 뒤 공백", "gap"]] as const) {
  const xs = rows.flatMap((r) => r[key] ?? []);
  console.log(`${name}: ${xs.length}회, 중앙값 ${median(xs)}ms, 최대 ${xs.length > 0 ? Math.max(...xs) : "-"}ms`);
}
