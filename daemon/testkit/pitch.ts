// 목소리의 높이를 잰다. 저장할 문구를 고를 때만 쓴다.
/** 16비트 모노 WAV의 목소리 높이(Hz) 중앙값. 목소리가 없으면 null */
export function pitch(wavs: Buffer[]): number | null {
  const pcm = Buffer.concat(wavs.map((w) => w.subarray(44)));
  const sr = wavs[0]?.readUInt32LE(24) ?? 24_000;
  const x = Float64Array.from({ length: pcm.length >> 1 }, (_, i) => pcm.readInt16LE(i * 2) / 32768);
  const win = Math.round(sr * 0.04);
  const hop = win >> 2;
  const [lo, hi] = [Math.floor(sr / 350), Math.floor(sr / 65)];
  const frames: { at: number; rms: number }[] = [];
  for (let at = 0; at + win + hi < x.length; at += hop) {
    let e = 0;
    for (let i = at; i < at + win; i++) e += x[i]! ** 2;
    frames.push({ at, rms: Math.sqrt(e / win) });
  }
  const loud = frames.map((f) => f.rms).toSorted((a, b) => a - b)[Math.floor(frames.length * 0.95)] ?? 0;
  const found: number[] = [];
  for (const { at, rms } of frames) {
    if (rms < loud * 0.15 || rms === 0) continue;
    // 정규화한 자기상관. 배음 아래를 고르지 않게, 거의 같은 높이면 짧은 주기를 택한다.
    const score = new Float64Array(hi + 1);
    let best = 0;
    for (let lag = lo; lag <= hi; lag++) {
      let [ab, bb] = [0, 0];
      for (let i = at; i < at + win; i += 2) {
        ab += x[i]! * x[i + lag]!;
        bb += x[i + lag]! ** 2;
      }
      score[lag] = ab / (Math.sqrt(bb * 2) * rms * Math.sqrt(win) + 1e-9) * 2;
      best = Math.max(best, score[lag]!);
    }
    if (best < 0.5) continue;
    let lag = lo;
    while (score[lag]! < best * 0.9) lag++;
    while (lag < hi && score[lag + 1]! > score[lag]!) lag++;
    found.push(sr / lag);
  }
  return found.length < 3 ? null : found.toSorted((a, b) => a - b)[found.length >> 1]!;
}

/** b에서 a까지 몇 반음인가 */
export const semitones = (a: number, b: number): number => 12 * Math.log2(a / b);
