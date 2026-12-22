// 그림의 결론을 이미 소리로 말했는가(reviews/095-r1.md 지시 1). 말하지 않았으면 데몬이 대신 말하고, 말했으면 되풀이하지 않는다.

/** "찾아보겠습니다", "그려 보겠습니다" 같은 예고는 결론이 아니다. */
const FORECAST = /겠(?:습니다|어요|군요)[.!]?\s*$/;
/** 실패나 하지 못한 일. 결론에 있는데 말한 적이 없으면, 나머지가 비슷해도 말하지 않은 것이다. */
const BAD = /실패|멈[추췄춰]|막[혀히힌]|못[했하]|오류|중단|끊[겼기어]|않았|안 ?됐|되지 않|건너뛰|빠[졌진]/;
/** 어느 문장에나 있어 견주는 데 도움이 되지 않는 두 글자 */
const COMMON = new Set(["습니", "니다", "있습", "입니", "했습", "었습", "였습", "됩니", "합니", "에서", "으로", "이고", "하고", "지만", "는데"]);
/** 결론의 두 글자 조각 가운데 이만큼을 이미 말했으면 말한 것이다. */
const ENOUGH = 0.5;

function pairs(s: string): Set<string> {
  const words = s.toLowerCase().replace(/\[\[[^\]]*\]\]/g, "").split(/[^\p{L}\p{N}]+/u);
  return new Set(words.flatMap((w) => Array.from({ length: Math.max(0, w.length - 1) }, (_, i) => w.slice(i, i + 2))).filter((p) => !COMMON.has(p)));
}

/** spoken은 이 턴에 말한 문장들이다. */
export function alreadySaid(conclusion: string, spoken: string[]): boolean {
  const told = spoken.filter((s) => !FORECAST.test(s.trim())).join(" ");
  if (told === "" || (BAD.test(conclusion) && !BAD.test(told))) return false;
  const [want, have] = [pairs(conclusion), pairs(told)];
  return want.size > 0 && [...want].filter((p) => have.has(p)).length / want.size >= ENOUGH;
}
