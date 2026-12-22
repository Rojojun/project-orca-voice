// 데몬(main.ts)을 실제 프로세스로 띄우고 설계 2절대로 움직이는 가짜 앱을 붙인다. claude와 whisper-server는 가짜다.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import type { Metric } from "../src/journal.ts";
import { LineReader } from "../src/protocol.ts";
import type { AppMessage, DaemonMessage } from "../src/protocol.ts";
import { RATE, encodeWav } from "../src/stt/wav.ts";
import { FAKE_ORCA, FakeOrca } from "./orca.ts";
import type { Replies } from "./orca.ts";
import { jsonl, replaceFile } from "./jsonl.ts";
import { newDir } from "./stt/tools.ts";

const at = (path: string): string => resolve(import.meta.dirname, path);

export type RigOptions = {
  dir?: string;
  config?: Record<string, unknown>;
  env?: Record<string, string>;
  /** Apple 인식기의 답. 없거나 null이면 실패로 답하고, undefined를 돌려주면 답하지 않는다. */
  apple?: () => string | null | undefined;
  /** 한 문장을 재생하는 시간 */
  playMs?: number;
  /** WAV를 실제 길이만큼 재생한다(24kHz 16비트 모노). */
  realTime?: boolean;
  /** 가짜 orca의 답 */
  orca?: Replies;
  /** play_audio의 more를 아는 앱처럼 움직인다. */
  more?: boolean;
  /** 빠르기를 바꿀 수 있는 앱처럼 알린다. */
  rate?: boolean;
  /** "heard" 신호음을 아는 앱처럼 알린다. */
  heard?: boolean;
};

export class DaemonRig {
  dir: string;
  child: ChildProcess;
  orca: FakeOrca;
  sent: DaemonMessage[] = [];
  /** 끝까지 재생한 문장 */
  heard: string[] = [];
  problems: string[] = [];
  playMs: number;
  #o: RigOptions;
  #playing: { id: string; timer: NodeJS.Timeout; open?: boolean; endsAt?: number } | null = null;
  #dropped = "";
  #recording = false;
  #wavs = 0;

  constructor(t: TestContext, options: RigOptions = {}) {
    this.#o = options;
    this.playMs = options.playMs ?? 5;
    this.dir = options.dir ?? newDir("daemon");
    this.orca = new FakeOrca(this.dir, options.orca);
    if (!existsSync(this.model)) this.hears("안녕");
    const config = {
      dataDir: join(this.dir, "data"),
      bins: { claude: at("fake-claude.mjs"), orca: FAKE_ORCA },
      tts: { engine: "system" }, // 기본값은 진짜 모델을 올린다.
      ...options.config,
      qwen: { python: "/nonexistent/python", lock: join(this.dir, "tts.lock"), ...(options.config?.qwen as object) },
      stt: { whisper: { server: at("fake-whisper.mjs"), model: this.model, ...(options.config?.stt as object) } },
    };
    writeFileSync(join(this.dir, "config.json"), JSON.stringify(config));
    this.child = spawn(process.execPath, [at("../src/main.ts")], {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ORCA_VOICE_CONFIG: join(this.dir, "config.json"), FAKE_CLAUDE_LOG: join(this.dir, "claude.log"), ...this.orca.env, ...options.env },
    });
    t.after(() => this.child.kill("SIGKILL"));
    this.child.stdin!.on("error", () => {});
    this.child.stderr!.setEncoding("utf8").on("data", (s: string) => (this.stderr += s));
    const reader = new LineReader();
    this.child.stdout!.setEncoding("utf8").on("data", (s: string) => {
      for (const l of reader.push(s)) this.#receive(JSON.parse(l) as DaemonMessage); // 메시지가 아닌 것이 섞이면 여기서 드러난다.
    });
  }

  stderr = "";
  get model(): string {
    return join(this.dir, "whisper.json");
  }
  get data(): string {
    return join(this.dir, "data");
  }

  /** 다음에 받아 적힐 말 */
  hears(text: string, more: Record<string, unknown> = {}): this {
    replaceFile(this.model, JSON.stringify({ text, ...more }));
    return this;
  }

  // ---- 앱 ----

  send(m: AppMessage | Record<string, unknown>): void {
    if (this.child.stdin!.writable) this.child.stdin!.write(JSON.stringify(m) + "\n");
  }
  #receive(m: DaemonMessage): void {
    this.sent.push(m);
    if (m.t === "play_audio" && (m.more !== undefined || m.id === this.#dropped)) return this.#join(m.id, m.wav, m.more === true);
    if (m.t === "play" || m.t === "play_audio") {
      const heard = m.t === "play" ? m.text : m.wav;
      if (m.t === "play_audio" && !existsSync(m.wav)) this.problems.push(`없는 파일: ${m.wav}`);
      if (this.#playing) this.problems.push(`겹침: ${heard}`);
      if (this.#recording) {
        this.send({ t: "play_ended", id: m.id, at: Date.now(), outcome: "stopped" });
        return;
      }
      this.send({ t: "play_started", id: m.id, at: Date.now() });
      const timer = setTimeout(() => {
        this.#playing = null;
        this.heard.push(heard);
        this.send({ t: "play_ended", id: m.id, at: Date.now(), outcome: "done" });
      }, this.#length(m.t === "play" ? "" : m.wav));
      this.#playing = { id: m.id, timer };
    } else if (m.t === "stop") {
      this.#stop();
    } else if (m.t === "apple_stt") {
      const text = this.#o.apple ? this.#o.apple() : null;
      if (text === undefined) return;
      this.send(text === null ? { t: "apple_stt", reqId: m.reqId, ok: false, error: "없음" } : { t: "apple_stt", reqId: m.reqId, ok: true, text });
    }
  }
  #length(wav: string): number {
    return this.#o.realTime && wav !== "" && existsSync(wav) ? (statSync(wav).size - 44) / 48 : this.playMs;
  }
  /** 앱의 Player.play(more:)와 같은 규칙: 틈 없이 잇고, 끝을 한 번만 알리고, 멈춘 뒤의 나머지는 버린다. */
  #join(id: string, wav: string, more: boolean): void {
    if (this.#o.more !== true) this.problems.push("more를 모르는 앱에 보냄");
    if (id === this.#dropped) return;
    if (wav !== "" && !existsSync(wav)) this.problems.push(`없는 파일: ${wav}`);
    if (this.#recording) {
      this.#dropped = id;
      return this.send({ t: "play_ended", id, at: Date.now(), outcome: "stopped" });
    }
    let p = this.#playing;
    if (p && p.id !== id) this.problems.push(`겹침: ${wav}`);
    if (!p) {
      p = this.#playing = { id, timer: setTimeout(() => {}, 0), endsAt: Date.now() };
      this.send({ t: "play_started", id, at: Date.now() });
    }
    p.open = more;
    p.endsAt = Math.max(p.endsAt!, Date.now()) + (wav === "" ? 0 : this.#length(wav));
    if (wav !== "") this.heard.push(wav);
    clearTimeout(p.timer);
    if (more) return;
    p.timer = setTimeout(() => {
      this.#playing = null;
      this.send({ t: "play_ended", id, at: Date.now(), outcome: "done" });
    }, p.endsAt - Date.now());
  }
  #stop(): void {
    if (!this.#playing) return;
    if (this.#playing.open) this.#dropped = this.#playing.id;
    clearTimeout(this.#playing.timer);
    this.send({ t: "play_ended", id: this.#playing.id, at: Date.now(), outcome: "stopped" });
    this.#playing = null;
  }
  press(): void {
    this.#recording = true;
    this.send({ t: "key", down: true, at: Date.now() });
    this.#stop();
  }
  /** 마이크 권한이 없을 때의 누름과 뗌. 녹음이 없으므로 recorded를 보내지 않는다. */
  pressDenied(): void {
    this.send({ t: "key", down: true, at: Date.now() });
    this.#stop();
    this.send({ t: "mic", status: "denied" });
    this.send({ t: "key", down: false, at: Date.now() });
  }
  /** 녹음 파일의 경로를 돌려준다. */
  release(ms = 1_000): string {
    const wav = join(this.dir, `rec-${++this.#wavs}.wav`);
    // 크기가 오르내려 말처럼 보이는 1초
    const samples = Int16Array.from({ length: RATE }, (_, i) => Math.round(Math.sin(i / 8) * 8000 * Math.max(0, Math.sin(i / 1500))));
    writeFileSync(wav, encodeWav(samples));
    this.#recording = false;
    this.send({ t: "key", down: false, at: Date.now() });
    this.send({ t: "recorded", wav, ms, peakRms: 0.2 });
    return wav;
  }

  // ---- 살펴보기 ----

  async start(): Promise<this> {
    this.send({ t: "hello", proto: 1, appVersion: "시험", mic: "granted", ...(this.#o.more ? { more: true } : {}), ...(this.#o.rate ? { rate: true } : {}), ...(this.#o.heard ? { heard: true } : {}) });
    await this.until(() => this.of("ready").length > 0, "ready");
    return this;
  }
  /** 말하고, 답을 끝까지 듣는다. */
  async talk(text: string): Promise<string[]> {
    this.hears(text);
    const [before, from] = [this.heard.length, this.sent.length];
    this.press();
    this.release();
    await this.until(() => this.idleSince(from), `"${text}"의 답`);
    return this.heard.slice(before);
  }
  idleSince(from: number): boolean {
    return this.sent.slice(from).some((m) => m.t === "hud" && m.state === "idle");
  }
  of<T extends DaemonMessage["t"]>(t: T): Extract<DaemonMessage, { t: T }>[] {
    return this.sent.filter((m): m is Extract<DaemonMessage, { t: T }> => m.t === t);
  }
  huds(): string[] {
    return this.of("hud").map((m) => (m.text === undefined ? m.state : `${m.state}: ${m.text}`));
  }
  #lines<T>(file: string): T[] {
    return jsonl<T>(file);
  }
  /** Claude가 받은 메시지 */
  users(): string[] {
    return this.#lines<{ user?: string }>(join(this.dir, "claude.log")).flatMap((l) => l.user ?? []);
  }
  /** Claude가 받은 데몬 도구의 결과 */
  tools(): { tool: string; isError: boolean; text: string }[] {
    return this.#lines<{ tool?: string; isError: boolean; text: string }>(join(this.dir, "claude.log")).filter((l): l is { tool: string; isError: boolean; text: string } => l.tool !== undefined);
  }
  /** Claude가 중단 요청을 받았을 때 처리하던 메시지. 쉬던 중이면 null */
  interrupts(): (string | null)[] {
    return this.#lines<{ interrupt?: string | null }>(join(this.dir, "claude.log")).flatMap((l) => (l.interrupt === undefined ? [] : [l.interrupt]));
  }
  claudePids(): number[] {
    return this.#lines<{ start?: number }>(join(this.dir, "claude.log")).flatMap((l) => l.start ?? []);
  }
  whisper(): { start?: number; request?: number; bytes?: number }[] {
    return this.#lines(`${this.model}.log`);
  }
  metrics(): Metric[] {
    return this.#lines(join(this.data, "metrics.jsonl"));
  }
  async until(ok: () => boolean, what: string, ms = 15_000): Promise<void> {
    for (const end = performance.now() + ms; !ok(); await sleep(5)) {
      assert.ok(performance.now() < end, `오지 않음: ${what}\n${JSON.stringify(this.sent.slice(-15))}\n${this.stderr}`);
    }
  }
  /** 끝날 때까지 기다려 종료 코드를 돌려준다. */
  async exited(): Promise<number | null> {
    await this.until(() => this.child.exitCode !== null || this.child.signalCode !== null, "종료");
    return this.child.exitCode;
  }
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}
