// 16kHz 모노 16비트 WAV 읽기, 음량 재기, 이어 붙이기.
import { readFile, writeFile } from "node:fs/promises";

export const RATE = 16_000;
const WINDOW = 480; // 30ms. 앱의 peakRms(Recorder.swift)와 같은 구간이다.
/** 가장 큰 구간과 조용한 구간(아래 10%)의 비가 둘 다 이보다 작아야 일정한 소음이다. level은 소리의 크기, change는 이웃한 표본의 차이로 잰 비다. */
const STEADY = { level: 4, change: 1.4 };

export async function readWav(path: string): Promise<Int16Array> {
  const b = await readFile(path);
  if (b.length < 12 || b.toString("latin1", 0, 4) !== "RIFF" || b.toString("latin1", 8, 12) !== "WAVE") {
    throw new Error("WAV 파일이 아님");
  }
  let formatOk = false;
  for (let at = 12; at + 8 <= b.length; ) {
    const id = b.toString("latin1", at, at + 4);
    const size = b.readUInt32LE(at + 4);
    const body = at + 8;
    if (id === "fmt ") {
      if (size < 16 || body + 16 > b.length) throw new Error("fmt 조각이 잘림");
      const [channels, rate, bits] = [b.readUInt16LE(body + 2), b.readUInt32LE(body + 4), b.readUInt16LE(body + 14)];
      if (channels !== 1 || rate !== RATE || bits !== 16) {
        throw new Error(`16kHz 모노 16비트가 아님: ${rate}Hz ${channels}채널 ${bits}비트`);
      }
      formatOk = true;
    } else if (id === "data") {
      if (!formatOk) throw new Error("fmt 조각이 없음");
      const count = Math.floor(Math.min(size, b.length - body) / 2);
      const samples = new Int16Array(count);
      for (let i = 0; i < count; i++) samples[i] = b.readInt16LE(body + i * 2);
      return samples;
    }
    at = body + size + (size % 2);
  }
  throw new Error("data 조각이 없음");
}

function levels(samples: Int16Array, value: (i: number) => number): number[] {
  const out: number[] = [];
  for (let from = 0; from < samples.length; from += WINDOW) {
    const to = Math.min(from + WINDOW, samples.length);
    let sum = 0;
    for (let i = from; i < to; i++) sum += value(i) ** 2;
    out.push(Math.sqrt(sum / (to - from)) / 32768);
  }
  return out;
}

export type Loudness = { peakRms: number; steady: boolean };

/**
 * steady: 말소리 없이 일정한 소음뿐인지. 말은 음절마다 크기가 변하지만 바람 소리나 팬 소리는 거의 일정하다.
 * 낮은 소음은 구간마다 크기가 흔들려서 이웃한 표본의 차이로도 재어 낮은 소리를 줄인다.
 * 차이만 보면 "네"처럼 고른 짧은 말과 소음에 묻힌 작은 말도 일정해 보이므로 두 비를 모두 본다. 애매하면 말로 본다.
 */
export function measure(samples: Int16Array): Loudness {
  const peakRms = Math.max(0, ...levels(samples, (i) => samples[i]!));
  const whole = samples.subarray(0, samples.length - (samples.length % WINDOW));
  const steady =
    spread(levels(whole, (i) => whole[i]!)) < STEADY.level &&
    spread(levels(whole, (i) => (i === 0 ? 0 : whole[i]! - whole[i - 1]!))) < STEADY.change;
  return { peakRms, steady };
}

/** 가장 큰 구간 ÷ 조용한 구간 */
function spread(xs: number[]): number {
  const sorted = xs.toSorted((a, b) => a - b);
  const quiet = sorted[Math.floor(sorted.length * 0.1)] ?? 0;
  return quiet > 0 ? sorted.at(-1)! / quiet : Infinity;
}

export function encodeWav(samples: Int16Array): Buffer<ArrayBuffer> {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write("RIFF", 0, "latin1");
  b.writeUInt32LE(b.length - 8, 4);
  b.write("WAVEfmt ", 8, "latin1");
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); // PCM
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(RATE, 24);
  b.writeUInt32LE(RATE * 2, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36, "latin1");
  b.writeUInt32LE(samples.length * 2, 40);
  samples.forEach((v, i) => b.writeInt16LE(v, 44 + i * 2));
  return b;
}

/** transcribe 효과의 wavs가 여러 개일 때 차례로 이어 out에 쓴다. 지우는 것은 부른 쪽의 일이다. */
export async function joinWavs(paths: string[], out: string): Promise<void> {
  const parts = await Promise.all(paths.map(readWav));
  const all = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    all.set(p, at);
    at += p.length;
  }
  await writeFile(out, encodeWav(all));
}
