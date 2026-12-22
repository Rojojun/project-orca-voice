// 음성 합성 엔진의 교체 경계(설계 4절)와 재생 대기열이 쓰는 타입.

export type TtsResult =
  /** next가 있으면 문장이 끝나지 않았다. 이어서 재생할 다음 조각이고, null이면 끝이다. */
  | { ok: true; wav: string; next?: Promise<TtsResult | null> }
  | { ok: false; reason: "engine_error" | "timeout" | "aborted"; detail?: string };

/** 앱이 텍스트를 직접 읽는 엔진 */
export type TextTtsEngine = { readonly id: string; kind: "text"; prepare(): Promise<void> };

/** 데몬이 WAV를 만드는 엔진 */
export type FileTtsEngine = {
  readonly id: string;
  kind: "file";
  prepare(): Promise<void>;
  dispose(): Promise<void>;
  /** stream이면 만드는 대로 잘게 나눠 준다. 조각을 틈 없이 이을 수 있을 때만 쓴다. */
  synthesize(text: string, signal: AbortSignal, stream?: boolean): Promise<TtsResult>;
};

export type TtsEngine = TextTtsEngine | FileTtsEngine;

/** main: 주 모델의 답, filler: 공백 채우기(그 고정 문구 포함), fixed: 데몬의 고정 안내 */
export type SpeechSource = "main" | "filler" | "fixed";

export type SpeechItem = { id: string; turnId: string; text: string; source: SpeechSource; focus?: string };

export type PlayOutcome = "done" | "stopped" | "failed";

/** 앱이 알려 주는 재생 시각. 상태 기계의 이벤트와 모양이 같다. */
export type PlayEvent =
  /** rate는 재생하는 빠르기다. 없으면 1 */
  | { t: "play_started"; id: string; at: number; rate?: number }
  | { t: "play_ended"; id: string; at: number; outcome: PlayOutcome };

/** 대기열이 보는 재생기. 엔진의 종류는 드러나지 않는다. */
export interface SpeechPlayer {
  /** 재생을 시작한다. 한 번 부르면 play_ended가 반드시 한 번 온다. */
  play(item: SpeechItem): void;
  /** 재생 중인 것을 멈춘다. 끝은 outcome:"stopped"로 알린다. */
  stop(): void;
  /**
   * 재생 중인 공백 문장을 다음 문장(prefetch한 것)에 넘긴다. 다음 문장의 소리가 준비되면 자연스러운 곳에서 멈추고
   * play_ended를 알린다. 할 수 없으면 false이고, 부른 쪽이 멈출지 정한다.
   */
  yieldToNext?(): boolean;
  /** 지금 문장의 소리를 이미 앱에 보냈고 yieldToNext로 넘길 수 있는가. 시작 알림이 아직 오지 않았어도 true다. */
  sent?(): boolean;
  /** 다음에 재생할 문장. 미리 만들 수 있는 엔진만 쓴다. null이면 만들던 것을 버린다. */
  prefetch(item: SpeechItem | null): void;
}
