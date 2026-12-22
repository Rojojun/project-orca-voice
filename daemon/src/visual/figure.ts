// 그림 하나(show_html): 구역으로 나눈 HTML을 카드로 만들고, 말의 [[s2]] 표시를 카드의 구역에 잇는다(002-channels 5절).
import { escape } from "./render.ts";
import { sanitize } from "./sanitize.ts";

export type Figure = { title: string; sections: { id: string; heading: string; html: string }[] };

/** Claude가 지은 이름 그대로 두지 않고 차례대로 번호를 매긴다. 말에서 부를 때는 어느 쪽이든 찾는다. */
export function figureHtml({ sections }: Figure): string {
  return sections.map(({ heading, html }, i) => {
    const head = heading.trim() === "" ? "" : `<h3>${escape(heading.trim())}</h3>`;
    return `<section data-s="s${i + 1}">${head}${sanitize(html)}</section>`;
  }).join("");
}

/** 보이는 것이 하나도 없는 그림인가. 빈 카드를 띄우고 보라고 하지 않는다. */
export function isBlank({ sections }: Figure): boolean {
  return sections.every(({ html }) => {
    const safe = sanitize(html);
    return !/<(?:svg|div class="bars)/.test(safe) && safe.replace(/<[^>]*>|&nbsp;|\s/g, "") === "";
  });
}

/** 지금 화면에 있는 그림. 말이 가리키는 구역을 ov.focus의 번호로 바꾼다. */
export class Shown {
  #parts = new Map<string, string>();

  set(cardId: number, { sections }: Figure): void {
    this.#parts.clear();
    sections.forEach(({ id }, i) => this.#parts.set(id.trim().toLowerCase(), `c${cardId}-s${i + 1}`));
    sections.forEach((_, i) => this.#parts.has(`s${i + 1}`) || this.#parts.set(`s${i + 1}`, `c${cardId}-s${i + 1}`));
  }

  find(mark: string): string | undefined {
    return this.#parts.get(mark.trim().toLowerCase());
  }
}

const MARK = /\[\[\s*([^[\]\n]{1,40}?)\s*\]\]\s*/g;

/** 문장에서 [[s2]] 같은 표시를 뗀다. 소리로 읽지 않으며, 처음 것만 쓴다. */
export function unmark(sentence: string): { text: string; mark: string | undefined } {
  const mark = MARK.exec(sentence)?.[1];
  MARK.lastIndex = 0;
  return { text: mark === undefined ? sentence : sentence.replace(MARK, "").trim(), mark };
}
