// 한 턴의 답을 차례대로 내보낸다. 글은 화면에 더하고, 그 뒤의 음성은 더해졌다는 답이 올 때까지 붙잡아 둔다(002-channels 5절).
// 그래서 "화면에 적었습니다" 같은 말은 실제로 더해진 뒤에만 들린다.
import type { Note, Piece } from "./channel.ts";
import { alreadySaid } from "./conclusion.ts";
import { SentenceSplitter } from "./splitter.ts";

/** 데몬이 하는 화면 안내. 미리 만들어 둔 소리로 읽는다. */
export const SCREEN_SAY = {
  wrote: "화면에 적었습니다.",
  onlyNote: "답을 화면에 적었습니다.",
  failed: "화면에는 띄우지 못했습니다.",
};

export type OutputDeps = {
  /** 화면에 더한다. 더해졌으면 true */
  add: (note: Note, signal: AbortSignal) => Promise<boolean>;
  /** 문장을 대기열에 넣는다. 읽을 것이 없으면 false */
  say: (text: string) => boolean;
  /** 붙잡아 둔 음성이 있는가. 그동안 스몰톡을 새로 시작하지 않는다. */
  hold: (on: boolean) => void;
  /** 화면에 없는 글. 다음 메시지에서 Claude에게 알린다. 부르면 늦게라도 더해졌다는 뜻이다. */
  missed: (title: string) => () => void;
  /** 더해졌다는 답을 기다리는 시간 */
  waitMs: number;
};

/** 글 하나와 그 뒤에 이어지는 음성. 맨 앞의 것에는 글이 없다. */
type Part = { state: "waiting" | "added" | "failed"; note: Note | null; told: boolean; sentences: string[] };

const plain = (): Part => ({ state: "added", note: null, told: true, sentences: [] });

export class TurnOutput {
  #d: OutputDeps;
  #parts: Part[] = [plain()];
  #abort = new AbortController();
  /** 마지막 도구 뒤에 말한 문장의 수 */
  #said = 0;
  #notes = 0;
  #wrote = false;
  #failed = false;
  #held = false;
  #ended: ((finished: boolean) => void) | null = null;
  /** 이 턴에 말했거나 곧 말할 문장 */
  #spoken: string[] = [];
  /** 말한 글자의 수 */
  chars = 0;

  constructor(deps: OutputDeps) {
    this.#d = deps;
  }

  /** 턴을 중단하면 끊긴다. 이 턴에서 화면에 더하는 다른 일(그림)도 함께 그친다. */
  get signal(): AbortSignal {
    return this.#abort.signal;
  }

  get notes(): number {
    return this.#notes;
  }

  push(pieces: Piece[]): void {
    if (this.#abort.signal.aborted) return;
    for (const p of pieces) {
      if (p.t === "sentence") {
        this.#spoken.push(p.text);
        this.#parts.at(-1)!.sentences.push(p.text);
      }
      else this.#add({ title: p.title, body: p.body, marked: p.marked });
    }
    this.#drain();
  }

  /** 그림의 결론. 이 턴에 아직 말하지 않았으면 데몬이 말하고 true. 이미 말했거나 끊긴 턴이면 false */
  conclude(conclusion: string): boolean {
    if (this.#abort.signal.aborted || alreadySaid(conclusion, this.#spoken)) return false;
    const split = new SentenceSplitter();
    const text = conclusion.replace(/\[\[[^\]]*\]\]/g, ""); // 아직 없는 그림의 구역을 가리키지 못한다.
    this.push([...split.push(text), ...split.flush()].map((s) => ({ t: "sentence", text: s })));
    return true;
  }

  /** 도구를 쓰기 시작했다. 그 뒤의 말은 앞의 글을 가리키는 안내가 아니다. */
  tool(): void {
    if (this.#abort.signal.aborted) return;
    if (this.#parts.at(-1)!.note) this.#parts.push(plain());
    this.#said = 0;
    this.#drain();
  }

  /** 답이 끝났다. 붙잡아 둔 음성까지 모두 내보내면 true, 그 전에 중단하면 false */
  end(): Promise<boolean> {
    return new Promise((resolve) => {
      if (this.#abort.signal.aborted) return resolve(false);
      this.#ended = resolve;
      this.#drain();
    });
  }

  /** 턴을 중단한다. 시작하지 않은 글은 더하지 않고, 붙잡아 둔 음성은 버린다. */
  cancel(): void {
    if (this.#abort.signal.aborted) return;
    this.#abort.abort();
    this.#parts = [];
    this.#hold();
    this.#ended?.(false);
    this.#ended = null;
  }

  #add(note: Note): void {
    const part: Part = { state: "waiting", note, told: false, sentences: [] };
    this.#parts.push(part);
    this.#notes++;
    let late: (() => void) | null = null;
    const settle = (ok: boolean): void => {
      if (part.state === "waiting") {
        part.state = ok ? "added" : "failed";
        if (!ok) late = this.#d.missed(note.title);
        this.#drain();
      } else if (ok) late?.();
    };
    if (note.body.trim() === "") return settle(false); // 적은 것이 없는데 적었다고 말하지 않는다.
    const timer = setTimeout(() => settle(false), this.#d.waitMs);
    // 중단하면 바로 알려 둔다. 이미 더하는 중이었다면 끝난 뒤에 지운다.
    this.#abort.signal.addEventListener("abort", () => settle(false), { once: true });
    this.#d.add(note, this.#abort.signal).catch(() => false).then((ok) => {
      clearTimeout(timer);
      settle(ok);
    });
  }

  /** 앞에서부터, 정해진 것까지만 내보낸다. */
  #drain(): void {
    if (this.#abort.signal.aborted) return;
    while (this.#parts[0]!.state !== "waiting") {
      const part = this.#parts[0]!;
      this.#tell(part);
      // 띄우지 못한 글을 가리키는 말은 버린다. 데몬이 만든 글 뒤의 말은 안내가 아니라 답이다.
      const speak = part.state === "added" || !part.note!.marked;
      for (const s of part.sentences.splice(0)) if (speak) this.#say(s);
      if (this.#parts.length === 1) break;
      this.#parts.shift();
    }
    this.#hold();
    if (this.#ended && this.#parts.length === 1 && this.#parts[0]!.state !== "waiting") {
      if (this.#said === 0 && this.#notes > 0 && !this.#failed) this.#say(SCREEN_SAY.onlyNote);
      this.#ended(true);
      this.#ended = null;
    }
  }

  /** 글 하나에 대해 데몬이 할 말. 같은 말은 한 턴에 한 번만 한다. */
  #tell(part: Part): void {
    if (part.told) return;
    part.told = true;
    if (part.state === "failed") {
      if (!this.#failed) this.#say(SCREEN_SAY.failed);
      this.#failed = true;
    } else if (!part.note!.marked) {
      if (!this.#wrote) this.#say(SCREEN_SAY.wrote);
      this.#wrote = true;
    }
  }

  #say(text: string): void {
    if (!this.#d.say(text)) return;
    this.#said++;
    this.chars += text.length;
  }

  #hold(): void {
    const on = this.#parts[0]?.state === "waiting" && this.#parts.some((p) => p.sentences.length > 0);
    if (on === this.#held) return;
    this.#held = on;
    this.#d.hold(on);
  }
}
