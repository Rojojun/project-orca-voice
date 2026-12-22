// 승인이 있어야 하는 일(설계 8절). 대상을 확정해 질문을 만들고, 승인되면 대상을 다시 확인한 뒤 명령 하나를 한 번만 실행한다.
// 질문의 글은 모두 여기서 만든다. 다시 확인하는 일은 처음과 똑같이 계획을 새로 세워 견주는 것이라, 확인할 것을 빠뜨리지 않는다.
//
// 데몬의 git은 샌드박스 밖에서 돈다. 그래서 push는 원래 저장소가 아니라 데몬만 쓰는 빈 저장소에서 한다. 커밋은 빌려 읽고, 주소는 확인한 것만 적는다.
// 저장소의 훅, include, alias, 서브모듈 설정, 이름만 같은 다른 커밋(replace)은 아예 읽히지 않는다(SoT A6).
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { opendir } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, normalize, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Orca } from "../tools/orca.ts";
import type { OrcaTarget, Worktree } from "../tools/orca.ts";
import { oneLine } from "../tools/untrusted.ts";
import type { Workers } from "../worker/index.ts";
import { Approved } from "./approval.ts";
import { GH_REPO, GIT_SAFE, PR_FIELDS } from "./classify.ts";
import type { Mine } from "./classify.ts";
import { Git, findRepo } from "./git.ts";
import type { GitPlace } from "./git.ts";
import type { RunResult, Runner } from "./run.ts";
import { realest, secretIn } from "./secrets.ts";

export type Request =
  | { kind: "push"; place: Worktree; branch?: string | undefined; remote?: string | undefined }
  | { kind: "create_pr"; place: Worktree; branch?: string | undefined; base?: string | undefined; title: string; body: string }
  | { kind: "merge_pr"; place: Worktree; number: number; method: "merge" | "squash" | "rebase" }
  | { kind: "delete_workspace"; place: Worktree; unsaved: boolean }
  | { kind: "delete_branch"; place: Worktree; branch: string }
  | { kind: "delete_files"; paths: string[] }
  | { kind: "tell_session"; target: OrcaTarget; text: string }
  | { kind: "close_terminal"; target: OrcaTarget }
  | { kind: "open_url"; url: string };
export type ActionKind = Request["kind"];

/** 이 일을 부탁한 워커의 질문. 끝나면 데몬이 답한다. */
export type AskedBy = { terminal: string; question: string };

export type Proposal = { actionId: string; question: string; detail: string; label: string };
/** skipped면 실행하지 않았다. again이 있으면 바뀐 대상으로 다시 묻는다. */
export type Outcome = { ok: boolean; message: string; skipped?: true; again?: Proposal };

/** facts는 승인한 대상 그대로인지 견줄 값이다. */
type Plan = { label: string; question: string; detail: string; facts: unknown[]; run: () => Promise<Done> };
type Done = { ok: boolean; message: string };
/** 할 수 없다. 음성 Claude가 사용자에게 전할 이유다. */
class Refused extends Error {}

type Item = { req: Request; plan: Plan; tmp: string; from: AskedBy | null };

export type ActionsOptions = {
  runner: Runner;
  workers: Workers;
  dataDir: string;
  log: (line: string) => void;
  /** 다음 메시지에 붙여 음성 Claude에게 알린다. */
  note: (text: string) => void;
  now?: () => number;
};

/** 지운 파일을 데몬의 폴더에 남겨 두는 기간 */
const KEEP_MS = 7 * 24 * 60 * 60_000;
const MAX_WAITING = 3;
const MAX_FILES = 300_000;
const SLOW_MS = 10 * 60_000;
const HOW = " 하려면 '승인합니다', 아니면 '취소'라고 말해 주세요.";
/** 데몬의 빈 저장소에 적는 원격의 이름 */
const TARGET = "orca-voice-target";
/** 귀로 들어 무엇인지 알 수 있는 이름만 받는다. 모양이 같은 다른 글자(키릴 문자의 а 등)와 풀어 쓴 한글도 받지 않는다. "-"로 시작하면 플래그가 된다. */
const BRANCH = /^(?![-./])(?!.*(?:\.\.|\/\/|\.lock$|[./]$))[A-Za-z0-9가-힣._/-]{1,80}$/;
const REMOTE = /^(?!-)[\w.-]{1,40}$/;
/** 이 저장소에만 적힌, push의 주소나 인증을 바꾸는 설정. 빈 저장소에서는 읽히지 않으므로 있으면 다른 곳이나 다른 계정으로 갈 수 있다. */
const STEERS = /^(?:core\.(?:sshcommand|gitproxy|askpass)|credential\.|http\.|url\.|protocol\.|remote\..*\.(?:vcs|receivepack|proxy|push|mirror)$)/i;

const CANCELLED: Record<string, string> = {
  rejected: "사용자가 거절해 하지 않았다", tap: "사용자가 취소해 하지 않았다", key_down: "사용자가 멈춰 하지 않았다", no_answer: "사용자의 답이 없어 하지 않았다",
  ambiguous: "승인인지 분명하지 않아 하지 않았다", other_request: "사용자가 답 대신 다른 말을 해서 하지 않았다",
};

export class Actions {
  #o: Required<ActionsOptions>;
  #orca: Orca;
  #dir: string;
  #trash: string;
  #gitDirs = new Set<string>();
  #waiting = new Map<string, Item>();
  #count = 0;
  #closed = false;

  constructor(options: ActionsOptions) {
    this.#o = { now: Date.now, ...options };
    this.#orca = new Orca(options.runner);
    const at = (name: string): string => {
      const dir = join(options.dataDir, name);
      mkdirSync(dir, { recursive: true, mode: 0o700 });
      return realpathSync(dir);
    };
    this.#dir = at("actions");
    this.#trash = at("deleted");
  }

  /** 앞서 실행하다 꺼진 일이 있으면 그 이름. 다시 실행하지 않는다. 남은 임시 폴더와 오래된 것도 치운다. */
  resume(): string | null {
    const cut: string[] = [];
    for (const name of readdirSync(this.#dir)) {
      if (/^tmp-\w+$/.test(name)) this.#drop(join(this.#dir, name));
      if (!/^running-a\d+\.json$/.test(name)) continue;
      try {
        cut.push(oneLine((JSON.parse(readFileSync(join(this.#dir, name), "utf8")) as { label: string }).label));
      } catch {
        cut.push("승인한 일"); // 적다가 꺼졌다.
      }
      rmSync(join(this.#dir, name), { force: true });
    }
    for (const name of readdirSync(this.#trash)) {
      const at = /^(\d{13})-\w+$/.exec(name)?.[1];
      if (at !== undefined && this.#o.now() - Number(at) > KEEP_MS) this.#drop(join(this.#trash, name));
    }
    return cut.length === 0 ? null : cut.join(", ");
  }

  /** 끝낸다. 하던 일이 어떻게 되었는지 알 수 없으므로 기록을 남겨 다음에 켤 때 알린다. */
  dispose(): void {
    this.#closed = true;
  }

  /** 대상을 확정하고 질문을 만든다. 실행하지 않는다. still이 false면 그사이 사용자가 끊은 것이라 묻지 않는다. */
  async propose(req: Request, from: AskedBy | null, still: () => boolean = () => true): Promise<{ ok: true; proposal: Proposal } | { ok: false; why: string }> {
    if (this.#waiting.size >= MAX_WAITING) return { ok: false, why: "승인을 기다리는 일이 이미 많다. 그것부터 답을 받아야 한다." };
    const made = await this.#make(req);
    if ("why" in made) return { ok: false, why: made.why };
    const same = [...this.#waiting.values()].some((w) => sameFacts(w.plan, made.plan));
    if (same || !still()) {
      this.#drop(made.tmp);
      return { ok: false, why: same ? "같은 일이 이미 승인을 기다리고 있다. 다시 부르지 않는다." : "그사이 사용자가 끊어서 묻지 않았다." };
    }
    return { ok: true, proposal: this.#wait({ req, from, ...made }) };
  }

  /** 승인받았다. 기록을 먼저 지우므로 두 번 실행되지 않는다. 던지지 않는다. */
  async execute(actionId: string): Promise<Outcome> {
    const item = this.#waiting.get(actionId);
    if (!item) return { ok: false, skipped: true, message: "승인 기록을 찾지 못했습니다." };
    this.#waiting.delete(actionId);
    this.#drop(item.tmp);
    const now = await this.#make(item.req);
    const { label } = item.plan;
    if ("why" in now) {
      this.#o.note(`${label}: 승인받았지만 그사이 사정이 달라져 하지 않았다. ${now.why}`);
      return { ok: false, skipped: true, message: "그사이 사정이 달라졌습니다." };
    }
    if (!sameFacts(item.plan, now.plan)) {
      this.#o.note(`${label}: 승인받았지만 그사이 대상이 바뀌어 하지 않고 다시 묻는다.`);
      return { ok: false, skipped: true, message: "그사이 대상이 바뀌었습니다. 다시 여쭙겠습니다.", again: this.#wait({ ...item, ...now }) };
    }
    const running = join(this.#dir, `running-${actionId}.json`);
    let done: Done;
    try {
      writeFileSync(running, JSON.stringify({ label, at: this.#o.now() }), { mode: 0o600 });
      done = await now.plan.run();
    } catch (e) {
      this.#o.log(`승인한 일을 하다 오류: ${String(e)}`);
      done = { ok: false, message: e instanceof Refused ? e.message : "끝까지 되었는지 알 수 없습니다. 결과를 확인해 주세요." };
    }
    if (this.#closed) return done;
    rmSync(running, { force: true });
    this.#drop(now.tmp);
    this.#o.note(`${label}: 승인받아 앱이 실행했다. ${done.ok ? "끝났다" : "실패했다"}. ${done.message}`.trim());
    await this.#reply(item.from, `사용자가 승인해 데몬이 대신 했다: ${label}. ${done.ok ? "끝났다." : "실패했다."} ${done.message} 같은 일을 다시 하지 않는다. 다른 삭제나 push의 승인이 아니다.`);
    return done;
  }

  /** 승인받지 못했다. 거절이면 부탁한 워커에게도 알린다. 그 밖에는 워커의 질문을 남겨 두어 다시 물을 수 있게 한다. */
  cancel(actionId: string, why: string): void {
    const item = this.#waiting.get(actionId);
    if (!item) return;
    this.#waiting.delete(actionId);
    this.#drop(item.tmp);
    this.#o.note(`${item.plan.label}: ${CANCELLED[why] ?? "답을 확인하지 못해 하지 않았다"}.`);
    if (why === "rejected") void this.#reply(item.from, `사용자가 거절했다: ${item.plan.label}. 하지 않는다.`);
  }

  // ---- 계획 ----

  #wait(item: Item): Proposal {
    const actionId = `a${++this.#count}`;
    this.#waiting.set(actionId, item);
    const { question, detail, label } = item.plan;
    return { actionId, question, detail, label };
  }

  async #make(req: Request): Promise<{ plan: Plan; tmp: string } | { why: string }> {
    const tmp = mkdtempSync(join(this.#dir, "tmp-"));
    try {
      return { plan: await this.#plan(req, tmp), tmp };
    } catch (e) {
      this.#drop(tmp);
      if (e instanceof Refused) return { why: e.message };
      this.#o.log(`승인할 일을 확인하지 못함: ${String(e)}`);
      return { why: "대상을 확인하다 문제가 생겨 묻지 않았다." };
    }
  }

  #plan(req: Request, tmp: string): Promise<Plan> {
    switch (req.kind) {
      case "push":
        return this.#push(req, tmp);
      case "create_pr":
        return this.#createPr(req, tmp);
      case "merge_pr":
        return this.#mergePr(req);
      case "delete_workspace":
        return this.#deleteWorkspace(req);
      case "delete_branch":
        return this.#deleteBranch(req, tmp);
      case "delete_files":
        return this.#deleteFiles(req);
      case "tell_session":
        return this.#tellSession(req, tmp);
      case "close_terminal":
        return this.#closeTerminal(req);
      case "open_url":
        return this.#openUrl(req);
    }
  }

  // ---- push와 PR ----

  async #push(req: Extract<Request, { kind: "push" }>, tmp: string): Promise<Plan> {
    const r = await this.#repo(req.place);
    const branch = await this.#branch(r, req.branch);
    const sha = r.refs.get(`refs/heads/${branch}`);
    if (sha === undefined) throw new Refused(`"${branch}"라는 브랜치가 없다. 아무것도 하지 않았다.`);
    const to = this.#remote(r, req.remote, branch);
    const clean = await this.#cleanRepo(r, tmp, to);
    const tracked = r.refs.get(`refs/remotes/${to.name}/${branch}`);
    const known = tracked ?? null;
    const others = known ? [known] : [...r.refs].filter(([ref]) => ref.startsWith(`refs/remotes/${to.name}/`)).map(([, h]) => h);
    const commits = await this.#countCommits(clean, sha, others);
    if (known !== null && commits === 0) throw new Refused("원격에 올릴 새 커밋이 없다. 커밋하지 않은 변경이 있다면 커밋부터 해야 한다.");
    const hook = this.#hasPrePush(r);
    return {
      label: "push",
      question: `${to.repo} 저장소의 ${branch} 브랜치를 ${to.name}에 push할까요? ${known ? "" : "원격에 새로 생기는 브랜치입니다. "}커밋 ${counted(commits)} 개입니다.${hook ? " push 전 검사는 건너뜁니다." : ""}${HOW}`,
      detail: `${to.shown} ← ${branch} ${sha.slice(0, 10)}`,
      facts: ["push", r.place.gitDir, branch, sha, to.name, to.url, known, commits, hook],
      run: async () => {
        const args = [`--git-dir=${clean.dir}`, ...GIT_SAFE, "push", "--porcelain", "--no-verify", "--no-signed", "--no-follow-tags", "--recurse-submodules=no", "--receive-pack=git-receive-pack", TARGET, `${sha}:refs/heads/${branch}`];
        const done = this.#said(await this.#run("git", args), "push");
        // Orca와 다음 질문이 올린 커밋을 또 세지 않게, 원격이 여기까지 왔다고 적어 둔다.
        if (done.ok) await r.git.run(["update-ref", "--no-deref", `refs/remotes/${to.name}/${branch}`, sha], "change");
        return done;
      },
    };
  }

  async #createPr(req: Extract<Request, { kind: "create_pr" }>, tmp: string): Promise<Plan> {
    const r = await this.#repo(req.place);
    const branch = await this.#branch(r, req.branch);
    const to = this.#remote(r, undefined, branch);
    const repo = gitHub(to.url);
    const pushed = r.refs.get(`refs/remotes/${to.name}/${branch}`);
    if (pushed === undefined) throw new Refused(`"${branch}" 브랜치가 아직 원격에 없다. push부터 승인받아야 한다.`);
    if (req.base !== undefined && !BRANCH.test(req.base)) throw new Refused("받을 브랜치의 이름을 쓸 수 없다.");
    if (req.base === branch) throw new Refused("보내는 브랜치와 받는 브랜치가 같다.");
    const title = oneLine(req.title, 100);
    if (title === "" || title.startsWith("-")) throw new Refused("PR의 제목을 쓸 수 없다.");
    noSecret(`${title}\n${req.body}`);
    const body = join(tmp, "body.md");
    writeFileSync(body, req.body, { mode: 0o600 });
    const length = [...req.body.trim()].length;
    return {
      label: "PR 생성",
      question: `${to.repo} 저장소에 PR을 만들까요? ${branch} 브랜치를 ${req.base === undefined ? "기본" : req.base} 브랜치로 보냅니다. 제목은 "${spoken(title, 100)}"이고 본문은 ${length === 0 ? "없습니다" : `${length}자입니다`}.${HOW}`,
      detail: `${repo}\n${title}\n${oneLine(req.body, 300)}`,
      facts: ["create_pr", repo, branch, pushed, req.base ?? null, title, req.body],
      run: async () => {
        const args = ["pr", "create", "--repo", repo, "--head", branch, ...(req.base === undefined ? [] : ["--base", req.base]), "--title", title, "--body-file", body];
        return this.#said(await this.#run("gh", args), "PR 생성");
      },
    };
  }

  async #mergePr(req: Extract<Request, { kind: "merge_pr" }>): Promise<Plan> {
    const r = await this.#repo(req.place);
    const to = this.#remote(r, undefined, null);
    const repo = gitHub(to.url);
    const seen = await this.#o.runner.run("gh", ["pr", "view", String(req.number), "--repo", repo, "--json", PR_FIELDS], "read", { own: this.#mine(), timeoutMs: 20_000 });
    let pr: Record<string, unknown> = {};
    try {
      if (seen.ok && seen.code === 0) pr = JSON.parse(seen.stdout) as Record<string, unknown>;
    } catch {
      // 아래에서 모양을 확인한다.
    }
    const [head, base, sha] = [pr.headRefName, pr.baseRefName, pr.headRefOid].map(String) as [string, string, string];
    if (pr.number !== req.number || !/^[0-9a-f]{40,64}$/.test(sha)) throw new Refused(`${req.number}번 PR을 GitHub에서 읽지 못했다.`);
    if (pr.state !== "OPEN") throw new Refused(`${req.number}번 PR은 열려 있지 않다.`);
    if (!BRANCH.test(base) || !BRANCH.test(head)) throw new Refused("PR의 브랜치 이름을 확인할 수 없다.");
    return {
      label: "PR 병합",
      question: `${to.repo} 저장소의 ${req.number}번 PR을 ${base} 브랜치에 병합할까요? ${head} 브랜치의 변경입니다.${HOW}`,
      detail: `${repo} #${req.number} ${head} → ${base} ${sha.slice(0, 10)} (${req.method})`,
      facts: ["merge_pr", repo, req.number, head, base, sha, req.method],
      // 확인한 뒤에 커밋이 더해지면 GitHub가 거절한다.
      run: async () => this.#said(await this.#run("gh", ["pr", "merge", String(req.number), "--repo", repo, `--${req.method}`, "--match-head-commit", sha]), "PR 병합"),
    };
  }

  // ---- 삭제 ----

  async #deleteWorkspace(req: Extract<Request, { kind: "delete_workspace" }>): Promise<Plan> {
    const s = await this.#orca.snapshot();
    if (!s.ok) throw new Refused(s.why);
    const at = s.worktrees.find((w) => w.id === req.place.id && w.path === req.place.path);
    if (!at) throw new Refused("그 작업 공간이 이제 없다.");
    const dir = real(at.path);
    const place = await this.#gitPlace(dir);
    if (place === null || place.top !== dir) throw new Refused("git 작업 공간이 아니라서 지울 수 없다. Orca에서 직접 해야 한다.");
    if (place.gitDir === place.commonDir) throw new Refused("이것은 저장소의 원본 폴더라 지우지 않는다. 지울 수 있는 것은 따로 만든 작업 공간뿐이다.");
    const files = await countFiles(dir);
    const agents = s.targets.filter((t) => t.kind === "live" && t.place === at.name).map((t) => t.id).sort();
    const name = spoken(at.name);
    return {
      label: "작업 공간 삭제",
      question: `${name} 작업 공간을 지울까요? 파일 ${counted(files)} 개가 있는 폴더가 통째로 사라집니다.${req.unsaved ? " 커밋하지 않은 변경도 함께 사라집니다." : ""}${agents.length > 0 ? ` 그 안에서 돌고 있는 에이전트 ${counted(agents.length)} 개도 끝납니다.` : ""}${HOW}`,
      detail: `${dir}\n${req.unsaved ? "커밋하지 않은 변경도 지움" : "커밋하지 않은 변경이 있으면 지우지 않음"}. 브랜치는 남음`,
      facts: ["delete_workspace", at.id, dir, inode(dir), files, agents, req.unsaved],
      run: () => this.#orcaDo(["worktree", "rm", "--worktree", `id:${at.id}`, ...(req.unsaved ? ["--force"] : [])]),
    };
  }

  async #deleteBranch(req: Extract<Request, { kind: "delete_branch" }>, tmp: string): Promise<Plan> {
    const r = await this.#repo(req.place);
    const branch = await this.#branch(r, req.branch);
    const ref = `refs/heads/${branch}`;
    const sha = r.refs.get(ref);
    if (sha === undefined) throw new Refused(`"${branch}"라는 브랜치가 없다.`);
    if (r.config.some((c) => c.key === "extensions.refstorage" && c.value !== "files")) throw new Refused("이 저장소의 브랜치는 이 앱이 확인할 수 없는 방식으로 적혀 있어 지우지 않는다.");
    if (heads(r.place.commonDir).includes(`ref: ${ref}`)) throw new Refused(`"${branch}" 브랜치는 지금 어느 작업 공간에서 쓰고 있어 지울 수 없다.`);
    const clean = await this.#cleanRepo(r, tmp, null);
    const others = [...r.refs].filter(([name]) => name !== ref && /^refs\/(?:heads|remotes)\//.test(name)).map(([, h]) => h);
    const lost = await this.#countCommits(clean, sha, others);
    return {
      label: "브랜치 삭제",
      question: `${r.name} 저장소의 ${branch} 브랜치를 지울까요? ${lost > 0 ? `다른 브랜치에 없는 커밋 ${counted(lost)} 개가 함께 사라집니다.` : "이 브랜치에만 있는 커밋은 없습니다."}${HOW}`,
      detail: `${r.place.commonDir}\n${branch} ${sha}`,
      facts: ["delete_branch", r.place.commonDir, ref, sha, lost],
      run: async () => {
        const done = this.#said(await this.#run("git", [`--git-dir=${r.place.gitDir}`, ...GIT_SAFE, "update-ref", "--no-deref", "-d", ref, sha]), "브랜치 삭제");
        if (done.ok) this.#o.note(`지운 ${branch} 브랜치의 마지막 커밋은 ${sha}이다. 되살리려면 이 해시가 필요하다.`);
        return done;
      },
    };
  }

  async #deleteFiles(req: Extract<Request, { kind: "delete_files" }>): Promise<Plan> {
    const s = await this.#orca.snapshot();
    if (!s.ok) throw new Refused(s.why);
    if (req.paths.length === 0) throw new Refused("지울 파일을 알 수 없다.");
    const found: { path: string; id: string; files: number; folder: boolean }[] = [];
    let where = "";
    for (const p of req.paths) {
      if (!isAbsolute(p) || p !== normalize(p) || /\p{C}/u.test(p)) throw new Refused("지울 파일은 절대 경로로 정확히 적어야 한다.");
      const path = join(realest(dirname(p)), basename(p)); // 링크 자체를 지우고, 링크가 가리키는 것은 두려고 마지막은 풀지 않는다.
      const at = s.worktrees.filter((w) => inside(real(w.path), path)).sort((a, b) => b.path.length - a.path.length)[0];
      if (!at) throw new Refused("작업 공간 안의 파일만 지울 수 있다. 작업 공간 자체를 지우려면 delete_workspace를 쓴다.");
      if (s.worktrees.some((w) => real(w.path) === path || inside(path, real(w.path)))) throw new Refused("그 폴더 안에 다른 작업 공간이 있어 지우지 않는다.");
      if (path.split(sep).some((x) => /^\.git$/i.test(x.normalize("NFKC")))) throw new Refused("git의 기록이 든 폴더는 지우지 않는다.");
      const st = lstatSync(path, { throwIfNoEntry: false });
      if (!st) throw new Refused(`"${oneLine(basename(p))}"이 없다. 아무것도 지우지 않았다.`);
      if (found.some((f) => f.path === path || inside(f.path, path) || inside(path, f.path))) throw new Refused("지울 것이 서로 겹친다.");
      found.push({ path, id: `${st.dev}:${st.ino}`, files: st.isDirectory() ? await countFiles(path) : 1, folder: st.isDirectory() });
      where = where === "" || where === at.name ? at.name : `${where} 등`;
    }
    const files = found.reduce((n, f) => n + f.files, 0);
    const [one] = found;
    const what = found.length === 1
      ? one!.folder ? `${spoken(basename(one!.path))} 폴더를 지울까요? 파일 ${counted(files)} 개가 들어 있습니다.` : `${spoken(basename(one!.path))} 파일을 지울까요?`
      : `파일 ${counted(files)} 개를 지울까요? ${found.slice(0, 3).map((f) => spoken(basename(f.path))).join(", ")}${found.length > 3 ? " 등입니다" : "입니다"}.`;
    return {
      label: "파일 삭제",
      question: `${spoken(where)} 작업 공간의 ${what}${HOW}`,
      detail: found.map((f) => f.path).join("\n"),
      facts: ["delete_files", ...found.map((f) => [f.path, f.id, f.files])],
      run: async () => this.#moveAway(found),
    };
  }

  /** 데몬의 폴더로 옮긴다. 확인한 뒤 옮기기 전에 다른 것으로 바꿔치기해도, 옮긴 것이 승인한 것이 아니면 제자리에 돌려놓는다. */
  #moveAway(found: { path: string; id: string }[]): Done {
    const box = mkdtempSync(join(this.#trash, `${this.#o.now()}-`));
    let moved = 0;
    for (const [i, f] of found.entries()) {
      const to = join(box, `${i + 1}-${basename(f.path)}`.slice(0, 200));
      try {
        renameSync(f.path, to);
      } catch (e) {
        this.#o.log(`지울 파일을 옮기지 못함: ${(e as NodeJS.ErrnoException).code}`);
        return { ok: false, message: `${moved > 0 ? `${counted(moved)} 개만 지웠습니다. ` : ""}파일을 옮기지 못했습니다.` };
      }
      const st = lstatSync(to);
      if (`${st.dev}:${st.ino}` !== f.id) {
        if (!lstatSync(f.path, { throwIfNoEntry: false })) renameSync(to, f.path);
        return { ok: false, message: "지우는 사이에 다른 파일로 바뀌어 멈췄습니다." };
      }
      moved++;
    }
    this.#o.note(`지운 파일은 ${box}에 7일 동안 있다.`);
    return { ok: true, message: "" };
  }

  // ---- 남의 세션, 터미널, 바깥 주소 ----

  /** 그사이 끝나거나 다른 것으로 바뀌지 않았는지 다시 찾는다. */
  async #again(t: OrcaTarget): Promise<OrcaTarget & { terminal: string }> {
    const s = await this.#orca.snapshot();
    if (!s.ok) throw new Refused(s.why);
    const now = s.targets.find((x) => x.id === t.id && x.kind === t.kind);
    if (!now || now.terminal === undefined) throw new Refused("그 세션이나 터미널이 이제 없다.");
    if (this.#o.workers.find(now.terminal)) throw new Refused("이 앱이 띄운 워커라 승인이 필요 없다. message_worker나 stop_worker를 쓴다.");
    return { ...now, terminal: now.terminal };
  }

  async #tellSession(req: Extract<Request, { kind: "tell_session" }>, tmp: string): Promise<Plan> {
    const t = await this.#again(req.target);
    if (t.kind !== "live") throw new Refused("에이전트가 없는 터미널에는 지시를 전하지 않는다.");
    const text = oneLine(req.text, 400);
    if (text === "" || text.endsWith("…")) throw new Refused("전할 말이 없거나 너무 길다. 사백 자 안으로 줄인다.");
    noSecret(text);
    const body = join(tmp, "body.md");
    writeFileSync(body, `사용자가 음성으로 전한 지시다.\n${text}\n`, { mode: 0o600 });
    return {
      label: "지시 전달",
      question: `${spoken(t.place)} 작업 공간의 ${spoken(t.name)} 세션에 지시를 전할까요? 이 앱의 보호를 받지 않는 세션입니다. 전할 말은 "${text}"입니다.${HOW}`,
      detail: `${t.name}: ${text}`,
      facts: ["tell_session", t.id, t.terminal, t.session ?? null, t.name, t.place, text],
      run: async () => {
        const desk = await this.#o.workers.desk();
        if (desk === null) return { ok: false, message: "Orca에 이 앱의 터미널을 만들지 못했습니다." };
        return this.#orcaDo(["orchestration", "send", "--from", desk, "--to", t.terminal, "--type", "handoff", "--subject", "사용자의 지시", "--body-file", body]);
      },
    };
  }

  async #closeTerminal(req: Extract<Request, { kind: "close_terminal" }>): Promise<Plan> {
    const t = await this.#again(req.target);
    const agent = t.kind === "live";
    return {
      label: "터미널 종료",
      question: `${spoken(t.place)} 작업 공간의 ${spoken(t.name)} ${agent ? "에이전트를 끝내고 터미널을 닫을까요?" : "터미널을 닫을까요?"} 그 안에서 하던 일은 멈춥니다.${agent ? ` 지금은 ${spoken(t.state)}입니다.` : ""}${HOW}`,
      detail: `${t.name} (${t.terminal})`,
      facts: ["close_terminal", t.id, t.terminal, t.name, t.place, t.state],
      run: () => this.#orcaDo(["terminal", "close", "--terminal", t.terminal]),
    };
  }

  async #openUrl(req: Extract<Request, { kind: "open_url" }>): Promise<Plan> {
    const u = URL.canParse(req.url) ? new URL(req.url) : null;
    if (!u || !/^https?:$/.test(u.protocol) || u.username !== "" || u.password !== "") throw new Refused("열 수 있는 웹 주소가 아니다.");
    let plain = u.href;
    try {
      plain = decodeURIComponent(u.href);
    } catch {
      // 풀 수 없으면 적힌 그대로 본다.
    }
    noSecret(`${u.href}\n${plain}`);
    const extra = u.search.length + u.hash.length;
    return {
      label: "웹 주소에 접속",
      question: `${u.host} 주소를 Orca 화면에 열까요? 그 사이트에 접속합니다.${extra > 1 ? ` 주소에 덧붙은 값이 ${extra}자 있습니다.` : ""}${HOW}`,
      detail: u.href,
      facts: ["open_url", u.href],
      run: async () => {
        const s = await this.#orca.snapshot();
        const at = s.ok ? s.worktrees.find((w) => w.active) : undefined;
        if (!at) return { ok: false, message: "지금 화면에 보이는 작업 공간이 없습니다." };
        return this.#orcaDo(["tab", "create", "--url", u.href, "--worktree", `id:${at.id}`, "--focus"]);
      },
    };
  }

  // ---- 저장소 ----

  async #gitPlace(dir: string): Promise<GitPlace | null> {
    // 워커를 띄운 적이 있는 폴더면 띄우기 전에 적어 둔 것을 쓴다. 그 뒤에 워커가 만든 저장소는 믿지 않는다.
    const known = this.#o.workers.gitOf(dir);
    if (known && !known.inside) return known.git;
    const found = await findRepo(this.#o.runner, this.#mine(), dir);
    // 워커의 폴더 안에 있는 것은 그 워커가 만들었을 수 있다. 같은 저장소의 다른 작업 공간일 때만 쓴다.
    return known && found?.commonDir !== known.git?.commonDir ? null : found;
  }

  async #repo(at: Worktree): Promise<Repo> {
    const dir = real(at.path);
    const place = await this.#gitPlace(dir);
    if (place === null) throw new Refused("그 작업 공간은 git 저장소가 아니다.");
    this.#gitDirs.add(place.gitDir);
    const git = new Git(this.#o.runner, () => this.#mine(), place, [dir, ...this.#o.workers.openDirs()]);
    const [config, refs] = [await ask(git, ["config", "--list", "--show-origin", "--includes", "-z"]), await ask(git, ["for-each-ref", "--format=%(refname) %(objectname)"])];
    return {
      dir, place, git, config: settings(config), name: spoken(basename(place.commonDir) === ".git" ? basename(dirname(place.commonDir)) : basename(place.commonDir).replace(/\.git$/, "")),
      refs: new Map(refs.split("\n").filter(Boolean).map((l) => l.split(" ") as [string, string])),
    };
  }

  async #branch(r: Repo, want: string | undefined): Promise<string> {
    const head = want ?? (await ask(r.git, ["symbolic-ref", "--quiet", "HEAD"]).catch(() => "")).trim().replace(/^refs\/heads\//, "");
    if (head === "") throw new Refused("그 작업 공간은 지금 어느 브랜치에도 있지 않다. 어느 브랜치인지 묻는다.");
    if (!BRANCH.test(head)) throw new Refused("브랜치 이름에 소리로 확인할 수 없는 글자가 있거나 너무 길다. 터미널에서 직접 해야 한다.");
    return head;
  }

  #remote(r: Repo, want: string | undefined, branch: string | null): Remote {
    const get = (key: string): string | undefined => r.config.findLast((c) => c.key === key)?.value;
    const names = [...new Set(r.config.flatMap((c) => /^remote\.(.+)\.(?:push)?url$/.exec(c.key)?.[1] ?? []))];
    const by = branch === null ? [] : [get(`branch.${branch}.pushremote`), get("remote.pushdefault"), get(`branch.${branch}.remote`)];
    const name = want ?? by.find((x) => x !== undefined && x !== ".") ?? (names.includes("origin") ? "origin" : names.length === 1 ? names[0] : undefined);
    if (name === undefined || !names.includes(name) || !REMOTE.test(name)) throw new Refused(`원격 저장소를 정할 수 없다. 있는 이름: ${names.map((n) => oneLine(n, 40)).join(", ") || "없음"}.`);
    const of = (key: string): string[] => r.config.filter((c) => c.key === `remote.${name}.${key}`).map((c) => c.value);
    const urls = of("pushurl").length > 0 ? of("pushurl") : of("url");
    if (urls.length !== 1) throw new Refused("원격의 주소가 여럿이라 한 번에 올리지 않는다. 터미널에서 직접 해야 한다.");
    return { name, url: this.#safeUrl(urls[0]!), ...shownUrl(urls[0]!) };
  }

  /** ext::처럼 명령을 실행하는 주소와, 워커가 고칠 수 있는 폴더에 있어 그 훅이 샌드박스 밖에서 돌게 되는 저장소를 막는다. */
  #safeUrl(url: string): string {
    const plain = !/[\p{C}\s]/u.test(url);
    if (plain && (/^(?:https|ssh):\/\/(?!-)[^/]+\/./.test(url) || /^[\w.-]+@(?!-)[\w.-]+:(?!:)./.test(url))) return url;
    const path = plain && /^file:\/\/\//.test(url) ? fileURLToPath(url) : plain && url.startsWith("/") ? url : null;
    if (path === null) throw new Refused("원격의 주소가 https나 ssh가 아니라서 올리지 않는다. 터미널에서 직접 해야 한다.");
    const at = realest(path);
    if (this.#o.workers.openDirs().some((d) => real(d) === at || inside(real(d), at))) throw new Refused("원격 저장소가 워커가 고칠 수 있는 폴더 안에 있어 올리지 않는다. 그 저장소의 훅이 보호 밖에서 돌 수 있다.");
    return url;
  }

  /** 커밋만 빌려 읽는 데몬의 빈 저장소를 만든다. */
  async #cleanRepo(r: Repo, tmp: string, to: Remote | null): Promise<Clean> {
    const dir = join(tmp, "repo");
    const objects = join(real(r.place.commonDir), "objects");
    if (/[\n"]/.test(objects)) throw new Refused("저장소의 경로를 쓸 수 없다.");
    const format = r.config.findLast((c) => c.key === "extensions.objectformat")?.value === "sha256" ? "[extensions]\n\tobjectformat = sha256\n" : "";
    mkdirSync(join(dir, "objects/info"), { recursive: true, mode: 0o700 });
    mkdirSync(join(dir, "refs"), { mode: 0o700 });
    writeFileSync(join(dir, "HEAD"), "ref: refs/heads/none\n");
    writeFileSync(join(dir, "objects/info/alternates"), `${objects}\n`);
    // 커밋 그래프는 워커가 고칠 수 있는 빠른 색인이다. 읽으면 커밋의 수를 속일 수 있다.
    writeFileSync(join(dir, "config"), `[core]\n\trepositoryformatversion = ${format === "" ? 0 : 1}\n\tbare = true\n\tcommitGraph = false\n${format}[protocol "ext"]\n\tallow = never\n${to === null ? "" : `[remote "${TARGET}"]\n\turl = "${to.url.replace(/[\\"]/g, "\\$&")}"\n`}`, { mode: 0o600 });
    const shallow = join(r.place.commonDir, "shallow");
    if (existsSync(shallow)) writeFileSync(join(dir, "shallow"), plainFile(shallow));
    this.#gitDirs.add(dir);
    const git = new Git(this.#o.runner, () => this.#mine(), { gitDir: dir, commonDir: dir, top: dir }, [r.dir, ...this.#o.workers.openDirs()]);
    if (to !== null) {
      const ours = new Set(settings(await ask(git, ["config", "--list", "--show-origin", "--includes", "-z"])).map((c) => `${c.key}\n${c.value}`));
      const only = r.config.find((c) => STEERS.test(c.key) && !ours.has(`${c.key}\n${c.value}`));
      if (only) throw new Refused(`이 저장소에만 적힌 git 설정(${oneLine(only.key, 60)})이 push의 주소나 인증을 바꾼다. 이 앱은 그런 설정을 읽지 않으므로 터미널에서 직접 해야 한다.`);
    }
    return { dir, git };
  }

  async #countCommits({ git }: Clean, sha: string, others: string[]): Promise<number> {
    const out = await ask(git, ["rev-list", "--count", sha, ...[...new Set(others)].slice(0, 5_000).map((h) => `^${h}`)]);
    if (!/^\d+\s*$/.test(out)) throw new Refused("커밋의 수를 세지 못했다.");
    return Number(out);
  }

  /** 이 앱이 건너뛰는 push 전 검사가 있는가 */
  #hasPrePush(r: Repo): boolean {
    const custom = r.config.findLast((c) => c.key === "core.hookspath")?.value;
    return existsSync(join(custom === undefined ? join(r.place.commonDir, "hooks") : resolve(r.place.top, custom), "pre-push"));
  }

  // ---- 실행 ----

  #run(program: "git" | "gh", args: string[]): Promise<RunResult> {
    return this.#o.runner.run(program, args, "change", { own: this.#mine(), approved: new Approved(program, args), timeoutMs: SLOW_MS });
  }

  async #orcaDo(command: string[]): Promise<Done> {
    const args = [...command, "--json"];
    const r = await this.#orca.call(args, "change", { approved: new Approved("orca", args), timeoutMs: SLOW_MS });
    if (r.ok) return { ok: true, message: "" };
    this.#o.log(`승인한 Orca 명령이 실패함(${r.code}): ${r.why}`);
    if (r.code === "timeout") return UNSURE;
    return { ok: false, message: r.code === "runtime_unavailable" ? "Orca가 꺼져 있습니다." : /dirty|uncommitted|modified|untracked/i.test(r.why) ? "커밋하지 않은 변경이 있습니다." : "Orca가 거절했습니다." };
  }

  #said(r: RunResult, what: string): Done {
    if (!r.ok) return r.reason === "timeout" || r.reason === "failed" ? UNSURE : { ok: false, message: r.reason === "missing" ? "필요한 프로그램이 없습니다." : "보호 규칙이 막았습니다." };
    if (r.code === 0) return { ok: true, message: "" };
    const text = `${r.stdout}\n${r.stderr}`;
    this.#o.log(`${what} 실패(종료 코드 ${r.code}): ${oneLine(text.replace(/:\/\/[^\s@/]*@/g, "://"), 400)}`);
    const why = ([
      [/non-fast-forward|fetch first|stale info/i, "원격에 여기 없는 커밋이 있습니다."],
      [/authentication|permission denied|could not read username|publickey|HTTP 40[13]|not logged|gh auth login/i, "원격이 로그인을 받아들이지 않았습니다."],
      [/could not resolve|unable to access|timed? ?out|connection|network/i, "원격에 연결하지 못했습니다."],
      [/already exists/i, "이미 있습니다."],
      [/rejected|protected|declined|not mergeable|merge conflict/i, "원격이 받아들이지 않았습니다."],
      [/cannot lock ref|but expected/i, "그사이 브랜치가 바뀌었습니다."],
    ] as const).find(([shape]) => shape.test(text))?.[1];
    return { ok: false, message: why ?? "까닭은 앱의 기록에 적어 두었습니다." };
  }

  async #reply(from: AskedBy | null, text: string): Promise<void> {
    if (from === null) return;
    const ok = await this.#o.workers.settle(from.terminal, from.question, text).catch(() => false);
    if (!ok) this.#o.log("승인 결과를 워커에게 전하지 못함");
  }

  // ---- 공통 ----

  #mine(): Mine {
    const none: ReadonlySet<string> = new Set();
    return { desk: null, terminals: none, dispatches: none, questions: none, commands: none, gitDirs: this.#gitDirs, store: this.#dir };
  }

  /** 우리가 만든 임시 폴더만 지운다. */
  #drop(path: string): void {
    if (dirname(path) !== this.#dir && dirname(path) !== this.#trash) return;
    this.#gitDirs.delete(join(path, "repo"));
    try {
      rmSync(path, { recursive: true, force: true });
    } catch (e) {
      this.#o.log(`임시 폴더를 지우지 못함: ${String(e)}`);
    }
  }
}

type Setting = { key: string; value: string };
type Repo = { dir: string; name: string; place: GitPlace; git: Git; config: Setting[]; refs: Map<string, string> };
type Remote = { name: string; url: string; repo: string; shown: string };
type Clean = { dir: string; git: Git };

const UNSURE: Done = { ok: false, message: "끝까지 되었는지 알 수 없습니다. 결과를 확인해 주세요." };

const sameFacts = (a: Plan, b: Plan): boolean => JSON.stringify(a.facts) === JSON.stringify(b.facts);

async function ask(git: Git, args: string[]): Promise<string> {
  const r = await git.run(args);
  if (!r.ok) throw new Refused(r.why);
  return r.out;
}

/** "출처 NUL 키 줄바꿈 값 NUL"이 되풀이된다. 섹션과 이름은 git이 소문자로 바꿔 준다. 데몬이 붙인 옵션(command line:)은 뺀다. */
function settings(out: string): Setting[] {
  return out.split("\0").flatMap((s, i, all) => {
    if (i % 2 === 0 || !all[i - 1]!.startsWith("file:")) return [];
    const at = s.indexOf("\n");
    return [{ key: at < 0 ? s : s.slice(0, at), value: at < 0 ? "" : s.slice(at + 1) }];
  });
}

function shownUrl(url: string): { repo: string; shown: string } {
  const shown = url.replace(/^(\w+:\/\/)[^/@]*@/, "$1"); // 주소에 적힌 토큰을 보이지 않는다.
  return { shown, repo: spoken(basename(url.replace(/\/+$/, "").replace(/^.*:(?!\/)/, "")).replace(/\.git$/, "")) };
}

function gitHub(url: string): string {
  const m = /^(?:https:\/\/(?:[^/@]*@)?|ssh:\/\/(?:[^/@]*@)?|[\w.-]+@)([\w.-]+)(?::\d+)?[:/]([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/.exec(url);
  const repo = m ? `${m[1]}/${m[2]}/${m[3]}` : "";
  if (!GH_REPO.test(repo)) throw new Refused("원격이 GitHub 저장소로 보이지 않아 PR을 다룰 수 없다.");
  return repo;
}

/** 워커가 쓸 수 있는 작은 파일을 읽는다. 파이프나 링크로 바꿔 두어도 매달리거나 다른 파일을 읽지 않는다. */
function plainFile(path: string): string {
  const odd = new Refused("저장소의 파일이 보통과 달라 확인하지 못했다.");
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  } catch {
    throw odd;
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.size > 10_000_000) throw odd;
    return readFileSync(fd, "utf8");
  } finally {
    closeSync(fd);
  }
}

/** 이 저장소를 함께 쓰는 모든 작업 공간의 HEAD */
function heads(commonDir: string): string[] {
  const at = join(commonDir, "worktrees");
  const files = [join(commonDir, "HEAD"), ...(existsSync(at) ? readdirSync(at).map((n) => join(at, n, "HEAD")) : [])];
  return files.filter((f) => existsSync(f)).map((f) => plainFile(f).trim());
}

async function countFiles(dir: string): Promise<number> {
  let n = 0;
  const walk = async (at: string): Promise<void> => {
    for await (const e of await opendir(at)) {
      if (e.isDirectory()) await walk(join(at, e.name));
      else if (++n > MAX_FILES) throw new Refused("파일이 너무 많아 수를 확인하지 못했다. 직접 지워야 한다.");
    }
  };
  await walk(dir);
  return n;
}

function noSecret(text: string): void {
  const what = secretIn(text);
  if (what !== null) throw new Refused(`글에 ${what}로 보이는 것이 들어 있어 내보내지 않는다. 값은 소리 내어 읽지 않는다.`);
}

const inside = (dir: string, path: string): boolean => path.startsWith(dir.endsWith(sep) ? dir : dir + sep);

function inode(path: string): string {
  const st = lstatSync(path);
  return `${st.dev}:${st.ino}`;
}

function real(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/** 질문에 넣는 이름. 워커가 지은 이름일 수 있으므로 문장처럼 들리게 하는 기호를 뺀다. */
function spoken(name: string, max = 60): string {
  return oneLine(name.replace(/[^\p{L}\p{N}\s._/()-]/gu, " "), max) || "이름 없는";
}

const ONES = ["", "한", "두", "세", "네", "다섯", "여섯", "일곱", "여덟", "아홉"];
const TENS = ["", "열", "스물", "서른", "마흔", "쉰", "예순", "일흔", "여든", "아흔"];
/** "개" 앞에 읽는 수. 100부터는 숫자로 적는다. */
export function counted(n: number): string {
  if (n === 20) return "스무";
  return n > 0 && n < 100 ? TENS[Math.floor(n / 10)]! + ONES[n % 10]! : String(n);
}
