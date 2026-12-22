// 합성 모델은 이 맥에서 한 번에 하나만 올린다(SoT A10). scripts/speak.sh와 같은 잠금을 같은 방법으로 지킨다:
// 폴더를 만들면 얻은 것이고, 옆의 .pid 파일에 주인의 프로세스 번호를 적는다. 주인이 죽었으면 누구나 푼다.
import { mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export class ModelLock {
  #dir: string;
  #owner: number | null = null;

  constructor(dir: string) {
    this.#dir = dir;
  }

  /** 얻으면 true. 기다리지 않는다. */
  take(): boolean {
    if (this.#owner !== null) return false; // 앞서 띄운 프로세스가 아직 끝나지 않았다.
    mkdirSync(dirname(this.#dir), { recursive: true });
    if (!this.#make() && !(this.#clearDead() && this.#make())) return false;
    this.give(process.pid);
    return true;
  }

  /** 주인을 모델을 올린 프로세스로 바꾼다. 데몬이 강제로 죽어도 그 프로세스가 끝나면 다음 프로그램이 풀 수 있다. */
  give(pid: number): void {
    writeFileSync(`${this.#dir}.pid`, `${pid}\n`);
    this.#owner = pid;
  }

  /** 우리 것일 때만 푼다. */
  release(): void {
    if (this.#owner === null) return;
    const mine = this.#read() === this.#owner;
    this.#owner = null;
    if (mine) this.#clear();
  }

  #make(): boolean {
    try {
      mkdirSync(this.#dir);
      return true;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw e;
    }
  }

  /** 주인이 죽은 잠금을 푼다. 주인을 모르는 잠금은 건드리지 않는다. */
  #clearDead(): boolean {
    const pid = this.#read();
    if (pid === null || isAlive(pid) || this.#read() !== pid) return false;
    return this.#clear();
  }

  #clear(): boolean {
    try {
      unlinkSync(`${this.#dir}.pid`);
      rmdirSync(this.#dir);
      return true;
    } catch {
      return false; // 다른 프로그램이 먼저 풀었다.
    }
  }

  #read(): number | null {
    try {
      const pid = Number(readFileSync(`${this.#dir}.pid`, "utf8").trim());
      return Number.isInteger(pid) && pid > 1 ? pid : null;
    } catch {
      return null;
    }
  }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === "EPERM";
  }
}
