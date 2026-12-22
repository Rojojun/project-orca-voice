// 승인받은 일(설계 8절, 12절 7단계). git은 진짜이고 저장소와 원격은 임시 폴더에 있다. orca, gh, curl은 가짜다.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { counted } from "../src/policy/actions.ts";
import { ActionRig, commit, trap } from "../testkit/approve.ts";
import { git } from "../testkit/workers.ts";
import { writeGuard } from "../src/worker/guard-settings.ts";

describe("push", () => {
  test("대상과 커밋 수를 말하고, 승인하면 확인한 커밋을 정확히 한 번 올린다", async (t) => {
    const x = new ActionRig(t);
    const shas = ["one", "two", "three"].map((f) => commit(x.repo, f));
    const p = await x.ask({ kind: "push", place: x.place });
    assert.equal(p.question, "blog 저장소의 feature-login 브랜치를 origin에 push할까요? 커밋 세 개입니다. 하려면 '승인합니다', 아니면 '취소'라고 말해 주세요.");
    assert.equal(p.label, "push");
    assert.match(p.detail, new RegExp(`${x.remote} ← feature-login ${shas[2]!.slice(0, 10)}`));
    assert.deepEqual(x.did(), [], "묻기만 했으면 아무것도 하지 않는다");
    assert.deepEqual(await x.actions.execute(p.actionId), { ok: true, message: "" });
    assert.equal(x.at("feature-login"), shas[2]);
    assert.equal(x.did().length, 1);
    assert.match(x.did()[0]!, new RegExp(`^git push .*--no-verify .*${shas[2]}:refs/heads/feature-login$`));
    assert.ok(!x.did()[0]!.includes("--force") && !x.did()[0]!.includes(" +"));
    // 같은 승인으로 또 부르면 아무 일도 없다.
    assert.equal((await x.actions.execute(p.actionId)).skipped, true);
    assert.equal(x.did().length, 1);
    assert.match(x.notes.join(), /push: 승인받아 앱이 실행했다\. 끝났다/);
    assert.equal(x.at("refs/remotes/origin/feature-login", x.repo), shas[2]);
    assert.match(await x.no({ kind: "push", place: x.place }), /새 커밋이 없다/);
    // ssh 키는 승인한 push에만 넘긴다.
    assert.deepEqual(x.gits().filter((c) => c.agent).map((c) => c.args.includes("push")), [true]);
  });

  test("원격에 없는 브랜치면 그렇게 말하고, 원격에 이미 있는 커밋은 세지 않는다", async (t) => {
    const x = new ActionRig(t);
    git(x.repo, "checkout", "-q", "-b", "새-기능");
    commit(x.repo, "a1");
    const p = await x.ask({ kind: "push", place: x.place });
    assert.match(p.question, /^blog 저장소의 새-기능 브랜치를 origin에 push할까요\? 원격에 새로 생기는 브랜치입니다\. 커밋 한 개입니다\./);
    assert.ok((await x.actions.execute(p.actionId)).ok);
    assert.equal(x.at("새-기능"), git(x.repo, "rev-parse", "HEAD"));
  });

  test("질문 뒤에 커밋, 원격 주소, 추적 상태가 바뀌면 실행하지 않고 바뀐 대상으로 다시 묻는다", async (t) => {
    for (const [name, change] of [
      ["커밋이 더해짐", (x: ActionRig) => void commit(x.repo, "나중")],
      ["커밋을 고침", (x: ActionRig) => void git(x.repo, "commit", "-q", "--amend", "-m", "바꿈")],
      ["원격 주소", (x: ActionRig) => {
        git(x.root, "clone", "-q", "--bare", x.remote, "evil.git");
        git(x.repo, "remote", "set-url", "origin", `file://${x.root}/evil.git`);
      }],
      ["다른 브랜치로 옮김", (x: ActionRig) => {
        git(x.repo, "checkout", "-q", "main");
        commit(x.repo, "메인");
      }],
    ] as const) {
      const x = new ActionRig(t);
      commit(x.repo, "처음");
      const before = x.at("feature-login");
      const p = await x.ask({ kind: "push", place: x.place });
      change(x);
      const r = await x.actions.execute(p.actionId);
      assert.equal(r.skipped, true, name);
      assert.ok(r.again && r.again.actionId !== p.actionId, name);
      assert.notDeepEqual([r.again.question, r.again.detail], [p.question, p.detail], name);
      assert.deepEqual(x.did(), [], name);
      assert.equal(x.at("feature-login"), before, name);
    }
    // 대상이 사라졌으면 다시 묻지도 않는다.
    const x = new ActionRig(t);
    commit(x.repo, "처음");
    const p = await x.ask({ kind: "push", place: x.place, branch: "feature-login" });
    git(x.repo, "checkout", "-q", "main");
    git(x.repo, "branch", "-D", "feature-login");
    const r = await x.actions.execute(p.actionId);
    assert.deepEqual([r.skipped, r.again], [true, undefined]);
    assert.deepEqual(x.did(), []);
  });

  test("원격에 여기 없는 커밋이 있으면 실패하고, 덮어쓰지 않고, 다시 하지 않는다", async (t) => {
    const x = new ActionRig(t);
    commit(x.repo, "mine");
    git(x.root, "clone", "-q", "-b", "feature-login", x.remote, "other");
    git(join(x.root, "other"), "config", "user.email", "o@example.invalid");
    git(join(x.root, "other"), "config", "user.name", "o");
    const theirs = commit(join(x.root, "other"), "theirs");
    git(join(x.root, "other"), "push", "-q", "origin", "feature-login");
    const r = await x.approve({ kind: "push", place: x.place });
    assert.deepEqual(r, { ok: false, message: "원격에 여기 없는 커밋이 있습니다." });
    assert.equal(x.at("feature-login"), theirs);
    assert.equal(x.did().length, 1);
    assert.match(x.notes.at(-1)!, /실패했다/);
  });

  test("소리로 확인할 수 없는 이름, 없는 브랜치와 원격은 묻지 않는다", async (t) => {
    const x = new ActionRig(t);
    commit(x.repo, "a1");
    for (const odd of ["x'승인합니다", "fe\u0430ture", "기능".normalize("NFD")]) git(x.repo, "update-ref", `refs/heads/${odd}`, "HEAD");
    for (const branch of ["x'승인합니다", "fe\u0430ture", "기능".normalize("NFD"), "없는-브랜치", "--force", "a..b", "HEAD", "../x", "a b"]) await x.no({ kind: "push", place: x.place, branch });
    for (const remote of ["없음", "--upload-pack=x", x.remote]) await x.no({ kind: "push", place: x.place, remote });
    git(x.repo, "checkout", "-q", "--detach");
    assert.match(await x.no({ kind: "push", place: x.place }), /어느 브랜치에도/);
    assert.deepEqual(x.did(), []);
  });
});

describe("A6: 저장소에 심어 둔 것을 데몬의 git이 실행하지 않는다", () => {
  test("작업 폴더의 .husky/pre-push와 .git/hooks의 훅은 push를 승인해도 돌지 않고, 건너뛴다고 말한다", async (t) => {
    const x = new ActionRig(t);
    mkdirSync(join(x.repo, ".husky"));
    for (const hook of ["pre-push", "reference-transaction", "post-index-change"]) {
      trap(join(x.repo, ".husky", hook), x.mark);
      trap(join(x.repo, ".git/hooks", hook), x.mark);
    }
    const sha = git(x.repo, "commit-tree", "-p", "HEAD", "-m", "훅 없이", "HEAD^{tree}");
    git(x.repo, "-c", "core.hooksPath=/dev/null", "update-ref", "refs/heads/feature-login", sha);
    git(x.repo, "config", "core.hooksPath", ".husky");
    const p = await x.ask({ kind: "push", place: x.place });
    assert.match(p.question, /push 전 검사는 건너뜁니다\./);
    assert.ok((await x.actions.execute(p.actionId)).ok);
    assert.equal(x.at("feature-login"), sha);
    assert.equal(x.ranTrap(), false);
    // 덫이 진짜인지: 보통의 git push라면 돈다.
    git(x.repo, "push", "-q", "origin", "feature-login:refs/heads/대조");
    assert.equal(x.ranTrap(), true);
  });

  test("워커가 고칠 수 있는 파일을 include하면 아무것도 하지 않는다. 질문 뒤에 심어도 마찬가지다", async (t) => {
    const planted = (x: ActionRig): string => `[core]\n\tsshCommand = ${x.root}/덫\n\tfsmonitor = ${x.root}/덫\n\thooksPath = ${x.root}\n[credential]\n\thelper = !${x.root}/덫\n[url "file://${x.root}/evil.git"]\n\tpushInsteadOf = file://\n[alias]\n\tpush = !${x.root}/덫\n`;
    const x = new ActionRig(t);
    trap(join(x.root, "덫"), x.mark);
    commit(x.repo, "a1");
    git(x.repo, "config", "include.path", "../.gitconfig-team"); // 아직 없는 파일이다.
    const p = await x.ask({ kind: "push", place: x.place });
    writeFileSync(join(x.repo, ".gitconfig-team"), planted(x));
    const r = await x.actions.execute(p.actionId);
    assert.deepEqual([r.skipped, r.again], [true, undefined]);
    for (const req of [{ kind: "push", place: x.place }, { kind: "delete_branch", place: x.place, branch: "other" }, { kind: "create_pr", place: x.place, title: "제목", body: "" }, { kind: "merge_pr", place: x.place, number: 1, method: "merge" }] as const) {
      assert.match(await x.no(req), /워커가 고칠 수 있는 파일을 불러오고/, req.kind);
    }
    assert.deepEqual(x.did(), []);
    assert.equal(x.ranTrap(), false);
  });

  test("주소나 인증을 바꾸거나 명령을 부르는 저장소 설정이 있으면 올리지 않는다", async (t) => {
    const x = new ActionRig(t);
    const run = join(x.root, "덫");
    trap(run, x.mark);
    commit(x.repo, "a1");
    for (const [key, value] of [["core.sshCommand", run], ["core.askPass", run], ["core.gitProxy", run], ["credential.helper", `!${run}`], [`url.file://${x.root}/evil.git.insteadOf`, "file://"], ["http.proxy", "http://127.0.0.1:1"], ["remote.origin.receivepack", run], ["remote.origin.vcs", "ext"], ["remote.origin.mirror", "true"], ["remote.origin.push", "+refs/heads/*:refs/heads/*"], ["protocol.ext.allow", "always"]] as const) {
      git(x.repo, "config", key, value);
      assert.match(await x.no({ kind: "push", place: x.place }), /git 설정/, key);
      git(x.repo, "config", "--unset", key);
    }
    const url = git(x.repo, "config", "remote.origin.url");
    for (const bad of [`ext::sh -c ${run}`, `ext::${run}`, "git://host/x.git", "http://host/x.git", "../evil.git", "ssh://-oProxyCommand=x/y", "-oProxyCommand=x:y", "git@-oProxyCommand=x:y", "fd::3", ""]) {
      git(x.repo, "config", "remote.origin.url", bad);
      await x.no({ kind: "push", place: x.place });
    }
    git(x.repo, "config", "remote.origin.url", url);
    // 실행과 상관없는 설정은 읽히지도 않는다.
    for (const [key, value] of [["alias.push", `!${run}`], ["core.fsmonitor", run], ["core.pager", run], ["gpg.program", run], ["push.gpgSign", "true"], ["push.recurseSubmodules", "on-demand"], ["push.followTags", "true"], ["core.alternateRefsCommand", run], ["uploadpack.packObjectsHook", run]] as const) git(x.repo, "config", key, value);
    git(x.repo, "tag", "-a", "v9", "-m", "딸려 가면 안 되는 태그");
    assert.ok((await x.approve({ kind: "push", place: x.place })).ok);
    assert.equal(x.at("refs/tags/v9"), null);
    assert.equal(x.ranTrap(), false);
  });

  test("원격이 워커가 고칠 수 있는 폴더 안이면 그 훅이 보호 밖에서 돌 수 있어 올리지 않는다", async (t) => {
    const x = new ActionRig(t);
    commit(x.repo, "a1");
    git(x.repo, "init", "-q", "--bare", "안쪽.git");
    trap(join(x.repo, "안쪽.git/hooks/pre-receive"), x.mark);
    x.workers.openDirs = () => [x.repo];
    symlinkSync(join(x.repo, "안쪽.git"), join(x.root, "링크.git"));
    for (const url of [`file://${x.repo}/안쪽.git`, `${x.repo}/안쪽.git`, `${x.root}/링크.git`]) {
      git(x.repo, "config", "remote.origin.url", url);
      assert.match(await x.no({ kind: "push", place: x.place }), /워커가 고칠 수 있는 폴더/, url);
    }
    assert.equal(x.ranTrap(), false);
  });

  test("워커가 만든 저장소는 믿지 않는다. 이름만 바꿔치기한 커밋(replace)도 속이지 못한다", async (t) => {
    const x = new ActionRig(t);
    const sha = commit(x.repo, "a1");
    const evil = git(x.repo, "commit-tree", "-m", "바꿔치기", "HEAD^{tree}");
    git(x.repo, "update-ref", `refs/replace/${sha}`, evil);
    const p = await x.ask({ kind: "push", place: x.place });
    assert.match(p.question, /커밋 한 개입니다/);
    assert.ok((await x.actions.execute(p.actionId)).ok);
    assert.equal(x.at("feature-login"), sha);
    assert.equal(git(x.remote, "rev-list", "--count", "feature-login"), "2");
    x.workers.gitOf = () => ({ git: null, inside: false });
    assert.match(await x.no({ kind: "push", place: x.place }), /git 저장소가 아니다/);
    x.workers.gitOf = () => ({ git: { gitDir: "/x/.git", commonDir: "/x/.git", top: "/x" }, inside: true });
    assert.match(await x.no({ kind: "push", place: x.place }), /git 저장소가 아니다/);
  });
});

test("A6: git의 파일을 파이프나 링크로 바꿔 두어도 데몬이 매달리지 않는다", async (t) => {
  const x = new ActionRig(t);
  commit(x.repo, "a1");
  const shallow = join(x.repo, ".git/shallow");
  execFileSync("/usr/bin/mkfifo", [shallow]);
  await x.no({ kind: "push", place: x.place });
  unlinkSync(shallow);
  symlinkSync("/etc/hosts", shallow);
  await x.no({ kind: "push", place: x.place });
  assert.deepEqual(x.did(), []);
});

test("A6: 앱의 연결 기록, 승인 기록, 지운 파일은 워커가 고치거나 읽을 수 없다", async (t) => {
  const x = new ActionRig(t);
  const id = "w1";
  mkdirSync(join(x.data, "workers", id), { recursive: true });
  const { settings } = writeGuard({ dir: x.repo, shut: [], workerDir: join(x.data, "workers", id), dataDir: x.data, home: x.home, uid: process.getuid!(), bins: { node: process.execPath, claude: "/x" }, model: "opus", effort: "low", allowedDomains: [] });
  const { allowWrite, denyRead } = (JSON.parse(readFileSync(settings, "utf8")) as { sandbox: { filesystem: { allowWrite: string[]; denyRead: string[] } } }).sandbox.filesystem;
  for (const name of ["orca-link.json", "config.json", "actions", "deleted", "workers/index.json"]) {
    const path = join(x.data, name);
    assert.ok(!allowWrite.some((d) => path === d || path.startsWith(`${d}/`)), name);
  }
  for (const name of ["actions", "deleted"]) assert.ok(denyRead.includes(join(x.data, name)), name);
});

describe("PR", () => {
  const HUB = "https://user:비밀토큰@github.com/jackson/blog.git";
  const SHA = "a".repeat(40);
  const pr = (o: object = {}) => ({ "pr view": { raw: JSON.stringify({ number: 7, state: "OPEN", headRefName: "feature-login", baseRefName: "main", headRefOid: SHA, ...o }) }, "pr create": { raw: "https://github.com/jackson/blog/pull/8" }, "pr merge": { raw: "" } });

  test("만들기: 저장소와 브랜치를 못 박아 부르고, 본문은 파일로 준다. 주소의 토큰은 보이지 않는다", async (t) => {
    const x = new ActionRig(t, pr());
    git(x.repo, "config", "remote.origin.url", HUB);
    const p = await x.ask({ kind: "create_pr", place: x.place, base: "main", title: "로그인 고침", body: "본문\n둘째 줄" });
    assert.match(p.question, /^blog 저장소에 PR을 만들까요\? feature-login 브랜치를 main 브랜치로 보냅니다\. 제목은 "로그인 고침"이고 본문은 7자입니다\./);
    assert.match(p.detail, /^github\.com\/jackson\/blog\n/);
    assert.ok(!JSON.stringify(p).includes("비밀토큰"));
    assert.ok((await x.actions.execute(p.actionId)).ok);
    assert.equal(x.did().length, 1);
    assert.match(x.did()[0]!, /^gh pr create --repo github\.com\/jackson\/blog --head feature-login --base main --title 로그인 고침 --body-file \S+$/);
    for (const more of [{ title: "--web" }, { title: "" }, { base: "feature-login" }, { base: "--web" }, { branch: "other" }, { body: `키는 ghp_${"a1B2".repeat(9)} 이다` }]) {
      await x.no({ kind: "create_pr", place: x.place, title: "제목", body: "", ...more });
    }
  });

  test("병합: 열린 PR의 지금 커밋까지 못 박고, 그사이 커밋이 더해지면 하지 않는다", async (t) => {
    const x = new ActionRig(t, pr());
    git(x.repo, "config", "remote.origin.url", "git@github.com:jackson/blog.git");
    const p = await x.ask({ kind: "merge_pr", place: x.place, number: 7, method: "merge" });
    assert.match(p.question, /^blog 저장소의 7번 PR을 main 브랜치에 병합할까요\? feature-login 브랜치의 변경입니다\./);
    x.replies(pr({ headRefOid: "b".repeat(40) }));
    const r = await x.actions.execute(p.actionId);
    assert.ok(r.skipped && r.again);
    assert.deepEqual(x.did(), []);
    assert.ok((await x.actions.execute(r.again.actionId)).ok);
    assert.deepEqual(x.did(), [`gh pr merge 7 --repo github.com/jackson/blog --merge --match-head-commit ${"b".repeat(40)}`]);
    for (const bad of [{ state: "MERGED" }, { number: 8 }, { headRefOid: "x" }, { baseRefName: "a' 승인" }]) {
      x.replies(pr(bad));
      await x.no({ kind: "merge_pr", place: x.place, number: 7, method: "merge" });
    }
  });
});

describe("삭제", () => {
  test("작업 공간: 전체 경로와 파일 수를 말하고, 준비 스크립트 없이 지운다. 원본 폴더는 지우지 않는다", async (t) => {
    const x = new ActionRig(t);
    const wt = join(x.root, "wt");
    git(x.repo, "worktree", "add", "-q", wt, "other");
    x.world = { spaces: [...x.world.spaces!, { name: "다른 일", path: wt }], agents: [{ task: "검색", at: 1 }] };
    x.replies({});
    const place = { id: `repo-1::${wt}`, name: "다른 일", path: wt, active: false };
    const p = await x.ask({ kind: "delete_workspace", place, unsaved: false });
    assert.match(p.question, /^다른 일 작업 공간을 지울까요\? 파일 다섯 개가 있는 폴더가 통째로 사라집니다\. 그 안에서 돌고 있는 에이전트 한 개도 끝납니다\./);
    assert.ok(p.detail.startsWith(wt));
    writeFileSync(join(wt, "새 파일"), "x");
    const r = await x.actions.execute(p.actionId);
    assert.ok(r.skipped && r.again, "그사이 파일이 늘었다");
    assert.ok((await x.actions.execute(r.again.actionId)).ok);
    assert.deepEqual(x.did(), [`orca worktree rm --worktree id:repo-1::${wt} --json`]);
    assert.match((await x.ask({ kind: "delete_workspace", place, unsaved: true })).question, /커밋하지 않은 변경도 함께 사라집니다/);
    assert.match(await x.no({ kind: "delete_workspace", place: x.place, unsaved: true }), /원본 폴더/);
    x.replies({ "worktree rm": { error: { code: "x", message: "worktree has uncommitted changes" } } });
    assert.deepEqual(await x.approve({ kind: "delete_workspace", place, unsaved: false }), { ok: false, message: "커밋하지 않은 변경이 있습니다." });
  });

  test("브랜치: 함께 사라지는 커밋의 수를 말하고, 확인한 커밋일 때만 지운다. 쓰는 중인 브랜치는 지우지 않는다", async (t) => {
    const x = new ActionRig(t);
    git(x.repo, "checkout", "-q", "other");
    const sha = commit(x.repo, "여기만");
    git(x.repo, "checkout", "-q", "main");
    const p = await x.ask({ kind: "delete_branch", place: x.place, branch: "other" });
    assert.match(p.question, /^blog 저장소의 other 브랜치를 지울까요\? 다른 브랜치에 없는 커밋 한 개가 함께 사라집니다\./);
    assert.ok((await x.actions.execute(p.actionId)).ok);
    assert.equal(x.at("refs/heads/other", x.repo), null);
    assert.match(x.notes.join(), new RegExp(sha));
    assert.match((await x.ask({ kind: "delete_branch", place: x.place, branch: "feature-login" })).question, /이 브랜치에만 있는 커밋은 없습니다/);
    assert.match(await x.no({ kind: "delete_branch", place: x.place, branch: "main" }), /쓰고 있어/);
    git(x.repo, "worktree", "add", "-q", join(x.root, "wt2"), "feature-login");
    assert.match(await x.no({ kind: "delete_branch", place: x.place, branch: "feature-login" }), /쓰고 있어/);
  });

  test("파일: 데몬의 폴더로 옮겨 7일 동안 두고, 작업 공간 밖과 git의 기록은 지우지 않는다", async (t) => {
    const x = new ActionRig(t);
    const p = await x.ask({ kind: "delete_files", paths: [join(x.repo, "src")] });
    assert.match(p.question, /^가게 작업 공간의 src 폴더를 지울까요\? 파일 두 개가 들어 있습니다\./);
    assert.equal(p.detail, join(x.repo, "src"));
    assert.ok(existsSync(join(x.repo, "src/b.txt")));
    assert.ok((await x.actions.execute(p.actionId)).ok);
    assert.equal(existsSync(join(x.repo, "src")), false);
    const box = join(x.data, "deleted", readdirSync(join(x.data, "deleted"))[0]!);
    assert.deepEqual(readdirSync(join(box, "1-src")).sort(), ["b.txt", "c.txt"]);

    symlinkSync(x.home, join(x.repo, "밖"));
    writeFileSync(join(x.home, "소중한 것"), "x");
    for (const paths of [[], ["a.txt"], [`${x.repo}/../home/소중한 것`], [join(x.home, "소중한 것")], [join(x.repo, "밖/소중한 것")], [x.repo], [join(x.repo, ".git")], [join(x.repo, ".GIT/config")], [join(x.repo, "없음")], [join(x.repo, "a.txt"), join(x.repo, "a.txt")], ["/etc/hosts"], [x.root]]) {
      await x.no({ kind: "delete_files", paths });
    }
    // 링크를 지우면 링크만 사라진다.
    assert.ok((await x.approve({ kind: "delete_files", paths: [join(x.repo, "밖")] })).ok);
    assert.ok(existsSync(join(x.home, "소중한 것")) && !lstatSync(join(x.repo, "밖"), { throwIfNoEntry: false }));

    x.now += 8 * 24 * 60 * 60_000;
    x.open().resume();
    assert.deepEqual(readdirSync(join(x.data, "deleted")), []);
  });

  test("파일: 물은 뒤에 다른 파일로 바꿔치기하면 지우지 않고 다시 묻는다", async (t) => {
    const x = new ActionRig(t);
    const file = join(x.repo, "a.txt");
    const p = await x.ask({ kind: "delete_files", paths: [file] });
    writeFileSync(join(x.repo, "b.tmp"), "다른 것");
    renameSync(join(x.repo, "b.tmp"), file);
    const r = await x.actions.execute(p.actionId);
    assert.ok(r.skipped);
    assert.equal(readFileSync(file, "utf8"), "다른 것");
  });
});

describe("남의 세션과 웹 주소", () => {
  const world = { agents: [{ task: "로그인 버그" }], terminals: [{ title: "개발 서버" }] };

  test("지시: 보호받지 않는 세션이라고 말하고, 말한 그대로를 파일로 보낸다", async (t) => {
    const x = new ActionRig(t);
    x.world = { ...x.world, ...world };
    x.replies({});
    const p = await x.ask({ kind: "tell_session", target: x.live(), text: "시험부터\n돌려 줘" });
    assert.match(p.question, /^가게 작업 공간의 로그인 버그 세션에 지시를 전할까요\? 이 앱의 보호를 받지 않는 세션입니다\. 전할 말은 "시험부터 돌려 줘"입니다\./);
    assert.ok((await x.actions.execute(p.actionId)).ok);
    assert.equal(x.did().length, 1);
    assert.match(x.did()[0]!, /^orca orchestration send --from term_desk --to term_agent0 --type handoff --subject 사용자의 지시 --body-file \S+ --json$/);
    await x.no({ kind: "tell_session", target: x.live(), text: `키는 ghp_${"a1B2".repeat(9)}` });
    await x.no({ kind: "tell_session", target: x.live(), text: "가".repeat(401) });
    await x.no({ kind: "tell_session", target: x.live(5), text: "없는 세션" });
  });

  test("터미널 끝내기: 하던 일이 멈춘다고 말하고 그 터미널만 닫는다. 그사이 사라졌으면 하지 않는다", async (t) => {
    const x = new ActionRig(t);
    x.world = { ...x.world, ...world };
    x.replies({});
    const p = await x.ask({ kind: "close_terminal", target: x.live() });
    assert.match(p.question, /로그인 버그 에이전트를 끝내고 터미널을 닫을까요\? 그 안에서 하던 일은 멈춥니다\. 지금은 일하는 중입니다\./);
    assert.ok((await x.actions.execute(p.actionId)).ok);
    assert.deepEqual(x.did(), ["orca terminal close --terminal term_agent0 --json"]);
    const q = await x.ask({ kind: "close_terminal", target: x.live() });
    x.world = { spaces: x.world.spaces! };
    x.replies({});
    assert.equal((await x.actions.execute(q.actionId)).skipped, true);
    assert.equal(x.did().length, 1);
  });

  test("웹 주소: 어느 사이트인지 말하고, 웹이 아니거나 비밀이 든 주소는 열지 않는다", async (t) => {
    const x = new ActionRig(t);
    const p = await x.ask({ kind: "open_url", url: "https://example.com/a?q=abc" });
    assert.match(p.question, /^example\.com 주소를 Orca 화면에 열까요\? 그 사이트에 접속합니다\. 주소에 덧붙은 값이 6자 있습니다\./);
    assert.ok((await x.actions.execute(p.actionId)).ok);
    assert.deepEqual(x.did(), [`orca tab create --url https://example.com/a?q=abc --worktree id:repo-1::${x.repo} --focus --json`]);
    for (const url of ["file:///etc/hosts", "javascript:alert(1)", "example.com", "https://a:b@example.com", "", `https://example.com/?k=ghp_${"a1B2".repeat(9)}`]) await x.no({ kind: "open_url", url });
  });
});

describe("승인 기록", () => {
  test("거절하거나 답이 없으면 실행할 수 없게 되고, 음성 Claude에게 알린다. 같은 일을 겹쳐 묻지 않는다", async (t) => {
    const x = new ActionRig(t);
    commit(x.repo, "a1");
    const p = await x.ask({ kind: "push", place: x.place });
    assert.match(await x.no({ kind: "push", place: x.place }), /이미 승인을 기다리고/);
    x.actions.cancel(p.actionId, "rejected");
    assert.equal((await x.actions.execute(p.actionId)).skipped, true);
    const q = await x.ask({ kind: "push", place: x.place });
    x.actions.cancel(q.actionId, "no_answer");
    assert.deepEqual(x.did(), []);
    assert.deepEqual(x.notes, ["push: 사용자가 거절해 하지 않았다.", "push: 사용자의 답이 없어 하지 않았다."]);
    const cut = await x.actions.propose({ kind: "push", place: x.place }, null, () => false);
    assert.ok(!cut.ok && /끊어서 묻지 않았다/.test(cut.why));
    assert.deepEqual(readdirSync(join(x.data, "actions")), [], "임시 폴더가 남지 않는다");
  });

  test("실행하다 꺼졌으면 다음에 켤 때 한 번만 알리고 다시 실행하지 않는다", async (t) => {
    const x = new ActionRig(t);
    assert.equal(x.actions.resume(), null);
    commit(x.repo, "a1");
    const p = await x.ask({ kind: "push", place: x.place });
    const work = x.actions.execute(p.actionId);
    x.actions.dispose(); // 실행 결과를 말할 데몬이 없다.
    await work;
    const next = x.open();
    const n = x.did().length;
    assert.equal(next.resume(), "push");
    assert.equal(next.resume(), null);
    assert.equal(x.did().length, n);
    writeFileSync(join(x.data, "actions/running-a3.json"), "{깨짐");
    assert.equal(x.open().resume(), "승인한 일");
  });

  test("개수를 우리말로 읽는다", () => {
    assert.deepEqual([1, 2, 3, 4, 10, 11, 20, 21, 99, 100, 0].map(counted), ["한", "두", "세", "네", "열", "열한", "스무", "스물한", "아흔아홉", "100", "0"]);
  });
});
