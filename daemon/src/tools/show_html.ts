// show_html: 그림 하나를 화면에 더한다(설계 9절, 002-channels 5절). 모양은 카드의 틀이 정하므로 Claude는 뼈대만 적는다. 적을 글이 짧아 빨리 끝난다.
import { z } from "zod";
import { isBlank } from "../visual/figure.ts";
import type { Figure } from "../visual/figure.ts";

export const SHOW_HTML = {
  conclusion: z.string().trim().min(1).max(400).describe("그림이 말하는 결론 한두 문장. 방금 소리로 말한 결론을 그대로 적는다. 실패한 것과 그 때문에 하지 못한 것이 있으면 꼭 넣는다. 예고나 그림의 설명은 결론이 아니다."),
  title: z.string().min(1).max(200).describe("카드의 제목. 스무 자 안쪽"),
  sections: z.array(z.object({
    id: z.string().max(40).describe("s1, s2처럼 차례대로"),
    heading: z.string().max(200).describe("구역의 제목. 필요 없으면 빈 글"),
    html: z.string().max(60_000).describe("본문"),
  })).min(1).max(12).describe("하나에서 넷. 말로 따로 가리킬 것끼리 나눈다."),
};

export const SHOW_HTML_ABOUT = `그림을 만들어 사용자의 화면에 카드로 더한다. 흐름, 구조, 시간에 따른 변화처럼 그림이 있어야 보이는 것에만 쓴다. 부르기 바로 전에 결론을 말로 먼저 한다.
html은 짧게 쓴다. 글꼴, 색, 여백, 어두운 화면은 이미 정해져 있어 아래만으로 보기 좋게 나온다. 스크립트, <style>, 링크, 그림 파일, 바깥 주소는 지워진다. 직접 고른 색(#fff 등)도 지워진다.
- 차례와 흐름: <ol class="steps"><li><b>이름</b> 설명</li></ol>
- 나란히 견주기: <div class="row"><div class="box"><b>이름</b><p>설명</p></div></div>
- 크기와 변화: <div class="bars"><div><span>이름</span><i style="width:60%"></i><b>120ms</b></div></div> 가장 큰 값을 100%로 한다.
- 표: 보통의 <table>. 숫자 칸은 class="num"
- 상태: ok(됨), busy(하는 중), wait(답을 기다림), bad(실패), off(쉼)를 span, li, box의 class로. 예: <span class="bad">실패</span>
- 그 밖의 그림(갈라지는 흐름, 구조, 꺾은선): <svg viewBox="0 0 640 …">. 폭은 640으로 하고 글자는 14px 그대로 둔다. 한글 한 자를 15로 잡아 상자를 넉넉히 만들고 겹치지 않게 한다. 색은 var(--a), var(--b), var(--c), var(--mark), var(--line)과 위의 상태 이름만 쓴다. 화살촉은 defs의 marker로 만든다. 글은 <text>로만 쓴다.`;

/** 모두 더한 길이. 잘 만든 그림은 만 자를 넘지 않는다. */
const MAX_HTML = 100_000;

export type Draw = (figure: Figure) => Promise<{ ok: true } | { ok: false; why: string }>;

/** 결론을 아직 소리로 말하지 않았으면 데몬이 말하고 true */
export type Conclude = (conclusion: string) => boolean;

export async function showHtml({ conclusion, ...figure }: Figure & { conclusion: string }, draw: Draw | undefined, conclude: Conclude = () => false): Promise<{ ok: boolean; text: string; did?: string }> {
  // 그림을 띄우지 못해도 결론은 들려야 한다. 그래서 무엇보다 먼저 한다.
  const told = conclude(conclusion) ? `결론("${conclusion}")은 앱이 방금 소리로 말했다. ` : "";
  const r = await show(figure, draw);
  return { ...r, text: told + r.text };
}

async function show(figure: Figure, draw: Draw | undefined): Promise<{ ok: boolean; text: string; did?: string }> {
  if (!draw) return { ok: false, text: "지금은 화면에 그림을 띄울 수 없다. 그렇게 말하고 말로 설명한다." };
  if (figure.sections.reduce((n, s) => n + s.html.length, 0) > MAX_HTML) return { ok: false, text: "그림이 너무 커서 더하지 않았다. 꼭 필요한 것만 남겨 한 번만 다시 만들거나 말로 설명한다." };
  if (isBlank(figure)) return { ok: false, text: "보이는 것이 하나도 없는 그림이라 더하지 않았다. 스크립트, <style>, 바깥 그림은 지워진다. 설명에 적힌 태그로 한 번만 다시 만들거나 말로 설명한다." };
  const r = await draw(figure);
  if (!r.ok) return { ok: false, text: `그림을 화면에 띄우지 못했다. ${r.why} 화면에 있다고 말하지 말고, 띄우지 못했다고 한 문장으로 말한 뒤 꼭 알아야 할 것만 말로 한다. 다시 부르지 않는다.` };
  const parts = figure.sections.map((s, i) => `[[s${i + 1}]]${s.heading.trim() === "" ? "" : ` ${s.heading.trim().slice(0, 60)}`}`).join(", ");
  return {
    ok: true, did: "그림 하나를 화면에 더함",
    text: `그림이 화면에 더해졌다. 결론은 이미 말했으므로 되풀이하지 않고, 어디를 보면 되는지 한 문장만 말한다. 그 문장 맨 앞에 가리킬 구역의 표시를 붙이면 말할 때 그 구역이 강조된다. 표시는 소리로 읽히지 않는다: ${parts}.`,
  };
}
