// 앞 데몬이 강제로 죽으며 남긴 임시 녹음을 치운다. 데몬의 잠금을 얻은 뒤에만 부른다.
import { readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";

/** 이어 붙인 녹음. 데이터 폴더의 잠금을 우리가 쥐고 있으므로 주인이 없다. 합성한 소리(qwen-*.wav)는 그 엔진이 치운다. */
const JOINED = /^joined-\d+-\w+\.wav$/;
/** Apple에 준 녹음. 데이터 폴더가 다른 데몬도 같은 곳에 두므로 오래된 것만 지운다. */
const APPLE = /^orca-voice-apple-[0-9a-f-]{36}\.wav$/;
const OLD_MS = 600_000;

export function sweepLeftovers(o: { dataDir: string; tempDir: string; now: number; log: (line: string) => void }): number {
  const sweep = (dir: string, name: RegExp, olderThan: number): number => {
    let names: string[];
    try {
      names = readdirSync(dir).filter((f) => name.test(f));
    } catch {
      return 0; // 아직 없는 폴더
    }
    let n = 0;
    for (const f of names) {
      try {
        const at = statSync(join(dir, f)).mtimeMs;
        if (o.now - at < olderThan) continue;
        unlinkSync(join(dir, f));
        n++;
      } catch (e) {
        o.log(`남은 녹음을 지우지 못함: ${f}: ${(e as Error).message}`);
      }
    }
    return n;
  };
  const n = sweep(join(o.dataDir, "tmp"), JOINED, 0) + sweep(o.tempDir, APPLE, OLD_MS);
  if (n > 0) o.log(`앞서 남은 녹음 ${n}개를 지웠습니다`);
  return n;
}
