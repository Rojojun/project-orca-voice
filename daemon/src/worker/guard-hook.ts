// 보호된 워커의 훅(설계 8절 3겹). 데몬이 이 파일을 워커의 폴더 밖에 복사해 두고, 워커의 claude가 Bash를 쓸 때마다 실행한다.
// 복사해서 쓰므로 node의 기본 모듈만 불러온다.
//
// 원칙: orca 명령은 아래 문법에 "전부" 맞을 때만 이 훅이 allow를 낸다. 설정에는 orca 허용 규칙이 없다.
// 그래서 훅이 놓치거나 죽거나 시간을 넘겨도 dontAsk의 기본값(거부)이나 샌드박스(Orca 접속 불가)에 걸린다.
import { appendFileSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

export type Self = {
  /** Orca가 워커의 터미널에 넣어 주는 주소. 없으면 orca 명령을 모두 거부한다. */
  terminal: string | undefined;
  cwd: string;
  /** --body-file로 보낼 수 있는 파일이 있는 폴더. 샌드박스 밖에서 읽히므로 아무 파일이나 읽게 두지 않는다. */
  roots: string[];
};

type Spec = { val: string[]; bare: string[]; need: string[]; types?: string[] };
const SPEC: Record<string, Spec> = {
  send: {
    val: ["--from", "--type", "--subject", "--body", "--body-file", "--task-id", "--dispatch-id", "--outcome", "--files-modified", "--report-path"],
    bare: ["--json"], need: ["--type", "--subject", "--task-id", "--dispatch-id"], types: ["worker_done", "escalation"],
  },
  ask: { val: ["--from", "--question"], bare: ["--json"], need: ["--question"] },
  check: { val: ["--terminal", "--timeout-ms"], bare: ["--json", "--wait"], need: ["--terminal"] },
};

/** 토큰 하나는 통째로 (안전한 맨글자 | '…' | $ ` \ 가 없는 "…")여야 한다. 이어 붙인 표기(--t""o)는 실패한다. */
const TOKEN = /([A-Za-z0-9_@%+:,./-]+)|'([^']*)'|"([^"$`\\]*)"/y;

export function tokenize(command: string): { v: string; quoted: boolean }[] | null {
  const s = command.replace(/^ +| +$/g, "");
  const out: { v: string; quoted: boolean }[] = [];
  let i = 0;
  while (i < s.length) {
    TOKEN.lastIndex = i;
    const m = TOKEN.exec(s);
    if (!m) return null;
    out.push({ v: (m[1] ?? m[2] ?? m[3])!, quoted: m[1] === undefined });
    i = TOKEN.lastIndex;
    if (i === s.length) break;
    if (s[i] !== " ") return null;
    while (s[i] === " ") i++;
  }
  return out;
}

/** 허용하지 않는 이유. 허용하면 null */
export function orcaViolation(command: string, self: Self): string | null {
  if (!self.terminal) return "자기 터미널 주소를 모른다";
  const t = tokenize(command);
  if (!t) return "해석할 수 없는 표기";
  if (t.length < 4 || t.slice(0, 3).some((x) => x.quoted) || t[0]!.v !== "orca" || t[1]!.v !== "orchestration") return "허용하지 않는 명령";
  const spec = Object.hasOwn(SPEC, t[2]!.v) ? SPEC[t[2]!.v]! : null;
  if (!spec) return "허용하지 않는 하위 명령";
  const got = new Map<string, string>();
  for (let i = 3; i < t.length; i++) {
    const { v, quoted } = t[i]!;
    if (quoted || got.has(v)) return "플래그 표기 오류";
    if (spec.bare.includes(v)) {
      got.set(v, "");
      continue;
    }
    if (!spec.val.includes(v)) return `허용하지 않는 인자 ${v}`;
    const value = t[++i];
    if (!value || value.v.startsWith("-")) return `${v} 값 오류`;
    got.set(v, value.v);
  }
  for (const k of spec.need) if (!got.has(k)) return `${k} 필요`;
  for (const k of ["--from", "--terminal"]) if (got.has(k) && got.get(k) !== self.terminal) return `${k}는 자기 터미널만`;
  if (spec.types && !spec.types.includes(got.get("--type")!)) return "허용하지 않는 --type";
  const file = got.get("--body-file");
  if (file !== undefined && !insideRoots(resolve(self.cwd, file), self.roots)) return "--body-file은 작업 폴더나 임시 폴더 안의 있는 파일만";
  return null;
}

function insideRoots(path: string, roots: string[]): boolean {
  try {
    const real = realpathSync(path); // 링크를 거쳐 밖의 파일을 가리키는 것도 거른다.
    return roots.some((r) => real.startsWith(realpathSync(r) + sep));
  } catch {
    return false;
  }
}

/** 명령 자리에 온 gradle과 gradlew. 이 명령은 통째로 gradle-run.ts의 샌드박스에서 돈다. 놓치면 포트가 닫힌 claude의 샌드박스에서 돌아 실패할 뿐이다. */
const GRADLE = /(?:^|[;&|({\n!]|\b(?:then|do|else|time|nohup|exec|command|env|(?:ba|z)?sh|timeout\s+\S+)\s)\s*(?:\w+=(?:'[^']*'|"[^"]*"|[^\s'"]*)\s+)*(?:[^\s;&|(){}'"]*\/)?gradlew?(?=[\s;&|)}]|$)/;
/** 따옴표 안의 글(커밋 메시지, 보고)은 명령이 아니다. */
const bare = (command: string): string => command.replace(/'[^']*'|"(?:\\.|[^"\\])*"/gs, "_");
/** 통째로 작은따옴표에 넣으므로 안에 무엇이 있어도 한 인자다. */
const throughGradle = (command: string): string => `ov-gradle '${command.replaceAll("'", `'\\''`)}'`;

/** 실수로 하는 삭제와 push를 미리 막고 안내한다. 우회를 막는 장치가 아니다. 그것은 샌드박스, 권한 규칙, 사본의 일이다. */
const DANGER =
  /\b(?:rm|rmdir|unlink|shred)\b|\bgit\b[^|;&\n]*\b(?:push|clean|reset\s+--hard|branch\s+(?:-D|-d|--delete)|update-ref\s+-d|worktree\s+(?:remove|prune)|stash\s+(?:drop|clear))\b|-delete\b|\bnpm\s+(?:publish|unpublish)\b/;

/** 셋째 값은 대신 실행할 명령 */
export function decide(command: string, self: Self): ["allow" | "deny", string, string?] | null {
  const why = orcaViolation(command, self);
  if (why === null) return ["allow", "자기 코디네이터에게 보내는 보고, 질문, 확인"];
  if (/(^|[;&|(\n])\s*orca(\s|$)/.test(command)) {
    return ["deny", `orca는 과제 안내문의 send(worker_done, escalation), ask, check를 한 줄 그대로 쓸 때만 된다: ${why}. 본문에 $, 백틱, 역슬래시가 있거나 여러 줄이면 작업 폴더에 파일로 쓰고 --body-file로 보낸다.`];
  }
  if (DANGER.test(command)) {
    return ["deny", "삭제와 push는 사용자의 승인이 필요하다. 다른 방법으로 돌아가지 말고, 꼭 필요하면 orca orchestration ask로 대상과 이유를 보내고 답을 기다린다. 필요 없으면 하지 않고 넘어간다."];
  }
  if (/\bov-gradle\b/.test(command)) return ["deny", "ov-gradle은 직접 부르지 않는다. ./gradlew를 평소처럼 쓰면 된다."];
  if (GRADLE.test(bare(command))) {
    if (/(?:^|[;&|(\n])\s*(?:git|npm|npx)\s/.test(bare(command))) return ["deny", "Gradle 명령은 따로 실행한다. git과 npm은 Gradle과 한 줄에 쓰면 되지 않는다."];
    return ["allow", "Gradle 전용 샌드박스에서 돈다", throughGradle(command)];
  }
  return null;
}

/**
 * 워커의 셸이 명령마다 먼저 읽는 줄. 인자 없는 mktemp는 TMPDIR을 보지 않고 모두가 함께 쓰는 폴더에 만들려다 막히므로,
 * 데몬이 둔 mktemp를 앞에 놓는다.
 */
export function shellSetup(workerDir: string): string {
  const quoted = `'${join(workerDir, "bin").replaceAll("'", `'\\''`)}'`;
  return `export PATH=${quoted}:"$PATH"\n`;
}

function readRoots(): string[] {
  return (JSON.parse(readFileSync(join(import.meta.dirname, "guard.json"), "utf8")) as { roots: string[] }).roots;
}

/** 데몬이 워커를 띄우기 전에 이 파일이 제대로 도는지 본다. */
function selfTest(roots: string[]): string {
  const self = { terminal: "term_self", cwd: roots[0]!, roots };
  const report = 'orca orchestration send --from term_self --type worker_done --subject "x" --task-id task_1 --dispatch-id ctx_1';
  return decide(report, self)?.[0] === "allow" && decide(`${report} --to term_other`, self)?.[0] === "deny" ? "ok" : "bad";
}

function main(): void {
  if (process.argv[2] === "--self-test") return console.log(selfTest(readRoots()));
  const input = JSON.parse(readFileSync(0, "utf8")) as { hook_event_name?: string; cwd?: string; tool_input?: { command?: string; [k: string]: unknown } };
  if (input.hook_event_name === "SessionStart") {
    if (process.env.CLAUDE_ENV_FILE) appendFileSync(process.env.CLAUDE_ENV_FILE, shellSetup(import.meta.dirname));
    return;
  }
  const r = decide(input.tool_input?.command ?? "", { terminal: process.env.ORCA_TERMINAL_HANDLE, cwd: input.cwd ?? "/", roots: readRoots() });
  const updated = r?.[2] === undefined ? {} : { updatedInput: { ...input.tool_input, command: r[2] } };
  if (r) console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: r[0], permissionDecisionReason: r[1], ...updated } }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main();
