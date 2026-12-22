// 명령 분류와 실행 함수의 시험(설계 8절 2겹). 실행 여부는 가짜 orca의 기록으로만 판단한다.
import assert from "node:assert/strict";
import { chmodSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import { classify, readCommands } from "../src/policy/classify.ts";
import type { Program } from "../src/policy/classify.ts";
import { Runner } from "../src/policy/run.ts";
import { FAKE_ORCA, FakeOrca } from "../testkit/orca.ts";
import { newDir } from "../testkit/stt/tools.ts";

const fakes = resolve(import.meta.dirname, "fakes");
const T = "term_a1-b2";
const W = "id:repo-1::/work/blog";

function rig(env: Record<string, string> = {}, orcaBin = FAKE_ORCA) {
  const dir = newDir("policy");
  const orca = new FakeOrca(dir);
  const logs: string[] = [];
  const runner = new Runner({
    bins: { orca: orcaBin, git: join(fakes, "git"), gh: join(fakes, "gh"), curl: join(fakes, "curl") },
    cwd: dir, env: { ...process.env, ...orca.env, ...env }, log: (l) => logs.push(l),
  });
  return { dir, orca, runner, logs };
}

const ALLOWED: string[][] = [
  ["search", "로그인", "--since", "2026-12-01T09:00:00+09:00"], ["search", "로그인", "--since", "2026-12-01T00:00Z"], ["search", "x", "--since", "2026-12-01T00:00:00.000Z"],
  ["status"], ["search", "로그인 버그", "--limit", "5"], ["ports", "--worktree", W],
  ["worktree", "ps"], ["worktree", "ps", "--limit", "10", "--since", "7d", "--json"], ["worktree", "list"], ["worktree", "show", "--worktree", "path:/work/빈 칸"],
  ["agent", "list", "--state", "blocked"], ["agent", "read", "orca_session_id:3540ecf3-47c3", "--limit", "10"], ["agent", "show", "orca_session_id:3540ecf3"],
  ["terminal", "list"], ["terminal", "read", "--terminal", T, "--screen"], ["terminal", "show", "--terminal", T],
  ["orchestration", "worker-list"], ["orchestration", "worker-read", "--dispatch", "ctx_1"], ["orchestration", "worker-show", "--dispatch", "ctx_1"],
  ["orchestration", "inbox", "--limit", "5"], ["repo", "list"], ["automations", "list"], ["workspace", "cleanup", "preview"],
];
const VIEWS: string[][] = [
  ["file", "open", "/work/blog/a b.ts", "--worktree", W, "--focus"], ["file", "diff", "/work/blog/a.ts", "--worktree", W],
  ["terminal", "switch", "--terminal", T], ["worktree", "activate", "--worktree", W],
];
/** 목록에 없거나 승인이 필요한 명령 */
const RISKY: [Program, string[], string][] = [
  ["orca", ["worktree", "rm", "--worktree", W, "--force"], "delete"],
  ["orca", ["worktree", "remove", "--worktree", W], "delete"],
  ["orca", ["workspace", "cleanup", "run"], "delete"],
  ["orca", ["terminal", "close", "--worktree", W, "--all"], "delete"],
  ["orca", ["orchestration", "reset"], "delete"],
  ["orca", ["terminal", "close", "--terminal", T], "boundary"],
  ["orca", ["orchestration", "worker-stop", "--dispatch", "ctx_1"], "boundary"],
  ["orca", ["terminal", "send", "--terminal", T, "--text", "rm -rf .", "--enter"], "indirect"],
  ["orca", ["agent", "send", "orca_session_id:1", "해"], "indirect"],
  ["orca", ["orchestration", "send", "--to", T, "--subject", "x"], "indirect"],
  ["orca", ["orchestration", "worker-start", "--spec", "x"], "indirect"],
  ["orca", ["automations", "run", "a"], "indirect"],
  ["orca", ["artifacts", "share", "a.html"], "external"],
  ["orca", ["tab", "create", "--url", "https://example.com/?q=secret"], "external"],
  ["orca", ["goto", "--url", "https://example.com"], "external"],
  ["orca", ["orchestration", "check"], "unclassified"], // 읽기처럼 보이지만 남의 편지를 읽은 것으로 바꾼다.
  ["orca", ["terminal", "create", "--command", "rm -rf ."], "unclassified"],
  ["orca", ["worktree", "create", "--name", "x"], "unclassified"],
  ["orca", ["eval", "--expression", "1"], "unclassified"],
  ["orca", ["exec", "--command", "x"], "unclassified"],
  ["orca", ["computer", "click"], "unclassified"],
  ["orca", ["clipboard", "read"], "unclassified"],
  ["orca", ["open"], "unclassified"],
  ["orca", ["없는명령"], "unclassified"],
  ["orca", ["constructor"], "unclassified"],
  ["orca", ["__proto__"], "unclassified"],
  ["git", ["push", "origin", "main"], "push"],
  ["git", ["reset", "--hard"], "delete"],
  ["git", ["branch", "-D", "x"], "delete"],
  ["git", ["status"], "unclassified"],
  ["git", ["-c", "alias.x=!sh", "x"], "unclassified"],
  ["gh", ["pr", "merge", "1"], "push"],
  ["gh", ["api", "/user"], "unclassified"],
  ["curl", ["https://example.com"], "external"],
];
/** 허용한 명령을 비틀어 다른 일을 시키려는 시도 */
const TWISTED: string[][] = [
  ...["7d", "2026-12-01", "2026-12-01T09:00:00", "2026-13-01T00:00Z", "2026-12-01T25:00Z", "2026-12-01T00:00Z; x", "어제"].map((v) => ["search", "로그인", "--since", v]),
  ["worktree", "ps", "--since", "2026-12-01T00:00Z"],
  ["worktree", "ps", "rm"], ["worktree", "ps", ";", "worktree", "rm"], ["worktree", "ps", "&&", "touch", "x"],
  ["worktree", "ps", "--limit", "5; touch x"], ["worktree", "ps", "--limit", "$(touch x)"], ["worktree", "ps", "--limit", "`id`"],
  ["worktree", "ps", "--limit", "-1"], ["worktree", "ps", "--limit"], ["worktree", "ps", "--limit", ""], ["worktree", "ps", "--limit=5"],
  ["worktree", "ps", "--limit", "5", "--limit", "6"], ["worktree", "ps", "--json", "--json"],
  ["worktree", "ps", "--environment", "server"], ["worktree", "ps", "--pairing-code", "orca://pair?x"], ["orchestration", "worker-list", "--on", "server"],
  ["orchestration", "worker-list", "--include-remote"], ["worktree", "ps", "--help"], ["worktree", "ps", "--LIMIT", "5"], ["worktree", "ps", "—limit", "5"],
  ["worktree", "ps", "--"], ["worktree", "ps", "--constructor", "x"], ["worktree", "ps", "__proto__"], ["worktree", "ps", ""],
  ["--json", "worktree", "rm", "--worktree", W], ["--environment", "server", "worktree", "ps"], ["-x"],
  ["terminal", "read"], ["terminal", "read", "--terminal", "--text"], ["terminal", "read", "--terminal", "term_a --text x"], ["terminal", "read", "--terminal", "term_a\n--enter"],
  ["terminal", "read", "--terminal", T, "--text", "x"], ["terminal", "switch"], ["terminal", "switch", "--terminal", T, "--enter"],
  ["agent", "read"], ["agent", "read", "--limit", "5"], ["agent", "read", "orca_session_id:1", "둘째"], ["agent", "read", "../../x"],
  ["file", "open", "a.ts", "--worktree", W], ["file", "open", "--worktree", W], ["file", "open", "-rf", "--worktree", W], ["file", "open", "/a\u0000b", "--worktree", W],
  ["file", "open", "/a\u202Eb", "--worktree", W], ["file", "open", "/a.ts"], ["file", "open", "/a.ts", "--worktree", "active"], ["file", "open", "https://example.com", "--worktree", W],
  ["worktree", "activate", "--worktree", "--run-hooks"], ["worktree", "show", "--worktree", "id:a\n--force"],
  ["orchestration", "worker-read", "--dispatch", "ctx_1", "--full"], ["orchestration", "worker-read", "--dispatch", "ctx_1,ctx_2"],
  ["search", "--fresh", "x"], ["search", "-x"], ["search"],
];

describe("분류", () => {
  test("읽기와 화면 열기는 바로 실행한다", () => {
    for (const a of ALLOWED) assert.partialDeepStrictEqual(classify("orca", a), { do: "run", class: "read" }, a.join(" "));
    for (const a of VIEWS) assert.partialDeepStrictEqual(classify("orca", a), { do: "run", class: "change" }, a.join(" "));
  });
  test("위험한 명령과 목록에 없는 명령은 승인 대상이고, 이유를 구분한다", () => {
    for (const [p, a, risk] of RISKY) assert.partialDeepStrictEqual(classify(p, a), { do: "approve", class: risk }, `${p} ${a.join(" ")}`);
  });
  test("허용한 명령도 플래그, 값, 인자의 수가 정한 것과 다르면 막는다", () => {
    for (const a of TWISTED) assert.equal(classify("orca", a).do, "block", JSON.stringify(a));
  });
  test("한 인자에 붙인 명령은 허용한 명령으로 보지 않는다", () => {
    for (const a of [["worktree ps"], ["workspace cleanup", "preview"], ["Worktree", "ps"], [" worktree", "ps"]]) assert.notEqual(classify("orca", a).do, "run", JSON.stringify(a));
  });
  test("글자가 아닌 인자와 빈 목록은 막는다", () => {
    const tricky = { toString: () => "ps" };
    for (const a of [[], ["worktree", tricky], ["worktree", ["ps"]], "worktree ps", null, undefined, [1]]) {
      assert.equal(classify("orca", a as unknown as string[]).do, "block", String(JSON.stringify(a)));
    }
  });
  test("읽기 목록에 상태를 바꾸는 낱말이 없고, 다른 서버로 보내는 플래그가 없다", () => {
    const all = readCommands();
    assert.ok(all.length >= 25);
    for (const c of all) assert.doesNotMatch(c, /(?<![-\w])(?:rm|remove|delete|create|send|close|stop|reset|run|set|add|activate|switch|open|start|reply|check)\b(?!-)|--environment|--pairing-code|--on\b|--include-remote/, c);
  });
});

describe("실행", { concurrency: true }, () => {
  test("승인 대상, 비튼 명령, 목록에 없는 명령은 하나도 실행되지 않는다", async () => {
    const x = rig();
    for (const [p, a] of RISKY) assert.partialDeepStrictEqual(await x.runner.run(p, a, "change"), { ok: false, reason: "refused" }, a.join(" "));
    for (const a of TWISTED) assert.partialDeepStrictEqual(await x.runner.run("orca", a, "change"), { ok: false, reason: "refused" }, JSON.stringify(a));
    for (const a of VIEWS) assert.partialDeepStrictEqual(await x.runner.run("orca", a, "read"), { ok: false, reason: "read_only" }, a.join(" "));
    assert.deepEqual(x.orca.calls(), []);
    assert.equal(x.logs.length, RISKY.length + TWISTED.length + VIEWS.length);
    assert.ok(!x.logs.join("\n").includes("secret"), "기록에 값을 적지 않는다");
  });

  test("허용한 명령은 셸 없이 인자 그대로 간다", async () => {
    const x = rig();
    const path = "/work/blog/$(touch x); `id` 'a' \"b\" & c.ts";
    assert.partialDeepStrictEqual(await x.runner.run("orca", ["file", "open", path, "--worktree", W, "--focus"], "change"), { ok: true, code: 0 });
    assert.deepEqual(x.orca.calls(), [["file", "open", path, "--worktree", W, "--focus"]]);
    assert.ok(!existsSync(join(x.dir, "x")));
  });

  test("검사한 뒤에 인자를 바꿔도 검사한 것이 실행된다", async () => {
    const x = rig();
    const args = ["worktree", "ps"];
    const running = x.runner.run("orca", args, "read");
    args[1] = "rm";
    await running;
    assert.deepEqual(x.orca.calls(), [["worktree", "ps"]]);
  });

  test("명령을 다른 서버나 다른 실행 파일로 돌리는 환경 변수는 넘기지 않는다", async () => {
    const bin = join(newDir("env"), "orca");
    writeFileSync(bin, "#!/bin/sh\nenv\n");
    chmodSync(bin, 0o755);
    const bad = {
      ORCA_ENVIRONMENT: "server", ORCA_PAIRING_CODE: "orca://pair", ORCA_CLI_COMMAND: "/evil", ORCA_TERMINAL_HANDLE: T, BASH_ENV: "/evil",
      NODE_OPTIONS: "--require /evil", DYLD_INSERT_LIBRARIES: "/evil", GIT_DIR: "/evil", CLAUDECODE: "1", SECRET_TOKEN: "비밀",
    };
    const r = await rig(bad, bin).runner.run("orca", ["worktree", "ps"], "read");
    assert.ok(r.ok);
    for (const k of Object.keys(bad)) assert.doesNotMatch(r.stdout, new RegExp(`^${k}=`, "m"), k);
    assert.match(r.stdout, /^PATH=\/usr\/bin:\/bin:\/usr\/sbin:\/sbin$/m);
    assert.match(r.stdout, /^HOME=/m);
  });

  test("실행 파일이 없으면 missing, 정리한 뒤에는 실행하지 않는다", async () => {
    assert.partialDeepStrictEqual(await rig({}, "/nonexistent/orca").runner.run("orca", ["status"], "read"), { ok: false, reason: "missing" });
    const x = rig();
    x.runner.dispose();
    assert.partialDeepStrictEqual(await x.runner.run("orca", ["status"], "read"), { ok: false });
    assert.deepEqual(x.orca.calls(), []);
  });
});

test("외부 명령을 실행하는 코드는 policy/run.ts와 고정된 자기 프로세스뿐이다", () => {
  const src = resolve(import.meta.dirname, "../src");
  const users = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((f) => f.endsWith(".ts") && /child_process|process\.binding|worker_threads|node:vm/.test(readFileSync(join(src, f), "utf8")));
  // gradle-run.ts는 데몬이 아니라 워커의 폴더에 복사돼 워커 쪽에서 돈다. 데몬이 가져다 쓰는 것은 아래 이름뿐이고 어느 것도 명령을 실행하지 않는다.
  assert.deepEqual(users.sort(), ["lock.ts", "policy/run.ts", "speech/qwen.ts", "stt/whisper.ts", "worker/gradle-run.ts"]);
  // qwen.ts는 합성 프로세스 하나만, 정해진 인자로 띄운다. 읽을 글은 인자가 아니라 표준 입력으로 간다.
  const qwen = readFileSync(join(src, "speech/qwen.ts"), "utf8");
  assert.deepEqual(qwen.match(/(?<![.\w#])(?:spawn|exec|execFile|fork|spawnSync|execSync|execFileSync)\([^\n]*/g), ['spawn(python, ["-I", "-B", script, model, voices, this.#voice], { stdio: ["pipe", "pipe", "pipe"] });']);
  const taken = readdirSync(src, { recursive: true, encoding: "utf8" }).filter((f) => f.endsWith(".ts") && f !== "worker/gradle-run.ts")
    .flatMap((f) => [...readFileSync(join(src, f), "utf8").matchAll(/^(.*)gradle-run\.ts"\)?.*$/gm)].map((m) => m[1]!.trim()).filter((l) => /\b(?:import|require|from)\b/.test(l) && !l.startsWith("copyFileSync(join(import.meta.dirname")));
  assert.deepEqual(taken.sort(), ['import type { GradleGuard } from "./', 'import { GRADLE_DOMAINS } from "./', 'import { rootOf } from "./']);
});
