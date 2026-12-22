// 워커마다 만드는 보호 설정(설계 8절 3겹). 워커가 쓸 수 있는 곳은 작업 폴더, 자기 임시 폴더, 패키지 캐시뿐이다.
import { chmodSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve, sep } from "node:path";
import { noRepos, toRegex } from "./confine.ts";
import { GRADLE_DOMAINS } from "./gradle-run.ts";
import type { GradleGuard } from "./gradle-run.ts";

/** 워커에게 주는 도구의 전부. 다른 세션에 말을 걸거나 예약 실행을 하는 도구를 빼서, Bash 훅을 거치지 않는 길을 없앤다. */
export const WORKER_TOOLS = "Bash,Read,Glob,Grep,Edit,Write";

export type GuardOptions = {
  /** 작업 폴더. 실제 경로 */
  dir: string;
  /** 사용자가 말한 경로. 링크를 거쳤으면 dir과 다르다. */
  asked?: string;
  /** 작업 폴더 안에서도 쓰지 못하는 곳(confine.ts의 sealed) */
  shut: string[];
  /** 이 워커의 설정, 훅, 사본을 두는 폴더. 워커는 쓸 수 없다. */
  workerDir: string;
  dataDir: string;
  home: string;
  uid: number;
  bins: { node: string; claude: string };
  model: string;
  effort: string;
  allowedDomains: string[];
  /** 짧은 임시 폴더를 만들 곳 */
  tmpRoot?: string;
};

export type Guard = { settings: string; script: string; hook: string; tmp: string };

/** 규칙에서 특별한 뜻을 갖는 글자가 경로에 있으면 규칙의 뜻이 달라질 수 있다. */
const RULE_CHARS = /[*?[\](){}!\\]/;
/**
 * claude는 임시 폴더의 경로가 길면 CLAUDE_CODE_TMPDIR을 샌드박스에 쓰지 않고 공용 폴더로 돌아간다(2.1.355에서 확인).
 * 확인한 짧은 길이는 26자(/private/tmp/ov-XXXXXX/claude-501)이고, 60자쯤이면 돌아갔다.
 */
const TMP_MAX = 32;

/** 읽어서 얻을 것이 비밀뿐인 곳. Orca의 폴더에는 Orca에 명령할 수 있는 토큰이, 그 아래 줄에는 패키지를 게시하거나 push할 수 있는 토큰이 있다. */
const HIDDEN = [
  ".ssh", ".aws", ".gnupg", ".config/gcloud", ".netrc", "Library/Application Support/orca",
  ".npmrc", ".docker/config.json", ".config/gh", ".codex/auth.json", ".gradle/gradle.properties", ".gradle/init.d", ".gradle/init.gradle", ".gradle/init.gradle.kts",
  ".m2/settings.xml", ".m2/settings-security.xml",
];
/** 셸 설정에서 물려받아도 워커에게 주지 않는 게시 토큰 */
const PUBLISH_ENV = ["NPM_TOKEN", "NPM_AUTH_TOKEN", "NODE_AUTH_TOKEN", "GRADLE_PUBLISH_KEY", "GRADLE_PUBLISH_SECRET", "GH_TOKEN", "GITHUB_TOKEN"];

/** 작업 폴더의 설정에 게시 토큰이 그대로 적혀 있으면 그 파일. 워커는 작업 폴더를 읽을 수 있어 가릴 수 없다. ${NPM_TOKEN}처럼 이름만 적은 것은 괜찮다. */
export function publishToken(dir: string, depth = 4): string | null {
  const shapes: Record<string, RegExp> = {
    ".npmrc": /^[^#;\n]*(?:_authToken|_auth|_password)\s*=\s*["']?(?!\$\{|\s|["']|$)/im,
    "gradle.properties": /^\s*gradle\.publish\.(?:key|secret)\s*[=:]\s*\S/m,
  };
  const look = (at: string, left: number): string | null => {
    for (const e of readdirSync(at, { withFileTypes: true })) {
      const path = join(at, e.name);
      try {
        if (Object.hasOwn(shapes, e.name) && shapes[e.name]!.test(readFileSync(path, "utf8"))) return relative(dir, path);
        const inner = e.isDirectory() && left > 0 && e.name !== "node_modules" && e.name !== ".git" ? look(path, left - 1) : null;
        if (inner !== null) return inner;
      } catch {} // 읽을 수 없는 것은 워커도 읽지 못한다.
    }
    return null;
  };
  return look(dir, depth);
}

/** 띄우면 안 되는 폴더면 그 이유 */
export function refuseDir(dir: string, o: Pick<GuardOptions, "dataDir" | "home">): string | null {
  const contains = (outer: string, inner: string): boolean => inner === outer || inner.startsWith(outer === sep ? sep : outer + sep);
  if (RULE_CHARS.test(dir)) return "폴더 이름에 괄호나 별표 같은 글자가 있어 보호 설정을 만들 수 없다.";
  if (contains(dir, o.home)) return "홈 폴더 전체나 그 위의 폴더에서는 워커를 띄우지 않는다. 그 안의 폴더를 정해야 한다.";
  for (const own of [o.dataDir, join(o.home, ".claude"), join(o.home, "Library"), join(o.home, ".ssh")]) {
    if (contains(own, dir) || contains(dir, own)) return "앱의 설정과 기록이 있는 폴더라 워커를 띄우지 않는다.";
  }
  return null;
}

export function makeSettings(o: GuardOptions, tmp: string, cache: string, hook: string): object {
  const { uid, home, dir } = o;
  const roots = [...new Set([dir, ...(o.asked === undefined ? [] : [resolve(o.asked)])])];
  const run = `${quote(o.bins.node)} ${quote(hook)}`;
  // claude의 샌드박스가 늘 열어 두는, 다른 세션과 함께 쓰는 폴더. 거부가 허용보다 앞선다.
  const shared = [`/private/tmp/claude-${uid}`, `/tmp/claude-${uid}`, "/private/tmp/claude", "/tmp/claude", join(home, ".npm/_logs"), join(home, ".claude/debug")];
  const hidden = hiddenFrom(o);
  return {
    permissions: {
      defaultMode: "dontAsk",
      allow: ["Read", "Glob", "Grep", ...roots.map((r) => `Edit(/${r}/**)`)],
      deny: [...hidden.flatMap((p) => [`Read(/${p})`, `Read(/${p}/**)`]), ...o.shut.flatMap((p) => [`Edit(/${p})`, `Edit(/${p}/**)`])],
    },
    sandbox: {
      enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, autoAllowBashIfSandboxed: true,
      excludedCommands: ["orca *", "ov-gradle *"],
      // 켜면 모든 로컬 포트로 나갈 수 있고 고를 수는 없다. 포트가 필요한 Gradle은 gradle-run.ts의 더 좁은 샌드박스에서 돈다.
      network: { allowedDomains: o.allowedDomains, allowLocalBinding: false },
      filesystem: { allowWrite: [cache, tmp], denyWrite: [...shared, ...o.shut, ...[cache, tmp].flatMap(noRepos)], denyRead: hidden },
    },
    // 사용자의 npm 설정에는 게시 토큰이 있다. 읽지 못하게 막기만 하면 npm이 오류로 끝나므로 빈 곳을 보게 한다. npm은 두 자리에 같은 파일을 받지 않는다.
    env: { npm_config_cache: join(cache, "npm"), npm_config_userconfig: "/dev/null", npm_config_globalconfig: join(o.workerDir, "npmrc") },
    hooks: {
      PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: run, timeout: 10 }] }],
      SessionStart: [{ hooks: [{ type: "command", command: run, timeout: 10 }] }],
      SessionEnd: [{ hooks: [{ type: "command", command: `${quote(o.bins.node)} ${quote(join(o.workerDir, "gradle-run.mts"))} --stop`, timeout: 10 }] }],
    },
  };
}

function hiddenFrom(o: GuardOptions): string[] {
  return [...HIDDEN.map((p) => join(o.home, p)), ...["conversation.log", "actions", "deleted"].map((n) => join(o.dataDir, n))];
}

/** 패키지 캐시. npx와 빌드는 캐시에 있는 코드를 실행하므로 워커끼리 함께 쓰지 않는다. */
export const cacheOf = (dataDir: string, id: string): string => join(dataDir, "cache/workers", id);

/** 워커의 폴더에 설정, 훅, 실행 스크립트를 만든다. */
export function writeGuard(o: GuardOptions): Guard {
  const id = basename(o.workerDir);
  const cache = cacheOf(o.dataDir, id);
  for (const d of [join(cache, "npm"), join(o.workerDir, "bin")]) mkdirSync(d, { recursive: true, mode: 0o700 });
  const tmp = makeTmp(o);
  const hook = join(o.workerDir, "guard-hook.mts"); // 작업 폴더가 이 저장소여도 워커가 훅을 고칠 수 없게 복사본을 쓴다.
  copyFileSync(join(import.meta.dirname, "guard-hook.ts"), hook);
  copyFileSync(join(import.meta.dirname, "gradle-run.ts"), join(o.workerDir, "gradle-run.mts"));
  copyFileSync(join(import.meta.dirname, "port-agent.c"), join(o.workerDir, "port-agent.c"));
  const settings = join(o.workerDir, "settings.json");
  writeFileSync(settings, JSON.stringify(makeSettings(o, tmp, realpathSync(cache), hook), null, 1), { mode: 0o600 });
  const gradle: GradleGuard = {
    shut: o.shut.map(toRegex),
    id, dir: o.dir, tmp, home: o.home, dataDir: realpathSync(o.dataDir), domains: [...o.allowedDomains, ...GRADLE_DOMAINS],
    hidden: [...hiddenFrom(o), ...[".claude", ".claude.json", "Library/Keychains"].map((p) => join(o.home, p))],
  };
  writeFileSync(join(o.workerDir, "guard.json"), JSON.stringify({ roots: [o.dir, tmp], gradle }), { mode: 0o600 });
  writeFileSync(join(o.workerDir, "npmrc"), "");
  const bins = { mktemp: MKTEMP, "ov-gradle": `#!/bin/sh\nexec ${quote(o.bins.node)} ${quote(join(o.workerDir, "gradle-run.mts"))} "$@"\n` };
  for (const [name, text] of Object.entries(bins)) {
    writeFileSync(join(o.workerDir, "bin", name), text);
    chmodSync(join(o.workerDir, "bin", name), 0o755);
  }
  const script = join(o.workerDir, "run.sh");
  writeFileSync(script, launchScript(o, settings, tmp), { mode: 0o600 });
  return { settings, script, hook, tmp };
}

/** 설정을 읽는 곳을 비우면 저장소나 사용자의 허용 규칙이 더해지지 않는다. */
function launchScript(o: GuardOptions, settings: string, tmp: string): string {
  const args = [
    "--model", o.model, "--effort", o.effort, "--tools", WORKER_TOOLS, "--setting-sources", "", "--settings", settings, "--strict-mcp-config",
  ];
  return `# orca-voice가 만든 보호된 워커\ncd ${quote(o.dir)} || exit 1\nexport CLAUDE_CODE_TMPDIR=${quote(tmp)}\nunset ${PUBLISH_ENV.join(" ")}\nexec ${[o.bins.claude, ...args].map(quote).join(" ")} "$@"\n`;
}

function makeTmp(o: GuardOptions): string {
  const root = o.tmpRoot ?? `/private/tmp/ov-${o.uid}`;
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const s = lstatSync(root); // 누구나 쓸 수 있는 /private/tmp에 남이 먼저 만들어 둔 것이면 쓰지 않는다.
  if (!s.isDirectory() || s.uid !== o.uid || (s.mode & 0o077) !== 0) throw new Error(`임시 폴더를 믿을 수 없음: ${root}`);
  const tmp = mkdtempSync(join(root, "w"));
  if (tmp.length > TMP_MAX) throw new Error(`임시 폴더의 경로가 너무 김: ${tmp}`);
  return tmp;
}

/** 셸의 작은따옴표로 감싼다. */
export function quote(s: string): string {
  return `'${s.replaceAll("'", `'\\''`)}'`;
}

const MKTEMP = `#!/bin/sh
# macOS의 mktemp는 틀을 주지 않으면 TMPDIR 대신 모두가 함께 쓰는 폴더를 고른다. 그때만 TMPDIR 안의 틀을 준다.
flags= prefix=tmp plain=1 next=
for a in "$@"; do
  if [ -n "$next" ]; then prefix=$a; next=; continue; fi
  case $a in
    -t) next=1 ;;
    -t*) prefix=\${a#-t} ;;
    -[dqu] | -[dqu][dqu] | -[dqu][dqu][dqu]) flags="$flags $a" ;;
    -*t) flags="$flags \${a%t}"; next=1 ;;
    *) plain= ;;
  esac
done
if [ -n "$plain" ] && [ -z "$next" ]; then exec /usr/bin/mktemp $flags "$TMPDIR/$prefix.XXXXXXXXXX"; fi
exec /usr/bin/mktemp "$@"
`;
