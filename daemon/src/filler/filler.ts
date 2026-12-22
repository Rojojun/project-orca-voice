// 공백 채우기(설계 7절, SoT D12·D14·D17·D29·D32). 1층은 뗀 직후의 짧은 맞장구, 2층은 본답이 늦을 때의 스몰톡,
// 3층은 말 사이의 작은 진행음이다. 진행음이 침묵을 1초 안으로 막으므로, 말은 드문드문 해도 된다.
// 무엇을 언제 말할지만 정한다. 재생 순서와 본답에 넘기는 일은 대기열과 재생기가 한다.
import { isGripe, isWorry, mustBeQuiet, ruleCue, worthTalking } from "./cue.ts";
import type { Cue, Exchange } from "./cue.ts";
import { checkTalk, field } from "./haiku.ts";
import { ALL, BUSY, CUES, DRAWING, LONG, Picker, THINKING, WAITING, WORKING, WRITING } from "./phrases.ts";
import type { PhraseStore } from "./phrases.ts";

/** 말이 끝나고 이만큼 조용하면 첫 스몰톡을 한다. 다만 본답이 막 나올 수 있는 때(FLOOR_MS)에는 진행음만 낸다. */
const FIRST_QUIET_MS = 700;
/** 도구를 쓰지 않으면 알아들은 뒤 이만큼은 스몰톡을 시작하지 않는다(설계 7절). 대부분의 본답은 이 안에 문장이 나온다. */
const FLOOR_MS = 1_500;
/** 본답의 글자가 나오는 중이면 첫 문장을 이때까지, 부탁한 스몰톡이 오는 중이면 그것을 이때까지 기다린다. */
const TEXT_FLOOR_MS = 2_000;
const TALK_FLOOR_MS = 2_200;
/** 본답의 글자가 나오기 시작했으면 곧 문장이 온다. 그때부터 이만큼은 기다린다. */
const TEXT_GRACE_MS = 900;
/**
 * 두 번째부터의 간격. 한 번 말한 뒤에는 한 번만 일찍 잇고 점점 벌린다. 같은 뜻의 말이 자주 나오면 귀찮고, 새로 알려 줄 것도 없다.
 * 하는 일이 바뀌면 알려 줄 것이 생기므로 3.5초로 돌아간다.
 */
const NEXT_QUIET_MS = [900, 3_500, 6_000, 9_000, 12_000];
const CHANGED = 1;
/** 채울 만한 말이 아니면(짧은 대답, 불만) 말은 이만큼 늦춘다. */
const UNWORTHY_MS = 3_500;
/** 아무 소리도 없이 이만큼 지나면 진행음을 낸다. 재생이 시작되는 시간을 더해도 1초를 넘지 않는다(D32). */
const PULSE_MS = 900;
/** 말이 이 안에 나오면 진행음을 내지 않는다. 바로 붙어 나오면 말의 앞머리처럼 들린다. */
const NEAR_MS = 100;
/** 오래 걸린다고 말한 뒤에는 사용자가 이미 알므로 뜸하게 낸다(설계 7절). */
const LONG_PULSE_MS = 4_000;
const LONG_MS = 60_000;
/** 받아 적기가 이보다 오래 걸리면 진행음도 그친다. 끝난 것을 놓쳤을 때 끝없이 내지 않게 한다. */
const HEARING_MS = 20_000;
const HISTORY = 3;

export type FillerDeps = {
  store: PhraseStore;
  ask: (body: object, signal?: AbortSignal) => Promise<string | null>;
  /** 상태 기계에 공백 문장을 넣는다. 말할 때가 아니면 상태 기계가 버린다. */
  say: (turnId: string, text: string) => void;
  /** 맞장구를 대기열에 바로 넣는다. */
  playCue: (turnId: string, text: string) => void;
  /** 작은 진행음을 대기열에 바로 넣고 그 번호를 돌려준다. 받지 않았으면 null */
  pulse: (turnId: string) => string | null;
  /** 문장의 소리를 미리 만든다. 준비되면 true */
  warm: (text: string, signal: AbortSignal) => Promise<boolean>;
  metric: (m: FillerMetric) => void;
  now?: () => number;
  random?: () => number;
};

export type FillerMetric =
  | { ev: "cue"; at: number; turnId: string; cue: Cue; from: "haiku" | "rule"; played: boolean }
  | { ev: "filler"; at: number; turnId: string; from: "haiku" | "stored" | "still" };

type Turn = {
  id: string;
  user: string;
  startedAt: number;
  answer: string;
  cued: boolean;
  worth: boolean;
  /** 고민이나 생각을 말했다. 일을 하는 것처럼 말하지 않는다(D30). */
  worry: boolean;
  /** 불만, 하소연, 하지 말라는 말이다. */
  gripe: boolean;
  /** 다음 간격(NEXT_QUIET_MS의 자리) */
  step: number;
  said: string[];
  done: string[];
  tool: string | null;
  textAt: number | null;
  /** 준비된 스몰톡 */
  talk: string | null;
  asking: AbortController | null;
};

export class Filler {
  #d: Required<FillerDeps>;
  #picker: Picker;
  #history: Exchange[] = [];
  #cue: { cue: Cue; from: "haiku" | "rule" } = { cue: ruleCue([]), from: "rule" };
  #judging: AbortController | null = null;
  #cuedTurn = "";
  #turn: Turn | null = null;
  /** 마지막으로 끝난 턴 */
  #last: Turn | null = null;
  #on = false;
  #timer: NodeJS.Timeout | undefined;
  /** 재생 중이거나 기다리는 소리 */
  #sounds = new Set<string>();
  /** 진행음이 아닌 소리가 끝난 때 */
  #quietSince = 0;
  /** 진행음까지 모든 소리가 끝난 때 */
  #silentSince = 0;
  #pulses = new Set<string>();
  #pulseTimer: NodeJS.Timeout | undefined;
  /** 다음 스몰톡을 할 때 */
  #talkDue = Infinity;
  /** 받아 적는 중인 말의 턴. 턴이 시작되기 전에도 진행음을 낸다. */
  #hearing: { id: string; at: number } | null = null;
  /** 먼저 끝난 인식기의 글로 미리 시작한 턴. 진짜 글이 비슷하면 부탁해 둔 스몰톡을 이어받는다. */
  #early: Turn | null = null;
  /** 다른 음성을 붙잡아 두었다. 그동안 스몰톡을 새로 시작하지 않는다. */
  #held = false;
  #fills = 0;
  #disposed = false;

  constructor(deps: FillerDeps) {
    this.#d = { now: Date.now, random: Math.random, ...deps };
    this.#picker = new Picker(this.#d.random);
  }

  // ---- 1층: 맞장구 ----

  /** 뗀 직후. fits는 방금 한 말에 맞장구를 쳐도 되는가(cueFits). 안 되면 말없이 듣기만 한 것으로 둔다. */
  released(turnId: string, fits = true): boolean {
    if (!fits) this.#d.metric({ ev: "cue", at: this.#d.now(), turnId, cue: "none", from: "rule", played: false });
    const played = fits && this.#release(turnId);
    this.#hearing = { id: turnId, at: this.#d.now() };
    this.#planPulse();
    return played;
  }

  /** 빠른 인식기의 글이 먼저 왔다. 스몰톡을 만드는 데 1초가 넘게 걸리므로 이때 부탁해야 첫 말에 쓸 수 있다. */
  guess(user: string): void {
    if (this.#hearing === null || this.#early !== null || !worthTalking(user)) return;
    this.#early = this.#newTurn(this.#hearing.id, user);
    this.#request(this.#early);
  }

  /** 미리 부탁한 것을 버린다. */
  #forget(): void {
    this.#early?.asking?.abort();
    this.#early = null;
  }

  #release(turnId: string): boolean {
    const { cue, from } = this.#cue;
    const texts = cue === "none" ? [] : CUES[cue].filter((t) => this.#d.store.get(t) !== undefined);
    const text = this.#picker.pick(texts);
    this.#d.metric({ ev: "cue", at: this.#d.now(), turnId, cue, from, played: text !== undefined });
    if (text === undefined) return false;
    this.#cuedTurn = turnId;
    this.#d.playCue(turnId, text);
    return true;
  }

  /** 앞 대화로 다음 맞장구를 정해 둔다. 규칙으로 먼저 정하고, Haiku의 답이 오면 바꾼다. */
  #judge(): void {
    this.#judging?.abort();
    this.#cue = { cue: ruleCue(this.#history), from: "rule" };
    if (mustBeQuiet(this.#history)) return;
    const judging = (this.#judging = new AbortController());
    const history = this.#history.map(({ user, answer }) => ({ user, answer: answer.slice(0, 300) }));
    void this.#d.ask({ ask: "cue", history }, judging.signal).then((r) => {
      const cue = /^(think|listen|none)$/.exec(field(r, "cue") ?? "")?.[1] as Cue | undefined;
      if (cue && !judging.signal.aborted) this.#cue = { cue, from: "haiku" };
    });
  }

  // ---- 턴 ----

  begin(turnId: string, user: string): void {
    this.#end();
    this.#hearing = null;
    const turn = this.#newTurn(turnId, user);
    const early = this.#early;
    if (turn.worth && early?.id === turnId && early.worry === turn.worry && early.gripe === turn.gripe && alike(early.user, user)) {
      this.#turn = Object.assign(early, { user, startedAt: turn.startedAt });
      this.#early = null;
      return;
    }
    this.#forget();
    this.#turn = turn;
    if (turn.worth) this.#request(turn);
  }

  #newTurn(id: string, user: string): Turn {
    return {
      id, user, startedAt: this.#d.now(), answer: "", cued: this.#cuedTurn === id, worth: worthTalking(user), worry: isWorry(user), gripe: isGripe(user),
      step: 0, said: [], done: [], tool: null, textAt: null, talk: null, asking: null,
    };
  }

  /** 상태 기계의 filler 효과 */
  set(on: boolean, turnId: string): void {
    this.#on = on && this.#turn?.id === turnId;
    if (!this.#on) this.#cancelTalk();
    this.#plan();
  }

  text(turnId: string, delta: string): void {
    const t = this.#turn;
    if (t?.id !== turnId) return;
    t.answer += delta;
    t.textAt ??= this.#d.now();
    this.#plan();
  }

  tool(turnId: string, name: string): void {
    this.#doing(turnId, TOOLS[name] ?? "자료 찾기");
  }

  /** 화면에 보일 글을 쓰기 시작했다. 그동안에는 본답의 음성이 나오지 않는다. */
  writing(turnId: string): void {
    this.#doing(turnId, WRITE);
  }

  #doing(turnId: string, what: string): void {
    const t = this.#turn;
    if (t?.id !== turnId) return;
    if (t.tool !== null) t.done.push(t.tool);
    t.tool = what;
    t.textAt = null; // 끝나야 다음 음성이 나온다.
    t.worth = true;
    t.step = Math.min(t.step, CHANGED);
    this.#plan();
  }

  /** 본답의 문장이 대기열에 들어갔다. 만들던 스몰톡은 본답의 합성을 늦추므로 바로 그만둔다. */
  mainQueued(): void {
    this.#cancelTalk();
  }

  finished(turnId: string): void {
    const t = this.#turn;
    if (t?.id !== turnId) return;
    this.#remember(false);
    this.#end();
    this.#judge();
  }

  interrupted(turnId: string): void {
    if (this.#turn?.id !== turnId) return;
    this.#remember(true);
    this.#end();
    this.#judge();
  }

  #remember(interrupted: boolean): void {
    const t = this.#turn!;
    this.#last = t;
    this.#history = [...this.#history, { user: t.user, answer: t.answer, cued: t.cued, interrupted }].slice(-HISTORY);
  }

  #end(): void {
    this.#cancelTalk();
    this.#on = false;
    this.#turn = null;
    clearTimeout(this.#timer);
    clearTimeout(this.#pulseTimer);
  }

  // ---- 소리 ----

  queued(id: string): void {
    if (!id.endsWith("-cue")) this.#hearing = null; // 맞장구 뒤에 다른 말이 왔다. 알아듣지 못했다는 안내다.
    this.#sounds.add(id);
    this.#plan();
  }

  /** 앱이 재생을 시작했다. 진행음이 아니면 보관했다가 다시 재생하는 문장일 수 있다. */
  started(id: string): void {
    this.#sounds.add(id);
    this.#plan();
  }

  ended(id: string): void {
    if (!this.#sounds.delete(id)) return;
    const now = this.#d.now();
    if (this.#sounds.size === 0) this.#silentSince = now;
    if (!this.#pulses.delete(id)) this.#quietSince = now;
    this.#plan();
  }

  /** 대기열을 비웠거나 보관했다. 다시 재생하면 queued()로 돌아온다. */
  cleared(): void {
    this.#sounds.clear();
    this.#pulses.clear();
    this.#plan();
  }

  /** 사용자가 누르거나 뗐다. */
  hushed(at: number): void {
    this.#hearing = null;
    this.#forget();
    this.#quietSince = this.#silentSince = at;
    this.cleared();
  }

  /** 붙잡아 둔 음성이 생기거나 없어졌다(002-channels 6절). 붙잡는 쪽이 부른다. 그동안에도 진행음은 낸다. */
  hold(on: boolean): void {
    if (this.#held && !on) this.#quietSince = this.#d.now();
    this.#held = on;
    this.#plan();
  }

  get busy(): boolean {
    return this.#turn !== null || this.#sounds.size > 0;
  }

  // ---- 2층: 스몰톡 ----

  #plan(): void {
    clearTimeout(this.#timer);
    const t = this.#turn;
    this.#talkDue = Infinity;
    if (this.#on && t && this.#sounds.size === 0 && !this.#held && !this.#disposed && !t.said.includes(LONG)) this.#talkIn(t, this.#talkAt(t));
    this.#planPulse();
  }

  #talkIn(t: Turn, at: number): void {
    this.#talkDue = at;
    this.#timer = setTimeout(() => this.#talk(t), Math.max(0, at - this.#d.now()));
  }

  #talkAt(t: Turn): number {
    if (!t.worth) return this.#quietSince + UNWORTHY_MS;
    if (t.said.length > 0) {
      const at = this.#quietSince + NEXT_QUIET_MS[Math.min(t.step, NEXT_QUIET_MS.length - 1)]!;
      return t.textAt === null ? at : Math.max(at, t.textAt + TEXT_GRACE_MS);
    }
    const at = this.#quietSince + FIRST_QUIET_MS;
    if (t.tool !== null && t.textAt === null) return at;
    const floor = t.textAt !== null ? Math.min(Math.max(t.startedAt + FLOOR_MS, t.textAt + TEXT_GRACE_MS), Math.max(t.startedAt + TEXT_FLOOR_MS, t.textAt)) : t.startedAt + (t.asking ? TALK_FLOOR_MS : FLOOR_MS);
    return Math.max(at, floor);
  }

  #planPulse(): void {
    clearTimeout(this.#pulseTimer);
    const turnId = this.#hearing?.id ?? (this.#on ? this.#turn?.id : undefined);
    if (turnId === undefined || this.#sounds.size > 0 || this.#disposed) return;
    const at = this.#silentSince + (this.#turn?.said.includes(LONG) ? LONG_PULSE_MS : PULSE_MS);
    if (this.#hearing === null && this.#talkDue <= at + NEAR_MS) return; // 말이 침묵을 메운다.
    this.#pulseTimer = setTimeout(() => {
      if (this.#hearing !== null && this.#d.now() - this.#hearing.at > HEARING_MS) return;
      const id = this.#d.pulse(turnId);
      if (id === null) return;
      this.#pulses.add(id);
      this.#sounds.add(id);
      this.#plan(); // 진행음이 끝난 뒤에 말한다.
    }, Math.max(0, at - this.#d.now()));
  }

  #talk(t: Turn): void {
    if (this.#turn !== t || !this.#on) return;
    let from: "haiku" | "stored" = "stored";
    let text: string | undefined;
    if (this.#d.now() - t.startedAt > LONG_MS) text = LONG;
    else if (t.talk !== null) {
      text = t.talk;
      from = "haiku";
      t.talk = null;
    } else {
      const fits = t.tool === null ? (aimless(t) ? THINKING : WAITING) : t.tool === WRITE ? WRITING : t.tool === DRAW ? DRAWING : FILES.has(t.tool) ? WORKING : LOOKS.has(t.tool) ? WAITING : BUSY;
      const pool = fits.filter((x) => !t.said.includes(x) && this.#d.store.get(x) !== undefined);
      text = this.#picker.pick(pool);
    }
    if (text === undefined) {
      // 할 말을 다 했다. 새 스몰톡이 오거나 60초가 될 때까지 조용히 기다린다.
      this.#talkIn(t, t.startedAt + LONG_MS + 1);
      this.#planPulse();
      return;
    }
    if (t.said.length > 0) t.step++;
    t.said.push(text);
    this.#d.metric({ ev: "filler", at: this.#d.now(), turnId: t.id, from });
    this.#d.say(t.id, text);
    if (t.asking === null) this.#request(t);
    if (this.#sounds.size > 0) return;
    this.#talkDue = Infinity; // 상태 기계가 받지 않았다. 진행음은 이어 간다.
    this.#planPulse();
  }

  /** 본답의 글은 왔지만 소리가 아직이다. 저장한 말을 고른다. */
  still(turnId: string): string | undefined {
    if (this.#held) return undefined;
    const t = this.#turn ?? this.#last; // 글이 다 온 뒤라 턴은 이미 끝났을 수 있다.
    const text = this.#picker.pick((t?.id === turnId && aimless(t) ? THINKING : WAITING).filter((x) => this.#d.store.get(x) !== undefined));
    if (text === undefined) return undefined;
    this.#d.metric({ ev: "filler", at: this.#d.now(), turnId, from: "still" });
    return this.#d.store.get(text);
  }

  /** 다음 스몰톡을 미리 부탁하고 소리까지 만들어 둔다. */
  #request(t: Turn): void {
    if (t.gripe && t.tool === null) return; // 불만에는 새 말을 지어내지 않는다.
    const abort = (t.asking = new AbortController());
    const now = t.tool ?? "사용자의 말을 읽고 생각하기";
    void (async () => {
      const raw = field(await this.#d.ask({ ask: "talk", user: t.user, done: t.done, now, said: t.said }, abort.signal), "say");
      if (abort.signal.aborted) return;
      if (/^none\b/i.test(raw ?? "") && t.said.length === 0 && t.tool === null) t.worth = false; // 채울 만한 말이 아니다.
      const made = checkTalk(raw, t.said, t.user, t.worry);
      const text = made !== null && aimless(t) && SEARCHING.test(made) ? null : made;
      if (text !== null && (await this.#d.warm(text, abort.signal)) && !abort.signal.aborted) t.talk = text;
      if (t.asking === abort) t.asking = null;
      this.#plan();
    })();
  }

  #cancelTalk(): void {
    const t = this.#turn;
    if (!t) return;
    t.asking?.abort();
    t.asking = null;
    t.talk = null;
  }

  // ---- 저장한 말 만들기 ----

  /** 없는 말을 쉬는 동안 하나씩 만들어 저장한다. */
  async fill(synth: (text: string) => Promise<Buffer[] | null>): Promise<void> {
    const run = ++this.#fills; // 목소리를 바꾸면 다시 부른다. 앞의 것은 저장하지 않고 그친다.
    const stale = (): boolean => this.#disposed || this.#fills !== run;
    for (const text of ALL) {
      if (stale()) return;
      if (this.#d.store.get(text) !== undefined) continue;
      while (this.busy) {
        await new Promise((r) => setTimeout(r, 1_000).unref());
        if (stale()) return;
      }
      const parts = await synth(text);
      if (parts === null || stale()) return; // 엔진을 쓸 수 없다. 다음에 띄울 때 다시 만든다.
      this.#d.store.save(text, parts);
    }
  }

  dispose(): void {
    this.#disposed = true;
    this.#judging?.abort();
    this.#forget();
    this.#end();
  }
}

/** 할 일이 없는 말에 답하는 중이고 도구도 쓰지 않는다. 생각하고 있다는 말만 사실이다. */
const aimless = (t: Turn): boolean => t.tool === null && (t.worry || t.gripe || !t.worth);
/** 무엇을 찾아보거나 들여다본다는 말 */
const SEARCHING = /살펴|살피|찾|읽|훑|확인|짚|들여다|(?<!견주어 |비교해 )보고 있|보는 중/;

/** 두 인식기가 같은 말을 적었는가. 두 글자씩 끊어 절반 넘게 같으면 주제가 같다고 본다. */
function alike(a: string, b: string): boolean {
  const pairs = (s: string): string[] => {
    const t = s.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    return Array.from({ length: Math.max(0, t.length - 1) }, (_, i) => t.slice(i, i + 2));
  };
  const [x, y] = [pairs(a), pairs(b)];
  const rest = [...y];
  const same = x.filter((p) => { const i = rest.indexOf(p); return i >= 0 && rest.splice(i, 1).length > 0; }).length;
  return x.length + y.length > 0 && (2 * same) / (x.length + y.length) >= 0.5;
}

/** 도구가 하는 일. 스몰톡을 만드는 Haiku에게 알려 준다. */
const TOOLS: Record<string, string> = {
  Read: "파일 읽기", Glob: "파일 이름으로 찾기", Grep: "파일 내용에서 찾기",
  mcp__orca__list_state: "워커와 작업 공간의 상태 보기", mcp__orca__read_agent: "워커가 한 말 읽기", mcp__orca__orca_read: "Orca의 상태 보기",
  mcp__orca__open_view: "부탁받은 것 열기", mcp__orca__start_worker: "워커 띄우기", mcp__orca__message_worker: "워커에게 지시 전하기",
  mcp__orca__answer_worker: "워커에게 답 전하기", mcp__orca__stop_worker: "워커 멈추기", mcp__orca__restore_lost: "사라진 것 되돌리기", mcp__orca__set_speech: "목소리와 빠르기 바꾸기",
  mcp__orca__show_html: "그림 그리기", mcp__orca__request_action: "승인받을 일의 대상 확인하기",
};
const WRITE = "글로 정리하기";
const DRAW = TOOLS.mcp__orca__show_html!;
const FILES = new Set(["Read", "Glob", "Grep"].map((n) => TOOLS[n]!));
/** 보기만 하는 Orca 도구. 무엇을 바꾸는 중인 것처럼 말하지 않는다. */
const LOOKS = new Set(["list_state", "read_agent", "orca_read"].map((n) => TOOLS[`mcp__orca__${n}`]!));
