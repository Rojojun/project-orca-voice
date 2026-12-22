// 상태 기계(설계 3절). step(state, event)는 순수 함수다. 시각을 읽거나 타이머를 만들지 않으며,
// 바깥일은 모두 Effect로 돌려준다.
import { MS_PER_CHAR } from "./speech/speakable.ts";
import type { PlayEvent, PlayOutcome, SpeechItem, SpeechSource } from "./speech/types.ts";
import type { SttResult } from "./stt/types.ts";

export type TimerName = "stt" | "answer" | "judge" | "grace" | "exec";

export type Verdict = "approve" | "reject" | "ambiguous" | "no_speech" | "failed" | "other";

export type MachineEvent =
  | { t: "key_down"; at: number }
  /** 짧게 눌렀다 뗐다. 앱은 계속 녹음하면서 이어 들을지 묻는다(D15). at은 물음의 번호를 겸한다. */
  | { t: "tapped"; at: number }
  /** silent면 톡 누른 뒤 아무 말이 없었다. */
  | { t: "recorded"; wav: string; ms: number; peakRms: number; silent?: boolean }
  | { t: "mic_error"; reason: "denied" | "failed" }
  | { t: "stt_result"; reqId: string; result: SttResult }
  | { t: "sentence"; turnId: string; id: string; text: string; source: SpeechSource; focus?: string }
  | { t: "turn_done"; turnId: string }
  | { t: "turn_failed"; turnId: string; message: string }
  | PlayEvent
  | { t: "notice"; id: string; text: string }
  /** label은 "합니다", "했습니다"를 붙여 읽을 작업 이름이다. 예: "push". detail은 읽지 않고 화면에만 보인다. */
  | { t: "action_proposed"; actionId: string; question: string; label: string; detail?: string }
  | { t: "judged"; actionId: string; verdict: Verdict }
  /** message는 결과 뒤에 덧붙여 읽을 말이다. 실패라면 이유다. 비어 있어도 된다. skipped면 승인받았지만 대상이 바뀌어 실행하지 않았다. */
  | { t: "action_done"; actionId: string; ok: boolean; message: string; skipped?: true }
  /** 부품이 고장 나 다른 것으로 바꿔 쓴다. 하던 대화가 끝난 뒤 한 번 말한다. id가 같으면 마지막 것만 남는다. */
  | { t: "trouble"; id: string; text: string }
  | { t: "timer"; name: TimerName; key: string };

export type Effect =
  | { t: "transcribe"; reqId: string; wavs: string[] }
  | { t: "cancel_transcribe"; reqId: string }
  /** alt는 다른 인식기가 다르게 들은 글이다. 주 모델에만 주고 화면과 기록에는 text를 쓴다. */
  | { t: "send_turn"; turnId: string; text: string; origin: "user" | "notice"; heardUntil?: string; alt?: string }
  | { t: "interrupt_turn"; turnId: string }
  | ({ t: "enqueue" } & SpeechItem)
  | { t: "clear_queue" }
  | { t: "hold_queue" }
  | { t: "resume_queue" }
  | { t: "judge"; actionId: string; wav: string }
  | { t: "execute"; actionId: string }
  | { t: "cancel_action"; actionId: string; why: string }
  | { t: "filler"; on: boolean; turnId: string }
  /** 녹음이 막 끝났다. 어울리면 짧은 맞장구를 친다(D14). turnId는 이 말로 시작할 턴의 번호다. */
  | { t: "backchannel"; /** 맞장구를 칠 턴. 말할 수 없는 때면 null이고 신호음만 낸다. */ turnId: string | null; peakRms: number }
  /** tapped의 답. on이면 말이 끝날 때까지 듣고, 아니면 녹음을 끝낸다. */
  | { t: "listen"; at: number; on: boolean }
  | { t: "discard_wav"; wav: string }
  | { t: "start_timer"; name: TimerName; key: string; ms: number }
  | { t: "cancel_timer"; name: TimerName }
  | { t: "hud"; state: HudState; text?: string }
  | { t: "sound"; name: string };

/** 승인을 묻고 답을 받는 중인가. 이 동안에는 화면에 아무것도 더하지 않는다. */
export function isApproving(name: StateName): boolean {
  return name === "Asking" || name === "AwaitAnswer" || name === "ConfirmListening" || name === "Judging" || name === "Grace";
}

/** 데몬이 보내는 표시 상태. "준비 중"과 "듣는 중"은 앱이 스스로 표시한다(첫 오디오 버퍼를 앱만 안다). */
export type HudState =
  | "idle"
  | "transcribing"
  | "thinking"
  | "speaking"
  | "asking"
  | "executing";

export type StateName =
  | "Idle"
  | "Listening"
  | "Transcribing"
  | "Thinking"
  | "Speaking"
  | "Asking"
  | "AwaitAnswer"
  | "ConfirmListening"
  | "Judging"
  | "Grace"
  | "Executing";

/** config.ts의 Config를 그대로 넘겨도 된다. */
export type MachineConfig = {
  tapMs: number;
  /** 있으면 이만큼 녹음된 발화에 "거기까지만 들었어요"를 덧붙인다. */
  maxRecordMs?: number;
  /** 맞장구를 칠 수 있는가 */
  backchannel?: boolean;
  approval: { answerMs: number; graceMs: number; judgeMs: number; execMs: number };
};

const STT_MS = 10_000;
/** 소리가 끝나고 이 안에 누른 톡은 그 말을 멈추려던 것으로 본다. */
const LATE_TAP_MS = 500;
/** 처음 한 번과 다시 묻기 한 번 */
const MAX_ASKS = 2;

type Speech = SpeechItem & { rate?: number; startedAt?: number; stoppedAt?: number };

type Action = {
  id: string;
  question: string;
  label: string;
  detail?: string | undefined;
  asks: number;
  /** 지금 답이 질문을 끝까지 들은 뒤의 것인가 */
  heardFull: boolean;
  /** 질문이나 유예 안내의 문장 번호 */
  speechId: string;
  /** 판정 중인 녹음 */
  wav: string | null;
};

export type MachineState = {
  readonly name: StateName;
  readonly config: MachineConfig;
  /** 문장, 턴, 타이머의 번호를 만드는 수 */
  readonly seq: number;
  /** 답하는 중인 턴. 끝나거나 중단되면 null */
  readonly turn: { id: string; origin: "user" | "notice" } | null;
  /** 가장 최근에 보낸 턴. 고정 안내는 이 번호로 대기열에 들어간다. */
  readonly lastTurnId: string;
  /** 맞장구에 먼저 준 턴 번호. 받아 적은 말이 이 번호로 턴을 시작해 맞장구가 끊기지 않는다. */
  readonly reserved: string | null;
  /** 대기열에 넣었고 아직 끝나지 않은 문장 */
  readonly speech: Speech[];
  /** hold_queue를 보낸 상태인가 */
  readonly held: boolean;
  /** 마지막 소리가 끝까지 재생된 때 */
  readonly spokenAt: number;
  /** 쉬는 중에 눌렀는가. 이때의 톡만 듣기를 시작하고, 나머지 톡은 하던 일을 멈춘다. */
  readonly fresh: boolean;
  /** 톡 눌러 시작한 발화인가. 말이 없었으면 조용히 그만둔다. */
  readonly hands: boolean;
  /** 받아 적을 녹음. 이어 말하면 여러 개다. */
  readonly wavs: string[];
  readonly truncated: boolean;
  readonly sttReqId: string | null;
  /** 이번 턴에서 사용자가 마지막으로 들은 부분 */
  readonly heard: string | null;
  /** 중단된 답변에서 들은 부분. 다음 메시지에 붙인다. */
  readonly cut: string | null;
  /** 판정이나 유예 중에 눌러 작업을 취소했고, 아직 그렇다고 말하지 않았다. 새 말을 하지 않으면 말한다. */
  readonly untold: boolean;
  /** 묻거나 판정하는 중인 작업 */
  readonly action: Action | null;
  /** 실행을 시작했고 결과가 오지 않은 작업 */
  readonly running: { id: string; label: string }[];
  /** Executing에서 기다리는 작업 */
  readonly executing: string | null;
  readonly proposals: { actionId: string; question: string; label: string; detail?: string | undefined }[];
  readonly results: { actionId: string; text: string }[];
  readonly notices: string[];
  /** 걸려 있는 타이머의 key. 다르면 늦은 타이머다. */
  readonly timers: { [N in TimerName]?: string };
};

export function initialState(config: MachineConfig): MachineState {
  return {
    name: "Idle",
    config: {
      tapMs: config.tapMs,
      ...(config.maxRecordMs === undefined ? {} : { maxRecordMs: config.maxRecordMs }),
      ...(config.backchannel === undefined ? {} : { backchannel: config.backchannel }),
      approval: { ...config.approval },
    },
    seq: 0,
    turn: null,
    lastTurnId: "",
    reserved: null,
    speech: [],
    held: false,
    spokenAt: -Infinity,
    fresh: false,
    hands: false,
    wavs: [],
    truncated: false,
    sttReqId: null,
    heard: null,
    cut: null,
    untold: false,
    action: null,
    running: [],
    executing: null,
    proposals: [],
    results: [],
    notices: [],
    timers: {},
  };
}

export function step(state: MachineState, event: MachineEvent): { state: MachineState; effects: Effect[] } {
  const run = new Step(structuredClone(state) as Draft);
  run.handle(event);
  return { state: run.s, effects: run.effects };
}

type Draft = { -readonly [K in keyof MachineState]: MachineState[K] };

/** 상태 기계가 하는 고정 안내. 미리 만들어 두면 기다리지 않고, 모델이 없을 때도 같은 목소리로 나온다. */
export const SAY = {
  notHeard: "잘 듣지 못했습니다.",
  micDenied: "마이크 권한이 필요합니다.",
  micFailed: "마이크를 열지 못했습니다.",
  truncated: "말씀이 길어서 앞부분까지만 들었습니다.",
  cancelled: "취소했습니다.",
  noAnswer: "답이 없어서 취소했습니다.",
  answerNotHeard: "잘 듣지 못해서 취소했습니다.",
  ambiguous: "승인인지 분명하지 않아서 취소했습니다.",
  questionNotPlayed: "질문을 들려드리지 못해서 취소했습니다.",
  graceNotPlayed: "안내를 들려드리지 못해서 취소했습니다.",
  stillRunning: "아직 끝나지 않았습니다. 끝나면 말씀드리겠습니다.",
  sttDown: "받아쓰기 모델이 멈춰 Apple 인식기로 듣고 있습니다. 그동안 음성 승인은 받지 않습니다.",
  ttsDown: "목소리 모델이 멈춰 시스템 음성으로 말씀드립니다.",
};

/** 이벤트 하나를 처리하는 동안만 쓰는 작업대. 복사한 상태를 고치고 효과를 모은다. */
class Step {
  s: Draft;
  effects: Effect[] = [];

  constructor(s: Draft) {
    this.s = s;
  }

  handle(e: MachineEvent): void {
    switch (e.t) {
      case "key_down":
        return this.keyDown(e.at);
      case "recorded":
        return this.recorded(e.wav, e.ms, e.peakRms, e.silent === true);
      case "tapped":
        return this.tapped(e.at);
      case "mic_error":
        return this.micError(e.reason);
      case "stt_result":
        return this.sttResult(e.reqId, e.result);
      case "sentence":
        return this.sentence(e);
      case "turn_done":
        return this.turnEnded(e.turnId, null);
      case "turn_failed":
        return this.turnEnded(e.turnId, e.message);
      case "play_started":
        return this.playStarted(e.id, e.at, e.t === "play_started" ? e.rate : undefined);
      case "play_ended":
        return this.playEnded(e.id, e.at, e.outcome);
      case "notice":
        this.s.notices.push(e.text);
        return this.popIfIdle();
      case "action_proposed":
        this.s.proposals.push({ actionId: e.actionId, question: e.question, label: e.label, detail: e.detail });
        return this.popIfIdle();
      case "judged":
        return this.judged(e.actionId, e.verdict);
      case "action_done":
        return this.actionDone(e.actionId, e.ok, e.message, e.skipped === true);
      case "trouble":
        return this.report(e.id, e.text);
      case "timer":
        return this.timer(e.name, e.key);
    }
  }

  // ---- 누름과 녹음 ----

  keyDown(at: number): void {
    const s = this.s;
    if (s.name === "Listening" || s.name === "ConfirmListening") return;
    s.fresh = s.name === "Idle" && at - s.spokenAt >= LATE_TAP_MS;
    s.hands = false;
    switch (s.name) {
      case "Idle":
        s.name = "Listening";
        return;
      case "Thinking":
      case "Speaking":
        this.noteHeard(at);
        this.dropFillers(() => true);
        if (s.turn?.origin === "user") this.fx({ t: "filler", on: false, turnId: s.turn.id });
        this.fx({ t: "hold_queue" });
        s.held = true;
        s.name = "Listening";
        return;
      case "Transcribing":
        this.stopStt(); // 녹음(wavs)은 남겨 다음 녹음과 이어 붙인다.
        if (s.reserved !== null) this.fx({ t: "clear_queue" }); // 맞장구를 그친다. 맞장구를 쳤다면 보관한 문장은 없다.
        s.reserved = null;
        s.name = "Listening";
        return;
      case "Asking":
        this.stopTimer("answer");
        this.clearSpeech();
        s.action!.heardFull = false;
        s.name = "ConfirmListening";
        return;
      case "AwaitAnswer":
        this.stopTimer("answer");
        s.action!.heardFull = true;
        s.name = "ConfirmListening";
        return;
      case "Judging":
      case "Grace":
        this.cancelAction("key_down");
        s.untold = true;
        s.name = "Listening";
        return;
      case "Executing":
        // 실행은 계속된다. 결과와 시간 초과 안내는 대화가 끝난 뒤 말한다.
        s.executing = null;
        s.name = "Listening";
        return;
    }
  }

  /** 승인 답은 톡으로 듣지 않는다. 소리 크기로 말끝을 정하면 "승인… 하지 마"가 앞에서 잘릴 수 있다. */
  tapped(at: number): void {
    const s = this.s;
    s.hands = s.name === "Listening" && s.fresh;
    this.fx({ t: "listen", at, on: s.hands });
  }

  recorded(wav: string, ms: number, peakRms: number, silent: boolean): void {
    const s = this.s;
    const tap = ms < s.config.tapMs;
    if (s.name === "Listening") {
      s.wavs.push(wav);
      if (tap || silent) {
        this.discardWavs();
        this.stopTurn();
        if (s.untold) this.say(SAY.cancelled);
        else this.enterIdle();
        return;
      }
      if (s.config.maxRecordMs !== undefined && ms >= s.config.maxRecordMs) s.truncated = true;
      // 끼어든 말, 이어 말한 녹음, 읽을 것이 남은 때에는 치지 않는다.
      if (s.config.backchannel && s.wavs.length === 1 && !s.held && !s.turn && s.speech.length === 0) {
        s.reserved = s.lastTurnId = this.newId("t");
        this.fx({ t: "backchannel", turnId: s.reserved, peakRms });
      } else if (s.config.backchannel) this.fx({ t: "backchannel", turnId: null, peakRms });
      this.enterTranscribing();
    } else if (s.name === "ConfirmListening") {
      if (tap || silent) {
        this.discard(wav);
        this.cancelAction("tap");
        this.say(SAY.cancelled);
        return;
      }
      const a = s.action!;
      a.wav = wav;
      if (s.config.backchannel) this.fx({ t: "backchannel", turnId: null, peakRms });
      this.enter("Judging", "transcribing");
      this.fx({ t: "judge", actionId: a.id, wav });
      this.startTimer("judge", s.config.approval.judgeMs);
    } else {
      this.discard(wav); // 기다리던 녹음이 아니다.
    }
  }

  micError(reason: "denied" | "failed"): void {
    const text = reason === "denied" ? SAY.micDenied : SAY.micFailed;
    if (this.s.name === "Listening") {
      this.discardWavs();
      this.sayBeforeHeld(this.s.untold ? `${text} ${SAY.cancelled}` : text);
    } else if (this.s.name === "ConfirmListening") {
      this.cancelAction("mic_error");
      this.say(`${text} ${SAY.cancelled}`);
    }
  }

  // ---- 받아쓰기 ----

  enterTranscribing(): void {
    const s = this.s;
    s.sttReqId = this.newId("r");
    this.enter("Transcribing", "transcribing");
    this.fx({ t: "transcribe", reqId: s.sttReqId, wavs: [...s.wavs] });
    this.startTimer("stt", STT_MS);
  }

  sttResult(reqId: string, result: SttResult): void {
    const s = this.s;
    if (s.name !== "Transcribing" || s.sttReqId !== reqId) return;
    this.stopTimer("stt");
    s.sttReqId = null;
    const truncated = s.truncated;
    this.discardWavs();

    const text = result.ok ? result.text.trim() : "";
    if (text !== "") {
      this.stopTurn();
      this.startTurn(text, "user", result.ok ? result.alt?.text : undefined);
      if (truncated) this.enqueue(SAY.truncated, "fixed");
      return;
    }
    if (!result.ok && result.reason !== "no_speech") {
      this.sayBeforeHeld(s.untold ? SAY.answerNotHeard : SAY.notHeard);
      return;
    }
    // 무음이면 누르기 전으로 돌아간다.
    if (s.untold) {
      this.sayBeforeHeld(SAY.cancelled);
    } else if (s.speech.length > 0) {
      this.releaseHeld();
      this.enter("Speaking", "speaking");
    } else if (s.turn) {
      this.releaseHeld();
      this.enter("Thinking", "thinking");
    } else if (s.hands) {
      this.enterIdle(); // 톡 누른 뒤 들어온 것이 말이 아니었다.
    } else {
      this.sayBeforeHeld(SAY.notHeard);
    }
  }

  // ---- 턴과 문장 ----

  startTurn(text: string, origin: "user" | "notice", alt?: string): void {
    const s = this.s;
    const id = s.reserved ?? this.newId("t");
    s.reserved = null;
    s.turn = { id, origin };
    s.lastTurnId = id;
    s.untold = false; // 새 말에 답한다.
    s.heard = null;
    this.fx({
      t: "send_turn", turnId: id, text, origin,
      ...(s.cut === null ? {} : { heardUntil: s.cut }),
      ...(alt === undefined ? {} : { alt }),
    });
    s.cut = null;
    if (origin === "user") this.fx({ t: "filler", on: true, turnId: id });
    this.enter("Thinking", "thinking");
  }

  /** 추론을 중단하고 남은 문장을 버린다. 어디까지 들었는지는 다음 메시지를 위해 남긴다. */
  stopTurn(): void {
    const s = this.s;
    if (s.turn || s.speech.some((x) => x.source === "main")) s.cut = s.heard ?? s.cut;
    if (s.turn) this.fx({ t: "interrupt_turn", turnId: s.turn.id });
    s.turn = null;
    s.heard = null;
    this.clearSpeech();
  }

  sentence(e: Extract<MachineEvent, { t: "sentence" }>): void {
    const s = this.s;
    if (s.turn?.id !== e.turnId) return; // 다른 턴이거나 이미 끝난 턴
    if (e.source === "filler") {
      // 사용자가 말하는 중이거나 승인 절차 중에는 말하지 않는다.
      const talking = s.name === "Thinking" || s.name === "Speaking";
      if (!talking || s.turn.origin === "notice" || s.speech.some((x) => x.source === "main")) return;
    }
    if (e.source === "main") this.dropFillers((x) => x.startedAt === undefined); // 대기열도 같은 규칙으로 버린다.
    this.enqueue(e.text, e.source, e.id, e.focus);
  }

  turnEnded(turnId: string, failure: string | null): void {
    const s = this.s;
    if (s.turn?.id !== turnId) return;
    if (s.turn.origin === "user") {
      this.fx({ t: "filler", on: false, turnId });
      this.dropFillers((x) => x.startedAt === undefined);
    }
    s.turn = null;
    if (failure !== null) this.enqueue(`답을 가져오지 못했습니다. ${failure}`.trim(), "fixed");
    this.settle();
  }

  playStarted(id: string, at: number, rate?: number): void {
    const s = this.s;
    const item = s.speech.find((x) => x.id === id);
    if (!item || item.stoppedAt !== undefined) return;
    item.startedAt = at;
    if (rate !== undefined) item.rate = rate;
    if (s.name === "Thinking") this.enter("Speaking", "speaking");
  }

  playEnded(id: string, at: number, outcome: PlayOutcome): void {
    const s = this.s;
    const item = s.speech.find((x) => x.id === id);
    if (!item || item.stoppedAt !== undefined) return; // 재생 하나의 끝은 한 번뿐이다.

    if (outcome === "stopped") {
      if (s.held) return; // 보관한 문장이다. 무음이면 처음부터 다시 읽는다.
      if (item.source !== "filler") {
        // 상태 기계가 멈추지 않았으므로 앱이 누름에 반응해 멈춘 것이고, key_down이 곧 온다.
        item.stoppedAt = at;
        // 오지 않더라도 승인 절차가 멈춰 있지 않게 한다. 실행은 하지 않는다.
        if (s.name === "Asking" || s.name === "Grace") this.startTimer("answer", s.config.approval.answerMs);
        return;
      }
    }

    s.speech = s.speech.filter((x) => x !== item);
    if (outcome === "done") s.spokenAt = at;
    if (outcome === "done" && item.source === "main") s.heard = item.text;

    if (s.name === "Asking" && id === s.action!.speechId) {
      if (outcome === "done") {
        s.name = "AwaitAnswer"; // 표시는 질문 그대로 둔다.
        this.startTimer("answer", s.config.approval.answerMs);
      } else {
        this.cancelAction("question_not_played");
        this.say(SAY.questionNotPlayed);
      }
    } else if (s.name === "Grace" && id === s.action!.speechId) {
      if (outcome === "done") {
        this.startTimer("grace", s.config.approval.graceMs);
      } else {
        this.cancelAction("grace_not_played");
        this.say(SAY.graceNotPlayed);
      }
    } else {
      this.settle();
    }
  }

  /** 읽을 것이 없어졌으면 다음 상태로 간다. */
  settle(): void {
    const s = this.s;
    if ((s.name !== "Speaking" && s.name !== "Thinking") || s.speech.length > 0) return;
    if (!s.turn) this.enterIdle();
    else if (s.name === "Speaking") this.enter("Thinking", "thinking");
  }

  // ---- 승인 ----

  ask(): void {
    const a = this.s.action!;
    a.asks += 1;
    a.heardFull = false;
    a.speechId = this.enqueue(a.question, "fixed");
    this.enter("Asking", "asking", a.detail === undefined ? a.question : `${a.question}\n${a.detail}`);
  }

  judged(actionId: string, verdict: Verdict): void {
    const s = this.s;
    const a = s.action;
    if (s.name !== "Judging" || a?.id !== actionId) return;

    if (verdict === "other") {
      const wav = a.wav!;
      a.wav = null; // 같은 녹음을 새 발화로 다시 받아 적으므로 버리지 않는다.
      this.cancelAction("other_request");
      s.wavs = [wav];
      this.enterTranscribing();
      return;
    }
    if (verdict === "approve" && a.heardFull) {
      this.endJudging();
      const text = `승인으로 들었습니다. ${s.config.approval.graceMs / 1000}초 뒤에 ${a.label}합니다. 멈추려면 단축키를 누르세요.`;
      a.speechId = this.enqueue(text, "fixed");
      this.enter("Grace", "asking", text);
      return;
    }
    if (verdict === "approve" || verdict === "ambiguous") {
      if (a.asks < MAX_ASKS) {
        this.endJudging();
        this.ask();
      } else {
        this.cancelAction("ambiguous");
        this.say(SAY.ambiguous);
      }
      return;
    }
    this.cancelAction(verdict === "reject" ? "rejected" : verdict);
    this.say(verdict === "reject" ? SAY.cancelled : SAY.answerNotHeard);
  }

  endJudging(): void {
    const a = this.s.action!;
    this.stopTimer("judge");
    if (a.wav !== null) this.discard(a.wav);
    a.wav = null;
  }

  /** 대기 작업을 취소한다. 다음 상태는 부른 쪽이 정한다. */
  cancelAction(why: string): void {
    const s = this.s;
    this.endJudging();
    this.stopTimer("answer");
    this.stopTimer("grace");
    this.clearSpeech();
    this.fx({ t: "cancel_action", actionId: s.action!.id, why });
    s.action = null;
  }

  // ---- 실행 ----

  execute(): void {
    const s = this.s;
    const a = s.action!;
    s.action = null;
    s.running.push({ id: a.id, label: a.label });
    s.executing = a.id;
    this.enter("Executing", "executing", a.label);
    this.fx({ t: "execute", actionId: a.id });
    this.startTimer("exec", s.config.approval.execMs, a.id);
  }

  actionDone(actionId: string, ok: boolean, message: string, skipped: boolean): void {
    const s = this.s;
    const action = s.running.find((x) => x.id === actionId);
    if (!action) return; // 모르는 작업이거나 이미 알린 결과
    s.running = s.running.filter((x) => x !== action);
    if (s.timers.exec === actionId) this.stopTimer("exec");
    const head = skipped ? `${action.label}하지 않았습니다.` : ok ? `${action.label}했습니다.` : `${action.label}${subject(action.label)} 실패했습니다.`;
    this.report(actionId, `${head} ${message}`.trim());
  }

  /** Executing에서 기다리던 작업이면 바로 말하고, 아니면 "미뤄 둔 실행 결과"에 넣는다. */
  report(actionId: string, text: string): void {
    const s = this.s;
    if (s.name === "Executing" && s.executing === actionId) {
      s.executing = null;
      this.say(text);
      return;
    }
    s.results = s.results.filter((r) => r.actionId !== actionId); // 결과가 왔으면 "아직"은 필요 없다.
    s.results.push({ actionId, text });
    this.popIfIdle();
  }

  // ---- Idle과 대기열 ----

  enterIdle(): void {
    const s = this.s;
    s.name = "Idle";
    s.reserved = null;
    s.heard = null;
    const proposal = s.proposals.shift();
    if (proposal) {
      const { actionId, question, label, detail } = proposal;
      s.action = { id: actionId, question, label, detail, asks: 0, heardFull: false, speechId: "", wav: null };
      this.ask();
      return;
    }
    const result = s.results.shift();
    if (result) {
      this.say(result.text);
      return;
    }
    const notice = s.notices.shift();
    if (notice !== undefined) {
      this.startTurn(notice.startsWith("[알림]") ? notice : `[알림] ${notice}`, "notice");
      return;
    }
    this.fx({ t: "hud", state: "idle" });
  }

  popIfIdle(): void {
    if (this.s.name === "Idle") this.enterIdle();
  }

  // ---- 타이머 ----

  timer(name: TimerName, key: string): void {
    const s = this.s;
    if (s.timers[name] !== key) return; // 늦은 타이머
    delete s.timers[name];
    switch (name) {
      case "stt":
        this.stopStt();
        this.discardWavs();
        this.sayBeforeHeld(SAY.notHeard);
        return;
      case "answer":
        this.cancelAction("no_answer");
        this.say(SAY.noAnswer);
        return;
      case "judge":
        this.cancelAction("judge_timeout");
        this.say(SAY.answerNotHeard);
        return;
      case "grace":
        this.execute();
        return;
      case "exec":
        this.report(key, SAY.stillRunning);
        return;
    }
  }

  startTimer(name: TimerName, ms: number, key = this.newId(name)): void {
    this.s.timers[name] = key;
    this.fx({ t: "start_timer", name, key, ms });
  }

  stopTimer(name: TimerName): void {
    if (this.s.timers[name] === undefined) return;
    delete this.s.timers[name];
    this.fx({ t: "cancel_timer", name });
  }

  stopStt(): void {
    const s = this.s;
    this.stopTimer("stt");
    if (s.sttReqId !== null) this.fx({ t: "cancel_transcribe", reqId: s.sttReqId });
    s.sttReqId = null;
  }

  // ---- 말하기 ----

  enqueue(text: string, source: SpeechSource, id = this.newId("s"), focus?: string): string {
    const item: SpeechItem = {
      id,
      turnId: this.s.lastTurnId,
      text,
      source,
      ...(focus === undefined ? {} : { focus }),
    };
    this.s.speech.push({ ...item });
    this.fx({ t: "enqueue", ...item });
    return id;
  }

  /** 고정 안내를 말한다. */
  say(text: string): void {
    this.s.reserved = null; // 맞장구 뒤에 턴이 시작되지 않았다.
    this.s.untold = false;
    this.enqueue(text, "fixed");
    this.enter("Speaking", "speaking", text);
  }

  /** 보관한 문장이 있으면 안내를 먼저 말하고 끊긴 문장부터 이어 읽는다. 끊긴 같은 안내는 다시 읽지 않는다. */
  sayBeforeHeld(text: string): void {
    const rest = this.s.speech.filter((x) => x.source !== "fixed" || x.text !== text);
    this.clearSpeech();
    this.say(text);
    for (const x of rest) this.enqueue(x.text, x.source, x.id, x.focus);
    this.resumeFiller();
  }

  releaseHeld(): void {
    if (!this.s.held) return;
    this.s.held = false;
    for (const x of this.s.speech) {
      delete x.startedAt; // 끊긴 문장은 처음부터 다시 재생된다.
      delete x.stoppedAt;
    }
    this.fx({ t: "resume_queue" });
    this.resumeFiller();
  }

  resumeFiller(): void {
    const { turn } = this.s;
    if (turn?.origin === "user") this.fx({ t: "filler", on: true, turnId: turn.id });
  }

  clearSpeech(): void {
    const s = this.s;
    if (s.speech.length === 0 && !s.held) return;
    s.speech = [];
    s.held = false;
    this.fx({ t: "clear_queue" }); // 보관 상태도 함께 풀린다.
  }

  dropFillers(when: (x: Speech) => boolean): void {
    this.s.speech = this.s.speech.filter((x) => x.source !== "filler" || !when(x));
  }

  /** 누른 순간 재생 중이던 문장을 어디까지 들었는지 어림한다. */
  noteHeard(at: number): void {
    const s = this.s;
    const playing = s.speech.find((x) => x.startedAt !== undefined);
    if (playing?.source !== "main") return;
    const part = heardPart(playing.text, ((playing.stoppedAt ?? at) - playing.startedAt!) * (playing.rate ?? 1));
    if (part !== "") s.heard = part;
  }

  // ---- 공통 ----

  enter(name: StateName, hud: HudState, text?: string): void {
    this.s.name = name;
    this.fx({ t: "hud", state: hud, ...(text === undefined ? {} : { text }) });
  }

  discardWavs(): void {
    for (const wav of this.s.wavs) this.discard(wav);
    this.s.wavs = [];
    this.s.truncated = false;
  }

  discard(wav: string): void {
    if (wav !== "") this.fx({ t: "discard_wav", wav }); // 탭이면 파일이 없을 수 있다.
  }

  newId(prefix: string): string {
    this.s.seq += 1;
    return `${prefix}${this.s.seq}`;
  }

  fx(e: Effect): void {
    this.effects.push(e);
  }
}

/** 재생한 시간으로 들은 글자를 어림하고, 단어 중간이면 그 앞 단어까지로 줄인다. */
function heardPart(text: string, ms: number): string {
  const n = Math.floor(ms / MS_PER_CHAR);
  if (n >= text.length) return text;
  if (n <= 0) return "";
  const end = text[n] === " " ? n : text.lastIndexOf(" ", n - 1);
  return end <= 0 ? "" : text.slice(0, end).trimEnd();
}

/** 주격 조사. 한글이 아니면 "가"로 읽는다("push가"). */
function subject(label: string): "이" | "가" {
  const code = label.charCodeAt(label.length - 1) - 0xac00;
  return code >= 0 && code < 11172 && code % 28 !== 0 ? "이" : "가";
}
