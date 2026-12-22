// 보호된 워커를 띄우고, 지시와 답을 전하고, 소식을 받는다(설계 6절 "워커 생성", "워커의 완료, 질문, 실패 알리기").
// 여기서만 데몬이 만든 대상에 하는 명령(classify.ts의 Mine)을 쓴다. 음성 Claude가 부르는 orca_read에는 그 권한이 없다.
import { closeSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { Mine } from "../policy/classify.ts";
import { Git, findRepo } from "../policy/git.ts";
import type { GitPlace } from "../policy/git.ts";
import type { Runner } from "../policy/run.ts";
import { secretIn } from "../policy/secrets.ts";
import { Orca, isObject, rows, text } from "../tools/orca.ts";
import type { Json, Worktree } from "../tools/orca.ts";
import { asData, oneLine } from "../tools/untrusted.ts";
import { answer, brief, instruction } from "./brief.ts";
import { rootOf } from "./gradle-run.ts";
import { cacheOf, publishToken, quote, refuseDir, writeGuard } from "./guard-settings.ts";
import { sealed, survey } from "./confine.ts";
import type { Ground } from "./confine.ts";
import { countLost, describeLost, findLost, nothingLost, restore, takeSnapshot, without } from "./snapshot.ts";
import type { Lost, Snap } from "./snapshot.ts";

export type WorkerState = "working" | "done" | "failed" | "stopped" | "gone";

export type Worker = {
  /** 이 워커의 폴더 이름 */
  id: string;
  name: string;
  /** 작업 폴더의 실제 경로 */
  dir: string;
  place: string;
  terminal: string;
  settings: string;
  task: string;
  dispatch: string;
  state: WorkerState;
  /** 아직 답하지 않은 질문. 오래된 것부터 */
  questions: { id: string; text: string }[];
  git: GitPlace | null;
  snap: Snap;
  /** 알렸지만 아직 되돌리지 않은 것 */
  lost: { snap: Snap; what: Lost }[];
  /** 보낸 글의 수. 파일 이름에 쓴다. */
  notes: number;
};

export type WorkerEvent = "start" | "started" | "failed" | "done" | "question" | "escalation" | "gone" | "stopped" | "message" | "answer" | "lost" | "restored" | "ignored";

export type WorkersOptions = {
  runner: Runner;
  dataDir: string;
  home: string;
  bins: { node: string; claude: string };
  worker: { model: string; effort: string; allowedDomains: string[] };
  log: (line: string) => void;
  /** 음성 Claude에게 넣을 소식 */
  notify: (text: string) => void;
  /** 띄운 워커의 터미널 */
  onStarted?: (terminal: string) => void;
  metric?: (what: WorkerEvent, more?: { id?: string; ms?: number; count?: number }) => void;
  /** 이만큼 기다려도 뜨지 않으면 준비 중이라고 답하고 뒤에서 이어 간다. */
  patienceMs?: number;
  sweepMs?: number;
  waitMs?: number;
};

export type Said = { ok: boolean; text: string };

/** 끝낼 때 Orca의 답을 기다리는 한도 */
const LEAVE_MS = 1_500;
const KEEP_MS = 7 * 24 * 60 * 60_000;
/** 준비가 이보다 길었으면 시작했다고 알린다. */
const SLOW_MS = 20_000;
const no = (text: string): Said => ({ ok: false, text });

export class Workers {
  #o: Required<WorkersOptions>;
  #orca: Orca;
  #store: string;
  #desk: string | null = null;
  #run: string | null = null;
  #all: Worker[] = [];
  /** 지금 띄우는 중인 터미널, 명령, git 폴더. 기록에 오르기 전에도 명령을 쓸 수 있어야 한다. */
  #pending = { terminals: new Set<string>(), commands: new Set<string>(), gitDirs: new Set<string>() };
  #opening: Promise<string | null> | null = null;
  #heard = new Set<string>();
  /** 우리 워커의 것이 아닌 편지. 맡기는 명령이 끝나기 전에 온 첫 소식일 수 있어 잠깐 갖고 있는다. */
  #unclaimed: { id: string; m: Json }[] = [];
  #listening = false;
  #missing = new Map<string, number>();
  #sweeper: NodeJS.Timeout | undefined;
  #stopped = false;

  constructor(options: WorkersOptions) {
    this.#o = { onStarted: () => {}, metric: () => {}, patienceMs: 8_000, sweepMs: 10_000, waitMs: 50_000, ...options };
    this.#store = join(options.dataDir, "workers");
    mkdirSync(this.#store, { recursive: true, mode: 0o700 });
    this.#store = realpathSync(this.#store); // 보호 규칙은 실제 경로로 적어야 한다.
    this.#o.dataDir = dirname(this.#store);
    this.#orca = new Orca(options.runner, () => this.#mine());
    this.#load();
  }

  /** 앞서 띄운 워커가 있으면 소식을 이어서 받는다. 7일이 지난 사본은 지운다. */
  resume(): void {
    if (this.#active().length > 0) this.#listen();
    void this.#prune();
  }

  dispose(): void {
    this.#stopped = true;
    clearTimeout(this.#sweeper);
  }

  /** 앱을 끝낼 때. 일하는 워커가 없으면 로그 터미널을 닫는다. 있으면 그 보고가 이 터미널로 오므로 남겨 두고, 다음에 켤 때 이어 쓴다. */
  async leave(): Promise<void> {
    this.dispose();
    const desk = this.#desk;
    if (desk === null || this.#opening !== null || this.#pending.commands.size > 0 || this.#all.some((w) => w.state === "working")) return;
    const r = await this.#orca.call(["terminal", "close", "--terminal", desk, "--tab"], "change", { timeoutMs: LEAVE_MS });
    if (!r.ok) return; // 다음에 켤 때 이어 쓴다.
    this.#desk = this.#run = null;
    this.#save();
  }

  find(terminal: string | undefined): Worker | undefined {
    return terminal === undefined ? undefined : this.#all.findLast((w) => w.terminal === terminal);
  }
  /** 되돌릴 것이 남은 워커 */
  withLost(): Worker[] {
    return this.#all.filter((w) => w.lost.length > 0);
  }

  // ---- 승인받은 일(policy/actions.ts)이 쓰는 것 ----

  /** 워커가 쓸 수 있었던 모든 폴더. 끝난 워커가 남긴 것도 믿지 않는다. */
  openDirs(): string[] {
    return [...new Set(this.#all.map((w) => w.dir)), ...this.#shared()];
  }

  /** 그 폴더에서 일한 워커를 처음 띄우기 전에 적어 둔 저장소. 같은 폴더가 아니라 그 안이면 inside다. 일한 적이 없으면 undefined */
  gitOf(dir: string): { git: GitPlace | null; inside: boolean } | undefined {
    const same = this.#all.filter((w) => w.dir === dir);
    if (same.length > 0) return { git: same.some((w) => w.git === null) ? null : same[0]!.git, inside: false };
    const around = this.#all.filter((w) => dir.startsWith(`${w.dir}/`)).sort((a, b) => b.dir.length - a.dir.length)[0];
    return around && { git: around.git, inside: true };
  }

  /** 사용자의 말을 다른 세션에 보낼 때 보낸 곳이 되는 터미널 */
  async desk(): Promise<string | null> {
    const s = await this.#orca.snapshot();
    const at = s.ok ? s.worktrees.find((w) => w.active) ?? s.worktrees[0] : undefined;
    return at ? this.#openDesk(at) : null;
  }

  /** 승인을 물은 워커에게 결과를 답한다. 그사이 답했거나 꺼졌으면 false */
  async settle(terminal: string, question: string, said: string): Promise<boolean> {
    const w = this.find(terminal);
    if (!w?.questions.some((q) => q.id === question) || !(await this.#alive(w))) return false;
    const r = await this.#orca.call(["orchestration", "reply", "--id", question, "--from", this.#desk ?? "", "--body-file", this.#note(w, `${said}\n`)], "change");
    if (!r.ok) return false;
    w.questions = w.questions.filter((x) => x.id !== question);
    this.#save();
    this.#o.metric("answer", { id: w.id });
    if (w.questions[0]) this.#o.notify(`"${w.name}" 워커가 또 묻는다. 질문을 사용자에게 짧게 전하고 답을 기다린다. 스스로 답하지 않는다.\n${asData(w.questions[0].text)}`);
    return true;
  }

  /** 모든 워커가 함께 쓸 수 있는 폴더 */
  #shared(): string[] {
    const { dataDir } = this.#o;
    return [join(dataDir, "cache"), join(dataDir, "gradle"), `/private/tmp/ov-${process.getuid!()}`];
  }

  // ---- 띄우기 ----

  /** 오래 걸리면 뒤에서 이어 가고, 실패하면 소식으로 알린다. */
  async start(o: { place: Worktree; task: string; name: string; fresh: boolean; model?: string }): Promise<Said> {
    const secret = secretIn(`${o.name}\n${o.task}`);
    if (secret !== null) return leaked(secret);
    const startedAt = performance.now();
    this.#o.metric("start");
    let waiting = true;
    const work = this.#launch(o).catch((e: unknown) => {
      this.#o.log(`워커를 띄우다 오류: ${String(e)}`);
      return no("워커를 띄우다 문제가 생겼다.");
    }).then((r) => {
      const ms = Math.round(performance.now() - startedAt);
      this.#o.metric(r.ok ? "started" : "failed", { ms });
      if (waiting || this.#stopped) return r;
      if (!r.ok) this.#o.notify(`"${o.name}" 워커를 띄우지 못했다. ${r.text}`);
      else if (ms > SLOW_MS) this.#o.notify(`"${o.name}" 워커가 준비를 마치고 일을 시작했다. 준비에 ${Math.round(ms / 1000)}초가 걸렸다.`);
      return r;
    });
    const late = sleep(this.#o.patienceMs, null, { ref: false });
    const r = await Promise.race([work, late]);
    if (r !== null) return r;
    waiting = false;
    return { ok: true, text: `"${o.name}" 워커를 띄우는 중이다. 지워진 파일을 되돌리는 데 쓸 사본을 만들고 에이전트를 켜느라 시간이 걸린다. 띄우고 있고, 문제가 생기거나 일이 끝나면 알려 준다고 말한다. 아직 시작했다고 말하지 않는다.` };
  }

  async #launch(o: { place: Worktree; task: string; name: string; fresh: boolean; model?: string }): Promise<Said> {
    let at = o.place;
    const early = refuseDir(realpathSync(at.path), this.#o);
    if (early !== null) return no(early);
    if (o.fresh) {
      const made = await this.#newPlace(at, o.name);
      if (!("id" in made)) return no(made.why);
      at = made;
    }
    const left = o.fresh ? ` 새로 만든 작업 공간 "${at.name}"은 남아 있다.` : "";
    const dir = realpathSync(at.path);
    const bad = refuseDir(dir, this.#o);
    if (bad !== null) return no(bad + left);
    const token = publishToken(dir);
    if (token !== null) return no(`작업 폴더의 ${oneLine(token)}에 패키지를 게시할 수 있는 토큰이 그대로 적혀 있어 워커를 띄우지 않았다. 토큰을 홈 폴더의 설정으로 옮기거나 환경 변수의 이름으로 바꾸면 된다고 말한다. 값은 읽지 않는다.${left}`);
    const desk = await this.#openDesk(at);
    if (desk === null) return no(`Orca에 이 앱의 터미널을 만들지 못했다.${left}`);

    const id = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const workerDir = join(this.#store, id);
    const git = await findRepo(this.#o.runner, this.#mine(), dir);
    if (git) this.#pending.gitDirs.add(git.gitDir);
    const ground = this.#ground(git, dir);
    const seen = await survey(ground);
    if (!seen.ok) return no(seen.why + left);
    const shot = await takeSnapshot(ground, seen.found.nested, join(workerDir, "snap"));
    if (!shot.ok) return no(shot.why + left);

    const { bins, worker, home, dataDir } = this.#o;
    const guard = writeGuard({
      dir, asked: at.path, shut: sealed({ dir, git, called: seen.found.called }), workerDir, dataDir, home, uid: process.getuid!(), bins, model: o.model ?? worker.model, effort: worker.effort, allowedDomains: worker.allowedDomains,
    });
    // 훅이 고장 나면 워커가 보고하지 못한다. 띄우기 전에 한 번 돌려 본다.
    const check = await this.#o.runner.run("node", [guard.hook, "--self-test"], "read", { own: this.#mine() });
    if (!check.ok || check.stdout.trim() !== "ok") return no(`보호 장치가 제대로 돌지 않아 워커를 띄우지 않았다.${left}`);

    const command = `sh ${quote(guard.script)}`;
    this.#pending.commands.add(command);
    const opened = await this.#orca.call(["terminal", "create", "--worktree", `id:${at.id}`, "--title", title(o.name), "--command", command], "change");
    this.#pending.commands.delete(command);
    const terminal = opened.ok ? handleOf(opened.result) : undefined;
    if (terminal === undefined) return no(`워커의 터미널을 만들지 못했다. ${opened.ok ? "" : opened.why}${left}`);
    this.#pending.terminals.add(terminal);
    const giveUp = async (why: string): Promise<Said> => {
      await this.#orca.call(["terminal", "close", "--terminal", terminal, "--tab"], "change");
      this.#pending.terminals.delete(terminal);
      return no(why + left);
    };
    const idle = await this.#orca.call(["terminal", "wait", "--terminal", terminal, "--for", "tui-idle", "--timeout-ms", "45000"], "change", { timeoutMs: 50_000 });
    const wait = idle.ok && isObject(idle.result.wait) ? idle.result.wait : {};
    if (wait.satisfied !== true) {
      const screen = await this.#orca.call(["terminal", "read", "--terminal", terminal, "--limit", "30", "--screen"]);
      if (JSON.stringify(screen).includes("Trust this")) return giveUp("Claude가 이 폴더를 믿어도 되는지 묻고 있어 닫았다. 사용자가 그 폴더에서 claude를 한 번 직접 열어 믿는다고 답해야 한다.");
      return giveUp("에이전트가 제때 준비되지 않아 닫았다.");
    }
    const w: Worker = {
      id, name: o.name, dir, place: at.name, terminal, settings: guard.settings, task: "", dispatch: "", state: "working", questions: [], git, snap: shot.snap, lost: [], notes: 0,
    };
    const why = await this.#assign(w, brief(dir, o.task));
    if (why !== null) return giveUp(why);
    this.#all.push(w);
    this.#pending.terminals.delete(terminal);
    this.#save();
    this.#listen();
    this.#o.onStarted(terminal);
    void this.#claim();
    return { ok: true, text: `워커가 일을 시작했다. 이름은 "${o.name}", 작업 공간은 "${at.name}"이다. 끝나거나 물어볼 것이 생기면 알려 준다고 말한다.` };
  }

  /** 새 과제를 맡긴다. 실패하면 그 이유 */
  async #assign(w: Worker, spec: string): Promise<string | null> {
    const r = await this.#orca.call(["orchestration", "worker-start", "--terminal", w.terminal, "--from", this.#desk ?? "", "--spec-file", this.#note(w, spec), "--task-title", title(w.name), "--keep-open"], "change", { timeoutMs: 60_000 });
    const [task, dispatch] = r.ok ? [text(r.result.taskId), text(r.result.dispatchId)] : [];
    if (!r.ok || task === undefined || dispatch === undefined) return `에이전트에게 일을 맡기지 못했다. ${r.ok ? "" : r.why}`;
    Object.assign(w, { task, dispatch, state: "working", questions: [] });
    return null;
  }

  async #newPlace(from: Worktree, name: string): Promise<Worktree | { why: string }> {
    const [repo] = from.id.split("::");
    const slug = name.normalize("NFC").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 40) || "worker";
    const r = await this.#orca.call(["worktree", "create", "--repo", `id:${repo}`, "--name", slug, "--no-parent", "--setup", "skip"], "change", { timeoutMs: 120_000 });
    if (!r.ok) return { why: `새 작업 공간을 만들지 못했다. ${r.why} git 저장소가 아니면 새 작업 공간 없이 그 폴더에서 띄울 수 있다.` };
    const made = isObject(r.result.worktree) ? r.result.worktree : r.result;
    const [id, path] = [text(made.id) ?? text(made.worktreeId), text(made.path)];
    return id && path ? { id, path, name: oneLine(text(made.displayName) ?? basename(path)), active: false } : { why: "새 작업 공간을 만들었지만 어디에 생겼는지 알 수 없다." };
  }

  /** 코디네이터의 주소가 되는 터미널. 사용자는 여기서 대화 기록을 본다. 처음 쓸 때 만들고 다시 쓴다. */
  #openDesk(at: Worktree): Promise<string | null> {
    this.#opening ??= (async () => {
      if (this.#desk !== null && this.#run !== null) {
        const r = await this.#orca.call(["terminal", "show", "--terminal", this.#desk]);
        if (r.ok && isObject(r.result.terminal) && r.result.terminal.connected !== false) return this.#desk;
      }
      const log = join(this.#o.dataDir, "conversation.log");
      closeSync(openSync(log, "a", 0o600));
      const command = `tail -n 40 -F ${quote(log)}`;
      this.#pending.commands.add(command);
      const r = await this.#orca.call(["terminal", "create", "--worktree", `id:${at.id}`, "--title", "orca-voice", "--command", command], "change");
      this.#pending.commands.delete(command);
      const desk = r.ok ? handleOf(r.result) : undefined;
      if (desk === undefined) return null;
      this.#desk = desk;
      const run = await this.#orca.call(["orchestration", "run-create", "--from", desk, "--objective", "orca-voice"], "change");
      this.#run = run.ok ? (text(run.result.runId) ?? null) : null;
      this.#save();
      return this.#run === null ? null : desk;
    })().finally(() => (this.#opening = null));
    return this.#opening;
  }

  // ---- 지시, 답, 멈추기, 되돌리기 ----

  async message(w: Worker, said: string): Promise<Said> {
    const secret = secretIn(said);
    if (secret !== null) return leaked(secret);
    // 끝난 워커의 주소로 보내면 Orca가 보호되지 않은 새 에이전트를 띄울 수 있다. 우리가 띄운 것이 살아 있을 때만 보낸다.
    if (!(await this.#alive(w))) return no(`"${w.name}" 워커는 이미 꺼졌다. 전하지 않았다. 새 워커를 띄울지 묻는다.`);
    if (w.state === "working") {
      const r = await this.#orca.call(["orchestration", "send", "--from", this.#desk ?? "", "--to", `dispatch:${w.dispatch}`, "--subject", "추가 지시", "--body-file", this.#note(w, instruction(said))], "change");
      if (!r.ok) return no(`전하지 못했다. ${r.why}`);
      this.#o.metric("message", { id: w.id });
      return { ok: true, text: `"${w.name}" 워커에게 전했다.` };
    }
    const desk = await this.#deskFor(w);
    if (desk === null) return no("Orca에 이 앱의 터미널을 만들지 못해 전하지 않았다.");
    const ground = this.#ground(w.git, w.dir);
    const seen = await survey(ground);
    if (!seen.ok) return no(seen.why.replace("띄우지 않았다", "맡기지 않았다"));
    const shot = await takeSnapshot(ground, seen.found.nested, join(this.#store, w.id, `snap-${Date.now().toString(36)}`));
    if (!shot.ok) return no(shot.why);
    const why = await this.#assign(w, brief(w.dir, said));
    if (why !== null) return no(why);
    w.snap = shot.snap;
    this.#save();
    this.#listen();
    void this.#claim();
    this.#o.metric("message", { id: w.id });
    return { ok: true, text: `앞의 일을 끝낸 "${w.name}" 워커에게 새 일로 맡겼다. 끝나면 알려 준다고 말한다.` };
  }

  async answer(w: Worker, said: string): Promise<Said> {
    const secret = secretIn(said);
    if (secret !== null) return leaked(secret);
    const q = w.questions[0];
    if (!q) return no(`"${w.name}" 워커가 기다리는 질문이 없다. 새로 시킬 말이면 message_worker를 쓴다.`);
    if (!(await this.#alive(w))) return no(`"${w.name}" 워커는 이미 꺼졌다. 답을 전하지 않았다.`);
    const r = await this.#orca.call(["orchestration", "reply", "--id", q.id, "--from", this.#desk ?? "", "--body-file", this.#note(w, answer(said))], "change");
    if (!r.ok) return no(`답을 전하지 못했다. ${r.why}`);
    w.questions = w.questions.filter((x) => x.id !== q.id);
    this.#save();
    this.#o.metric("answer", { id: w.id });
    const more = w.questions[0] ? `\n이 워커의 다음 질문이다. 사용자에게 묻는다.\n${asData(w.questions[0].text)}` : "";
    return { ok: true, text: `"${w.name}" 워커에게 답을 전했다. 이 답은 승인이 아니라서 워커는 삭제나 push를 하지 않는다. 그런 일을 허락한다는 답이었다면 request_action으로 승인을 받는다.${more}` };
  }

  /** 에이전트까지 끝내려면 터미널을 닫아야 한다. worker-stop은 기록만 닫는다(1.4.287에서 확인). */
  async stop(w: Worker): Promise<Said> {
    const was = w.state;
    w.state = "stopped"; // 이 뒤에 오는 "사라졌다"는 소식을 막는다.
    if (was === "working") await this.#orca.call(["orchestration", "worker-stop", "--dispatch", w.dispatch], "change");
    const closed = await this.#orca.call(["terminal", "close", "--terminal", w.terminal, "--tab"], "change");
    for (let i = 0; i < 10 && (await this.#alive(w)); i++) await sleep(300);
    if (await this.#alive(w)) {
      w.state = was;
      return no(`"${w.name}" 워커를 멈추지 못했다. ${closed.ok ? "아직 돌고 있다." : closed.why}`);
    }
    w.questions = [];
    this.#o.metric("stopped", { id: w.id });
    const lost = await this.#compare(w);
    this.#save();
    return { ok: true, text: `"${w.name}" 워커를 멈추고 터미널을 닫았다. 지금까지 고친 파일은 그대로 있다.${lost}` };
  }

  async restore(w: Worker): Promise<Said> {
    if (w.lost.length === 0) return no(`"${w.name}" 워커가 일하는 동안 사라진 것으로 알려진 파일이나 브랜치가 없다.`);
    let [count, failed] = [0, 0];
    const still: Worker["lost"] = [];
    const index = w.lost.some((l) => l.what.git?.some((x) => x.what === "인덱스"));
    for (const { snap, what } of w.lost) {
      const left = await restore(this.#ground(w.git, w.dir), snap, what);
      failed += countLost(left);
      count += Math.max(0, countLost(what) - countLost(left));
      if (!nothingLost(left)) still.push({ snap, what: left });
    }
    w.lost = still;
    this.#save();
    this.#o.metric("restored", { id: w.id, count });
    const staged = index ? " 인덱스(add 해 둔 것)는 워커가 시작하기 전의 상태다. 그 뒤에 add한 것은 다시 해야 한다." : "";
    if (failed === 0) return { ok: true, text: `사라진 것 ${count}개를 모두 사본에서 되돌렸다.${staged}` };
    return { ok: count > 0, text: `${count}개를 되돌렸고 ${failed}개는 되돌리지 못했다. 그 자리에 다른 파일이 생겼거나 폴더가 바뀌었을 수 있다. 있는 것은 덮어쓰지 않는다.${staged}\n${asData(still.map((s) => describeLost(s.what)).join("\n"))}` };
  }

  // ---- 소식 ----

  #active(): Worker[] {
    return this.#all.filter((w) => w.state === "working");
  }

  /** 일하는 워커가 있는 동안 편지를 기다리고, 말없이 사라진 워커를 찾는다. */
  #listen(): void {
    if (this.#stopped) return;
    clearTimeout(this.#sweeper);
    this.#sweeper = setTimeout(() => void this.#sweep(), this.#o.sweepMs).unref();
    if (this.#listening) return;
    this.#listening = true;
    void (async () => {
      while (!this.#stopped && this.#active().length > 0) {
        const startedAt = performance.now();
        const got = await this.#receive(true);
        // 바로 돌아오는 실패(Orca가 꺼짐 등)로 헛돌지 않게 한다.
        if (!got && performance.now() - startedAt < 1_000) await sleep(Math.min(2_000, this.#o.sweepMs), null, { ref: false });
      }
      this.#listening = false;
      if (this.#active().length > 0) this.#listen();
    })();
  }

  /** 편지를 읽어 처리한다. 하나라도 있으면 true */
  async #receive(wait: boolean): Promise<boolean> {
    if (this.#desk === null) return false;
    const ms = this.#o.waitMs;
    const r = await this.#orca.call(["orchestration", "check", "--terminal", this.#desk, ...(wait ? ["--wait", "--timeout-ms", String(ms)] : [])], "change", { timeoutMs: ms + 10_000 });
    const mail = r.ok ? rows(r.result.messages) : [];
    for (const m of mail) {
      const id = text(m.id) ?? "";
      if (this.#heard.has(id)) continue;
      this.#heard.add(id);
      await this.#mail(id, m);
    }
    return mail.length > 0;
  }

  /** 보낸 곳, 과제, dispatch가 모두 우리 기록과 맞을 때만 그 워커의 소식이다. */
  async #mail(id: string, m: Json): Promise<void> {
    const p = isObject(m.payload) ? m.payload : {};
    const from = text(m.from);
    const w = this.#all.find((x) => (from === x.terminal || from === x.dispatch) && text(p.taskId) === x.task && text(p.dispatchId) === x.dispatch);
    const type = text(m.type) ?? "";
    if (!w || !["worker_done", "question", "escalation"].includes(type) || w.state !== "working") {
      if (!w) this.#unclaimed = [...this.#unclaimed, { id, m }].slice(-20);
      this.#o.metric("ignored");
      this.#o.log(`워커의 소식으로 보지 않은 편지: ${oneLine(type)} (보낸 곳 ${oneLine(from ?? "모름")})`);
      return;
    }
    const said = [text(m.subject), text(m.body)].filter((s) => s !== undefined).join("\n");
    if (type === "worker_done") return this.#finish(w, text(p.outcome) === "failed" ? "failed" : "done", said);
    this.#o.metric(type === "question" ? "question" : "escalation", { id: w.id });
    if (type === "question") {
      w.questions.push({ id, text: said });
      this.#save();
      if (w.questions.length > 1) return; // 앞 질문의 답을 받은 뒤에 묻는다.
      this.#o.notify(`"${w.name}" 워커가 묻는다. 질문을 사용자에게 짧게 전하고 답을 기다린다. 스스로 답하지 않는다.\n${asData(said)}`);
    } else if (/^Worker stopped without reporting/.test(said)) {
      if (w.questions.length > 0) return; // 답을 기다리는 것이다.
      this.#o.notify(`"${w.name}" 워커가 보고하지 않고 쉬고 있다. 아직 떠 있다. 일을 끝냈는지 알 수 없다고 말하고, 출력을 읽어 볼지, 더 시킬지, 멈출지 묻는다.`);
    } else this.#o.notify(`"${w.name}" 워커가 막혔다고 알렸다. 무엇이 문제인지 전한다.\n${asData(said)}`);
  }

  async #claim(): Promise<void> {
    for (const { id, m } of this.#unclaimed.splice(0)) await this.#mail(id, m);
  }

  async #finish(w: Worker, state: "done" | "failed" | "gone" | "stopped", said: string): Promise<void> {
    w.state = state;
    w.questions = [];
    this.#o.metric(state, { id: w.id });
    const lost = await this.#compare(w);
    this.#save();
    const how = {
      done: "일을 끝냈다고 보고했다. 한두 문장으로 전한다", failed: "일을 끝내지 못했다고 보고했다. 이유를 전한다",
      gone: "보고 없이 꺼졌다. 일을 끝냈는지 알 수 없다고 말한다", stopped: "Orca에서 멈춰졌다",
    }[state];
    this.#o.notify(`"${w.name}" 워커가 ${how}.${said === "" ? "" : `\n${asData(said)}`}${lost}`);
  }

  /** 사본과 견주어, 사라진 것이 있으면 알릴 글을 돌려준다. */
  async #compare(w: Worker): Promise<string> {
    const { lost: all, gaps, notes } = await findLost(this.#ground(w.git, w.dir), w.snap).catch((e: unknown) => {
      this.#o.log(`사본과 견주지 못함: ${String(e)}`);
      return { lost: null, gaps: ["사본과 견주다 오류가 났다."], notes: [] };
    });
    const gap = (gaps.length > 0 ? `\n지워지거나 망가진 것이 있는지 다 확인하지 못했다: ${gaps.join(" ")}` : "") + (notes.length > 0 ? `\n아래는 잃은 것은 아니지만 위험할 수 있으니 짧게 알린다.\n${asData(notes.join("\n"))}` : "");
    if (all === null) return gap;
    // 끝났을 때 이미 알린 것을 멈출 때 또 세지 않는다.
    const lost = without(all, w.lost.filter((l) => l.snap.copy === w.snap.copy).map((l) => l.what));
    if (nothingLost(lost)) return gap;
    w.lost.push({ snap: w.snap, what: lost });
    this.#o.metric("lost", { id: w.id, count: countLost(lost) });
    return `\n이 워커가 일하는 동안 아래의 것이 사라지거나 망가졌다. 무엇인지 꼭 알리고, 사본에서 되돌릴지 묻는다. 되돌리라고 하면 restore_lost를 쓴다.\n${asData(describeLost(lost))}${gap}`;
  }

  /** 보고 없이 끝나거나 꺼진 워커를 찾는다. 편지가 늦게 올 수 있으므로 두 번 이어서 보일 때만 알린다. */
  async #sweep(): Promise<void> {
    if (this.#stopped) return;
    const active = this.#active();
    const listed = this.#run === null || active.length === 0 ? null : await this.#orca.call(["orchestration", "worker-list", "--full", "--limit", "100"]);
    for (const w of active) {
      const row = listed?.ok ? rows(listed.result.workers).find((x) => text(x.dispatchId) === w.dispatch) : undefined;
      const state = text(row?.workerState) ?? "";
      const over = /^(?:succeeded|failed|stopped|abandoned)$/.test(state);
      const alive = await this.#alive(w).catch(() => true);
      if (!over && alive) {
        this.#missing.delete(w.id);
        continue;
      }
      const seen = (this.#missing.get(w.id) ?? 0) + 1;
      this.#missing.set(w.id, seen);
      if (seen < 2 || w.state !== "working") continue;
      this.#missing.delete(w.id);
      await this.#finish(w, state === "succeeded" ? "done" : state === "failed" ? "failed" : over && alive ? "stopped" : "gone", "");
    }
    if (this.#stopped || this.#active().length === 0) return;
    this.#sweeper = setTimeout(() => void this.#sweep(), this.#o.sweepMs).unref();
  }

  // ---- 공통 ----

  /** 우리 보호 설정으로 띄운 프로세스가 있는가. 터미널이 있어도 그 안의 에이전트는 다른 것일 수 있다. */
  async #alive(w: Worker): Promise<boolean> {
    const r = await this.#o.runner.run("ps", ["-axww", "-o", "command="], "read", { own: this.#mine() });
    if (!r.ok) throw new Error("프로세스 목록을 읽지 못함");
    return r.stdout.split("\n").some((l) => l.includes(` --settings ${w.settings} `));
  }

  /** 앞서 쓰던 터미널이 닫혔으면 다시 만든다. */
  async #deskFor(w: Worker): Promise<string | null> {
    const s = await this.#orca.snapshot();
    const at = s.ok ? s.worktrees.find((x) => x.name === w.place) ?? s.worktrees[0] : undefined;
    return at ? this.#openDesk(at) : null;
  }

  #ground(place: GitPlace | null, dir: string): Ground {
    const { runner } = this.#o;
    const own = (): Mine => this.#mine();
    const gitAt = (p: GitPlace): Git => {
      this.#pending.gitDirs.add(p.gitDir);
      return new Git(runner, own, p, [dir, ...this.#shared()]);
    };
    return { runner, own, dir, place, gitAt };
  }

  #note(w: Worker, body: string): string {
    const file = join(this.#store, w.id, `note-${++w.notes}.md`);
    writeFileSync(file, body, { mode: 0o600 });
    return file;
  }

  #mine(): Mine {
    const all = this.#all;
    return {
      desk: this.#desk, store: this.#store, commands: this.#pending.commands,
      terminals: new Set([...all.map((w) => w.terminal), ...this.#pending.terminals]),
      dispatches: new Set(all.filter((w) => w.state === "working" || w.state === "stopped").map((w) => w.dispatch)),
      questions: new Set(all.flatMap((w) => w.questions.map((q) => q.id))),
      gitDirs: new Set([...all.flatMap((w) => w.git?.gitDir ?? []), ...this.#pending.gitDirs]),
    };
  }

  // ---- 기록 ----

  get #file(): string {
    return join(this.#store, "index.json");
  }

  #load(): void {
    try {
      const v = JSON.parse(readFileSync(this.#file, "utf8")) as { desk: string | null; run: string | null; workers: Worker[] };
      [this.#desk, this.#run, this.#all] = [v.desk ?? null, v.run ?? null, v.workers ?? []];
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") this.#o.log(`워커 기록을 읽지 못해 비우고 시작합니다: ${String(e)}`);
    }
  }

  #save(): void {
    try {
      writeFileSync(`${this.#file}.new`, JSON.stringify({ desk: this.#desk, run: this.#run, workers: this.#all }), { mode: 0o600 });
      renameSync(`${this.#file}.new`, this.#file);
    } catch (e) {
      this.#o.log(`워커 기록을 저장하지 못함: ${String(e)}`);
    }
  }

  async #prune(): Promise<void> {
    const old = this.#all.filter((w) => w.state !== "working" && Date.now() - w.snap.at > KEEP_MS);
    for (const w of old) {
      if (!/^[a-z0-9]+-[a-z0-9]+$/.test(w.id) || (await this.#alive(w).catch(() => true))) continue;
      this.#all = this.#all.filter((x) => x !== w);
      const root = rootOf(this.#o.dataDir, w.id);
      const jvmTmp = await readFile(join(root, "jvm-tmp"), "utf8").catch(() => ""); // Gradle을 쓴 워커에만 있고, 워커는 고칠 수 없다.
      for (const path of [join(this.#store, w.id), cacheOf(this.#o.dataDir, w.id), root, ...(/\/ov-[0-9a-f]{12}$/.test(jvmTmp) ? [jvmTmp] : [])]) {
        await rm(path, { recursive: true, force: true }).catch((e: unknown) => this.#o.log(`오래된 사본과 캐시를 지우지 못함: ${String(e)}`));
      }
    }
    if (old.length > 0) this.#save();
  }
}

function leaked(what: string): Said {
  return no(`보내지 않았다. 글에 ${what}로 보이는 것이 들어 있다. 비밀은 워커에게 전하지 않는다고 말한다. 값은 소리 내어 읽지 않는다.`);
}

const title = (name: string): string => oneLine(name, 60).replace(/^-+/, "") || "워커";

/** terminal create의 답에서 새 터미널의 번호 */
function handleOf(r: Json): string | undefined {
  return isObject(r.terminal) ? text(r.terminal.handle) : undefined;
}
