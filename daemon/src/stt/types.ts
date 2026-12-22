// 음성 인식 엔진의 교체 경계(설계 4절). 입력은 16kHz 모노 WAV 경로, 출력은 일반 문자열이다.
// 엔진 고유의 형식은 구현 파일 밖으로 내보내지 않는다.

export type SttMode = "command" | "approval";

export type SttResult =
  /** text가 주 결과다. alt는 명령 모드에서 다른 엔진이 다르게 들었을 때만 있는 참고용 글이다. */
  | { ok: true; text: string; ms: number; alt?: { engine: string; text: string } }
  | { ok: false; reason: "no_speech" | "engine_error" | "timeout" | "aborted"; detail?: string };

export interface SttEngine {
  readonly id: string;
  /** 모델 적재 */
  prepare(): Promise<void>;
  transcribe(wavPath: string, opt: { mode: SttMode; terms: string[]; signal: AbortSignal }): Promise<SttResult>;
  dispose(): Promise<void>;
}
