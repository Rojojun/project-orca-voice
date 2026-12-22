// Gradle 실행기의 부분들. claude 없이 샌드박스와 자바만 쓴다. 전체는 gradle-real.test.ts에 있다.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, test } from "node:test";
import { GRADLE_DOMAINS, distHash, ensureAgent, gradleEnv, hostAllowed, javaOptions, placeOf, portsFor, preparePlace as prepare, profile, startProxy, wrapperDists } from "../src/worker/gradle-run.ts";
import type { GradleGuard } from "../src/worker/gradle-run.ts";
import { decide } from "../src/worker/guard-hook.ts";
import { cacheOf, publishToken } from "../src/worker/guard-settings.ts";

const SOURCE = join(import.meta.dirname, "../src/worker/port-agent.c");
const fresh = (): string => realpathSync(mkdtempSync(join(tmpdir(), "orca-voice-gradle-")));
const made = new Set<string>();
const preparePlace: typeof prepare = (dataDir, id) => {
  const place = prepare(dataDir, id);
  made.add(place.jvmTmp);
  return place;
};
after(() => made.forEach((d) => rmSync(d, { recursive: true, force: true }))); // 사용자의 임시 폴더에 만든 것
const self = { terminal: "term_self", cwd: "/w", roots: ["/w"] };

describe("Gradle 훅", () => {
  test("gradle이 명령 자리에 있으면 통째로 전용 샌드박스로 보낸다", () => {
    for (const c of [
      "./gradlew build", "gradle test", "cd api && ./gradlew test 2>&1 | tail -5", "JAVA_HOME=/x FOO='a b' ./gradlew build", "/w/gradlew build", "../gradlew -p .. test",
      "timeout 60 ./gradlew build", "if true; then ./gradlew build; fi", "sh ./gradlew build", "(./gradlew build)", "./gradlew test --tests 'a.B*'; echo \"끝 $?\"", "echo a\n./gradlew build",
    ]) {
      const r = decide(c, self);
      assert.equal(r?.[0], "allow", c);
      const sent = r![2]!;
      // 셸이 풀었을 때 인자 하나이고 원래 명령과 같다.
      assert.equal(execFileSync("/bin/zsh", ["-f", "-c", `ov-gradle() { print -rn -- "$#|$1" }; ${sent}`], { encoding: "utf8" }), `1|${c}`);
    }
  });

  test("이름만 나오는 명령은 건드리지 않고, 섞으면 안 되는 것과 직접 부르기는 거부한다", () => {
    for (const c of ["cat build.gradle", "ls gradle", "grep -rn gradlew .", "git commit -m 'fix; ./gradlew build'", 'echo "a && ./gradlew"', "cat gradlew", "ls gradlew-old"]) assert.equal(decide(c, self), null, c);
    for (const c of ["ov-gradle 'x'", "/x/bin/ov-gradle x", "./gradlew build && git commit -m x", "npm ci && ./gradlew build", "./gradlew build; rm -rf x", "./gradlew build && git push", "orca status; ./gradlew build"]) assert.equal(decide(c, self)?.[0], "deny", c);
  });

  test("보고의 본문에 gradlew가 있어도 보고 그대로 나간다", () => {
    const r = decide('orca orchestration send --from term_self --type worker_done --subject "끝; ./gradlew build 통과" --task-id t --dispatch-id c', self);
    assert.deepEqual([r?.[0], r?.[2]], ["allow", undefined]);
  });
});

describe("Gradle 실행기", () => {
  test("나가는 곳은 적힌 이름과 같아야 한다", () => {
    for (const h of ["repo.maven.apache.org", "PLUGINS.gradle.org"]) assert.ok(hostAllowed(h, GRADLE_DOMAINS), h);
    for (const h of ["github.com", "evil-repo.maven.apache.org", "repo.maven.apache.org.evil.com", "apache.org", "localhost", "127.0.0.1"]) assert.ok(!hostAllowed(h, GRADLE_DOMAINS), h);
    assert.ok(hostAllowed("a.x.com", ["*.x.com"]) && !hostAllowed("ax.com", ["*.x.com"]));
  });

  test("대리 서버는 443번의 정한 곳만 이어 주고, 자리가 차면 다음 포트를 쓴다", { timeout: 60_000 }, async (t) => {
    const refused: string[] = [];
    const { first } = await portsFor(preparePlace(fresh(), "p"));
    const a = await startProxy([first, first + 1], ["repo.maven.apache.org"], (h) => refused.push(h));
    const b = await startProxy([first, first + 1], [], () => {});
    t.after(() => (a.close(), b.close()));
    assert.deepEqual([a.port, b.port], [first, first + 1]);
    await assert.rejects(startProxy([first, first + 1], [], () => {}), /너무 많이/);
    const run = (url: string): Promise<string> => new Promise((r) => void execFile("/usr/bin/curl", ["-sS", "-m", "5", "-o", "/dev/null", "-w", "%{http_connect}|%{http_code}", "-x", `http://127.0.0.1:${a.port}`, url], (_, out) => r(out)));
    assert.match(await run("https://example.com/"), /^403/);
    assert.match(await run("https://repo.maven.apache.org:444/"), /^403/);
    assert.match(await run("http://repo.maven.apache.org/"), /403$/);
    assert.deepEqual(refused, ["example.com:443", "repo.maven.apache.org:444", "repo.maven.apache.org"]);
  });

  test("환경 변수는 아는 것만 넘긴다", () => {
    const env = gradleEnv({ PATH: "/bin", JAVA_HOME: "/j", LC_ALL: "C", ORCA_AGENT_HOOK_TOKEN: "x", CLAUDE_CODE_MESSAGING_TOKEN: "x", ANTHROPIC_API_KEY: "x", NPM_TOKEN: "x", ORG_GRADLE_PROJECT_signingKey: "x", JAVA_TOOL_OPTIONS: "-javaagent:x", AWS_SECRET_ACCESS_KEY: "x" }, { HOME: "/h" });
    assert.deepEqual(env, { PATH: "/bin", JAVA_HOME: "/j", LC_ALL: "C", HOME: "/h" });
  });

  test("래퍼의 배포판은 공식 주소만 알아보고, 폴더 이름은 Gradle과 같게 만든다", () => {
    const dir = fresh();
    const put = (at: string, url: string): void => {
      mkdirSync(join(dir, at, "gradle/wrapper"), { recursive: true });
      writeFileSync(join(dir, at, "gradle/wrapper/gradle-wrapper.properties"), `distributionBase=GRADLE_USER_HOME\ndistributionUrl=${url}\n`);
    };
    put(".", "https\\://services.gradle.org/distributions/gradle-9.9.2-bin.zip");
    put("api", "https\\://services.gradle.org/distributions/gradle-8.14.3-all.zip");
    put("evil1", "https\\://evil.example/distributions/gradle-9.9.2-bin.zip");
    put("evil2", "https\\://services.gradle.org/distributions/../gradle-9.9.2-bin.zip");
    put("evil3", "https\\://services.gradle.org/distributions/gradle-9/../../x-bin.zip");
    assert.deepEqual(wrapperDists(dir).map((d) => d.name).sort(), ["gradle-8.14.3-all", "gradle-9.9.2-bin"]);
    assert.equal(distHash("https://services.gradle.org/distributions/gradle-9.9.2-bin.zip"), "97064c5p4ehinw82kldqczj5t"); // Gradle이 만든 폴더의 이름
  });

  test("워커마다 묶음이 다르고, 남이 들어오면 새로 고르며, 다 차면 쉬는 워커의 것을 거둔다", { timeout: 60_000 }, async (t) => {
    const data = fresh();
    const [a, b] = [preparePlace(data, "a"), preparePlace(data, "b")];
    const [pa, pb] = [await portsFor(a), await portsFor(b)];
    assert.notEqual(pa.first, pb.first);
    assert.deepEqual(await portsFor(a), pa);
    const stranger = createServer();
    t.after(() => stranger.close());
    await new Promise<void>((r) => stranger.listen(pa.first + 3, "127.0.0.1", r));
    const moved = await portsFor(a);
    assert.ok(![pa.first, pb.first].includes(moved.first));
    // 나머지 자리를 모두 쓰지 않는 워커로 채운다.
    for (let i = 0, first = 36_000; first + 260 <= 44_000; first += 260, i++) if (![moved.first, pb.first].includes(first)) writeFileSync(preparePlace(data, `x${i}`).ports, JSON.stringify({ first, last: first + 255, proxies: [first + 256] }));
    const late = await portsFor(preparePlace(data, "late"));
    assert.notEqual(late.first, pa.first, "남이 쓰는 자리는 거두지 않는다");
    const same = readdirPorts(data).filter((p) => p === late.first);
    assert.equal(same.length, 1, "거둔 자리는 앞의 주인에게서 지운다");
  });

  test("규칙: 묶음 안에서만 열고 접속하며, 다른 프로세스의 환경은 읽지 못한다. JVM은 에이전트로 묶음 안에서 고른다", { timeout: 60_000 }, async () => {
    const root = fresh();
    const [data, dir, tmp] = ["da ta", "w t", "tmp"].map((d) => (mkdirSync(join(root, d)), join(root, d))) as [string, string, string]; // 빈칸이 있는 경로
    const g: GradleGuard = { id: "w", dir, tmp, home: root, dataDir: data, hidden: [join(root, "secret")], domains: [] };
    writeFileSync(join(root, "secret"), "x");
    const place = preparePlace(data, "w");
    const ports = await portsFor(place);
    const agent = ensureAgent(data, SOURCE);
    assert.ok(existsSync(agent));
    const outside = createServer((s) => s.end());
    await new Promise<void>((r) => outside.listen(0, "127.0.0.1", r));
    writeFileSync(join(dir, "T.java"), `
import java.net.*; import java.nio.channels.*; import java.nio.file.*;
class T { public static void main(String[] a) throws Exception {
  for (int i = 0; i < 40; i++) try (ServerSocket s = new ServerSocket(0); DatagramSocket d = new DatagramSocket(0)) {
    System.out.println("port " + s.getLocalPort() + " " + d.getLocalPort());
    for (String h : new String[] {"localhost", "127.0.0.1", "::1"}) try (Socket c = new Socket(h, s.getLocalPort())) { s.accept().close(); }
  }
  try { new Socket("127.0.0.1", ${(outside.address() as AddressInfo).port}); System.out.println("닿음"); } catch (SocketException e) { System.out.println("막힘 " + e.getMessage()); }
  for (int p : new int[] {${ports.proxies[0]}, ${ports.last + 5}, 6768}) try { new ServerSocket(p).close(); System.out.println("열림 " + p); } catch (SocketException e) { System.out.println("막힘 " + e.getMessage()); }
  try { Files.readString(Path.of(${JSON.stringify(join(root, "secret"))})); System.out.println("읽힘"); } catch (java.io.IOException e) { System.out.println("막힘 읽기"); }
  System.out.println("tmp " + System.getProperty("java.io.tmpdir") + " " + System.getProperty("http.nonProxyHosts"));
} }`);
    const java = join(execFileSync("/usr/libexec/java_home", [], { encoding: "utf8" }).trim(), "bin/java");
    const r = await new Promise<string>((done) => void execFile("/usr/bin/sandbox-exec", ["-p", profile(g, place, ports), java, "T.java"], { cwd: dir, env: { JAVA_TOOL_OPTIONS: javaOptions(agent, ports, ports.proxies[0]!, tmp) } }, (_, out, err) => done(out + err)));
    outside.close();
    const used = [...r.matchAll(/^port (\d+) (\d+)$/gm)].flatMap((m) => [Number(m[1]), Number(m[2])]);
    assert.equal(used.length, 80, r);
    assert.ok(used.every((p) => p >= ports.first && p <= ports.last), r);
    assert.equal(r.match(/^막힘 /gm)?.length, 5, r);
    assert.ok(!/닿음|열림|읽힘/.test(r), r);
    assert.ok(r.includes(`tmp ${tmp} localhost|127.*|[::1]`), r);
  });
});

describe("게시 토큰과 캐시", () => {
  test("작업 폴더에 그대로 적힌 토큰을 찾고, 이름만 적은 것은 지나친다", () => {
    const cases: [file: string, text: string, found: boolean][] = [
      [".npmrc", "//registry.npmjs.org/:_authToken=npm_fake\n", true], ["packages/a/.npmrc", "registry=x\n_auth = \"ZmFrZQ==\"\n", true], [".npmrc", "//r/:_password=ZmFrZQ==\n", true],
      ["gradle.properties", "gradle.publish.key=fake\n", true], [".npmrc", "//registry.npmjs.org/:_authToken=${NPM_TOKEN}\n", false], [".npmrc", "# _authToken=x\nsave-exact=true\n", false],
      ["gradle.properties", "org.gradle.jvmargs=-Xmx2g\n", false], ["node_modules/x/.npmrc", "_authToken=fake\n", false], ["README.md", "_authToken=fake\n", false],
    ];
    for (const [file, text, found] of cases) {
      const dir = fresh();
      mkdirSync(join(dir, file, ".."), { recursive: true });
      writeFileSync(join(dir, file), text);
      assert.equal(publishToken(dir), found ? file : null, `${file}: ${text}`);
    }
  });

  test("캐시와 Gradle 홈은 워커마다 다르다", () => {
    assert.notEqual(cacheOf("/d", "a"), cacheOf("/d", "b"));
    const places = [placeOf("/d", "a"), placeOf("/d", "b"), placeOf("/other", "a")]; // 번호가 같아도 데이터 폴더가 다르면 다른 워커다.
    for (const k of ["home", "ports", "jvmTmp"] as const) assert.equal(new Set(places.map((p) => p[k])).size, 3, k);
  });
});

function readdirPorts(data: string): number[] {
  return execFileSync("/usr/bin/find", [join(data, "gradle/workers"), "-name", "ports.json"], { encoding: "utf8" }).trim().split("\n").map((f) => (JSON.parse(readFileSync(f, "utf8")) as { first: number }).first);
}
