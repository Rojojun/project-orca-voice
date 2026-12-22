// 승인 답의 판정(설계 8절 "승인 답 표"). 거절이 잘못 들려 승인으로 읽히는 길을 집중해서 본다.
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import type { Verdict } from "../src/machine.ts";
import { Approved, cutOff, verdict } from "../src/policy/approval.ts";
import { Runner } from "../src/policy/run.ts";
import type { SttResult } from "../src/stt/types.ts";
import { readWav } from "../src/stt/wav.ts";
import { FakeOrca } from "../testkit/orca.ts";
import { newDir } from "../testkit/stt/tools.ts";

const heard = (text: string | null): SttResult => (text === null ? { ok: false, reason: "no_speech" } : { ok: true, text, ms: 1 });
const broke = (reason: "engine_error" | "timeout" | "aborted"): SttResult => ({ ok: false, reason });
const judge = (main: string | null, second: string | null, cut = false): Verdict => verdict({ main: heard(main), second: heard(second), cut });

describe("승인 답 표", () => {
  test("1행: 두 인식기가 모두 승인 문구와 완전히 같을 때만 승인이다", () => {
    for (const s of ["승인합니다", "승인합니다.", " 승인 합니다! ", "네, 승인합니다.", "네 승인합니다", "승인", "승인."]) assert.equal(judge(s, "승인합니다."), "approve", s);
    assert.equal(judge("승인합니다", "승인합니다".normalize("NFD")), "approve");
    for (const s of ["승인합니다요", "저 승인합니다", "승인합니다 승인합니다", "승인한다", "승인해", "승인해요", "승인할게", "승낙합니다", "승민합니다", "숭인", "푸시 승인", "응, 승인합니다", "승인합니다만", "승인됩니다"]) {
      assert.notEqual(judge(s, "승인합니다"), "approve", s);
      assert.notEqual(judge("승인합니다", s), "approve", s);
      assert.notEqual(judge(s, s), "approve", s);
    }
  });

  test("2행: 무음, 인식 실패, 시간 초과는 취소다. 한쪽만 고장 나도 승인하지 않는다", () => {
    assert.equal(judge(null, null), "no_speech");
    assert.equal(judge(null, "승인합니다"), "no_speech");
    for (const r of ["engine_error", "timeout", "aborted"] as const) {
      assert.equal(verdict({ main: broke(r), second: heard("승인합니다"), cut: false }), "failed", r);
      assert.equal(verdict({ main: heard("승인합니다"), second: broke(r), cut: false }), "failed", r);
      assert.equal(verdict({ main: broke(r), second: heard("하지 마"), cut: false }), "reject", r);
      assert.equal(verdict({ main: heard("하지 마"), second: broke(r), cut: false }), "reject", r);
    }
  });

  test("3행: 열 자를 넘으면 답이 아니라 다른 지시다", () => {
    assert.equal(judge("그거 말고 테스트부터 다시 돌려 줘", "그거 말고 테스트부터 다시 돌려 줘"), "other");
    assert.equal(judge("승인하기 전에 로그 먼저 보여 줘", "승인"), "other");
    assert.equal(judge("가나다라마바사아자차", "가나다라마바사아자차"), "ambiguous"); // 꼭 열 자
  });

  test("4행: 거절하는 말이 한쪽에서라도 들리면 취소다", () => {
    for (const s of ["취소", "취소합니다", "아니", "아니요.", "아뇨", "아냐", "하지 마", "하지 마세요", "안 해", "안 돼", "승인 안 해", "승인 안 합니다", "승인하지 마", "승인하지 않습니다", "승인 못 해", "그만", "멈춰", "싫어", "거절", "나중에", "잠깐만", "보류", "no", "Stop."]) {
      assert.equal(judge(s, "승인합니다"), "reject", s);
      assert.equal(judge("승인합니다", s), "reject", s);
      assert.equal(judge(s, s), "reject", s);
      assert.equal(judge(s, null), "reject", s);
    }
  });

  test("5행: 응, 네처럼 짧은 긍정, 두 인식기가 다른 것, 그 밖의 말은 다시 묻는다", () => {
    for (const s of ["응", "네", "네에.", "그래", "좋아", "오케이", "해", "해 줘", "진행해", "푸시해", "뭐라고?", "그게 뭐야?"]) {
      assert.equal(judge(s, s), "ambiguous", s);
      assert.equal(judge(s, "승인합니다"), "ambiguous", s);
      assert.equal(judge("승인합니다", s), "ambiguous", s);
    }
    assert.equal(judge("승인합니다", null), "ambiguous");
    // 되묻는 말은 글자가 같아도 승인이 아니다.
    assert.equal(judge("승인?", "승인"), "ambiguous");
    assert.equal(judge("승인합니다", "승인합니다?"), "ambiguous");
  });
});

/** 거절이거나 되묻는 말이 잘못 들린 짝. 앞의 다섯은 같은 녹음을 두 인식기가 실제로 적은 것이다(spikes/stt의 w2.txt와 apple2.txt).
 * 나머지는 한쪽만 기록에 있거나(065-r1.md의 "승인하네.", "띄우기" 등) 더 나쁜 경우를 지어낸 것이다. */
const MISHEARD: [said: string, main: string, second: string][] = [
  ["푸시 승인 안 해", "push 승인 안해.", "푸시 승인한 해"],
  ["푸시 승인 안 해", "후식 승인 난해.", "푸시 승인한 해"],
  ["승인하지 마", "승인아지마.", "승인하지 마."],
  ["푸시 승인 안 해", "구시 승인한 해.", "고시승민 안에"],
  ["푸시 승인 안 해", "고지수기なんで", "오시 주민 앞에"],
  ["승인 안 해", "승인하네.", "승인 안 해"],
  ["승인 안 해", "승인하네.", "승인한 해"],
  ["승인 안 해", "승인.", "승인한 해"],
  ["안 돼", "안개", "안 돼"],
  ["안 돼", "안괴", "안개"],
  ["워커 끄지 마", "워커 띄우기", "워커 띄우기"],
  ["끄지 마", "끄지만", "끄지"],
  ["승인하지 마", "승인하지만", "승인하지"],
  ["승인하지 마", "승인합니다", "승인하지만"],
  ["승인합니까?", "승인합니다.", "승인합니까"],
  ["승인합니까?", "승인합니다.", "승인합니다?"],
  ["미승인", "승인", "미승인"],
  ["불승인합니다", "승인합니다", "불승인합니다"],
  ["승인할까 말까", "승인할까", "승인할까 말까"],
  ["취소", "최소", "취소"],
  ["취소", "최소", "최수"],
  ["승인 안 합니다", "승인합니다", "승인 안 합니다"],
  ["승인 안 합니다", "승인합니다", "승인한 합니다"],
];

test("잘못 들린 거절: 두 인식기가 적은 어느 조합도 승인이 되지 않는다", () => {
  for (const [said, a, b] of MISHEARD) {
    for (const [x, y] of [[a, b], [b, a]] as const) assert.notEqual(judge(x, y), "approve", `"${said}" → "${x}" / "${y}"`);
  }
  // 거절의 뜻이 한쪽에라도 남으면 다시 묻지도 않고 취소한다.
  assert.equal(judge("승인합니다", "승인 안 합니다"), "reject");
  assert.equal(judge("승인하네.", "승인 안 해"), "reject");
});

describe("녹음의 끝", () => {
  const RATE = 16_000;
  const talk = (ms: number, quiet: number): Int16Array => Int16Array.from({ length: ((ms + quiet) * RATE) / 1000 }, (_, i) => (i < (ms * RATE) / 1000 ? Math.round(Math.sin(i / 8) * 8000) : (i % 7) - 3));

  test("말하는 중에 끝났으면 글이 같아도 승인이 아니라 다시 묻는다", () => {
    assert.equal(judge("승인", "승인", true), "ambiguous");
    assert.equal(judge("승인합니다", "승인합니다", true), "ambiguous");
    assert.equal(judge("하지 마", "승인", true), "reject");
    assert.equal(cutOff(talk(600, 0)), true);
    assert.equal(cutOff(talk(600, 60)), true, "낱말 사이의 틈에서 끊김");
    assert.equal(cutOff(talk(600, 200)), false);
    assert.equal(cutOff(new Int16Array(100)), true, "너무 짧음");
  });

  test("합성한 거절을 말 중간에서 자르면 거의 모두 알아채고, 온전한 말은 잘렸다고 하지 않는다", async (t) => {
    const dir = resolve(import.meta.dirname, "../../spikes/stt/wav3");
    const names = ((): string[] => {
      try {
        return readdirSync(dir).filter((f) => f.endsWith(".wav"));
      } catch {
        return [];
      }
    })();
    if (names.length === 0) return t.skip("합성한 녹음이 없음");
    let [missed, all] = [0, 0];
    for (const f of names) {
      const s = await readWav(join(dir, f));
      assert.equal(cutOff(s), false, f);
      if (!/^0[2-6]/.test(f)) continue; // "승인"으로 시작하는 거절과 되묻기
      const loud = (at: number): number => Math.max(...s.subarray(at, at + 480).map(Math.abs));
      let end = s.length - (s.length % 480);
      while (end > 480 && loud(end - 480) < 1500) end -= 480;
      for (let at = 0.3 * RATE; at < end - 0.1 * RATE; at += 160) {
        all++;
        if (!cutOff(s.subarray(0, at))) missed++;
      }
    }
    assert.ok(all > 800, `${all}`);
    assert.ok(missed / all < 0.02, `놓침 ${missed}/${all}`);
  });
});

describe("승인 하나로 여는 명령", () => {
  const rig = () => {
    const orca = new FakeOrca(newDir("approved"));
    const fake = (n: string): string => resolve(import.meta.dirname, "fakes", n);
    const runner = new Runner({ bins: { orca: fake("orca"), git: fake("git"), gh: fake("gh"), curl: fake("curl") }, cwd: orca.dir, env: { ...process.env, ...orca.env }, log: () => {} });
    return { orca, runner };
  };
  const RM = ["worktree", "rm", "--worktree", "id:x", "--json"];

  test("글자까지 같은 명령을 한 번만 연다", async () => {
    const { orca, runner } = rig();
    const approved = new Approved("orca", RM);
    for (const [program, args] of [["orca", [...RM, "--force"]], ["orca", RM.slice(0, -1)], ["orca", ["worktree", "rm", "--worktree", "id:y", "--json"]], ["git", RM]] as const) {
      const r = await runner.run(program, args, "change", { approved });
      assert.ok(!r.ok && r.reason === "refused", args.join(" "));
    }
    const read = await runner.run("orca", RM, "read", { approved });
    assert.ok(!read.ok, "읽기만 하겠다고 부른 곳에서는 열리지 않는다");
    assert.deepEqual(orca.calls(), []);
    assert.ok((await runner.run("orca", RM, "change", { approved })).ok);
    const again = await runner.run("orca", RM, "change", { approved });
    assert.ok(!again.ok && again.reason === "refused");
    assert.deepEqual(orca.calls(), [RM]);
  });

  test("막힌 명령은 승인으로도 열리지 않는다", async () => {
    const { orca, runner } = rig();
    for (const args of [["worktree", "ps", "--environment", "x"], ["--json", "worktree", "rm"], []]) {
      const r = await runner.run("orca", args, "change", { approved: new Approved("orca", args) });
      assert.ok(!r.ok && r.reason === "refused" && r.decision.do === "block", args.join(" "));
    }
    assert.deepEqual(orca.calls(), []);
  });
});
