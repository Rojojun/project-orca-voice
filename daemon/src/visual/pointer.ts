// 말과 강조를 맞춘다(설계 9절). 강조 명령은 0.3초쯤, 바쁠 때는 1초가 걸리므로 그 문장이 시작할 때를 앞 문장의 길이로 미리 알아
// 앞서 보내고, 페이지가 그때까지 기다렸다 강조한다. 앞 문장이 없으면 합성에 걸리는 시간으로 짐작하고, 그것도 모르면 소리를 보내는 순간에 보낸다.
import { readFileSync } from "node:fs";
import type { DaemonMessage } from "../protocol.ts";

const LEAD_MS = 1_200;

export type PointerDeps = {
  /** at(유닉스 ms)이 있으면 그때 강조한다. */
  focus: (target: string, at?: number) => void;
  rate: () => number;
  /** 앞에 아무것도 없을 때 문장이 생기고 소리가 나기까지 걸리는 시간. 모르면 0 */
  synthMs?: () => number;
  now?: () => number;
};

export class Pointer {
  #d: Required<PointerDeps>;
  /** 말할 차례대로 놓은 문장. target은 아직 보내지 않은 강조다. */
  #line: { id: string; target?: string | undefined }[] = [];
  #playing: { id: string; ms: number; whole: boolean; startedAt?: number } | null = null;
  #timer: NodeJS.Timeout | undefined;

  constructor(deps: PointerDeps) {
    this.#d = { now: Date.now, synthMs: () => 0, ...deps };
  }

  queued(id: string, target?: string): void {
    const item = { id, target };
    this.#line.push(item);
    const wait = this.#d.synthMs();
    if (target !== undefined && this.#line.length === 1 && wait > 0) this.#point(item, this.#d.now() + wait);
    this.#plan();
  }

  /** 앱에 소리를 보냈다. 이어 붙이는 소리는 끝맺음(more: false)이 와야 전체 길이를 안다. */
  sent(id: string, m: Extract<DaemonMessage, { t: "play" | "play_audio" }>): void {
    const item = this.#line.find((x) => x.id === id);
    if (!item) return;
    if (this.#playing?.id !== id) {
      this.#playing = { id, ms: 0, whole: false };
      if (item.target !== undefined) this.#point(item);
    }
    if (m.t !== "play_audio") return;
    this.#playing.ms += lengthOf(m.wav);
    this.#playing.whole = m.more === false;
    this.#plan();
  }

  started(id: string, at: number): void {
    if (this.#playing?.id !== id) return;
    this.#playing.startedAt = at;
    this.#plan();
  }

  ended(id: string): void {
    this.#line = this.#line.filter((x) => x.id !== id);
    if (this.#playing?.id === id) this.stopped();
  }

  /** 멈췄다. 보관한 문장은 다시 읽을 수 있다. */
  stopped(): void {
    clearTimeout(this.#timer);
    this.#playing = null;
  }

  cleared(): void {
    this.stopped();
    this.#line = [];
  }

  #plan(): void {
    clearTimeout(this.#timer);
    const p = this.#playing;
    const next = this.#line[this.#line.findIndex((x) => x.id === p?.id) + 1];
    if (!p?.whole || p.startedAt === undefined || next?.target === undefined) return;
    const end = Math.round(p.startedAt + p.ms / this.#d.rate());
    this.#timer = setTimeout(() => this.#point(next, end), Math.max(0, end - LEAD_MS - this.#d.now()));
  }

  #point(item: { target?: string | undefined }, at?: number): void {
    this.#d.focus(item.target!, at);
    item.target = undefined;
  }
}

/** 데몬이 만든 16비트 모노 WAV의 길이. 읽지 못하면 0 */
function lengthOf(wav: string): number {
  if (wav === "") return 0;
  try {
    const b = readFileSync(wav);
    return ((b.length - b.indexOf("data", 12, "latin1") - 8) / 2 / b.readUInt32LE(24)) * 1000;
  } catch {
    return 0;
  }
}
