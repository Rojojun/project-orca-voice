// 엔진 등록 목록과, 엔진 앞뒤의 공통 처리(무음 거르기, Apple과 견주기, Apple로 넘기기).
import { randomUUID } from "node:crypto";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Config } from "../config.ts";
import { cutOff } from "../policy/approval.ts";
import type { Heard as Answer } from "../policy/approval.ts";
import { AppleEngine } from "./apple.ts";
import type { AppleSttReply, AppleSttRequest } from "./apple.ts";
import { bare, isPhantom } from "./normalize.ts";
import type { SttEngine, SttMode, SttResult } from "./types.ts";
import { RATE, encodeWav, measure, readWav } from "./wav.ts";
import { WhisperEngine } from "./whisper.ts";

export type SttDeps = { config: Config["stt"]; apple: AppleEngine; log: (line: string) => void };
export type SttRegistry = Record<string, (deps: SttDeps) => SttEngine>;

// ---- 엔진 등록 목록. 새 엔진은 구현 파일을 만들고 여기에 한 줄을 더한다. config.ts도 이 이름으로 검사한다. ----

export const sttEngines: SttRegistry = {
  whisper: ({ config, log }) => new WhisperEngine({ ...config.whisper, log }),
  apple: ({ apple }) => apple,
};

/** 주 엔진이 끝난 뒤 Apple을 더 기다리는 시간. 보통은 Apple이 먼저 끝난다. */
const APPLE_WAIT_MS = 300;
/** Apple이 말을 듣지 못했을 때 지어낸 글로 볼 글자 수. Apple은 "워커 멈춰", "진행해 줘"도 놓치므로 네 글자까지는 믿는다. */
const INVENTED_MIN = 5;
/** Apple에 주는 소리의 앞뒤에 붙이는 무음. 말의 앞뒤가 짧으면 Apple이 듣지 못한다. */
const APPLE_PAD = RATE * 0.3;
/** 무음을 붙이면 Apple이 소음에서 지어내는 한 글자. 전체가 이것뿐이면 말을 듣지 못한 것으로 본다. */
const APPLE_FILLERS = new Set(["아", "그", "어", "음", "이"]);

type Heard = Extract<SttResult, { ok: true }>;
type Failed = Extract<SttResult, { ok: false }>;

export type SttOptions = {
  config: Config["stt"];
  /** 앱에 메시지를 보낸다. */
  send: (msg: AppleSttRequest) => void;
  log?: (line: string) => void;
  /** 주 엔진이 실패해 Apple로 받아 적기 시작했으면 false, 주 엔진이 다시 받아 적었으면 true. 바뀔 때만 부른다. */
  onHealth?: (ok: boolean) => void;
};

/** 설정에서 고른 엔진을 쓰는 음성 인식. 앱의 apple_stt 메시지는 handle에 넣는다. */
export function createStt(options: SttOptions): Stt {
  const { config, send, log = () => {}, onHealth } = options;
  if (!Object.hasOwn(sttEngines, config.engine)) {
    throw new Error(`모르는 STT 엔진: ${config.engine} (가능한 값: ${Object.keys(sttEngines).join(", ")})`);
  }
  const apple = new AppleEngine({ send });
  return new Stt(sttEngines[config.engine]!({ config, apple, log }), apple, config.silencePeakRms, log, onHealth);
}

export class Stt implements SttEngine {
  #engine: SttEngine;
  #apple: AppleEngine;
  #silencePeakRms: number;
  #log: (line: string) => void;
  #onHealth: (ok: boolean) => void;
  #healthy = true;

  constructor(engine: SttEngine, apple: AppleEngine, silencePeakRms: number, log: (line: string) => void, onHealth: (ok: boolean) => void = () => {}) {
    this.#engine = engine;
    this.#apple = apple;
    this.#silencePeakRms = silencePeakRms;
    this.#log = log;
    this.#onHealth = onHealth;
  }

  #health(ok: boolean): void {
    if (ok === this.#healthy) return;
    this.#healthy = ok;
    this.#onHealth(ok);
  }

  get id(): string {
    return this.#engine.id;
  }

  async prepare(): Promise<void> {
    try {
      await this.#engine.prepare();
    } catch (e) {
      this.#health(false);
      throw e;
    }
  }

  async transcribe(wavPath: string, opt: { mode: SttMode; terms: string[]; signal: AbortSignal }): Promise<SttResult> {
    const startedAt = performance.now();
    if (opt.signal.aborted) return { ok: false, reason: "aborted" };
    let samples: Int16Array;
    try {
      samples = await readWav(wavPath);
      const { peakRms, steady } = measure(samples);
      if (peakRms < this.#silencePeakRms || steady) return { ok: false, reason: "no_speech" };
    } catch (e) {
      return { ok: false, reason: "engine_error", detail: `녹음을 읽지 못함: ${(e as Error).message}` };
    }
    // 승인은 다른 엔진으로 대신하지 않는다. 두 엔진의 일치를 보는 일은 승인 절차가 한다.
    if (opt.mode === "approval" || (this.#engine as SttEngine) === this.#apple) return this.#engine.transcribe(wavPath, opt);

    const done = new AbortController(); // 기다리지 않기로 한 Apple 요청을 놓는다.
    const apple = this.#askApple(samples, { ...opt, signal: AbortSignal.any([opt.signal, done.signal]) });
    try {
      const main = await this.#engine.transcribe(wavPath, opt);
      if (main.ok) this.#health(true);
      const r = main.ok ? await this.#compare(main, apple, opt.signal) : await this.#replace(main, apple);
      return r.ok ? { ...r, ms: Math.round(performance.now() - startedAt) } : r;
    } finally {
      done.abort();
      await apple; // 놓으면 바로 끝난다. 돌려줄 때는 임시 파일이 지워져 있다.
    }
  }

  /** 승인 답 하나를 두 인식기가 따로 적는다. 용어도 주지 않고 서로 견주지도 않는다. 뜻은 policy/approval.ts가 정한다. 던지지 않는다. */
  async approve(wavPath: string, signal: AbortSignal): Promise<Answer> {
    const both = (r: SttResult): Answer => ({ main: r, second: r, cut: false });
    let samples: Int16Array;
    try {
      samples = await readWav(wavPath);
      const { peakRms, steady } = measure(samples);
      if (peakRms < this.#silencePeakRms || steady) return both({ ok: false, reason: "no_speech" });
    } catch (e) {
      return both({ ok: false, reason: "engine_error", detail: `녹음을 읽지 못함: ${(e as Error).message}` });
    }
    if ((this.#engine as SttEngine) === this.#apple) return both({ ok: false, reason: "engine_error", detail: "견줄 인식기가 하나뿐임" });
    const opt = { mode: "approval" as const, terms: [], signal };
    const [main, second] = await Promise.all([
      this.#engine.transcribe(wavPath, opt).catch((e: unknown): SttResult => ({ ok: false, reason: "engine_error", detail: String(e) })),
      this.#askApple(samples, opt),
    ]);
    return { main, second, cut: cutOff(samples) };
  }

  /** 앞뒤에 무음을 붙인 임시 파일을 Apple에 주고, 답이 오거나 요청을 놓으면 지운다. 던지지 않는다. */
  async #askApple(samples: Int16Array, opt: { mode: SttMode; terms: string[]; signal: AbortSignal }): Promise<SttResult> {
    const padded = join(tmpdir(), `orca-voice-apple-${randomUUID()}.wav`);
    try {
      const all = new Int16Array(samples.length + APPLE_PAD * 2);
      all.set(samples, APPLE_PAD);
      writeFileSync(padded, encodeWav(all), { mode: 0o600, flag: "wx" });
      const r = await this.#apple.transcribe(padded, opt);
      return r.ok && APPLE_FILLERS.has(bare(r.text)) ? { ok: false, reason: "no_speech" } : r;
    } catch (e) {
      return { ok: false, reason: "engine_error", detail: `Apple에 줄 파일을 만들지 못함: ${(e as Error).message}` };
    } finally {
      try {
        rmSync(padded, { force: true });
      } catch (e) {
        this.#log(`임시 파일을 지우지 못함: ${(e as Error).message}`);
      }
    }
  }

  /** 주 결과를 Apple의 답과 견준다. 답이 늦으면 기다리지 않고 없는 것으로 본다. */
  async #compare(main: Heard, apple: Promise<SttResult>, signal: AbortSignal): Promise<SttResult> {
    const a = await within(apple, APPLE_WAIT_MS);
    if (signal.aborted) return { ok: false, reason: "aborted" };
    // 두 엔진이 똑같이 들었으면 "감사합니다"도 진짜 말이다.
    if (a?.ok && bare(a.text) === bare(main.text)) return main;
    if (a?.ok && !isPhantom(a.text)) return { ...main, alt: { engine: this.#apple.id, text: a.text } };
    // 흔히 지어내는 문구는 Apple도 말을 들었을 때만 믿는다. 확인하지 못해도 버린다.
    if (isPhantom(main.text)) return { ok: false, reason: "no_speech" };
    // Apple이 말을 못 들었으면(지어낸 문구 포함) 긴 글은 지어낸 것이다. 짧은 말은 Apple이 놓칠 수 있으므로 믿는다.
    if ((a?.ok || a?.reason === "no_speech") && [...bare(main.text)].length >= INVENTED_MIN) {
      this.#log(`${this.#engine.id}만 말을 들어 소음으로 봅니다(${[...bare(main.text)].length}자).`);
      return { ok: false, reason: "no_speech" };
    }
    return main;
  }

  /** 주 엔진이 실패하면 Apple의 답을 주 결과로 쓴다. */
  async #replace(main: Failed, apple: Promise<SttResult>): Promise<SttResult> {
    if (main.reason !== "engine_error" && main.reason !== "timeout") return main;
    this.#log(`${this.#engine.id} 인식 실패(${main.reason}: ${main.detail ?? ""}). Apple 인식기로 받아 적습니다.`);
    this.#health(false);
    const a = await apple;
    if (a.ok || a.reason === "no_speech" || a.reason === "aborted") return a;
    return { ...main, detail: `${main.detail ?? main.reason} / apple: ${a.detail ?? a.reason}` };
  }

  handle(msg: AppleSttReply): void {
    this.#apple.handle(msg);
  }

  async dispose(): Promise<void> {
    await Promise.all([this.#engine.dispose(), this.#apple.dispose()]);
  }
}

/** 시간 안에 끝나지 않으면 undefined */
async function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), ms)));
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
