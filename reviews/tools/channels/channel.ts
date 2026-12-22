// 시제품: 주 모델의 글자 스트림을 음성과 글로 나눈다. 음성은 그대로 SentenceSplitter로 간다.
export type Out = { t: "voice"; s: string } | { t: "note"; title: string; body: string; closed: boolean };
const OPEN = /^<\s*note\b([^>\n]*)>/i, CLOSE = /<\s*\/\s*note\s*>/i, MAYBE = /^<(?:\s*(?:\/\s*)?(?:n(?:o(?:t(?:e[^>\n]*)?)?)?)?)?$/i, STRAY = /^<\s*\/\s*note\s*>/i;
export class ChannelSplitter {
  #buf = ""; #note: { title: string; body: string } | null = null;
  push(d: string): Out[] { this.#buf += d; return this.#run(false); }
  /** 글 블록이 끝났다. 닫지 않은 글은 거기까지를 글로 본다. */
  flush(): Out[] { return this.#run(true); }
  #run(end: boolean): Out[] {
    const out: Out[] = [];
    for (;;) {
      if (this.#note) {
        const m = CLOSE.exec(this.#buf);
        if (m) { out.push({ t: "note", title: this.#note.title, body: this.#buf.slice(0, m.index).trim(), closed: true }); this.#buf = this.#buf.slice(m.index + m[0].length); this.#note = null; continue; }
        if (end) { out.push({ t: "note", title: this.#note.title, body: this.#buf.replace(/<[^>\n]*$/, "").trim(), closed: false }); this.#buf = ""; this.#note = null; }
        return out;
      }
      const i = this.#buf.indexOf("<");
      if (i < 0) { if (this.#buf) out.push({ t: "voice", s: this.#buf }); this.#buf = ""; return out; }
      if (i > 0) { out.push({ t: "voice", s: this.#buf.slice(0, i) }); this.#buf = this.#buf.slice(i); continue; }
      const o = OPEN.exec(this.#buf), c = STRAY.exec(this.#buf);
      if (o) { const t = /title\s*=\s*(?:"([^"]*)"|'([^']*)'|“([^”]*)”)/.exec(o[1]!); this.#note = { title: (t?.[1] ?? t?.[2] ?? t?.[3] ?? "").trim() || "메모", body: "" }; this.#buf = this.#buf.slice(o[0].length); continue; }
      if (c) { this.#buf = this.#buf.slice(c[0].length); continue; }
      if (MAYBE.test(this.#buf)) { if (end) this.#buf = ""; return out; } // 태그가 다 올 때까지 소리로 내지 않는다.
      out.push({ t: "voice", s: "<" }); this.#buf = this.#buf.slice(1);
    }
  }
}
