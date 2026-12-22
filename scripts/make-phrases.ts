// 저장할 말(맞장구와 스몰톡 문구)을 목소리마다 미리 만들어 vendor/phrases/<목소리>에 둔다. 앱을 띄우는 데 꼭 필요하지는 않다.
// 없으면 데몬이 쉬는 동안 데이터 폴더에 만든다.
//   node scripts/make-phrases.ts [목소리 id …]     --redo면 이미 있어도 다시 만든다
// 같은 말도 씨앗에 따라 길이와 높이가 달라진다. 씨앗을 바꿔 가며, 길이가 맞는 것 중 기준 음성의 높이에 가장 가까운 것을 고른다.
import { mkdtempSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { loadConfig } from "../daemon/src/config.ts";
import { ALL, PhraseStore } from "../daemon/src/filler/phrases.ts";
import { LineReader } from "../daemon/src/protocol.ts";
import { ModelLock } from "../daemon/src/speech/model-lock.ts";
import { QwenEngine } from "../daemon/src/speech/qwen.ts";
import { pitch, semitones } from "../daemon/testkit/pitch.ts";

/** 이만큼(반음) 가까우면 더 만들지 않는다. */
const CLOSE = 1;
const SEEDS = 8;

const ROOT = resolve(import.meta.dirname, "..");
const dir = mkdtempSync(join(tmpdir(), "orca-voice-phrases-"));
const { qwen } = loadConfig({ env: { ORCA_VOICE_CONFIG: join(dir, "config.json") } });
const args = process.argv.slice(2);
const redo = args.includes("--redo");
const only = args.filter((a) => !a.startsWith("--"));
const engine = new QwenEngine({ dir, voices: qwen.voices }); // 목소리 이름과 폴더를 정하는 데만 쓴다. 모델은 아래에서 직접 띄운다.
const voices = engine.voices.map((v) => v.id).filter((id) => only.length === 0 || only.includes(id));

// 합성 모델은 한 번에 하나만 올린다(SoT A10).
const lock = new ModelLock(qwen.lock);
if (!lock.take()) {
  console.error(`다른 프로그램이 합성 모델을 쓰고 있습니다. 끝난 뒤에 다시 하세요: ${qwen.lock}`);
  process.exit(1);
}
process.on("exit", () => lock.release());

const child = spawn(qwen.python, ["-I", "-B", join(ROOT, "daemon/src/speech/qwen_worker.py"), qwen.model, qwen.voices, voices[0]!], { stdio: ["pipe", "pipe", "ignore"] });
type Reply = { t: string; id?: number; wav?: string };
const waiting = new Map<number, { wavs: string[]; done: (wavs: string[] | null) => void }>();
const ready = Promise.withResolvers<void>();
const reader = new LineReader();
child.stdout.setEncoding("utf8").on("data", (s: string) => {
  for (const m of reader.push(s).map((l) => JSON.parse(l) as Reply)) {
    if (m.t === "ready") ready.resolve();
    const job = waiting.get(m.id ?? -1);
    if (m.t === "part") job?.wavs.push(m.wav!);
    else if (job) job.done(m.t === "done" ? job.wavs : null);
  }
});
child.on("exit", (c) => ready.reject(new Error(`합성 프로세스가 끝남: ${c}`)));
await ready.promise;

let seq = 0;
const make = (text: string, voice: string, seed: number): Promise<string[] | null> => {
  const id = ++seq;
  return new Promise((done) => {
    waiting.set(id, { wavs: [], done });
    child.stdin.write(JSON.stringify({ t: "say", id, text, voice, seed, dir, max: 30 + text.length * 5, min: 1, whole: true }) + "\n");
  });
};
for (const voice of voices) {
  engine.setVoice(voice);
  const store = new PhraseStore([join(ROOT, "vendor/phrases", engine.voiceKey)]);
  const ref = pitch([readFileSync(join(dirname(qwen.voices), engine.voices.find((v) => v.id === voice)!.ref))])!;
  const failed: string[] = [];
  const off: number[] = [];
  for (const text of redo ? ALL : store.missing()) {
    let best = Infinity;
    for (let seed = 7; seed < 7 + SEEDS && best > CLOSE; seed++) {
      const wavs = (await make(text, voice, seed))?.map((w) => readFileSync(w));
      const hz = wavs && wavs.length > 0 ? pitch(wavs) : null;
      if (hz === null || Math.abs(semitones(hz, ref)) >= best) continue;
      if (store.save(text, wavs!)) best = Math.abs(semitones(hz, ref));
    }
    if (best === Infinity) failed.push(text);
    else off.push(best);
  }
  console.log(`${voice}: ${ALL.length - store.missing().length}/${ALL.length}개${failed.length > 0 ? `, 만들지 못함: ${failed.join(" ")}` : ""}, 기준 높이에서 벗어난 정도 최대 ${Math.max(0, ...off).toFixed(1)}반음 (${engine.voiceKey})`);
}
child.stdin.end();
process.exit(0);
