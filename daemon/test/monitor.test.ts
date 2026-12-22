// 모니터링 화면: 기록에서 모으기, 파일로 쓰기, 데몬과 잇기, Orca 탭으로 열기. claude, whisper-server, orca는 가짜다.
import assert from "node:assert/strict";
import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { TestContext } from "node:test";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { Monitor, Tail } from "../src/monitor/monitor.ts";
import type { MonitorData } from "../src/monitor/monitor.ts";
import { openMonitor } from "../src/monitor/open.ts";
import { monitorPage } from "../src/monitor/page.ts";
import { Runner } from "../src/policy/run.ts";
import { DaemonRig } from "../testkit/daemon.ts";
import { FAKE_ORCA, FakeOrca, replies, spaceId } from "../testkit/orca.ts";
import { newDir } from "../testkit/stt/tools.ts";

/** 화면이 하는 것처럼 data.js를 실행해 읽는다. */
function shown(dataDir: string): MonitorData {
  let got: MonitorData | undefined;
  runInNewContext(readFileSync(join(dataDir, "monitor/data.js"), "utf8"), { ovMonitor: (d: MonitorData) => (got = d) });
  return JSON.parse(JSON.stringify(got)) as MonitorData;
}

function rig(t: TestContext, dir = newDir("monitor")) {
  const logs: string[] = [];
  const clock = { now: Date.now() };
  const open = (): Monitor => {
    const m = new Monitor({ dataDir: dir, log: (l) => logs.push(l), now: () => clock.now });
    t.after(() => m.close());
    return m;
  };
  return {
    dir, logs, clock, open,
    talk: (text: string) => appendFileSync(join(dir, "conversation.log"), text),
    metric: (m: object) => appendFileSync(join(dir, "metrics.jsonl"), JSON.stringify(m) + "\n"),
    index: (workers: object[]) => {
      mkdirSync(join(dir, "workers"), { recursive: true });
      writeFileSync(join(dir, "workers/index.json"), JSON.stringify({ desk: null, run: null, workers }));
    },
  };
}
const idAt = (at: number, tail = "ab12"): string => `${at.toString(36)}-${tail}`;

test("덧붙은 줄만 읽고, 다 쓰지 않은 줄은 다음에 읽는다. 가운데부터 읽으면 잘린 첫 줄을 버린다", () => {
  const file = join(newDir("tail"), "x.log");
  const tail = new Tail(file);
  assert.deepEqual(tail.read(), []);
  writeFileSync(file, "하나\n둘");
  assert.deepEqual(tail.read().map((l) => l.text), ["하나"]);
  assert.deepEqual(tail.read(), []);
  appendFileSync(file, "째\n셋\n");
  assert.deepEqual(tail.read(), [{ at: 7, text: "둘째" }, { at: 14, text: "셋" }]);
  assert.deepEqual(new Tail(file, 8).read().map((l) => l.text), ["셋"]);
});

test("대화를 종류와 함께 원문 그대로 보인다. 태그가 섞여도 데이터일 뿐이고, 날이 바뀐 곳을 표시한다", (t) => {
  const r = rig(t);
  const odd = `</script><img src=x onerror=alert(1)> "따옴표" \\ 콜론: 둘 \u2028 끝`;
  r.talk(`23:59:58 나: 워커: 상태 알려 줘\n00:00:03 답: ${odd}\n이상한 줄\n`);
  const m = r.open();
  assert.deepEqual(shown(r.dir).lines.map(({ id: _, ...l }) => l), [{ time: "23:59:58", who: "나", text: "워커: 상태 알려 줘" }, { time: "00:00:03", who: "답", text: odd, day: true }]);
  assert.ok(!readFileSync(join(r.dir, "monitor/data.js"), "utf8").includes("<"));
  r.talk("00:00:09 안내: 보고 있어요.\n");
  m.look();
  const { lines } = shown(r.dir);
  assert.equal(lines.at(-1)!.text, "보고 있어요.");
  assert.ok(lines[2]!.id > lines[1]!.id && lines[1]!.id > lines[0]!.id);
});

test("준비 중에서 시작해 상태를 따라가고, 끝내면 꺼짐으로 남긴다", (t) => {
  const r = rig(t);
  const m = r.open();
  m.state({ name: "Idle", action: null });
  assert.equal(shown(r.dir).state.name, "preparing");
  m.ready();
  r.clock.now += 1_000;
  m.state({ name: "Listening", action: null });
  m.look();
  assert.deepEqual(shown(r.dir).state, { name: "listening", since: r.clock.now });
  m.close();
  assert.equal(shown(r.dir).state.name, "off");
  m.state({ name: "Thinking", action: null });
  m.look();
  assert.equal(shown(r.dir).state.name, "off");
});

test("바뀐 것이 없으면 3초마다만 쓴다", (t) => {
  const r = rig(t);
  const m = r.open();
  const { at } = shown(r.dir);
  r.clock.now += 1_000;
  m.look();
  assert.equal(shown(r.dir).at, at);
  r.clock.now += 2_000;
  m.look();
  assert.equal(shown(r.dir).at, at + 3_000);
});

test("워커가 만들어지고 없어진 이력을 남긴다. 다시 켜도 겹치지 않고, 워커의 기록이 지워져도 이름이 남는다", (t) => {
  const r = rig(t);
  const born = r.clock.now - 60_000;
  const id = idAt(born);
  const w = { id, name: "로그인 버그", place: "가게", state: "working", questions: [{ id: "q", text: "늘려도 될까요?" }], lost: [], settings: "/비밀/경로" };
  r.index([w]);
  r.metric({ ev: "worker", at: born + 5, what: "started", ms: 3 });
  r.metric({ ev: "worker", at: born + 10, what: "question", id });
  const m = r.open();
  assert.deepEqual(shown(r.dir).workers, [{ id, name: "로그인 버그", place: "가게", state: "working", startedAt: born, questions: 1, lost: 0, question: "늘려도 될까요?" }]);
  assert.ok(!readFileSync(join(r.dir, "monitor/data.js"), "utf8").includes("비밀"));

  r.metric({ ev: "worker", at: born + 40_000, what: "stopped", id });
  r.index([{ ...w, state: "stopped", questions: [] }]);
  m.look();
  assert.equal(shown(r.dir).workers[0]!.endedAt, born + 40_000);
  const history = [["created", born], ["question", born + 10], ["stopped", born + 40_000]].map(([what, at]) => ({ at, id, what, name: "로그인 버그" }));
  assert.deepEqual(shown(r.dir).history, history);
  m.close();

  r.index([]);
  r.open();
  assert.deepEqual(shown(r.dir).workers, []);
  assert.deepEqual(shown(r.dir).history, history);
  assert.deepEqual(r.logs, []);
});

test("기록이 깨져 있어도 던지지 않고, 같은 오류는 한 번만 적는다", (t) => {
  const r = rig(t);
  mkdirSync(join(r.dir, "workers"));
  writeFileSync(join(r.dir, "workers/index.json"), "{깨짐");
  const m = r.open();
  for (let i = 0; i < 3; i++) m.look();
  assert.ok(r.logs.length <= 1, r.logs.join("\n"));
});

test("파일은 사용자만 읽고, 화면은 바깥에 아무것도 부탁하지 않는다", (t) => {
  const r = rig(t);
  r.open();
  for (const f of ["monitor.html", "data.js"]) assert.equal(statSync(join(r.dir, "monitor", f)).mode & 0o777, 0o600);
  const html = readFileSync(join(r.dir, "monitor/monitor.html"), "utf8");
  assert.match(html, /default-src 'none'/);
  assert.doesNotMatch(html, /https?:|innerHTML/);
  assert.equal(shown(r.dir).page, monitorPage().version);
  assert.ok(html.includes(`data-page="${monitorPage().version}"`));
  new Function(/<script nonce="[^"]+">([^]*)<\/script>/.exec(html)![1]!); // 문법이 맞는다.
});

test("진짜 데몬에서 말 한마디가 화면의 데이터가 되고, 끄면 꺼짐이 된다", async (t) => {
  const d = await new DaemonRig(t, { apple: () => "안녕" }).start(); // 로컬 포트를 열 수 없는 곳에서도 돈다.
  await d.talk("안녕");
  await d.until(() => shown(d.data).lines.some((l) => l.who === "답") && shown(d.data).state.name === "idle", "화면의 데이터");
  assert.ok(shown(d.data).lines.some((l) => l.who === "나" && l.text === "안녕"));
  d.press();
  await d.until(() => shown(d.data).state.name === "listening", "듣는 중");
  d.release();
  d.send({ t: "quit" });
  assert.equal(await d.exited(), 0);
  assert.equal(shown(d.data).state.name, "off");
});

test("탭을 하나만 연다. 다시 열면 그 탭을 앞으로 가져온다. 화면이 없으면 그렇다고 말한다", async (t) => {
  const r = rig(t);
  const url = pathToFileURL(join(r.dir, "monitor/monitor.html")).href;
  const tabs = (tab: object) => ({ ...replies({}), "tab list": { result: { tabs: [tab] } }, "tab create": { result: { browserPageId: "page-1" } }, "tab switch": { result: {} } });
  const orca = new FakeOrca(r.dir, tabs({ browserPageId: "page-0", url: "file:///other.html", worktreeId: "x" }));
  const runner = new Runner({ bins: { orca: FAKE_ORCA, git: "/x", gh: "/x", curl: "/x" }, cwd: r.dir, env: { ...process.env, ...orca.env }, log: (l) => r.logs.push(l) });
  const go = () => openMonitor({ runner, dataDir: r.dir });
  assert.match((await go()).text, /아직 없습니다/);
  r.open();
  assert.deepEqual(await go(), { ok: true, text: "모니터링 화면을 Orca 탭으로 열었습니다." });
  orca.answer(tabs({ browserPageId: "page-1", url, worktreeId: "x" }));
  assert.deepEqual(await go(), { ok: true, text: "이미 열려 있는 모니터링 화면을 앞으로 가져왔습니다." });
  assert.deepEqual(orca.changes(), [`tab create --url ${url} --worktree id:${spaceId("/work/blog")} --focus --json`, "tab switch --page page-1 --focus --json"]);
});
