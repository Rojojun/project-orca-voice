// 두 종류의 TTS를 재생 메시지로 바꾼다(설계 4절). 대기열과 상태 기계는 엔진의 종류를 모른다.
import { unlink } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { DaemonMessage } from "../protocol.ts";
import { QwenEngine } from "./qwen.ts";
import type { QwenOptions } from "./qwen.ts";
import { quietPoint } from "./quiet.ts";
import type { FileTtsEngine, PlayEvent, PlayOutcome, SpeechItem, SpeechPlayer, TtsEngine, TtsResult } from "./types.ts";

// ---- 엔진 등록 목록. 새 엔진은 구현 파일을 만들고 여기에 한 줄을 더한다. ----

export type EngineOptions = Partial<QwenOptions>;
export type TtsRegistry = Record<string, (options: EngineOptions) => TtsEngine>;

export const ttsEngines: TtsRegistry = {
  system: () => ({ id: "system", kind: "text", prepare: async () => {} }), // 앱의 AVSpeechSynthesizer
  qwen: (o) => new QwenEngine({ dir: join(tmpdir(), "orca-voice-tts"), ...o }),
};

export function createTtsEngine(id: string, registry: TtsRegistry = ttsEngines, options: EngineOptions = {}): TtsEngine {
  if (!Object.hasOwn(registry, id)) {
    throw new Error(`모르는 TTS 엔진: ${id} (가능한 값: ${Object.keys(registry).join(", ")})`);
  }
  return registry[id]!(options);
}

// ---- 재생기 ----

type PlayMessage = Extract<DaemonMessage, { t: "play" | "play_audio" | "stop" }>;

export type PlayerDeps = {
  engine: TtsEngine;
  send: (msg: PlayMessage) => void;
  emit: (event: PlayEvent) => void;
  now: () => number;
  /** 재생이 끝난 WAV를 지운다. 기본은 그 파일 하나만 지운다. */
  removeWav?: (path: string) => void;
  log?: (line: string) => void;
  /** 미리 만들어 둔 소리. 있으면 합성하지 않고 이 파일을 재생하며, 지우지 않는다. */
  stored?: (text: string) => string | undefined;
  /** 앱이 조각을 틈 없이 이을 수 있는가(play_audio의 more) */
  stream?: () => boolean;
  /** 앱이 재생하는 빠르기 */
  rate?: () => number;
  /** 본답의 소리가 늦을 때 대신 들려줄 저장된 말(WAV). 없으면 조용히 기다린다. */
  still?: (item: SpeechItem) => string | undefined;
  /** 본답을 이만큼 기다리면 still을 부른다. again은 본답의 문장 사이이거나 이미 한 번 말한 때 */
  stillMs?: { first: number; again: number };
};

/** 다음 문장이 준비된 뒤 재생 중인 공백 문장을 이어 갈 수 있는 한도 */
const HANDOVER_MS = 400;
/** 침묵이 1초를 넘지 않게 여유를 둔다. 되풀이할 때는 드문드문 말한다. */
const STILL_MS = { first: 900, again: 3_000 };

type Synthesis = { item: SpeechItem; id: string; abort: AbortController; result: Promise<TtsResult> };
type Next = Promise<TtsResult | null>;
type Active = {
  id: string;
  text: string;
  /** 있으면 다음 소리를 만드는 중이라 앱은 지금 아무것도 재생하지 않는다. */
  waiting: boolean;
  synthesis?: Synthesis;
  /** 앱에 보내는 번호. 같은 문장을 다시 읽을 때 앞 재생의 늦은 알림이나 조각과 섞이지 않게 한다. */
  wire: string;
  /** 앱에 보낸 파일. 이어 붙이는 중이면 여러 개다. */
  wavs: string[];
  /** 이어 붙이는 중. closed면 끝맺었고, failed면 끝난 뒤 시스템 음성으로 다시 읽는다. */
  stream?: { closed: boolean; failed: boolean };
  stored?: boolean;
  /** 재생 중인 파일의 뒤에 이어질 조각 */
  next?: Next | undefined;
  started: boolean;
  rate: number;
  wavStartedAt?: number;
  /** 멈추라고 했다. 뒤의 조각을 재생하지 않는다. */
  stopping: boolean;
  yielding?: NodeJS.Timeout | true;
  item: SpeechItem;
  /** 소리를 기다리는 동안 들려주는 말. ended는 다 끝났을 때 부른다. */
  still?: { wire: string; wav: string; startedAt?: number; ended: () => void; done: Promise<void> };
  stillTimer?: NodeJS.Timeout;
};

export class Player implements SpeechPlayer {
  #d: PlayerDeps;
  #active: Active | null = null;
  #next: Synthesis | null = null;
  /** 언제 말할지 모르지만 미리 만들어 둔 문장(스몰톡) */
  #warm = new Map<string, Synthesis>();
  #streams = 0;
  /** 바로 앞에 들려준 것이 본답이었는가 */
  #afterMain = false;

  constructor(deps: PlayerDeps) {
    this.#d = deps;
  }

  play(item: SpeechItem): void {
    const { engine } = this.#d;
    const active: Active = { item, id: item.id, text: item.text, waiting: false, wire: item.id, wavs: [], started: false, rate: this.#d.rate?.() ?? 1, stopping: false };
    const wav = this.#d.stored?.(item.text);
    if (wav !== undefined) {
      this.#active = active;
      this.#send(active, wav, true);
      return;
    }
    if (engine.kind === "text") {
      this.#active = active;
      this.#d.send({ t: "play", id: item.id, text: item.text });
      return;
    }
    let synthesis = this.#warm.get(item.text) ?? this.#next;
    if (this.#warm.delete(item.text)) {
      // 미리 만든 소리를 쓴다.
    } else if (synthesis?.id === item.id) {
      this.#next = null;
    } else {
      synthesis = this.#synthesize(engine, item);
    }
    active.synthesis = synthesis!;
    this.#active = active;
    this.#keepCompany(active, this.#afterMain);
    this.#await(active, synthesis!.result);
  }

  /** 본답의 소리가 늦으면 저장한 말로 침묵을 메운다. 준비되면 말 사이의 조용한 곳에서 본답으로 넘어간다. */
  #keepCompany(active: Active, again: boolean): void {
    if (!this.#d.still || active.item.source !== "main") return;
    const { first, again: later } = this.#d.stillMs ?? STILL_MS;
    active.stillTimer = setTimeout(() => {
      const wav = this.#active === active && active.waiting && !active.started ? this.#d.still!(active.item) : undefined;
      if (wav === undefined) return;
      const { promise, resolve } = Promise.withResolvers<void>();
      active.still = { wire: `${active.id}-w${++this.#streams}`, wav, ended: resolve, done: promise };
      this.#d.send({ t: "play_audio", id: active.still.wire, wav });
    }, again ? later : first);
  }

  /** 들려주던 말을 끝맺고 기다린다. */
  async #endStill(active: Active): Promise<void> {
    clearTimeout(active.stillTimer);
    const s = active.still;
    if (!s) return;
    const elapsed = s.startedAt === undefined ? 0 : this.#d.now() - s.startedAt;
    const ms = quietPoint(s.wav, elapsed * active.rate, HANDOVER_MS * active.rate);
    const timer = ms === null ? undefined : setTimeout(() => {
      if (this.#active !== active || active.still !== s) return;
      active.stopping = true; // 이 멈춤은 우리가 시킨 것이다.
      this.#d.send({ t: "stop" });
    }, ms / active.rate);
    await s.done;
    clearTimeout(timer);
    active.stopping = false;
  }

  #stillEvent(active: Active, event: PlayEvent): void {
    const s = active.still!;
    if (event.t === "play_started") {
      s.startedAt = event.at;
      return;
    }
    delete active.still;
    s.ended();
    // 우리가 멈추지 않았는데 멈췄으면 사용자가 누른 것이다.
    if (event.outcome === "stopped" && !active.stopping) this.#end(active, "stopped", event.at);
    else if (!active.stopping) this.#keepCompany(active, true);
  }

  /** 문장의 소리를 미리 만든다. 첫 조각이 준비되면 true. 재생하기 전에 취소하면 지운다. */
  async warm(text: string, signal: AbortSignal): Promise<boolean> {
    const { engine } = this.#d;
    if (signal.aborted || this.#warm.has(text)) return false;
    if (engine.kind === "text" || this.#d.stored?.(text) !== undefined) return true;
    const s = this.#synthesize(engine, { id: "", turnId: "", text, source: "filler" });
    this.#warm.set(text, s);
    const drop = (): void => {
      if (this.#warm.get(text) !== s) return; // 이미 재생에 쓰였다.
      this.#warm.delete(text);
      s.abort.abort();
      void s.result.then((r) => this.#discard(r));
    };
    signal.addEventListener("abort", drop, { once: true });
    const r = await s.result;
    if (!r.ok) drop();
    return r.ok;
  }

  /** 다음 소리가 만들어지면 앱에 보낸다. */
  #await(active: Active, result: Next): void {
    active.waiting = true;
    void result.then(async (r) => {
      if (this.#active === active) await this.#endStill(active);
      if (this.#active !== active) {
        this.#discard(r);
        return;
      }
      active.waiting = false;
      if (r === null) this.#end(active, "done", this.#d.now()); // 마지막 조각까지 재생했다.
      else if (r.ok) {
        if (r.next && this.#d.stream?.()) {
          active.stream = { closed: false, failed: false };
          active.wire = `${active.id}~${++this.#streams}`;
          this.#append(active, r.wav);
          void this.#pump(active, r.next);
          return;
        }
        active.next = r.next;
        this.#send(active, r.wav, false);
      } else this.#fallback(active, r);
    });
  }

  #fallback(active: Active, r: TtsResult & { ok: false }): void {
    this.#d.log?.(`합성에 실패해 시스템 음성으로 읽습니다: ${this.#d.engine.id}: ${r.reason} ${r.detail ?? ""}`);
    this.#d.send({ t: "play", id: active.wire, text: active.text });
  }

  #append(active: Active, wav: string): void {
    active.wavs.push(wav);
    this.#d.send({ t: "play_audio", id: active.wire, wav, more: true });
  }

  /** 만드는 대로 앱에 이어 붙인다. */
  async #pump(active: Active, next: Next): Promise<void> {
    const stream = active.stream!;
    for (let r = await next; ; r = await r.next!) {
      if (this.#active !== active || active.stopping || stream.closed) return this.#discard(r);
      if (r?.ok) {
        this.#append(active, r.wav);
        if (r.next) continue;
      } else if (r !== null) {
        stream.failed = true;
        this.#d.log?.(`합성이 도중에 실패함: ${this.#d.engine.id}: ${r.reason} ${r.detail ?? ""}`);
      }
      return this.#close(active);
    }
  }

  #close(active: Active): void {
    if (!active.stream || active.stream.closed) return;
    active.stream.closed = true;
    this.#d.send({ t: "play_audio", id: active.wire, wav: "", more: false });
  }

  #send(active: Active, wav: string, stored: boolean): void {
    active.wavs = [wav];
    active.stored = stored;
    delete active.wavStartedAt;
    this.#d.send({ t: "play_audio", id: active.wire, wav });
  }

  stop(): void {
    const active = this.#active;
    if (!active) return;
    if (active.still) this.#d.send({ t: "stop" });
    if (!active.waiting) {
      active.stopping = true;
      this.#d.send({ t: "stop" }); // 끝은 앱이 play_ended로 알린다.
      return;
    }
    // 앱이 재생하는 것이 없으므로 여기서 끝을 알린다.
    this.#end(active, "stopped", this.#d.now());
  }

  sent(): boolean {
    return this.#d.engine.kind === "file" && this.#active !== null && !this.#active.waiting;
  }

  yieldToNext(): boolean {
    const active = this.#active;
    const next = this.#next;
    if (this.#d.engine.kind !== "file" || !active || !next) return false;
    if (active.yielding !== undefined) return true;
    active.yielding = true;
    void next.result.then((r) => {
      if (this.#active !== active || active.stopping || this.#next !== next || !r.ok) return;
      if (active.waiting) return this.stop();
      const { wavs, wavStartedAt } = active;
      const elapsed = wavStartedAt === undefined ? 0 : this.#d.now() - wavStartedAt;
      // 곧 끝나면 끝까지 두고, 아니면 말 사이의 조용한 곳에서 멈춘다. 어느 쪽이든 뒤의 조각은 재생하지 않는다.
      const rest = active.next;
      active.next = undefined;
      active.synthesis?.abort.abort();
      void rest?.then((x) => this.#discard(x));
      const ms = wavs.length === 0 ? 0 : quietPoint(wavs, elapsed * active.rate, HANDOVER_MS * active.rate);
      this.#close(active);
      if (ms !== null) active.yielding = setTimeout(() => this.#active === active && !active.waiting && this.stop(), ms / active.rate);
    });
    return true;
  }

  /** 목소리가 바뀌었다. 미리 만들어 둔 문장을 새 목소리로 다시 만든다. */
  revoice(): void {
    const item = this.#next?.item;
    for (const [text, s] of this.#warm) {
      this.#warm.delete(text);
      s.abort.abort();
      void s.result.then((r) => this.#discard(r));
    }
    if (!item) return;
    this.prefetch(null);
    this.prefetch(item);
  }

  prefetch(item: SpeechItem | null): void {
    const { engine } = this.#d;
    if (item && this.#d.stored?.(item.text) !== undefined) item = null;
    if (engine.kind !== "file" || this.#next?.id === item?.id) return;
    const old = this.#next;
    if (old) {
      old.abort.abort();
      void old.result.then((r) => this.#discard(r));
    }
    this.#next = item ? this.#synthesize(engine, item) : null;
  }

  /** 앱이 보낸 play_started, play_ended를 넣는다. 지금 재생 중인 것이 아니면 무시한다. */
  handle(event: PlayEvent): void {
    const active = this.#active;
    if (active?.still?.wire === event.id) return this.#stillEvent(active, event);
    if (!active || active.wire !== event.id || active.waiting) return;
    if (event.t === "play_started") {
      active.wavStartedAt = event.at;
      if (!active.started) this.#d.emit({ ...event, id: active.id, ...(active.rate === 1 ? {} : { rate: active.rate }) }); // 이어지는 조각의 시작은 문장의 시작이 아니다.
      active.started = true;
      return;
    }
    if (event.outcome === "done" && active.next) {
      const { next } = active;
      this.#drop(active);
      if (!active.stopping) {
        active.next = undefined;
        this.#await(active, next);
        return;
      }
      this.#end(active, "stopped", event.at); // 조각 사이에서 멈췄다. 앱에는 멈출 것이 없었다.
      return;
    }
    if (active.stream?.failed && event.outcome === "done") {
      // 들려준 데까지 끝났다. 어디까지 들렸는지 모르므로 문장을 처음부터 시스템 음성으로 읽는다.
      this.#drop(active);
      delete active.stream;
      active.wire = `${active.id}~${++this.#streams}`;
      this.#d.send({ t: "play", id: active.wire, text: active.text });
      return;
    }
    this.#end(active, event.outcome, event.at);
  }

  #end(active: Active, outcome: PlayOutcome, at: number): void {
    this.#active = null;
    this.#afterMain = active.item.source === "main";
    clearTimeout(active.stillTimer);
    active.still?.ended();
    if (typeof active.yielding === "object") clearTimeout(active.yielding);
    this.#drop(active);
    if (active.waiting || active.next || active.stream) active.synthesis?.abort.abort(); // 남은 소리를 더 만들지 않는다.
    void active.next?.then((r) => this.#discard(r));
    this.#d.emit({ t: "play_ended", id: active.id, at, outcome });
  }

  #drop(active: Active): void {
    if (!active.stored) for (const wav of active.wavs) this.#remove(wav);
    active.wavs = [];
  }

  #synthesize(engine: FileTtsEngine, item: SpeechItem): Synthesis {
    const abort = new AbortController();
    const result = (async () => engine.synthesize(item.text, abort.signal, this.#d.stream?.() ?? false))().catch(
      (e: unknown): TtsResult => ({ ok: false, reason: "engine_error", detail: String(e) }),
    );
    return { item, id: item.id, abort, result };
  }

  /** 재생하지 않을 소리와 그 뒤의 조각을 모두 지운다. */
  #discard(r: TtsResult | null): void {
    if (!r?.ok) return;
    this.#remove(r.wav);
    void r.next?.then((x) => this.#discard(x));
  }

  #remove(wav: string): void {
    if (this.#d.removeWav) this.#d.removeWav(wav);
    else unlink(wav, (e) => e && this.#d.log?.(`WAV를 지우지 못했습니다: ${e.message}`));
  }
}
