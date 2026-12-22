// 상태 기계를 이벤트로 몰고 다니는 시험 도구. 받은 상태를 얼려 두어 step이 입력을 고치면 바로 드러난다.
import assert from "node:assert/strict";
import { initialState, step } from "../src/machine.ts";
import type { Effect, MachineConfig, MachineEvent, MachineState, StateName, TimerName, Verdict } from "../src/machine.ts";

export const CONFIG: MachineConfig = {
  tapMs: 300,
  maxRecordMs: 60_000,
  approval: { answerMs: 20_000, graceMs: 3_000, judgeMs: 5_000, execMs: 120_000 },
};

type Of<T extends Effect["t"]> = Extract<Effect, { t: T }>;

function freeze<T>(v: T): T {
  if (typeof v === "object" && v !== null) {
    Object.values(v).forEach(freeze);
    Object.freeze(v);
  }
  return v;
}

export class Driver {
  state: MachineState;
  /** 직전 이벤트의 효과 */
  fx: Effect[] = [];
  all: Effect[] = [];
  now = 1_000_000;
  #wav = 0;

  constructor(config: MachineConfig = CONFIG) {
    this.state = freeze(initialState(config));
  }

  send(event: MachineEvent): this {
    const r = step(this.state, freeze(event));
    this.state = freeze(r.state);
    this.fx = r.effects;
    this.all.push(...r.effects);
    return this;
  }

  // ---- 살펴보기 ----
  is(name: StateName): this {
    assert.equal(this.state.name, name);
    return this;
  }
  get<T extends Effect["t"]>(t: T): Of<T>[] {
    return this.fx.filter((e): e is Of<T> => e.t === t);
  }
  one<T extends Effect["t"]>(t: T): Of<T> {
    const xs = this.get(t);
    assert.equal(xs.length, 1, `${t} 효과가 하나여야 한다: ${JSON.stringify(this.fx)}`);
    return xs[0]!;
  }
  none(...ts: Effect["t"][]): this {
    for (const t of ts) assert.deepEqual(this.get(t), [], `${t} 효과가 없어야 한다`);
    return this;
  }
  last<T extends Effect["t"]>(t: T): Of<T> {
    const x = this.all.findLast((e): e is Of<T> => e.t === t);
    assert.ok(x, `${t} 효과가 나온 적이 없다`);
    return x;
  }
  executed(): string[] {
    return this.all.filter((e): e is Of<"execute"> => e.t === "execute").map((e) => e.actionId);
  }

  // ---- 이벤트 ----
  key(): this {
    return this.send({ t: "key_down", at: this.now });
  }
  rec(ms = 1500): this {
    return this.send({ t: "recorded", wav: `/w/${++this.#wav}.wav`, ms, peakRms: 0.2 });
  }
  /** 톡 눌렀다 떼고 앱이 이어 들을지 묻는다. 녹음은 아직 끝나지 않았다. */
  tapped(): this {
    return this.send({ t: "tapped", at: this.now });
  }
  silence(ms = 5_100): this {
    return this.send({ t: "recorded", wav: `/w/${++this.#wav}.wav`, ms, peakRms: 0.002, silent: true });
  }
  tap(): this {
    return this.rec(299);
  }
  stt(text: string): this {
    return this.send({ t: "stt_result", reqId: this.last("transcribe").reqId, result: { ok: true, text, ms: 900 } });
  }
  sttFail(reason: "no_speech" | "engine_error" | "timeout" | "aborted"): this {
    return this.send({ t: "stt_result", reqId: this.last("transcribe").reqId, result: { ok: false, reason } });
  }
  turnId(): string {
    return this.last("send_turn").turnId;
  }
  main(id: string, text = `${id} 문장입니다.`): this {
    return this.send({ t: "sentence", turnId: this.turnId(), id, text, source: "main" });
  }
  filler(id: string, text = "보고 있어요."): this {
    return this.send({ t: "sentence", turnId: this.turnId(), id, text, source: "filler" });
  }
  done(): this {
    return this.send({ t: "turn_done", turnId: this.turnId() });
  }
  started(id = this.last("enqueue").id): this {
    return this.send({ t: "play_started", id, at: this.now });
  }
  ended(id = this.last("enqueue").id, outcome: "done" | "stopped" | "failed" = "done"): this {
    return this.send({ t: "play_ended", id, at: this.now, outcome });
  }
  played(id = this.last("enqueue").id): this {
    return this.started(id).ended(id);
  }
  fire(name: TimerName): this {
    return this.send({ t: "timer", name, key: this.last("start_timer").name === name ? this.last("start_timer").key : this.key_(name) });
  }
  key_(name: TimerName): string {
    const x = this.all.findLast((e): e is Of<"start_timer"> => e.t === "start_timer" && e.name === name);
    assert.ok(x, `${name} 타이머가 걸린 적이 없다`);
    return x.key;
  }
  propose(actionId = "a1", label = "push"): this {
    return this.send({ t: "action_proposed", actionId, question: `${actionId}: ${label}할까요?`, label });
  }
  judged(verdict: Verdict, actionId = this.last("judge").actionId): this {
    return this.send({ t: "judged", actionId, verdict });
  }
  notice(text = "워커가 끝났어요"): this {
    return this.send({ t: "notice", id: "n", text });
  }
  result(ok: boolean, message = "", actionId = this.last("execute").actionId): this {
    return this.send({ t: "action_done", actionId, ok, message });
  }

  // ---- 자주 쓰는 출발점 ----
  thinking(text = "워커들 뭐 해?"): this {
    return this.key().rec().stt(text).is("Thinking");
  }
  speaking(id = "m1", text?: string): this {
    return this.thinking().main(id, text).started(id).is("Speaking");
  }
  asking(actionId = "a1", label = "push"): this {
    return this.propose(actionId, label).is("Asking");
  }
  awaiting(actionId = "a1", label = "push"): this {
    return this.asking(actionId, label).played().is("AwaitAnswer");
  }
  judging(actionId = "a1", label = "push"): this {
    return this.awaiting(actionId, label).key().rec(900).is("Judging");
  }
  grace(actionId = "a1", label = "push"): this {
    return this.judging(actionId, label).judged("approve").is("Grace");
  }
  executing(actionId = "a1", label = "push"): this {
    return this.grace(actionId, label).played().fire("grace").is("Executing");
  }
}
