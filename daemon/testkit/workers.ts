// 워커를 다루는 코드의 시험 도구. orca는 가짜이고 git, cp, ps, 보호 설정 만들기는 진짜다.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { DEFAULTS } from "../src/config.ts";
import { Runner } from "../src/policy/run.ts";
import { Workers } from "../src/worker/index.ts";
import type { WorkersOptions } from "../src/worker/index.ts";
import type { SpeechControl, SpeechNow } from "../src/tools/index.ts";
import { FAKE_ORCA, FakeOrca, replies, spaceId } from "./orca.ts";
import type { FakeWorld, Replies } from "./orca.ts";
import { newDir } from "./stt/tools.ts";

export const DESK = "term_desk";
export const WORKER = "term_worker";

/** 일하는 워커가 하나도 없는 도구 묶음. 워커를 쓰지 않는 시험에 넣는다. */
export function noWorkers(runner: Runner, dir: string): Workers {
  return new Workers({ runner, dataDir: dir, home: homedir(), bins: { node: process.execPath, claude: "/x" }, worker: DEFAULTS.worker, log: () => {}, notify: () => {} });
}

export function git(cwd: string, ...args: string[]): string {
  return execFileSync("/usr/bin/git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

/** 커밋 하나와 브랜치 other가 있는 저장소. origin은 옆 폴더의 빈 저장소다. */
export function newRepo(root: string, name = "repo"): string {
  const dir = join(root, name);
  git(root, "init", "-q", "--bare", `${name}.git`);
  git(root, "init", "-q", "-b", "main", name);
  git(dir, "config", "user.email", "t@example.invalid");
  git(dir, "config", "user.name", "t");
  mkdirSync(join(dir, "src"));
  for (const [f, body] of [["a.txt", "a\n"], ["src/b.txt", "b\n"], ["src/c.txt", "c\n"], [".gitignore", "node_modules\n"]] as const) writeFileSync(join(dir, f), body);
  git(dir, "add", ".");
  git(dir, "commit", "-qm", "처음");
  git(dir, "branch", "other");
  git(dir, "remote", "add", "origin", `file://${root}/${name}.git`);
  return dir;
}

/** 워커를 띄우고 다루는 명령에 대한 가짜 답. mail은 다음 check가 돌려줄 편지다. */
export function workerReplies(world: FakeWorld, o: { name?: string; mail?: unknown[]; n?: number } = {}): Replies {
  const n = o.n ?? 1;
  return {
    ...replies(world),
    "terminal create": { result: { terminal: { handle: WORKER } } },
    ...Object.fromEntries((world.spaces ?? []).map((s) => [`terminal create --worktree id:${spaceId(s.path)} --title orca-voice`, { result: { terminal: { handle: DESK } } }])),
    "terminal show": { result: { terminal: { connected: true } } },
    "terminal wait": { result: { wait: { satisfied: true } } },
    "terminal close": { result: {} },
    "orchestration run-create": { result: { runId: "run_1" } },
    "orchestration worker-start": { result: { dispatchId: `ctx_${n}`, taskId: `task_${n}`, runId: "run_1", state: "ready" } },
    "orchestration check": { result: { messages: o.mail ?? [] }, delayMs: 30 },
    "orchestration send": { result: { messageId: "msg_x" } },
    "orchestration reply": { result: { messageId: "msg_x" } },
    "orchestration worker-stop": { result: {} },
  };
}

export const mail = (type: string, body: string, more: Record<string, unknown> = {}, n = 1): Record<string, unknown> => ({
  id: `msg_${type}_${Math.random().toString(36).slice(2)}`, type, from: type === "question" ? `ctx_${n}` : WORKER, body, payload: { taskId: `task_${n}`, dispatchId: `ctx_${n}`, outcome: "succeeded" }, ...more,
});

export class WorkerRig {
  root = realpathSync(newDir("worker"));
  repo = newRepo(this.root);
  data = join(this.root, "data");
  world: FakeWorld = { spaces: [{ name: "가게", path: this.repo, active: true }] };
  orca = new FakeOrca(this.root, workerReplies(this.world));
  notices: string[] = [];
  metrics: string[] = [];
  logs: string[] = [];
  runner: Runner;
  workers: Workers;
  #t: TestContext;

  constructor(t: TestContext, options: Partial<WorkersOptions> = {}) {
    this.#t = t;
    this.runner = new Runner({ bins: { orca: FAKE_ORCA, git: "/usr/bin/git", gh: "/x", curl: "/x" }, cwd: this.root, env: { ...process.env, ...this.orca.env }, log: (l) => this.logs.push(l) });
    this.workers = this.open(options);
    t.after(() => {
      this.workers.dispose();
      this.runner.dispose();
    });
  }

  /** 데몬을 다시 띄운 것처럼 같은 기록으로 새로 연다. */
  open(options: Partial<WorkersOptions> = {}): Workers {
    mkdirSync(this.data, { recursive: true });
    return new Workers({
      runner: this.runner, dataDir: this.data, home: homedir(), bins: { node: process.execPath, claude: "/x/claude" }, worker: DEFAULTS.worker, patienceMs: 20_000, sweepMs: 60_000, waitMs: 200,
      log: (l) => this.logs.push(l), notify: (s) => this.notices.push(s), metric: (what, more) => this.metrics.push(more?.count === undefined ? what : `${what} ${more.count}`), ...options,
    });
  }

  get place() {
    return { id: spaceId(this.repo), name: "가게", path: this.repo, active: true };
  }
  /** 띄우고, 그 워커의 claude인 것처럼 보이는 프로세스를 붙인다. */
  async start(o: Partial<Parameters<Workers["start"]>[0]> = {}): Promise<{ ok: boolean; text: string; end: () => Promise<void> }> {
    const r = await this.workers.start({ place: this.place, task: "a.txt를 고쳐 줘.", name: "글 고치기", fresh: false, ...o });
    return { ...r, end: r.ok ? this.pretend() : async () => {} };
  }
  pretend(): () => Promise<void> {
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)", "x", "--settings", this.worker().settings, "--x"], { stdio: "ignore" });
    this.#t.after(() => child.kill());
    return async () => {
      child.kill();
      await new Promise((r) => (child.exitCode !== null || child.signalCode !== null ? r(null) : child.once("exit", r)));
    };
  }
  worker() {
    return this.workers.find(WORKER)!;
  }
  gets(...messages: unknown[]): void {
    this.orca.answer(workerReplies(this.world, { mail: messages }));
  }
  async until(ok: () => boolean, what: string): Promise<void> {
    for (const end = performance.now() + 15_000; !ok(); await sleep(10)) if (performance.now() > end) throw new Error(`오지 않음: ${what}\n${this.notices.join("\n")}\n${this.logs.join("\n")}`);
  }
  async told(part: string): Promise<string> {
    await this.until(() => this.notices.some((s) => s.includes(part)), part);
    return this.notices.find((s) => s.includes(part))!;
  }
  /** 실행된 명령 가운데 그 말로 시작하는 것 */
  ran(prefix: string): string[] {
    return this.orca.calls().map((a) => a.join(" ")).filter((l) => l.startsWith(prefix));
  }
  /** --body-file이나 --spec-file로 보낸 글 */
  sent(prefix: string): string {
    const file = / --(?:body|spec)-file (\S+)/.exec(this.ran(prefix).at(-1) ?? "")?.[1];
    return file !== undefined && existsSync(file) ? readFileSync(file, "utf8") : "";
  }
}

/** 목소리와 빠르기를 기억만 하는 대역 */
export function fakeSpeech(at: Partial<SpeechNow> = {}): SpeechControl & { did: string[] } {
  const now: SpeechNow = {
    voices: [{ id: "jackson", name: "잭슨" }, { id: "friendly_m", name: "친근한 남성" }, { id: "calm_m", name: "차분한 남성" }, { id: "calm_f", name: "차분한 여성" }, { id: "bright_f", name: "밝은 여성" }, { id: "sohee", name: "Sohee" }],
    voice: "jackson", rate: 1.15, normal: 1.15, min: 0.8, max: 1.6, ...at,
  };
  const did: string[] = [];
  return {
    did,
    now: () => ({ ...now }),
    setVoice: (id) => void did.push(`목소리 ${(now.voice = id)}`),
    setRate: (rate) => void did.push(`빠르기 ${(now.rate = rate)}`),
  };
}
