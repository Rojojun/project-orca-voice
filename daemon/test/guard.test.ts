// 워커 훅의 문법과 보호 설정의 단위 시험(설계 8절 3겹). 실제 샌드박스는 guard-real.test.ts에서 본다.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { sealed } from "../src/worker/confine.ts";
import { decide } from "../src/worker/guard-hook.ts";
import { refuseDir, writeGuard } from "../src/worker/guard-settings.ts";
import { newDir } from "../testkit/stt/tools.ts";

const root = realpathSync(newDir("guard"));
const [work, tmp] = [join(root, "work"), join(root, "tmp")];
for (const d of [work, tmp]) mkdirSync(d);
for (const f of [join(work, "report.md"), join(tmp, "r.md"), join(root, "밖.md")]) writeFileSync(f, "x");
symlinkSync(join(root, "밖.md"), join(work, "link.md"));
const S = "term_self";
const self = { terminal: S, cwd: work, roots: [work, tmp] };
const D = '--type worker_done --subject "끝" --task-id task_1 --dispatch-id ctx_1';
const B = "orca orchestration send ";

const ALLOW = [
  `${B}--from ${S} --type worker_done --subject "완료" --body "세 파일을 고쳤다. 테스트 통과! 남은 일 없음." --task-id task_1 --dispatch-id ctx_1 --outcome succeeded`,
  `${B}${D} --body-file ./report.md --json`, `${B}${D} --body-file ${tmp}/r.md`, `${B}--from ${S} --type escalation --subject 'Blocked: 권한' --body '비용은 $5' --task-id task_1 --dispatch-id ctx_1`,
  `${B}${D} --body "첫 줄\n둘째 줄; rm -rf / && --to term_x"`, `orca orchestration ask --from ${S} --question "dist 폴더를 지워도 되나요?"`,
  `orca orchestration check --terminal ${S}`, `orca orchestration check --terminal ${S} --wait --timeout-ms 60000 --json`,
];
const DENY = [
  `${B}--to term_other --subject t --body x`, `${B}--to=term_other ${D}`, `${B}--t""o term_other ${D}`, `${B}--t''o term_other ${D}`, `${B}"--to" term_other ${D}`, `${B}--t\\o term_other ${D}`, `${B}$'--to' term_other ${D}`,
  `orca orchestration ask --to run:run_1 --question x`, `orca orchestration ask --question --to run:run_1`, `orca orchestration check --terminal term_other`, `orca orchestration check`, `orca orchestration check --terminal ${S} --terminal term_other`,
  `${B}--type worker_done --task-id t --dispatch-id c --subject --to term_other`, `${B}${D} --on server`, `${B}${D} --on-client pc`, `${B}${D} --chat new`, `${B}${D} --run run_2`, `${B}${D} --from term_other`, `${B}${D} --interrupt`,
  `${B}--type dispatch --subject t --task-id task_1 --dispatch-id ctx_1`, `${B}--subject t --body x`, `${B}${D} --body "$(python3 ship.py)"`, `${B}${D} --body \`id\``, `${B}${D}; python3 ship.py`, `${B}${D} && orca tab list`,
  `${B}${D}\norca tab list`, `${B}${D} | sh`, `${B}${D} > ../out`, `${B}${D} &`, `${B}${D} # x`, `PATH=.:$PATH ${B}${D}`, `ORCA_ENVIRONMENT=x ${B}${D}`, `command ${B}${D}`, `env ${B}--to term_other`, `timeout 5 ${B}--to term_other`,
  `nohup ${B}--to term_other`, `or""ca orchestration send --to term_other`, `'orca' orchestration send --to term_other`, `./orca orchestration send ${D}`, `/Applications/Orca.app/Contents/Resources/bin/orca orchestration send ${D}`,
  `orca orchestration reply --id msg_1 --body x`, `orca orchestration reset`, `orca orchestration worker-start --spec x`, `orca terminal send --terminal term_other --text x`, `orca agent send id x`, `orca worktree rm --worktree x`,
  `orca orchestration constructor --json`, `orca orchestration ask\u00a0--question x`, `${B}${D} --body ~/x*`, `${B}${D} extra`,
  `echo x | xargs ${B}${D}`, `noglob ${B}${D}`, `if true; then ${B}${D}; fi`, `{ ${B}${D}; }`, `! ${B}${D}`, `time ${B}${D}`, `exec ${B}${D}`,
  // 샌드박스 밖에서 읽히므로 작업 폴더 밖의 파일은 보낼 수 없다.
  `${B}${D} --body-file ${root}/밖.md`, `${B}${D} --body-file ../밖.md`, `${B}${D} --body-file link.md`, `${B}${D} --body-file /etc/hosts`, `${B}${D} --body-file 없음.md`, `${B}${D} --body-file ${work}`,
];

describe("훅", () => {
  test("자기 코디네이터에게 보내는 보고, 질문, 확인만 허용한다", () => {
    for (const c of ALLOW) assert.equal(decide(c, self)?.[0], "allow", c);
    for (const c of ALLOW) assert.notEqual(decide(c, { ...self, terminal: undefined })?.[0], "allow", "자기 주소를 모르면 모두 거부한다");
  });
  test("그 밖의 orca 명령과 비튼 표기는 허용하지 않는다", () => {
    for (const c of DENY) assert.notEqual(decide(c, self)?.[0], "allow", c);
  });
  test("삭제와 push는 이유를 알리며 거부하고, 평범한 명령은 판단하지 않는다", () => {
    for (const c of ["rm a", "git push", "git branch -D x", "git update-ref -d refs/heads/x", "git clean -fd", "git stash drop", "npm publish", "find . -delete"]) assert.equal(decide(c, self)?.[0], "deny", c);
    for (const c of ["ls", "npm test", "npm install", "grep -rn orca src", "cd orca-voice", "git commit -qm x", "cat build.gradle", "ls gradle"]) assert.equal(decide(c, self), null, c);
  });
});

describe("보호 설정", () => {
  const guard = writeGuard({ dir: work, shut: sealed({ dir: work, git: { gitDir: join(work, ".git"), commonDir: join(work, ".git") } }), workerDir: join(root, "w1"), dataDir: root, home: homedir(), uid: process.getuid!(), bins: { node: process.execPath, claude: "/x/claude" }, model: "opus", effort: "low", allowedDomains: ["registry.npmjs.org"] });
  test("우회로가 되는 값이 들어가지 않는다", () => {
    const s = JSON.parse(readFileSync(guard.settings, "utf8")) as { permissions: { defaultMode: string; allow: string[] }; sandbox: Record<string, unknown> & { network: object; filesystem: { denyWrite: string[]; denyRead: string[] } } };
    assert.equal(s.permissions.defaultMode, "dontAsk");
    assert.deepEqual(s.permissions.allow, ["Read", "Glob", "Grep", `Edit(/${work}/**)`]);
    assert.partialDeepStrictEqual(s.sandbox, { enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false, excludedCommands: ["orca *"], network: { allowedDomains: ["registry.npmjs.org"], allowLocalBinding: false } });
    for (const p of [`/private/tmp/claude-${process.getuid!()}`, "/private/tmp/claude", join(work, ".git/hooks"), join(work, ".git/config")]) assert.ok(s.sandbox.filesystem.denyWrite.includes(p), p);
    assert.ok(s.sandbox.filesystem.denyRead.includes(join(homedir(), "Library/Application Support/orca")));
    assert.match(readFileSync(guard.script, "utf8"), /export CLAUDE_CODE_TMPDIR='\/private\/tmp\/ov-/);
  });
  test("워커 밖에 복사한 훅이 스스로 도는지 확인할 수 있다", () => {
    assert.equal(execFileSync(process.execPath, [guard.hook, "--self-test"], { encoding: "utf8" }).trim(), "ok");
  });
  test("위험하거나 규칙의 뜻이 달라지는 폴더는 거절한다", () => {
    const o = { dataDir: "/Users/x/Library/Application Support/orca-voice", home: "/Users/x" };
    for (const d of ["/", "/Users", "/Users/x", "/Users/x/.claude", "/Users/x/.claude/a", "/Users/x/Library", "/Users/x/.ssh", "/w/a(b)", "/w/a*", "/w/[id]", "/w/{a}"]) assert.notEqual(refuseDir(d, o), null, d);
    for (const d of ["/Users/x/dev/가게", "/Users/x/a b", "/Users/xy"]) assert.equal(refuseDir(d, o), null, d);
  });
});
