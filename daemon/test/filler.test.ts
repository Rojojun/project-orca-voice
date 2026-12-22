// 맞장구와 스몰톡: 판단 규칙, 때, 거르기. Haiku와 소리는 가짜다.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, mock, test } from "node:test";
import { isGripe, isWorry, mustBeQuiet, ruleCue, worthTalking } from "../src/filler/cue.ts";
import { Filler } from "../src/filler/filler.ts";
import type { FillerMetric } from "../src/filler/filler.ts";
import { checkTalk, field } from "../src/filler/haiku.ts";
import { BRAIN_TOOLS } from "../src/brain/session.ts";
import { DAEMON_TOOLS } from "../src/tools/index.ts";
import { ALL, BUSY, DRAWING, FILLERS, CUES, LONG, PULSE, PhraseStore, Picker, THINKING, WAITING, WORKING, WRITING, fileName } from "../src/filler/phrases.ts";
import { QwenEngine } from "../src/speech/qwen.ts";
import { DaemonRig } from "../testkit/daemon.ts";
import { CUE_CASES } from "../testkit/cue-cases.ts";
import { replies } from "../testkit/orca.ts";
import type { Replies } from "../testkit/orca.ts";
import { newDir } from "../testkit/stt/tools.ts";
import { Driver, CONFIG } from "../testkit/driver.ts";

test("규칙만으로도 치지 말아야 할 때 치지 않는다", () => {
  for (const c of CUE_CASES) {
    const cue = ruleCue(c.history);
    if (c.want === "none") assert.equal(cue, "none", c.name);
    else assert.ok(!mustBeQuiet(c.history), `${c.name}: Haiku가 정할 수 있어야 한다`);
  }
});

test("글이 나온 뒤: 짧은 대답, 불만, 승인 이야기에는 이어 말하지 않는다", () => {
  for (const t of ["응", "네, 좋아요.", "아니 그거", "고마워", "안녕", "됐어.", "첫 번째 거", "멈춰", "응 그렇게 해 줘", "메인에 푸시해 줘", "아니 그게 아니라고"]) assert.equal(worthTalking(t), false, t);
  for (const t of ["Redis랑 Kafka 차이 설명해 줘", "설정 파일에 뭐가 들어 있는지 봐 줘", "왜 안 되는 거야?", "어제 로그인 화면을 새로 만들었어", "git rebase는 언제 쓰는 거야?", "커밋 메시지는 어떻게 쓰는 게 좋아?"]) assert.equal(worthTalking(t), true, t);
  for (const t of ["리베이스해 줘", "그 브랜치 지워 줘", "커밋하고 푸시까지 해 줘"]) assert.equal(worthTalking(t), false, t);
  for (const t of ["구조를 바로 나누는 중입니다.", "화살표 코드를 고치고 있습니다.", "말씀하신 작업을 진행하고 있습니다."]) assert.equal(checkTalk(t, []), null, t);
  assert.notEqual(checkTalk("구조를 나눌지 말지 두 쪽을 견주어 보고 있습니다.", []), null);
  for (const t of ['{"ask":"talk"} 형식에 맞춰 한 문장을 출력합니다.\n\n구조를 견주어 보고 있습니다.', "‘사용자의 말을 읽고 생각하기’ 중이라는 한 문장을 만들었습니다."]) assert.equal(checkTalk(t, []), null, t);
  assert.equal(field('{"say":"보고 있습니다."}', "say"), "보고 있습니다.");
  assert.equal(field('```json\n{"cue":"think"}\n```', "cue"), "think");
  assert.equal(field('{"say":null}', "say"), "none");
  for (const t of [null, "", "think", '{"cue":"think"} 설명', '설명입니다.\n{"say":"보고 있습니다."}', '{"ask":"talk"}', "{say}"]) assert.equal(field(t, "say"), null, String(t));
  const daemon = "데몬 폴더의 파일을 살펴보는 중입니다.";
  assert.equal(checkTalk(daemon, []), null, "내부 구조");
  assert.equal(checkTalk(daemon, [], "데몬 폴더에 뭐가 있어?"), daemon, "사용자가 꺼낸 주제");
});

test("Haiku가 규칙을 어긴 문장은 쓰지 않는다", () => {
  const ok = "로그인 버그 이야기를 살펴보고 있습니다.";
  assert.equal(checkTalk(ok, []), ok);
  assert.equal(checkTalk(`${ok} 곧 알려 드리겠습니다.`, []), ok, "첫 문장만 쓴다");
  for (const bad of [
    null, "", "none", "완성되면 보여 드릴게요.", "끝나면 알려드릴게요.", "곧 말씀드리겠습니다.", "오류가 두 군데 있군요.", "테스트가 모두 통과했습니다.", "테스트가 모두 통과했어요.", "원인을 찾았어요.", "워커 4개를 보고 있어요.", "워커 세 개를 보고 있어요.", "로그인 화면을 보고 있어요.", "그림을 띄우고 있어요.", "내용을 보여 드리는 중이에요.", "어떤 파일이 궁금하세요?",
    "더 궁금한 게 있을까요.", "모델이 생각하고 있어요.", "가".repeat(60), "짧아요",
  ]) assert.equal(checkTalk(bad, []), null, String(bad));
  const topic = "로그인 화면을 어떻게 짤지 견주어 보고 있습니다.";
  assert.equal(checkTalk(topic, [], "로그인 화면을 다시 짤까"), topic, "사용자가 꺼낸 화면은 주제다");
  for (const bad of [topic, "로그인 내용을 화면에 정리하고 있습니다.", "원인을 찾아보겠습니다.", "파일을 새로 옮기는 중입니다.", "코드를 다듬고 있습니다."]) assert.equal(checkTalk(bad, [], bad === topic ? "로그인을 다시 짤까" : "로그인 화면을 다시 짤까"), null, bad);
  assert.equal(checkTalk(ok, [ok]), null, "같은 말을 되풀이하지 않는다");
});

test("맞장구 문구: 20개 이상이고 약속이나 할 일을 말하지 않으며, 최근에 쓴 것을 피한다", () => {
  const cues = [...CUES.think, ...CUES.listen];
  assert.ok(new Set(cues).size >= 20);
  for (const t of FILLERS.filter((x) => x !== LONG)) assert.doesNotMatch(t, /게요|겠습니다|했|그래요|맞|좋|\?/, t);
  const p = new Picker();
  let recent: string[] = [];
  for (let i = 0; i < 200; i++) {
    const t = p.pick(CUES.think)!;
    assert.ok(!recent.includes(t), t);
    recent = [...recent, t].slice(-6);
  }
});

function wav(ms: number, lead = 0): Buffer {
  const n = 24 * ms;
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0, "latin1");
  b.writeUInt32LE(24_000, 24);
  b.write("data", 36, "latin1");
  b.writeUInt32LE(n * 2, 40);
  for (let i = lead * 24; i < n; i++) b.writeInt16LE(Math.round(Math.sin(i / 9 + 1) * 9000), 44 + i * 2);
  return b;
}

test("저장: 앞의 무음을 잘라 두고, 맞장구로 너무 긴 소리는 버린다", () => {
  const dir = join(newDir("phrases"), "a");
  const s = new PhraseStore([dir]);
  assert.equal(s.save("으음.", [wav(700, 300), wav(200)]), true);
  const saved = readFileSync(s.get("으음.")!);
  assert.ok(Math.abs((saved.length - 44) / 48 - 605) < 10, `${(saved.length - 44) / 48}ms`);
  assert.equal(s.save("네.", [wav(3_000)]), false);
  assert.equal(new PhraseStore([dir]).get("으음."), join(dir, fileName("으음.")), "다시 띄워도 있다");
  assert.equal(new PhraseStore([dir]).missing().length, ALL.length - 1);
  const pulse = readFileSync(s.get(PULSE)!);
  const samples = Array.from({ length: (pulse.length - 44) / 2 }, (_, i) => Math.abs(pulse.readInt16LE(44 + i * 2)));
  assert.ok(samples.length / 24 <= 150 && Math.max(...samples) < 32_768 * 0.08 && Math.max(...samples) > 300, "짧고 작다");
  assert.ok(samples[0]! < 20 && samples.at(-1)! < 20, "딱딱거리지 않는다");
});

function setup(t: { after: (f: () => void) => void }, haiku: (body: { ask: string }) => string | null = () => null, pulseMs = 120) {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000_000 });
  t.after(() => mock.timers.reset());
  const dir = newDir("filler");
  for (const p of ALL) writeFileSync(join(dir, fileName(p)), "");
  const said: string[] = [];
  const cues: string[] = [];
  /** 진행음이 난 때. pulseMs가 0이면 끝나지 않는다. */
  const pulses: number[] = [];
  const metrics: FillerMetric[] = [];
  const asked: { ask: string }[] = [];
  const f: Filler = new Filler({
    store: new PhraseStore([dir]), random: () => 0,
    ask: async (b) => (asked.push(b as { ask: string }), haiku(b as { ask: string })),
    say: (_, text) => { said.push(text); f.queued(text); },
    pulse: () => { pulses.push(Date.now()); const id = `p${pulses.length}`; if (pulseMs > 0) setTimeout(() => f.ended(id), pulseMs); return id; },
    playCue: (_, text) => { cues.push(text); f.queued(text); },
    warm: async () => true, metric: (m) => metrics.push(m),
  });
  t.after(() => f.dispose());
  const flush = async (): Promise<void> => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
  /** 가짜 시계는 한 번에 건너뛴 시간 안의 시각을 모른다. 그래서 잘게 나누어 간다. */
  const wait = async (ms: number): Promise<void> => {
    for (let left = ms; left > 0; left -= 20) { await flush(); mock.timers.tick(Math.min(20, left)); }
    await flush();
  };
  const turn = (id: string, user: string): void => { f.hushed(Date.now()); f.begin(id, user); f.set(true, id); };
  return { f, said, cues, pulses, metrics, asked, flush, wait, turn };
}

/** 말마다 1초씩 들려주며 기다린다. 말이 끝난 때를 돌려준다. */
async function listen(x: ReturnType<typeof setup>, ms: number): Promise<number[]> {
  const ends: number[] = [];
  let heard = x.said.length;
  for (const until = Date.now() + ms; Date.now() < until; ) {
    await x.wait(20);
    if (x.said.length === heard) continue;
    heard = x.said.length;
    await x.wait(1_000);
    x.f.ended(x.said.at(-1)!);
    ends.push(Date.now());
  }
  return ends;
}

describe("때", () => {
  test("1층이 끝나고 0.7초 조용하면 이어 말하고, 본답이 대기열에 있으면 말하지 않는다", async (t) => {
    const x = setup(t);
    x.f.hushed(Date.now());
    x.f.released("t1");
    assert.equal(x.cues.length, 1);
    x.f.begin("t1", "Redis랑 Kafka 차이 설명해 줘");
    x.f.set(true, "t1");
    await x.wait(1_000);
    assert.deepEqual(x.said, [], "맞장구가 나는 동안에는 말하지 않는다");
    x.f.ended(x.cues[0]!);
    await x.wait(699);
    assert.deepEqual(x.said, []);
    await x.wait(1);
    assert.deepEqual(x.said, [WAITING[0]]);
    x.f.ended(WAITING[0]!);
    x.f.mainQueued(); x.f.queued("m1");
    await x.wait(10_000);
    assert.equal(x.said.length, 1);
  });

  test("Haiku의 말이 준비되면 그것을 쓰고, 두 번째는 0.9초, 세 번째는 3.5초를 기다린다. 그동안 1초 넘게 조용하지 않다", async (t) => {
    let n = 0;
    const talk = ["두 가지를 나란히 놓고 보고 있습니다.", "Redis 이야기부터 정리하는 중입니다.", "Kafka 쪽도 함께 살펴보고 있습니다."];
    const x = setup(t, (b) => (b.ask === "talk" && talk[n] !== undefined ? JSON.stringify({ say: talk[n++] }) : null));
    x.turn("t1", "Redis랑 Kafka 차이 설명해 줘");
    await x.wait(899);
    assert.deepEqual([x.said, x.pulses.length], [[], 0]);
    await x.wait(1);
    assert.equal(x.pulses.length, 1, "말을 시작하기 전의 침묵은 진행음이 메운다");
    await x.wait(599);
    assert.deepEqual(x.said, [], "본답이 막 나올 수 있는 1.5초까지는 말하지 않는다(설계 7절)");
    await x.wait(1);
    assert.deepEqual(x.said, [talk[0]]);
    x.f.ended(talk[0]!);
    await x.wait(800);
    assert.equal(x.said.length, 1);
    await x.wait(100);
    assert.deepEqual(x.said, talk.slice(0, 2));
    x.f.ended(talk[1]!);
    const before = x.pulses.length;
    for (let i = 0; i < 34; i++) await x.wait(100);
    assert.equal(x.said.length, 2);
    assert.equal(x.pulses.length - before, 3, "3.5초 동안 0.9초마다");
    for (let i = 0; i < 3; i++) await x.wait(100); // 진행음이 나는 중이면 그것이 끝나고 말한다.
    assert.deepEqual(x.said, talk);
  });

  test("준비된 문장이 없으면 두 번째도 저장한 문구로 0.9초 뒤에 잇는다", async (t) => {
    const x = setup(t);
    x.turn("t1", "Redis랑 Kafka 차이 설명해 줘");
    await x.wait(1_500);
    assert.equal(x.said.length, 1);
    x.f.ended(x.said[0]!);
    await x.wait(800);
    assert.equal(x.said.length, 1);
    await x.wait(100);
    assert.equal(x.said.length, 2);
    assert.notEqual(x.said[0], x.said[1]);
  });

  test("본답의 글자가 나오기 시작했으면 2초까지 기다린다. 그래도 소리 없는 때가 0.9초를 넘지는 않는다", async (t) => {
    const x = setup(t);
    x.turn("t1", "Redis랑 Kafka 차이 설명해 줘");
    await x.wait(900);
    assert.equal(x.pulses.length, 1);
    await x.wait(500);
    x.f.text("t1", "Redis");
    await x.wait(500);
    assert.deepEqual(x.said, [], "1.4초에 글자, 1.8초에 문장이면 말하지 않는다(설계 8단계)");
    for (let i = 0; i < 3; i++) await x.wait(100);
    assert.equal(x.said.length, 1);
  });

  test("도구를 쓰기 시작하면 1.5초를 기다리지 않고 0.7초 조용하면 말한다", async (t) => {
    const x = setup(t);
    x.turn("t1", "설정 파일에 뭐가 들어 있는지 봐 줘");
    x.f.tool("t1", "Read");
    await x.wait(699);
    assert.deepEqual(x.said, []);
    await x.wait(1);
    assert.deepEqual(x.said, [WORKING[0]]);
  });

  test("40초를 기다려도 1초 넘게 조용하지 않고, 말은 점점 뜸해지며, 하는 일이 바뀌면 다시 일찍 말한다", async (t) => {
    let n = 0;
    const x = setup(t, (b) => (b.ask === "talk" ? JSON.stringify({ say: `${"가나다라마바사아자차카타"[n++ % 12]} 쪽을 살펴보고 있습니다.` }) : null));
    const sounds: [number, number][] = [];
    const at: number[] = [];
    const t0 = Date.now();
    let left = 0;
    x.turn("t1", "Redis랑 Kafka 차이 설명해 줘");
    const run = async (ms: number): Promise<void> => {
      for (let i = 0; i < ms; i += 20) {
        const had = x.said.length;
        await x.wait(20);
        if (x.said.length > had) { at.push(Date.now() - t0); left = 2_000; sounds.push([Date.now(), Date.now() + 2_000]); }
        else if (left > 0 && (left -= 20) === 0) x.f.ended(x.said.at(-1)!);
      }
    };
    await run(40_000);
    const all = [...sounds, ...x.pulses.map((p): [number, number] => [p, p + 120])].sort((a, b) => a[0] - b[0]);
    for (const [i, s] of all.entries()) assert.ok(s[0] - (all[i - 1]?.[1] ?? t0) <= 1_000, `${s[0] - t0}ms 앞에서 조용함`);
    for (const [i, s] of all.entries()) assert.ok(i === 0 || s[0] >= all[i - 1]![1] - 20, "겹치지 않는다");
    const gaps = at.slice(1).map((a, i) => a - at[i]! - 2_000);
    for (const [i, want] of [900, 3_500, 6_000, 9_000].entries()) assert.ok(gaps[i]! >= want && gaps[i]! <= want + 250, `${gaps}`);
    assert.ok(at.length <= 6, `40초에 말은 ${at.length}번`);
    x.f.tool("t1", "Grep");
    const from = Date.now() - t0;
    await run(6_000);
    assert.ok(at.at(-1)! > from && at.at(-1)! - from <= 5_800, `${at.at(-1)! - from}`);
  });

  test("고민을 말했으면 일하는 것처럼 들리는 말을 하지 않는다(D30)", async (t) => {
    for (const s of ["구조를 바꿀까 고민이야", "테스트를 좀 나누면 어떨까", "캐시를 빼는 게 나을 것 같은데", "이거 다시 만들까?", "좀 더 단순했으면 좋겠다"]) assert.ok(isWorry(s), s);
    for (const s of ["테스트 돌려 줘", "로그인 화면 고쳐 줘", "워커 상태 알려 줘"]) assert.ok(!isWorry(s), s);
    for (const say of ["작업 준비를 살펴보고 있습니다.", "구조를 새로 짜는 중입니다.", "바로 진행하겠습니다."]) {
      const x = setup(t, (b) => (b.ask === "talk" ? JSON.stringify({ say }) : null));
      x.turn("t1", "구조를 다시 나눌까 고민이야");
      await x.wait(2_500);
      assert.deepEqual(x.said, [THINKING[0]], say);
      x.f.dispose();
      mock.timers.reset();
    }
    for (const s of THINKING) assert.doesNotMatch(s, /진행|작업|준비|바로|하겠/);
  });

  test("불만, 하소연, 하지 말라는 말 뒤에는 진행음과 생각 중이라는 말만 나온다(reviews/095-r1.md 지시 2)", async (t) => {
    const gripes = [
      "정산 폴더는 건드리지 마.", "아니 그거 말고, 내가 그 얘기 한 적 없잖아.", "테스트가 너무 느려서 요즘 좀 지치네.", "요즘 이 코드에 정이 안 가.", "하지 말라고 몇 번을 말했는데 왜 또 그래?",
      "왜 자꾸 엉뚱한 걸 하는 거야?", "그건 필요 없으니까 놔둬.", "배포할 때마다 불안하고 피곤해.",
    ];
    for (const user of gripes) {
      const x = setup(t, (b) => (b.ask === "talk" ? JSON.stringify({ say: "그 이야기를 살펴보고 있습니다." }) : null));
      x.turn("t1", user);
      const ends = await listen(x, 30_000);
      assert.ok(x.said.length > 0 && x.said.every((s) => THINKING.includes(s)), `${user}: ${x.said.join(" / ")}`);
      const sounds = [1_000_000, ...x.pulses, ...ends].toSorted((a, b) => a - b);
      const gaps = sounds.slice(1).map((s, i) => s - sounds[i]!);
      assert.ok(x.pulses.length > 15 && Math.max(...gaps) <= 2_000, `${user}: ${Math.max(...gaps)}ms 조용함`);
      const still = x.f.still("t1");
      assert.ok(THINKING.some((s) => still!.endsWith(fileName(s))), `늦은 소리를 메우는 말: ${still}`);
      x.f.dispose();
      mock.timers.reset();
    }
    for (const s of ["테스트가 왜 느린지 살펴봐 줘", "로그인이 이상하게 되는데 원인 좀 찾아 줘", "불안정한 테스트를 알려 줘"]) assert.ok(!isGripe(s), s);
    for (const s of ["그냥 새로 짜는 게 낫지 않나", "캐시를 넣으면 빨라지려나", "나누는 것도 방법이긴 한데", "이 구조가 맞는지 의심이 들어"]) assert.ok(isWorry(s), s);
  });

  test("고민 뒤에는 Haiku가 지은 말도 생각한다는 말만 쓴다. 도구를 쓰면 하는 일을 말한다", async (t) => {
    const x = setup(t, (b) => (b.ask === "talk" ? JSON.stringify({ say: "그 마음을 가만히 살펴보고 있습니다." }) : null));
    x.turn("t1", "구조를 다시 나눌까 고민이야");
    await listen(x, 4_000);
    assert.ok(x.said.length > 0 && x.said.every((s) => THINKING.includes(s)), x.said.join(" / "));
    x.f.tool("t1", "Read");
    await listen(x, 6_000);
    assert.ok(x.said.some((s) => !THINKING.includes(s)), "파일을 읽는 중이면 그렇게 말한다");
  });

  test("빠른 인식기의 글로 미리 부탁해 두고, 진짜 글이 비슷하면 그것을 첫 말에 쓴다. 다르면 버린다", async (t) => {
    const say = "Redis 이야기부터 정리하는 중입니다.";
    const x = setup(t, (b) => (b.ask === "talk" ? JSON.stringify({ say }) : null));
    x.f.hushed(Date.now());
    x.f.guess("누르지도 않았는데 온 글입니다");
    assert.equal(x.asked.length, 0);
    x.f.released("t1");
    x.f.ended(x.cues[0]!);
    x.f.guess("레디스랑 카프카 차이를 설명해 줘");
    await x.wait(1_000);
    assert.ok(x.pulses.length >= 1, "받아 적는 동안에도 진행음이 난다");
    x.f.begin("t1", "레디스랑 카프카 차이 설명해 줘"); x.f.set(true, "t1");
    assert.equal(x.asked.length, 1);
    await x.wait(1_500);
    assert.deepEqual(x.said, [say]);
    assert.partialDeepStrictEqual(x.metrics.at(-1), { ev: "filler", from: "haiku" });
    x.f.finished("t1");
    x.f.hushed(Date.now());
    x.f.released("t2");
    x.f.guess("점심에 뭐 먹을지 추천해 줘");
    const asked = x.asked.length;
    x.f.begin("t2", "로그인 버그 원인을 찾아 줘"); x.f.set(true, "t2");
    assert.partialDeepStrictEqual(x.asked[asked], { user: "로그인 버그 원인을 찾아 줘" });
  });

  test("진행음은 안내, 누름, 턴의 끝, 승인에서 그치고, 받아 적기가 끝나지 않으면 스스로 그친다", async (t) => {
    const x = setup(t);
    const quiet = async (why: string): Promise<void> => {
      const n = x.pulses.length;
      for (let i = 0; i < 50; i++) await x.wait(100);
      assert.equal(x.pulses.length, n, why);
    };
    x.f.hushed(Date.now()); x.f.released("t1"); x.f.ended(x.cues.at(-1)!);
    x.f.queued("안내"); x.f.ended("안내");
    await quiet("못 알아들었다는 안내 뒤");
    x.turn("t2", "Redis랑 Kafka 차이 설명해 줘");
    x.f.set(false, "t2");
    await quiet("승인을 묻는 중");
    x.f.set(true, "t2");
    x.f.finished("t2");
    await quiet("턴의 끝");
    x.turn("t3", "Redis랑 Kafka 차이 설명해 줘");
    x.f.interrupted("t3"); x.f.hushed(Date.now());
    await quiet("누름");
    x.f.released("t4"); x.f.ended(x.cues.at(-1)!);
    for (let i = 0; i < 210; i++) await x.wait(100);
    assert.ok(x.pulses.length > 5);
    await quiet("20초가 지난 뒤");
  });

  test("짧은 말에는 채우지 않지만, 도구를 쓰기 시작하면 무엇을 하는지 말한다", async (t) => {
    const x = setup(t);
    x.turn("t1", "고마워");
    for (let i = 0; i < 30; i++) await x.wait(100);
    assert.deepEqual(x.said, []);
    x.f.tool("t1", "Read");
    await x.wait(120); // 나고 있던 진행음이 끝난 뒤
    assert.deepEqual(x.said, [WORKING[0]]);
  });

  test("Orca의 도구를 쓰는 동안에는 파일을 본다고 하지 않고, 하는 일을 Haiku에게 알린다", async (t) => {
    const x = setup(t);
    x.turn("t1", "고마워");
    x.f.tool("t1", "mcp__orca__start_worker");
    await x.wait(3_500);
    assert.deepEqual(x.said, [BUSY[0]]);
    assert.partialDeepStrictEqual(x.asked.at(-1), { ask: "talk", now: "워커 띄우기" });
  });

  test("화면에 보일 글을 쓰는 동안에는 글로 정리한다고만 하고, 화면 이야기는 하지 않는다", async (t) => {
    const x = setup(t);
    x.turn("t1", "두 가지를 비교해 줘");
    x.f.text("t1", "둘은 쓰임이 다릅니다.");
    x.f.writing("t1");
    await x.wait(3_500);
    assert.deepEqual(x.said, [WRITING[0]]);
    assert.partialDeepStrictEqual(x.asked.at(-1), { ask: "talk", now: "글로 정리하기" });
    for (const s of [...WRITING, ...DRAWING]) assert.doesNotMatch(s, /화면|띄|보여/);
  });

  test("데몬의 모든 도구에 하는 일이 적혀 있다", async (t) => {
    const x = setup(t);
    for (const name of [...BRAIN_TOOLS, ...DAEMON_TOOLS]) {
      x.turn(name, "고마워");
      x.f.tool(name, name);
      await x.wait(3_500);
      assert.notEqual((x.asked.at(-1) as { now?: string }).now, "자료 찾기", name);
      x.f.interrupted(name);
    }
  });

  test("Haiku가 채울 말이 아니라고 하면 서두르지 않는다", async (t) => {
    const x = setup(t, (b) => (b.ask === "talk" ? '{"say":null}' : null));
    x.turn("t1", "그냥 내 생각을 말해 본 거야");
    await x.wait(3_000);
    assert.deepEqual(x.said, []);
  });

  test("끼어들거나 턴이 끝나면 그치고, 60초가 넘으면 한 번만 알린다", async (t) => {
    const x = setup(t);
    x.turn("t1", "Redis랑 Kafka 차이 설명해 줘");
    x.f.interrupted("t1");
    await x.wait(5_000);
    assert.deepEqual(x.said, []);
    x.turn("t2", "Redis랑 Kafka 차이 설명해 줘");
    for (let i = 0; i < 40; i++) { await x.wait(3_500); if (x.said.length > 0) x.f.ended(x.said.at(-1)!); }
    assert.equal(x.said.filter((s) => s === LONG).length, 1);
    assert.equal(x.said.at(-1), LONG);
  });

  test("붙잡아 둔 음성이 있으면 스몰톡을 시작하지 않는다", async (t) => {
    const x = setup(t);
    x.f.hold(true);
    x.turn("t1", "Redis랑 Kafka 차이 설명해 줘");
    await x.wait(5_000);
    assert.deepEqual(x.said, []);
    assert.ok(x.pulses.length > 0, "말은 하지 않아도 진행음은 낸다");
    x.f.hold(false);
    await x.wait(700);
    assert.equal(x.said.length, 1);
  });

  test("맞장구 판단: 답이 끝날 때 정해 두고, 물음으로 끝난 답 뒤에는 Haiku에게 묻지도 않는다", async (t) => {
    const x = setup(t, (b) => (b.ask === "cue" ? '{"cue":"listen"}' : null));
    x.turn("t1", "어제 있었던 일을 얘기해 줄게, 회의가 길었거든");
    x.f.text("t1", "네, 듣고 있어요."); x.f.finished("t1");
    await x.flush();
    x.f.released("t2");
    assert.ok(CUES.listen.includes(x.cues[0]!));
    assert.partialDeepStrictEqual(x.metrics.at(-1), { ev: "cue", cue: "listen", from: "haiku", played: true });
    x.turn("t2", "그래서 말인데 둘 중에 골라 줘");
    x.f.text("t2", "첫 번째로 할까요?"); x.f.finished("t2");
    const asked = x.asked.length;
    x.f.released("t3");
    assert.equal(x.cues.length, 1);
    assert.equal(x.asked.length, asked);
  });
});

describe("상태 기계의 맞장구", () => {
  const d = () => new Driver({ ...CONFIG, backchannel: true });
  test("녹음이 끝나면 한 번 알리고, 받아 적은 말이 같은 번호로 턴을 시작한다", () => {
    const x = d().key().rec();
    const { turnId } = x.one("backchannel");
    x.stt("안녕");
    assert.equal(x.turnId(), turnId);
  });
  test("탭에는 답하지 않고, 끼어든 말, 이어 말한 녹음, 승인 답에는 말없이 신호만 낸다", () => {
    d().key().tap().none("backchannel");
    for (const x of [d().speaking().key().rec(), d().thinking().key().rec(), d().key().rec().key().rec(), d().asking().played().key().rec()]) {
      assert.equal(x.last("backchannel").turnId, null);
    }
    new Driver(CONFIG).speaking().key().rec().none("backchannel");
  });
  test("맞장구 중에 다시 누르면 그치고, 못 알아들으면 안내가 막히지 않는다", () => {
    d().key().rec().key().one("clear_queue");
    const x = d().key().rec();
    const { turnId } = x.one("backchannel");
    assert.equal(x.sttFail("no_speech").one("enqueue").turnId, turnId);
    assert.notEqual(x.played().key().rec().one("backchannel").turnId, turnId);
  });
  test("빠르게 재생했으면 그만큼 더 들은 것으로 센다", () => {
    const heard = (rate?: number): string | undefined => {
      const x = new Driver(CONFIG).thinking().main("m1", "하나 둘 셋 넷 다섯 여섯 일곱 여덟");
      x.send({ t: "play_started", id: "m1", at: x.now, ...(rate === undefined ? {} : { rate }) });
      x.now += 132 * 8;
      return x.key().rec().stt("잠깐").last("send_turn").heardUntil;
    };
    assert.equal(heard(), "하나 둘 셋 넷");
    assert.equal(heard(1.5), "하나 둘 셋 넷 다섯");
  });
  test("승인을 묻는 중에는 스몰톡을 받지 않는다", () => {
    d().speaking().propose().done().ended("m1").is("Asking").filler("f").none("enqueue");
  });
});

// ---- 데몬 전체 ----

const FAKE = resolve(import.meta.dirname, "../testkit/fake-qwen.mjs");
function daemon(t: ConstructorParameters<typeof DaemonRig>[0], more: { plan?: object; playMs?: number; heard?: boolean; orca?: Replies; apple?: () => string | null | undefined } = {}): DaemonRig {
  const dir = newDir("filler-daemon");
  const model = join(dir, "plan.json");
  writeFileSync(model, JSON.stringify({ audioMs: 300, ...more.plan }));
  const voices = join(dir, "voices.json");
  writeFileSync(voices, JSON.stringify({ voices: [{ id: "friendly_m", name: "친근한 남성", ref: "a.wav", text: "기준 글" }] }));
  const phrases = join(dir, "data/phrases", new QwenEngine({ dir: join(dir, "x"), voices }).voiceKey);
  mkdirSync(phrases, { recursive: true });
  for (const p of ALL) writeFileSync(join(phrases, fileName(p)), wav(400));
  // 맞장구는 먼저 끝나는 Apple 인식기의 글을 보고 정한다. null이면 답하지 않는 앱이다.
  const apple = more.apple ?? ((): string | null => (JSON.parse(readFileSync(join(dir, "whisper.json"), "utf8")) as { text: string }).text || null);
  return new DaemonRig(t, { dir, apple, playMs: more.playMs ?? 100, ...(more.heard ? { heard: true } : {}), ...(more.orca ? { orca: more.orca } : {}), config: { tts: { engine: "qwen" }, qwen: { python: FAKE, model, voices } } });
}
const sources = (x: DaemonRig): string[] => x.metrics().flatMap((m) => (m.ev === "play_started" ? [m.source] : []));

describe("맞장구를 치는 데몬", { concurrency: 4 }, () => {
  test("녹음이 끝나자마자 맞장구를 치고, 끊김 없이 본답으로 이어진다", async (t) => {
    const x = await daemon(t, { heard: true }).start();
    await x.talk("Redis가 뭐야?");
    // 첫 소리인 신호음은 인식기에 부탁하기도 전에 나간다.
    const order = x.sent.map((m) => m.t);
    assert.ok(order.indexOf("sound") >= 0 && order.indexOf("sound") < order.indexOf("apple_stt"));
    const m = x.metrics();
    assert.deepEqual(sources(x), ["filler", "main"], JSON.stringify(m.filter((e) => /key|cue|play|turn|stt|sentence/.test(e.ev))));
    const up = m.find((e) => e.ev === "key" && !e.down)!.at;
    const cue = m.find((e) => e.ev === "play_started")!.at;
    assert.ok(cue - up < 400, `뗀 뒤 ${cue - up}ms`);
    assert.ok(x.of("stop").length === 0, "본답이 맞장구를 자르지 않는다");
    assert.deepEqual(x.problems, []);
  });

  test("본답이 늦으면 스몰톡이 이어지고, 끼어들면 옛 말이 나오지 않는다", async (t) => {
    const x = await daemon(t).start();
    x.hears("멈춰 있어 줄래 설명은 천천히 해 줘"); // 가짜 claude가 답하지 않는다.
    x.press(); x.release();
    await x.until(() => sources(x).length >= 2, "스몰톡");
    const from = x.sent.length;
    await x.talk("새 질문");
    const played = x.sent.slice(from).filter((m) => m.t === "play_audio" || m.t === "play");
    assert.equal(played.length, 1, "끼어든 말에는 맞장구 없이 본답만");
    assert.deepEqual(x.problems, []);
  });

  test("그만두라거나 안 된다는 말, 짧은 대답, 위험한 부탁, 끊긴 말에는 맞장구를 치지 않는다. 글이 오지 않아도 치지 않는다", async (t) => {
    let apple: string | null | undefined = "";
    const x = await daemon(t, { heard: true, apple: () => apple }).start();
    const cues = (): unknown[] => x.metrics().flatMap((m) => (m.ev === "cue" ? [m.played] : []));
    const said = ["취소해", "하지 마", "아니 됐어 취소해", "일정은 건드리지 마", "그 파일은 지우지 말아 줘", "그렇게 하면 안 돼", "응 그래", "이 브랜치를 푸시해 줘", "그러니까 내가 하려던 말은 어"];
    for (const s of said) {
      apple = s;
      await x.talk(s);
    }
    apple = null;
    await x.talk("Kafka가 뭔지 알려 줘");
    apple = undefined; // 두 인식기 모두 제때 답하지 않는다.
    x.hears("Redis가 뭔지 알려 줘", { hang: true });
    x.press(); x.release();
    await x.until(() => cues().length === said.length + 2, "0.4초 뒤의 판단");
    assert.deepEqual(cues(), [...said, null, undefined].map(() => false));
    assert.deepEqual(x.sent.filter((m) => m.t === "play_audio" && m.id.endsWith("-cue")), []);
    assert.equal(x.of("sound").length, said.length + 2, "신호음은 늘 바로 낸다");
    assert.deepEqual(x.problems, []);
  });

  test("맞장구를 치지 않을 때는 들었다는 신호를 낸다. 신호를 모르는 앱에는 보내지 않는다", async (t) => {
    const x = await daemon(t, { heard: true }).start();
    const old = await daemon(t).start();
    for (const y of [x, old]) {
      await y.talk("커밋해 줘"); // 위험한 작업 이야기 뒤에는 맞장구치지 않는다.
      await y.talk("그다음은 뭐야?");
      assert.deepEqual(y.sent.filter((m) => m.t === "play_audio" && m.id.endsWith("-cue")), []);
    }
    assert.deepEqual(x.of("sound").map((m) => m.name), ["heard", "heard"]);
    assert.equal(old.of("sound").length, 0);
  });

  test("맞장구와 Orca 도구가 한 턴에 있어도 도구가 돌고, 끊긴 일은 다음 말에 붙는다", async (t) => {
    const x = await daemon(t, { orca: { ...replies({ agents: [{ task: "결제 오류" }] }), "terminal switch": { result: {}, delayMs: 700 } } }).start();
    x.hears('도구호출 open_view {"kind":"terminal","target":"결제 워커"}');
    x.press(); x.release();
    await x.until(() => x.orca.changes().length === 1, "열기 시작");
    assert.equal(sources(x)[0], "filler");
    x.press();
    x.release(100); // 탭
    await x.until(() => x.metrics().some((m) => m.ev === "tool_done"), "열기 끝");
    await x.talk("다음은 뭐야?");
    assert.deepEqual(x.of("activate"), []);
    assert.equal(x.users().at(-1), "[중단된 뒤 끝난 일: 터미널 하나를 화면에 엶] 다음은 뭐야?");
    assert.deepEqual(x.problems, []);
  });

  test("무음이면 맞장구를 치지 않는다", async (t) => {
    const x = await daemon(t, { heard: true }).start();
    x.hears("");
    x.press();
    x.send({ t: "key", down: false, at: Date.now() });
    const quiet = join(x.dir, "quiet.wav");
    writeFileSync(quiet, wav(1_000, 1_000));
    x.send({ t: "recorded", wav: quiet, ms: 1_000, peakRms: 0.001 });
    await x.until(() => x.of("play").length + x.of("play_audio").length > 0, "안내");
    assert.deepEqual(sources(x).filter((s) => s === "filler"), []);
    assert.equal(x.of("sound").length, 0);
  });
});
