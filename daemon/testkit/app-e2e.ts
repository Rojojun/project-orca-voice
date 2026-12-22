// 시험용 앱(scripts/build-test-app.sh)을 데몬까지 띄워 톡 눌러 말하기와 Orca 따라 켜고 끄기를 확인한다.
//   node daemon/testkit/app-e2e.ts <OrcaVoiceTest.app> tap    가짜 마이크, 음량 0
//   node daemon/testkit/app-e2e.ts <OrcaVoiceTest.app> recover  데몬이나 앱이 죽거나 멈추거나 없을 때(가짜 마이크, 음량 0)
//   node daemon/testkit/app-e2e.ts <OrcaVoiceTest.app> orca   가짜 번들 ID의 가짜 Orca. 진짜 Orca와 로그인 항목은 건드리지 않는다
// 둘을 함께 돌리지 않는다. 감시자가 번들 ID가 같은 다른 시험용 앱을 이미 켜진 앱으로 본다.
// claude, whisper, Qwen은 모두 가짜라 모델을 올리지 않는다. 띄운 프로그램은 프로세스 번호로만 끝낸다.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { ALL, fileName } from "../src/filler/phrases.ts";
import { QwenEngine } from "../src/speech/qwen.ts";
import { RATE, encodeWav } from "../src/stt/wav.ts";
import { alive } from "./daemon.ts";
import { jsonl } from "./jsonl.ts";
import { newDir } from "./stt/tools.ts";

type Line = { ev: string; at: number; [k: string]: unknown };
const [bundle, what] = process.argv.slice(2);
if (!bundle || (what !== "tap" && what !== "orca" && what !== "recover")) throw new Error("사용법: app-e2e.ts <OrcaVoiceTest.app> tap|recover|orca");
const APP = resolve(bundle);
const PROJECT = resolve(import.meta.dirname, "../..");
const BIN = join(APP, "Contents/MacOS/OrcaVoice");
const at = (p: string): string => resolve(import.meta.dirname, p);
const SPEECH = join(homedir(), "Library/Application Support/orca-voice/dev/spikes/stt/wav");

const started = new Set<number>();
process.on("exit", () => {
  for (const pid of started) if (alive(pid)) process.kill(pid, "SIGKILL");
});

async function until<T>(get: () => T | undefined | false | null, name: string, ms = 20_000): Promise<T> {
  for (const end = performance.now() + ms; ; await sleep(20)) {
    const v = get();
    if (v !== undefined && v !== false && v !== null) return v;
    if (performance.now() > end) throw new Error(`오지 않음: ${name}`);
  }
}

/** 가짜들로 채운 설정과 데이터 폴더 */
class Home {
  dir = newDir("app-e2e");
  data = join(this.dir, "data");
  config = join(this.dir, "config.json");
  whisper = join(this.dir, "whisper.json");
  qwen = join(this.dir, "qwen.json");
  constructor(hears: string, audioMs = 300) {
    writeFileSync(this.whisper, JSON.stringify({ text: hears }));
    writeFileSync(this.qwen, JSON.stringify({ audioMs }));
    const voices = join(this.dir, "voices.json");
    writeFileSync(voices, JSON.stringify({ voices: [{ id: "jackson", name: "잭슨", ref: "a.wav", text: "기준 글" }] }));
    const phrases = join(this.data, "phrases", new QwenEngine({ dir: join(this.dir, "x"), voices }).voiceKey);
    mkdirSync(phrases, { recursive: true });
    const tone = encodeWav(Int16Array.from({ length: RATE * 0.4 }, (_, i) => Math.round(Math.sin(i / 8) * 6000)));
    for (const p of ALL) writeFileSync(join(phrases, fileName(p)), tone);
    const claude = join(this.dir, "claude");
    writeFileSync(claude, `#!/bin/sh\nFAKE_CLAUDE_LOG='${join(this.dir, "claude.log")}' exec ${process.execPath} '${at("fake-claude.mjs")}' "$@"\n`);
    chmodSync(claude, 0o755);
    writeFileSync(this.config, JSON.stringify({
      hotkey: "ctrl+shift+f19", dataDir: this.data, bins: { claude, node: process.execPath },
      stt: { whisper: { server: at("fake-whisper.mjs"), model: this.whisper } },
      tts: { engine: "qwen", voice: "jackson" }, qwen: { python: at("fake-qwen.mjs"), model: this.qwen, voices, lock: join(this.dir, "tts.lock") },
    }));
  }
  log(): Line[] {
    return jsonl<Line>(join(this.data, "app-log.jsonl"));
  }
  /** 데몬과 그 자식(claude, whisper, Qwen)의 프로세스 번호 */
  children(): number[] {
    const starts = [`${this.whisper}.log`, `${this.qwen}.log`, join(this.dir, "claude.log"), join(this.dir, "claude.log.haiku")];
    return [...this.log().filter((l) => l.ev === "daemon_start").map((l) => l.pid as number), ...starts.flatMap((f) => jsonl<{ start?: number }>(f).flatMap((l) => l.start ?? []))];
  }
}

/** 0.6초 조용한 뒤 말하고, 사이마다 gap초를 쉰다. */
function mic(dir: string, files: string[], gap = 0): { path: string; speechMs: number } {
  const parts: Int16Array[] = [new Int16Array(RATE * 0.6)];
  for (const [i, f] of files.entries()) {
    const b = readFileSync(join(SPEECH, f));
    const data = b.indexOf("data", 12, "latin1") + 8;
    if (i > 0) parts.push(new Int16Array(RATE * gap));
    parts.push(Int16Array.from({ length: (b.length - data) >> 1 }, (_, k) => b.readInt16LE(data + k * 2)));
  }
  const all = new Int16Array(parts.reduce((n, p) => n + p.length, 0));
  let n = 0;
  for (const p of parts) {
    all.set(p, n);
    n += p.length;
  }
  const path = join(dir, "mic.wav");
  writeFileSync(path, encodeWav(all));
  return { path, speechMs: (all.length / RATE) * 1000 };
}

function run(home: Home, micFile: string, keys: string): ChildProcess {
  const child = spawn(BIN, ["--daemon-test", "--project", PROJECT, "--data-dir", home.data, "--fake-mic", micFile, "--simulate-keys", keys], {
    stdio: "ignore", env: { ...process.env, ORCA_VOICE_CONFIG: home.config },
  });
  started.add(child.pid!);
  return child;
}
async function finish(child: ChildProcess, home: Home): Promise<void> {
  child.kill("SIGTERM");
  await until(() => child.exitCode !== null || child.signalCode !== null, "앱 종료");
  await until(() => home.children().every((p) => !alive(p)), "자식 종료");
}
const evs = (log: Line[], ev: string): Line[] => log.filter((l) => l.ev === ev);

// ---- 톡 눌러 말하기 ----

const firstSounds: { name: string; decided: number; spoken: number }[] = [];
async function tapCase(name: string, o: { hears?: string; files?: string[]; gap?: number; audioMs?: number; keys: string; waitMs: number }, check: (log: Line[], home: Home, micMs: number) => string): Promise<boolean> {
  const home = new Home(o.hears ?? "워커들 뭐 해?", o.audioMs);
  const m = mic(home.dir, o.files ?? ["12.wav"], o.gap);
  const child = run(home, m.path, o.keys);
  try {
    await until(() => {
      if (evs(home.log(), "daemon_exit").length > 0) assert.fail(`데몬이 꺼짐: ${readFileSync(join(home.data, "daemon-stderr.log"), "utf8").slice(-300)}`);
      return evs(home.log(), "ready").length > 0;
    }, "ready");
    await sleep(o.waitMs);
    const log = home.log();
    // 톡으로 말한 발화마다 판단부터 첫 소리(맞장구나 신호음)까지
    for (const end of evs(log, "listen_end").filter((l) => !l.silent)) {
      const sound = log.find((l) => (l.ev === "play_started" || l.ev === "tick") && l.at >= end.at);
      if (sound) firstSounds.push({ name, decided: sound.at - end.at, spoken: sound.at - end.at + (end.sinceSpeechMs as number) });
    }
    console.log(`ok   ${name}: ${check(log, home, m.speechMs)}`);
    return true;
  } catch (e) {
    console.log(`FAIL ${name}: ${e instanceof Error ? e.message : String(e)}\n${home.log().slice(-12).map((l) => JSON.stringify(l)).join("\n")}`);
    return false;
  } finally {
    await finish(child, home);
  }
}

async function tap(): Promise<boolean> {
  const three = "300-390,6300-6390,12300-12390";
  const answered = (n: number) => (log: Line[]): string => {
    const u = evs(log, "utterance");
    assert.equal(u.length, n);
    assert.ok(u.every((l) => l.hands === true));
    const ends = evs(log, "listen_end");
    assert.equal(ends.length, n);
    assert.ok(evs(log, "listen").every((l) => l.on === true));
    return `말끝부터 판단까지 ${ends.map((l) => l.sinceSpeechMs).join(", ")}ms, 파일 ${u.map((l) => l.audioMs).join(", ")}ms`;
  };
  // 앞의 세 개는 첫 소리를 재므로 따로, 나머지는 셋씩 함께 돌린다.
  const batches: (() => Promise<boolean>)[][] = [
    [
      () => tapCase("맞장구를 치는 말", { keys: three, waitMs: 18_500 }, answered(3)),
      () => tapCase("신호음만 내는 말", { keys: three, waitMs: 18_500, hears: "커밋해 줘" }, answered(3)),
    ],
    [
      () => tapCase("1초 쉬고 이어 말함", { keys: "300-390", waitMs: 10_500, files: ["12.wav", "02.wav"], gap: 1 }, (log, _h, ms) => {
        const u = evs(log, "utterance");
        assert.equal(u.length, 1);
        assert.ok((u[0]!.audioMs as number) > ms - 150, `잘림: ${u[0]!.audioMs}ms, 말은 ${ms}ms까지`);
        return `녹음 ${u[0]!.audioMs}ms, 말끝 ${Math.round(ms)}ms`;
      }),
      () => tapCase("말이 없음", { keys: "300-390", waitMs: 7_000, files: [] }, (log, home) => {
        assert.deepEqual(evs(log, "listen_end").map((l) => l.silent), [true]);
        assert.deepEqual([...evs(log, "play_started"), ...evs(log, "tick"), ...evs(log, "sound")], []);
        assert.equal(jsonl<{ request?: number }>(`${home.whisper}.log`).some((l) => l.request !== undefined), false);
        assert.equal(evs(log, "hud").at(-1)!.state, "idle");
        return `${evs(log, "listen_end")[0]!.at - evs(log, "key_down")[0]!.at}ms 뒤 조용히 그만둠`;
      }),
      () => tapCase("듣는 중에 다시 톡", { keys: "300-390,2300-2390", waitMs: 5_000, files: ["01.wav"] }, (log) => {
        const u = evs(log, "utterance");
        assert.equal(u.length, 1);
        assert.equal(evs(log, "listen_end").length, 0);
        assert.ok((u[0]!.releaseToRecordedMs as number) < 400);
        assert.ok(evs(log, "play_started").length > 0);
        return `뗀 뒤 ${u[0]!.releaseToRecordedMs}ms에 녹음 끝, 첫 글자부터 ${u[0]!.audioMs}ms`;
      }),
    ],
    [
      () => tapCase("말하는 중의 톡", { keys: "300-390,6300-6390", waitMs: 9_000, hears: "길게 말해 줘", audioMs: 800 }, (log) => {
        assert.deepEqual(evs(log, "listen").map((l) => l.on), [true, false]);
        const second = evs(log, "key_down")[1]!;
        const stopped = evs(log, "play_ended").find((l) => l.outcome === "stopped");
        assert.ok(stopped && stopped.at - second.at < 100, "바로 멈추지 않음");
        assert.equal(evs(log, "play_started").filter((l) => l.at > second.at).length, 0);
        assert.equal(evs(log, "hud").at(-1)!.state, "idle");
        return `누른 뒤 ${stopped.at - second.at}ms에 멈추고 쉼`;
      }),
      () => tapCase("저절로 끝난 직후의 톡", { keys: "300-390,4450-4540", waitMs: 7_000 }, (log) => {
        assert.equal(evs(log, "late_tap").length, 1, `늦은 톡이 아님: 끝 ${evs(log, "listen_end")[0]?.at}, 누름 ${evs(log, "key_down")[1]?.at}`);
        assert.equal(evs(log, "utterance").length, 1);
        // 맞장구는 치지 않을 수 있으므로 본답이 끝까지 재생됐는지를 본다.
        assert.ok(evs(log, "play_ended").some((l) => /^t\d+-\d+(?:~|$)/.test(l.id as string) && l.outcome === "done"), "답이 취소됨");
        return `끝난 뒤 ${evs(log, "late_tap")[0]!.sinceEndMs}ms의 톡을 무시하고 답함`;
      }),
      () => tapCase("저절로 끝난 직후에 길게 눌러 말함", { keys: "300-390,4450-6900", waitMs: 10_000 }, (log) => {
        const u = evs(log, "utterance");
        assert.deepEqual(u.map((l) => l.hands === true), [true, false]);
        assert.ok((u[1]!.audioMs as number) > 2_300, `앞이 잘림: ${u[1]!.audioMs}ms`);
        return `둘째 녹음 ${u[1]!.audioMs}ms(누른 시간 2450ms)`;
      }),
    ],
    [
      () => tapCase("길게 눌러 말하기는 그대로", { keys: "300-3000", waitMs: 5_000 }, (log) => {
        const u = evs(log, "utterance");
        assert.equal(u.length, 1);
        assert.equal(u[0]!.hands, undefined);
        assert.equal(evs(log, "listen").length, 0);
        const sound = log.find((l) => (l.ev === "play_started" || l.ev === "tick") && l.at >= (u[0]!.keyUpAt as number));
        return `뗀 뒤 첫 소리 ${sound!.at - (u[0]!.keyUpAt as number)}ms`;
      }),
    ],
  ];
  let ok = true;
  for (const b of batches) ok = (await Promise.all(b.map((f) => f()))).every(Boolean) && ok;
  const col = (k: "decided" | "spoken"): string => {
    const v = firstSounds.map((s) => s[k]).sort((a, b) => a - b);
    return `중앙값 ${v[v.length >> 1]}ms, 최대 ${v.at(-1)}ms`;
  };
  console.log(`첫 소리 ${firstSounds.length}회: 판단부터 ${col("decided")} / 실제 말끝부터 ${col("spoken")}`);
  return ok;
}

// ---- 되살아나기 ----

async function recover(): Promise<boolean> {
  const played = (home: Home, id: string): Line[] => evs(home.log(), "play_ended").filter((l) => l.id === id && l.outcome === "done");
  const daemonPid = (home: Home): number => evs(home.log(), "daemon_start").at(-1)!.pid as number;
  /** 끝난 뒤 잠금과 임시 녹음이 남지 않는다. */
  const nothingLeft = (home: Home): void => {
    assert.ok(!existsSync(join(home.data, "daemon.lock")) && !existsSync(join(home.dir, "tts.lock")), "잠금이 남음");
    const tmp = join(home.data, "tmp");
    assert.deepEqual(existsSync(tmp) ? readdirSync(tmp) : [], [], "임시 파일이 남음");
  };
  const one = async (name: string, home: Home, keys: string, body: (child: ChildProcess) => Promise<string>): Promise<boolean> => {
    const child = run(home, mic(home.dir, ["12.wav"]).path, keys);
    try {
      const said = await body(child);
      await finish(child, home);
      nothingLeft(home);
      console.log(`ok   ${name}: ${said}`);
      return true;
    } catch (e) {
      console.log(`FAIL ${name}: ${e instanceof Error ? e.message : String(e)}\n${home.log().slice(-14).map((l) => JSON.stringify(l)).join("\n")}`);
      await finish(child, home).catch(() => {});
      return false;
    }
  };
  /** 데몬이 다시 뜨고, 두 안내를 끝까지 말하고, 그 뒤에 한 말에 답한다. */
  const back = async (home: Home, lost: boolean): Promise<string> => {
    const from = Date.now();
    await until(() => evs(home.log(), "daemon_back")[0], "다시 준비", 30_000);
    assert.equal(evs(home.log(), "daemon_back")[0]!.lost, lost);
    await until(() => played(home, "local:restart")[0] && played(home, "local:ready")[0], "두 안내", 15_000);
    return `${Date.now() - from}ms 안에 다시 준비되고 두 번 말로 알림`;
  };
  const ready = (home: Home): Promise<boolean> => until(() => evs(home.log(), "ready").length > 0, "ready");
  const answered = (home: Home, after: number): Promise<unknown> =>
    until(() => evs(home.log(), "play_ended").find((l) => l.at > after && /^t\d+-/.test(l.id as string) && l.outcome === "done"), "다시 뜬 뒤의 답", 20_000);

  const results = await Promise.all([
    (async () => {
      const home = new Home("워커들 뭐 해?");
      return one("쉬는 중에 데몬이 죽음", home, "16000-16090", async () => {
        await ready(home);
        await sleep(500);
        process.kill(daemonPid(home), "SIGKILL");
        const s = await back(home, false);
        await answered(home, evs(home.log(), "daemon_back")[0]!.at);
        return `${s}, 다음 말에 답함`;
      });
    })(),
    (async () => {
      const home = new Home("길게 말해 줘", 800);
      // 누름은 다시 준비된 뒤에도 되풀이되므로, 안내를 다 말할 만큼 늦게 누른다.
      return one("답하는 중에 데몬이 죽음", home, "9000-9090", async () => {
        await until(() => evs(home.log(), "play_started").some((l) => /^t\d+-/.test(l.id as string)), "답");
        process.kill(daemonPid(home), "SIGKILL");
        return back(home, true);
      });
    })(),
    (async () => {
      const home = new Home("워커들 뭐 해?");
      return one("데몬이 멈춤", home, "60000-60090", async () => {
        await ready(home);
        const [pid, at] = [daemonPid(home), Date.now()];
        process.kill(pid, "SIGSTOP");
        await until(() => evs(home.log(), "daemon_hung")[0], "멈춤을 알아챔", 25_000);
        const took = evs(home.log(), "daemon_hung")[0]!.at - at;
        const s = await back(home, false);
        assert.ok(!alive(pid));
        return `${took}ms에 알아채고 ${s}`;
      });
    })(),
    (async () => {
      const home = new Home("x");
      const c = JSON.parse(readFileSync(home.config, "utf8")) as { bins: { claude: string } };
      c.bins.claude = "/nonexistent/claude";
      writeFileSync(home.config, JSON.stringify(c));
      return one("Claude가 없어 데몬이 켜지지 않음", home, "60000-60090", async () => {
        const g = await until(() => evs(home.log(), "daemon_give_up")[0], "그만둠", 40_000);
        assert.match(g.message as string, /claude/i);
        await until(() => played(home, "local:daemon")[0], "이유를 끝까지 말함", 25_000);
        assert.equal(evs(home.log(), "daemon_start").length, 4);
        return `네 번 해 보고 이유를 말함: ${g.message as string}`;
      });
    })(),
    (async () => {
      const home = new Home("길게 말해 줘", 800);
      const child = run(home, mic(home.dir, ["12.wav"]).path, "300-390");
      const name = "답하는 중에 앱이 강제로 죽음";
      try {
        await until(() => evs(home.log(), "play_started").some((l) => /^t\d+-/.test(l.id as string)), "답");
        const t = Date.now();
        child.kill("SIGKILL");
        await until(() => home.children().every((p) => !alive(p)), "데몬과 자식의 끝", 10_000);
        nothingLeft(home);
        console.log(`ok   ${name}: ${Date.now() - t}ms 안에 데몬과 자식 ${home.children().length}개가 모두 끝나고 잠금도 풀림`);
        return true;
      } catch (e) {
        console.log(`FAIL ${name}: ${e instanceof Error ? e.message : String(e)}`);
        return false;
      }
    })(),
  ]);
  return results.every(Boolean);
}

// ---- Orca와 함께 켜고 끄기 ----

const ORCA_ID = "dev.orcavoice.test.fakeorca";

function buildFakeOrca(dir: string): string {
  const app = join(dir, "FakeOrca.app");
  mkdirSync(join(app, "Contents/MacOS"), { recursive: true });
  execFileSync("/usr/bin/swiftc", ["-target", "arm64-apple-macosx26.0", "-o", join(app, "Contents/MacOS/FakeOrca"), at("../../app/testkit/fake-orca/main.swift")]);
  const plist = join(app, "Contents/Info.plist");
  execFileSync("/usr/bin/plutil", ["-create", "xml1", plist]);
  for (const [k, v] of [["CFBundleIdentifier", ORCA_ID], ["CFBundleName", "FakeOrca"], ["CFBundleExecutable", "FakeOrca"], ["CFBundlePackageType", "APPL"]]) {
    execFileSync("/usr/bin/plutil", ["-insert", k!, "-string", v!, plist]);
  }
  execFileSync("/usr/bin/codesign", ["--force", "--sign", "-", app]);
  return realpathSync(app);
}
const pids = (path: string): number[] => {
  try {
    return execFileSync("/usr/bin/pgrep", ["-f", path], { encoding: "utf8" }).trim().split("\n").map(Number);
  } catch {
    return []; // 없으면 1로 끝난다.
  }
};
const front = (): string => execFileSync("/usr/bin/lsappinfo", ["front"], { encoding: "utf8" }).trim();

async function orca(): Promise<boolean> {
  const home = new Home("길게 말해 줘", 320);
  const m = mic(home.dir, ["12.wav"]);
  const link = join(home.dir, "link", "orca-link.json");
  mkdirSync(join(home.dir, "link"));
  const fake = buildFakeOrca(home.dir);
  const orcaBin = join(fake, "Contents/MacOS/FakeOrca");
  type State = { follow?: boolean; quitDuring?: string; autoQuit?: boolean; args?: string[]; config?: string };
  const state = (): State => JSON.parse(readFileSync(link, "utf8")) as State;
  const args = ["--daemon-test", "--project", PROJECT, "--data-dir", home.data, "--orca-id", ORCA_ID, "--link", link, "--fake-mic", m.path];
  const put = (more: State): void => writeFileSync(link, JSON.stringify({ follow: true, args, config: home.config, ...more }));
  put({});

  const watcherBin = join(APP, "Contents/Library/LoginItems/OrcaVoiceWatcher.app/Contents/MacOS/OrcaVoiceWatcher");
  const watch = (): ChildProcess => {
    const c = spawn(watcherBin, ["--orca-id", ORCA_ID, "--app", APP, "--link", link], { stdio: "ignore" });
    started.add(c.pid!);
    return c;
  };
  const orcaOn = async (): Promise<number> => {
    execFileSync("/usr/bin/open", ["-g", "-j", fake]);
    const pid = await until(() => pids(orcaBin)[0], "가짜 Orca");
    started.add(pid);
    return pid;
  };
  const orcaOff = async (pid: number): Promise<void> => {
    process.kill(pid, "SIGTERM");
    await until(() => !alive(pid), "가짜 Orca 끝");
  };
  const starts = (): Line[] => evs(home.log(), "app_start");
  const appPid = async (n: number): Promise<number> => {
    const pid = (await until(() => starts()[n - 1], `앱의 ${n}번째 실행`, 10_000)).pid as number;
    started.add(pid);
    await until(() => evs(home.log(), "ready").length === n, `${n}번째 ready`);
    for (const p of home.children()) started.add(p);
    return pid;
  };
  const gone = (pid: number): Promise<boolean> => until(() => !alive(pid) && home.children().every((p) => !alive(p)), "앱과 자식 모두 끝");
  const pass = (s: string): void => console.log(`ok   ${s}`);

  let watcher = watch();
  await sleep(1_500);
  assert.equal(starts().length, 0, "Orca가 없는데 앱을 띄움");
  const before = front();
  let t = Date.now();
  let o = await orcaOn();
  let a = await appPid(1);
  assert.equal(front(), before, "앞의 앱이 바뀜");
  assert.ok(home.children().length >= 5, `자식 ${home.children().length}개`);
  // 다른 앱과 나눠 쓰는 라이브러리를 뺀, 감시자가 실제로 차지하는 메모리
  const mem = /phys_footprint: (.+)/.exec(execFileSync("/usr/bin/footprint", ["-p", String(watcher.pid)], { encoding: "utf8" }))?.[1] ?? "모름";
  pass(`Orca를 켜면 앱이 뜬다: ${starts()[0]!.at - t}ms, 앞의 앱은 그대로. 감시자 메모리 ${mem}`);

  const second = spawn(BIN, args, { stdio: "ignore", env: { ...process.env, ORCA_VOICE_CONFIG: home.config } });
  started.add(second.pid!);
  await until(() => second.exitCode !== null, "둘째 앱의 끝", 5_000);
  assert.equal(second.exitCode, 0);
  execFileSync("/usr/bin/open", ["-g", APP]);
  await sleep(700);
  assert.deepEqual([starts().length, alive(a), pids(BIN).length], [1, true, 1]);
  pass("실행 파일을 직접 띄우거나 open으로 다시 열어도 앱은 하나다");

  await orcaOff(o);
  await sleep(1_500);
  o = await orcaOn();
  await sleep(3_500);
  assert.deepEqual([starts().length, alive(a)], [1, true], "업데이트 재시작에 앱이 꺼졌다 켜짐");
  pass("기다리는 시간(시험 3초) 안에 Orca가 돌아오면 앱은 그대로 돈다");

  t = Date.now();
  await orcaOff(o);
  await gone(a);
  assert.equal(state().autoQuit, true);
  pass(`Orca를 끄면 앱, 데몬, 모델(가짜) ${home.children().length}개가 모두 끝난다: ${Date.now() - t}ms(기다림 3초 포함)`);

  o = await orcaOn();
  a = await appPid(2);
  process.kill(a, "SIGUSR1"); // 메뉴의 "종료"
  await gone(a);
  assert.match(state().quitDuring ?? "", /^\d+@\d+$/);
  watcher.kill("SIGTERM");
  await until(() => watcher.signalCode !== null || watcher.exitCode !== null, "감시자 끝");
  watcher = watch(); // 감시자가 다시 떠도 마찬가지다.
  await sleep(2_000);
  assert.equal(starts().length, 2, "직접 끈 앱을 다시 띄움");
  await orcaOff(o);
  o = await orcaOn();
  a = await appPid(3);
  pass("직접 끄면 다시 띄우지 않고, Orca를 다시 켜면 띄운다");

  // 끝내는 사이에 Orca가 돌아온다. 데몬을 멈춰 끝내는 시간을 늘린다.
  const daemon = evs(home.log(), "daemon_start").at(-1)!.pid as number;
  process.kill(daemon, "SIGSTOP");
  await orcaOff(o);
  await until(() => evs(home.log(), "quit_with_orca").length === 2, "끝내기 시작");
  o = await orcaOn();
  assert.equal(alive(a), true, "시험이 되지 않음: 앱이 이미 끝남");
  await until(() => !alive(a), "앞의 앱 끝");
  a = await appPid(4);
  pass("끝내는 사이에 Orca가 돌아오면 다 끝난 뒤 다시 띄운다");

  // 말하는 중에 Orca가 꺼진다. 감시자가 쓸 옵션에 가짜 누름을 넣어 다시 띄운다.
  process.kill(a, "SIGTERM");
  await gone(a);
  await orcaOff(o);
  put({ args: [...args, "--simulate-keys", "200-2600"] });
  o = await orcaOn();
  a = await appPid(5);
  await until(() => evs(home.log(), "play_started").length > 2, "답");
  t = Date.now();
  await orcaOff(o);
  await gone(a);
  const log = home.log();
  const quitAt = evs(log, "quit_with_orca").at(-1)!.at;
  // 데몬이 답을 다 읽고 쉬는 상태가 된 바로 뒤에 끝낸다. 한도(3+6초)에 걸려 끊으면 안 된다.
  const plays = evs(log, "play_ended").filter((l) => l.at > t);
  const idleAt = evs(log, "hud").filter((l) => l.state === "idle").at(-1)!.at;
  assert.ok(plays.length > 5 && plays.every((l) => l.outcome === "done"), `말하는 중에 끊음: ${JSON.stringify(plays.at(-1))}`);
  assert.ok(quitAt - t > 3_300 && quitAt >= idleAt && quitAt - idleAt < 200, `끝낸 때: Orca가 꺼지고 ${quitAt - t}ms, 쉬고 ${quitAt - idleAt}ms`);
  pass(`말하는 중이면 다 말한 뒤에 끝낸다: Orca가 꺼지고 ${quitAt - t}ms, 말이 끝나고 ${quitAt - idleAt}ms 뒤`);

  put({ follow: false });
  o = await orcaOn();
  await sleep(2_000);
  assert.equal(starts().length, 5, "꺼 둔 기능이 앱을 띄움");
  await orcaOff(o);
  pass("기능을 끄면 Orca를 켜도 띄우지 않는다");
  watcher.kill("SIGTERM");
  return true;
}

const ok = await (what === "tap" ? tap() : what === "recover" ? recover() : orca());
process.exit(ok ? 0 : 1);
