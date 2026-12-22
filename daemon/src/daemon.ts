// 조립(설계 2절). 앱의 메시지와 엔진의 결과를 상태 기계의 이벤트로 넣고, 돌려받은 효과를 실행한다.
import { mkdirSync, unlink } from "node:fs";
import { readFile, unlink as remove } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { systemPrompt, userMessage } from "./brain/prompt.ts";
import { Brain } from "./brain/session.ts";
import { DEFAULTS, configPath, saveSpeech } from "./config.ts";
import type { Config } from "./config.ts";
import { cueFits } from "./filler/cue.ts";
import { Filler } from "./filler/filler.ts";
import { Haiku } from "./filler/haiku.ts";
import { PULSE, PhraseStore } from "./filler/phrases.ts";
import { Journal } from "./journal.ts";
import { SAY, initialState, isApproving, step } from "./machine.ts";
import type { Effect, MachineEvent, TimerName } from "./machine.ts";
import { Monitor } from "./monitor/monitor.ts";
import { PROTO, toMachineEvent } from "./protocol.ts";
import type { AppMessage, DaemonMessage, ErrorCode } from "./protocol.ts";
import { Actions } from "./policy/actions.ts";
import type { AskedBy, Request } from "./policy/actions.ts";
import { verdict } from "./policy/approval.ts";
import { Runner } from "./policy/run.ts";
import { Player, createTtsEngine, ttsEngines } from "./speech/player.ts";
import { QwenEngine } from "./speech/qwen.ts";
import { SpeechQueue, applySpeechEffect } from "./speech/queue.ts";
import { Channel } from "./speech/channel.ts";
import type { Piece } from "./speech/channel.ts";
import { TurnOutput } from "./speech/output.ts";
import { speakable } from "./speech/speakable.ts";
import type { PlayEvent, SpeechItem, TtsEngine } from "./speech/types.ts";
import { createStt } from "./stt/index.ts";
import type { Stt } from "./stt/index.ts";
import { mergeTerms } from "./stt/normalize.ts";
import type { SttResult } from "./stt/types.ts";
import { joinWavs } from "./stt/wav.ts";
import { DAEMON_TOOLS, SERVER, Tools } from "./tools/index.ts";
import { Screen } from "./visual/screen.ts";
import { asksForScreen } from "./visual/ask.ts";
import { unmark } from "./visual/figure.ts";
import { Pointer } from "./visual/pointer.ts";
import { Workers } from "./worker/index.ts";

export type DaemonOptions = {
  config: Config;
  home: string;
  projectRoot: string;
  env: Record<string, string | undefined>;
  send: (msg: DaemonMessage) => void;
  log: (line: string) => void;
  /** 정리가 끝났다. 부른 쪽이 프로세스를 끝낸다. */
  exit: (code: number) => void;
};

const ORCA_APP = "com.stablyai.orca";
/** 앱은 5초를 기다린다. 그 전에 스스로 끝낸다. */
const SHUTDOWN_MS = 3_000;
/** 문장이 생기고 첫 소리가 나기까지. 잭슨으로 잰 첫 조각의 중앙값은 0.42초이다(docs/progress/qwen.md). */
const FIRST_PART_MS = 450;
/** 준비됐다고 알리기 전에 합성 모델을 기다리는 시간. 앱은 ready를 받아야 단축키를 듣는다. 넘기면 시스템 음성으로 시작한다. */
const TTS_READY_MS = 8_000;
/** 맞장구를 칠지 정하려고 먼저 끝나는 인식기의 글을 기다리는 시간. 그 전의 침묵은 신호음이 끊는다. */
const CUE_WAIT_MS = 400;
/** 음성이 이보다 길면 길었다고 기록한다. 자르면 경고가 잘릴 수 있어 자르지 않는다. */
const LONG_ANSWER = 200;
/** 앱이 재생할 수 있는 빠르기 */
const RATES = { min: 0.8, max: 1.6 };
/** 같은 부품의 고장은 이만큼 지나야 다시 말한다. */
const TROUBLE_MS = 600_000;

export class Daemon {
  #o: DaemonOptions;
  #journal: Journal;
  /** 눈으로 보는 모니터링 화면 */
  #monitor: Monitor;
  #state;
  #inbox: MachineEvent[] = [];
  #busy = false;
  #timers = new Map<TimerName, NodeJS.Timeout>();
  #stt: Stt;
  #transcribing: { reqId: string; abort: AbortController } | null = null;
  #tts: TtsEngine;
  #player: Player;
  #queue: SpeechQueue;
  #brain: Brain;
  #runner: Runner;
  #tools: Tools;
  #workers: Workers;
  #screen: Screen;
  #actions: Actions;
  /** 승인 답을 판정하는 중 */
  #judging: AbortController | null = null;
  /** 승인을 묻는 동안 멈춰 둔 화면의 일 */
  #calm: (() => void)[] = [];
  /** 승인 절차의 결과. 다음 메시지에 붙인다. */
  #outcomes: string[] = [];
  /** 말과 그림의 강조를 맞춘다. */
  #pointer = new Pointer({ focus: (target, at) => this.#screen.focus(target, at), rate: () => this.#rate, synthMs: () => (this.#tts.kind === "file" ? FIRST_PART_MS : 0) });
  /** 이번 말이 화면으로 보여 달라는 부탁인가 */
  #show = false;
  #notices = 0;
  /** 지금 답하는 턴. 끝났거나 중단했으면 null */
  #turnId: string | null = null;
  /** 턴을 중단한 뒤에 끝난 일. 다음 메시지에 붙인다. */
  #late: string[] = [];
  /** 화면에 띄우지 못한 글의 제목. 다음 메시지에 붙여 Claude가 화면에 있다고 여기지 않게 한다. */
  #missed: { title: string }[] = [];
  /** 맞장구와 스몰톡. 데몬이 소리를 만드는 엔진일 때만 있다. */
  #filler: Filler | null = null;
  #store: PhraseStore | null = null;
  #haiku: Haiku | null = null;
  /** 지금 답하는 턴의 글을 음성과 화면으로 나누고, 차례대로 내보낸다. 턴마다 새로 만든다. */
  #channel = new Channel();
  #output: TurnOutput;
  /** 다음 문장이 가리킬 그림의 구역 */
  #mark: string | undefined;
  /** 화면에 보일 글을 쓰는 중이면 그 제목 */
  #writing: string | null = null;
  #sentences = 0;
  #sawText = false;
  #fillers = 0;
  /** 지금 턴에서 알아들은 말. "생각 중" 표시에 함께 보여 준다. */
  #heard: string | undefined;
  /** 대기열에 넣은 문장. 재생 기록에 쓴다. */
  #spoken = new Map<string, SpeechItem>();
  /** 앱이 play_audio의 more를 안다. */
  #more = false;
  /** 앱이 "heard" 신호음을 아는가 */
  #canTick = false;
  /** 방금 한 말을 보고 맞장구를 칠지 정하려고 기다리는 중 */
  #cue: { turnId: string; reqId: string | null; timer: NodeJS.Timeout } | null = null;
  /** 앱이 재생하는 빠르기. 조절하지 못하는 앱이면 1 */
  #rate = 1;
  #canRate = false;
  #canPing = false;
  /** 부품마다 마지막으로 고장을 말한 때 */
  #told = new Map<string, number>();
  /** 아직 끝까지 들려주지 못한 고장. 사용자가 말해서 끊기면 그 대화가 끝난 뒤 한 번 더 말한다. */
  #telling: { id: string; text: string; item: string | null; left: number } | null = null;
  /** 준비됐다고 알리기 전에 생긴 고장. 알린 뒤에 말한다. */
  #early: MachineEvent[] | null = [];
  #closing = false;

  constructor(options: DaemonOptions) {
    this.#o = options;
    this.#output = this.#newOutput("", false);
    const { config, send, log } = options;
    this.#journal = new Journal(config.dataDir, log);
    this.#journal.metric({ ev: "daemon_start", at: Date.now(), pid: process.pid });
    this.#monitor = new Monitor({ dataDir: config.dataDir, log });
    this.#stt = createStt({
      config: config.stt, log,
      onHealth: (ok) => this.#trouble("stt", ok ? null : SAY.sttDown),
      send: (m) => {
        if (this.#cue) this.#cue.reqId ??= m.reqId;
        send(m);
      },
    });
    // 모르는 이름은 config.ts가 system으로 바꿔 둔다.
    this.#tts = createTtsEngine(config.tts.engine, ttsEngines, {
      ...config.qwen,
      voice: config.tts.voice,
      dir: join(config.dataDir, "tmp"),
      log,
      onDown: () => this.#trouble("tts", SAY.ttsDown),
      onStat: (s) => this.#journal.metric({ ev: "synth", at: Date.now(), ...s }),
    });
    const store = this.#openFiller();
    this.#state = initialState({ ...config, backchannel: this.#filler !== null });
    this.#player = new Player({
      engine: this.#tts, log, now: Date.now, emit: (e) => this.#queue.handle(e), stored: (text) => store?.get(text), stream: () => this.#more, rate: () => this.#rate,
      still: ({ turnId }) => this.#filler?.still(turnId),
      send: (m) => {
        send(m);
        if (m.t !== "stop") this.#pointer.sent(itemId(m.id), m);
      },
    });
    this.#queue = new SpeechQueue({ player: this.#player, now: Date.now, emit: (e) => this.#played(e) });
    const { orca, git, gh, curl, node, claude } = config.bins;
    this.#runner = new Runner({ bins: { orca, git, gh, curl, node }, cwd: config.dataDir, env: options.env, log });
    this.#workers = new Workers({
      runner: this.#runner,
      dataDir: config.dataDir,
      home: options.home,
      bins: { node, claude },
      worker: config.worker,
      log,
      notify: (text) => {
        this.#journal.say("알림", text);
        this.#feed({ t: "notice", id: `n${++this.#notices}`, text });
      },
      onStarted: (terminal) => this.#tools.noteStarted(terminal),
      metric: (what, more) => this.#journal.metric({ ev: "worker", at: Date.now(), what, ...more }),
    });
    this.#screen = new Screen({ runner: this.#runner, dataDir: config.dataDir, log, onShown: () => send({ t: "activate", bundleId: ORCA_APP }), quiet: () => this.#quiet() });
    this.#actions = new Actions({ runner: this.#runner, workers: this.#workers, dataDir: config.dataDir, log, note: (text) => void this.#outcomes.push(text) });
    this.#tools = new Tools({
      runner: this.#runner,
      speech: {
        now: () => ({ voices: this.#voices(), voice: this.#tts instanceof QwenEngine ? this.#tts.voice : null, rate: this.#canRate ? this.#rate : null, normal: DEFAULTS.speechRate, ...RATES }),
        setVoice: (id) => this.#setVoice(id),
        setRate: (rate) => this.#setRate(rate),
      },
      workers: this.#workers,
      home: options.home,
      log,
      turn: () => this.#turnId,
      onOpened: (what, turnId) => {
        if (turnId !== null && turnId === this.#turnId) send({ t: "activate", bundleId: ORCA_APP });
        else this.#late.push(`${what} 하나를 화면에 엶`);
      },
      onDid: (what, turnId) => {
        if (turnId === null || turnId !== this.#turnId) this.#late.push(what);
      },
      request: (req, from) => this.#request(req, from),
      conclude: (text) => this.#turnId !== null && this.#output.conclude(text),
      // 끊긴 턴의 도구가 늦게 부르면 새 턴의 화면에 섞이지 않게 더하지 않는다.
      draw: async (figure) => (this.#turnId === null ? { ok: false, why: "사용자가 끊었다." } : this.#screen.draw(figure, this.#show, this.#output.signal)),
      onHeld: (name) => this.#journal.metric({ ev: "held", at: Date.now(), name }),
      onCall: (name, phase, r) => {
        if (phase === "end" && r) this.#journal.metric({ ev: "tool_done", at: Date.now(), name, ...r });
      },
    });
    this.#brain = new Brain({
      daemonTools: { names: DAEMON_TOOLS, servers: () => ({ [SERVER]: this.#tools.server() }) },
      claude: config.bins.claude,
      model: config.brain.model,
      effort: config.brain.effort,
      systemPrompt: systemPrompt(options.home, options.projectRoot, this.#voices().map((v) => v.name)),
      dataDir: config.dataDir,
      env: options.env,
      log,
      on: {
        text: (turnId, delta) => this.#onText(turnId, delta),
        blockEnd: (turnId) => this.#onPieces(turnId, this.#channel.flush()),
        tool: (turnId, name) => {
          this.#journal.metric({ ev: "tool", at: Date.now(), turnId, name });
          this.#filler?.tool(turnId, name);
          this.#output.tool();
        },
        done: (turnId) => {
          this.#journal.metric({ ev: "turn_done", at: Date.now(), turnId });
          this.#onPieces(turnId, this.#channel.flush());
          if (this.#turnId === turnId) this.#turnId = null;
          const output = this.#output;
          // 붙잡아 둔 음성까지 대기열에 넣은 뒤에 턴을 끝낸다. 그 전에 끝내면 상태 기계가 남은 음성을 받지 않는다.
          void output.end().then((finished) => {
            if (!finished) return;
            const { chars, notes } = output;
            this.#journal.metric({ ev: "answer", at: Date.now(), turnId, chars, notes, long: chars > LONG_ANSWER });
            this.#filler?.finished(turnId);
            this.#feed({ t: "turn_done", turnId });
          });
        },
        failed: (turnId, message) => {
          this.#journal.metric({ ev: "turn_failed", at: Date.now(), turnId, reason: message });
          if (this.#turnId === turnId) this.#turnId = null;
          this.#dropOutput();
          this.#filler?.finished(turnId);
          this.#feed({ t: "turn_failed", turnId, message });
        },
        session: ({ model, tools }) => this.#journal.metric({ ev: "session", at: Date.now(), model, tools }),
        dead: (why) => {
          log(`Claude를 시작하지 못함: ${why}`);
          this.#fatal("claude_unavailable", "Claude를 시작하지 못했습니다. 터미널에서 claude가 실행되는지 확인해 주세요.");
        },
      },
    });
  }

  // ---- 맞장구와 스몰톡 ----

  /** 저장한 소리가 있어야 하므로 파일형 엔진에서만 켠다. */
  #openFiller(): PhraseStore | null {
    const { config, env, log } = this.#o;
    const tts = this.#tts;
    if (tts.kind !== "file" || !config.filler.enabled) return null;
    const store = (this.#store = new PhraseStore(this.#phraseDirs()));
    const { model, effort } = config.filler;
    const haiku = new Haiku({ claude: config.bins.claude, model, effort, dataDir: config.dataDir, env, log });
    this.#haiku = haiku;
    this.#filler = new Filler({
      store,
      ask: (body, signal) => haiku.ask(body, signal),
      metric: (m) => this.#journal.metric(m),
      warm: (text, signal) => this.#player.warm(text, signal),
      say: (turnId, text) => {
        const id = `${turnId}-f${++this.#fillers}`;
        this.#journal.say("안내", text);
        this.#feed({ t: "sentence", turnId, id, text, source: "filler" });
      },
      playCue: (turnId, text) => {
        const item: SpeechItem = { id: `${turnId}-cue`, turnId, text, source: "filler" };
        this.#spoken.set(item.id, item);
        this.#filler!.queued(item.id);
        this.#queue.enqueue(item);
      },
      pulse: (turnId) => {
        const item: SpeechItem = { id: `${turnId}-p${++this.#fillers}`, turnId, text: PULSE, source: "filler" };
        this.#spoken.set(item.id, item);
        return this.#queue.enqueue(item) ? item.id : null;
      },
    });
    return store;
  }

  /** 저장한 맞장구는 목소리마다 따로 둔다. */
  #phraseDirs(): string[] {
    const { config, projectRoot } = this.#o;
    const voice = this.#tts instanceof QwenEngine ? this.#tts.voiceKey : this.#tts.id;
    return [join(projectRoot, "vendor/phrases", voice), join(config.dataDir, "phrases", voice)];
  }

  /** 먼저 끝난 인식기의 글로 맞장구를 칠지 정한다. 글이 없으면 치지 않는다. */
  #settleCue(text: string | null): void {
    const cue = this.#cue;
    if (!cue) return;
    this.#dropCue();
    this.#filler?.released(cue.turnId, text !== null && cueFits(text));
  }

  #dropCue(): void {
    clearTimeout(this.#cue?.timer);
    this.#cue = null;
  }

  #fillPhrases(): void {
    void this.#filler?.fill((text) => this.#synthParts(text)).catch((e: unknown) => this.#o.log(`맞장구를 저장하지 못함: ${String(e)}`));
  }

  #voices(): { id: string; name: string }[] {
    return this.#tts instanceof QwenEngine ? this.#tts.voices.map(({ id, name }) => ({ id, name })) : [];
  }

  /** 메뉴나 말로 고른 목소리. 다음 문장부터 쓰고 설정에 남긴다. */
  #setVoice(id: string): void {
    const { send, log, env, home } = this.#o;
    if (!(this.#tts instanceof QwenEngine)) return;
    if (this.#tts.setVoice(id)) {
      this.#player.revoice();
      this.#store?.use(this.#phraseDirs());
      this.#journal.metric({ ev: "voice", at: Date.now(), id });
      try {
        saveSpeech(configPath(env, home), { voice: id });
      } catch (e) {
        log(`고른 목소리를 설정에 적지 못했습니다. 다시 켜면 앞의 목소리로 돌아갑니다: ${String(e)}`);
      }
      this.#fillPhrases();
    } else log(`없는 목소리: ${id}`);
    send({ t: "voice", id: this.#tts.voice }); // 앱의 메뉴는 이 답으로 표시를 바꾼다.
  }

  #useRate(rate: number): void {
    this.#rate = rate;
    if (this.#tts instanceof QwenEngine) this.#tts.rate = rate;
  }

  /** 메뉴나 말로 고른 빠르기. 다음 소리부터 쓰고 설정에 남긴다. */
  #setRate(rate: number): void {
    const { send, log, env, home } = this.#o;
    this.#useRate(Math.min(RATES.max, Math.max(RATES.min, Math.round(rate * 100) / 100)));
    this.#journal.metric({ ev: "rate", at: Date.now(), rate: this.#rate });
    try {
      saveSpeech(configPath(env, home), { rate: this.#rate });
    } catch (e) {
      log(`고른 빠르기를 설정에 적지 못했습니다: ${String(e)}`);
    }
    send({ t: "rate", rate: this.#rate });
  }

  #played(event: PlayEvent): void {
    if (event.t === "play_started") {
      this.#filler?.started(event.id);
      this.#pointer.started(event.id, event.at);
    } else {
      if (event.id === this.#telling?.item && event.outcome === "done") this.#telling = null;
      this.#filler?.ended(event.id);
      this.#pointer.ended(event.id);
    }
    this.#feed(event);
  }

  /** 저장하지 않은 말을 만든다. 조각을 메모리로 읽고 임시 파일은 지운다. */
  async #synthParts(text: string): Promise<Buffer[] | null> {
    if (this.#tts.kind !== "file" || this.#closing) return null;
    const parts: Buffer[] = [];
    let r = await this.#tts.synthesize(text, AbortSignal.timeout(30_000)).catch(() => null);
    while (r) {
      if (!r.ok) return null;
      parts.push(await readFile(r.wav));
      await remove(r.wav).catch(() => {});
      r = r.next ? await r.next : null;
    }
    return parts;
  }

  /** 부품을 바꿔 쓰기 시작했다고 한 번 말한다. 나았다 나빠지기를 되풀이해도 자주 말하지 않는다. */
  #trouble(id: string, text: string | null): void {
    if (text === null) this.#telling = null; // 말하기 전에 나았다.
    this.#journal.metric({ ev: "trouble", at: Date.now(), id, ok: text === null });
    if (text === null || this.#closing || Date.now() - (this.#told.get(id) ?? 0) < TROUBLE_MS) return;
    this.#told.set(id, Date.now());
    this.#telling = { id, text, item: null, left: 1 };
    if (this.#early) this.#early.push({ t: "trouble", id, text });
    else this.#feed({ t: "trouble", id, text });
  }

  /** 고장을 알리는 말이 끊겨 버려졌다. */
  #tellAgain(): void {
    const t = this.#telling;
    if (!t || t.item === null) return;
    t.item = null;
    if (t.left-- > 0) this.#feed({ t: "trouble", id: t.id, text: t.text });
    else this.#telling = null;
  }

  // ---- 앱에서 온 메시지 ----

  receive(msg: AppMessage): void {
    if (this.#closing) return;
    switch (msg.t) {
      case "hello":
        this.#more = msg.more === true;
        this.#canTick = msg.heard === true;
        this.#canRate = msg.rate === true;
        this.#canPing = msg.ping === true;
        if (this.#canRate) this.#useRate(this.#o.config.speechRate);
        void this.#hello(msg.proto);
        return;
      case "ping":
        this.#o.send({ t: "pong", n: msg.n });
        return;
      case "quit":
        void this.shutdown(0);
        return;
      case "rate":
        this.#setRate(msg.rate);
        return;
      case "voice":
        this.#setVoice(msg.id);
        return;
      case "apple_stt":
        this.#stt.handle(msg);
        if (this.#cue?.reqId === msg.reqId) this.#settleCue(msg.ok ? (msg.text ?? null) : null);
        if (msg.ok && msg.text) this.#filler?.guess(msg.text);
        return;
      case "play_started": {
        const id = itemId(msg.id);
        const item = this.#spoken.get(id);
        if (item) {
          const { turnId, source, text } = item;
          this.#journal.metric({ ev: "play_started", at: msg.at, turnId, id, source: text === PULSE ? "pulse" : source, chars: text.length });
        }
        this.#player.handle(msg);
        return;
      }
      case "play_ended":
        this.#journal.metric({ ev: "play_ended", at: msg.at, id: itemId(msg.id), outcome: msg.outcome });
        this.#player.handle(msg);
        return;
      case "key":
        this.#journal.metric({ ev: "key", at: msg.at, down: msg.down });
        this.#dropCue();
        this.#filler?.hushed(msg.at);
        if (msg.down) {
          void this.#prepareStt(); // 말하는 동안 모델이 올라온다.
          void this.#prepareTts();
        }
        break;
      case "recorded":
        if (msg.quietMs !== undefined) this.#journal.metric({ ev: "endpoint", at: Date.now(), quietMs: msg.quietMs });
        break;
      case "error":
        this.#o.log(`앱 오류: ${msg.code}: ${msg.message}`);
        break;
    }
    const event = toMachineEvent(msg);
    if (event) this.#feed(event);
  }

  async #hello(proto: number): Promise<void> {
    const { config, send } = this.#o;
    if (proto !== PROTO) {
      this.#fatal("proto_mismatch", "앱과 데몬의 버전이 다릅니다. scripts/build-app.sh를 다시 실행해 주세요.");
      return;
    }
    void this.#tools.warm(); // 워커와 작업 공간의 이름을 첫 받아쓰기부터 쓴다.
    const startedAt = performance.now();
    // 파일형 엔진의 목소리 이름은 앱이 모른다. 앱은 실패했을 때의 시스템 음성만 맡는다.
    const voice = this.#tts.kind === "file" ? "auto" : config.tts.voice;
    const choice = this.#tts instanceof QwenEngine ? { voices: this.#voices(), voiceId: this.#tts.voice } : {};
    send({ t: "config", hotkey: config.hotkey, maxRecordMs: config.maxRecordMs, ...(config.tapMs === DEFAULTS.tapMs ? {} : { tapMs: config.tapMs }), voice, ...choice, ...(this.#rate === 1 ? {} : { rate: this.#rate }), ...(this.#canPing ? { ping: true } : {}) });
    this.#haiku?.warm();
    const [sttOk] = await Promise.all([
      this.#prepareStt(), // 설치 직후 첫 기동의 GPU 컴파일(7~8초)을 첫 발화 전에 끝낸다.
      Promise.race([this.#prepareTts(), sleep(TTS_READY_MS, undefined, { ref: false })]),
      this.#brain.start().catch(() => {}), // 실패는 dead가 알린다.
    ]);
    if (this.#closing) return;
    if (!sttOk) {
      const message = "음성 인식 모델을 띄우지 못해 Apple 인식기로 받아 적습니다. scripts/setup.sh를 실행해 주세요.";
      send({ t: "error", code: "stt_unavailable", message, fatal: false });
    }
    this.#journal.metric({ ev: "ready", at: Date.now(), ms: Math.round(performance.now() - startedAt) });
    send({ t: "ready" });
    this.#monitor.ready();
    const early = this.#early ?? [];
    this.#early = null;
    for (const e of early) this.#feed(e);
    this.#workers.resume();
    const cut = this.#actions.resume();
    if (cut !== null) {
      const text = `앱이 승인받은 일(${cut})을 하다가 꺼졌다. 끝났는지 알 수 없고 다시 실행하지 않았다. 그렇게 말하고, 결과를 확인해 달라고 한다. 스스로 다시 하지 않는다.`;
      this.#journal.say("알림", text);
      this.#feed({ t: "notice", id: `n${++this.#notices}`, text });
    }
    this.#fillPhrases();
  }

  async #prepareTts(): Promise<void> {
    const startedAt = performance.now();
    const ok = await this.#tts.prepare().then(
      () => true,
      (e: unknown) => {
        this.#o.log(`합성 엔진 준비 실패. 시스템 음성으로 읽습니다: ${String(e)}`);
        return false;
      },
    );
    const ms = Math.round(performance.now() - startedAt);
    if (this.#tts.kind === "file") this.#journal.metric({ ev: "tts_prepared", at: Date.now(), ms, ok });
  }

  async #prepareStt(): Promise<boolean> {
    const startedAt = performance.now();
    const ok = await this.#stt.prepare().then(
      () => true,
      (e: unknown) => {
        this.#o.log(`음성 인식 준비 실패: ${String(e)}`);
        return false;
      },
    );
    this.#journal.metric({ ev: "stt_prepared", at: Date.now(), ms: Math.round(performance.now() - startedAt), ok });
    return ok;
  }

  // ---- 상태 기계 ----

  #feed(event: MachineEvent): void {
    if (this.#closing) return;
    this.#inbox.push(event);
    if (this.#busy) return; // 효과를 실행하는 중에 생긴 이벤트는 다음 차례에 처리한다.
    this.#busy = true;
    for (let next = this.#inbox.shift(); next; next = this.#inbox.shift()) {
      const r = step(this.#state, next);
      this.#state = r.state;
      for (const effect of r.effects) this.#run(effect);
    }
    this.#busy = false;
    this.#monitor.state(this.#state);
    if (!isApproving(this.#state.name)) for (const go of this.#calm.splice(0)) go();
  }

  #run(effect: Effect): void {
    const { config, send, log } = this.#o;
    if (effect.t === "enqueue") {
      this.#dropCue(); // 알아듣지 못했다는 안내다. 받아 적은 말이면 send_turn에서 이미 정했다.
      this.#spoken.set(effect.id, effect);
      if (effect.source === "fixed") this.#journal.say("안내", effect.text);
      if (this.#telling && effect.source === "fixed" && effect.text === this.#telling.text) this.#telling.item = effect.id;
      if (effect.source === "main") this.#filler?.mainQueued();
      this.#filler?.queued(effect.id);
      this.#pointer.queued(effect.id, effect.focus);
    } else if (effect.t === "clear_queue" || effect.t === "hold_queue") {
      this.#filler?.cleared();
      if (effect.t === "clear_queue") this.#tellAgain();
      if (effect.t === "clear_queue") this.#pointer.cleared();
      else this.#pointer.stopped();
    }
    else if (effect.t === "filler") this.#filler?.set(effect.on, effect.turnId);
    if (applySpeechEffect(this.#queue, effect)) return;
    switch (effect.t) {
      case "backchannel":
        if (effect.turnId !== null) this.#queue.beginTurn(effect.turnId);
        if (effect.peakRms < config.stt.silencePeakRms) return;
        // 들었다는 신호를 바로 낸다(D32). 맞장구는 무슨 말인지 보고 정한다(D14).
        if (this.#canTick) send({ t: "sound", name: "heard" });
        if (effect.turnId !== null) this.#cue = { turnId: effect.turnId, reqId: null, timer: setTimeout(() => this.#settleCue(null), CUE_WAIT_MS) };
        return;
      case "transcribe":
        void this.#transcribe(effect.reqId, effect.wavs);
        return;
      case "cancel_transcribe":
        if (this.#transcribing?.reqId === effect.reqId) this.#transcribing.abort.abort();
        return;
      case "listen":
        send({ t: "listen", at: effect.at, on: effect.on });
        return;
      case "discard_wav":
        unlink(effect.wav, (e) => e && log(`녹음을 지우지 못함: ${e.message}`));
        return;
      case "send_turn": {
        const { turnId, origin, text } = effect;
        this.#dropOutput();
        this.#channel = new Channel();
        this.#show = origin === "user" && asksForScreen(text);
        this.#output = this.#newOutput(turnId, this.#show);
        this.#mark = undefined;
        this.#sentences = 0;
        this.#sawText = false;
        for (const [id, item] of this.#spoken) if (item.turnId !== turnId) this.#spoken.delete(id); // 이 턴의 맞장구는 이미 들어 있다.
        this.#heard = origin === "user" ? text : undefined;
        this.#journal.metric({ ev: "turn", at: Date.now(), turnId, origin });
        if (origin === "user") {
          this.#journal.say("나", text);
          if (this.#cue?.turnId === turnId) this.#settleCue(text);
          this.#filler?.begin(turnId, text);
        }
        this.#turnId = turnId;
        this.#brain.send(turnId, userMessage({ ...effect, late: this.#late.splice(0), outcomes: this.#outcomes.splice(0), missed: this.#missed.splice(0).map((m) => m.title) }));
        return;
      }
      case "interrupt_turn":
        this.#journal.metric({ ev: "interrupt", at: Date.now(), turnId: effect.turnId });
        this.#journal.say("안내", "(답변을 중단함)");
        this.#turnId = null;
        this.#dropOutput();
        this.#brain.interrupt(effect.turnId);
        this.#filler?.interrupted(effect.turnId);
        return;
      case "start_timer": {
        const { name, key, ms } = effect;
        clearTimeout(this.#timers.get(name));
        this.#timers.set(name, setTimeout(() => this.#feed({ t: "timer", name, key }), ms));
        return;
      }
      case "cancel_timer":
        clearTimeout(this.#timers.get(effect.name));
        return;
      case "hud": {
        if (effect.state === "idle") {
          // 톡 누른 뒤의 소리가 말이 아니었다. 듣고 있다는 진행음이 남지 않게 한다.
          this.#dropCue();
          this.#filler?.hushed(Date.now());
        }
        const text = effect.text ?? (effect.state === "thinking" ? this.#heard : undefined);
        send({ t: "hud", state: effect.state, ...(text === undefined ? {} : { text }) });
        return;
      }
      case "sound":
        send({ t: "sound", name: effect.name });
        return;
      case "judge":
        void this.#judge(effect.actionId, effect.wav);
        return;
      case "execute":
        void this.#execute(effect.actionId);
        return;
      case "cancel_action":
        this.#judging?.abort();
        this.#journal.metric({ ev: "action", at: Date.now(), id: effect.actionId, what: "cancelled", why: effect.why });
        this.#actions.cancel(effect.actionId, effect.why);
        return;
    }
  }

  // ---- 승인 ----

  /** 승인을 묻는 중이면 끝날 때까지 기다린다. */
  async #quiet(): Promise<void> {
    while (isApproving(this.#state.name) && !this.#closing) await new Promise<void>((resolve) => this.#calm.push(resolve));
  }

  /** 음성 Claude가 부탁한 위험한 일. 대상을 확정해 두고, 지금의 대화가 끝나면 데몬이 직접 묻는다. */
  async #request(req: Request, from: AskedBy | null): Promise<{ ok: boolean; why: string }> {
    const turn = this.#turnId;
    const r = await this.#actions.propose(req, from, () => turn !== null && this.#turnId === turn && !this.#closing);
    if (!r.ok) {
      this.#journal.metric({ ev: "action", at: Date.now(), id: "", what: "refused", kind: req.kind });
      return { ok: false, why: r.why };
    }
    this.#journal.metric({ ev: "action", at: Date.now(), id: r.proposal.actionId, what: "asked", kind: req.kind });
    this.#feed({ t: "action_proposed", ...r.proposal });
    return { ok: true, why: "" };
  }

  async #judge(actionId: string, wav: string): Promise<void> {
    const abort = (this.#judging = new AbortController());
    const startedAt = performance.now();
    const heard = await this.#stt.approve(wav, abort.signal);
    if (abort.signal.aborted) return;
    const result = verdict(heard);
    this.#journal.metric({ ev: "judged", at: Date.now(), id: actionId, verdict: result, cut: heard.cut, ms: Math.round(performance.now() - startedAt) });
    if (result !== "other" && heard.main.ok) this.#journal.say("나", heard.main.text); // 다른 지시면 새 발화로 다시 적는다.
    this.#feed({ t: "judged", actionId, verdict: result });
  }

  async #execute(actionId: string): Promise<void> {
    const startedAt = performance.now();
    const r = await this.#actions.execute(actionId);
    this.#journal.metric({ ev: "action", at: Date.now(), id: actionId, what: r.skipped ? "skipped" : r.ok ? "done" : "failed", ms: Math.round(performance.now() - startedAt) });
    this.#feed({ t: "action_done", actionId, ok: r.ok, message: r.message, ...(r.skipped ? { skipped: true } : {}) });
    if (r.again) this.#feed({ t: "action_proposed", ...r.again });
  }

  // ---- 받아쓰기 ----

  async #transcribe(reqId: string, wavs: string[]): Promise<void> {
    const { config, log } = this.#o;
    const abort = new AbortController();
    this.#transcribing = { reqId, abort };
    const startedAt = performance.now();
    let joined: string | null = null;
    let result: SttResult;
    try {
      if (wavs.length > 1) {
        const dir = join(config.dataDir, "tmp");
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        joined = join(dir, `joined-${process.pid}-${reqId}.wav`);
        await joinWavs(wavs, joined);
      }
      result = await this.#stt.transcribe(joined ?? wavs[0]!, {
        mode: "command",
        terms: mergeTerms(config.stt.terms, this.#tools.aliases()),
        signal: abort.signal,
      });
    } catch (e) {
      result = { ok: false, reason: "engine_error", detail: String(e) };
    }
    if (joined !== null) await remove(joined).catch(() => {}); // 잇지 못했으면 파일이 없다.
    if (!result.ok && result.reason !== "aborted") log(`받아쓰기 결과 없음: ${result.reason} ${result.detail ?? ""}`);
    this.#journal.metric({
      ev: "stt",
      at: Date.now(),
      reqId,
      ok: result.ok,
      ms: Math.round(performance.now() - startedAt),
      alt: result.ok && result.alt !== undefined,
      ...(result.ok ? {} : { reason: result.reason }),
    });
    if (!abort.signal.aborted) this.#feed({ t: "stt_result", reqId, result });
  }

  // ---- 답변 ----

  #onText(turnId: string, delta: string): void {
    if (!this.#sawText) this.#journal.metric({ ev: "first_text", at: Date.now(), turnId });
    this.#sawText = true;
    this.#onPieces(turnId, this.#channel.push(delta));
  }

  #onPieces(turnId: string, pieces: Piece[]): void {
    this.#output.push(pieces);
    // 공백 채우기는 음성으로 나갈 글만 안다. 화면의 글은 말한 것이 아니다.
    const said = pieces.flatMap((p) => (p.t === "sentence" ? [unmark(p.text).text] : [])).join(" ");
    if (said !== "" || this.#channel.writing === null) this.#filler?.text(turnId, said);
    if (this.#channel.writing !== this.#writing) {
      this.#writing = this.#channel.writing;
      if (this.#writing !== null) {
        this.#screen.prepare();
        this.#filler?.writing(turnId);
      }
    }
  }

  #newOutput(turnId: string, show: boolean): TurnOutput {
    return new TurnOutput({
      add: async (note, signal) => {
        const startedAt = performance.now();
        this.#journal.say("화면", `${note.title}: ${note.body}`);
        const ok = await this.#screen.add(note, show, signal);
        this.#journal.metric({ ev: "note", at: Date.now(), turnId, ok, ms: Math.round(performance.now() - startedAt), chars: note.body.length });
        return ok;
      },
      say: (text) => this.#say(turnId, text),
      hold: (on) => this.#filler?.hold(on),
      missed: (title) => this.#miss(title),
      waitMs: this.#o.config.screenWaitMs,
    });
  }

  /** 띄우지 못한 글을 적어 둔다. 돌려준 것을 부르면 지운다. */
  #miss(title: string): () => void {
    const m = { title };
    this.#missed.push(m);
    return () => void (this.#missed = this.#missed.filter((x) => x !== m));
  }

  /** 답을 그만 내보낸다. 쓰다 만 글은 더하지 않고, 더하지 않았다고 다음에 알린다. */
  #dropOutput(): void {
    const { writing } = this.#channel;
    if (writing !== null) this.#miss(writing);
    this.#channel = new Channel();
    this.#writing = null;
    this.#output.cancel();
  }

  /** 문장 하나를 대기열에 넣는다. 읽을 것이 없으면 false */
  #say(turnId: string, written: string): boolean {
    const { text: raw, mark } = unmark(written);
    this.#mark = mark ?? this.#mark;
    const text = speakable(raw);
    if (text === "") return false; // 표시만 있는 줄이면 다음 문장이 그 구역을 가리킨다.
    const focus = this.#mark === undefined ? undefined : this.#screen.part(this.#mark);
    this.#mark = undefined;
    const id = `${turnId}-${++this.#sentences}`;
    this.#journal.metric({ ev: "sentence", at: Date.now(), turnId, id });
    this.#journal.say("답", raw);
    this.#feed({ t: "sentence", turnId, id, text, source: "main", ...(focus === undefined ? {} : { focus }) });
    return true;
  }

  // ---- 끝내기 ----

  /** 스스로 고칠 수 없는 문제. 앱이 다시 띄우고, 되풀이되면 이 말을 보여 준다. */
  #fatal(code: ErrorCode, message: string): void {
    if (this.#closing) return;
    this.#journal.say("오류", message);
    this.#o.send({ t: "error", code, message, fatal: true });
    void this.shutdown(1);
  }

  async shutdown(code: number): Promise<void> {
    if (this.#closing) return;
    this.#closing = true;
    for (const t of this.#timers.values()) clearTimeout(t);
    this.#dropCue();
    this.#transcribing?.abort.abort();
    this.#judging?.abort();
    this.#actions.dispose();
    this.#output.cancel();
    this.#brain.dispose();
    const left = this.#workers.leave().catch((e: unknown) => this.#o.log(`로그 터미널을 닫지 못함: ${String(e)}`)).finally(() => this.#runner.dispose());
    this.#filler?.dispose();
    this.#haiku?.dispose();
    const tts = this.#tts;
    const cleanup = Promise.allSettled([left, this.#stt.dispose(), tts.kind === "file" ? tts.dispose() : undefined]);
    const { promise: late, resolve } = Promise.withResolvers<void>();
    const timer = setTimeout(resolve, SHUTDOWN_MS);
    await Promise.race([cleanup, late]);
    clearTimeout(timer);
    this.#monitor.close();
    this.#o.send({ t: "bye" });
    this.#o.exit(code);
  }
}

/** 재생기가 이어 붙이는 소리의 id 뒤에 붙인 번호(t1-2~3)를 뗀다. */
const itemId = (wire: string): string => wire.replace(/~\d+$/, "");
