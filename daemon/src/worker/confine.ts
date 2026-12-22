// 작업 폴더 안이라도 워커가 쓰지 못하는 곳(SoT A6). 샌드박스 밖의 프로그램이 시키지 않아도 읽어서 실행하는 파일이다.
// Orca와 셸은 폴더를 보여 주기만 해도 git status를 부르고, 편집기와 다른 에이전트는 폴더를 열면 설정에 적힌 명령을 실행한다.
//
// 규칙은 claude의 설정에 넣는 무늬로 적는다. claude 2.1.355는 이것을 sandbox-exec의 정규식으로 바꾸며, 확인한 성질은 이렇다.
// - 무늬가 가리키는 것의 아래까지 늘 함께 막는다. "이 이름만"은 적을 수 없다.
// - [abc]와 범위는 되지만 "~가 아닌 글자"는 되지 않는다. 그래서 .git이 아닌 이름을 아래처럼 풀어 적는다.
// - 대소문자를 가린다. 이 맥의 파일 시스템은 가리지 않으므로 여기서 풀어 적는다.
import { lstatSync, statSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import type { Mine } from "../policy/classify.ts";
import { findRepo } from "../policy/git.ts";
import type { Git, GitPlace } from "../policy/git.ts";
import type { Runner } from "../policy/run.ts";
import { realest } from "../policy/secrets.ts";

/** 작업 폴더의 맨 위에서만 막는다. npm 패키지에도 .claude가 들어 있어, 아래까지 막으면 npm install이 깨진다. 아래쪽은 끝난 뒤에 견주어 알린다. */
const AUTORUN = [
  "orca.yaml", "orca.yml", ".orca", ".husky", ".githooks", ".claude", ".mcp.json", ".codex", ".cursor", ".gemini", ".opencode", "opencode.json", "opencode.jsonc", ".windsurf", ".kiro", ".continue",
  ".vscode", ".idea", ".zed", ".fleet", ".devcontainer", ".envrc", ".mise", ".mise.toml", "mise.toml", ".exrc", ".nvimrc", ".nvim.lua", ".lldbinit", ".gdbinit", ".dir-locals.el",
];

/** 하위 폴더에 있어도 그 폴더를 열면 실행될 수 있는 설정 */
export const AUTORUN_FILE = new RegExp(`(?:^|/)(?:${AUTORUN.map((n) => n.replaceAll(".", "\\.")).join("|")})(?:/|$)`, "i");

/** 파일 시스템이 한 글자로 여기는 것들. K는 k와, ſ는 s와, ﬁ는 fi와 같은 이름이 된다(APFS에서 확인). */
const FOLDS: [string, string[]][] = [["ffi", ["ﬃ"]], ["ffl", ["ﬄ"]], ["ff", ["ﬀ"]], ["fi", ["ﬁ"]], ["fl", ["ﬂ"]], ["st", ["ﬆ", "ﬅ"]], ["ss", ["ß", "ẞ"]], ["k", ["\u212a"]], ["s", ["ſ"]]];

/** 대소문자를 가리지 않는 무늬. 접히는 글자가 있으면 여러 개가 된다. */
export function anyCase(name: string): string[] {
  if (name === "") return [""];
  const out: string[] = [];
  const first = name[0]!;
  const plain = /[a-z]/i.test(first) ? `[${first.toLowerCase()}${first.toUpperCase()}]` : first;
  for (const rest of anyCase(name.slice(1))) out.push(plain + rest);
  for (const [from, to] of FOLDS) {
    if (!name.toLowerCase().startsWith(from)) continue;
    for (const rest of anyCase(name.slice(from.length))) out.push(...to.map((t) => t + rest));
  }
  return out;
}

/** 첫 바이트가 ASCII가 아닌 모든 글자. 정규식이 바이트로 견주므로 앞 글자의 끝 바이트(80)부터 뒤 글자의 첫 바이트(F4)까지가 된다. */
const WIDE = "\u0400-\u{100000}";
const HEAD = "[hH][eE][aA][dD]";
const GIT = ".[gG][iI][tT]";
/**
 * 그 글자를 뺀 모든 글자. 정규식 엔진이 대소문자를 접어 견주면서 글자 구간을 가로지르는 범위(0-~)를 틀리게 풀고, "a--0"은 "-"부터 "0"까지로 읽는다.
 * 그래서 구간을 끊고 "-"를 맨 앞에 둔다. ASCII의 모든 첫 글자로 맞춰 보았다.
 */
const but = (skip: string): string => {
  const letters = skip === "." ? "a-z" : [["a", String.fromCharCode(skip.charCodeAt(0) - 1)], [String.fromCharCode(skip.charCodeAt(0) + 1), "z"]].map(([a, z]) => `${a}-${z}`).join("");
  return `[${skip === "." ? "-\u0001-," : "\u0001-."}0-@[-\`${letters}{-\u007f${WIDE}]`;
};
/** 맨 위의 이름 가운데 .git이 아닌 것 전부 */
const NOT_GIT = [`${but(".")}*`, `.${but("g")}*`, `.[gG]${but("i")}*`, `.[gG][iI]${but("t")}*`, `${GIT}?*`, ".[gG]", ".[gG][iI]"];

/**
 * 그 폴더 아래에 저장소를 만들지 못하게 한다. 작업 폴더 밖에서 워커가 쓸 수 있는 곳에도 쓴다.
 * 샌드박스는 옮길 때 옮기는 이름만 보고 폴더 안은 보지 않으므로, 다른 곳에서 만든 저장소를 mv로 들여오는 것은 작업 폴더의 규칙으로 막을 수 없다.
 */
export const noRepos = (root: string): string[] => [`${root}/**/${GIT}`, `${root}/**/${HEAD}`];

export type Place = { dir: string; git: Pick<GitPlace, "gitDir" | "commonDir"> | null; /** 저장소의 설정이 부르는 스크립트 */ called?: string[] };

/** 워커가 쓰지 못하는 곳의 전부. claude의 설정, Gradle의 샌드박스, 되돌리기의 샌드박스가 함께 쓴다. */
export function sealed({ dir, git, called = [] }: Place): string[] {
  // 작업 폴더가 원본 저장소이면 .git이 그 안에 있다. 커밋하려면 그 안에는 쓸 수 있어야 한다.
  const main = git !== null && git.commonDir === join(dir, ".git");
  // 새 저장소를 만들거나 하위 저장소를 고치지 못하게 한다. git은 .git이라는 이름이나, HEAD가 든 폴더를 저장소로 본다.
  const repos = main
    ? [`${dir}/*/**/${GIT}`, `${dir}/${HEAD}`, ...NOT_GIT.map((n) => `${dir}/${n}/**/${HEAD}`)]
    : noRepos(dir);
  return [...repos, ...(git === null ? [] : inGit(git, main)), ...AUTORUN.flatMap(anyCase).map((n) => `${dir}/${n}`), ...called];
}

function inGit({ gitDir, commonDir }: Pick<GitPlace, "gitDir" | "commonDir">, main: boolean): string[] {
  // commondir는 설정을 읽을 폴더를, gitdir는 작업 폴더를 바꾼다. modules에는 서브모듈의 저장소가 있다. 새 작업 공간의 서브모듈은 그 작업 공간의 것에 있다.
  const calls = ["config", "config.lock", "config.worktree", "config.worktree.lock", "commondir", "gitdir", "modules"];
  // 기록 안에서 .git이 든 폴더를 만들어 작업 폴더로 옮기는 길도 막는다. git은 여기에 그런 이름을 만들지 않는다.
  const shared = [...[...calls, "hooks", "info", "remotes", "branches", "objects/info/alternates", "objects/info/http-alternates"].map((f) => join(commonDir, f)), `${commonDir}/**/${GIT}`];
  if (main) return [...shared, join(commonDir, "worktrees")];
  // 새 작업 공간의 워커는 원본의 현재 브랜치와 인덱스를 쓸 일이 없다.
  return [...shared, ...["HEAD", "HEAD.lock", "index", "index.lock", "logs/HEAD"].map((f) => join(commonDir, f)), ...(gitDir === commonDir ? [] : calls.map((f) => join(gitDir, f)))];
}

/** 무늬를 claude와 같은 뜻의 정규식으로 바꾼다. 데몬이 직접 만드는 샌드박스에 쓴다. */
export function toRegex(glob: string): string {
  const quoted = glob.replace(/\[[^\]]+\]|\*\*\/|\*|\?|[.+^$(){}|\\[\]]/gu, (m) => (m.length > 1 && m[0] === "[" ? m : m === "**/" ? "(.*/)?" : m === "*" ? "[^/]*" : m === "?" ? "[^/]" : `\\${m}`));
  return `^${quoted}(/.*)?$`;
}

const text = (s: string): string => `"${s.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;

/** sandbox-exec의 규칙. 적은 곳에만 쓸 수 있고 접속은 하지 못한다. 링크를 거치면 풀린 경로로 견주므로, 밖으로도 다른 파일로도 새지 않는다. */
export function writeOnly(open: { exact?: Iterable<string>; under?: Iterable<string> }, shut: string[] = []): string {
  const rules = [...[...(open.exact ?? [])].map((p) => `(literal ${text(p)})`), ...[...(open.under ?? [])].map((p) => `(subpath ${text(p)})`), '(literal "/dev/null")'];
  const no = shut.map((g) => `(regex ${text(toRegex(g))})`);
  return `(version 1)\n(allow default)\n(deny network*)\n(deny file-write*)\n(allow file-write* ${rules.join("\n  ")})\n${no.length > 0 ? `(deny file-write* ${no.join("\n  ")})\n` : ""}`;
}

// ---- 띄우기 전에 살피기 ----

/** 한 작업 폴더를 다루는 데 드는 것 */
export type Ground = { runner: Runner; own: () => Mine; dir: string; place: GitPlace | null; gitAt: (p: GitPlace) => Git };

export type Survey = {
  /** 하위 저장소. 서브모듈도 든다. */
  nested: GitPlace[];
  /** 저장소의 설정이 부르는, 작업 폴더 안의 스크립트 */
  called: string[];
};

/** 실행할 명령이나 그 위치를 적는 git 설정 */
const CALLS = /^(?:core\.(?:hookspath|fsmonitor|sshcommand|editor|pager|askpass|gitproxy)|sequence\.editor|(?:diff|difftool|merge|mergetool|filter|gpg|trailer|browser|man)\..+|credential\..*helper|pager\..+|alias\..+|(?:remote|submodule)\..*\.(?:uploadpack|receivepack|vcs|update)|include\.path|includeif\..*\.path)$/i;

/** 띄우면 안 되는 이유를 돌려주거나, 보호 설정과 사본을 만들 때 알아야 할 것을 돌려준다. */
export async function survey({ runner, own, dir, place, gitAt }: Ground): Promise<{ ok: true; found: Survey } | { ok: false; why: string }> {
  const seen: string[] = [];
  for (const at of [dir, ...(place !== null && !inside(dir, place.commonDir) ? [place.commonDir] : [])]) {
    // 읽을 수 없는 폴더가 있으면 find가 1로 끝난다. 그런 폴더가 있으면 사본도 만들 수 없어 뒤에서 멈춘다.
    const r = await runner.run("find", [at, "(", "-iname", ".git", "-o", "-type", "f", "-links", "+1", ")", "-print0"], "read", { own: own(), timeoutMs: 60_000 });
    if (!r.ok) return { ok: false, why: "작업 폴더를 살피지 못해 워커를 띄우지 않았다." };
    seen.push(...r.stdout.split("\0").filter(Boolean));
  }
  const linked = linkedOutside(seen);
  if (linked !== null) {
    const how = /\/objects\/(?:pack|[0-9a-f]{2})\//.test(linked) ? "이 맥 안에서 복제한 저장소라서 그렇다. 그 저장소에서 git repack -a -d를 하면 풀린다." : `이어진 파일: ${linked}`;
    return { ok: false, why: `이 폴더의 파일이 다른 폴더의 파일과 하드링크로 이어져 있어, 워커가 고치면 밖의 파일도 바뀐다. 그래서 띄우지 않았다. ${how}` };
  }
  const nested: GitPlace[] = [];
  for (const p of seen) {
    if (!/\/\.git$/i.test(p) || dirname(p) === dir || !inside(dir, p)) continue;
    const at = await findRepo(runner, own(), dirname(p)); // 깨진 .git이면 위쪽의 저장소를 찾는다. 그런 것은 git이 읽지 않는다.
    if (at !== null && at.top === dirname(p)) nested.push(at);
  }
  const called = new Set<string>();
  for (const at of [...(place ? [place] : []), ...nested]) {
    const r = await gitAt(at).run(["config", "--list", "--show-origin", "--includes", "-z"]);
    if (!r.ok) return { ok: false, why: `저장소의 git 설정을 확인하지 못해 워커를 띄우지 않았다. ${r.why}` };
    for (const path of calledBy(r.out, at)) if (inside(dir, path) && !inside(at.commonDir, path)) called.add(path);
  }
  if (called.has(dir) || [...called].some((p) => /[*?[\](){}!\\]/.test(p))) {
    return { ok: false, why: "저장소의 git 설정이 작업 폴더 전체나 이름에 특수 문자가 든 파일을 실행하게 되어 있어, 워커가 고친 것이 보호 밖에서 실행될 수 있다. 그래서 띄우지 않았다." };
  }
  return { ok: true, found: { nested, called: [...called] } };
}

export const inside = (outer: string, inner: string): boolean => inner === outer || inner.startsWith(outer + sep);

/** 이 폴더들 밖에도 이름이 있는 파일. Rust의 target처럼 안에서만 이어진 것은 괜찮다. */
function linkedOutside(paths: string[]): string | null {
  const files = new Map<string, { left: number; path: string }>();
  for (const path of paths) {
    const s = lstatSync(path, { throwIfNoEntry: false });
    if (!s?.isFile() || s.nlink < 2) continue;
    const key = `${s.dev}:${s.ino}`;
    const f = files.get(key) ?? { left: s.nlink, path };
    f.left--;
    files.set(key, f);
  }
  return files.values().find((f) => f.left > 0)?.path ?? null;
}

/** 설정에 적힌 명령에서, 있는 파일을 가리키는 낱말. 불러올 설정 파일은 아직 없어도 센다. */
function calledBy(list: string, { gitDir, top }: GitPlace): string[] {
  const out: string[] = [];
  const parts = list.split("\0");
  for (let i = 0; i + 1 < parts.length; i += 2) {
    const [origin, entry] = [parts[i]!, parts[i + 1]!];
    const cut = entry.indexOf("\n");
    const key = cut < 0 ? entry : entry.slice(0, cut);
    if (cut < 0 || !CALLS.test(key)) continue;
    const value = entry.slice(cut + 1);
    const include = /^include/i.test(key);
    const from = include && origin.startsWith("file:") ? dirname(resolve(gitDir, origin.slice(5))) : top;
    for (const word of include || /hookspath$/i.test(key) ? [value] : value.split(/[\s"'`;|&()<>=]+/)) {
      if (word === "" || word.startsWith("~")) continue;
      const path = realest(resolve(from, word));
      if (include || statSync(path, { throwIfNoEntry: false }) !== undefined) out.push(path);
    }
  }
  return out;
}
