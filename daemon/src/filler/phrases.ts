// 미리 만들어 두는 말. 어떤 말 뒤에 나와도 어색하지 않고, 약속으로 들리지 않아야 한다(D12, D14, D17).
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { SAY } from "../machine.ts";
import { SCREEN_SAY } from "../speech/output.ts";

/** think: 부탁이나 물음을 받고 생각하는 느낌. listen: 이야기를 듣는 느낌 */
export type Mood = "think" | "listen";

/** 짧은 소리만 낸다. 무엇을 할지는 본답이 말한다(proposals/002-channels.md 6절). 말투는 proposals/003-tone.md를 따른다. */
export const CUES: Record<Mood, string[]> = {
  think: ["음, 음.", "으음.", "음음.", "흠, 음.", "흐음.", "어, 음.", "아, 음.", "네, 음.", "음, 네.", "흠, 네.", "흠, 그렇군요."],
  listen: [
    "네.", "네, 네.", "아 네.", "아, 네.", "오, 네.", "아하.", "그렇군요.", "아 그렇군요.", "그러셨군요.", "아 그러셨군요.",
    "그런 일이군요.", "그 이야기군요.", "그 말씀이군요.",
  ],
};

/** 스몰톡이 준비되지 않았을 때 하는 말. 무엇을 하는지 모르므로 진행 중이라는 사실만 말한다. */
export const WAITING = [
  "말씀하신 내용을 살펴보고 있습니다.", "지금 생각을 정리하는 중입니다.", "아직 살펴보고 있습니다.", "조금 더 생각해 보는 중입니다.",
];
/** 고민이나 생각을 들었을 때. 일을 시작한 것으로 들릴 말이 없다(D30). */
export const THINKING = ["지금 생각을 정리하는 중입니다.", "조금 더 생각해 보는 중입니다."];
/** 파일을 읽는 도구를 쓰는 중일 때 */
export const WORKING = ["지금 파일을 보고 있습니다.", "아직 파일을 살펴보는 중입니다."];
/** 그 밖의 도구(Orca, 워커)를 쓰는 중일 때. 무엇을 하는지에 상관없이 사실인 말만 둔다. */
export const BUSY = ["지금 진행하는 중입니다.", "아직 진행하고 있습니다."];
/** 화면에 보일 글을 쓰는 중일 때. 화면 이야기는 더해진 뒤에만 한다. */
export const WRITING = ["글로 정리하는 중입니다.", "아직 글로 정리하고 있습니다."];
/** 그림을 만드는 중일 때. 보여 주겠다는 약속은 하지 않는다(002-channels 6절). */
export const DRAWING = ["그림을 그리고 있습니다.", "아직 그림을 그리는 중입니다."];
export const LONG = "오래 걸리는군요. 끝나면 바로 말씀드리겠습니다.";

export const FILLERS = [...CUES.think, ...CUES.listen, ...WAITING, ...WORKING, ...BUSY, ...WRITING, ...DRAWING, LONG];
/** 자주 나오는 아주 짧은 답. 모델은 짧은 말의 높이가 들쭉날쭉해서, 높이가 맞는 것을 골라 둔다. */
const SHORT = ["네, 그렇습니다.", "네, 맞습니다.", "네, 알겠습니다.", "네, 말씀하세요.", "아니요, 아닙니다.", "아직 아닙니다.", "다 됐습니다.", "고맙습니다."];
export const ALL = [...FILLERS, ...Object.values(SAY), ...Object.values(SCREEN_SAY), ...SHORT];
const CUE_TEXTS = new Set([...CUES.think, ...CUES.listen]);
/** 맞장구로 쓰기에 알맞은 길이(ms). 벗어나면 저장하지 않는다. */
const CUE_MS = [440, 1_360] as const; // 기본 빠르기 1.15배로 틀었을 때 D12의 0.4~1.2초(가장자리의 오차를 둔다)

/** 진행음. 말이 아니라 합성하지 않고 계산해서 만든다. 대기열에는 이 이름으로 들어간다. */
export const PULSE = "·";
const TONE = { rate: 24_000, ms: 120, hz: 392, peak: 0.07 };

/** 낮고 짧고 작은 소리. 들었다는 신호음(620Hz)과 구별되고, 되풀이해 들어도 튀지 않게 부드럽게 시작해 사라진다. */
function tone(): Buffer {
  const { rate, ms, hz, peak } = TONE;
  const n = Math.round((rate * ms) / 1000);
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0, "latin1");
  b.writeUInt32LE(36 + n * 2, 4);
  b.write("WAVEfmt ", 8, "latin1");
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24);
  b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36, "latin1");
  b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const shape = Math.min(1, t / 0.012) * Math.exp(-t / 0.03) * Math.min(1, (n - i) / (rate * 0.01));
    b.writeInt16LE(Math.round(Math.sin(2 * Math.PI * hz * t) * shape * peak * 32_767), 44 + i * 2);
  }
  return b;
}

/** 저장한 소리의 폴더. 앞의 폴더부터 찾고, 새로 만든 것은 마지막 폴더에 둔다. */
export class PhraseStore {
  #dirs: string[];
  #found = new Map<string, string>();
  #pulse: string | undefined;

  constructor(dirs: string[]) {
    this.#dirs = dirs;
    this.use(dirs);
  }

  /** 목소리가 바뀌면 그 목소리의 폴더로 바꾼다. */
  use(dirs: string[]): void {
    this.#dirs = dirs;
    this.#found.clear();
    this.#pulse = undefined;
    for (const dir of dirs) {
      let files: string[];
      try {
        files = readdirSync(dir);
      } catch {
        continue; // 아직 없는 폴더
      }
      for (const t of ALL) if (!this.#found.has(t) && files.includes(fileName(t))) this.#found.set(t, join(dir, fileName(t)));
    }
  }

  get(text: string): string | undefined {
    if (text === PULSE) return (this.#pulse ??= this.#makePulse());
    return this.#found.get(text);
  }

  #makePulse(): string {
    const dir = this.#dirs.at(-1)!;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, "pulse.wav");
    writeFileSync(file, tone(), { mode: 0o600 });
    return file;
  }

  missing(): string[] {
    return ALL.filter((t) => !this.#found.has(t));
  }

  /** 합성한 조각들을 하나로 이어 저장한다. 알맞지 않으면 false */
  save(text: string, parts: Buffer[]): boolean {
    const wav = tidy(parts);
    if (wav === null) return false;
    const ms = ((wav.length - 44) / 2 / wav.readUInt32LE(24)) * 1000;
    if (CUE_TEXTS.has(text) && (ms < CUE_MS[0] || ms > CUE_MS[1])) return false;
    const dir = this.#dirs.at(-1)!;
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = join(dir, fileName(text));
    writeFileSync(file, wav, { mode: 0o600 });
    this.#found.set(text, file);
    return true;
  }
}

export function fileName(text: string): string {
  return `${createHash("sha256").update(text).digest("hex").slice(0, 16)}.wav`;
}

/** 16비트 모노 WAV 조각을 잇고 앞의 무음을 잘라 낸다. 뒤에는 60ms를 남긴다. */
function tidy(parts: Buffer[]): Buffer | null {
  const first = parts[0];
  if (!first) return null;
  const pcm = Buffer.concat(parts.map((p) => p.subarray(44)));
  const rate = first.readUInt32LE(24);
  const n = pcm.length >> 1;
  let peak = 0;
  for (let i = 0; i < n; i++) peak = Math.max(peak, Math.abs(pcm.readInt16LE(i * 2)));
  if (peak < 500) return null; // 소리가 없다.
  const loud = (i: number): boolean => Math.abs(pcm.readInt16LE(i * 2)) > peak * 0.03;
  let a = 0;
  while (a < n && !loud(a)) a++;
  let b = n - 1;
  while (b > a && !loud(b)) b--;
  a = Math.max(0, a - Math.round(rate * 0.005));
  b = Math.min(n, b + Math.round(rate * 0.06));
  const head = Buffer.from(first.subarray(0, 44));
  head.writeUInt32LE(36 + (b - a) * 2, 4);
  head.writeUInt32LE((b - a) * 2, 40);
  return Buffer.concat([head, pcm.subarray(a * 2, b * 2)]);
}

/** 최근에 쓴 것을 피해 고른다. */
export class Picker {
  #recent: string[] = [];
  #random: () => number;

  constructor(random: () => number = Math.random) {
    this.#random = random;
  }

  pick(from: string[]): string | undefined {
    const fresh = from.filter((t) => !this.#recent.includes(t));
    const pool = fresh.length > 0 ? fresh : from.filter((t) => t !== this.#recent.at(-1));
    const text = pool[Math.floor(this.#random() * pool.length)] ?? from[0];
    if (text !== undefined) this.#recent = [...this.#recent, text].slice(-6);
    return text;
  }
}

/** WAV 파일을 읽는다(시험용으로도 쓴다). */
export const readParts = (files: string[]): Buffer[] => files.map((f) => readFileSync(f));
