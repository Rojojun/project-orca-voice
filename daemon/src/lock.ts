// 데몬은 한 번에 하나만 돈다(D3). 프로세스 번호는 다시 쓰이므로 시작 시각까지 견준다.
import { execFileSync } from "node:child_process";
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** 잠그면 푸는 함수를, 이미 다른 데몬이 돌고 있으면 null을 돌려준다. */
export function acquireLock(dataDir: string): (() => void) | null {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = join(dataDir, "daemon.lock");
  const mine = `${process.pid} ${startedAt(process.pid)}`;
  const draft = `${file}.${process.pid}`;
  writeFileSync(draft, mine, { mode: 0o600 });
  for (let i = 0; i < 2; i++) {
    try {
      linkSync(draft, file); // 내용이 다 적힌 채로 한 번에 생긴다.
      unlinkSync(draft);
      return () => {
        if (read(file) === mine) unlinkSync(file);
      };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
    }
    const held = read(file);
    const pid = Number(held.split(" ")[0]);
    if (pid > 0 && held === `${pid} ${startedAt(pid)}`) break;
    unlinkSync(file); // 비정상으로 끝난 데몬이 남긴 것이다.
  }
  unlinkSync(draft);
  return null;
}

function read(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

/** 프로세스가 시작한 시각. 없는 프로세스면 빈 문자열 */
function startedAt(pid: number): string {
  try {
    return execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { LC_ALL: "C" } }).trim();
  } catch {
    return "";
  }
}
