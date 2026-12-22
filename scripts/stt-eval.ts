// 합성 음성으로 STT를 평가한다. 소리는 파일로만 만든다.
//   node scripts/stt-eval.ts                정확도, 무음과 잡음, 첫 인식 시간 5회. 결과를 daemon/testkit/stt/results.md에 저장
//   Whisper와 설치된 앱의 Apple 인식기를 함께 쓴다. 정확도는 주 결과로 매기고, 둘 중 하나라도 맞은 비율을 따로 적는다.
//   옵션: --server <whisper-server 경로>  --voice "Reed (한국어(한국))"  --rate 190  --only new  --out <파일>
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { DEFAULTS, loadConfig } from "../daemon/src/config.ts";
import { createStt } from "../daemon/src/stt/index.ts";
import type { Stt } from "../daemon/src/stt/index.ts";
import { bare } from "../daemon/src/stt/normalize.ts";
import { encodeWav } from "../daemon/src/stt/wav.ts";
import { buildPrompt } from "../daemon/src/stt/whisper.ts";
import { startApp } from "../daemon/testkit/stt/app.ts";
import { breath, melody, newDir, noise, say } from "../daemon/testkit/stt/tools.ts";

const ROOT = resolve(import.meta.dirname, "..");
const { values: opt } = parseArgs({
  options: {
    voice: { type: "string", default: "Yuna" },
    rate: { type: "string", default: "190" },
    only: { type: "string" },
    server: { type: "string" },
    out: { type: "string", default: join(ROOT, "daemon/testkit/stt/results.md") },
  },
});

const GROUPS: Record<string, string> = {
  base: "기존 12문장(spikes)", review: "기존 12문장(1회차 평가)", dev: "1차 새 문장(프롬프트 확정 뒤 작성, 이후 설정 선택에 씀)",
  new: "새 문장(모든 설정 확정 뒤 작성)",
};
const rows = readFileSync(join(ROOT, "daemon/testkit/stt/sentences.tsv"), "utf8")
  .split("\n")
  .filter((l) => l !== "" && !l.startsWith("#"))
  .map((l) => l.split("\t") as [string, string, string, string, string])
  .map(([id, group, spoken, written, must]) => ({ id, group, spoken, written, must }))
  .filter((r) => opt.only === undefined || r.group === opt.only);

function missing(text: string, must: string): string[] {
  const got = bare(text);
  if (must.startsWith("=")) return got === bare(must) ? [] : [must.slice(1)];
  return must.split(" & ").filter((part) => !part.split(",").some((alt) => got.includes(bare(alt))));
}

const median = (xs: number[]): number => xs.toSorted((a, b) => a - b)[Math.floor(xs.length / 2)] ?? NaN;
const seconds = (ms: number): string => (ms / 1000).toFixed(2);

const dir = newDir("eval");
// 사용자의 설정을 읽거나 만들지 않는다. 기본 설정으로 잰다.
const config = loadConfig({ env: { ORCA_VOICE_CONFIG: join(dir, "config.json") } });
if (opt.server !== undefined) config.stt.whisper.server = resolve(opt.server);
const signal = new AbortController().signal;
let current: Stt;
let sentAt = 0;
let apple: { text: string; ms: number } | undefined; // 마지막 요청의 답. alt가 없는 경우도 적으려고 따로 본다.
const app = startApp(dir, (m) => {
  apple = { text: m.ok ? (m.text ?? "") : `(${m.error ?? "실패"})`, ms: performance.now() - sentAt };
  current.handle(m);
});
const open = (): Stt =>
  (current = createStt({
    config: config.stt,
    log: (l) => console.error(l),
    send: (m) => {
      sentAt = performance.now();
      apple = undefined;
      app.send(m);
    },
  }));
const command = { mode: "command" as const, terms: DEFAULTS.stt.terms, signal };
const show = (r: Awaited<ReturnType<Stt["transcribe"]>>): string => (r.ok ? r.text : `(${r.reason})`);

await Promise.all(rows.map((r) => say(r.spoken, join(dir, `${r.id}.wav`), opt.voice, Number(opt.rate))));

// ---- 모델을 내린 상태에서의 첫 인식 ----
const cold: { prepare: number; first: number; second: number }[] = [];
for (let i = 0; i < 5; i++) {
  const stt = open();
  const wav = join(dir, `${rows[i % rows.length]!.id}.wav`);
  const t0 = performance.now();
  await stt.prepare();
  const t1 = performance.now();
  const r = await stt.transcribe(wav, command);
  const t2 = performance.now();
  if (!r.ok) throw new Error(`첫 인식 실패: ${JSON.stringify(r)}`);
  await stt.transcribe(wav, command);
  cold.push({ prepare: t1 - t0, first: t2 - t0, second: performance.now() - t2 });
  await stt.dispose();
}

// ---- 정확도 ----
const stt = open();
await stt.prepare();
type Done = { row: (typeof rows)[number]; text: string; ms: number; lost: string[]; alt: string | undefined; altOk: boolean; appleMs: number };
const done: Done[] = [];
for (const row of rows) {
  const r = await stt.transcribe(join(dir, `${row.id}.wav`), command);
  const alt = r.ok ? r.alt?.text : undefined;
  done.push({
    row, text: show(r), ms: r.ok ? r.ms : NaN, lost: missing(show(r), row.must),
    alt, altOk: alt !== undefined && missing(alt, row.must).length === 0, appleMs: apple?.ms ?? NaN,
  });
}

// ---- 말이 없는 소리 ----
const quiet: [string, Int16Array][] = [
  ["무음 2초", new Int16Array(32_000)],
  ...(["white", "brown"] as const).flatMap((k) =>
    [0.02, 0.1, 0.3].map((rms): [string, Int16Array] => [`${k} 잡음 2초, RMS ${rms}`, noise(k, rms, 2)])),
  ["커졌다 작아지는 갈색 잡음 3초", breath()],
  ["멜로디 4초", melody()],
];
const silent: string[] = [];
for (const [i, [name, samples]] of quiet.entries()) {
  const wav = join(dir, `quiet-${i}.wav`);
  writeFileSync(wav, encodeWav(samples));
  silent.push(`| ${name} | ${show(await stt.transcribe(wav, command))} |`);
}
await stt.dispose();
await app.close();

const count = (xs: Done[], right = (d: Done): boolean => d.lost.length === 0): string => {
  const ok = xs.filter(right).length;
  return `${ok}/${xs.length} (${((ok / xs.length) * 100).toFixed(1)}%)`;
};
const inGroup = (...gs: string[]): Done[] => done.filter((d) => gs.includes(d.row.group));
const summary = [
  ...Object.entries(GROUPS).filter(([g]) => inGroup(g).length > 0).map(([g, name]) => `| ${name} | ${count(inGroup(g))} |`),
  ...(opt.only === undefined ? [`| 기존 24문장 | ${count(inGroup("base", "review"))} |`] : []),
  `| **전체 (주 결과)** | **${count(done)}** |`,
  `| 주 결과나 Apple의 글 중 하나라도 맞음 | ${count(done, (d) => d.lost.length === 0 || d.altOk)} |`,
];
const wrong = done.filter((d) => d.lost.length > 0);
const lines = [
  "# STT 평가 결과", "",
  `${new Date().toISOString()}, 엔진 ${stt.id}, 목소리 ${opt.voice}, 속도 ${opt.rate}. \`node scripts/stt-eval.ts\`가 만든 파일이다.`, "",
  "합성 음성의 결과이며 실제 발화의 정확도가 아니다. 판정은 `sentences.tsv`의 조각이 모두 있는지로 한다.", "",
  `용어 프롬프트: ${buildPrompt(DEFAULTS.stt.terms)}`, "",
  "| 묶음 | 뜻과 대상이 맞음 |", "|---|---|", ...summary, "",
  `문장당 인식 시간: 중앙값 ${seconds(median(done.map((d) => d.ms)))}초, 최대 ${seconds(Math.max(...done.map((d) => d.ms)))}초. Apple이 답한 시간: 중앙값 ${seconds(median(done.map((d) => d.appleMs)))}초, 최대 ${seconds(Math.max(...done.map((d) => d.appleMs)))}초. Apple의 글이 달라 함께 준 문장 ${done.filter((d) => d.alt !== undefined).length}개.`, "",
  "## 틀린 문장", "",
  ...(wrong.length === 0 ? ["없음"] : ["| 번호 | 묶음 | 말한 것 | 결과 | 빠진 조각 | Apple의 글 |", "|---|---|---|---|---|---|",
    ...wrong.map((d) => `| ${d.row.id} | ${d.row.group} | ${d.row.spoken} | ${d.text} | ${d.lost.join(" / ")} | ${d.altOk ? "맞음: " : ""}${d.alt ?? "없음"} |`)]), "",
  "## 모델을 내린 상태에서의 첫 인식 (초)", "",
  "| 회 | prepare 완료 | prepare부터 첫 인식까지 | 이어서 두 번째 인식 |", "|---|---|---|---|",
  ...cold.map((c, i) => `| ${i + 1} | ${seconds(c.prepare)} | ${seconds(c.first)} | ${seconds(c.second)} |`), "",
  "## 말이 없는 소리", "", "| 소리 | 결과 |", "|---|---|", ...silent, "",
  "## 전체 문장", "", "| 번호 | 판정 | 바른 표기 | 결과 | Apple의 글(다를 때) | 초 |", "|---|---|---|---|---|---|",
  ...done.map((d) => `| ${d.row.id} | ${d.lost.length === 0 ? "맞음" : "틀림"} | ${d.row.written} | ${d.text} | ${d.alt ?? ""} | ${seconds(d.ms)} |`), "",
];
writeFileSync(opt.out, lines.join("\n"));
console.log(lines.join("\n"));
console.log(`저장: ${opt.out}\n음성: ${dir}`);
