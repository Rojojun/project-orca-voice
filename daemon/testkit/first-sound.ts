// talk-real.ts의 결과(--out)에 든 본답의 첫 문장을 실제 Qwen으로 합성해, 첫 소리 조각까지의 시간을 잰다. 소리는 내지 않는다.
//   node testkit/first-sound.ts <결과.json>
// 본답의 첫 소리 = 첫 문장이 완성된 때 + 첫 조각을 만드는 시간. 받아쓰기와 재생 시작의 시간은 들지 않는다.
// 모델은 다른 세션과 나눠 쓴다. dev/tts.lock을 잡고 돌린다.
import { readFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";
import { loadConfig } from "../src/config.ts";
import { QwenEngine } from "../src/speech/qwen.ts";
import { speakable } from "../src/speech/speakable.ts";
import type { TtsResult } from "../src/speech/types.ts";
import type { Result } from "./talk-real.ts";
import { newDir } from "./stt/tools.ts";

const results = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as Result[];
const dir = newDir("first-sound");
const { qwen } = loadConfig({ env: { ORCA_VOICE_CONFIG: `${dir}/config.json` } });
const engine = new QwenEngine({ dir, voices: qwen.voices, python: qwen.python, model: qwen.model, voice: "jackson", log: (l) => console.error(l) });
await engine.prepare();
// 첫 합성은 적재 시간을 품으므로 버린다.
for (let i = 0; i < 2; i++) await engine.synthesize("준비하고 있습니다.", AbortSignal.timeout(60_000), true);

type Row = { arm: string; text: number; synth: number };
const rows: Row[] = [];
// 전과 뒤를 번갈아 만들어 부하의 변화가 한쪽에 몰리지 않게 한다.
for (const r of results) {
  const t = r.turns.at(-1)!;
  const first = t.voice.slice(t.voice.findLastIndex((v) => /^<\w+>$/.test(v)) + 1)[0];
  if (first === undefined || t.answerMs === null) continue;
  const at = performance.now();
  const made = await engine.synthesize(speakable(first), AbortSignal.timeout(30_000), true);
  if (made.ok) rows.push({ arm: r.arm, text: t.answerMs, synth: Math.round(performance.now() - at) });
  let m: TtsResult | null = made;
  while (m?.ok && m.next) m = await m.next; // 다음 문장과 겹치지 않게 끝까지 만든다.
  await sleep(50);
}
await engine.dispose();
const median = (l: number[]): number => l.sort((a, b) => a - b)[l.length >> 1] ?? 0;
for (const arm of new Set(rows.map((r) => r.arm))) {
  const x = rows.filter((r) => r.arm === arm);
  console.log(`${arm}: ${x.length}개, 본답의 첫 문장 ${median(x.map((r) => r.text))}ms + 첫 조각 ${median(x.map((r) => r.synth))}ms(최대 ${Math.max(...x.map((r) => r.synth))}) → 첫 소리 중앙값 ${median(x.map((r) => r.text + r.synth))}ms`);
}
process.exit(0);
