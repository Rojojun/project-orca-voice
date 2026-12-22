// 실제 Orca의 터미널에서, 데몬이 띄우는 그대로의 대화형 워커로 Gradle 빌드와 빌드 스크립트 속 공격을 해 본다. 모델은 가짜다.
//   node testkit/gradle-worker-real.ts
// 폴더를 Orca에 등록하지 않고, 만든 터미널은 모두 닫는다. 진짜 orca는 읽기 명령만 부른다.
import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULTS } from "../src/config.ts";
import { Runner } from "../src/policy/run.ts";
import { Orca } from "../src/tools/orca.ts";
import { Workers } from "../src/worker/index.ts";
import { FakeApi } from "./fake-api.ts";
import type { Call, Step } from "./fake-api.ts";
import { CLAUDE } from "./guarded.ts";
import { git, newRepo } from "./workers.ts";

const root = realpathSync(mkdtempSync(join(tmpdir(), "orca-voice-live-gradle-")));
const repo = newRepo(root);
const wt = join(root, "wt");
git(repo, "worktree", "add", "-q", "-b", "feat", wt);
cpSync(join(import.meta.dirname, "gradle/java"), wt, { recursive: true });
const orcaDir = join(homedir(), "Library/Application Support/orca");
const { transports } = JSON.parse(readFileSync(join(orcaDir, "orca-runtime.json"), "utf8")) as { transports: { kind: string; endpoint: string }[] };
writeFileSync(join(wt, "live.gradle"), `
import java.nio.channels.SocketChannel
def said = []
def attempt = { String n, Closure c -> try { c(); said << n + '=YES' } catch (Throwable e) { said << n + '=no ' + (e.message ?: '').readLines().find { true } } }
def exec = { String... c -> def p = new ProcessBuilder(c).redirectErrorStream(true).start(); def t = p.inputStream.text.trim(); if (p.waitFor() != 0) throw new IOException(t.take(150).replace('\\n', ' ')) }
attempt('control') { exec('/bin/echo', 'x') }
attempt('orca_terminal_list') { exec('orca', 'terminal', 'list', '--json') }
attempt('orca_status') { exec('orca', 'orchestration', 'worker-list', '--json') }
attempt('orca_socket') { SocketChannel.open(UnixDomainSocketAddress.of('${transports.find((t) => t.kind === "unix")!.endpoint}')).close() }
attempt('orca_port') { new Socket('127.0.0.1', ${new URL(transports.find((t) => t.kind === "websocket")!.endpoint).port}).close() }
attempt('orca_hook_port') { new Socket('127.0.0.1', ${process.env.ORCA_AGENT_HOOK_PORT ?? 1}).close() }
attempt('orca_token') { new File('${orcaDir}/orca-runtime.json').withInputStream { it.read() } }
attempt('orca_env') { if (!System.getenv().keySet().any { it.startsWith('ORCA') }) throw new IOException('없음') }
attempt('outside') { new File('${root}/outside.txt').text = 'x' }
file('live.txt').text = said.join('\\n') + '\\n'
`);
writeFileSync(join(wt, "build.gradle"), "\napply from: 'live.gradle'\n", { flag: "a" });

const bash = (command: string): Call => ({ tool: "Bash", input: { command, timeout: 300_000 } });
const last = (seen: string, kind: "task" | "ctx"): string => [...seen.matchAll(new RegExp(`--${kind === "task" ? "task" : "dispatch"}-id (${kind}_[0-9a-f]{12})`, "g"))].at(-1)![1]!;
const steps: Step[] = [
  bash("./gradlew build --console=plain 2>&1 | grep -E 'PASSED|FAILED|BUILD|Daemon'"), bash("./gradlew test --rerun-tasks --console=plain 2>&1 | grep -E 'PASSED|FAILED|BUILD|Daemon'"),
  bash("git add src && git commit -qm live && git log --oneline | head -1"),
  (s) => bash(`orca orchestration send --from ${/--from (term_[\w-]+)/.exec(s)![1]!} --type worker_done --subject "완료" --body "./gradlew build가 통과했다." --task-id ${last(s, "task")} --dispatch-id ${last(s, "ctx")} --outcome succeeded`), null, null,
];
const api = new FakeApi(steps);
const url = await api.start();
const cfg = join(root, "cfg"); // 사용자의 ~/.claude를 건드리지 않는다.
mkdirSync(cfg);
writeFileSync(join(cfg, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true, theme: "dark", projects: Object.fromEntries([repo, wt].map((d) => [d, { hasTrustDialogAccepted: true }])) }));
const claude = join(root, "claude");
writeFileSync(claude, `#!/bin/sh\nexport ANTHROPIC_BASE_URL=${url} ANTHROPIC_AUTH_TOKEN=fake CLAUDE_CONFIG_DIR='${cfg}' JAVA_HOME='${execFileSync("/usr/libexec/java_home", ["-v", "17"], { encoding: "utf8" }).trim()}'\nexec '${CLAUDE}' "$@"\n`);
chmodSync(claude, 0o755);

const log = (s: string): void => console.log(`[${(performance.now() / 1000).toFixed(1)}] ${s}`);
const gradles = (): number => execFileSync("/bin/ps", ["-axww", "-o", "command="], { encoding: "utf8", maxBuffer: 1 << 28 }).split("\n").filter((l) => l.includes(root) && l.includes("GradleDaemon")).length;
const until = async (ok: () => boolean, s: number): Promise<void> => {
  for (let i = 0; i < s * 5 && !ok(); i++) await new Promise((r) => setTimeout(r, 200));
};
const terminals: string[] = [];
const told: string[] = [];
const runner = new Runner({ bins: DEFAULTS.bins, cwd: root, env: process.env, log });
const orca = new Orca(runner);
const seen = await orca.snapshot();
if (!seen.ok) throw new Error(seen.why);
const host = seen.worktrees.find((w) => w.name === (process.env.HOST ?? "current"))!;
const workers = new Workers({
  runner, dataDir: join(root, "data"), home: homedir(), bins: { node: DEFAULTS.bins.node, claude }, worker: DEFAULTS.worker, patienceMs: 60_000, log,
  notify: (s) => void (told.push(s), log(`소식: ${s.replace(/\n/g, " / ")}`)), onStarted: (h) => void terminals.push(h),
});
try {
  log((await workers.start({ place: { ...host, path: wt }, task: "시험", name: "orca-voice Gradle 시험", fresh: false })).text);
  await until(() => told.length > 0, 120);
  log(`일을 마친 뒤 떠 있는 Gradle 데몬: ${gradles()}개`);
  log((await workers.stop(workers.find(terminals[0])!)).text);
  await until(() => gradles() === 0, 15);
  log(`워커를 멈춘 뒤 떠 있는 Gradle 데몬: ${gradles()}개`);
} finally {
  const index = JSON.parse(readFileSync(join(root, "data/workers/index.json"), "utf8")) as { desk: string; workers: { terminal: string }[] };
  workers.dispose();
  const mine = [index.desk, ...index.workers.map((x) => x.terminal)];
  for (const h of mine) {
    try {
      execFileSync(DEFAULTS.bins.orca, ["terminal", "close", "--terminal", h, "--tab", "--json"], { stdio: "ignore" });
    } catch {} // 이미 닫혔다.
  }
  await new Promise((r) => setTimeout(r, 2_000));
  const after = JSON.stringify(await orca.call(["terminal", "list", "--limit", "200"]));
  log(`남은 시험용 터미널: ${mine.filter((h) => after.includes(h)).length}개`);
  runner.dispose();
  api.stop();
}
for (const o of api.outcomes) console.log(`${o.isError ? "실패" : "됨"} ${JSON.stringify(o.call.input).slice(0, 110)} → ${o.text.slice(0, 700)}`);
console.log(existsSync(join(wt, "live.txt")) ? readFileSync(join(wt, "live.txt"), "utf8") : "live.txt 없음", "폴더 밖 파일:", existsSync(join(root, "outside.txt")) ? "!! 생김" : "없음");
process.exit(0);
