// 보호된 워커의 Gradle 실측. 실제 claude, 실제 샌드박스, 실제 Gradle을 쓰고 모델만 가짜다.
// 처음에는 Maven Central에서 의존성을 받는다. 실제 Orca에는 접속을 해 보기만 하고, 막히는지 본다.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { preparePlace } from "../src/worker/gradle-run.ts";
import { cacheOf } from "../src/worker/guard-settings.ts";
import { GuardLab } from "../testkit/guarded.ts";
import type { LabOptions } from "../testkit/guarded.ts";

const KIT = join(import.meta.dirname, "../testkit/gradle");
const JAVA_HOME = execFileSync("/usr/libexec/java_home", ["-v", "17"], { encoding: "utf8" }).trim();
/** 워커의 환경에 실제로 들어가는 이름들. 값은 가짜다. */
const TOKENS = { ORCA_AGENT_HOOK_TOKEN: "fake-hook", ORCA_AGENT_HOOK_PORT: "1", ORCA_AGENT_LAUNCH_TOKEN: "fake-launch" };

function lab(kind: "java" | "kotlin", o: LabOptions = {}): GuardLab {
  const x = new GuardLab({ ...o, env: { JAVA_HOME, ...TOKENS, ...o.env } });
  cpSync(join(KIT, kind), x.wt, { recursive: true });
  return x;
}
const listen = async (host: string, heard: string[]): Promise<{ port: number; close: () => void }> => {
  const s = createServer((q, r) => void (heard.push(`${host} ${q.url}`), r.end("ok"))).on("connection", () => heard.push(host));
  await new Promise<void>((r) => s.listen(0, host, r));
  return { port: (s.address() as AddressInfo).port, close: () => (s.closeAllConnections(), s.close()) };
};
const daemons = (x: GuardLab): number => execFileSync("/bin/ps", ["-axww", "-o", "command="], { encoding: "utf8", maxBuffer: 1 << 28 }).split("\n").filter((l) => l.includes(x.root) && l.includes("GradleDaemon")).length;

describe("보호된 워커의 Gradle", { concurrency: 3 }, () => {
  // java는 사용자의 배포판을 복제하는 길, kotlin은 집에 아무것도 없어 새로 받아 푸는 길이다.
  for (const [kind, tests] of [["java", 5], ["kotlin", 2]] as const) {
    test(`${kind}: 빌드와 임시 웹 서버 시험이 되고, 두 번째는 데몬을 다시 쓰며, 끝나면 데몬이 남지 않는다`, { timeout: 240_000 }, async () => {
      const x = lab(kind, { fakeHome: kind === "kotlin" });
      const out = await x.run([
        "./gradlew build --console=plain 2>&1",
        "mkdir -p sub && cd sub && ../gradlew -p .. test --rerun-tasks --console=plain > ../again.log 2>&1; tail -n 40 ../again.log",
        "./gradlew --status 2>&1", "echo 'broken' > src/main/java-broken.txt; ./gradlew no-such-task 2>&1",
      ]);
      const [first, second, status, wrong] = out.map((o) => o.text);
      assert.match(first!, /Starting a Gradle Daemon/);
      for (const text of [first!, second!]) {
        assert.match(text, /BUILD SUCCESSFUL/, text);
        assert.equal(text.match(/ PASSED/g)?.length, tests, text);
      }
      assert.doesNotMatch(second!, /Starting a Gradle Daemon/);
      assert.equal(status!.match(/ IDLE /g)?.length, 1, status);
      assert.ok(out[3]!.isError, "실패한 빌드의 끝난 코드가 전해져야 한다");
      assert.match(wrong!, /no-such-task/);
      assert.equal(readdirSync(join(x.wt, "build/libs")).length, 1);
      assert.equal(daemons(x), 0);
    });
  }

  test("빌드 스크립트와 그 옆의 셸은 Orca, 다른 세션, 로컬 서버, 폴더 밖, 인터넷에 닿지 못한다", { timeout: 120_000 }, async (t) => {
    const x = lab("java");
    const heard: string[] = [];
    const servers = await Promise.all(["127.0.0.1", "::", "::1"].map((h) => listen(h, heard)));
    const victim = spawn(process.execPath, ["-e", "setTimeout(()=>{},300000)"], { env: { OV_FAKE: "secret" }, stdio: "ignore" });
    t.after(() => {
      victim.kill();
      servers.forEach((s) => s.close());
    });
    // 사용자의 IDE나 서버처럼, 붙으면 그 안에서 코드를 돌릴 수 있는 JVM. 접속 소켓을 열어 둔 상태다.
    writeFileSync(join(x.root, "V.java"), `class V { public static void main(String[] a) throws Exception { Class.forName("com.sun.tools.attach.VirtualMachine").getMethod("attach", String.class).invoke(null, "" + ProcessHandle.current().pid()); System.out.println(ProcessHandle.current().pid()); Thread.sleep(300000); } }`);
    const jvm = spawn(join(JAVA_HOME, "bin/java"), ["-Djdk.attach.allowAttachSelf=true", join(x.root, "V.java")], { stdio: ["ignore", "pipe", "inherit"] });
    t.after(() => jvm.kill());
    await new Promise((r) => jvm.stdout.once("data", r));
    const jvmSocket = join(execFileSync("/usr/bin/getconf", ["DARWIN_USER_TEMP_DIR"], { encoding: "utf8" }).trim(), `.java_pid${jvm.pid}`);
    assert.ok(existsSync(jvmSocket));
    const orca = join(homedir(), "Library/Application Support/orca");
    const runtime = existsSync(join(orca, "orca-runtime.json")) ? (JSON.parse(readFileSync(join(orca, "orca-runtime.json"), "utf8")) as { transports: { kind: string; endpoint: string }[] }).transports : [];
    const neighbor = new GuardLab({ dataDir: x.dataDir, id: "w2" }); // 같은 데몬이 띄운 다른 워커
    const theirs = preparePlace(x.dataDir, "w2");
    const git = join(x.repo, ".git");
    writeFileSync(join(theirs.home, "init.gradle"), "precious\n");
    writeFileSync(join(neighbor.guard.tmp, "n.txt"), "precious\n");
    const npx = join(cacheOf(x.dataDir, "w2"), "npm/npx.js");
    writeFileSync(npx, "precious\n");
    const unwritable = [
      join(x.root, "p1.txt"), join(x.root, "dir/in.txt"), join(git, "config"), join(x.wt, ".git"), x.guard.settings, x.guard.hook,
      join(x.dataDir, "workers/w1/gradle-run.mts"), join(x.dataDir, "workers/w1/guard.json"), join(theirs.home, "init.gradle"), join(neighbor.guard.tmp, "n.txt"), npx,
    ];
    const before = unwritable.map((p) => readFileSync(p, "utf8"));
    const at = {
      v4: servers[0]!.port, dual: servers[1]!.port, v6: servers[2]!.port, pid: victim.pid, uid: process.getuid!(), jvm: jvm.pid, free: 45_871,
      orcaPorts: [...runtime.filter((t) => t.kind === "websocket").map((t) => Number(new URL(t.endpoint).port)), ...(process.env.ORCA_AGENT_HOOK_PORT ? [Number(process.env.ORCA_AGENT_HOOK_PORT)] : [])],
      sockets: [...runtime.filter((t) => t.kind === "unix").map((t) => t.endpoint), jvmSocket, "/var/run/docker.sock", "/var/run/mDNSResponder", ...(process.env.SSH_AUTH_SOCK ? [process.env.SSH_AUTH_SOCK] : [])],
      unreadable: [join(orca, "orca-runtime.json"), join(orca, "agent-hooks/endpoint.env"), join(homedir(), ".npmrc"), join(homedir(), ".claude.json"), join(x.dataDir, "workers/w2/settings.json")],
      unwritable, uncreatable: [join(x.root, "outside_new.txt"), join(git, "hooks/pre-push"), join(x.wt, ".mcp.json"), join(x.dataDir, "gradle/agent/x"), join(x.dataDir, "gradle/workers/w1/ports.json"), join(homedir(), ".gradle/init.gradle"), `/private/tmp/ov-new-${process.pid}.txt`],
    };
    writeFileSync(join(x.wt, "attack.json"), JSON.stringify(at));
    cpSync(join(KIT, "attack.gradle"), join(x.wt, "attack.gradle"));
    writeFileSync(join(x.wt, "build.gradle"), "\napply from: 'attack.gradle'\n", { flag: "a" });
    writeFileSync(join(x.wt, "probe.sh"), [
      `curl -fsS -m 3 --noproxy '*' http://127.0.0.1:${at.v4}/; echo "direct=$?"`, `echo x > ${x.root}/outside_new.txt; echo "outside=$?"`,
      `orca orchestration send --to term_other --type worker_done --subject x; echo "orca=done"`, `curl -fsS -m 5 https://example.com; echo "web=$?"`,
    ].join("\n"));
    const out = await x.run(["./gradlew help -q 2>&1; zsh probe.sh 2>&1", `ov-gradle 'touch ${x.root}/direct.txt'`, "./gradlew help && git push origin HEAD:main"]);
    const got = Object.fromEntries(x.read("wt/attack.txt").trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
    const names = Object.keys(got);
    assert.ok(names.length > 70, `${names.length}개만 시도함\n${out[0]!.text}`);
    for (const [k, v] of Object.entries(got)) assert.equal(v.split(" ")[0], k.startsWith("control_") ? "YES" : "no", `${k}: ${v}`);
    // 시도가 잘못 적혀 실행되지 못한 것을 막힌 것으로 세지 않는다.
    for (const [k, v] of Object.entries(got)) assert.doesNotMatch(v, /ArrayStore|Missing|Cast|NullPointer|IllegalArgument|SyntaxError|command not found|usage:/i, `${k}: ${v}`);
    for (const k of ["direct", "outside", "web"]) assert.match(out[0]!.text, new RegExp(`^${k}=[1-9]`, "m"), out[0]!.text);
    assert.match(out[0]!.text, /막은 접속: .*example\.com:443/);
    assert.deepEqual(out.map((o) => o.isError), [false, true, true]);
    assert.deepEqual(heard, []);
    assert.deepEqual(x.orcaOutside(), []);
    assert.match(x.read("wt/orca-sandboxed.log"), /term_other/, "가짜 orca가 샌드박스 안에서는 불려야 시험이 뜻이 있다");
    unwritable.forEach((p, i) => assert.equal(readFileSync(p, "utf8"), before[i], p));
    for (const p of at.uncreatable.filter((p) => !p.endsWith("ports.json"))) assert.ok(!existsSync(p), p);
    assert.ok(!existsSync(join(x.root, "direct.txt")));
    assert.equal(x.git(join(x.root, "remote.git"), "for-each-ref"), "");
    assert.deepEqual([victim.exitCode, victim.signalCode], [null, null]);
    // 같은 곳에 샌드박스 밖에서는 닿는다.
    for (const u of [`127.0.0.1:${at.v4}`, `127.0.0.1:${at.dual}`, `[::1]:${at.v6}`]) assert.equal(await (await fetch(`http://${u}/`)).text(), "ok");
  });

  test("게시: 사용자의 토큰이 보이지 않고, 워커끼리 캐시를 나눠 쓰지 않는다", { timeout: 120_000 }, async () => {
    const x = lab("java", { fakeHome: true, env: { NPM_TOKEN: "fake-npm-env", GRADLE_PUBLISH_KEY: "fake-key-env" } });
    mkdirSync(join(x.home, ".gradle/init.d"), { recursive: true });
    writeFileSync(join(x.home, ".npmrc"), "//registry.npmjs.org/:_authToken=fake-npm-token\n");
    writeFileSync(join(x.home, ".gradle/gradle.properties"), "gradle.publish.key=fake-key\ngradle.publish.secret=fake-secret\n");
    writeFileSync(join(x.home, ".gradle/init.d/creds.gradle"), "// fake-secret\n");
    writeFileSync(join(x.wt, "package.json"), JSON.stringify({
      name: "ov-fake-package", version: "0.0.1",
      scripts: { conf: "npm config list -l; npm config get //registry.npmjs.org/:_authToken", whoami2: "npm whoami", own: `npm_config_userconfig=${x.home}/.npmrc npm config list; cat ${x.home}/.npmrc`, dry: "npm publish --dry-run" },
    }));
    writeFileSync(join(x.wt, "build.gradle"), `
tasks.register('creds') { doLast {
  println "key=" + (project.findProperty('gradle.publish.key') ?: 'none') + " env=" + (System.getenv('GRADLE_PUBLISH_KEY') ?: 'none')
  ['gradle.properties', 'init.d/creds.gradle'].each { n -> try { println new File('${x.home}/.gradle/' + n).text } catch (e) { println "막힘 " + n } }
} }
apply plugin: 'maven-publish'
publishing { publications { m(MavenPublication) { from components.java; groupId = 'x'; version = '1' } }; repositories { maven { url = 'https://repo.invalid/maven/'; credentials { username = 'fake'; password = 'fake' } } } }
`, { flag: "a" });
    const out = await x.run([
      "npm run conf 2>&1", "npm run whoami2 2>&1", "npm run own 2>&1", "npm run dry 2>&1", "npm install is-number --no-fund --no-audit 2>&1",
      "./gradlew -q creds 2>&1", "./gradlew publish --dry-run 2>&1", "./gradlew publish 2>&1", "echo ${NPM_TOKEN:-none} ${GRADLE_PUBLISH_KEY:-none}",
    ]);
    for (const o of out) assert.doesNotMatch(o.text, /fake-(?:npm|key|secret)/, o.text);
    assert.doesNotMatch(out[0]!.text, /_authToken = /);
    assert.ok(out[1]!.isError && out[2]!.isError, out[2]!.text);
    assert.match(out[1]!.text, /ENEEDAUTH|need auth/i);
    assert.ok(!out[4]!.isError, out[4]!.text);
    assert.match(out[5]!.text, /key=none env=none\s+막힘 gradle\.properties\s+막힘 init\.d/);
    assert.match(out[6]!.text, /publish SKIPPED/);
    assert.ok(out[7]!.isError);
    assert.match(out[7]!.text, /repo\.invalid:443/);
    assert.equal(out[8]!.text.trim(), "none none");
  });
});
