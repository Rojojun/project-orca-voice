// "로그인 워커", "그 워커"가 무엇을 가리키는지 정한다(설계 6절 "대상이 모호할 때").
// 상태를 바꾸는 일(change)은 대상이 정확히 하나로 정해질 때만 정해 주고, 아니면 후보를 돌려준다.
// 읽기만 하는 일은 소리가 비슷한 후보가 하나일 때도 정해 준다.
import { bare } from "../stt/normalize.ts";

export type Target = {
  /** 명령에 넣는 번호: term_…, ctx_…, orca_session_id:…, 작업 공간의 id */
  id: string;
  /** live는 떠 있는 에이전트, finished는 끝난 워커, terminal은 에이전트가 없는 터미널 */
  kind: "live" | "finished" | "terminal" | "workspace";
  /** 말할 때 쓰는 이름 */
  name: string;
  /** 그 밖에 부를 수 있는 이름 */
  aka: string[];
};

export type Resolution<T extends Target> =
  | { ok: true; target: T; how: "id" | "name" | "similar" | "recent" | "only" }
  /** finished: 하나로 정해졌지만 이미 끝나서 시킬 수 없다. */
  | { ok: false; why: "none" | "many" | "unsure" | "no_recent" | "finished"; candidates: T[] };

const RECENT_MS = 10 * 60_000;

/** 최근에 하나로 정해진 대상. 10분이 지나면 잊는다. */
export class Recent {
  #at = new Map<string, number>();
  #now: () => number;

  constructor(now: () => number = () => performance.now()) {
    this.#now = now;
  }

  note(id: string): void {
    this.#at.delete(id); // 순서를 새로 매긴다.
    this.#at.set(id, this.#now());
  }

  /** 가장 최근 것부터 */
  ids(): string[] {
    const now = this.#now();
    for (const [id, at] of this.#at) if (now - at >= RECENT_MS) this.#at.delete(id);
    return [...this.#at.keys()].reverse();
  }
}

/** 무엇인지 말해 주지 않는 낱말 */
const GENERIC = "워커|에이전트|세션|터미널|탭|창|작업공간|작업|공간|워크트리|폴더|worker|agent|session|terminal|worktree|workspace";
const POINTING = "그|이|저|그거|이거|저거|그것|이것|걔|얘|쟤|방금|아까|해당|그쪽|이쪽";
const SKIP = new RegExp(`^(?:${GENERIC}|${POINTING})$`, "i");
const GENERIC_TAIL = new RegExp(`(?<=[\\p{L}\\p{N}]{2})(?:${GENERIC})$`, "iu");

const KINDS = ["live", "finished", "terminal", "workspace"] as const;

/** "빌드 워커"라고 하면 에이전트를 말한 것이다. 이름이 비슷한 터미널이나 작업 공간을 고르지 않는다. */
const AGENT = /워커|에이전트|worker|agent/i;
const isAgent = (t: Target): boolean => t.kind === "live" || t.kind === "finished";

/** change의 후보는 떠 있는 에이전트뿐이다. 끝난 워커는 "끝났다"고 알려 주려고만 본다. */
export function resolve<T extends Target>(ref: string, targets: readonly T[], change: boolean, recent: Recent): Resolution<T> {
  const agents = targets.filter(isAgent);
  const pool = change ? agents.filter((t) => t.kind === "live") : AGENT.test(ref) ? agents : [...targets];
  const byId = (change ? agents : targets).find((t) => t.id === ref.trim());
  if (byId) return settle(byId, "id", change);

  const whole = bare(ref);
  const exact = firstKind(pool.filter((t) => whole !== "" && names(t).some((n) => bare(n) === whole)));
  if (exact.length > 0) return pick(exact, "name");

  const words = ref.normalize("NFC").split(/[^\p{L}\p{N}]+/u)
    .filter((w) => w !== "" && !SKIP.test(w)).map((w) => w.replace(GENERIC_TAIL, "").toLowerCase());
  if (words.length === 0) return byRecent(change ? agents : pool, change, recent);

  const named = firstKind(pool.filter((t) => names(t).some((n) => includesAll(n, words))));
  if (named.length > 0) {
    const same = named.filter((t) => names(t).some((n) => bare(n) === words.join(""))); // "로그인"과 "로그인 버그"가 있을 때의 "로그인 워커"
    return pick(same.length > 0 ? same : named, "name");
  }

  const similar = pool.filter((t) => names(t).some((n) => soundsLike(n, words)));
  if (similar.length === 0) {
    const done = change ? agents.filter((t) => t.kind === "finished" && names(t).some((n) => includesAll(n, words))) : [];
    if (done.length > 0) return { ok: false, why: "finished", candidates: done };
    return { ok: false, why: "none", candidates: pool.filter((t) => t.kind === "live") };
  }
  if (change) return { ok: false, why: "unsure", candidates: similar };
  return pick(similar, "similar");
}

const names = (t: Target): string[] => [t.name, ...t.aka];

function settle<T extends Target>(t: T, how: "id" | "recent", change: boolean): Resolution<T> {
  return change && t.kind !== "live" ? { ok: false, why: "finished", candidates: [t] } : { ok: true, target: t, how };
}

function pick<T extends Target>(found: T[], how: "name" | "similar"): Resolution<T> {
  return found.length === 1 ? { ok: true, target: found[0]!, how } : { ok: false, why: "many", candidates: found };
}

/** 떠 있는 에이전트가 맞으면 끝난 워커나 작업 공간은 보지 않는다. */
function firstKind<T extends Target>(found: T[]): T[] {
  const kind = KINDS.find((k) => found.some((t) => t.kind === k));
  return found.filter((t) => t.kind === kind);
}

/** "그 워커". 최근에 말한 대상이 하나뿐일 때만 정해진다. */
function byRecent<T extends Target>(pool: T[], change: boolean, recent: Recent): Resolution<T> {
  const found = recent.ids().flatMap((id) => pool.find((t) => t.id === id) ?? []);
  if (found.length === 1) return settle(found[0]!, "recent", change);
  if (found.length > 1) return { ok: false, why: "many", candidates: found };
  const live = pool.filter((t) => t.kind === "live");
  if (live.length === 1 && !change) return { ok: true, target: live[0]!, how: "only" };
  return { ok: false, why: "no_recent", candidates: live };
}

// ---- 이름 견주기 ----

/** 말한 낱말이 모두 이름 속 낱말의 첫머리에서 시작하는가. 중간에서 시작하면("로그인"과 "블로그 인덱스") 같은 이름으로 보지 않는다. */
function includesAll(name: string, words: string[]): boolean {
  if (words.join("").length < 2) return false; // 한 글자는 아무 데나 들어 있다.
  const parts = name.normalize("NFC").toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((p) => p !== "");
  const tails = parts.map((_, i) => parts.slice(i).join("")); // 붙여 말한 "로그인버그"도 찾는다.
  return words.every((w) => tails.some((t) => t.startsWith(w) && !(/\d$/.test(w) && /\d/.test(t[w.length] ?? "")))); // "1"은 "15단계"가 아니다.
}

/** 자모로 풀어 이름의 어느 한 부분과 다섯에 하나까지만 다르면 비슷하다. "노그인"과 "로그인" */
function soundsLike(name: string, words: string[]): boolean {
  const said = words.join("");
  const numbers: string[] = name.match(/\d+/g) ?? [];
  if ((said.match(/\d+/g) ?? []).some((n) => !numbers.includes(n))) return false; // 숫자는 비슷한 것이 없다.
  const want = [...said.normalize("NFD")];
  const allowed = Math.floor(want.length / 5);
  return allowed > 0 && distanceWithin([...bare(name).normalize("NFD")], want) <= allowed;
}

/** want를 text의 가장 비슷한 부분으로 바꾸는 데 드는 편집 횟수 */
function distanceWithin(text: string[], want: string[]): number {
  let row = want.map((_, i) => i + 1); // text를 하나도 쓰지 않았을 때
  let best = row.at(-1)!;
  for (const c of text) {
    const next: number[] = [];
    for (let i = 0; i < want.length; i++) {
      const diagonal = i === 0 ? 0 : row[i - 1]!; // 어디서 시작하든 비용이 없다.
      const left = i === 0 ? 0 : next[i - 1]!;
      next.push(Math.min(diagonal + (want[i] === c ? 0 : 1), row[i]! + 1, left + 1));
    }
    row = next;
    best = Math.min(best, row.at(-1)!);
  }
  return best;
}
