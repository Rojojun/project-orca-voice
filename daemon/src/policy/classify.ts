// 외부 명령의 분류(설계 8절). 데몬의 모든 외부 명령은 policy/run.ts의 Runner를 지나고, Runner는 여기서 "run"인 것만 실행한다.
// 목록에 없는 것은 막는 것이 기본이다. 새 명령은 플래그와 값의 모양까지 정해 ORCA에 더한다.
import { normalize } from "node:path";
import { isCard } from "../visual/render.ts";

/** cp, ps, find, node는 데몬이 사본을 뜨고 되돌리고, 워커가 살아 있는지 보고, 작업 폴더를 살피고, 훅을 미리 돌려 볼 때만 쓴다. */
export type Program = "orca" | "git" | "gh" | "curl" | "cp" | "ps" | "find" | "node";

/** read는 상태를 바꾸지 않는다. change는 되돌릴 수 있는 변경이라 묻지 않고 한다. */
export type SafeClass = "read" | "change";

/** 승인이 있어야 하는 이유 */
export type Risk = "delete" | "push" | "external" | "indirect" | "boundary" | "unclassified";

/** command는 기록에 적는 이름이다. 값은 담지 않는다. */
export type Decision =
  /** confined면 샌드박스에 가두어야만 실행한다. */
  | { do: "run"; class: SafeClass; command: string; confined?: true }
  | { do: "approve"; class: Risk; command: string }
  | { do: "block"; command: string; why: string };

/**
 * 데몬이 스스로 만든 것. 모양이 맞아도 여기에 없는 대상이면 허용하지 않는다.
 * 그래서 사용자의 터미널, 남이 띄운 워커, 보호되지 않은 세션에는 이 길로 갈 수 없다.
 */
export type Mine = {
  /** 데몬의 터미널(코디네이터의 주소) */
  desk: string | null;
  terminals: ReadonlySet<string>;
  dispatches: ReadonlySet<string>;
  /** 아직 답하지 않은, 데몬의 워커가 보낸 질문 */
  questions: ReadonlySet<string>;
  /** 터미널에서 실행할 명령. 데몬이 만든 글과 통째로 같아야 한다. */
  commands: ReadonlySet<string>;
  /** 워커를 띄우기 전에 적어 둔 git 폴더 */
  gitDirs: ReadonlySet<string>;
  /** 데몬만 쓰는 폴더. 지시문, 사본, 묶음이 여기에 있다. */
  store: string;
  /** 글을 보여 주는 화면 하나(visual/screen.ts). pages는 주소를 확인한, 그 화면을 연 탭이다. */
  screen?: { url: string; pages: ReadonlySet<string> };
};

// ---- 값의 모양. 모두 "-"로 시작할 수 없다. 그러면 플래그가 값 자리에 숨지 못한다. ----

const COUNT = /^[1-9]\d{0,3}$/;
const CURSOR = /^\w[\w.:=+/-]{0,499}$/;
const AGE = /^\d{1,3}[mhdw]$/;
/** search는 시각만 받는다. 시간대가 없으면 Orca가 거절한다. */
const SINCE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,3})?)?(?:Z|[+-](?:0\d|1[0-4]):[0-5]\d)$/;
const TERMINAL = /^term_[\w-]{1,80}$/;
const DISPATCH = /^ctx_\w{1,80}$/;
const RUN = /^run_\w{1,80}$/;
const TASK = /^task_\w{1,80}$/;
const SESSION = /^orca_session_id:[\w-]{1,80}$/;
/** 제어 문자, 보이지 않는 글자, 짝이 깨진 글자(\p{C})는 어디에도 받지 않는다. */
const WORKTREE = /^(?:id|identity|path|name|branch|folder|issue):[^\p{C}]{1,1000}$/u;
const REPO = /^(?:id|path|name):[^\p{C}]{1,1000}$/u;
const PATH = /^\/[^\p{C}]{1,1000}$/u;
const WORDS = /^[^\p{C}-][^\p{C}]{0,199}$/u;
const ID = /^\w[\w-]{0,79}$/;

type Spec = {
  class: SafeClass;
  /** 차례로 와야 하는 값 */
  args?: RegExp[];
  /** 값이 없는 플래그는 null */
  flags?: Record<string, RegExp | null>;
  /** 반드시 있어야 하는 플래그. 빠지면 orca가 "지금 터미널"처럼 엉뚱한 대상을 고를 수 있다. */
  need?: string[];
};

const read = (flags: Spec["flags"] = {}, more: Partial<Spec> = {}): Spec => ({ class: "read", flags, ...more });

/** 바로 실행하는 orca 명령의 전부. --json은 어디에나 붙일 수 있고, --environment처럼 다른 서버로 보내는 플래그는 어디에도 없다. */
const ORCA: Record<string, Spec> = {
  status: read(),
  search: read({ "--limit": COUNT, "--since": SINCE }, { args: [WORDS] }),
  ports: read({ "--worktree": WORKTREE }, { need: ["--worktree"] }),
  "worktree ps": read({ "--limit": COUNT, "--since": AGE }),
  "worktree list": read({ "--limit": COUNT, "--repo": REPO }),
  "worktree show": read({ "--worktree": WORKTREE }, { need: ["--worktree"] }),
  "agent list": read({ "--worktree": WORKTREE, "--state": /^(?:working|blocked|waiting|done)$/ }),
  "agent installed": read(),
  "agent show": read({}, { args: [SESSION] }),
  "agent read": read({ "--limit": COUNT }, { args: [SESSION] }),
  "terminal list": read({ "--worktree": WORKTREE, "--limit": COUNT }),
  "terminal show": read({ "--terminal": TERMINAL }, { need: ["--terminal"] }),
  "terminal read": read({ "--terminal": TERMINAL, "--limit": COUNT, "--cursor": CURSOR, "--screen": null }, { need: ["--terminal"] }),
  "orchestration worker-list": read({ "--run": RUN, "--limit": COUNT, "--cursor": CURSOR, "--full": null }),
  "orchestration worker-show": read({ "--dispatch": DISPATCH, "--full": null }, { need: ["--dispatch"] }),
  "orchestration worker-read": read({ "--dispatch": DISPATCH, "--limit": COUNT, "--cursor": CURSOR }, { need: ["--dispatch"] }),
  "orchestration run-list": read({ "--limit": COUNT, "--cursor": CURSOR }),
  "orchestration run-show": read({ "--id": RUN }, { need: ["--id"] }),
  "orchestration task-list": read({ "--run": RUN }, { need: ["--run"] }),
  "orchestration dispatch-show": read({ "--task": TASK }, { need: ["--task"] }),
  "orchestration inbox": read({ "--run": RUN, "--terminal": TERMINAL, "--limit": COUNT, "--full": null }),
  "repo list": read(),
  "repo show": read({ "--repo": REPO }, { need: ["--repo"] }),
  "repo search-refs": read({ "--repo": REPO, "--query": WORDS, "--limit": COUNT }, { need: ["--repo", "--query"] }),
  "project list": read(),
  "reference list": read({ "--worktree": WORKTREE }, { need: ["--worktree"] }),
  "tab list": read({ "--worktree": /^all$/ }),
  "automations list": read(),
  "automations show": read({}, { args: [ID] }),
  "automations runs": read({ "--id": ID, "--limit": COUNT }),
  "workspace cleanup preview": read(),
  "workspace cleanup report": read(),

  "file open": { class: "change", args: [PATH], flags: { "--worktree": WORKTREE, "--focus": null }, need: ["--worktree"] },
  "file diff": { class: "change", args: [PATH], flags: { "--worktree": WORKTREE, "--focus": null }, need: ["--worktree"] },
  "terminal switch": { class: "change", flags: { "--terminal": TERMINAL }, need: ["--terminal"] },
  "worktree activate": { class: "change", flags: { "--worktree": WORKTREE }, need: ["--worktree"] },
};

const TIMEOUT = /^[1-9]\d{2,5}$/;
const TITLE = /^[^\p{C}-][^\p{C}]{0,99}$/u;
const inside = (dir: string) => (v: string): boolean => PATH.test(v) && v === normalize(v) && v.startsWith(`${dir}/`);

type Check = (v: string) => boolean;
type MineSpec = { flags: Record<string, Check | null>; need: string[] };

/** 화면에서 부를 수 있는 식은 카드를 더하는 것과 카드로 옮겨 가는 것뿐이다. 값은 데몬이 만든 JSON 그대로여야 한다. */
function isScreenCall(v: string): boolean {
  if (/^ov\.focus\("[\w-]{1,40}"(?:,\d{13})?\)$/.test(v)) return true;
  const json = /^ov\.add\((.*)\)$/s.exec(v)?.[1];
  if (json === undefined) return false;
  try {
    const card: unknown = JSON.parse(json);
    return isCard(card) && JSON.stringify(card) === json;
  } catch {
    return false;
  }
}

/** 데몬이 만든 대상에만 하는 orca 명령. 하나라도 어긋나면 이 표에 없는 것으로 보고, 아래의 승인 대상으로 떨어진다. */
function orcaMine(m: Mine): Record<string, MineSpec> {
  const is = (r: RegExp): Check => (v) => r.test(v);
  const desk: Check = (v) => m.desk !== null && v === m.desk;
  const file = inside(m.store);
  const { screen } = m;
  const page: Check = (v) => screen !== undefined && screen.pages.has(v);
  return {
    ...(screen === undefined ? {} : {
      "tab create": { flags: { "--url": (v) => v === screen.url, "--worktree": is(/^id:[^\p{C}]{1,1000}$/u), "--split": is(/^right$/), "--focus": null }, need: ["--url", "--worktree"] },
      "tab switch": { flags: { "--page": page, "--focus": null }, need: ["--page"] },
      "tab close": { flags: { "--page": page }, need: ["--page"] },
      eval: { flags: { "--page": page, "--expression": isScreenCall }, need: ["--page", "--expression"] },
    }),
    "terminal create": { flags: { "--worktree": is(WORKTREE), "--title": is(TITLE), "--command": (v) => m.commands.has(v) }, need: ["--worktree", "--title", "--command"] },
    "terminal wait": { flags: { "--terminal": (v) => m.terminals.has(v), "--for": is(/^tui-idle$/), "--timeout-ms": is(TIMEOUT) }, need: ["--terminal", "--for"] },
    "terminal close": { flags: { "--terminal": (v) => m.terminals.has(v) || desk(v), "--tab": null }, need: ["--terminal"] },
    // 저장소의 준비 스크립트는 샌드박스 밖에서 돌므로 항상 건너뛴다.
    "worktree create": { flags: { "--repo": is(REPO), "--name": is(/^[\p{L}\p{N}][\p{L}\p{N}_-]{0,59}$/u), "--no-parent": null, "--setup": is(/^skip$/) }, need: ["--repo", "--name", "--no-parent", "--setup"] },
    "orchestration run-create": { flags: { "--from": desk, "--objective": is(TITLE) }, need: ["--from", "--objective"] },
    "orchestration worker-start": {
      flags: { "--from": desk, "--terminal": (v) => m.terminals.has(v), "--spec-file": file, "--task-title": is(TITLE), "--keep-open": null },
      need: ["--from", "--terminal", "--spec-file", "--task-title", "--keep-open"],
    },
    "orchestration send": {
      flags: { "--from": desk, "--to": (v) => v.startsWith("dispatch:") && m.dispatches.has(v.slice(9)), "--subject": is(TITLE), "--body-file": file },
      need: ["--from", "--to", "--subject", "--body-file"],
    },
    "orchestration reply": { flags: { "--from": desk, "--id": (v) => m.questions.has(v), "--body-file": file }, need: ["--from", "--id", "--body-file"] },
    "orchestration worker-stop": { flags: { "--dispatch": (v) => m.dispatches.has(v) }, need: ["--dispatch"] },
    "orchestration check": { flags: { "--terminal": desk, "--wait": null, "--timeout-ms": is(TIMEOUT) }, need: ["--terminal"] },
  };
}

/** 데몬이 부르는 모든 git에 붙는다. 워커가 바꾼 훅과 감시 프로그램이 샌드박스 밖에서 돌지 않게 한다. */
export const GIT_SAFE = ["-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false"] as const;
/** 사라진 브랜치를 묶음에서 되살릴 때의 옵션. 그 브랜치가 어느 작업 폴더의 현재 브랜치였어도 되살린다. */
export const BUNDLE_FETCH = ["--quiet", "--no-tags", "--no-write-fetch-head", "--no-recurse-submodules", "--no-auto-maintenance", "--update-head-ok"] as const;
/** 커밋을 세거나 견줄 때는 이름이 아니라 해시만 받는다. 이름은 그 사이에 다른 커밋을 가리킬 수 있다. */
const HASH = /^\^?(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
/** 병합할 PR을 읽을 때 받아 오는 것 */
export const PR_FIELDS = "number,state,headRefName,baseRefName,headRefOid";
/** 주소까지 적은 GitHub 저장소. 빠뜨리면 gh가 지금 폴더에서 짐작한다. */
export const GH_REPO = /^[a-z0-9][a-z0-9.-]{0,99}\/[\w.-]{1,100}\/[\w.-]{1,100}$/i;
const REF = /^refs\/[^\p{C}\s:*?[\\^~]{1,300}$/u;

function gitMine(args: readonly string[], m: Mine): Decision | null {
  const ok = (cls: SafeClass, name: string): Decision => ({ do: "run", class: cls, command: `git ${name}` });
  if (args[0] === "-C") {
    const want = ["rev-parse", "--path-format=absolute", "--git-dir", "--git-common-dir", "--show-toplevel"];
    return args.length === 7 && PATH.test(args[1]!) && want.every((w, i) => args[i + 2] === w) ? ok("read", "rev-parse") : null;
  }
  const head = args[0]?.startsWith("--git-dir=") && m.gitDirs.has(args[0].slice(10)) && GIT_SAFE.every((g, i) => args[i + 1] === g);
  if (!head) return null;
  const [name, ...rest] = args.slice(1 + GIT_SAFE.length);
  const store = inside(m.store);
  switch (name) {
    case "config":
      return rest.join(" ") === "--list --show-origin --includes -z" ? ok("read", "config") : null;
    case "for-each-ref":
      return rest.join("|") === "--format=%(refname) %(objectname)" ? ok("read", "for-each-ref") : null;
    case "fsck":
      return rest.join(" ") === "--connectivity-only --no-dangling --no-progress" ? ok("read", "fsck") : null;
    case "symbolic-ref":
      return rest.join(" ") === "--quiet HEAD" ? ok("read", "symbolic-ref") : null;
    case "rev-list":
      return rest.length > 1 && rest[0] === "--count" && rest.slice(1).every((r) => HASH.test(r)) ? ok("read", "rev-list") : null;
    case "update-ref": {
      // 올린 커밋까지 원격이 왔다고 적는다. 브랜치는 건드리지 않고, 다른 이름을 가리키는 것도 따라가지 않는다.
      const [flat, ref, hash, more] = rest;
      return flat === "--no-deref" && /^refs\/remotes\//.test(ref ?? "") && REF.test(ref!) && HASH.test(hash ?? "") && !hash!.startsWith("^") && more === undefined ? ok("change", "update-ref(원격 추적)") : null;
    }
    case "bundle":
      return rest.length === 3 && rest[0] === "create" && store(rest[1]!) && rest[2] === "--all" ? ok("read", "bundle create") : null;
    case "fetch": {
      // 묶음에서 사라진 이름만 되살린다. "+"가 없으므로 있는 브랜치를 되돌리지 않는다.
      const [from, spec] = rest.slice(-2);
      const flags = rest.slice(0, -2).join(" ") === BUNDLE_FETCH.join(" ");
      const [src, dst, more] = (spec ?? "").split(":");
      return flags && store(from ?? "") && src === dst && more === undefined && REF.test(src!) ? { do: "run", class: "change", command: "git fetch(사본)", confined: true } : null;
    }
    default:
      return null;
  }
}

function mine(program: Program, args: readonly string[], m: Mine): Decision | null {
  if (program === "git") return gitMine(args, m);
  if (program === "gh") {
    const [pr, view, n, flag, repo, json, fields, more] = args;
    const shaped = pr === "pr" && view === "view" && /^[1-9]\d{0,6}$/.test(n ?? "") && flag === "--repo" && GH_REPO.test(repo ?? "") && json === "--json" && fields === PR_FIELDS;
    return shaped && more === undefined ? { do: "run", class: "read", command: "gh pr view" } : null;
  }
  if (program === "ps") return args.join(" ") === "-axww -o command=" ? { do: "run", class: "read", command: "ps" } : null;
  if (program === "cp") {
    const [flags, from, to, more] = args;
    return flags === "-cRp" && PATH.test(from ?? "") && inside(m.store)(to ?? "") && more === undefined ? { do: "run", class: "read", command: "cp" } : null;
  }
  if (program === "find") {
    const [at, ...rest] = args;
    return PATH.test(at ?? "") && rest.join(" ") === "( -iname .git -o -type f -links +1 ) -print0" ? { do: "run", class: "read", command: "find" } : null;
  }
  if (program === "node") {
    const [file, arg] = args.length === 2 && inside(m.store)(args[0]!) ? args : [];
    if (arg === "--self-test") return { do: "run", class: "read", command: "node" };
    return file?.endsWith("/put-back.mts") && inside(m.store)(arg!) ? { do: "run", class: "change", command: "node(되돌리기)", confined: true } : null;
  }
  if (program !== "orca") return null;
  const table = orcaMine(m);
  const words = args[0] === "eval" ? 1 : 2;
  const command = args.slice(0, words).join(" ");
  if (args.slice(0, words).some((a) => a.includes(" ")) || !Object.hasOwn(table, command)) return null;
  const { flags, need } = table[command]!;
  const seen = new Set<string>();
  for (let i = words; i < args.length; i++) {
    const a = args[i]!;
    if (a === "--json" && !seen.has(a)) {
      seen.add(a);
      continue;
    }
    if (!Object.hasOwn(flags, a) || seen.has(a)) return null;
    seen.add(a);
    const check = flags[a]!;
    if (check !== null && !(args[i + 1] !== undefined && check(args[++i]!))) return null;
  }
  return need.every((n) => seen.has(n)) ? { do: "run", class: "change", command: `orca ${command}` } : null;
}

/** 승인 대상으로 이미 아는 명령. 여기에 없어도 막히며, 이 표는 이유를 바르게 말하기 위한 것이다. */
const RISKY: Record<Program, [prefix: string, risk: Risk][]> = {
  orca: [
    ["worktree rm", "delete"], ["worktree remove", "delete"], ["worktree delete", "delete"],
    ["workspace cleanup run", "delete"], ["orchestration reset", "delete"], ["automations remove", "delete"],
    ["automations delete", "delete"], ["artifacts delete", "delete"], ["artifacts rm", "delete"],
    ["artifacts share", "external"], ["artifacts update", "external"], ["skills share", "external"],
    ["tab create", "external"], ["goto", "external"], ["open-url", "external"],
    ["terminal send", "indirect"], ["agent send", "indirect"], ["agent launch", "indirect"], ["orchestration send", "indirect"],
    ["orchestration reply", "indirect"], ["orchestration dispatch", "indirect"], ["orchestration worker-start", "indirect"],
    ["automations create", "indirect"], ["automations edit", "indirect"], ["automations run", "indirect"],
    ["terminal close", "boundary"], ["orchestration worker-stop", "boundary"], ["orchestration worker-abandon", "boundary"],
  ],
  git: [
    ["push", "push"], ["update-ref --no-deref -d", "delete"], ["branch -d", "delete"], ["branch -D", "delete"], ["reset --hard", "delete"], ["clean", "delete"],
  ],
  gh: [["pr create", "push"], ["pr merge", "push"]],
  curl: [], cp: [], ps: [], find: [], node: [],
};

/** own은 워커를 다루는 코드만 넘긴다. 없으면 데몬이 만든 것이 없는 것과 같다. */
export function classify(program: Program, args: readonly string[], own?: Mine): Decision {
  // 타입을 어긴 값(모델이 만든 JSON 등)이 실행할 때 다른 글로 바뀌지 않게 한다.
  if (!Array.isArray(args) || args.length === 0 || !args.every((a) => typeof a === "string")) {
    return { do: "block", command: program, why: "인자가 글자의 목록이 아님" };
  }
  const allowed = own ? mine(program, args, own) : null;
  if (allowed) return allowed;
  if (args[0]!.startsWith("-") && program === "orca") {
    return { do: "block", command: program, why: "명령보다 플래그가 먼저 옴" };
  }
  if (program === "orca") {
    for (const words of [3, 2, 1]) {
      const command = args.slice(0, words).join(" ");
      // 한 인자에 빈칸을 넣은 "worktree ps"는 orca에게 다른 명령이다.
      if (args.length < words || args.slice(0, words).some((a) => a.includes(" ")) || !Object.hasOwn(ORCA, command)) continue;
      const why = violation(ORCA[command]!, args.slice(words));
      return why === null
        ? { do: "run", class: ORCA[command]!.class, command: `orca ${command}` }
        : { do: "block", command: `orca ${command}`, why };
    }
  }
  if (program === "orca" && isPrefix("terminal close", args) && args.includes("--all")) {
    return { do: "approve", class: "delete", command: "orca terminal close --all" };
  }
  // 데몬의 git은 폴더와 안전 옵션이 앞에 붙는다.
  const bare = program === "git" && args[0]!.startsWith("--git-dir=") && GIT_SAFE.every((g, i) => args[i + 1] === g) ? args.slice(1 + GIT_SAFE.length) : args;
  const known = RISKY[program].find(([prefix]) => isPrefix(prefix, bare));
  if (known) return { do: "approve", class: known[1], command: `${program} ${known[0]}` };
  return { do: "approve", class: program === "curl" ? "external" : "unclassified", command: program };
}

/** 허용한 명령의 나머지 인자가 정한 모양과 다르면 그 이유. 맞으면 null */
function violation(spec: Spec, rest: readonly string[]): string | null {
  const flags: Record<string, RegExp | null> = { ...spec.flags, "--json": null };
  const seen = new Set<string>();
  let values = 0;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith("-")) {
      const shape = spec.args?.[values++];
      if (!shape) return "정하지 않은 인자가 있음";
      if (!shape.test(a)) return `${values}번째 인자의 모양이 다름`;
      continue;
    }
    if (!Object.hasOwn(flags, a)) return "목록에 없는 플래그";
    if (seen.has(a)) return `${a}가 두 번 나옴`;
    seen.add(a);
    const shape = flags[a]!;
    if (shape === null) continue;
    const value = rest[++i];
    if (value === undefined || !shape.test(value)) return `${a}의 값이 없거나 모양이 다름`;
  }
  if (values < (spec.args?.length ?? 0)) return "인자가 모자람";
  const missing = spec.need?.find((n) => !seen.has(n));
  return missing === undefined ? null : `${missing}가 없음`;
}

function isPrefix(prefix: string, args: readonly string[]): boolean {
  return prefix.split(" ").every((w, i) => args[i] === w);
}

/** 읽기 명령의 이름. 음성 Claude에게 무엇을 부를 수 있는지 알려 줄 때 쓴다. */
export function readCommands(): string[] {
  return Object.entries(ORCA).filter(([, s]) => s.class === "read").map(([name, s]) => {
    const need = new Set(s.need);
    const flags = Object.entries(s.flags ?? {}).map(([f, shape]) => {
      const text = shape === null ? f : `${f} <${shape === SINCE ? "2026-01-31T09:00:00+09:00처럼 시간대까지 적은 시각" : shape === AGE ? "7d나 12h" : "값"}>`;
      return need.has(f) ? text : `[${text}]`;
    });
    return [name, ...(s.args ?? []).map(() => "<값>"), ...flags].join(" ");
  });
}
