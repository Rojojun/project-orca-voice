// STT 시험과 평가가 함께 쓰는 도구. 소리는 파일로만 만들고 재생하지 않는다.
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { RATE } from "../../src/stt/wav.ts";

/** 시험 폴더. 지우지 않고 남긴다. */
export const newDir = (name: string): string => mkdtempSync(join(tmpdir(), `orca-voice-${name}-`));

export async function say(text: string, out: string, voice = "Yuna", rate = 190): Promise<void> {
  await promisify(execFile)("/usr/bin/say", ["-v", voice, "-r", String(rate), "-o", out, "--data-format=LEI16@16000", text]);
}

/** 정해진 씨앗의 난수로 만든 잡음. brown은 바람 소리처럼 낮은 소리가 크다. */
export function noise(kind: "white" | "brown", rms: number, seconds: number): Int16Array {
  let seed = 7;
  const next = (): number => ((seed = (seed * 48271) % 2147483647) / 2147483647) * 2 - 1;
  const xs = new Float64Array(RATE * seconds);
  let low = 0;
  for (let i = 0; i < xs.length; i++) xs[i] = kind === "white" ? next() : (low = low * 0.98 + next());
  const now = Math.sqrt(xs.reduce((s, x) => s + x * x, 0) / xs.length);
  return Int16Array.from(xs, (x) => Math.max(-32768, Math.min(32767, Math.round((x / now) * rms * 32767))));
}

/** 숨소리처럼 커졌다 작아지는 낮은 소음. Whisper가 "-댕이, 워커 세 개."로 적던 소리다(reviews/020-r1.md 6절). */
export function breath(seconds = 3): Int16Array {
  return noise("brown", 0.05, seconds).map((v, i) => Math.max(-32768, Math.min(32767, v * (0.1 + Math.sin((0.7 * Math.PI * i) / RATE) ** 2))));
}

/** 말이 없는 멜로디. 한 음이 0.3초씩 울리고 사라진다. */
export function melody(seconds = 4): Int16Array {
  const notes = [262, 330, 392, 523, 440, 349, 294, 392];
  const step = RATE * 0.3;
  return Int16Array.from({ length: RATE * seconds }, (_, i) => {
    const f = notes[Math.floor(i / step) % notes.length]!;
    const t = (i % step) / RATE;
    const wave = Math.sin(2 * Math.PI * f * t) + 0.4 * Math.sin(4 * Math.PI * f * t);
    return wave * Math.min(1, t * 100) * Math.exp(-5 * t) * 8000;
  });
}

/** 앞뒤의 조용한 부분(최대값의 3% 미만)을 바짝 자른다. */
export function trim(samples: Int16Array): Int16Array {
  const floor = samples.reduce((m, x) => Math.max(m, Math.abs(x)), 0) * 0.03;
  const loud = (x: number): boolean => Math.abs(x) >= floor;
  return samples.slice(samples.findIndex(loud), samples.findLastIndex(loud) + 1);
}

export type Process = { pid: number; parent: number; command: string };

export function processes(): Process[] {
  return execFileSync("/bin/ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8", maxBuffer: 1 << 26 })
    .split("\n")
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
    .filter((m) => m !== null)
    .map((m) => ({ pid: Number(m[1]), parent: Number(m[2]), command: m[3]! }));
}
