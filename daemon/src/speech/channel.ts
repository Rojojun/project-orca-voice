// 주 모델의 글자 스트림을 음성과 글로 나눈다(proposals/002-channels.md 5절).
// <note title="…"> 안의 글은 화면으로, 밖의 글은 문장으로 나눠 음성으로 간다. 표시 없이 나온 코드 블록과 표도 화면으로 보낸다.
// 한 글자씩 처리하므로 조각이 어떻게 잘려 와도 결과가 같다. "<"가 나오면 표시인지 정해질 때까지만 붙잡아 둔다.
import { SentenceSplitter } from "./splitter.ts";

export type Note = {
  title: string;
  /** 마크다운. 비었으면 표시만 있고 내용이 없던 것이다. */
  body: string;
  /** Claude가 <note>로 적은 것인가. 아니면 데몬이 표나 코드 블록에서 만든 것이다. */
  marked: boolean;
};

export type Piece = { t: "sentence"; text: string } | ({ t: "note" } & Note);

const NO_TITLE = "메모";
const MAX_TITLE = 60;
/** 여는 표시가 이보다 길면 따옴표를 닫지 않은 것으로 본다. */
const MAX_TAG = 300;

/** 아직 표시가 될 수 있는 앞부분 */
const OPENING = /^<[ \t]{0,3}(?:n(?:o(?:te?)?)?)?$/i;
const CLOSING = /^<[ \t]{0,3}(?:\/[ \t]{0,3}(?:n(?:o(?:t(?:e[ \t]{0,3})?)?)?)?)?$/i;
/** 이름까지 나왔다. 뒤에 속성이 오거나 닫힌다. "<notebook"은 아니다. */
const OPENED = /^<[ \t]{0,3}note[\s/>]/i;
/** 이름 뒤에서 줄을 바꾸고 제목을 적는 중이다. */
const BROKEN = /^<[ \t]{0,3}note[ \t]*\n\s*(?:t(?:i(?:t(?:l(?:e[^\n]*)?)?)?)?)?$/i;
const CLOSED = /^<[ \t]{0,3}\/[ \t]{0,3}note[ \t]{0,3}>$/i;

export class Channel {
  #split = new SentenceSplitter();
  /** "<"부터, 표시인지 아직 정해지지 않은 글 */
  #hold = "";
  #note: Note | null = null;
  #code = new Backticks();
  #out: Piece[] = [];

  push(delta: string): Piece[] {
    for (const c of delta) this.#step(c);
    return this.#take();
  }

  /** 글 블록이 끝났다. 닫지 않은 글은 여기까지로 보고, 끊긴 표시는 버린다. */
  flush(): Piece[] {
    this.#hold = "";
    this.#code = new Backticks();
    if (this.#note) this.#close();
    this.#sentences(this.#split.flush());
    return this.#take();
  }

  /** 지금 적는 중인 글의 제목. 음성을 쓰는 중이면 null */
  get writing(): string | null {
    return this.#note?.title ?? null;
  }

  #step(c: string): void {
    if (this.#hold !== "") {
      this.#hold += c;
      this.#decide(c);
      // 음성의 백틱 안에 적은 `<note>`는 표시를 설명하는 글이다. 글 안에서는 코드 바로 뒤에서도 닫을 수 있어야 뒤의 음성이 사라지지 않는다.
    } else if (c === "<" && (this.#note || !this.#code.open)) this.#hold = c;
    else this.#plain(c);
  }

  #decide(c: string): void {
    const h = this.#hold;
    if (CLOSED.test(h)) {
      this.#hold = "";
      if (this.#note) this.#close(); // 닫는 표시만 있으면 버린다.
      return;
    }
    if (CLOSING.test(h)) return;
    if (!this.#note) {
      if (OPENING.test(h)) return;
      if (OPENED.test(h)) {
        if (c === ">" && !inQuote(h)) return this.#open(h, "");
        if ((h.includes("\n") ? BROKEN.test(h) : true) && h.length < MAX_TAG) return;
        // 닫지 않은 따옴표가 뒤의 글까지 삼키지 않게 한다.
        const end = h.indexOf(">") + 1 || h.indexOf("\n") + 1;
        return end > 0 ? this.#open(h.slice(0, end), h.slice(end)) : this.#open(h, "");
      }
    }
    // 표시가 아니다. 첫 글자는 글이고, 나머지는 처음부터 다시 본다.
    this.#hold = "";
    this.#plain(h[0]!);
    for (const x of h.slice(1)) this.#step(x);
  }

  #open(tag: string, rest: string): void {
    this.#hold = "";
    if (/\/[ \t]*>$/.test(tag)) return; // <note/>
    this.#sentences(this.#split.flush());
    this.#note = { title: titleOf(tag), body: "", marked: true };
    for (const c of rest) this.#step(c);
  }

  #close(): void {
    const { title, body, marked } = this.#note!;
    this.#note = null;
    this.#code = new Backticks();
    this.#out.push({ t: "note", title, body: body.replace(/^(?:[ \t]*\n)+/, "").trimEnd(), marked });
  }

  #plain(c: string): void {
    if (this.#note) this.#note.body += c;
    else {
      this.#code.push(c);
      this.#sentences(this.#split.push(c));
    }
  }

  #sentences(list: string[]): void {
    for (const text of list) {
      if (/^\s*(?:```|\|)/.test(text)) this.#out.push({ t: "note", title: NO_TITLE, body: text, marked: false });
      else this.#out.push({ t: "sentence", text });
    }
  }

  #take(): Piece[] {
    const out = this.#out;
    this.#out = [];
    return out;
  }
}

/** 백틱이 열려 있는가. 이어진 백틱의 수가 같은 것끼리 짝이다. 짝이 없는 백틱이 뒤의 표시까지 가리지 않게 줄이 바뀌면 닫는다. */
class Backticks {
  #run = 0;
  #inline = 0;
  /** 줄 처음의 ```로 연 코드 블록 */
  #block = false;
  #blank = true;
  #atStart = true;

  push(c: string): void {
    if (c === "`") {
      if (this.#run++ === 0) this.#atStart = this.#blank;
      return;
    }
    this.#end();
    if (c === "\n") [this.#inline, this.#blank] = [0, true];
    else if (c.trim() !== "") this.#blank = false;
  }

  get open(): boolean {
    this.#end();
    return this.#inline > 0;
  }

  #end(): void {
    const n = this.#run;
    if (n === 0) return;
    this.#run = 0;
    this.#blank = false;
    if (n >= 3 && this.#atStart) {
      this.#block = !this.#block;
      this.#inline = this.#block ? n : 0;
    } else if (this.#inline === 0) this.#inline = n;
    else if (this.#inline === n) this.#inline = 0;
  }
}

/** 속성의 값을 여는 따옴표가 아직 닫히지 않았는가. 값 안의 ">"는 표시의 끝이 아니다. */
function inQuote(tag: string): boolean {
  return /=\s*(?:"[^"]*|'[^']*|“[^”]*)$/.test(tag.replace(/=\s*(?:"[^"]*"|'[^']*'|“[^”]*”)/g, ""));
}

function titleOf(tag: string): string {
  const m = /\btitle\s*=\s*(?:"([^"]*)"|'([^']*)'|“([^”]*)”|["'“]?([^>\n]*))/i.exec(tag);
  const title = (m?.[1] ?? m?.[2] ?? m?.[3] ?? m?.[4] ?? "").replace(/\s+/g, " ").trim();
  return title === "" ? NO_TITLE : title.length > MAX_TITLE ? `${title.slice(0, MAX_TITLE)}…` : title;
}
