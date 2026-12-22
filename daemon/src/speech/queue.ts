// 재생 대기열(설계 7절 "어떻게 넘겨주는가"). 하나뿐이고 한 번에 한 문장만 재생한다.
// 앞 문장의 play_ended가 온 뒤에만 다음 문장을 보내므로 소리가 겹치지 않는다.
import type { Effect } from "../machine.ts";
import { estimateSpeechMs } from "./speakable.ts";
import type { PlayEvent, SpeechItem, SpeechPlayer } from "./types.ts";

/** 재생 중인 공백 문장의 남은 시간이 이보다 길면 주 답변을 위해 멈춘다. */
const FILLER_REST_MS = 1500;

/**
 * 재생 중인 문장이 멈췄을 때 할 일.
 * play: 우리가 멈춘 것이 아니다. requeue: 보관했다가 처음부터 다시. drop: 버림. forget: 버리고 알리지도 않음.
 */
type Fate = "play" | "requeue" | "drop" | "forget";

export type QueueDeps = {
  player: SpeechPlayer;
  /** 재생 시각을 상태 기계에 전한다. */
  emit: (event: PlayEvent) => void;
  now: () => number;
};

export class SpeechQueue {
  #d: QueueDeps;
  #turnId = "";
  #items: SpeechItem[] = [];
  #current: { item: SpeechItem; startedAt?: number; fate: Fate; yielding?: boolean } | null = null;
  #held = false;

  constructor(deps: QueueDeps) {
    this.#d = deps;
  }

  /** 새 턴을 시작한다. 다른 턴의 문장은 버리고, 뒤늦게 와도 받지 않는다. */
  beginTurn(turnId: string): void {
    this.#turnId = turnId;
    this.#items = this.#items.filter((i) => i.turnId === turnId);
    if (this.#current && this.#current.item.turnId !== turnId) this.#stopCurrent("forget");
    this.#pump();
  }

  /** 받지 않았으면 false. 그 문장의 재생 알림은 오지 않는다. */
  enqueue(item: SpeechItem): boolean {
    if (item.turnId !== this.#turnId) return false;
    if (item.source === "filler" && this.#hasMain()) return false;
    if (item.source === "main") this.#yieldToMain();
    this.#items.push(item);
    this.#pump();
    if (item.source === "main") this.#handOver();
    return true;
  }

  /** 멈추고 전부 버린다. 보관 상태도 풀린다. */
  clear(): void {
    this.#items = [];
    this.#held = false;
    this.#stopCurrent("forget");
    this.#pump();
  }

  /** 멈추되 남은 문장은 보관한다. 끊긴 문장은 다시 맨 앞에 둔다. 공백 문장은 때가 지났으므로 버린다. */
  hold(): void {
    this.#held = true;
    this.#items = this.#items.filter((i) => i.source !== "filler");
    this.#stopCurrent(this.#current?.item.source === "filler" ? "drop" : "requeue");
    this.#pump();
  }

  resume(): void {
    this.#held = false;
    this.#pump();
  }

  /** 아직 시작하지 않은 공백 문장을 버린다. 소리를 이미 보낸 문장은 곧 들리므로, 끊어서 침묵을 만들지 않고 본답에 넘긴다. */
  dropWaitingFillers(): void {
    this.#items = this.#items.filter((i) => i.source !== "filler");
    if (this.#current?.item.source === "filler" && this.#current.startedAt === undefined && !this.#d.player.sent?.()) this.#stopCurrent("drop");
    this.#pump();
  }

  /** 재생기가 알린 재생 시각을 넣는다. */
  handle(event: PlayEvent): void {
    const cur = this.#current;
    if (!cur || cur.item.id !== event.id) return;

    if (event.t === "play_started") {
      cur.startedAt = event.at;
      if (cur.fate === "play") this.#d.emit(event);
      return;
    }

    this.#current = null;
    const stopped = event.outcome === "stopped";
    if (stopped && cur.fate === "play" && !cur.yielding) {
      // 앱은 누르는 즉시 스스로 멈춘다. key보다 이 메시지가 먼저 와도 녹음 중에 다음 문장을 틀지 않도록
      // 보관 상태로 두고, 곧이어 올 hold나 clear를 기다린다.
      this.#held = true;
    }
    if (stopped && cur.item.source !== "filler" && (cur.fate === "play" || cur.fate === "requeue")) {
      this.#items.unshift(cur.item);
    }
    const silent = cur.fate === "forget" || (stopped && cur.fate === "requeue");
    if (!silent) this.#d.emit(event);
    this.#pump();
  }

  #hasMain(): boolean {
    const cur = this.#current;
    return (
      this.#items.some((i) => i.source === "main") ||
      (cur?.item.source === "main" && (cur.fate === "play" || cur.fate === "requeue"))
    );
  }

  #yieldToMain(): void {
    this.dropWaitingFillers();
    const cur = this.#current;
    if (cur?.item.source !== "filler" || cur.startedAt === undefined) return;
    if (this.#d.player.yieldToNext) return; // 소리가 준비된 뒤에 넘긴다(#handOver).
    this.#stopLongFiller(cur);
  }

  /** 재생 중인 공백 문장을 주 답변에 넘긴다. 주 답변의 소리를 만드는 동안에는 공백 문장을 계속 들려준다. */
  #handOver(): void {
    const cur = this.#current;
    if (cur?.item.source !== "filler" || cur.fate !== "play" || cur.yielding || !this.#d.player.yieldToNext) return;
    if (this.#d.player.yieldToNext()) cur.yielding = true;
    else if (cur.startedAt !== undefined) this.#stopLongFiller(cur);
  }

  #stopLongFiller(cur: { item: SpeechItem; startedAt?: number }): void {
    const rest = estimateSpeechMs(cur.item.text) - (this.#d.now() - (cur.startedAt ?? this.#d.now()));
    if (rest > FILLER_REST_MS) this.#stopCurrent("drop");
  }

  #stopCurrent(fate: Fate): void {
    const cur = this.#current;
    if (!cur) return;
    if (cur.fate !== "play") {
      // 이미 멈추는 중이다. 보관하려던 것을 버리는 쪽으로만 바꾼다.
      if (cur.fate === "requeue") cur.fate = fate;
      return;
    }
    cur.fate = fate;
    this.#d.player.stop(); // 바로 handle()이 불릴 수 있다.
  }

  #pump(): void {
    if (!this.#held && !this.#current) {
      const item = this.#items.shift();
      if (item) {
        this.#current = { item, fate: "play" };
        this.#d.player.play(item);
      }
    }
    this.#d.player.prefetch(this.#held ? null : (this.#items[0] ?? null));
  }
}

/** 상태 기계의 효과 중 대기열의 것을 실행한다. 대기열의 일이 아니면 false. */
export function applySpeechEffect(queue: SpeechQueue, effect: Effect): boolean {
  switch (effect.t) {
    case "send_turn":
      queue.beginTurn(effect.turnId);
      return false; // 메시지를 보내는 일은 brain이 한다.
    case "filler":
      if (!effect.on) queue.dropWaitingFillers();
      return false; // 켜고 끄는 일은 filler가 한다.
    case "enqueue": {
      const { t: _, ...item } = effect;
      queue.enqueue(item);
      return true;
    }
    case "clear_queue":
      queue.clear();
      return true;
    case "hold_queue":
      queue.hold();
      return true;
    case "resume_queue":
      queue.resume();
      return true;
    default:
      return false;
  }
}
