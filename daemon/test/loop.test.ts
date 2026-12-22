// 상태 기계, 대기열, 재생기를 실제로 이어 붙이고 설계 2절대로 움직이는 가짜 앱과 메시지를 주고받는다.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { initialState, step } from "../src/machine.ts";
import type { Effect, MachineEvent } from "../src/machine.ts";
import { encode, parseAppLine, toMachineEvent } from "../src/protocol.ts";
import type { AppMessage, DaemonMessage } from "../src/protocol.ts";
import { Player, createTtsEngine } from "../src/speech/player.ts";
import { SpeechQueue, applySpeechEffect } from "../src/speech/queue.ts";
import type { TtsEngine } from "../src/speech/types.ts";
import { CONFIG } from "../testkit/driver.ts";

type StopOrder = "key 먼저" | "멈춤 먼저";

class Loop {
  state = initialState(CONFIG);
  effects: Effect[] = [];
  now = 0;
  timers = new Map<string, string>();
  wavs = 0;
  // 앱
  playing: { id: string; text: string } | null = null;
  recording = false;
  /** 끝까지 재생된 소리 */
  heard: string[] = [];
  problems: string[] = [];
  #inbox: MachineEvent[] = [];
  #busy = false;
  queue: SpeechQueue;
  player: Player;
  order: StopOrder;

  constructor(engine: TtsEngine, order: StopOrder) {
    this.order = order;
    this.player = new Player({
      engine, now: () => this.now, removeWav: () => {},
      emit: (e) => this.queue.handle(e),
      send: (m) => this.toApp(m),
    });
    this.queue = new SpeechQueue({ player: this.player, now: () => this.now, emit: (e) => this.feed(e) });
  }

  feed(e: MachineEvent): void {
    this.#inbox.push(e);
    if (this.#busy) return; // 효과를 실행하는 중에 생긴 이벤트는 다음 차례에 처리한다.
    this.#busy = true;
    for (let next = this.#inbox.shift(); next; next = this.#inbox.shift()) {
      const r = step(this.state, next);
      this.state = r.state;
      for (const f of r.effects) {
        this.effects.push(f);
        applySpeechEffect(this.queue, f);
        if (f.t === "start_timer") this.timers.set(f.name, f.key);
        if (f.t === "cancel_timer") this.timers.delete(f.name);
      }
    }
    this.#busy = false;
  }

  // ---- 앱 ----
  toApp(m: DaemonMessage): void {
    const msg = JSON.parse(encode(m)) as DaemonMessage;
    if (msg.t === "play" || msg.t === "play_audio") {
      if (this.playing) this.problems.push(`겹침: ${this.playing.id}, ${msg.id}`);
      if (this.recording) this.problems.push(`녹음 중 재생: ${msg.id}`);
      this.playing = { id: msg.id, text: msg.t === "play" ? msg.text : msg.wav };
    } else if (msg.t === "stop" && this.playing) {
      const { id } = this.playing;
      this.playing = null;
      this.fromApp({ t: "play_ended", id, at: this.now, outcome: "stopped" });
    }
  }
  fromApp(m: AppMessage): void {
    const p = parseAppLine(JSON.stringify(m));
    assert.equal(p.kind, "message");
    const e = p.kind === "message" ? toMachineEvent(p.msg) : null;
    if (!e) return;
    if (e.t === "play_started" || e.t === "play_ended") this.player.handle(e);
    else this.feed(e);
  }
  press(): void {
    if (this.recording) return;
    this.recording = true;
    const id = this.playing?.id;
    this.playing = null;
    const key = () => this.fromApp({ t: "key", down: true, at: this.now });
    const stopped = () => id && this.fromApp({ t: "play_ended", id, at: this.now, outcome: "stopped" });
    if (this.order === "key 먼저") { key(); stopped(); } else { stopped(); key(); }
  }
  release(ms = 1000): void {
    if (!this.recording) return;
    this.recording = false;
    this.fromApp({ t: "key", down: false, at: this.now });
    this.fromApp({ t: "recorded", wav: `/w/${++this.wavs}`, ms, peakRms: 0.2 });
  }
  startPlay(): void {
    if (this.playing) this.fromApp({ t: "play_started", id: this.playing.id, at: this.now });
  }
  endPlay(outcome: "done" | "failed" = "done"): void {
    if (!this.playing) return;
    const { id, text } = this.playing;
    this.playing = null;
    if (outcome === "done") this.heard.push(text);
    this.fromApp({ t: "play_ended", id, at: this.now, outcome });
  }
  fire(name: string): void {
    const key = this.timers.get(name);
    if (key === undefined) return;
    this.timers.delete(name);
    this.feed({ t: "timer", name, key } as MachineEvent);
  }
  stt(text: string | null): void {
    this.feed({
      t: "stt_result", reqId: this.state.sttReqId ?? "없음",
      result: text === null ? { ok: false, reason: "no_speech" } : { ok: true, text, ms: 1 },
    });
  }
  say(text: string, source: "main" | "filler" = "main"): void {
    this.feed({ t: "sentence", turnId: this.state.turn?.id ?? "없음", id: `x${this.effects.length}-${text}`, text, source });
  }
  async playAll(): Promise<void> {
    for (let i = 0; i < 50; i++) {
      await tick();
      if (!this.playing) return;
      this.startPlay();
      this.endPlay();
    }
    assert.fail("재생이 끝나지 않는다");
  }
}

const engines: Record<string, () => TtsEngine> = {
  text: () => createTtsEngine("system"),
  file: () => ({
    id: "fake", kind: "file", prepare: async () => {}, dispose: async () => {},
    synthesize: async (t) => ({ ok: true, wav: t }),
  }),
};

for (const kind of ["text", "file"]) {
  for (const order of ["key 먼저", "멈춤 먼저"] as const) {
    describe(`이어 붙인 흐름 (${kind}형, 앱이 ${order} 알림)`, () => {
      const loop = () => new Loop(engines[kind]!(), order);

      test("끼어들어 말하면 남은 답은 나오지 않고 새 답만 나온다", async () => {
        const x = loop();
        x.press(); x.release(); x.stt("질문"); x.say("하나."); x.say("둘."); x.say("셋.");
        await tick(); x.startPlay(); x.endPlay(); await tick(); x.startPlay();
        x.press(); x.release(); x.stt("새 질문");
        x.say("새 답."); x.feed({ t: "turn_done", turnId: x.state.turn!.id });
        await x.playAll();
        assert.deepEqual(x.heard, ["하나.", "새 답."]);
        assert.equal(x.state.name, "Idle");
        assert.deepEqual(x.problems, []);
      });

      test("눌렀지만 말하지 않으면 끊긴 문장부터 다시 읽는다", async () => {
        const x = loop();
        x.press(); x.release(); x.stt("질문"); x.say("하나."); x.say("둘.");
        await tick(); x.startPlay();
        x.press(); await tick(); x.say("셋."); await tick(); x.release(); x.stt(null);
        x.feed({ t: "turn_done", turnId: x.state.turn!.id });
        await x.playAll();
        assert.deepEqual(x.heard, ["하나.", "둘.", "셋."]);
        assert.equal(x.state.name, "Idle");
        assert.deepEqual(x.problems, []);
      });

      test("승인 흐름: 질문을 듣고 승인하고 안내를 들은 뒤 실행한다", async () => {
        const x = loop();
        x.feed({ t: "action_proposed", actionId: "a1", question: "push할까요?", label: "push" });
        await x.playAll();
        x.press(); x.release(); x.feed({ t: "judged", actionId: "a1", verdict: "approve" });
        await x.playAll();
        x.fire("grace");
        x.feed({ t: "action_done", actionId: "a1", ok: true, message: "" });
        await x.playAll();
        assert.deepEqual(x.heard, ["push할까요?", "승인으로 들었습니다. 3초 뒤에 push합니다. 멈추려면 단축키를 누르세요.", "push했습니다."]);
        assert.equal(x.state.name, "Idle");
      });

      test("무작위로 섞어도 겹치거나 녹음 중에 틀지 않고, 마지막에는 Idle로 돌아온다", async () => {
        let seed = 7;
        const rnd = (n: number) => {
          seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
          return Math.floor((seed / 0x80000000) * n);
        };
        for (let round = 0; round < 60; round++) {
          const x = loop();
          let n = 0;
          const acts = [
            () => x.press(), () => x.release(), () => x.release(100), () => x.stt("말"), () => x.stt(null),
            () => x.say("답입니다."), () => x.say("답입니다."), () => x.say("보고 있어요. 잠시만 기다려 주세요.", "filler"),
            () => x.state.turn && x.feed({ t: "turn_done", turnId: x.state.turn.id }),
            () => x.startPlay(), () => x.startPlay(), () => x.endPlay(), () => x.endPlay(), () => x.endPlay("failed"),
            () => x.feed({ t: "notice", id: "n", text: "소식" }),
            () => x.feed({ t: "action_proposed", actionId: `a${++n}`, question: "할까요?", label: "push" }),
            () => x.state.action && x.feed({ t: "judged", actionId: x.state.action.id, verdict: rnd(2) ? "approve" : "ambiguous" }),
            () => x.state.running[0] && x.feed({ t: "action_done", actionId: x.state.running[0].id, ok: true, message: "" }),
            () => x.fire("stt"), () => x.fire("answer"), () => x.fire("judge"), () => x.fire("grace"),
          ];
          for (let i = 0; i < 120; i++) {
            x.now += rnd(700);
            acts[rnd(acts.length)]!();
            if (rnd(3) === 0) await tick();
          }
          // 정상적으로 마무리하면 어떤 상태에서든 Idle에 닿아야 한다.
          for (let i = 0; i < 200 && !(x.state.name === "Idle" && !x.playing); i++) {
            x.release();
            x.stt(null);
            if (x.state.turn) x.feed({ t: "turn_done", turnId: x.state.turn.id });
            await x.playAll();
            for (const t of ["stt", "answer", "judge", "grace", "exec"]) x.fire(t);
          }
          assert.deepEqual(x.problems, [], `round ${round}`);
          assert.equal(x.state.name, "Idle", `round ${round}`);
          assert.deepEqual(x.state.speech, []);
        }
      });
    });
  }
}
