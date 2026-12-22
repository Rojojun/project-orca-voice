// 데몬이 부르는 모든 git(설계 8절 2겹). 데몬은 샌드박스 밖에서 돌므로, 워커가 고친 파일을 git이 실행하면 보호가 무너진다.
// 그래서 훅을 끄고, git 폴더를 워커를 띄우기 전에 적어 둔 것으로 고정하고, 부르기 전마다 설정 파일이 어디서 오는지 확인한다.
import { realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { GIT_SAFE } from "./classify.ts";
import type { Mine, SafeClass } from "./classify.ts";
import type { Runner } from "./run.ts";

export type GitPlace = { gitDir: string; commonDir: string; top: string };
export type GitReply = { ok: true; out: string } | { ok: false; why: string; /** 제시간에 끝나지 않았다. */ slow?: boolean };

const SLOW_MS = 120_000;

/** 그 폴더의 저장소. 저장소가 아니면 null */
export async function findRepo(runner: Runner, own: Mine, dir: string): Promise<GitPlace | null> {
  const r = await runner.run("git", ["-C", dir, "rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--show-toplevel"], "read", { own });
  const [gitDir, commonDir, top] = r.ok && r.code === 0 ? r.stdout.trimEnd().split("\n") : [];
  return gitDir && commonDir && top ? { gitDir, commonDir, top } : null;
}

export class Git {
  #runner: Runner;
  #own: () => Mine;
  #place: GitPlace;
  /** 워커가 쓸 수 있는 폴더 */
  #open: string[];

  constructor(runner: Runner, own: () => Mine, place: GitPlace, writable: string[]) {
    this.#runner = runner;
    this.#own = own;
    this.#place = place;
    this.#open = writable.map(real);
  }

  /** within은 git을 가둘 샌드박스의 규칙 파일이다. */
  async run(args: string[], upTo: SafeClass = "read", within?: string): Promise<GitReply> {
    const bad = await this.#tainted();
    return bad === null ? this.#call(args, upTo, within) : { ok: false, why: bad };
  }

  /** 워커가 고칠 수 있는 파일에서 온 설정이 있으면 그 이유. 설정에는 실행할 명령을 적을 수 있다. */
  async #tainted(): Promise<string | null> {
    const r = await this.#call(["config", "--list", "--show-origin", "--includes", "-z"], "read");
    if (!r.ok) return r.why;
    const { gitDir, commonDir } = this.#place;
    const own = [join(commonDir, "config"), join(gitDir, "config.worktree")].map(real); // 이 둘은 샌드박스가 쓰기를 막는다.
    // "출처 NUL 키 줄바꿈 값 NUL"이 되풀이된다.
    const origins = new Set(r.out.split("\0").filter((_, i) => i % 2 === 0 && _ !== ""));
    for (const o of origins) {
      if (!o.startsWith("file:")) continue; // 데몬이 준 -c 옵션
      const path = real(resolve(gitDir, o.slice(5)));
      if (own.includes(path)) continue;
      if (this.#open.some((d) => path === d || path.startsWith(d + sep))) return "저장소의 git 설정이 워커가 고칠 수 있는 파일을 불러오고 있어 git을 실행하지 않았다.";
    }
    return null;
  }

  async #call(args: string[], upTo: SafeClass, within?: string): Promise<GitReply> {
    const r = await this.#runner.run("git", [`--git-dir=${this.#place.gitDir}`, ...GIT_SAFE, ...args], upTo, { own: this.#own(), timeoutMs: SLOW_MS, within });
    if (r.ok && r.code === 0) return { ok: true, out: r.stdout };
    return { ok: false, why: `git ${args[0]}이 실패했다.`, slow: !r.ok && r.reason === "timeout" };
  }
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}
