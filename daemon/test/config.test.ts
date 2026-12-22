import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DEFAULTS, configPath, loadConfig, saveSpeech } from "../src/config.ts";

// 시험 폴더는 새 이름으로 만들고 지우지 않는다(평가 001-r2 "모든 단계").
const dir = mkdtempSync(join(tmpdir(), "orca-voice-config-"));
let n = 0;

function load(content?: unknown) {
  const file = join(dir, `c${++n}`, "config.json");
  if (content !== undefined) {
    loadConfig({ env: { ORCA_VOICE_CONFIG: file }, home: "/home/u", log: () => {} }); // 폴더를 만든다.
    writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
  }
  const log: string[] = [];
  const config = loadConfig({ env: { ORCA_VOICE_CONFIG: file }, home: "/home/u", projectRoot: "/proj", log: (l) => log.push(l) });
  return { config, log, file };
}

test("설정이 없으면 기본값으로 만들고, 기본값은 설계의 표와 같다", () => {
  const { config, log, file } = load();
  assert.deepEqual(log, []);
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), DEFAULTS); // 파일에는 ~와 vendor/가 그대로 있다.
  assert.equal(config.hotkey, "ctrl+shift+space");
  assert.deepEqual([config.maxRecordMs, config.tapMs], [60000, 300]);
  assert.deepEqual(config.bins, {
    orca: "/Applications/Orca.app/Contents/Resources/bin/orca",
    claude: "/home/u/.local/bin/claude",
    node: "/opt/homebrew/bin/node",
    git: "/usr/bin/git",
    gh: "/opt/homebrew/bin/gh",
    curl: "/usr/bin/curl",
  });
  assert.equal(config.stt.engine, "whisper");
  assert.deepEqual(config.stt.whisper, {
    server: "/proj/vendor/whisper.cpp/build/bin/whisper-server",
    model: "/proj/vendor/models/ggml-large-v3-turbo-q5_0.bin",
    idleUnloadMs: 1800000,
  });
  assert.equal(config.stt.silencePeakRms, 0.01);
  assert.ok(["git stash", "Opus", "Sonnet", "Haiku", "워커 세 개"].every((t) => config.stt.terms.includes(t)));
  assert.deepEqual(config.tts, { engine: "qwen", voice: "jackson" });
  assert.equal(config.qwen.lock, "/home/u/Library/Application Support/orca-voice/dev/tts.lock");
  assert.deepEqual(config.brain, { model: "claude-opus-5-6", effort: "medium" });
  assert.deepEqual(config.filler, { enabled: true, model: "claude-haiku-5-5", effort: "low" });
  assert.deepEqual(config.worker, { model: "claude-opus-5-6", effort: "medium", allowedDomains: ["registry.npmjs.org"] });
  assert.deepEqual(config.approval, { answerMs: 20000, graceMs: 3000, judgeMs: 5000, execMs: 120000 });
  assert.equal(config.dataDir, "/home/u/Library/Application Support/orca-voice");
  assert.deepEqual(load(DEFAULTS).config, config); // 만든 파일을 다시 읽어도 같다.
});

test("일부만 적은 설정은 나머지를 기본값으로 채운다", () => {
  const { config, log } = load({ tapMs: 250, bins: { orca: "~/fake/orca", git: "vendor/git" }, stt: { terms: [] } });
  assert.deepEqual(log, []);
  assert.equal(config.tapMs, 250);
  assert.equal(config.bins.orca, "/home/u/fake/orca");
  assert.equal(config.bins.git, "/proj/vendor/git");
  assert.equal(config.bins.gh, "/opt/homebrew/bin/gh");
  assert.deepEqual(config.stt.terms, []);
});

test("형식이 틀리면 그 키만 기본값을 쓰고 기록한다", () => {
  const { config, log } = load({
    hotkey: 3, tapMs: "300", maxRecordMs: 5000, bins: { orca: "orca", gh: "/x/gh" }, brain: "opus",
    stt: { engine: "cloud", silencePeakRms: 2, terms: ["a", 1] }, filler: { enabled: "true" },
    approval: { graceMs: -1, judgeMs: 1e12, answerMs: null, execMs: 7 },
  });
  const wrong = ["hotkey", "tapMs", "bins.orca", "brain", "stt.engine", "stt.silencePeakRms", "stt.terms", "filler.enabled", "approval.graceMs", "approval.judgeMs", "approval.answerMs"];
  assert.equal(log.length, wrong.length, log.join("\n"));
  for (const k of wrong) assert.ok(log.some((l) => l.includes(`설정 ${k}의`)), k);
  const base = load().config;
  assert.deepEqual(config, {
    ...base, maxRecordMs: 5000, bins: { ...base.bins, gh: "/x/gh" }, approval: { ...base.approval, execMs: 7 },
  });
});

test("등록되지 않은 엔진 이름은 기록하고 기본 엔진을 쓴다", () => {
  for (const engine of ["오타", 3, "toString"]) {
    const { config, log } = load({ tts: { engine, voice: "Yuna" } });
    assert.deepEqual(config.tts, { engine: "system", voice: "Yuna" });
    assert.equal(log.length, 1);
    assert.match(log[0]!, /tts\.engine/);
  }
});

test("앞 버전의 기본 목소리가 그대로면 잭슨으로 보고, 일부러 고른 것은 지킨다. 파일은 고치지 않는다", () => {
  for (const [given, want] of [
    [{ engine: "system", voice: "auto" }, { engine: "qwen", voice: "jackson" }],
    [{ engine: "system" }, { engine: "system", voice: "auto" }],
    [{ engine: "system", voice: "Yuna" }, { engine: "system", voice: "Yuna" }],
    [{ engine: "qwen" }, { engine: "qwen", voice: "jackson" }],
    [{ voice: "calm_f" }, { engine: "qwen", voice: "calm_f" }],
    [{ engine: "오타" }, { engine: "system", voice: "auto" }],
  ] as const) {
    const { config, file } = load({ tts: given });
    assert.deepEqual(config.tts, want, JSON.stringify(given));
    assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { tts: given });
  }
});

test("고른 목소리를 적을 때, 앞 버전의 기본값이면 엔진도 함께 적는다", () => {
  const { file } = load({ tts: { engine: "system", voice: "auto" }, tapMs: 200 });
  saveSpeech(file, { voice: "calm_f" });
  assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { tts: { engine: "qwen", voice: "calm_f" }, tapMs: 200 });
});

test("모르는 키는 기록하고 무시한다", () => {
  const { config, log } = load({ hotkeys: "x", stt: { whisper: { threads: 4 } }, tapMs: 200 });
  assert.deepEqual(log, ["모르는 설정 키를 무시합니다: hotkeys", "모르는 설정 키를 무시합니다: stt.whisper.threads"]);
  assert.deepEqual(config, { ...load().config, tapMs: 200 });
});

test("JSON이 깨졌거나 객체가 아니면 기본값을 쓰고 파일을 덮어쓰지 않는다", () => {
  for (const raw of ["{ tapMs: 1", "[]", "null"]) {
    const { config, log, file } = load(raw);
    assert.equal(log.length, 1);
    assert.deepEqual(config, load().config);
    assert.equal(readFileSync(file, "utf8"), raw);
  }
});

test("ORCA_VOICE_CONFIG가 없으면 홈의 기본 위치를 쓴다", () => {
  const home = join(dir, "home");
  const file = join(home, "Library/Application Support/orca-voice/config.json");
  assert.equal(configPath({}, home), file);
  loadConfig({ env: {}, home, log: assert.fail });
  assert.ok(existsSync(file));
});
