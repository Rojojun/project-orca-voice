// 맞장구를 칠지 앞 대화만 보고 정하는 단순 규칙과, 받아 적은 글을 보고 이어 말할지 정하는 규칙(D14).
// 뗀 뒤 0.3초에는 새 말의 내용을 모른다. 그래서 앞 답이 끝났을 때 미리 정해 둔다.
import type { Mood } from "./phrases.ts";

export type Exchange = {
  user: string;
  answer: string;
  /** 이 답을 끊고 새로 말했다. */
  interrupted?: boolean;
  /** 이 말에 맞장구를 쳤다. */
  cued?: boolean;
};

export type Cue = Mood | "none";

/** 되돌리기 어려운 일. 이 이야기를 하는 동안에는 가볍게 맞장구치지 않는다. */
const RISKY = /승인|푸시|push|삭제|지워|지울|지우|커밋|commit|배포|머지|merge|병합|리베이스|rebase|되돌리기 어려|전송|보낼까/i;
/** 위험한 작업의 이름이 나와도, 시키는 말이 아니라 뜻이나 방법을 묻는 말 */
const EXPLAIN = /언제|무엇|뭐|왜|어떻게|설명|차이/;
/** 불만이나 지적 */
const UPSET = /아니(?:야|라|지|거든|,|\.| )|그게 아니|틀렸|틀린|잘못|왜 (?:자꾸|또|안|이렇게|아직)|답답|짜증|이상하|엉뚱|못 알아|말고|지 ?마|말아|하지 말|그만|별로|느려|느리|실망|또 (?:그러|안|틀)|몇 번(?:을|이나|째)/;
/** 속상하거나 심각한 이야기 */
const SAD = /속상|우울|슬프|슬퍼|슬펐|힘들|망쳤|망쳐|돌아가셨|아프|아파|기분이 (?:많이 |너무 |좀 )?안 좋/;
/** 설명이나 조사를 부탁하는 말 */
const ASKING = /알려|설명|찾아|봐 ?줘|봐 ?줄|읽어|살펴|확인해|정리해|요약|비교|어떻게|왜|뭐|무엇|어디|어느|얼마|몇|언제|누가|어때|\?/;

/** 답이 물음으로 끝났으면 다음 말은 대개 짧은 대답이나 선택이다. */
const isQuestion = (answer: string): boolean => /[?？]["'”’)]*\s*$/.test(answer) || /(?:까요|나요|가요|래요|주세요)[.\s]*$/.test(answer.trim());

/** 어떤 판단도 뒤집을 수 없는 경우. 여기에 걸리면 맞장구를 치지 않는다. */
export function mustBeQuiet(history: Exchange[]): boolean {
  const last = history.at(-1);
  if (!last) return false;
  return (
    last.interrupted === true ||
    isQuestion(last.answer) ||
    RISKY.test(last.user) || (RISKY.test(last.answer) && !EXPLAIN.test(last.user)) ||
    UPSET.test(last.user) || SAD.test(last.user) ||
    (last.cued === true && last.user.length <= 14 && last.answer.length <= 40)
  );
}

export function ruleCue(history: Exchange[]): Cue {
  if (mustBeQuiet(history)) return "none";
  const last = history.at(-1);
  if (!last) return "think"; // 첫 말은 대개 부탁이나 물음이다.
  if (ASKING.test(last.user)) return "think";
  if (last.user.length <= 14) return "none"; // 인사나 짧은 말이 오가는 중
  return "listen";
}

/** 그만두라거나 안 된다는 말 */
const NAY = /취소|됐어|안 ?돼|안 ?된|안 ?해|필요 ?없|멈춰|중지|관둬|놔둬|냅둬|스톱/;
/** 하던 말이 끊긴 꼴 */
const CUT = /(?:그리고|그래서|근데|는데|인데|니까|지만|려고|해서|면서|거나|하고|을|를|랑|(?:^|\s)(?:음|어|그|저|이))$|[,…]$|\.\.$/;

/** 지금 한 말에 맞장구를 쳐도 되는가(D14). 먼저 끝난 인식기의 글이라 틀릴 수 있으므로, 조금이라도 걸리면 치지 않는다. */
export function cueFits(text: string): boolean {
  const t = text.trim();
  return t.replace(/[^\p{L}\p{N}]/gu, "").length > 5 && ![BRIEF, NAY, UPSET, SAD, RISKY, CUT].some((r) => r.test(t));
}

/** 짧은 대답, 인사, 멈추라는 말. 답도 짧으므로 채우지 않는다. */
const BRIEF = /^(?:응|어|네|예|아니|아니요|아냐|그래|좋아|좋아요|맞아|맞아요|알겠어|알겠어요|알았어|고마워|고마워요|고맙습니다|감사합니다|안녕|안녕하세요|됐어|됐어요|괜찮아|괜찮아요|그만|멈춰|취소|수고했어|잘했어|오케이|ok|첫 번째|두 번째|둘 다)(?:[\s,.!~]+(?:그거|그걸로|해|해 줘|해줘|그렇게|고마워|됐어|알겠어|좋아|줘))*[\s.!~]*$/i;

/** 글이 나온 뒤: 본답이 늦을 때 이어 말할 만한 말인가 */
export function worthTalking(text: string): boolean {
  const t = text.trim();
  if (BRIEF.test(t) || SAD.test(t) || (RISKY.test(t) && !EXPLAIN.test(t))) return false;
  if (UPSET.test(t) && !ASKING.test(t)) return false;
  return t.length > 8 || ASKING.test(t);
}

/** 고민이나 생각을 말했는가(D30). 시킨 것이 아니므로 "진행하고 있습니다" 같은 말을 하지 않는다. */
const WORRY = /고민|망설|[가-힣]까(?: ?(?:요|싶|해|하는|생각|말까))?[\s.?!]*$|까 (?:싶|고민|생각|말까)|어떨까|(?:나을|좋을|맞을|편할|될) 것 같|(?:것|거) 같은데|좋겠다|싶(?:네|은데|다|어)|모르겠|느낌이|생각이? (?:들|중)|지 않나|려나|긴 ?한데|의심/;

export function isWorry(text: string): boolean {
  return WORRY.test(text.trim()) || VENT.test(text);
}

/** 하소연 */
const VENT = /지치|지친|지쳤|지겹|지긋|피곤|귀찮|질려|질렸|질린|막막|버겁|버거워|괴롭|괴로|스트레스|미치겠|허무|불안(?!정)|걱정|정이 (?:안|떨어)|의욕|하기 싫|재미가? 없|한숨/;
/** 무엇을 해 달라고 분명히 시키거나 묻는 말. 불만이 섞여도 할 일이 있다. */
const REQUEST = /알려|설명|찾아|봐 ?줘|봐 ?줄|읽어|살펴|확인해|정리해|요약|비교해|보여/;

/** 불만, 하소연, 하지 말라는 말인가. 할 일이 없으므로 무엇을 살펴본다고 하지 않는다(reviews/095-r1.md 지시 2). */
export function isGripe(text: string): boolean {
  const t = text.trim();
  return [UPSET, NAY, SAD, VENT].some((r) => r.test(t)) && !REQUEST.test(t);
}
