// 재생 중인 WAV를 끊기 좋은 곳(말 사이의 조용한 곳)을 찾는다. 데몬이 만든 16비트 모노 WAV만 다룬다.
import { readFileSync } from "node:fs";

const HOP_MS = 10;

/**
 * 이어서 재생하는 파일들을 시작한 지 elapsedMs가 지났을 때, 앞으로 withinMs 안에서 가장 조용한 곳까지 남은 시간.
 * 그 안에 파일이 끝나면 null(끝까지 둔다). 파일을 읽지 못하면 0(바로 멈춘다).
 */
export function quietPoint(wavs: string | string[], elapsedMs: number, withinMs: number): number | null {
  const parts: Buffer[] = [];
  let rate = 0;
  try {
    for (const wav of [wavs].flat()) {
      const file = readFileSync(wav);
      const at = file.indexOf("data", 12, "latin1") + 8;
      if (at < 44) return 0;
      rate = file.readUInt32LE(24);
      parts.push(file.subarray(at));
    }
  } catch {
    return 0;
  }
  if (rate === 0) return 0;
  const bytes = Buffer.concat(parts);
  const data = 0;
  const hop = Math.round((rate * HOP_MS) / 1000);
  const total = Math.floor((bytes.length - data) / 2 / hop);
  const from = Math.max(0, Math.floor(elapsedMs / HOP_MS));
  const to = from + Math.floor(withinMs / HOP_MS);
  if (to >= total) return null;
  const level = (i: number): number => {
    let sum = 0;
    for (let k = 0; k < hop; k++) sum += bytes.readInt16LE(data + (i * hop + k) * 2) ** 2;
    return Math.sqrt(sum / hop);
  };
  // 30ms씩 묶어 본다. 자음 하나의 짧은 틈보다 낱말 사이를 고르기 위해서다. 비슷하면 뒤쪽을 고른다.
  let best = from;
  let bestLevel = Infinity;
  for (let i = from; i + 2 < to; i++) {
    const v = level(i) + level(i + 1) + level(i + 2);
    if (v <= bestLevel * 1.05) {
      best = i + 1;
      bestLevel = Math.min(v, bestLevel);
    }
  }
  return (best - from) * HOP_MS;
}
