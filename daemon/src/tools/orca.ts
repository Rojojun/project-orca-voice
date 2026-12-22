// Orca의 상태를 읽는다(설계 6절). 명령은 모두 policy/run.ts의 Runner로 실행한다.
import type { Mine, SafeClass } from "../policy/classify.ts";
import type { RunMore, Runner } from "../policy/run.ts";
import type { Target } from "./resolve.ts";
import { oneLine } from "./untrusted.ts";

/** why는 음성 Claude가 사용자에게 전할 이유다. */
export type Failure = { ok: false; code: string; why: string };
export type Reply = { ok: true; result: Json } | Failure;

export type Worktree = { id: string; name: string; path: string; active: boolean };

export type OrcaTarget = Target & {
  /** 에이전트나 터미널이 있는 작업 공간의 이름 */
  place: string;
  state: string;
  terminal?: string;
  session?: string;
  dispatch?: string;
  /** 지금 하는 일 */
  doing?: string;
  /** 마지막으로 한 말 */
  last?: string;
};

export type Snapshot = {
  ok: true;
  worktrees: Worktree[];
  targets: OrcaTarget[];
  /** 읽지 못한 것 */
  gaps: string[];
};

/** Orca가 주는 JSON. 버전에 따라 필드가 빠질 수 있으므로 꺼낼 때마다 모양을 확인한다. */
export type Json = { [key: string]: unknown };
export const isObject = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
export const rows = (v: unknown): Json[] => (Array.isArray(v) ? v.filter(isObject) : []);
export const text = (v: unknown): string | undefined => (typeof v === "string" && v.trim() !== "" ? v : undefined);

const FINISHED_MAX = 8;
const SESSION = "orca_session_id:";

export class Orca {
  #runner: Runner;
  /** 끝난 워커의 이름. 과제의 제목은 바뀌지 않으므로 기억해 둔다. */
  #titles = new Map<string, string>();

  #own: (() => Mine) | undefined;

  /** own은 워커를 다루는 코드(worker/index.ts)만 준다. */
  constructor(runner: Runner, own?: () => Mine) {
    this.#runner = runner;
    this.#own = own;
  }

  async call(args: string[], upTo: SafeClass = "read", more: Pick<RunMore, "timeoutMs" | "approved"> = {}): Promise<Reply> {
    const own = this.#own?.();
    const r = await this.#runner.run("orca", args.includes("--json") ? args : [...args, "--json"], upTo, { ...more, ...(own ? { own } : {}) });
    if (!r.ok) return refusal(r);
    let v: unknown;
    try {
      v = JSON.parse(r.stdout);
    } catch {
      return { ok: false, code: "bad_reply", why: `Orca 명령이 알 수 없는 답을 냈다(종료 코드 ${r.code}).` };
    }
    if (isObject(v) && v.ok === true && r.code === 0) return { ok: true, result: isObject(v.result) ? v.result : {} };
    const error = isObject(v) && isObject(v.error) ? v.error : {};
    const code = text(error.code) ?? "unknown";
    if (code === "runtime_unavailable") {
      return { ok: false, code, why: "Orca가 꺼져 있거나 연결되지 않는다. 사용자가 Orca를 켜야 한다." };
    }
    return { ok: false, code, why: `Orca가 실패했다고 답했다: ${oneLine(text(error.message) ?? code, 200)}` };
  }

  /** 작업 공간, 에이전트, 끝난 워커, 터미널을 한 번에 읽는다. */
  async snapshot(): Promise<Snapshot | Failure> {
    const [ps, agents, workers, terminals] = await Promise.all([
      this.call(["worktree", "ps", "--limit", "100"]),
      this.call(["agent", "list"]),
      this.call(["orchestration", "worker-list", "--full", "--limit", "30"]),
      this.call(["terminal", "list", "--limit", "200"]),
    ]);
    if (!ps.ok) return ps; // 나머지도 여기에 기대므로 이것만은 있어야 한다.
    const gaps = [["에이전트 목록", agents], ["워커 목록", workers], ["터미널 목록", terminals]] as const;

    const places = rows(ps.result.worktrees).filter((w) => w.isArchived !== true);
    const worktrees = places.flatMap((w): Worktree[] => {
      const [id, path] = [text(w.worktreeId), text(w.path)];
      return id && path ? [{ id, path, name: oneLine(text(w.displayName) ?? path), active: w.isActive === true }] : [];
    });
    const placeOf = new Map(worktrees.map((w) => [w.id, w.name]));

    const live = places.flatMap((w) => rows(w.agents).map((a) => agentTarget(a, placeOf.get(text(w.worktreeId) ?? "") ?? "")));
    const known = new Set(live.flatMap((t) => [t.terminal, t.session]));
    for (const a of agents.ok ? rows(agents.result.agents) : []) {
      const session = text(a.orcaSessionId);
      if (session === undefined || known.has(SESSION + session)) continue;
      live.push(agentTarget({ ...a, conversationName: a.title, agentType: a.agent }, placeOf.get(text(a.worktreeId) ?? "") ?? ""));
    }

    const finished = workers.ok ? await this.#workers(rows(workers.result.workers), live, placeOf) : [];
    const plain = (terminals.ok ? rows(terminals.result.terminals) : []).flatMap((t): OrcaTarget[] => {
      const id = text(t.handle);
      if (id === undefined || known.has(id)) return [];
      return [{ id, kind: "terminal", name: oneLine(text(t.title) ?? "이름 없는 터미널"), aka: [], place: placeOf.get(text(t.worktreeId) ?? "") ?? "", state: "열려 있음", terminal: id }];
    });
    const spaces = worktrees.map((w): OrcaTarget => ({ id: w.id, kind: "workspace", name: w.name, aka: [], place: w.name, state: w.active ? "지금 화면" : "" }));

    return {
      ok: true,
      worktrees,
      targets: [...live.filter((t) => t.id !== ""), ...finished, ...plain, ...spaces],
      gaps: gaps.flatMap(([name, r]) => (r.ok ? [] : [name])),
    };
  }

  /** 떠 있는 워커에는 dispatch를 붙이고, 끝난 것은 최근에 맡긴 것부터 몇 개를 돌려준다. 끝난 시각은 목록에 없다. */
  async #workers(list: Json[], live: OrcaTarget[], placeOf: Map<string, string>): Promise<OrcaTarget[]> {
    const done: { dispatch: string; task: string; run: string | undefined; place: string; state: string }[] = [];
    for (const w of list) {
      const [dispatch, task, state] = [text(w.dispatchId), text(w.taskId), text(w.workerState) ?? text(w.state) ?? ""];
      if (dispatch === undefined || task === undefined) continue;
      const terminal = text(w.agentTerminalHandle) ?? text(w.terminal);
      const owner = live.find((t) => t.terminal !== undefined && t.terminal === terminal);
      if (/^(?:succeeded|failed|stopped|abandoned)$/.test(state)) {
        if (owner) continue; // 일은 끝났지만 에이전트는 떠 있다. 같은 워커가 둘로 보이지 않게 한다.
        const { workspace } = isObject(w.projection) ? w.projection : {};
        done.push({ dispatch, task, run: text(w.runId), place: placeOf.get(text(isObject(workspace) ? workspace.id : undefined) ?? "") ?? "", state });
        continue;
      }
      if (owner && owner.dispatch === undefined) owner.dispatch = dispatch; // 목록은 새것부터 온다.
    }
    const recent = done.slice(0, FINISHED_MAX);
    const runs = new Set(recent.filter((d) => !this.#titles.has(d.task)).flatMap((d) => d.run ?? []));
    await Promise.all([...runs].slice(0, 3).map(async (run) => {
      const r = await this.call(["orchestration", "task-list", "--run", run]);
      for (const t of r.ok ? rows(r.result.tasks) : []) {
        const [id, title] = [text(t.id), text(t.title)];
        if (id && title) this.#titles.set(id, oneLine(title));
      }
    }));
    return recent.map((d) => ({
      id: d.dispatch, kind: "finished", name: this.#titles.get(d.task) ?? "이름을 모르는 워커", aka: [], place: d.place,
      state: d.state === "succeeded" ? "끝남(성공)" : d.state === "failed" ? "끝남(실패)" : "멈춤", dispatch: d.dispatch,
    }));
  }

  /** 에이전트가 한 말을 읽는다. 대화 기록이 먼저이고, 없으면 터미널 화면이다. */
  async output(t: OrcaTarget): Promise<{ ok: true; source: string; text: string } | Failure> {
    let failure: Failure = { ok: false, code: "no_output", why: "읽을 출력이 없다." };
    const attempts: [string, string[] | null, (r: Json) => string][] = [
      ["대화 기록", t.session ? ["agent", "read", t.session, "--limit", "40"] : null, fromEntries],
      ["워커 기록", t.dispatch ? ["orchestration", "worker-read", "--dispatch", t.dispatch, "--limit", "60"] : null, fromTranscript],
      ["터미널 화면", t.terminal ? ["terminal", "read", "--terminal", t.terminal, "--limit", "80", "--screen"] : null, fromTerminal],
    ];
    for (const [source, args, pickText] of attempts) {
      if (!args) continue;
      const r = await this.call(args);
      if (!r.ok) {
        failure = r;
        if (r.code === "runtime_unavailable") return r;
        continue;
      }
      const found = pickText(r.result);
      if (found !== "") return { ok: true, source, text: found };
    }
    return failure;
  }
}

function agentTarget(a: Json, place: string): OrcaTarget {
  const address = text(a.address);
  const session = text(a.orcaSessionId);
  const terminal = address?.startsWith("term_") ? address : undefined;
  const names = [a.displayName, a.taskTitle, a.conversationName, a.agentType].flatMap((n) => {
    const s = text(n);
    return s === undefined ? [] : [oneLine(s)];
  });
  const status = isObject(a.programStatus) ? text(a.programStatus.message) : undefined;
  const last = text(a.lastAssistantMessage);
  return {
    id: terminal ?? (session ? SESSION + session : ""),
    kind: "live",
    name: names[0] ?? "이름 없는 에이전트",
    aka: [...new Set(names.slice(1))],
    place,
    state: STATES[text(a.state) ?? ""] ?? "상태를 모름",
    ...(terminal ? { terminal } : {}),
    ...(session ? { session: SESSION + session } : {}),
    ...(status ? { doing: oneLine(status, 150) } : {}),
    ...(last ? { last } : {}),
  };
}

const STATES: Record<string, string> = {
  working: "일하는 중",
  done: "마지막 일을 끝내고 쉬는 중",
  idle: "쉬는 중",
  blocked: "사람의 답을 기다리는 중",
  waiting: "사람의 답을 기다리는 중",
};

/** agent read */
function fromEntries(r: Json): string {
  return lines(rows(r.entries).map((e) => [e.role, text(e.text)]));
}

/** worker-read. 도구의 결과는 길고 말로 옮길 것이 없어 뺀다. */
function fromTranscript(r: Json): string {
  if (isObject(r.terminal)) return fromTerminal(r);
  const messages = isObject(r.transcript) ? rows(r.transcript.messages) : [];
  return lines(messages.map((m) => [m.role, rows(m.blocks).flatMap((b) => (b.type === "text" ? text(b.text) ?? [] : [])).join("\n")]));
}

function fromTerminal(r: Json): string {
  const tail = isObject(r.terminal) && Array.isArray(r.terminal.tail) ? r.terminal.tail : [];
  return tail.filter((l) => typeof l === "string").join("\n").trim();
}

function lines(said: [role: unknown, text: string | undefined][]): string {
  return said.flatMap(([role, s]) => (s === undefined || s.trim() === "" ? [] : [`${role === "user" ? "받은 말" : "한 말"}: ${s.trim()}`])).join("\n\n");
}

const RISKS = {
  delete: "삭제", push: "push나 PR", external: "외부로 보내기", indirect: "다른 세션에 지시하기", boundary: "진행 중인 작업을 멈추기", unclassified: "허용 목록에 없는 명령",
} as const;

function refusal(r: Exclude<Awaited<ReturnType<Runner["run"]>>, { ok: true }>): Failure {
  switch (r.reason) {
    case "refused":
      return r.decision.do === "approve"
        ? { ok: false, code: "needs_approval", why: `실행하지 않았다. ${RISKS[r.decision.class]}에 해당해 사용자의 승인이 있어야 한다. request_action에 있는 일이면 그것으로 승인을 받고, 없는 일이면 아직 지원하지 않는다고 말한다.` }
        : { ok: false, code: "blocked", why: `실행하지 않았다. 허용한 모양의 명령이 아니다: ${r.decision.why}` };
    case "read_only":
      return { ok: false, code: "blocked", why: "실행하지 않았다. 읽기 명령이 아니다." };
    case "missing":
      return { ok: false, code: "missing", why: "Orca 명령을 찾지 못했다. Orca가 설치되어 있는지, 설정의 bins.orca가 맞는지 확인해야 한다." };
    case "timeout":
      return { ok: false, code: "timeout", why: "Orca가 제때 답하지 않았다." };
    case "failed":
      return { ok: false, code: "failed", why: "Orca 명령을 실행하지 못했다." };
  }
}
