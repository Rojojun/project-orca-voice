// 인식 결과 다듬기와 용어 목록. 용어 철자는 고치지 않는다. 틀린 용어의 해석은 주 모델이 맡는다(설계 4절 처리 3).
import type { SttResult } from "./types.ts";

/** 기호와 공백을 뺀 글자만 남긴다. 문구를 견줄 때 쓴다. */
export function bare(text: string): string {
  return text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/** 엔진의 글을 결과로 바꾼다. 글자가 하나도 없으면(빈 문자열, "." 등) 말이 없던 것이다. */
export function toResult(raw: string, ms: number): SttResult {
  const text = raw.normalize("NFC").replace(/\s+/g, " ").trim();
  return bare(text) === "" ? { ok: false, reason: "no_speech" } : { ok: true, text, ms };
}

// Whisper가 말이 없는 소리에서 지어내는 것으로 알려진 문구. 전체가 이것뿐일 때만 의심한다.
const PHANTOMS = new Set(
  [
    "감사합니다", "고맙습니다", "네 감사합니다", "시청해 주셔서 감사합니다", "시청해주셔서 고맙습니다", "들어주셔서 감사합니다",
    "구독과 좋아요 부탁드립니다", "다음 영상에서 만나요", "다음 시간에 만나요", "한글자막 by 한효정",
    "Thank you", "Thanks for watching", "Thank you for watching", "Bye", "You", "So",
  ].map(bare),
);

/** 말이 아닌 소리를 적은 것. 예: "*sad*", "(음악)", "[BLANK_AUDIO]" */
const SOUND_NOTES = /\*[^*]*\*|\([^)]*\)|\[[^\]]*\]/g;

export function isPhantom(text: string): boolean {
  return PHANTOMS.has(bare(text)) || bare(text.replace(SOUND_NOTES, "")) === "";
}

/**
 * 인식에 넘길 용어 목록. 앞에 있을수록 중요하고, 길이가 넘치면 엔진이 뒤에서부터 뺀다.
 * aliases(저장소, 브랜치, 워커 별칭)는 최근에 쓴 것부터 준다. 그러면 오래 쓰지 않은 것부터 빠진다.
 */
export function mergeTerms(base: string[], aliases: string[]): string[] {
  const seen = new Set<string>();
  return [...base, ...aliases]
    .map((t) => t.replace(/\s+/g, " ").trim())
    .filter((t) => t !== "" && !seen.has(t) && seen.add(t));
}
