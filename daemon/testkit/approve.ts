// 승인받은 일의 시험 도구. orca, gh, curl은 가짜이고 git은 기록을 남기는 진짜다. 원격은 옆 폴더의 빈 저장소다.
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { Actions } from "../src/policy/actions.ts";
import type { AskedBy, Outcome, Proposal, Request } from "../src/policy/actions.ts";
import { Runner } from "../src/policy/run.ts";
import type { OrcaTarget } from "../src/tools/orca.ts";
import { Workers } from "../src/worker/index.ts";
import { DEFAULTS } from "../src/config.ts";
import { FakeOrca, spaceId } from "./orca.ts";
import type { FakeWorld, Replies } from "./orca.ts";
import { newDir } from "./stt/tools.ts";
import { git, newRepo, workerReplies } from "./workers.ts";

export const REAL_GIT = resolve(import.meta.dirname, "real-git.sh");
const fake = (name: string): string => resolve(import.meta.dirname, "../test/fakes", name);

export const commit = (dir: string, file: string, body = file): string => {
  writeFileSync(join(dir, file), body);
  git(dir, "add", file);
  git(dir, "commit", "-qm", `${file} 더함`);
  return git(dir, "rev-parse", "HEAD");
};

/** 돌면 표시를 남기는 스크립트 */
export function trap(path: string, mark: string): void {
  writeFileSync(path, `#!/bin/sh\necho "$0" >> "${mark}"\nexit 0\n`);
  chmodSync(path, 0o755);
}

export function gitCalls(file: string): { args: string[]; agent: boolean }[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter(Boolean).map((l) => {
    const [agent, ...args] = l.split("\x1f");
    return { agent: agent === "agent=yes", args };
  });
}

export class ActionRig {
  root = realpathSync(newDir("actions"));
  home = join(this.root, "home");
  data = join(this.root, "data");
  repo: string;
  remote: string;
  world: FakeWorld;
  orca: FakeOrca;
  notes: string[] = [];
  logs: string[] = [];
  runner: Runner;
  workers: Workers;
  actions: Actions;
  now = Date.now();
  /** 심어 둔 것이 돌면 여기에 적힌다. */
  mark = join(this.root, "돌았다");

  constructor(t: TestContext, extra: Replies = {}) {
    for (const d of [this.home, this.data]) mkdirSync(d);
    this.repo = newRepo(this.root, "blog");
    this.remote = join(this.root, "blog.git");
    git(this.repo, "push", "-q", "origin", "main");
    git(this.repo, "checkout", "-q", "-b", "feature-login");
    git(this.repo, "push", "-q", "-u", "origin", "feature-login");
    this.world = { spaces: [{ name: "가게", path: this.repo, active: true }] };
    this.orca = new FakeOrca(this.root);
    this.replies(extra);
    this.runner = new Runner({
      bins: { orca: fake("orca"), git: REAL_GIT, gh: fake("gh"), curl: fake("curl") }, cwd: this.data,
      env: { ...process.env, HOME: this.home, SSH_AUTH_SOCK: "/tmp/agent", ...this.orca.env, ORCA_VOICE_GIT_LOG: this.gitLog }, log: (l) => this.logs.push(l),
    });
    this.workers = new Workers({ runner: this.runner, dataDir: this.data, home: this.home, bins: { node: process.execPath, claude: "/x" }, worker: DEFAULTS.worker, log: (l) => this.logs.push(l), notify: () => {} });
    this.actions = this.open();
    t.after(() => {
      this.workers.dispose();
      this.runner.dispose();
    });
  }
  open(): Actions {
    return new Actions({ runner: this.runner, workers: this.workers, dataDir: this.data, log: (l) => this.logs.push(l), note: (s) => this.notes.push(s), now: () => this.now });
  }
  replies(extra: Replies): void {
    this.orca.answer({ ...workerReplies(this.world), "worktree rm": { result: {} }, "tab create": { result: {} }, ...extra });
  }
  get gitLog(): string {
    return join(this.root, "git.jsonl");
  }
  get place() {
    return { id: spaceId(this.repo), name: "가게", path: this.repo, active: true };
  }
  live(n = 0, name = "로그인 버그"): OrcaTarget {
    return { id: `term_agent${n}`, kind: "live", name, aka: [], place: "가게", state: "일하는 중", terminal: `term_agent${n}`, session: `orca_session_id:session-${n}` };
  }

  async ask(req: Request, from: AskedBy | null = null): Promise<Proposal> {
    const r = await this.actions.propose(req, from);
    if (!r.ok) throw new Error(`묻지 않음: ${r.why}\n${this.logs.join("\n")}`);
    return r.proposal;
  }
  async no(req: Request): Promise<string> {
    const r = await this.actions.propose(req, null);
    if (r.ok) throw new Error(`막지 않음: ${r.proposal.question}`);
    return r.why;
  }
  async approve(req: Request, from: AskedBy | null = null): Promise<Outcome> {
    return this.actions.execute((await this.ask(req, from)).actionId);
  }

  #lines(file: string): string[] {
    return existsSync(file) ? readFileSync(file, "utf8").split("\n").filter(Boolean) : [];
  }
  /** agent는 사용자의 ssh 키를 쓸 수 있게 했는지다. */
  gits(): { args: string[]; agent: boolean }[] {
    return gitCalls(this.gitLog);
  }
  /** 상태를 바꾸거나 밖으로 나가는 명령의 전부 */
  did(): string[] {
    const git = this.gits().filter((c) => c.args.includes("push") || (c.args.includes("update-ref") && c.args.includes("-d"))).map((c) => `git ${c.args.slice(9).join(" ")}`);
    const rest = this.#lines(join(this.root, "orca.jsonl")).map((l) => JSON.parse(l) as { cmd: string; args: string[] }).filter((c) => c.cmd !== "orca" ? c.args[1] !== "view" : /^(?:worktree rm|terminal (?:close|send)|tab create|orchestration send)/.test(c.args.join(" "))).map((c) => `${c.cmd} ${c.args.join(" ")}`);
    return [...git, ...rest];
  }
  at(ref: string, dir = this.remote): string | null {
    try {
      return git(dir, "rev-parse", "--verify", "-q", ref);
    } catch {
      return null;
    }
  }
  ranTrap(): boolean {
    return existsSync(this.mark);
  }
}
