import assert from "node:assert/strict";
import { test } from "node:test";
import { LineReader, encode, parseAppLine, toMachineEvent } from "../src/protocol.ts";
import type { AppMessage, DaemonMessage } from "../src/protocol.ts";

const APP: AppMessage[] = [
  { t: "hello", proto: 1, appVersion: "0.1", mic: "undetermined" },
  { t: "quit" },
  { t: "key", down: true, at: 1 },
  { t: "recorded", wav: "/a.wav", ms: 1200, peakRms: 0.3 },
  { t: "mic", status: "denied" },
  { t: "play_started", id: "s1", at: 2 },
  { t: "play_ended", id: "s1", at: 3, outcome: "done" },
  { t: "apple_stt", reqId: "r1", ok: true, text: "네" },
  { t: "apple_stt", reqId: "r1", ok: false, error: "실패" },
  { t: "error", code: "audio_failed", message: "m", fatal: false },
];

test("표에 있는 앱 메시지를 모두 읽는다", () => {
  for (const msg of APP) assert.deepEqual(parseAppLine(JSON.stringify(msg)), { kind: "message", msg });
});

test("모르는 t는 unknown, 틀린 줄은 invalid로 알려 호출자가 기록하고 무시하게 한다", () => {
  assert.deepEqual(parseAppLine('{"t":"future","x":1}'), { kind: "unknown", t: "future" });
  assert.deepEqual(parseAppLine('{"t":"toString"}'), { kind: "unknown", t: "toString" });
  for (const line of ["{", "3", "null", "{}", '{"t":"key","down":"yes","at":1}', '{"t":"play_ended","id":"a","at":1,"outcome":"x"}']) {
    assert.equal(parseAppLine(line).kind, "invalid", line);
  }
});

test("보낼 메시지는 한 줄이고, 조각나서 온 줄을 이어 붙인다", () => {
  const msg: DaemonMessage = { t: "play", id: "s1", text: "첫 줄\n둘째 줄" };
  const line = encode(msg);
  assert.equal(line.indexOf("\n"), line.length - 1);
  assert.deepEqual(JSON.parse(line), msg);
  const r = new LineReader();
  assert.deepEqual(r.push('{"t":"qu'), []);
  assert.deepEqual(r.push('it"}\n\n{"t":"quit"}\r\n{"t'), ['{"t":"quit"}', '{"t":"quit"}']);
});

test("앱 메시지를 상태 기계의 이벤트로 바꾼다", () => {
  assert.deepEqual(APP.map(toMachineEvent), [
    null, null, { t: "key_down", at: 1 }, { t: "recorded", wav: "/a.wav", ms: 1200, peakRms: 0.3 },
    { t: "mic_error", reason: "denied" }, { t: "play_started", id: "s1", at: 2 },
    { t: "play_ended", id: "s1", at: 3, outcome: "done" }, null, null, { t: "mic_error", reason: "failed" },
  ]);
  assert.equal(toMachineEvent({ t: "key", down: false, at: 1 }), null);
  assert.equal(toMachineEvent({ t: "mic", status: "granted" }), null);
  assert.deepEqual(toMachineEvent({ t: "mic", status: "undetermined" }), { t: "mic_error", reason: "denied" });
  assert.equal(toMachineEvent({ t: "error", code: "hotkey_failed", message: "", fatal: false }), null);
  assert.deepEqual(toMachineEvent({ t: "mic", status: "failed" }), { t: "mic_error", reason: "failed" });
});
