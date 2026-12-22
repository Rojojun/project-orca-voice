// Qwen3-TTS 엔진. 상주하는 Python 프로세스(qwen_worker.py)에 글을 주고 WAV를 받는다.
// 통신은 표준 입출력뿐이고 포트를 열지 않는다. 데몬이 어떻게 죽든 표준 입력이 닫히면 프로세스도 끝난다.
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, readFileSync, readdirSync, unlink, unlinkSync } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { LineReader } from "../protocol.ts";
import { ModelLock } from "./model-lock.ts";
import { spoken } from "./qwen_text.ts";
import type { FileTtsEngine, TtsResult } from "./types.ts";

/** voices.json의 한 줄. ref는 그 파일이 있는 폴더의 WAV다. */
export type Voice = { id: string; name: string; ref: string; text: string };

const WAV = /^qwen-\d+-\d+-\d+\.wav$/;

export type QwenOptions = {
  /** 설정의 tts.voice. "auto"나 목록에 없는 이름이면 목록의 첫 목소리 */
  voice?: string;
  /** 고를 수 있는 목소리와 기준 음성의 목록(voices.json) */
  voices?: string;
  /** 임시 WAV를 두는 폴더 */
  dir: string;
  /** mlx-audio가 설치된 Python과 Base 모델 폴더. 읽기만 한다. */
  python?: string;
  model?: string;
  worker?: string;
  /** 모델을 쓰는 프로그램들이 함께 지키는 잠금. 비우면 잠그지 않는다. */
  lock?: string;
  /** 잠금을 이만큼 기다려도 얻지 못하면 시스템 음성이 읽는다. 차례는 뒤에서 계속 기다린다. */
  lockWaitMs?: number;
  loadMs?: number;
  /** 문장이 적재를 기다리는 한도. 넘기면 그 문장은 시스템 음성이 읽고 적재는 계속한다. */
  loadWaitMs?: number;
  /** 첫 조각을 기다리는 시간. 넘기면 그 문장은 시스템 음성이 읽는다. */
  stallMs?: number;
  /** 그만 만들라고 한 뒤 이만큼 답이 없으면 멈춘 것으로 보고 프로세스를 바꾼다. */
  hungMs?: number;
  /** 이만큼 쓰지 않으면 내려서 메모리를 돌려준다. 누를 때 다시 올린다. */
  idleUnloadMs?: number;
  /** 죽은 뒤 다시 띄우기까지. 60초 안에 세 번 죽으면 그만둔다. */
  restartMs?: number;
  /** 되풀이해 죽어 그만둔 뒤 이만큼 지나면, 다음에 누를 때 다시 해 본다. */
  giveUpMs?: number;
  /** 되풀이해 죽어 시스템 음성으로 바꿨다. */
  onDown?: () => void;
  log?: (line: string) => void;
  onStat?: (s: { ms: number; firstMs: number; onsetMs: number; chars: number; speed: number; memMb: number }) => void;
  now?: () => number;
};

type Job = {
  id: number;
  text: string;
  /** 다음에 채울 조각. 끝났으면 null */
  tail: PromiseWithResolvers<TtsResult | null> | null;
  at: number;
  firstMs?: number;
};

type Worker = {
  child: ChildProcess; ready: Promise<void>; isReady: boolean; startedAt: number; exited: Promise<void>; jobs: Job[]; timer?: NodeJS.Timeout;
  /** 처음 쓰는 목소리를 데우기 시작한 때. 데우는 동안에는 첫 조각의 한도를 세지 않는다. */
  warmingAt: number | null;
};

type Reply =
  | { t: "ready"; ms: number; mem: [number, number] }
  | { t: "fatal"; message: string }
  /** 처음 쓰는 목소리를 데우기 시작했고, 끝났다. */
  | { t: "warming" }
  | { t: "warmed"; ms: number }
  | { t: "part"; id: number; wav: string }
  /** ms 동안 audioMs의 소리를 만들었다. onsetMs는 첫 말소리가 만들어진 때 */
  | { t: "done"; id: number; ms: number; audioMs: number; onsetMs: number; mem: [number, number] }
  | { t: "cancelled"; id: number }
  | { t: "error"; id: number; message: string };

/** 만드는 속도(재생 시간의 몇 배). 이보다 느리면 조각 사이가 비므로 문장을 다 만든 뒤 재생한다. */
const SPLIT_SPEED = 1.1;
const COMFORT_SPEED = 1.6;
/** 이미 들려주기 시작한 문장은 이만큼만 기다린다. */
const NEXT_PART_MS = 3_000;
/** 이보다 느리면 기다리기 어렵다. 잠시 시스템 음성에 맡기고, 뒤에 한 문장으로 다시 재 본다. */
const TOO_SLOW = 0.6;
const SLOW_REST_MS = 30_000;
const LOCK_POLL_MS = 200;

export class QwenEngine implements FileTtsEngine {
  readonly id = "qwen";
  readonly kind = "file";
  /** 고를 수 있는 목소리. 목록을 읽지 못하면 비어 있고, 적재도 실패해 시스템 음성이 읽는다. */
  readonly voices: Voice[] = [];
  #voice = "";
  #o: Required<QwenOptions>;
  #worker: Worker | null = null;
  #lock: ModelLock | null;
  /** 다른 프로그램이 모델을 쓰고 있어 기다리기 시작한 때 */
  #blockedAt: number | null = null;
  #poll: NodeJS.Timeout | undefined;
  /** 죽었다가 다시 준비될 때까지 true. 그동안의 문장은 기다리지 않고 바로 실패로 알려 시스템 음성이 읽게 한다. */
  #degraded = false;
  #deaths: number[] = [];
  /** 되풀이해 죽어 그만둔 때 */
  #gaveUpAt: number | null = null;
  #retry: NodeJS.Timeout | undefined;
  #idle: NodeJS.Timeout | undefined;
  #seq = 0;
  /** 최근 문장들의 만드는 속도 */
  #speed = 2;
  /** 재생하는 빠르기. 빠르게 틀수록 만드는 여유가 줄어든다. */
  rate = 1;
  #restUntil = 0;
  #disposed = false;

  constructor(options: QwenOptions) {
    this.#o = {
      voice: "auto",
      python: "",
      model: "",
      voices: "",
      worker: resolve(import.meta.dirname, "qwen_worker.py"),
      lock: "",
      lockWaitMs: 700,
      loadMs: 40_000,
      loadWaitMs: 8_000,
      stallMs: 3_000,
      hungMs: 2_000,
      idleUnloadMs: 600_000,
      restartMs: 1_000,
      giveUpMs: 60_000,
      onDown: () => {},
      log: () => {},
      onStat: () => {},
      now: () => performance.now(),
      ...options,
    };
    this.#lock = this.#o.lock === "" ? null : new ModelLock(this.#o.lock);
    try {
      const list = (JSON.parse(readFileSync(this.#o.voices, "utf8")) as { voices: Voice[] }).voices;
      this.voices = list.filter((v) => /^[\w-]+$/.test(v.id) && [v.name, v.ref, v.text].every((x) => typeof x === "string" && x !== ""));
    } catch (e) {
      this.#o.log(`목소리 목록을 읽지 못함: ${String(e)}`);
    }
    this.#voice = this.voices[0]?.id ?? "";
    if (this.#o.voice !== "auto" && !this.setVoice(this.#o.voice)) this.#o.log(`없는 목소리라 ${this.#voice}를 씁니다: ${this.#o.voice}`);
    mkdirSync(this.#o.dir, { recursive: true, mode: 0o700 });
    this.#sweep(); // 앞 데몬이 강제로 죽으며 남긴 것
  }

  /** 만들어 둔 소리를 모두 지운다. 이 폴더는 이 엔진만 쓴다. */
  #sweep(): void {
    for (const f of readdirSync(this.#o.dir)) if (WAV.test(f)) unlinkSync(join(this.#o.dir, f));
  }

  /** 모델을 올리고 데운다. 이미 떠 있으면 바로 끝난다. */
  async prepare(): Promise<void> {
    if (this.#degraded && this.#worker === null) {
      if (this.#gaveUpAt !== null && !this.#disposed && performance.now() - this.#gaveUpAt >= this.#o.giveUpMs) {
        // 잠깐의 메모리 부족이었을 수 있다. 뒤에서 한 번 더 띄워 보고, 준비되면 잭슨의 목소리로 돌아온다.
        this.#gaveUpAt = null;
        this.#deaths = [];
        this.#acquire();
      }
      throw new Error("합성 프로세스가 꺼져 있음");
    }
    this.#touch();
    const worker = this.#acquire();
    if (!worker) throw new Error("다른 프로그램이 합성 모델을 쓰고 있음");
    await worker.ready;
  }

  async synthesize(raw: string, signal: AbortSignal, stream = false): Promise<TtsResult> {
    if (signal.aborted) return { ok: false, reason: "aborted" };
    if (this.#disposed || this.#degraded) return { ok: false, reason: "engine_error", detail: "합성 프로세스가 준비되지 않음" };
    this.#touch();
    if (this.#o.now() < this.#restUntil) return { ok: false, reason: "timeout", detail: `합성이 재생보다 느림(${this.#speed.toFixed(2)}배)` };
    const text = spoken(raw);
    if (text === "") return { ok: false, reason: "engine_error", detail: "읽을 글자가 없음" };
    let worker = this.#acquire();
    while (!worker) {
      if (performance.now() - (this.#blockedAt ?? 0) >= this.#o.lockWaitMs) return { ok: false, reason: "timeout", detail: "다른 프로그램이 합성 모델을 쓰는 중" };
      await sleep(50);
      if (signal.aborted) return { ok: false, reason: "aborted" };
      if (this.#disposed || this.#degraded) return { ok: false, reason: "engine_error", detail: "합성 프로세스가 준비되지 않음" };
      worker = this.#acquire();
    }
    return this.#say(worker, text, signal, stream);
  }

  async #say(worker: Worker, text: string, signal: AbortSignal, stream: boolean): Promise<TtsResult> {
    const tail = Promise.withResolvers<TtsResult | null>();
    const job: Job = { id: ++this.#seq, text, tail, at: performance.now() };
    const abort = (): void => {
      if (job.tail === null) return;
      finish(job, { ok: false, reason: "aborted" });
      this.#send(worker, { t: "cancel", id: job.id }); // 취소했다는 답이 올 때까지 목록에 남긴다.
    };
    signal.addEventListener("abort", abort, { once: true });
    worker.jobs.push(job);
    if (worker.jobs.length === 1) this.#watch(worker);
    // 한 글자에 0.2초쯤 걸린다. 그 두 배를 넘기면 멈추지 않는 비정상 출력으로 본다.
    this.#send(worker, {
      t: "say", id: job.id, text, voice: this.#voice, dir: this.#o.dir, max: 30 + Math.ceil(text.length * 5), min: Math.floor(text.length * 0.6),
      whole: this.#speed / this.rate < SPLIT_SPEED,
      // 만드는 속도가 빠듯하면 더 모은 뒤 시작한다.
      ...(stream ? { lead: Math.round((this.#speed / this.rate < COMFORT_SPEED ? 600 : 240) * this.rate) } : {}),
    });
    if (!worker.isReady) {
      const late = setTimeout(() => {
        if (worker.isReady || job.tail === null) return;
        finish(job, { ok: false, reason: "timeout", detail: "합성 모델을 아직 올리는 중" });
        this.#send(worker, { t: "cancel", id: job.id });
      }, Math.max(0, worker.startedAt + this.#o.loadWaitMs - performance.now()));
      void tail.promise.then(() => clearTimeout(late));
    }
    return (await tail.promise) ?? { ok: false, reason: "engine_error", detail: "소리가 없음" };
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    clearTimeout(this.#retry);
    clearTimeout(this.#idle);
    clearInterval(this.#poll);
    const w = this.#worker;
    if (w) {
      this.#stop(w, { ok: false, reason: "aborted" });
      await w.exited;
    }
    this.#sweep(); // 다 읽지 못하고 끝날 때 남는 것. 앱은 받은 소리를 이미 메모리에 올렸다.
  }

  /** 지금 떠 있는 프로세스 번호(시험과 측정용) */
  get pid(): number | undefined {
    return this.#worker?.child.pid;
  }

  get voice(): string {
    return this.#voice;
  }

  /** 다음에 만드는 문장부터 쓴다. 모델은 그대로 둔다. */
  setVoice(id: string): boolean {
    if (!this.voices.some((v) => v.id === id)) return false;
    this.#voice = id;
    if (this.#worker) this.#send(this.#worker, { t: "voice", id });
    return true;
  }

  /** 저장한 맞장구의 폴더 이름. 같은 이름이라도 기준 음성이 바뀌면 달라진다. */
  get voiceKey(): string {
    const v = this.voices.find((x) => x.id === this.#voice);
    if (!v) return "none";
    const h = createHash("sha256").update(v.text);
    try {
      h.update(readFileSync(join(dirname(this.#o.voices), v.ref)));
    } catch {
      // 기준 음성이 없으면 적재가 실패한다. 이름만으로 구별한다.
    }
    return `${v.id}-${h.digest("hex").slice(0, 8)}`;
  }

  // ---- 프로세스 ----

  #touch(): void {
    clearTimeout(this.#idle);
    this.#idle = setTimeout(() => {
      const w = this.#worker;
      if (!w) return this.#stopWaiting();
      if (w.jobs.length > 0 || !w.isReady) return this.#touch();
      this.#o.log("오래 쓰지 않아 합성 모델을 내립니다");
      this.#stop(w, { ok: false, reason: "aborted" });
    }, this.#o.idleUnloadMs);
    this.#idle.unref();
  }

  /** 떠 있는 프로세스. 없으면 띄운다. 다른 프로그램이 모델을 쓰고 있으면 null이고, 차례가 오면 뒤에서 띄운다. */
  #acquire(): Worker | null {
    if (this.#worker) return this.#worker;
    let mine = true;
    try {
      mine = this.#lock?.take() ?? true;
    } catch (e) {
      mine = false;
      if (this.#blockedAt === null) this.#o.log(`합성 모델의 잠금을 만들지 못함: ${String(e)}`);
    }
    if (mine) {
      this.#stopWaiting();
      return (this.#worker = this.#spawn());
    }
    if (this.#blockedAt === null) {
      this.#blockedAt = performance.now();
      this.#o.log("다른 프로그램이 합성 모델을 쓰고 있어 차례를 기다립니다. 그동안은 시스템 음성으로 읽습니다.");
      this.#poll = setInterval(() => void this.#acquire(), LOCK_POLL_MS);
      this.#poll.unref();
    }
    return null;
  }

  #stopWaiting(): void {
    clearInterval(this.#poll);
    this.#blockedAt = null;
  }

  #spawn(): Worker {
    const { python, worker: script, model, voices, log } = this.#o;
    // -I: 사용자 환경의 모듈을 섞지 않는다. -B: 빌려 쓰는 venv에 파일을 쓰지 않는다.
    const child = spawn(python, ["-I", "-B", script, model, voices, this.#voice], { stdio: ["pipe", "pipe", "pipe"] });
    if (child.pid !== undefined) this.#lock?.give(child.pid);
    const ready = Promise.withResolvers<void>();
    const exited = Promise.withResolvers<void>();
    ready.promise.catch(() => {}); // 기다리는 쪽이 없어도 데몬이 죽지 않는다.
    const w: Worker = { child, ready: ready.promise, isReady: false, startedAt: performance.now(), exited: exited.promise, jobs: [], warmingAt: null };
    let why = "";
    const load = setTimeout(() => {
      why = `${this.#o.loadMs}ms 안에 준비되지 않음`;
      this.#fail(w, why);
    }, this.#o.loadMs);
    const gone = (reason: string): void => {
      clearTimeout(load);
      this.#lock?.release(); // 메모리가 돌아온 뒤에 푼다.
      ready.reject(new Error(why || reason));
      exited.resolve();
      if (this.#worker === w) this.#died(w, why || reason);
    };
    child.on("exit", (code, signal) => gone(`합성 프로세스가 끝남: ${code ?? signal}`));
    child.on("error", (e) => gone(e.message));
    child.stdin!.on("error", () => {});
    child.stderr!.setEncoding("utf8").on("data", (s: string) => {
      for (const l of s.split("\n")) if (/비정상|Error|error/.test(l)) log(`qwen: ${l.trim().slice(0, 300)}`);
    });
    const reader = new LineReader();
    child.stdout!.setEncoding("utf8").on("data", (s: string) => {
      for (const line of reader.push(s)) {
        const m = parse(line);
        if (!m) log(`qwen: 모르는 답: ${line.slice(0, 200)}`);
        else if (m.t === "fatal") why = m.message;
        else if (m.t === "ready") {
          clearTimeout(load);
          log(`Qwen 준비됨: ${m.ms}ms, 메모리 ${m.mem[0]}MB(최대 ${m.mem[1]}MB)`);
          w.isReady = true;
          this.#degraded = false;
          this.#gaveUpAt = null;
          this.#restUntil = 0;
          ready.resolve();
          this.#watch(w);
        } else this.#reply(w, m);
      }
    });
    return w;
  }

  #send(w: Worker, m: object): void {
    if (w.child.stdin!.writable) w.child.stdin!.write(JSON.stringify(m) + "\n");
  }

  /** 우리가 끝내는 것이다. 다시 띄우지 않는다. */
  #stop(w: Worker, result: TtsResult): void {
    clearTimeout(w.timer);
    if (this.#worker === w) this.#worker = null;
    w.child.stdin!.destroy();
    w.child.kill("SIGKILL");
    for (const job of w.jobs.splice(0)) finish(job, result);
  }

  #fail(w: Worker, why: string, reason: "engine_error" | "timeout" = "engine_error"): void {
    if (this.#worker !== w) return;
    this.#stop(w, { ok: false, reason, detail: why });
    this.#died(w, why);
  }

  #died(w: Worker, why: string): void {
    clearTimeout(w.timer);
    this.#worker = null;
    for (const job of w.jobs.splice(0)) finish(job, { ok: false, reason: "engine_error", detail: why });
    if (this.#disposed) return;
    this.#degraded = true;
    const now = performance.now();
    this.#deaths = [...this.#deaths.filter((at) => now - at < 60_000), now];
    if (this.#deaths.length >= 3) {
      this.#o.log(`Qwen을 되풀이해 쓰지 못해 시스템 음성으로 계속합니다: ${why}`);
      this.#gaveUpAt = now;
      this.#o.onDown();
      return;
    }
    this.#o.log(`Qwen이 꺼져 다시 띄웁니다: ${why}`);
    this.#retry = setTimeout(() => void this.#acquire(), this.#o.restartMs * this.#deaths.length);
    this.#retry.unref();
  }

  // ---- 답 ----

  /** 맨 앞의 일이 멈춰 있는지 본다. 적재 중에는 적재 제한 시간이 대신한다. */
  #watch(w: Worker): void {
    clearTimeout(w.timer);
    const job = w.jobs[0];
    if (!job || !w.isReady) return;
    if (job.tail === null) {
      // 그만두라고 했는데 답이 없으면 멈춘 것이다. 느린 것이면 바로 답한다. 데우는 중에는 데우기가 끝나야 답할 수 있다.
      const ms = w.warmingAt === null ? this.#o.hungMs : this.#o.loadMs;
      w.timer = setTimeout(() => this.#fail(w, `그만두라고 한 뒤 ${ms}ms 동안 답이 없음`, "timeout"), ms);
      return;
    }
    const ms = w.warmingAt !== null ? Math.max(0, w.warmingAt + this.#o.loadWaitMs - performance.now()) : job.firstMs === undefined ? this.#o.stallMs : Math.min(this.#o.stallMs, NEXT_PART_MS);
    w.timer = setTimeout(() => this.#giveUp(w, ms), ms);
  }

  /** 기다리는 문장을 모두 시스템 음성에 넘기고, 프로세스가 느린 것인지 멈춘 것인지 본다. */
  #giveUp(w: Worker, ms: number): void {
    if (w.warmingAt === null) this.#restUntil = this.#o.now() + SLOW_REST_MS; // 다음 문장도 그만큼 기다리게 하지 않는다.
    for (const job of w.jobs) {
      if (job.tail === null) continue;
      finish(job, { ok: false, reason: "timeout", detail: `${Math.round(ms)}ms 동안 소리가 나오지 않음` });
      this.#send(w, { t: "cancel", id: job.id });
    }
    this.#watch(w);
  }

  #reply(w: Worker, m: Exclude<Reply, { t: "ready" | "fatal" }>): void {
    if (m.t === "warming" || m.t === "warmed") {
      w.warmingAt = m.t === "warming" ? performance.now() : null;
      if (m.t === "warmed") this.#o.log(`새 목소리를 데웠습니다: ${m.ms}ms`);
      return this.#watch(w);
    }
    const job = w.jobs.find((j) => j.id === m.id);
    if (!job) {
      if (m.t === "part") unlink(m.wav, () => {});
      return;
    }
    if (m.t === "part") {
      if (job.tail === null) unlink(m.wav, () => {}); // 취소한 뒤에 온 소리
      else {
        job.firstMs ??= performance.now() - job.at;
        const { tail } = job;
        job.tail = Promise.withResolvers();
        tail.resolve({ ok: true, wav: m.wav, next: job.tail.promise });
      }
      if (w.jobs[0] === job) this.#watch(w);
      return;
    }
    w.jobs.splice(w.jobs.indexOf(job), 1);
    if (m.t === "done") {
      finish(job, null);
      const speed = m.audioMs / m.ms;
      this.#speed = this.#speed * 0.5 + speed * 0.5;
      if (this.#speed < TOO_SLOW) {
        this.#o.log(`합성이 재생보다 느려 ${SLOW_REST_MS / 1000}초 동안 시스템 음성으로 읽습니다: ${this.#speed.toFixed(2)}배`);
        this.#restUntil = this.#o.now() + SLOW_REST_MS;
        this.#speed = 1;
      }
      this.#o.onStat({
        ms: Math.round(performance.now() - job.at), firstMs: Math.round(job.firstMs ?? 0), onsetMs: m.onsetMs,
        chars: job.text.length, speed: Math.round(speed * 100) / 100, memMb: m.mem[1],
      });
    } else {
      finish(job, m.t === "error" ? { ok: false, reason: "engine_error", detail: m.message } : { ok: false, reason: "aborted" });
    }
    this.#watch(w);
  }
}

function finish(job: Job, result: TtsResult | null): void {
  job.tail?.resolve(result);
  job.tail = null;
}

function parse(line: string): Reply | null {
  try {
    const m = JSON.parse(line) as Reply;
    return ["ready", "fatal", "warming", "warmed", "part", "done", "cancelled", "error"].includes(m.t) ? m : null;
  } catch {
    return null;
  }
}
