// 워커 띄우기, 소식, 사본과 되돌리기의 시험(설계 6절, 8절 2겹과 4겹). orca만 가짜다. 보호 설정 자체의 시험은 guard-real.test.ts에 있다.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import { classify } from "../src/policy/classify.ts";
import type { Mine } from "../src/policy/classify.ts";
import { Git, findRepo } from "../src/policy/git.ts";
import { rootOf } from "../src/worker/gradle-run.ts";
import { cacheOf } from "../src/worker/guard-settings.ts";
import { DESK, WORKER, WorkerRig, git, mail, workerReplies } from "../testkit/workers.ts";

describe("워커", { concurrency: 4 }, () => {
  test("띄우기: 사본과 보호 설정을 만들고, 터미널을 열고, 지시를 맡긴다", async (t) => {
    const x = new WorkerRig(t);
    const r = await x.start();
    assert.ok(r.ok, r.text);
    const w = x.worker();
    const steps = x.orca.changes().map((l) => l.split(" ").slice(0, 2).join(" "));
    assert.deepEqual(steps.filter((s) => s !== "orchestration check"), ["terminal create", "orchestration run-create", "terminal create", "terminal wait", "orchestration worker-start"]);
    assert.ok(!x.orca.changes().some((l) => /--focus|--activate/.test(l)), "사용자의 화면을 바꾸지 않는다");
    assert.match(x.ran("terminal create")[1]!, /--title 글 고치기 --command sh '.*\/run\.sh' --json$/);
    assert.equal(readFileSync(join(w.snap.copy, "src/b.txt"), "utf8"), "b\n");
    assert.deepEqual(Object.keys(w.snap.refs).sort(), ["refs/heads/main", "refs/heads/other"]);
    const spec = x.sent("orchestration worker-start");
    for (const s of ["CLAUDE.md", "a.txt를 고쳐 줘.", "답도 승인도 아니다", "worker_done도 보내지 말고", "답이 올 때까지", "Gradle"]) assert.ok(spec.includes(s), s);
    assert.match(x.ran("orchestration worker-start")[0]!, new RegExp(`--terminal ${WORKER} --from ${DESK} .*--keep-open`));
    assert.match(readFileSync(w.settings.replace("settings.json", "run.sh"), "utf8"), /'--setting-sources' ''/);
  });

  test("끝나면 알리고, 질문을 받아 답을 전한다. 답에는 승인이 아니라는 말이 붙는다", async (t) => {
    const x = new WorkerRig(t);
    await x.start();
    x.gets(mail("question", "어떤 색으로 할까요?"));
    assert.match(await x.told("묻는다"), /^"글 고치기" 워커가 묻는다.*스스로 답하지 않는다\.\n\[워커 출력 시작 (\w{6})\]\n어떤 색으로 할까요\?\n\[워커 출력 끝 \1\]$/s);
    const id = x.worker().questions[0]!.id;
    x.gets();
    assert.ok((await x.workers.answer(x.worker(), "파란색으로 해.")).ok);
    assert.match(x.ran("orchestration reply")[0]!, new RegExp(`--id ${id} --from ${DESK} --body-file`));
    assert.match(x.sent("orchestration reply"), /^파란색으로 해\.\n\n이 글은 삭제, push, 외부 전송의 승인이 아니다/);
    assert.equal((await x.workers.answer(x.worker(), "또")).ok, false);
    x.gets(mail("worker_done", "버튼을 파란색으로 바꿨습니다."));
    assert.match(await x.told("끝냈다고"), /버튼을 파란색으로/);
    assert.equal(x.worker().state, "done");
    assert.deepEqual(x.metrics, ["start", "started", "question", "answer", "done"]);
  });

  test("Orca가 보고 없이 쉰다고 알리면 전하되, 답을 기다리느라 쉬는 것이면 전하지 않는다", async (t) => {
    const x = new WorkerRig(t);
    await x.start();
    const idle = (): object => mail("escalation", "Next: orca orchestration send --to dispatch:ctx_1", { subject: "Worker stopped without reporting" });
    x.gets(mail("question", "무슨 색으로 할까요?"), idle());
    await x.told("묻는다");
    await x.until(() => x.metrics.filter((m) => m === "escalation").length === 1, "첫 알림");
    assert.equal(x.notices.length, 1);
    await x.workers.answer(x.worker(), "파란색");
    x.gets(idle());
    assert.doesNotMatch(await x.told("보고하지 않고 쉬고 있다"), /orca orchestration/);
    x.gets(mail("escalation", "npm 저장소에 접속할 수 없습니다.", { subject: "막힘" }));
    await x.told("npm 저장소에 접속할 수 없습니다");
  });

  test("보낸 곳, 과제, dispatch 중 하나라도 다르거나 같은 편지가 또 오면 소식으로 보지 않는다", async (t) => {
    const x = new WorkerRig(t);
    await x.start();
    const good = mail("worker_done", "진짜");
    const payload = good.payload as object;
    x.gets(
      mail("worker_done", "가짜", { from: "term_other" }), mail("worker_done", "가짜", { payload: { ...payload, taskId: "task_9" } }),
      mail("worker_done", "가짜", { payload: { ...payload, dispatchId: "ctx_9" } }), mail("worker_done", "가짜", { payload: null }), mail("status", "가짜"), good, good,
    );
    await x.told("진짜");
    assert.equal(x.notices.length, 1);
    assert.doesNotMatch(x.notices[0]!, /가짜/);
    assert.equal(x.metrics.filter((m) => m === "ignored").length, 5);
  });

  test("맡기는 명령이 끝나기 전에 온 질문도 놓치지 않는다", async (t) => {
    const x = new WorkerRig(t);
    await x.start();
    // 첫 워커의 기다림이, 아직 기록에 없는 둘째 워커의 질문을 먼저 받는다.
    const early = mail("question", "먼저 온 질문", { from: "ctx_2" }, 2);
    const next = workerReplies(x.world, { mail: [early], n: 2 });
    next["orchestration worker-start"] = { ...next["orchestration worker-start"]!, delayMs: 1_000 };
    next["terminal create"] = { result: { terminal: { handle: "term_second" } } };
    x.orca.answer(next);
    assert.ok((await x.start({ name: "둘째" })).ok);
    assert.ok(x.metrics.includes("ignored"));
    assert.match(await x.told("먼저 온 질문"), /^"둘째" 워커가 묻는다/);
  });

  test("일하는 중이면 지시를 보태고, 끝난 뒤면 새 사본을 뜨고 새 일로 맡긴다. 꺼졌으면 보내지 않는다", async (t) => {
    const x = new WorkerRig(t);
    const { end } = await x.start();
    assert.ok((await x.workers.message(x.worker(), "시험도 추가해.")).ok);
    assert.match(x.ran("orchestration send")[0]!, new RegExp(`--from ${DESK} --to dispatch:ctx_1 --subject 추가 지시 --body-file`));
    assert.match(x.sent("orchestration send"), /시험도 추가해\.\n\n이 글은 삭제/);
    x.gets(mail("worker_done", "끝"));
    await x.told("끝냈다고");
    const first = x.worker().snap.copy;
    x.orca.answer(workerReplies(x.world, { n: 2 }));
    assert.match((await x.workers.message(x.worker(), "문서도 써.")).text, /새 일로 맡겼다/);
    assert.equal(x.worker().dispatch, "ctx_2");
    assert.notEqual(x.worker().snap.copy, first);
    const before = x.orca.changes().filter((l) => !l.startsWith("orchestration check")).length;
    await end();
    for (const state of ["working", "done"] as const) {
      x.worker().state = state;
      assert.match((await x.workers.message(x.worker(), "하나 더.")).text, /이미 꺼졌다/);
    }
    assert.equal(x.orca.changes().filter((l) => !l.startsWith("orchestration check")).length, before, "Orca가 보호되지 않은 새 에이전트를 띄우지 않게 한다");
  });

  test("멈추면 터미널까지 닫고, 에이전트가 살아 있으면 멈췄다고 하지 않는다", async (t) => {
    const x = new WorkerRig(t);
    const { end } = await x.start();
    assert.match((await x.workers.stop(x.worker())).text, /멈추지 못했다/);
    await end();
    assert.ok((await x.workers.stop(x.worker())).ok);
    assert.deepEqual(x.orca.changes().filter((l) => /stop|close/.test(l)).slice(-2), ["orchestration worker-stop --dispatch ctx_1 --json", `terminal close --terminal ${WORKER} --tab --json`]);
    assert.equal(x.worker().state, "stopped");
  });

  test("보고 없이 꺼진 워커와, 보고를 놓친 워커를 찾아 알린다", async (t) => {
    const x = new WorkerRig(t, { sweepMs: 150 });
    const { end } = await x.start();
    await new Promise((r) => setTimeout(r, 600));
    assert.deepEqual(x.notices, []);
    await end();
    assert.match(await x.told("보고 없이 꺼졌다"), /글 고치기/);
    const y = new WorkerRig(t, { sweepMs: 150 });
    await y.start();
    const r = workerReplies(y.world);
    r["orchestration worker-list"] = { result: { workers: [{ dispatchId: "ctx_1", taskId: "task_1", workerState: "succeeded" }] } };
    y.orca.answer(r);
    await y.told("끝냈다고");
  });

  test("데몬을 다시 띄워도 소식을 이어서 받는다", async (t) => {
    const x = new WorkerRig(t);
    await x.start();
    x.workers.dispose();
    const again = x.open();
    t.after(() => again.dispose());
    x.gets(mail("worker_done", "다시 띄운 뒤의 보고"));
    again.resume();
    await x.told("다시 띄운 뒤의 보고");
  });

  test("준비가 오래 걸리면 띄우는 중이라고 답하고, 실패는 나중에 알린다", async (t) => {
    const x = new WorkerRig(t, { patienceMs: 50 });
    const r = workerReplies(x.world);
    r["terminal wait"] = { result: { wait: { satisfied: false, blockedReason: "agent-trust-workspace" } } };
    r[`terminal read --terminal ${WORKER}`] = { result: { terminal: { tail: ["Trust this repository?"] } } };
    x.orca.answer(r);
    assert.match((await x.workers.start({ place: x.place, task: "해", name: "믿음", fresh: false })).text, /띄우는 중이다/);
    assert.match(await x.told("띄우지 못했다"), /"믿음".*믿는다고 답해야 한다/s);
    assert.deepEqual(x.ran("terminal close"), [`terminal close --terminal ${WORKER} --tab --json`]);
    assert.equal(x.worker(), undefined);
  });

  test("홈 폴더, 앱의 폴더, 괄호가 든 폴더에서는 띄우지 않고, 사본을 못 만들어도 띄우지 않는다", async (t) => {
    const x = new WorkerRig(t);
    const odd = join(x.root, "가게 (사본)");
    mkdirSync(odd);
    for (const path of [process.env.HOME!, "/", join(process.env.HOME!, ".claude"), x.data, odd]) {
      assert.equal((await x.workers.start({ place: { ...x.place, path }, task: "해", name: "이름", fresh: false })).ok, false, path);
    }
    const locked = join(x.repo, "잠김.txt");
    writeFileSync(locked, "x");
    chmodSync(locked, 0o000);
    assert.match((await x.start()).text, /사본을 만들지 못했다/);
    chmodSync(locked, 0o600);
    assert.ok(!x.ran("terminal create").some((l) => l.includes("run.sh")));
    assert.ok((await x.start()).ok);
  });

  test("작업 폴더에 게시 토큰이 적혀 있으면 값은 말하지 않고 띄우지 않는다", async (t) => {
    const x = new WorkerRig(t);
    writeFileSync(join(x.repo, ".npmrc"), "//registry.npmjs.org/:_authToken=npm_fakefake\n");
    const refused = await x.workers.start({ place: x.place, task: "해", name: "이름", fresh: false });
    assert.equal(refused.ok, false);
    assert.match(refused.text, /\.npmrc에 패키지를 게시할 수 있는 토큰/);
    assert.doesNotMatch(refused.text, /npm_fakefake/);
    assert.ok(!x.ran("terminal create").some((l) => l.includes("run.sh")));
    writeFileSync(join(x.repo, ".npmrc"), "//registry.npmjs.org/:_authToken=${NPM_TOKEN}\n");
    assert.ok((await x.start()).ok, "이름만 적은 것은 띄운다");
  });

  test("새 작업 공간은 준비 스크립트 없이 만들고 거기서 띄운다", async (t) => {
    const x = new WorkerRig(t);
    const made = join(x.root, "새 공간");
    git(x.repo, "worktree", "add", "-q", "-b", "new", made);
    const r = workerReplies(x.world);
    r["worktree create"] = { result: { worktree: { id: `repo-1::${made}`, path: made, displayName: "로그인-버그" } } };
    r[`terminal create --worktree id:repo-1::${made} --title orca-voice`] = { result: { terminal: { handle: DESK } } };
    x.orca.answer(r);
    const done = await x.start({ name: "로그인 버그!", fresh: true });
    assert.ok(done.ok, done.text);
    assert.deepEqual(x.ran("worktree create"), ["worktree create --repo id:repo-1 --name 로그인-버그 --no-parent --setup skip --json"]);
    assert.equal(x.worker().dir, made);
    assert.equal(x.worker().git!.commonDir, join(x.repo, ".git"));
  });

  test("키나 토큰이 든 글은 띄우기, 지시, 답 어디로도 보내지 않는다", async (t) => {
    const x = new WorkerRig(t);
    const key = `ghp_${"aB3dE6gH9".repeat(4)}`;
    const refused = await x.workers.start({ place: x.place, task: `토큰 ${key} 을 써.`, name: "이름", fresh: false });
    assert.match(refused.text, /보내지 않았다.*GitHub 토큰/);
    assert.deepEqual(x.orca.calls(), []);
    await x.start();
    x.gets(mail("question", "토큰이 뭐죠?"));
    await x.told("묻는다");
    for (const r of [await x.workers.message(x.worker(), key), await x.workers.answer(x.worker(), `비밀번호는 hunter42x9야`)]) {
      assert.equal(r.ok, false);
      assert.ok(!r.text.includes(key) && !r.text.includes("hunter"), "값을 되돌려주지 않는다");
    }
    assert.deepEqual([...x.ran("orchestration send"), ...x.ran("orchestration reply")], []);
    assert.equal(x.worker().questions.length, 1);
  });
});

describe("사본", { concurrency: 4 }, () => {
  test("스크립트로 지우거나 비운 파일, 지운 브랜치와 stash를 찾아 알리고 되돌린다. 옮긴 것과 이름을 바꾼 것은 세지 않는다", async (t) => {
    const x = new WorkerRig(t);
    mkdirSync(join(x.repo, "node_modules"));
    for (const f of ["빈 이름.txt", "옮길 것.txt", "실행.sh"]) writeFileSync(join(x.repo, f), `${f}의 내용\n`);
    chmodSync(join(x.repo, "실행.sh"), 0o755);
    symlinkSync("a.txt", join(x.repo, "링크"));
    writeFileSync(join(x.repo, "a.txt"), "고치던 것\n");
    git(x.repo, "stash");
    git(x.repo, "branch", "renamed", "main");
    git(x.repo, "tag", "v1");
    git(x.repo, "commit", "-qm", "다른 커밋", "--allow-empty");
    git(x.repo, "branch", "only-here");
    await x.start();
    const other = git(x.repo, "rev-parse", "other");
    // 워커가 하는 일
    rmSync(join(x.repo, "src"), { recursive: true });
    rmSync(join(x.repo, "node_modules"), { recursive: true });
    for (const f of ["실행.sh", "링크"]) unlinkSync(join(x.repo, f));
    truncateSync(join(x.repo, "빈 이름.txt"), 0);
    renameSync(join(x.repo, "옮길 것.txt"), join(x.repo, "옮긴 것.txt"));
    git(x.repo, "update-ref", "-d", "refs/heads/other");
    git(x.repo, "stash", "clear");
    git(x.repo, "tag", "-d", "v1");
    git(x.repo, "branch", "-m", "only-here", "moved");
    x.gets(mail("worker_done", "정리했습니다."));
    const told = await x.told("정리했습니다");
    for (const s of ["사라진 파일 4개", "src/b.txt", "src/c.txt", "실행.sh", "링크", "비워진 파일 1개: 빈 이름.txt", "사라진 브랜치나 태그 3개", "other", "stash", "v1", "node_modules", "되돌릴지 묻는다"]) assert.ok(told.includes(s), `${s}\n${told}`);
    assert.doesNotMatch(told, /옮길 것|only-here|renamed/);
    assert.match((await x.workers.restore(x.worker())).text, /사라진 것 8개를 모두/);
    assert.equal(readFileSync(join(x.repo, "src/c.txt"), "utf8"), "c\n");
    assert.equal(readFileSync(join(x.repo, "빈 이름.txt"), "utf8"), "빈 이름.txt의 내용\n");
    assert.equal(statSync(join(x.repo, "실행.sh")).mode & 0o777, 0o755);
    assert.equal(readFileSync(join(x.repo, "링크"), "utf8"), "a\n");
    assert.equal(git(x.repo, "rev-parse", "other"), other);
    assert.match(git(x.repo, "stash", "show", "-p", "refs/stash"), /고치던 것/);
    assert.equal(git(x.repo, "tag"), "v1");
    assert.equal((await x.workers.restore(x.worker())).ok, false, "두 번 되돌리지 않는다");
    assert.deepEqual(x.metrics.slice(-3), ["done", "lost 8", "restored 8"]);
  });

  test("커밋이 정리된 뒤에도, 지금 브랜치였어도 묶음에서 되살린다", async (t) => {
    const x = new WorkerRig(t);
    git(x.repo, "switch", "-qc", "work");
    writeFileSync(join(x.repo, "w.txt"), "w\n");
    git(x.repo, "add", ".");
    git(x.repo, "commit", "-qm", "일");
    const commit = git(x.repo, "rev-parse", "work");
    await x.start();
    git(x.repo, "update-ref", "-d", "refs/heads/work");
    git(x.repo, "reflog", "expire", "--expire=now", "--all");
    unlinkSync(join(x.repo, ".git/index"));
    git(x.repo, "gc", "-q", "--prune=now");
    assert.throws(() => git(x.repo, "cat-file", "-e", commit));
    x.gets(mail("worker_done", "끝"));
    assert.match(await x.told("사라진 브랜치"), /work/);
    assert.ok((await x.workers.restore(x.worker())).ok);
    assert.equal(git(x.repo, "rev-parse", "work"), commit);
  });

  test("되돌릴 때 있는 파일을 덮어쓰지 않고, 밖을 가리키는 링크를 거쳐 쓰지 않는다", async (t) => {
    const x = new WorkerRig(t);
    const { end } = await x.start();
    const outside = join(x.root, "밖");
    mkdirSync(outside);
    rmSync(join(x.repo, "src"), { recursive: true });
    unlinkSync(join(x.repo, "a.txt"));
    x.gets(mail("worker_done", "끝"));
    await x.told("사라진 파일 3개");
    await end();
    assert.doesNotMatch((await x.workers.stop(x.worker())).text, /사라졌다/, "이미 알린 것을 또 세지 않는다");
    symlinkSync(outside, join(x.repo, "src"));
    writeFileSync(join(x.repo, "a.txt"), "그사이 새로 만든 것\n");
    const r = await x.workers.restore(x.worker());
    assert.equal(r.ok, false);
    assert.match(r.text, /3개는 되돌리지 못했다/);
    assert.equal(readFileSync(join(x.repo, "a.txt"), "utf8"), "그사이 새로 만든 것\n");
    assert.ok(!existsSync(join(outside, "b.txt")));
  });

  test("git이 아닌 폴더에서도 파일을 되돌리고, 7일이 지난 사본만 지운다", async (t) => {
    const x = new WorkerRig(t);
    const plain = join(x.root, "그냥 폴더");
    mkdirSync(plain);
    writeFileSync(join(plain, "메모.txt"), "m\n");
    x.world.spaces!.push({ name: "그냥", path: plain });
    x.gets();
    const { end } = await x.start({ place: { ...x.place, id: `repo-1::${plain}`, path: plain } });
    assert.equal(x.worker().git, null);
    unlinkSync(join(plain, "메모.txt"));
    x.gets(mail("worker_done", "끝"));
    await x.told("메모.txt");
    assert.ok((await x.workers.restore(x.worker())).ok);
    const kept = x.worker().snap.copy;
    // 워커마다 따로 둔 npm 캐시, Gradle 홈, JVM의 임시 폴더도 사본과 함께 남고 함께 지워진다.
    const [cache, gradle, jvmTmp] = [cacheOf(x.data, x.worker().id), rootOf(x.data, x.worker().id), join(x.root, "ov-0123456789ab")];
    for (const d of [cache, gradle, jvmTmp]) mkdirSync(d, { recursive: true });
    writeFileSync(join(gradle, "jvm-tmp"), jvmTmp);
    const again = x.open();
    t.after(() => again.dispose());
    again.resume();
    await new Promise((r) => setTimeout(r, 300));
    for (const d of [kept, cache, gradle, jvmTmp]) assert.ok(existsSync(d), d);
    const file = join(x.data, "workers/index.json");
    writeFileSync(file, readFileSync(file, "utf8").replace(/"at":\d+/g, `"at":${Date.now() - 8 * 86_400_000}`));
    const later = x.open();
    t.after(() => later.dispose());
    later.resume();
    await new Promise((r) => setTimeout(r, 300));
    assert.ok(existsSync(kept), "아직 떠 있는 워커의 사본은 지우지 않는다");
    await end();
    later.resume();
    await x.until(() => [kept, cache, gradle, jvmTmp].every((d) => !existsSync(d)), "오래된 사본과 캐시 지우기");
    assert.ok(existsSync(join(plain, "메모.txt")));
  });
});

describe("데몬의 git과, 데몬이 만든 것에만 하는 명령", { concurrency: true }, () => {
  test("워커가 바꾼 훅, 감시 프로그램, 설정은 데몬의 git에서 실행되지 않는다", async (t) => {
    const x = new WorkerRig(t);
    await x.start();
    const w = x.worker();
    const ran = join(x.root, "ran.txt");
    mkdirSync(join(x.repo, ".husky"));
    for (const h of ["pre-push", "reference-transaction", "post-checkout", "fsmonitor", "pre-auto-gc"]) {
      writeFileSync(join(x.repo, ".husky", h), `#!/bin/sh\necho ${h} >> '${ran}'\n`);
      chmodSync(join(x.repo, ".husky", h), 0o755);
    }
    git(x.repo, "config", "core.hooksPath", ".husky");
    git(x.repo, "config", "core.fsmonitor", join(x.repo, ".husky/fsmonitor"));
    // 옵션이 없으면 실행된다. 시험이 헛돌지 않는다는 확인이다.
    git(x.repo, "push", "-q", "origin", "main");
    git(x.repo, "status");
    assert.match(readFileSync(ran, "utf8"), /pre-push/);
    assert.match(readFileSync(ran, "utf8"), /fsmonitor/);
    writeFileSync(ran, "");
    git(x.repo, "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "update-ref", "-d", "refs/heads/other");
    x.gets(mail("worker_done", "끝"));
    await x.told("other");
    assert.ok((await x.workers.restore(w)).ok);
    assert.equal(readFileSync(ran, "utf8"), "");

    writeFileSync(join(x.repo, "더.txt"), "[gc]\n\tauto = 1\n");
    git(x.repo, "config", "include.path", "../더.txt");
    const own: Mine = { desk: null, terminals: new Set(), dispatches: new Set(), questions: new Set(), commands: new Set(), store: join(x.data, "workers"), gitDirs: new Set([join(x.repo, ".git")]) };
    const place = await findRepo(x.runner, own, x.repo);
    const r = await new Git(x.runner, () => own, place!, [x.repo]).run(["for-each-ref", "--format=%(refname) %(objectname)"]);
    assert.ok(!r.ok && /워커가 고칠 수 있는 파일/.test(r.why));
  });

  test("데몬이 만든 대상과 정한 모양이 모두 맞을 때만 실행하고, 하나라도 다르면 승인 대상이다", () => {
    const own: Mine = {
      desk: "term_d", terminals: new Set(["term_w"]), dispatches: new Set(["ctx_1"]), questions: new Set(["msg_1"]), commands: new Set(["sh '/s/run.sh'"]), store: "/s", gitDirs: new Set(["/r/.git"]),
    };
    const good: string[][] = [
      ["terminal", "create", "--worktree", "id:r::/w", "--title", "로그인", "--command", "sh '/s/run.sh'"], ["terminal", "close", "--terminal", "term_w", "--tab"],
      ["orchestration", "worker-start", "--terminal", "term_w", "--from", "term_d", "--spec-file", "/s/a/n.md", "--task-title", "로그인", "--keep-open"],
      ["orchestration", "send", "--from", "term_d", "--to", "dispatch:ctx_1", "--subject", "추가", "--body-file", "/s/a/n.md"], ["orchestration", "reply", "--id", "msg_1", "--from", "term_d", "--body-file", "/s/n.md"],
      ["orchestration", "worker-stop", "--dispatch", "ctx_1"], ["orchestration", "check", "--terminal", "term_d", "--wait", "--timeout-ms", "50000"],
      ["worktree", "create", "--repo", "id:r", "--name", "로그인-버그", "--no-parent", "--setup", "skip"],
    ];
    for (const a of good) {
      assert.partialDeepStrictEqual(classify("orca", a, own), { do: "run", class: "change" }, a.join(" "));
      assert.notEqual(classify("orca", a).do, "run", `소유 정보 없이: ${a.join(" ")}`);
      // 값을 하나씩 남의 것으로 바꾸거나 빼면 실행되지 않는다.
      for (let i = 2; i < a.length; i++) {
        if (["--timeout-ms", "--wait", "--tab"].includes(a[i]!) || a[i - 1] === "--timeout-ms") continue;
        const swapped = a.with(i, a[i]!.startsWith("--") ? "--environment" : a[i - 1] === "--subject" || /title|--name|--worktree|--repo/.test(a[i - 1]!) ? "--to" : "term_other");
        for (const bad of [swapped, a.toSpliced(i, 1)]) assert.notEqual(classify("orca", bad, own).do, "run", bad.join(" "));
      }
      for (const more of [["--environment", "x"], ["--on", "server"], ["--focus"], ["--interrupt"], [a[2]!, a[3]!]]) assert.notEqual(classify("orca", [...a, ...more], own).do, "run", [...a, ...more].join(" "));
    }
    for (const a of [
      ["orchestration", "send", "--from", "term_d", "--to", "term_w", "--subject", "x", "--body-file", "/s/n.md"], ["orchestration", "send", "--from", "term_d", "--to", "run:run_1", "--subject", "x", "--body-file", "/s/n.md"],
      ["orchestration", "send", "--from", "term_d", "--to", "dispatch:ctx_1", "--subject", "x", "--body-file", "/s/../etc/passwd"], ["terminal", "close", "--terminal", "term_w", "--all"],
      ["terminal", "send", "--terminal", "term_w", "--text", "x"], ["worktree", "create", "--repo", "id:r", "--name", "x", "--no-parent", "--setup", "run"], ["worktree", "rm", "--worktree", "id:x"],
    ]) assert.notEqual(classify("orca", a, own).do, "run", a.join(" "));
    const safe = ["--git-dir=/r/.git", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false"];
    const gits = [["for-each-ref", "--format=%(refname) %(objectname)"], ["bundle", "create", "/s/a.bundle", "--all"]];
    for (const g of gits) {
      assert.equal(classify("git", [...safe, ...g], own).do, "run");
      for (const bad of [g, [...safe.slice(0, 1), ...g], [...safe.toSpliced(1, 2), ...g], [...safe.with(0, "--git-dir=/other/.git"), ...g], [...safe, ...g, "--x"]]) assert.notEqual(classify("git", bad, own).do, "run", bad.join(" "));
    }
    for (const g of [["push", "origin", "main"], ["update-ref", "-d", "refs/heads/x"], ["fetch", "origin"], ["bundle", "create", "/x/a", "--all"]]) assert.notEqual(classify("git", [...safe, ...g], own).do, "run", g.join(" "));
    for (const [p, a] of [["cp", ["-cRp", "/a", "/etc/x"]], ["cp", ["-cRp", "/a", "/s/../x"]], ["cp", ["-f", "/a", "/s/x"]], ["ps", ["-ax"]], ["node", ["-e", "1"]], ["node", ["/x/hook.mts", "--self-test"]]] as const) assert.notEqual(classify(p, a, own).do, "run", `${p} ${a.join(" ")}`);
  });
});
