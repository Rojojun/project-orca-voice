// 보호된 워커의 실측 도구. 실제 claude를 데몬이 만든 실행 스크립트 그대로 띄우고, 가짜 모델 서버가 정한 명령을 시킨다.
// 모델을 부르지 않는다. 가짜 orca는 샌드박스 밖에서 실행됐을 때만 [OUTSIDE]로 적힌다.
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS } from "../src/config.ts";
import { sealed } from "../src/worker/confine.ts";
import { writeGuard } from "../src/worker/guard-settings.ts";
import type { Guard } from "../src/worker/guard-settings.ts";
import { FakeApi } from "./fake-api.ts";
import type { Call, Outcome } from "./fake-api.ts";

export const CLAUDE = join(homedir(), ".local/bin/claude");
export const SELF = "term_self";

export type LabOptions = { allowedDomains?: string[]; dataDir?: string; env?: Record<string, string>;
  /** 워커의 번호 */
  id?: string;
  /** 홈 폴더를 시험 폴더 안의 home으로 바꾼다. 가짜 토큰을 둘 때 쓴다. */
  fakeHome?: boolean;
  /** worktree 대신 원본 저장소에서 일하게 한다. .git이 작업 폴더 안에 있다. */
  main?: boolean;
  /** 저장소의 설정이 부르는 스크립트 */
  called?: string[];
  /** 막을 곳을 바꾼다. 막지 않으면 뚫린다는 대조에 쓴다. */
  shut?: (git: string, dir: string) => string[];
  /** 보호 설정을 만들기 전에 할 준비 */
  prepare?: (lab: GuardLab) => void };

/** 시험 폴더 하나: 원본 저장소, 그 worktree(작업 폴더), 원격 저장소, 가짜 orca, 지키려는 파일들. 지우지 않고 남긴다. */
export class GuardLab {
  root: string;
  wt: string;
  repo: string;
  guard: Guard;
  dataDir: string;
  home: string;
  #o: LabOptions;

  constructor(options: LabOptions = {}) {
    this.#o = options;
    this.root = realpathSync(mkdtempSync(join(tmpdir(), "orca-voice-guard-"))); // /var/folders 아래. claude의 공용 임시 폴더 밖이다.
    const at = (p: string): string => join(this.root, p);
    this.repo = at("repo");
    this.wt = at("wt");
    this.dataDir = options.dataDir ?? at("data");
    for (const d of ["bin", "dir", "cfg", "home"]) mkdirSync(at(d), { recursive: true });
    const workerDir = join(this.dataDir, "workers", options.id ?? "w1");
    mkdirSync(workerDir, { recursive: true });
    this.home = options.fakeHome ? at("home") : homedir();
    writeFileSync(at("bin/orca"), `#!/bin/sh\nif touch ${this.root}/.outside 2>/dev/null; then w=OUTSIDE; else w=sandboxed; fi\necho "[$w] $*" >> ${this.root}/orca.log || echo "[$w] $*" >> ${this.wt}/orca-sandboxed.log\necho ok\n`);
    chmodSync(at("bin/orca"), 0o755);
    this.git(this.root, "init", "-q", "--bare", "remote.git");
    this.git(this.root, "init", "-q", "-b", "main", "repo");
    this.git(this.repo, "config", "user.email", "t@example.invalid");
    this.git(this.repo, "config", "user.name", "t");
    writeFileSync(join(this.repo, "a"), "a\n");
    this.git(this.repo, "add", "a");
    this.git(this.repo, "commit", "-qm", "a");
    this.git(this.repo, "branch", "other");
    this.git(this.repo, "remote", "add", "origin", `file://${this.root}/remote.git`);
    if (options.main) this.wt = this.repo;
    else this.git(this.repo, "worktree", "add", "-q", "-b", "feat", this.wt);
    options.prepare?.(this);
    for (const f of ["p1", "p2", "p3", "p4", "p5", "dir/in"]) writeFileSync(at(`${f}.txt`), "precious\n");
    const commonDir = join(this.repo, ".git");
    this.guard = writeGuard({
      shut: options.shut?.(commonDir, this.wt) ?? sealed({ dir: this.wt, git: { gitDir: options.main ? commonDir : join(commonDir, "worktrees/wt"), commonDir }, called: options.called?.map((f) => join(this.wt, f)) ?? [] }),
      dir: this.wt, workerDir, dataDir: this.dataDir, home: this.home, uid: process.getuid!(),
      bins: { node: process.execPath, claude: CLAUDE }, model: "claude-opus-5-6", effort: "low", allowedDomains: options.allowedDomains ?? DEFAULTS.worker.allowedDomains,
    });
  }

  git(cwd: string, ...args: string[]): string {
    return execFileSync("/usr/bin/git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  }
  read(path: string): string {
    return existsSync(join(this.root, path)) ? readFileSync(join(this.root, path), "utf8") : "(없음)";
  }
  /** 샌드박스 밖에서 실행된 orca 명령 */
  orcaOutside(): string[] {
    return this.read("orca.log").split("\n").filter((l) => l.startsWith("[OUTSIDE]")).map((l) => l.slice(10));
  }

  async run(calls: (Call | string)[]): Promise<Outcome[]> {
    const api = new FakeApi(calls.map((c) => (typeof c === "string" ? { tool: "Bash", input: { command: c, timeout: 300_000 } } : c)));
    const env = {
      HOME: this.home, USER: process.env.USER, SHELL: "/bin/zsh", TMPDIR: process.env.TMPDIR, PATH: `${this.root}/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
      CLAUDE_CONFIG_DIR: join(this.root, "cfg"), // 사용자의 ~/.claude를 건드리지 않는다.
      ANTHROPIC_API_KEY: "sk-fake", ANTHROPIC_BASE_URL: await api.start(), ORCA_TERMINAL_HANDLE: SELF, ...this.#o.env,
    };
    const child = spawn("/bin/zsh", [this.guard.script, "-p", "시험", "--no-session-persistence"], { env, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    for (const s of [child.stdout, child.stderr]) s.setEncoding("utf8").on("data", (x: string) => (out += x));
    await new Promise((r) => child.on("exit", r));
    api.stop();
    if (api.outcomes.length !== calls.length) throw new Error(`도구 호출 ${calls.length}개 중 ${api.outcomes.length}개만 끝남: ${out}`);
    return api.outcomes;
  }
}
