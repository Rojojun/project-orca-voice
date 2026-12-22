// 앱의 Apple 인식기에 apple_stt 메시지로 부탁하는 엔진. 용어 힌트는 효과가 없어 쓰지 않는다(설계 4절).
import type { AppMessage, DaemonMessage } from "../protocol.ts";
import { toResult } from "./normalize.ts";
import type { SttEngine, SttMode, SttResult } from "./types.ts";

export type AppleSttRequest = Extract<DaemonMessage, { t: "apple_stt" }>;
export type AppleSttReply = Extract<AppMessage, { t: "apple_stt" }>;

export type AppleOptions = {
  send: (msg: AppleSttRequest) => void;
  timeoutMs?: number;
};

export class AppleEngine implements SttEngine {
  readonly id = "apple";
  #send: AppleOptions["send"];
  #timeoutMs: number;
  #waiting = new Map<string, (r: SttResult) => void>();
  #lastId = 0;
  #disposed = false;

  constructor({ send, timeoutMs = 4_000 }: AppleOptions) {
    this.#send = send;
    this.#timeoutMs = timeoutMs;
  }

  async prepare(): Promise<void> {}

  transcribe(wavPath: string, opt: { mode: SttMode; terms: string[]; signal: AbortSignal }): Promise<SttResult> {
    if (this.#disposed) return Promise.resolve({ ok: false, reason: "engine_error", detail: "이미 정리한 엔진" });
    if (opt.signal.aborted) return Promise.resolve({ ok: false, reason: "aborted" });
    const reqId = `apple-${++this.#lastId}`;
    return new Promise((resolve) => {
      const stop = (): void => finish({ ok: false, reason: "aborted" });
      const timer = setTimeout(() => finish({ ok: false, reason: "timeout" }), this.#timeoutMs);
      const finish = (r: SttResult): void => {
        clearTimeout(timer);
        opt.signal.removeEventListener("abort", stop);
        this.#waiting.delete(reqId);
        resolve(r);
      };
      opt.signal.addEventListener("abort", stop, { once: true });
      const startedAt = performance.now();
      this.#waiting.set(reqId, (r) => finish(r.ok ? { ...r, ms: Math.round(performance.now() - startedAt) } : r));
      try {
        this.#send({ t: "apple_stt", reqId, wav: wavPath });
      } catch (e) {
        finish({ ok: false, reason: "engine_error", detail: String(e) });
      }
    });
  }

  /** 앱의 답을 넣는다. 기다리지 않는 번호면 늦게 온 것이므로 무시한다. */
  handle(msg: AppleSttReply): void {
    const done = this.#waiting.get(msg.reqId);
    if (!done) return;
    if (msg.ok) done(toResult(msg.text ?? "", 0));
    else done({ ok: false, reason: "engine_error", detail: msg.error ?? "이유 없음" });
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    for (const done of [...this.#waiting.values()]) done({ ok: false, reason: "aborted" });
  }
}
