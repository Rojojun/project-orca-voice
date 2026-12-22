// 외부 명령을 실행하는 단 하나의 함수(설계 8절 2겹). 분류를 지난 것만, 셸 없이, 인자 배열 그대로 실행한다.
// 예외는 데몬 자신이 도는 데 쓰는 넷뿐이고 인자가 고정되어 있다: claude(Agent SDK), whisper-server, Qwen 합성 프로세스, lock.ts의 ps.
import { execFile } from "node:child_process";
import { dirname, normalize } from "node:path";
import type { Approved } from "./approval.ts";
import { classify } from "./classify.ts";
import type { Decision, Mine, Program, SafeClass } from "./classify.ts";

export type RunnerOptions = {
  bins: Record<Exclude<Program, keyof typeof FIXED>, string> & { node?: string };
  /** 작업 폴더가 아닌 데몬 폴더. 저장소의 설정이 명령에 영향을 주지 않는다. */
  cwd: string;
  env: Record<string, string | undefined>;
  log: (line: string) => void;
};

export type RunResult =
  | { ok: true; code: number; stdout: string; stderr: string }
  /** 분류가 막았다. 실행하지 않았다. */
  | { ok: false; reason: "refused"; decision: Exclude<Decision, { do: "run" }> }
  /** 허용된 명령이지만 부른 쪽이 읽기만 하겠다고 했다. 실행하지 않았다. */
  | { ok: false; reason: "read_only" }
  | { ok: false; reason: "missing" | "timeout" | "failed"; detail: string };

/** 설정으로 바꿀 수 없는 것 */
const FIXED = { cp: "/bin/cp", ps: "/bin/ps", find: "/usr/bin/find", node: process.execPath } as const;
const SANDBOX = "/usr/bin/sandbox-exec";

export type RunMore = {
  /** 데몬이 만든 것. 주면 그것에만 하는 명령이 더 열린다. */
  own?: Mine;
  timeoutMs?: number;
  /** 사용자가 말로 승인한 바로 그 명령. 승인 대상만 열고, 막힌 명령은 이것으로도 열리지 않는다. */
  approved?: Approved;
  /** 명령을 가둘 sandbox-exec의 규칙 파일. 데몬의 폴더에 있어야 한다. */
  within?: string | undefined;
};

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 32 * 1024 * 1024;
/**
 * 넘겨주는 환경 변수. 나머지는 지운다. ORCA_ENVIRONMENT는 명령을 다른 서버로 보내고, ORCA_CLI_COMMAND는 다른 실행 파일로 바꾸며,
 * orca는 bash 스크립트라 BASH_ENV의 파일도 실행한다.
 */
const KEEP_ENV = /^(?:HOME|USER|LOGNAME|TMPDIR|LANG|ORCA_VOICE_\w+)$/;
/** 없는 커밋을 원격에서 가져오려고 설정에 적힌 명령을 부르거나, 암호를 묻느라 매달리지 않게 한다. */
const GIT_ENV = { GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0", GIT_OPTIONAL_LOCKS: "0" };
/** gh가 묻거나 화면을 열지 않게 한다. gh는 지금 폴더에서 git remote와 git config를 부른다(2.93.0에서 확인). 데몬 폴더의 위에서 저장소를 찾지 않게 한다. */
const GH_ENV = { GH_PROMPT_DISABLED: "1", GH_NO_UPDATE_NOTIFIER: "1", GH_PAGER: "cat" };
const SYSTEM_PATH = "/usr/bin:/bin:/usr/sbin:/sbin";

export class Runner {
  #o: RunnerOptions;
  #env: Record<string, string | undefined>;
  /** 승인한 push가 사용자의 ssh 키를 쓰려면 필요하다. 다른 명령에는 주지 않는다. */
  #agent: Record<string, string | undefined>;
  #closing = new AbortController();

  constructor(options: RunnerOptions) {
    this.#o = options;
    this.#env = { ...Object.fromEntries(Object.entries(options.env).filter(([k]) => KEEP_ENV.test(k))), PATH: SYSTEM_PATH, ...GIT_ENV, ...GH_ENV, GIT_CEILING_DIRECTORIES: dirname(options.cwd) };
    this.#agent = { SSH_AUTH_SOCK: options.env.SSH_AUTH_SOCK };
  }

  /** upTo가 "read"면 상태를 바꾸는 명령은 허용된 것이라도 실행하지 않는다. 던지지 않는다. */
  async run(program: Program, args: readonly string[], upTo: SafeClass, more: RunMore = {}): Promise<RunResult> {
    const argv = Array.isArray(args) ? [...args] : []; // 검사한 뒤에 바뀌지 않게 한다.
    const decision = classify(program, argv, more.own);
    const approved = decision.do === "approve" && upTo === "change" && (more.approved?.take(program, argv) ?? false);
    if (approved) this.#o.log(`승인받은 명령을 실행: ${decision.command}`);
    else if (decision.do !== "run") {
      const why = decision.do === "approve" ? `승인이 필요함(${decision.class})` : decision.why;
      this.#o.log(`명령을 막음: ${decision.command}: ${why}`);
      return { ok: false, reason: "refused", decision };
    } else if (upTo === "read" && decision.class !== "read") {
      this.#o.log(`명령을 막음: ${decision.command}: 읽기 명령이 아님`);
      return { ok: false, reason: "read_only" };
    }
    const { within } = more;
    if (within === undefined ? decision.do === "run" && decision.confined : !(more.own && within.startsWith(`${more.own.store}/`) && within === normalize(within))) {
      this.#o.log(`명령을 막음: ${decision.command}: 샌드박스 규칙이 없거나 데몬의 것이 아님`);
      return { ok: false, reason: "failed", detail: "unconfined" };
    }
    const bin = { ...FIXED, ...this.#o.bins, cp: FIXED.cp, ps: FIXED.ps, find: FIXED.find }[program];
    return new Promise((resolve) => {
      execFile(
        within === undefined ? bin : SANDBOX,
        within === undefined ? argv : ["-f", within, bin, ...argv],
        {
          cwd: this.#o.cwd, env: approved && program === "git" ? { ...this.#env, ...this.#agent } : this.#env, shell: false, encoding: "utf8",
          timeout: more.timeoutMs ?? TIMEOUT_MS, killSignal: "SIGKILL", maxBuffer: MAX_BYTES, signal: this.#closing.signal,
        },
        (e, stdout, stderr) => {
          if (!e) return resolve({ ok: true, code: 0, stdout, stderr });
          if (typeof e.code === "number") return resolve({ ok: true, code: e.code, stdout, stderr });
          const code = (e.code as string | null | undefined) ?? undefined; // 시간이 넘어 끝낸 것이면 null이다.
          const reason = code === "ENOENT" || code === "EACCES" ? "missing" : e.killed && code === undefined ? "timeout" : "failed";
          resolve({ ok: false, reason, detail: code ?? e.message.slice(0, 200) });
        },
      ).stdin?.end(); // 입력을 기다리는 명령이 매달리지 않게 한다.
    });
  }

  /** 도는 명령을 끝낸다. 그 뒤에 부르는 명령도 실행하지 않는다. */
  dispose(): void {
    this.#closing.abort();
  }
}
