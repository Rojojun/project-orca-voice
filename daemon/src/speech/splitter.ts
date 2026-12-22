// 주 모델의 글자 스트림을 문장으로 나눈다(설계 4절 "문장 분할").
// 한 글자씩 처리하므로 조각이 어떻게 잘려 와도 결과가 같다.
// 마침표 뒤의 글자를 봐야 소수점·확장자와 문장 끝을 가릴 수 있으므로, 글 블록이나 턴이 끝나면 flush()를 불러야
// 마지막 문장이 나온다.

const FIRST_MAX = 40;

const END_BEFORE_SPACE = /[.?!…。？！]["'”’)\]*_`]*$/;
const END_BEFORE_HANGUL = /[가-힣][.?!]$/;                  // "했어요.그리고"처럼 붙여 쓴 경우
const NOT_AN_END = /^\s*(?:[-*]\s+)?\d+\.$|(?:^|[\s(])(?:e\.g|i\.e|vs)\.$/i; // 번호 목록과 줄임말
const FENCE = /^\s*```/;
const TABLE = /^\s*\|/;

export class SentenceSplitter {
  #buf = "";
  #lineStart = true;      // buf가 줄의 처음에서 시작하는가
  #emittedAny = false;
  #out: string[] = [];

  /** 받은 글자로 완성된 문장들을 돌려준다. 코드 블록과 표는 통째로 한 조각이다. */
  push(delta: string): string[] {
    for (const c of delta) this.#step(c);
    return this.#take();
  }

  /** 남은 글자를 마지막 문장으로 내보내고 처음 상태로 돌아간다. */
  flush(): string[] {
    this.#emit(true);
    const out = this.#take();
    this.#emittedAny = false;
    return out;
  }

  #step(c: string): void {
    if (this.#lineStart && FENCE.test(this.#buf)) {
      const closed = c === "\n" && /\n[ \t]*```[ \t]*$/.test(this.#buf);
      if (closed) this.#emit(true);
      else this.#buf += c;
      return;
    }
    if (this.#lineStart && TABLE.test(this.#buf)) {
      if (!this.#buf.endsWith("\n") || c === "|") {
        this.#buf += c;
        return;
      }
      this.#emit(true); // 표가 끝났다. c는 다음 줄의 첫 글자다.
    }
    if (c === "\n") {
      this.#emit(true);
      return;
    }

    const space = /\s/.test(c);
    const ended = (space && END_BEFORE_SPACE.test(this.#buf)) || (/[가-힣]/.test(c) && END_BEFORE_HANGUL.test(this.#buf));
    if (ended && !NOT_AN_END.test(this.#buf)) this.#emit(false);

    this.#buf += c;
    if (!this.#emittedAny && this.#buf.trimStart().length > FIRST_MAX) this.#cutAtComma();
  }

  #cutAtComma(): void {
    // 쉼표 뒤가 공백일 때만 끊는다. "1,000"은 끊지 않는다.
    const m = /^.*[,，、](?=\s)/su.exec(this.#buf);
    if (!m) return;
    const rest = this.#buf.slice(m[0].length);
    this.#buf = m[0];
    this.#emit(false);
    this.#buf = rest;
  }

  #emit(lineStart: boolean): void {
    const s = this.#buf.trim();
    this.#buf = "";
    this.#lineStart = lineStart;
    if (!/[\p{L}\p{N}]/u.test(s)) return; // 기호만 남은 조각은 읽을 것이 없다.
    this.#emittedAny = true;
    this.#out.push(s);
  }

  #take(): string[] {
    const out = this.#out;
    this.#out = [];
    return out;
  }
}
