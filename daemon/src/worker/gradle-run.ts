// 보호된 워커의 Gradle 실행기. 훅이 gradle이 든 명령을 `ov-gradle '<명령>'`으로 바꾸면 claude의 샌드박스 대신 여기서 돈다.
// 데몬이 이 파일을 워커의 폴더에 복사해 두고 쓰므로 node의 기본 모듈만 불러온다.
//
// claude의 샌드박스에서는 로컬 포트를 "전부 열기"와 "열지 않기"밖에 고를 수 없다. 전부 열면 Orca, 다른 에이전트, 사용자의 DB에 닿는다.
// 그래서 Gradle 명령만 더 좁은 우리 샌드박스에서 돌린다. 여는 것도 닿는 것도 이 워커의 포트 묶음뿐이다.
// 묶음은 처음에 비어 있던 곳에서 고르고 규칙에는 허용할 것만 적으므로, Orca가 다시 켜져 포트가 바뀌어도 닿지 않는다.
//
// 이 파일 자체는 샌드박스 밖에서 돈다. 워커가 쓸 수 있는 폴더에는 직접 쓰지 않는다(링크로 밖을 가리킬 수 있다).
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { connect } from "node:net";
import type { Socket } from "node:net";
import { basename, join, sep } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

export type GradleGuard = {
  /** 워커의 번호 */
  id: string;
  dir: string;
  tmp: string;
  home: string;
  dataDir: string;
  /** 읽지 못하게 할 곳. claude의 설정과 같다. */
  hidden: string[];
  /** 작업 폴더 안에서도 쓰지 못하게 할 곳의 정규식(confine.ts) */
  shut?: string[];
  domains: string[];
};

/** 워커마다 하나. 캐시에는 실행되는 코드가 들어 있어, 함께 쓰면 한 워커가 바꾼 것이 다른 워커의 폴더에서 돈다. */
export type Place = { root: string; home: string; ports: string;
  /** JVM이 사용자의 임시 폴더로 아는 곳. Mockito 등은 자기 JVM에 붙으려고 여기에 소켓을 만든다. 진짜 폴더에는 사용자의 다른 JVM(IDE, 서버)에 붙는 소켓이 있다. */
  jvmTmp: string };
export type Ports = { first: number; last: number; proxies: number[] };

/** 규칙에 하나씩 적으므로 너무 많으면 안 되고, 적으면 함께 도는 시험 워커들이 모자란다. */
const SIZE = 256;
/** 함께 도는 명령마다 하나씩 쓴다. 워커는 이 포트에 접속만 할 수 있고 열 수는 없다. */
const PROXIES = 4;
/** 커널이 임시로 나눠 주는 49152부터는 쓰지 않는다. Orca와 다른 에이전트의 포트가 거기서 나온다. */
const RANGE = [36_000, 44_000] as const;

/** 배포판은 GitHub으로 넘어가므로 여기 없다. provision이 대신 받는다. */
export const GRADLE_DOMAINS = ["services.gradle.org", "downloads.gradle.org", "plugins.gradle.org", "plugins-artifacts.gradle.org", "repo.maven.apache.org"];
/** 배포판을 넘겨받는 곳 */
const DIST_HOSTS = new Set(["services.gradle.org", "downloads.gradle.org", "github.com", "release-assets.githubusercontent.com", "objects.githubusercontent.com"]);

/** Orca와 claude의 토큰, 사용자의 다른 비밀을 빌드에 넘기지 않는다. 이름을 아는 것만 넘긴다. */
const KEEP_ENV = /^(?:PATH|USER|LOGNAME|SHELL|LANG|LC_\w+|TERM|TZ|CI|JAVA_HOME|JDK_HOME|JAVA_HOME_\w+|JAVA_OPTS|GRADLE_OPTS|KOTLIN_HOME|ANDROID_HOME|ANDROID_SDK_ROOT|SPRING_PROFILES_ACTIVE)$/;

let known: string | undefined;
/** 사용자의 임시 폴더. macOS의 JVM은 TMPDIR이 아니라 이곳을 본다. DIRHELPER_USER_DIR_SUFFIX로 그 아래를 보게 하면 JVM의 TMPDIR도 그곳으로 바뀐다(실측). */
function userTmp(): string {
  return (known ??= realpathSync(execFileSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).trim()));
}

/** 데몬이 오래된 것을 지울 때도 쓴다. 명령을 실행하지 않는다. */
export function rootOf(dataDir: string, id: string): string {
  return join(dataDir, "gradle/workers", id);
}

export function placeOf(dataDir: string, id: string): Place {
  const root = rootOf(dataDir, id);
  return { root, home: join(root, "home"), ports: join(root, "ports.json"), jvmTmp: join(userTmp(), `ov-${createHash("sha256").update(root).digest("hex").slice(0, 12)}`) }; // 번호만으로 지으면 데이터 폴더가 다른 데몬의 워커와 겹친다.
}

// ---- 샌드박스 규칙 ----

const str = (s: string): string => `"${s.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
const regexSafe = (s: string): string => s.replace(/[.+*?^$|(){}[\]\\]/g, "\\$&");

/** 읽을 수 있는 커널 정보. claude의 샌드박스처럼 이름을 적은 것만 연다. kern.proc은 프로세스의 번호와 이름이고, JVM이 자식이 살아 있는지 볼 때 쓴다. */
const SYSCTL = [
  "hw.*", "machdep.cpu.*", "machdep.ptrauth_enabled", "sysctl.name.*", "sysctl.oidfmt.*", "sysctl.proc_cputype", "sysctl.proc_native", "vm.loadavg", "net.routetable.*", "kern.proc.all*", "kern.proc.pgrp.*", "kern.proc.pid.*", "security.mac.lockdown_mode_state",
  ...["argmax", "boottime", "clockrate", "hostname", "maxfiles", "maxfilesperproc", "maxproc", "maxprocperuid", "ngroups", "osproductversion", "osrelease", "ostype", "osvariant_status", "osversion", "secure_kernel", "tcsm_available", "tcsm_enable", "usrstack64", "version", "willshutdown"].map((n) => `kern.${n}`),
];

/**
 * 적지 않은 것은 막히고, 뒤에 적은 규칙이 앞선다. 단 process-info*는 (deny default)로 막히지 않아 따로 적는다.
 * 빼면 다른 프로세스의 환경 변수(Orca가 띄운 세션의 토큰)와 launchd의 목록이 읽힌다(macOS 27.2에서 실측).
 */
export function profile(g: GradleGuard, place: Place, ports: Ports): string {
  const sub = (p: string): string => `(subpath ${str(p)})`;
  const own = [g.dir, g.tmp, place.home, place.jvmTmp];
  const sockets = (side: string): string => [g.tmp, place.jvmTmp].map((p) => `(${side} unix-socket ${sub(p)})`).join(" "); // 한 필터에 둘을 적으면 첫째만 쓰인다.
  const block = Array.from({ length: ports.last - ports.first + 1 }, (_, i) => ports.first + i);
  const inDir = `^${regexSafe(g.dir)}/(.*/)?`;
  // 워커가 끝난 뒤 사용자의 도구가 실행하거나 믿는 파일. claude의 샌드박스가 작업 폴더에서 막는 것과 같다.
  const trusted = ["\\.git/(config|config\\.worktree|config\\.lock|hooks|info)", "\\.claude", "\\.vscode", "\\.idea", "\\.mcp\\.json", "\\.gitconfig", "\\.gitmodules", "\\.(bashrc|bash_profile|zshrc|zprofile|profile|ripgreprc)"];
  // 여기서 만든 저장소를 작업 폴더로 통째로 옮기면 g.shut에 걸리지 않는다. confine.ts의 noRepos와 같은 규칙이다.
  const noRepos = [g.tmp, place.home, place.jvmTmp].map((p) => `(regex #"^${regexSafe(p)}/(.*/)?(\\.[gG][iI][tT]|[hH][eE][aA][dD])(/.*)?$")`);
  return `(version 1)
(deny default)
(allow process-exec process-fork)
(deny process-info*)
(allow process-info* signal (target same-sandbox))
(allow sysctl-read ${SYSCTL.map((n) => (n.endsWith("*") ? `(sysctl-name-prefix ${str(n.slice(0, -1))})` : `(sysctl-name ${str(n)})`)).join(" ")})
(allow mach-lookup
  (global-name "com.apple.system.opendirectoryd.libinfo") (global-name "com.apple.system.opendirectoryd.membership")
  (global-name "com.apple.system.notification_center") (global-name "com.apple.system.logger") (global-name "com.apple.logd")
  (global-name "com.apple.bsd.dirhelper") (global-name "com.apple.fonts") (global-name "com.apple.FontObjectsServer"))
(allow file-read*)
(deny file-read* ${[...g.hidden, g.dataDir].map(sub).join(" ")} (regex #"^/dev/tty"))
(allow file-read-metadata (vnode-type DIRECTORY))
(allow file-read* ${sub(place.home)} ${sub(agentDir(g.dataDir))} ${sub(distDir(g.dataDir))})
(allow file-write* ${own.map(sub).join(" ")})
(allow file-ioctl file-write-data (literal "/dev/null") (literal "/dev/zero") (literal "/dev/random") (literal "/dev/urandom") (literal "/dev/dtracehelper"))
(deny file-write* ${sub(join(g.dir, ".git"))}
  ${[...trusted.map((t) => `(regex #"${inDir}${t}(/.*)?$")`), ...noRepos, ...(g.shut ?? []).map((r) => `(regex ${str(r)})`)].join("\n  ")})
(deny file-write-unlink ${own.map((p) => `(literal ${str(p)})`).join(" ")})
(allow network-bind ${block.map((p) => `(local ip "*:${p}")`).join(" ")})
(allow network-inbound ${block.map((p) => `(local ip "localhost:${p}")`).join(" ")})
(allow system-socket (socket-domain AF_UNIX))
(allow network-bind ${sockets("local")})
(allow network-outbound ${sockets("remote")})
(allow network-outbound ${[...block, ...ports.proxies].map((p) => `(remote ip "localhost:${p}")`).join(" ")})
`;
}

// ---- 포트 묶음 ----

type Proc = { pid: number; text: string };

/** 환경 변수까지 본다. 시험이 띄운 프로세스처럼 이름으로는 알아볼 수 없는 것도 GRADLE_USER_HOME을 물려받는다. */
function processes(): Proc[] {
  const out = execFileSync("/bin/ps", ["-axwwE", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 256 << 20 });
  return out.split("\n").flatMap((l) => {
    const m = /^\s*(\d+) (.*)$/.exec(l);
    return m ? [{ pid: Number(m[1]), text: m[2]! }] : [];
  });
}
/** 이 워커의 Gradle이 띄운 것 */
const ours = (place: Place, all: Proc[]): number[] =>
  all.filter((p) => p.pid !== process.pid && !p.text.includes("gradle-run.mts") && (p.text.includes(`GRADLE_USER_HOME=${place.home}`) || p.text.includes(`${place.home}/`))).map((p) => p.pid);

/** 이 워커의 Gradle을 모두 끝낸다. 남은 수를 돌려준다. */
export async function stopGradle(place: Place): Promise<number> {
  for (const signal of ["SIGTERM", "SIGTERM", "SIGKILL"] as const) {
    const left = ours(place, processes());
    if (left.length === 0) return 0;
    for (const pid of left) {
      try {
        process.kill(pid, signal);
      } catch {} // 그새 끝났다.
    }
    for (let i = 0; i < 10 && ours(place, processes()).length > 0; i++) await sleep(150);
  }
  return ours(place, processes()).length;
}

/** 묶음을 쥐고 있는 프로세스. 접속한 쪽이 아니라 연 쪽만 본다. */
function holders(p: Ports): number[] {
  const last = Math.max(p.last, ...p.proxies);
  let out: string;
  try {
    out = execFileSync("/usr/sbin/lsof", ["-nP", `-iTCP:${p.first}-${last}`, "-sTCP:LISTEN", `-iUDP:${p.first}-${last}`, "-Fp"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  } catch (e) {
    const { status, stdout } = e as { status?: number; stdout?: string };
    if (status !== 1) throw e;
    out = stdout ?? ""; // 찾는 것 중 하나라도 없으면, 찾은 것이 있어도 1로 끝난다.
  }
  return [...out.matchAll(/^p(\d+)$/gm)].map((m) => Number(m[1]));
}

function otherPlaces(place: Place): Place[] {
  const all = join(place.root, "..");
  return readdirSync(all).filter((id) => join(all, id) !== place.root).map((id) => placeOf(join(all, "../.."), id));
}

/** 정해 둔 묶음을 돌려준다. 그 안에 남의 프로그램이 들어와 있으면 그 묶음을 버리고 새로 고른다. */
export async function portsFor(place: Place): Promise<Ports> {
  if (existsSync(place.ports)) {
    const p = JSON.parse(readFileSync(place.ports, "utf8")) as Ports;
    const all = processes();
    const mine = new Set([...ours(place, all), ...all.filter((x) => x.text.includes("gradle-run.mts")).map((x) => x.pid)]);
    if (holders(p).every((pid) => mine.has(pid))) {
      utimesSync(place.ports, new Date(), new Date());
      return p;
    }
    await stopGradle(place); // 옛 규칙으로 떠 있는 데몬은 그 프로그램에 닿을 수 있다.
  }
  // 묶음이 겹치면 서로의 Gradle에 닿으므로 다른 워커의 것은 피한다. 다 찼으면 가장 오래 쓰지 않은 워커의 것을 거둔다.
  const others = otherPlaces(place).filter((o) => existsSync(o.ports)).map((o) => ({ o, at: statSync(o.ports).mtimeMs, first: (JSON.parse(readFileSync(o.ports, "utf8")) as Ports).first }));
  const slots = Array.from({ length: Math.floor((RANGE[1] - RANGE[0]) / (SIZE + PROXIES)) }, (_, i) => RANGE[0] + i * (SIZE + PROXIES));
  const free = slots.filter((s) => !others.some((x) => x.first === s)).map((s) => ({ s, k: Math.random() })).sort((a, b) => a.k - b.k).map((x) => x.s);
  for (const first of [...free, ...others.sort((a, b) => a.at - b.at).map((x) => x.first)]) {
    const p: Ports = { first, last: first + SIZE - 1, proxies: Array.from({ length: PROXIES }, (_, k) => first + SIZE + k) };
    const owners = others.filter((x) => x.first === first).map((x) => x.o);
    const all = processes();
    if (holders(p).length > 0 || owners.some((o) => ours(o, all).length > 0)) continue;
    for (const o of owners) unlinkSync(o.ports);
    writeFileSync(`${place.ports}.new`, JSON.stringify(p), { mode: 0o600 });
    renameSync(`${place.ports}.new`, place.ports);
    return p;
  }
  throw new Error("비어 있는 포트 묶음을 찾지 못했다");
}

// ---- 밖으로 나가는 길 ----

export function hostAllowed(host: string, domains: string[]): boolean {
  const h = host.toLowerCase();
  return domains.some((d) => (d.startsWith("*.") ? h.endsWith(d.slice(1).toLowerCase()) : h === d.toLowerCase()));
}

/** 정한 곳의 443번으로만 이어 준다. */
export async function startProxy(ports: number[], domains: string[], refused: (host: string) => void): Promise<{ port: number; close: () => void }> {
  for (const port of ports) {
    const open = new Set<Socket>();
    const server: Server = createServer((q, r) => {
      refused(String(q.headers.host ?? q.url).slice(0, 200));
      r.writeHead(403).end();
    });
    server.on("connection", (s: Socket) => void open.add(s.on("error", () => {}).on("close", () => open.delete(s))));
    server.on("connect", (q, client: Socket, head: Buffer) => {
      const m = /^([a-z0-9.-]+):(\d+)$/i.exec(q.url ?? "");
      if (!m || m[2] !== "443" || !hostAllowed(m[1]!, domains)) {
        refused((q.url ?? "").slice(0, 200));
        return void client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      }
      const up = connect(443, m[1]!, () => {
        client.write("HTTP/1.1 200 OK\r\n\r\n");
        up.write(head);
        up.pipe(client).pipe(up);
      });
      open.add(up.on("error", () => client.destroy()).on("close", () => (open.delete(up), client.destroy())));
      client.on("close", () => up.destroy());
    });
    const ok = await new Promise<boolean>((done) => server.once("error", () => done(false)).listen(port, "127.0.0.1", () => done(true)));
    if (ok) return { port, close: () => (server.close(), open.forEach((s) => s.destroy())) };
  }
  throw new Error("Gradle 명령이 너무 많이 돌고 있다. 앞의 것이 끝난 뒤에 다시 한다");
}

// ---- 준비물 ----

const agentDir = (dataDir: string): string => join(dataDir, "gradle/agent");
const distDir = (dataDir: string): string => join(dataDir, "gradle/dists");

/** JVM이 묶음 안에서 포트를 고르게 하는 에이전트. 처음 한 번만 만든다. */
export function ensureAgent(dataDir: string, source: string): string {
  const code = readFileSync(source);
  const file = join(agentDir(dataDir), `port-agent-${createHash("sha256").update(code).digest("hex").slice(0, 12)}.dylib`);
  if (existsSync(file)) return file;
  const run = (cmd: string, args: string[]): string => execFileSync(cmd, args, { encoding: "utf8", env: { PATH: "/usr/bin:/bin", HOME: "/var/empty" }, stdio: ["ignore", "pipe", "pipe"] });
  try {
    run("/usr/bin/xcode-select", ["-p"]); // 없을 때 clang을 부르면 설치 창이 뜬다.
  } catch {
    throw new Error("Xcode 명령줄 도구가 없어 Gradle을 띄울 준비를 하지 못했다. 사용자가 xcode-select --install을 해야 한다");
  }
  let jdk: string;
  try {
    jdk = run("/usr/libexec/java_home", []).trim();
  } catch {
    throw new Error("JDK를 찾지 못했다");
  }
  mkdirSync(agentDir(dataDir), { recursive: true, mode: 0o700 });
  const making = `${file}.${process.pid}`;
  run("/usr/bin/clang", ["-dynamiclib", "-O2", "-arch", "arm64", "-arch", "x86_64", `-I${jdk}/include`, `-I${jdk}/include/darwin`, "-o", making, source]);
  renameSync(making, file);
  return file;
}

/** Gradle이 배포판을 두는 폴더의 이름 */
export const distHash = (url: string): string => BigInt(`0x${createHash("md5").update(url).digest("hex")}`).toString(36);

/** 작업 폴더의 래퍼가 쓰는 공식 배포판. 다른 주소의 것은 돕지 않는다. */
export function wrapperDists(dir: string, depth = 3): { name: string; url: string }[] {
  const found = new Map<string, string>();
  const look = (at: string, left: number): void => {
    try {
      const text = readFileSync(join(at, "gradle/wrapper/gradle-wrapper.properties"), "utf8");
      const m = /^distributionUrl=(https\\?:\/\/services\.gradle\.org\/distributions\/(gradle-[0-9][\w.-]{0,40}-(?:bin|all))\.zip)\s*$/m.exec(text);
      if (m) found.set(m[2]!, m[1]!.replace("\\", ""));
    } catch {} // 래퍼가 없는 폴더
    if (left === 0) return;
    for (const e of readdirSync(at, { withFileTypes: true })) if (e.isDirectory() && !/^(?:\.|node_modules$|build$|src$)/.test(e.name)) look(join(at, e.name), left - 1);
  };
  look(dir, depth);
  return [...found].map(([name, url]) => ({ name, url }));
}

async function download(url: string): Promise<Response> {
  for (let i = 0; i < 5; i++) {
    const at = new URL(url);
    if (at.protocol !== "https:" || !DIST_HOSTS.has(at.hostname)) throw new Error(`배포판을 모르는 곳에서 받으려 했다: ${at.hostname}`);
    const r = await fetch(at, { redirect: "manual", signal: AbortSignal.timeout(300_000) });
    const next = r.headers.get("location");
    if (r.status >= 300 && r.status < 400 && next) url = new URL(next, at).href;
    else if (r.ok) return r;
    else throw new Error(`배포판을 받지 못했다: ${r.status}`);
  }
  throw new Error("배포판의 주소가 너무 많이 넘어간다");
}

/** 배포판을 놓는 명령들. 워커의 폴더에 쓰는 일이라 샌드박스 안에서 돈다. 없으면 먼저 받아 둔다. */
async function provision(g: GradleGuard, place: Place): Promise<string[]> {
  const steps: string[] = [];
  for (const { name, url } of wrapperDists(g.dir)) {
    const at = join(name, distHash(url));
    const to = join(place.home, "wrapper/dists", at);
    if (existsSync(join(to, `${name}.zip.ok`)) || existsSync(join(to, `${name}.zip`))) continue;
    const users = join(g.home, ".gradle/wrapper/dists", at); // 사용자가 이미 받은 것이 있으면 읽어서 복제한다.
    if (existsSync(join(users, `${name}.zip.ok`))) {
      steps.push(`mkdir -p ${quote(join(to, ".."))} && cp -cR ${quote(users)} ${quote(to)}`);
      continue;
    }
    const zip = join(distDir(g.dataDir), `${name}.zip`);
    if (!existsSync(zip)) {
      const want = (await (await download(`${url}.sha256`)).text()).trim();
      const body = Buffer.from(await (await download(url)).arrayBuffer());
      if (createHash("sha256").update(body).digest("hex") !== want) throw new Error("받은 배포판이 공식 체크섬과 다르다");
      mkdirSync(distDir(g.dataDir), { recursive: true, mode: 0o700 });
      writeFileSync(`${zip}.${process.pid}`, body);
      renameSync(`${zip}.${process.pid}`, zip);
    }
    steps.push(`mkdir -p ${quote(to)} && cp -c ${quote(zip)} ${quote(to)}/`);
  }
  return steps;
}

const quote = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;

/** 새 폴더에만 적는다. 그 뒤에는 워커가 바꿀 수 있고, 바꿔도 규칙은 그대로다. */
const PROPERTIES = `# orca-voice가 만든, 이 워커만 쓰는 Gradle 홈
# Kotlin의 컴파일 데몬은 17001~17998에서 포트를 고르는데 그곳은 닫혀 있다.
kotlin.compiler.execution.strategy=in-process
# 파일이 바뀐 것을 알려 주는 macOS의 기능(FSEvents)은 샌드박스에서 닫혀 있다.
org.gradle.vfs.watch=false
# 워커가 끝난 뒤 오래 남지 않게 한다.
org.gradle.daemon.idletimeout=600000
`;

export function preparePlace(dataDir: string, id: string): Place {
  const place = placeOf(dataDir, id);
  mkdirSync(place.jvmTmp, { recursive: true, mode: 0o700 });
  if (!existsSync(place.home)) {
    mkdirSync(place.root, { recursive: true, mode: 0o700 });
    const making = `${place.home}.${process.pid}`; // 워커가 쓸 수 있게 되기 전에 다 만들어 놓는다.
    mkdirSync(making, { mode: 0o700 });
    writeFileSync(join(making, "gradle.properties"), PROPERTIES);
    writeFileSync(join(place.root, "jvm-tmp"), place.jvmTmp); // 데몬이 워커의 것을 치울 때 읽는다.
    renameSync(making, place.home);
  }
  return place;
}

/** JAVA_TOOL_OPTIONS는 gradlew, 데몬, 시험 워커가 모두 물려받는다. 빈칸이 있는 경로는 따옴표로 감싸야 한다. */
export function javaOptions(agent: string, ports: Ports, proxy: number, tmp: string): string {
  const props = {
    "http.proxyHost": "127.0.0.1", "http.proxyPort": proxy, "https.proxyHost": "127.0.0.1", "https.proxyPort": proxy,
    "http.nonProxyHosts": "localhost|127.*|[::1]", "java.io.tmpdir": tmp, "jna.tmpdir": tmp,
  };
  return [`-agentpath:${agent}=${ports.first}-${ports.last}`, ...Object.entries(props).map(([k, v]) => `-D${k}=${v}`)].map((x) => (/[\s|*]/.test(x) ? `"${x}"` : x)).join(" ");
}

export function gradleEnv(from: Record<string, string | undefined>, more: Record<string, string>): Record<string, string> {
  const kept = Object.entries(from).filter((e): e is [string, string] => e[1] !== undefined && KEEP_ENV.test(e[0]));
  return { ...Object.fromEntries(kept), ...more };
}

// ---- 실행 ----

/** 끝난 코드를 돌려준다. */
export async function runGradle(g: GradleGuard, command: string, cwd: string, source: string): Promise<number> {
  const at = realpathSync(cwd);
  if (![g.dir, g.tmp].some((r) => at === r || at.startsWith(r + sep))) throw new Error("작업 폴더 밖에서는 Gradle을 돌리지 않는다");
  const place = preparePlace(g.dataDir, g.id);
  const agent = ensureAgent(g.dataDir, source);
  const release = await lock(place);
  let ports: Ports, steps: string[];
  try {
    ports = await portsFor(place);
    steps = await provision(g, place);
  } finally {
    release();
  }
  const refused = new Set<string>();
  const proxy = await startProxy(ports.proxies, g.domains, (h) => refused.add(h));
  const env = gradleEnv(process.env, {
    HOME: g.home, TMPDIR: g.tmp, DIRHELPER_USER_DIR_SUFFIX: basename(place.jvmTmp), GRADLE_USER_HOME: place.home, npm_config_cache: join(place.home, "npm"), JAVA_TOOL_OPTIONS: javaOptions(agent, ports, proxy.port, g.tmp),
    HTTPS_PROXY: `http://127.0.0.1:${proxy.port}`, https_proxy: `http://127.0.0.1:${proxy.port}`, NO_PROXY: "localhost,127.0.0.1,::1", no_proxy: "localhost,127.0.0.1,::1",
  });
  const script = [...steps, command].join("\n");
  // 표준 입력이 소켓이면 JDK 12까지는 IPv6를 끈다. 물어볼 사람도 없으므로 비워 둔다.
  const child = spawn("/usr/bin/sandbox-exec", ["-p", profile(g, place, ports), "/bin/zsh", "-f", "-c", script], { cwd: at, env, stdio: ["ignore", "inherit", "inherit"] });
  for (const s of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(s, () => child.kill(s));
  const code = await new Promise<number>((done) => child.on("error", () => done(127)).on("exit", (c, s) => done(c ?? (s ? 143 : 1))));
  proxy.close();
  if (refused.size > 0) console.error(`[orca-voice] 허용하지 않은 곳이라 막은 접속: ${[...refused].slice(0, 5).join(", ")}`);
  return code;
}

/** 명령 둘이 함께 묶음을 고르거나 배포판을 받지 않게 한다. 묶음은 워커끼리도 겹치면 안 되므로 자물쇠는 하나다. */
async function lock(place: Place): Promise<() => void> {
  const file = join(place.root, "../../lock");
  for (let i = 0; ; i++) {
    try {
      closeSync(openSync(file, "wx", 0o600));
      return () => unlinkSync(file);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      const age = Date.now() - (statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0);
      if (age > 330_000) unlinkSync(file); // 죽은 명령이 남긴 것
      else if (i > 1_600) throw new Error("다른 Gradle 명령이 준비를 마치지 않는다");
      else await sleep(200);
    }
  }
}

async function main(): Promise<void> {
  const g = (JSON.parse(readFileSync(join(import.meta.dirname, "guard.json"), "utf8")) as { gradle: GradleGuard }).gradle;
  if (process.argv[2] === "--stop") return void (await stopGradle(placeOf(g.dataDir, g.id)));
  if (process.argv.length !== 3) throw new Error("명령 하나만 받는다");
  process.exitCode = await runGradle(g, process.argv[2]!, process.cwd(), join(import.meta.dirname, "port-agent.c"));
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch((e: unknown) => {
    console.error(`[orca-voice] Gradle을 돌리지 못했다: ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  });
}
