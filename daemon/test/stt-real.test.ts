// 실제 whisper-server와 모델, 설치된 앱의 Apple 인식기로 하는 시험.
// scripts/setup.sh와 scripts/build-app.sh를 먼저 실행해야 하며, 없으면 건너뛰지 않고 실패한다.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { after, before, test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { loadConfig } from "../src/config.ts";
import { createStt } from "../src/stt/index.ts";
import type { Stt } from "../src/stt/index.ts";
import type { SttResult } from "../src/stt/types.ts";
import { encodeWav, measure, readWav } from "../src/stt/wav.ts";
import { startApp } from "../testkit/stt/app.ts";
import type { TestApp } from "../testkit/stt/app.ts";
import { breath, melody, newDir, noise, processes, say, trim } from "../testkit/stt/tools.ts";

const dir = newDir("stt-real");
const { stt: config } = loadConfig({ env: { ORCA_VOICE_CONFIG: join(dir, "config.json") } });
const { server, model } = config.whisper;
const kit = resolve(import.meta.dirname, "../testkit/stt");
const speech = join(dir, "speech.wav");
const command = { mode: "command" as const, terms: config.terms, signal: new AbortController().signal };
const text = (r: SttResult): string => (r.ok ? r.text : `(${r.reason})`);
let stt: Stt;
let app: TestApp;

before(async () => {
  for (const f of [server, model]) assert.ok(existsSync(f), `${f}가 없습니다. scripts/setup.sh를 먼저 실행하세요.`);
  await say("지금 돌고 있는 워커들 상태 확인해서 요약해 줘.", speech);
  app = startApp(dir, (m) => stt.handle(m));
  stt = createStt({ config, send: app.send });
  await stt.prepare();
});
after(() => Promise.all([stt.dispose(), app.close()]));

test("말을 받아 적는다", async () => {
  assert.match(text(await stt.transcribe(speech, command)), /지금 돌고 있는 워커들 상태 확인해서 요약해/);
});

test("2초 무음과 잡음은 no_speech", async () => {
  const wav = join(dir, "quiet.wav");
  for (const s of [new Int16Array(32_000), noise("white", 0.05, 2), noise("brown", 0.05, 2)]) {
    writeFileSync(wav, encodeWav(s));
    assert.equal(text(await stt.transcribe(wav, command)), "(no_speech)");
  }
});

test("음량으로 거르지 못한 잡음에서 지어낸 말도 no_speech", async () => {
  // 중간에 툭 치는 소리가 있어 일정하지 않은 잡음
  const s = noise("brown", 0.05, 2);
  for (let i = 0; i < 400; i++) s[16_000 + i] = Math.round(Math.sin(i) * 20_000 * (1 - i / 400));
  const wav = join(dir, "knock.wav");
  writeFileSync(wav, encodeWav(s));
  assert.equal(text(await stt.transcribe(wav, command)), "(no_speech)");
});

test("커졌다 작아지는 소음과 멜로디에서 지어낸 말도 no_speech", async () => {
  const wav = join(dir, "sound.wav");
  for (const [name, s] of [["숨소리 같은 소음", breath()], ["멜로디", melody()]] as const) {
    assert.equal(measure(s).steady, false, `${name}: 음량으로는 걸러지지 않는 소리여야 한다`);
    writeFileSync(wav, encodeWav(s));
    assert.equal(text(await stt.transcribe(wav, command)), "(no_speech)", name);
  }
});

test("앞뒤를 바짝 자른 고른 목소리의 짧은 말을 버리지 않는다", async () => {
  const wav = join(dir, "short.wav");
  for (const word of ["네", "아니"]) {
    await say(`${word}.`, wav, "Sandy (한국어(한국))");
    const s = trim(await readWav(wav));
    assert.equal(measure(s).steady, false, word);
    writeFileSync(wav, encodeWav(s));
    assert.ok(text(await stt.transcribe(wav, command)).startsWith(word), word);
  }
});

test("앞뒤를 바짝 자른 짧은 명령을 버리지 않는다", async () => {
  // 앞뒤에 무음을 붙이기 전에는 Apple이 놓쳐서 버려지던 말(reviews/020-r2.md 5.1절)
  const wav = join(dir, "command.wav");
  for (const [said, want] of [
    ["워커 멈춰 줘.", /워커\s*멈춰/], ["표로 보여 줘.", /표로\s*보여/], ["디프 보여 줘.", /(디프|diff)\s*보여/i],
    ["로그 열어 줘.", /로그\s*열어/], ["커밋해 줘.", /(커밋|commit)\s*해/i],
  ] as const) {
    await say(said, wav);
    writeFileSync(wav, encodeWav(trim(await readWav(wav))));
    assert.match(text(await stt.transcribe(wav, command)), want, said);
  }
});

test("네트워크를 막아도 인식한다", async () => {
  const profile = '(version 1)(allow default)(deny network*)(allow network-bind network-inbound (local ip "localhost:*"))(allow network-outbound (remote ip "localhost:*"))';
  const { stdout } = await promisify(execFile)("/usr/bin/sandbox-exec", [
    "-p", profile, process.execPath, join(kit, "offline.ts"), server, model, speech,
  ]);
  const { outside, result } = JSON.parse(stdout) as { outside: string; result: SttResult };
  assert.equal(outside, "EPERM", "샌드박스가 밖으로 나가는 연결을 막아야 한다");
  assert.match(text(result), /워커들 상태/);
});

test("데몬이 강제로 죽어도 실제 whisper-server가 남지 않는다", async () => {
  const child = spawn(process.execPath, [join(kit, "hold-server.ts"), server, model, "wait"], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((r) => child.stdout.once("data", r));
  // 데몬 → sh(감시) → whisper-server
  const all = processes();
  const sh = all.filter((p) => p.parent === child.pid);
  const mine = all.filter((p) => sh.some((s) => s.pid === p.parent) && p.command.startsWith(server));
  assert.equal(mine.length, 1);
  child.kill("SIGKILL");
  for (const end = performance.now() + 5_000; processes().some((p) => p.pid === mine[0]!.pid); await sleep(20)) {
    assert.ok(performance.now() < end, "whisper-server가 남음");
  }
});
