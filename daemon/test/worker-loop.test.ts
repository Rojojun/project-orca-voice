// 말 한마디에서 워커의 소식을 소리로 알리기까지. 데몬은 진짜 프로세스이고 claude, whisper-server, orca는 가짜다.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync, realpathSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { DaemonRig } from "../testkit/daemon.ts";
import { newDir } from "../testkit/stt/tools.ts";
import { mail, newRepo, workerReplies } from "../testkit/workers.ts";

async function rig(t: TestContext) {
  const root = realpathSync(newDir("loop"));
  const repo = newRepo(root);
  const world = { spaces: [{ name: "가게", path: repo, active: true }] };
  const agent = { ...world, agents: [{ task: "로그인 버그" }, { task: "남의 세션" }] };
  const daemon = await new DaemonRig(t, { orca: workerReplies(world) }).start();
  const say = (tool: string, args: object): Promise<string[]> => daemon.talk(`도구호출 ${tool} ${JSON.stringify(args)}`);
  /** 떠 있는 워커의 터미널은 가짜 답에서 term_worker다. */
  const up = (messages: unknown[] = []): void => {
    const r = workerReplies(agent, { mail: messages });
    daemon.orca.answer(JSON.parse(JSON.stringify(r).replaceAll("term_agent0", "term_worker")) as typeof r);
  };
  const index = (): { workers: { settings: string; questions: unknown[]; state: string }[] } => JSON.parse(readFileSync(join(daemon.data, "workers/index.json"), "utf8"));
  return { daemon, repo, say, up, index };
}

test("워커를 띄우고, 질문을 전하고, 답하고, 끝난 것과 사라진 파일을 소리로 알리고, 되돌린다", async (t) => {
  const { daemon, repo, say, up, index } = await rig(t);
  await say("start_worker", { place: "가게", task: "로그인 버그를 고쳐 줘.", name: "로그인 버그", new_workspace: false });
  assert.match(daemon.tools().at(-1)!.text, /일을 시작했다. 이름은 "로그인 버그"/);
  const claude = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)", "x", "--settings", index().workers[0]!.settings, "--x"], { stdio: "ignore" });
  t.after(() => claude.kill());

  const before = daemon.heard.length;
  up([mail("question", "세션 길이를 늘려도 될까요?")]);
  await daemon.until(() => daemon.heard.length > before, "질문을 읽음");
  assert.match(daemon.users().at(-1)!, /^\[알림\] "로그인 버그" 워커가 묻는다[^]*세션 길이를 늘려도 될까요\?/);
  up();
  await say("answer_worker", { target: "그 워커", text: "한 시간으로 해." });
  assert.equal(daemon.tools().at(-1)!.isError, false, daemon.tools().at(-1)!.text);
  assert.equal(index().workers[0]!.questions.length, 0);

  unlinkSync(join(repo, "a.txt"));
  // 사용자가 말하는 중에 온 소식은 말이 끝난 뒤로 미룬다.
  daemon.hears("안녕");
  daemon.press();
  up([mail("worker_done", "고쳤습니다.")]);
  await daemon.until(() => index().workers[0]!.state === "done", "보고를 받음");
  assert.ok(!daemon.users().some((u) => u.includes("고쳤습니다")));
  daemon.release();
  await daemon.until(() => daemon.users().some((u) => u.includes("고쳤습니다")), "미룬 소식");
  assert.match(daemon.users().find((u) => u.includes("고쳤습니다"))!, /사라진 파일 1개: a\.txt/);
  await daemon.until(() => daemon.sent.at(-1)?.t === "hud" && daemon.huds().at(-1) === "idle", "소식을 다 읽음");
  await say("restore_lost", { target: "로그인 버그" });
  assert.ok(existsSync(join(repo, "a.txt")));

  await say("message_worker", { target: "남의 세션", text: "이어서 해" });
  assert.match(daemon.tools().at(-1)!.text, /승인 대기/);
  const all = daemon.metrics();
  assert.deepEqual(all.flatMap((m) => (m.ev === "worker" ? [m.what] : m.ev === "held" ? [`held ${m.name}`] : [])), ["start", "started", "question", "answer", "done", "lost", "restored", "held message_worker"]);
  assert.ok(!daemon.orca.calls().some((a) => a.includes("term_agent1") && !["read", "list"].includes(a[1]!)));
  assert.deepEqual(daemon.problems, []);
  assert.match(readFileSync(join(daemon.data, "conversation.log"), "utf8"), /알림: "로그인 버그" 워커가 일을 끝냈다고/);

  // 일하는 워커가 없으므로 끝낼 때 로그 터미널을 닫는다. 워커의 터미널은 그대로 둔다.
  daemon.send({ t: "quit" });
  assert.equal(await daemon.exited(), 0);
  assert.deepEqual(daemon.orca.calls().map((a) => a.join(" ")).filter((l) => l.startsWith("terminal close")), ["terminal close --terminal term_desk --tab --json"]);
  assert.equal((index() as unknown as { desk: string | null }).desk, null);
});

test("일하는 워커가 있으면 끝낼 때 로그 터미널을 남겨, 다시 켠 뒤에도 보고를 받는다", async (t) => {
  const { daemon, say, index } = await rig(t);
  await say("start_worker", { place: "가게", task: "로그인 버그를 고쳐 줘.", name: "로그인 버그", new_workspace: false });
  assert.equal(index().workers[0]!.state, "working");
  daemon.send({ t: "quit" });
  assert.equal(await daemon.exited(), 0);
  assert.deepEqual(daemon.orca.calls().filter((a) => a[1] === "close"), []);
  assert.equal((index() as unknown as { desk: string | null }).desk, "term_desk");
});
