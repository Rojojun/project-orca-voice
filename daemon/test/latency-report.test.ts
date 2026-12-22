import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { test } from "node:test";
import type { Metric } from "../src/journal.ts";
import { newDir } from "../testkit/stt/tools.ts";

const SCRIPT = resolve(import.meta.dirname, "../../scripts/latency-report.ts");

/** 뗀 시각이 at인 발화 하나. 소리는 first ms 뒤에 1초, 다시 gap ms 쉬고 1초 난다. */
function turn(n: number, at: number, first: number, o: { prepareMs?: number; gap?: number; lateLoad?: boolean } = {}): Metric[] {
  const { prepareMs = 0, gap = 50, lateLoad = false } = o;
  const [turnId, a, b] = [`t${n}`, `t${n}-1`, `t${n}-2`];
  const prepared: Metric = { ev: "stt_prepared", at: lateLoad ? at + 200 : at - 900, ms: prepareMs, ok: true };
  const up: Metric = { ev: "key", at, down: false };
  return [
    { ev: "key", at: at - 1_000, down: true },
    ...(lateLoad ? [up, prepared] : [prepared, up]),
    { ev: "stt", at: at + 900, reqId: `r${n}`, ok: true, ms: 900, alt: false },
    { ev: "turn", at: at + 900, turnId, origin: "user" },
    { ev: "first_text", at: at + 1_500, turnId },
    { ev: "sentence", at: at + first - 40, turnId, id: a },
    { ev: "play_started", at: at + first, turnId, id: a, source: "main", chars: 10 },
    { ev: "play_ended", at: at + first + 1_000, id: a, outcome: "done" },
    { ev: "play_started", at: at + first + 1_000 + gap, turnId, id: b, source: "main", chars: 10 },
    { ev: "play_ended", at: at + first + 2_000 + gap, id: b, outcome: "done" },
  ];
}

function report(metrics: Metric[], tail = ""): string {
  const file = join(newDir("report"), "metrics.jsonl");
  writeFileSync(file, metrics.map((m) => JSON.stringify(m)).join("\n") + "\n" + tail);
  return execFileSync(process.execPath, ["--no-warnings", SCRIPT, file], { encoding: "utf8" });
}

test("중앙값, 내려가 있던 서버의 첫 발화, 최대 무음, 글자당 시간을 따로 계산한다", () => {
  const out = report([
    ...turn(1, 100_000, 2_000), ...turn(2, 200_000, 2_600, { gap: 3_100 }), ...turn(3, 300_000, 2_200),
    ...turn(4, 400_000, 4_000, { prepareMs: 1_700 }), ...turn(5, 500_000, 4_400, { prepareMs: 1_700, lateLoad: true }),
  ], '{"ev":"key","at":1');
  assert.match(out, /서버가 떠 있을 때: 3회, 중앙값 2\.20초 \(목표 3초 이하: 충족\), 최소 2\.00, 최대 2\.60/);
  assert.match(out, /내린 뒤의 첫 발화: 2회, 중앙값 4\.20초 \(목표 3초 이하: 미달\)/);
  assert.match(out, /최대 무음: 4\.40초/);
  assert.match(out, /\| 2 \| 떠 있음 \| 0\.90 \| 1\.50 \| 2\.56 \| 2\.60 \| 0 \| 3\.10 \|/);
  assert.match(out, /글자당 시간: 100ms \(10문장, 100자\)/);
});

test("답을 듣기 전에 다시 누른 발화는 첫 소리에 넣지 않는다", () => {
  const cut = turn(1, 100_000, 2_000).filter((m) => m.ev !== "play_started" && m.ev !== "play_ended");
  const out = report([...cut, ...turn(2, 103_000, 2_500)]);
  assert.match(out, /서버가 떠 있을 때: 1회, 중앙값 2\.50초/);
  assert.match(out, /소리가 나지 않은 발화: 1회/);
});

test("알림으로 시작한 답은 발화의 지연으로 세지 않는다", () => {
  const notice = turn(2, 200_000, 2_000).filter((m) => m.ev !== "key" && m.ev !== "stt").map((m) => (m.ev === "turn" ? { ...m, origin: "notice" as const } : m));
  assert.match(report([...turn(1, 100_000, 2_100), ...notice]), /떠 있을 때: 1회, 중앙값 2\.10초/);
});

test("톡 눌러 말한 발화는 판단한 때와 실제 말끝부터의 시간을 함께 적는다", () => {
  const [down, ...rest] = turn(1, 100_000, 2_000);
  const out = report([down!, ...rest.slice(0, 2), { ev: "endpoint", at: 100_005, quietMs: 1_800 }, ...rest.slice(2), ...turn(2, 200_000, 2_400)]);
  assert.match(out, /톡 눌러 말한 발화: 1회, 첫 소리 중앙값은 판단부터 2\.00초, 실제 말끝부터 3\.80초/);
});
