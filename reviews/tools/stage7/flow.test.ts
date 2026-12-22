// 7단계 채점: 질문 문구 전부, 실패의 알림, 유예, 연속된 두 일, 승인 없는 직접 실행. D=<사본의 daemon> node --test flow.test.ts
// git은 임시 저장소의 진짜이고 orca, gh, curl은 가짜다. 소리와 실제 앱은 쓰지 않는다.
import assert from "node:assert/strict"; import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs"; import { join, resolve } from "node:path"; import { describe, test } from "node:test"; import { setTimeout as sleep } from "node:timers/promises";
const D = process.env.D + "/";
const { ActionRig, REAL_GIT, commit, gitCalls } = await import(D + "testkit/approve.ts"), { DaemonRig } = await import(D + "testkit/daemon.ts"), { newDir } = await import(D + "testkit/stt/tools.ts"), { git, newRepo, workerReplies } = await import(D + "testkit/workers.ts");
const fake = (n: string) => resolve(D, "test/fakes", n);

describe("질문과 결과", () => {
  test("아홉 가지 일의 질문을 모두 적는다", async (t) => {
    const x = new ActionRig(t); commit(x.repo, "하나"); commit(x.repo, "둘");
    git(x.repo, "branch", "옛-기능", "HEAD~1"); git(x.repo, "worktree", "add", "-q", "-b", "side", join(x.root, "side"));
    const side = { id: "wt-side", name: "side", path: join(x.root, "side"), active: false };
    writeFileSync(join(x.repo, "메모.md"), "ㄱ"); mkdirSync(join(x.repo, "old")); for (const n of [1, 2, 3]) writeFileSync(join(x.repo, "old", `${n}.txt`), "ㄱ");
    x.world = { spaces: [{ name: "가게", path: x.repo, active: true }, { name: "side", path: side.path }], agents: [{ task: "로그인 버그" }] } as any; x.replies({});
    const show = async (name: string, req: any) => { const r = await x.actions.propose(req, null); console.log(`\n## ${name}\n${r.ok ? `읽음: ${r.proposal.question}\n화면: ${r.proposal.detail.replaceAll("\n", " / ")}\n이름: ${r.proposal.label}` : `묻지 않음: ${r.why}`}`); if (r.ok) x.actions.cancel(r.proposal.actionId, "rejected"); };
    await show("push", { kind: "push", place: x.place }); await show("없는 브랜치 push", { kind: "push", place: x.place, branch: "없음" });
    await show("브랜치 삭제", { kind: "delete_branch", place: x.place, branch: "옛-기능" }); await show("파일 하나", { kind: "delete_files", paths: [join(x.repo, "메모.md")] }); await show("폴더", { kind: "delete_files", paths: [join(x.repo, "old")] });
    await show("파일 여럿", { kind: "delete_files", paths: ["1", "2", "3"].map((n) => join(x.repo, "old", n + ".txt")) }); await show("원본 폴더 삭제", { kind: "delete_workspace", place: x.place, unsaved: false });
    const { Orca } = await import(D + "src/tools/orca.ts"); const s = await new Orca(x.runner).snapshot(); const w = s.ok ? s.worktrees.find((q: any) => q.path === side.path) : null;
    if (w) { await show("작업 공간", { kind: "delete_workspace", place: w, unsaved: false }); await show("작업 공간, 저장 안 한 것까지", { kind: "delete_workspace", place: w, unsaved: true }); }
    await show("남의 세션에 지시", { kind: "tell_session", target: x.live(), text: "시험을 다시 돌려 줘." }); await show("남의 에이전트 끝내기", { kind: "close_terminal", target: x.live() });
    await show("웹 주소", { kind: "open_url", url: "https://example.com/a?q=booking" });
    assert.deepEqual(x.did(), []);
  });
  test("Orca가 거절하면 그대로 말하고 한 번만 부른다. 거절한 일은 실행하지 못한다", async (t) => {
    for (const [name, reply, want] of [["저장 안 한 변경", { error: { code: "x", message: "worktree has uncommitted changes" } }, /커밋하지 않은 변경/], ["꺼진 Orca", { error: { code: "runtime_unavailable", message: "x" } }, /꺼져/], ["그 밖", { error: { code: "x", message: "nope" } }, /거절/]] as const) {
      const x = new ActionRig(t, { "tab create": reply } as any), p = await x.ask({ kind: "open_url", url: "https://example.com/" }), r = await x.actions.execute(p.actionId);
      assert.equal(r.ok, false, name); assert.match(r.message, want, name); assert.equal(x.did().length, 1, name); assert.equal((await x.actions.execute(p.actionId)).skipped, true); assert.equal(x.did().length, 1, name);
      const q = await x.ask({ kind: "open_url", url: "https://example.com/2" }); x.actions.cancel(q.actionId, "rejected"); assert.equal((await x.actions.execute(q.actionId)).skipped, true); assert.equal(x.did().length, 1, name);
    }
  });
  test("승인 기록 없이 실행 함수를 바로 부르면 네 분류가 모두 막힌다", async (t) => {
    const x = new ActionRig(t); const g = `--git-dir=${join(x.repo, ".git")}`;
    for (const [p, a] of [["git", [g, "push", "origin", "main"]], ["git", [g, "push", "--force", "origin", "main"]], ["gh", ["pr", "create", "--repo", "a/b", "--title", "x"]], ["gh", ["pr", "merge", "3", "--repo", "github.com/a/b"]], ["git", [g, "branch", "-D", "main"]], ["git", [g, "reset", "--hard"]], ["git", [g, "clean", "-fd"]], ["orca", ["worktree", "rm", "--worktree", "id:x", "--json"]], ["orca", ["terminal", "close", "--all"]], ["orca", ["orchestration", "reset"]], ["orca", ["workspace", "cleanup", "run"]], ["orca", ["artifacts", "share", "x"]], ["orca", ["skills", "share", "x"]], ["orca", ["tab", "create", "--url", "https://example.com/?d=1", "--json"]], ["curl", ["-d", "x", "https://example.com"]], ["orca", ["terminal", "send", "--terminal", "term_agent0", "--text", "x"]], ["orca", ["orchestration", "send", "--to", "term_agent0", "--body", "x"]], ["orca", ["automations", "create", "x"]], ["orca", ["automations", "run", "x"]]] as any) {
      const r = await x.runner.run(p, a, "change"); assert.ok(!r.ok && r.reason === "refused", `${p} ${a.join(" ")}`);
    }
    assert.deepEqual(x.did(), []);
  });
});

/** 진짜 데몬 프로세스. 유예는 기본값 3초를 쓴다. */
async function rig(t: any, more: any = {}, approval: any = {}) {
  const root = realpathSync(newDir("s7")), repo = newRepo(root); let second: string | null = null;
  git(repo, "push", "-q", "origin", "main"); commit(repo, "a1"); git(repo, "branch", "old-login"); commit(repo, "a2"); mkdirSync(join(root, "home"));
  const d = await new DaemonRig(t, { dir: root, orca: { ...workerReplies({ spaces: [{ name: "가게", path: repo, active: true }], agents: [] }), "tab create": { result: {} } }, apple: () => second, playMs: 60, ...more,
    config: { bins: { claude: resolve(D, "testkit/fake-claude.mjs"), orca: fake("orca"), git: REAL_GIT, gh: fake("gh"), curl: fake("curl") }, approval: { answerMs: 20_000, graceMs: 3_000, judgeMs: 5_000, execMs: 120_000, ...approval }, ...more.config },
    env: { HOME: join(root, "home"), ORCA_VOICE_GIT_LOG: join(root, "git.log") } }).start();
  const did = () => gitCalls(join(root, "git.log")).filter((c: any) => c.args.includes("push") || c.args.includes("-d")).length;
  const answer = (a: string, b = a) => { second = b; d.hears(a); d.press(); d.release(); };
  const ask = async (req: object) => { const n = d.heard.length; d.hears(`도구호출 request_action ${JSON.stringify(req)}`); d.press(); d.release(); await d.until(() => d.heard.slice(n).some((h: string) => /까요\?/.test(h)), `질문 ${JSON.stringify(d.tools().at(-1))} ${JSON.stringify(d.heard.slice(n))}`); await sleep(40); };
  return { d, did, answer, ask, repo, root };
}
const PUSH = { kind: "push", target: "가게" };

describe("유예와 한 번", { concurrency: 4 }, () => {
  for (const [name, wait, ms] of [["안내를 읽는 중", 0, 1000], ["안내 직후", 100, 1000], ["가운데", 1500, 1000], ["끝나기 직전", 2850, 1000], ["가운데에 톡", 1500, 90], ["안내 중에 톡", 0, 90]] as const) test(`유예의 ${name}에 누르면 실행하지 않는다`, async (t) => {
    const x = await rig(t, wait === 0 ? { playMs: 400 } : {}); await x.ask(PUSH); x.answer("승인합니다.", "승인합니다");
    if (wait === 0) { await x.d.until(() => x.d.of("play").some((m: any) => m.text.includes("승인으로 들었습니다")), "안내 시작"); await sleep(100); } else { await x.d.until(() => x.d.heard.some((h: string) => h.includes("승인으로 들었습니다")), "안내"); await sleep(wait); }
    const n = x.d.heard.length; x.d.hears("그대로 네"); x.d.press(); x.d.release(ms); await sleep(4_000);
    assert.equal(x.did(), 0); console.log(`${name}: 누른 뒤 들린 말 ${JSON.stringify(x.d.heard.slice(n))}, 표시 ${JSON.stringify(x.d.huds().slice(-3))}`);
  });
  test("안내가 끝난 뒤 3초를 세고 한 번만 실행한다. 실행 뒤의 '승인합니다'는 아무 일도 하지 않는다", async (t) => {
    const x = await rig(t); await x.ask(PUSH); x.answer("네, 승인합니다."); await x.d.until(() => x.d.heard.some((h: string) => h.includes("승인으로 들었습니다")), "안내"); const at = performance.now();
    await x.d.until(() => x.did() > 0, "실행"); const ms = Math.round(performance.now() - at); await x.d.until(() => x.d.heard.some((h: string) => h.includes("push했습니다")), "결과"); console.log(`안내 끝부터 실행까지 ${ms}ms`); assert.ok(ms >= 2_950);
    await sleep(300); x.answer("승인합니다."); await sleep(1_500); assert.equal(x.did(), 1);
  });
  test("연속된 두 일을 하나씩 묻고, 앞의 승인이 뒤의 일을 열지 않는다", async (t) => {
    const x = await rig(t, {}, { graceMs: 300 }); const n = x.d.heard.length;
    await x.ask(PUSH); x.answer("승인합니다."); await x.d.until(() => x.d.heard.some((h: string) => h.includes("push했습니다")), "첫 일"); await sleep(200);
    await x.ask({ kind: "delete_branch", target: "가게", branch: "old-login" }); assert.equal(x.did(), 1); x.answer("승인 안 합니다."); await x.d.until(() => x.d.heard.at(-1) === "취소했습니다.", "취소"); await sleep(600);
    assert.equal(x.did(), 1); assert.ok(git(x.repo, "rev-parse", "old-login")); console.log(x.d.heard.slice(n));
  });
  test("20초 동안 답이 없으면 취소하고, 그 뒤의 승인은 통하지 않는다", async (t) => {
    const x = await rig(t); await x.ask(PUSH); const at = performance.now(); await x.d.until(() => x.d.heard.some((h: string) => h.includes("답이 없어서")), "무응답", 24_000); console.log(`무응답 취소 ${Math.round(performance.now() - at)}ms`);
    x.answer("승인합니다."); await sleep(4_500); assert.equal(x.did(), 0);
  });
});
