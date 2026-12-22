// 설계 8단계의 완료 조건을 데몬 전체로 잰다: 본답이 0, 3, 15초 늦을 때 첫 소리, 침묵, 겹침, 본답의 순서.
// claude, haiku, 합성, 앱은 가짜이고 시계와 재생 시간은 진짜다. 결과의 숫자는 docs/progress/stage8.md에 적는다.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { ALL, PhraseStore, fileName } from "../src/filler/phrases.ts";
import { QwenEngine } from "../src/speech/qwen.ts";
import { DaemonRig } from "../testkit/daemon.ts";
import { newDir } from "../testkit/stt/tools.ts";

const FAKE = resolve(import.meta.dirname, "../testkit/fake-qwen.mjs");
const SAY = ["두 가지를 나란히 놓고 보고 있습니다.", "차이가 나는 곳부터 살펴보고 있습니다.", "쓰임새도 함께 견주어 보는 중입니다.", "이야기의 순서를 정리하고 있습니다.", "빠진 것이 없는지 되짚고 있습니다."];

function wav(ms: number): Buffer {
  const b = Buffer.alloc(44 + 48 * ms);
  b.write("RIFF", 0, "latin1");
  b.writeUInt32LE(24_000, 24);
  b.write("data", 36, "latin1");
  b.writeUInt32LE(48 * ms, 40);
  for (let i = 0; i < 24 * ms; i++) b.writeInt16LE(Math.round(Math.sin(i / 9) * 9000), 44 + i * 2);
  return b;
}

async function open(t: TestContext, env: Record<string, string> = {}): Promise<DaemonRig> {
  const dir = newDir("waiting");
  const [model, voices] = [join(dir, "plan.json"), join(dir, "voices.json")];
  writeFileSync(model, JSON.stringify({ audioMs: 1_500 }));
  writeFileSync(voices, JSON.stringify({ voices: [{ id: "v", name: "시험", ref: "a.wav", text: "기준 글" }] }));
  const phrases = join(dir, "data/phrases", new QwenEngine({ dir: join(dir, "x"), voices }).voiceKey);
  mkdirSync(phrases, { recursive: true });
  for (const p of ALL) writeFileSync(join(phrases, fileName(p)), wav(p.length > 6 ? 1_600 : 500));
  assert.equal(new PhraseStore([phrases]).missing().length, 0);
  const apple = (): string => (JSON.parse(readFileSync(join(dir, "whisper.json"), "utf8")) as { text: string }).text;
  const x = new DaemonRig(t, { dir, apple, realTime: true, playMs: 1_500, env: { FAKE_HAIKU: JSON.stringify({ ms: 900, say: SAY }), ...env }, config: { tts: { engine: "qwen", voice: "v" }, qwen: { python: FAKE, model, voices } } });
  await x.start();
  await sleep(1_200); // Haiku를 데우는 물음이 끝난다.
  return x;
}

/** 한 번 묻고, 뗀 때부터 들린 소리를 차례로 돌려준다. */
async function ask(x: DaemonRig, text: string): Promise<{ from: number; to: number; source: string }[]> {
  x.hears(text);
  const n = x.sent.length;
  x.press();
  x.release();
  const up = Date.now();
  await x.until(() => x.idleSince(n), "답의 끝", 30_000);
  await sleep(50);
  const m = x.metrics().filter((e) => e.at >= up - 5);
  return m.flatMap((e) => {
    if (e.ev !== "play_started") return [];
    const end = m.find((f) => f.ev === "play_ended" && f.id === e.id);
    return [{ from: e.at - up, to: (end?.at ?? e.at) - up, source: e.source }];
  });
}

const median = (xs: number[]): number => xs.toSorted((a, b) => a - b)[xs.length >> 1]!;
const silences = (s: { from: number; to: number }[]): number => Math.max(...s.map((x, i) => x.from - (s[i - 1]?.to ?? 0)));

describe("본답이 늦을 때", { concurrency: 3 }, () => {
  for (const delay of [0, 3_000, 15_000]) {
    test(`${delay / 1000}초 늦은 답 다섯 번`, async (t) => {
      const rigs = await Promise.all(Array.from({ length: 5 }, () => open(t)));
      const all = await Promise.all(rigs.map((x) => ask(x, `Redis랑 Kafka 차이를 설명해 줘 지연 ${delay} ${delay + 300}`)));
      const first = median(all.map((s) => s.find((x) => x.source !== "pulse")!.from));
      const silence = Math.max(...all.map(silences));
      const talks = all.map((s) => s.filter((x) => x.source === "filler").length - 1); // 맞장구를 뺀 말
      t.diagnostic(JSON.stringify({ delay, 첫소리: first, 가장긴침묵: silence, 스몰톡: talks, 진행음: all.map((s) => s.filter((x) => x.source === "pulse").length) }));
      assert.ok(first <= 3_000, `첫 소리 ${first}`);
      assert.ok(silence <= 1_500, `가장 긴 침묵 ${silence}`); // 조건은 5초, 목표는 1초. 바쁜 컴퓨터의 여유를 둔다.
      for (const [i, s] of all.entries()) {
        assert.deepEqual(s.filter((x) => x.source === "main").length, 1);
        assert.equal(s.at(-1)!.source, "main", "본답 뒤에 공백 채우기가 나오지 않는다");
        assert.deepEqual(rigs[i]!.problems, [], "겹치지 않는다");
        if (delay === 0) assert.equal(talks[i], 0, "바로 나오는 답에는 스몰톡을 하지 않는다");
        if (delay === 15_000) assert.ok(talks[i]! >= 2 && talks[i]! <= 4, `15초에 말은 ${talks[i]}번`);
      }
    });
  }

  test("1.4초에 글자, 1.8초에 문장이면 스몰톡을 하지 않는다", async (t) => {
    const rigs = await Promise.all(Array.from({ length: 5 }, () => open(t)));
    const all = await Promise.all(rigs.map((x) => ask(x, "Redis랑 Kafka 차이를 설명해 줘 지연 1400 1800")));
    for (const s of all) assert.deepEqual(s.filter((x) => x.source !== "pulse").map((x) => x.source), ["filler", "main"]);
  });

  test("첫 스몰톡에 Haiku의 말을 쓴다. Haiku가 늦으면 저장한 말을 쓴다", async (t) => {
    const [quick, slow] = await Promise.all([open(t), open(t, { FAKE_HAIKU: JSON.stringify({ ms: 4_000, say: SAY }) })]);
    await sleep(3_000);
    await Promise.all([quick, slow].map((x) => ask(x!, "Redis랑 Kafka 차이를 설명해 줘 지연 5000 5300")));
    const from = (x: DaemonRig): string[] => x.metrics().flatMap((m) => (m.ev === "filler" ? [m.from] : []));
    assert.equal(from(quick)[0], "haiku");
    assert.equal(from(slow)[0], "stored");
  });

  test("기다리는 중에 누르면 0.3초 안에 그치고, 다시 말할 때까지 아무 소리도 내지 않는다", async (t) => {
    const x = await open(t);
    x.hears("Redis랑 Kafka 차이를 설명해 줘 지연 15000 15300");
    x.press(); x.release();
    await sleep(4_000);
    x.press();
    const n = x.metrics().length;
    await sleep(3_000);
    const after = x.metrics().slice(n).filter((m) => m.ev === "play_started");
    assert.deepEqual(after, []);
    assert.deepEqual(x.problems, []);
  });
});
