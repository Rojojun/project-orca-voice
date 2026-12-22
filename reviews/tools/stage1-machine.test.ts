// 1단계 평가자 시험: 상태 기계를 설계 3절의 이벤트와 효과만으로 확인한다. 상태의 내부 모양은 보지 않는다.
// 사용: DAEMON=<daemon 폴더의 절대 경로> node --test reviews/tools/stage1-machine.test.ts   (FUZZ=반복 횟수, 기본 3000)
// 실패하면 먼저 설계 문장과 대조한다. 설계가 허용하는 다른 해석이면 감점하지 않고 이 시험을 고친다.
import test from "node:test";
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
const { step, initialState } = await import(pathToFileURL(`${process.env.DAEMON}/src/machine.ts`).href);

const config = {
  hotkey: "ctrl+shift+space", maxRecordMs: 60000, tapMs: 300, bins: {},
  stt: { engine: "whisper", silencePeakRms: 0.01, terms: [], whisper: { idleUnloadMs: 1800000 } }, tts: { engine: "system", voice: "auto" },
  brain: {}, filler: { enabled: true }, worker: {}, approval: { answerMs: 20000, graceMs: 3000, judgeMs: 5000, execMs: 120000 }, dataDir: "/nonexistent",
};
type Any = Record<string, any>;

// 앱과 데몬의 나머지를 흉내 낸다: 재생 대기열, 타이머, 효과 기록
class Sim {
  st: any; all: Any[] = []; last: Any[] = []; q: Any[] = []; cur: Any | null = null; held = false; timers = new Map<string, Any>(); now = 1000; wavNo = 0; events: Any[] = [];
  constructor(c: Any = config) { this.st = initialState(c); }
  ev(e: Any): Any[] {
    const before = structuredClone(this.st);
    const a = step(this.st, e), b = step(structuredClone(before), structuredClone(e));
    assert.deepEqual(this.st, before, `step이 입력 상태를 바꿈: ${e.t}`);
    assert.deepEqual(a.effects, b.effects, `같은 입력에 다른 결과: ${e.t}`);
    this.st = a.state; this.last = a.effects; this.events.push(e);
    for (const f of a.effects) {
      this.all.push(f); this.events.push({ effect: f });
      if (f.t === "enqueue") this.q.push(f);
      if (f.t === "clear_queue") { this.q = []; this.cur = null; this.held = false; }
      if (f.t === "hold_queue") this.held = true;
      if (f.t === "resume_queue") this.held = false;
      if (f.t === "start_timer") this.timers.set(f.name, f);
      if (f.t === "cancel_timer") this.timers.delete(f.name);
    }
    return a.effects;
  }
  press() { const out = this.ev({ t: "key_down", at: this.now++ }); // 앱은 누르는 즉시 스스로 멈춘다
    if (this.cur) { const c = this.cur; this.cur = null; if (this.held) this.q.unshift(c); out.push(...this.ev({ t: "play_ended", id: c.id, at: this.now++, outcome: "stopped" })); } return out; }
  release(ms = 1000) { const wav = `/w/${++this.wavNo}.wav`; const out = this.ev({ t: "recorded", wav, ms, peakRms: 0.2 }); return Object.assign(out, { wav }); }
  start() { if (this.cur || this.held || !this.q.length) return false; this.cur = this.q.shift()!; this.ev({ t: "play_started", id: this.cur.id, at: this.now++ }); return true; }
  end(outcome = "done") { const c = this.cur!; this.cur = null; return this.ev({ t: "play_ended", id: c.id, at: this.now++, outcome }); }
  playAll() { const out: Any[] = []; let n = 0; while (this.start()) { out.push(...this.end()); assert.ok(++n < 50, "재생이 끝나지 않음"); } return out; }
  fire(name: string) { const t = this.timers.get(name); assert.ok(t, `${name} 타이머가 걸려 있지 않음`); this.timers.delete(name); return this.ev({ t: "timer", name, key: t.key }); }
  count(t: string) { return this.all.filter(f => f.t === t).length; }
  mark() { const n = this.all.length; return () => this.all.slice(n); }
  stt(text: string | null) { const r = this.all.findLast(f => f.t === "transcribe")!; return this.ev({ t: "stt_result", reqId: r.reqId, result: text === null ? { ok: false, reason: "no_speech" } : { ok: true, text, ms: 900 } }); }
  turn() { return this.all.findLast(f => f.t === "send_turn")!.turnId; }
  talk(text = "안녕") { this.press(); this.release(); this.stt(text); return this.turn(); }
  sentence(turnId: string, text: string, x: Any = {}) { return this.ev({ t: "sentence", turnId, id: `s${this.now++}`, text, source: "main", ...x }); }
}
const has = (fs: Any[], t: string, p: (f: Any) => boolean = () => true) => fs.some(f => f.t === t && p(f));
const get = (fs: Any[], t: string) => { const f = fs.find(x => x.t === t); assert.ok(f, `${t} 효과가 없음: ${fs.map(x => x.t)}`); return f!; };
const Q = (id: string) => `${id} 질문입니다. 할까요?`;
/** 승인 질문이 대기열에 들어온 상태까지 */
function asking(id = "a1", s = new Sim()) { const t = s.talk("push해 줘"); s.ev({ t: "action_proposed", actionId: id, question: Q(id), label: "push" }); s.ev({ t: "turn_done", turnId: t }); s.playAllUntilQuestion(id); return s; }
declare interface Sim { playAllUntilQuestion(id: string): void }
(Sim.prototype as any).playAllUntilQuestion = function (this: Sim, id: string) { let n = 0; while (this.q[0]?.text !== Q(id)) { assert.ok(this.start(), "질문이 대기열에 없음"); this.end(); assert.ok(++n < 20); } };
function awaiting(id = "a1") { const s = asking(id); s.start(); s.end(); return s; }
function judging(id = "a1") { const s = awaiting(id); s.press(); s.release(); get(s.all, "judge"); return s; }
const verdict = (s: Sim, v: string, id = "a1") => s.ev({ t: "judged", actionId: id, verdict: v });
const noExec = (s: Sim) => assert.equal(s.count("execute"), 0, "승인 없이 execute가 나옴");

test("대화 01 누름→뗌→인식→턴→문장→재생", () => {
  const s = new Sim(); assert.ok(!has(s.press(), "transcribe"));
  const r = s.release() as any; assert.deepEqual(get(r, "transcribe").wavs, [r.wav]); assert.equal(get(r, "start_timer").name, "stt"); assert.equal(get(r, "start_timer").ms, 10000);
  const e = s.stt("상태 알려 줘"); const t = get(e, "send_turn"); assert.equal(t.text, "상태 알려 줘"); assert.equal(t.origin, "user"); assert.ok(has(s.all, "filler", f => f.on === true && f.turnId === t.turnId));
  assert.equal(get(s.sentence(t.turnId, "두 개예요."), "enqueue").text, "두 개예요."); s.ev({ t: "turn_done", turnId: t.turnId }); s.playAll();
  assert.ok(has((s.press(), s.release()), "transcribe"), "끝난 뒤 다시 말할 수 없음");
});
test("대화 02 대기 중 탭은 아무것도 하지 않음", () => { const s = new Sim(); s.press(); const r = s.release(100); assert.ok(!has(r, "transcribe")); assert.ok(has(r, "discard_wav")); });
test("대화 03 마이크 오류를 안내", () => { const s = new Sim(); s.press(); assert.equal(get(s.ev({ t: "mic_error", reason: "denied" }), "enqueue").source, "fixed"); s.playAll(); assert.ok(has((s.press(), s.release()), "transcribe")); });
test("대화 04 무음 안내, 턴을 보내지 않음", () => { const s = new Sim(); s.press(); s.release(); const e = s.stt(null); assert.ok(has(e, "enqueue")); assert.equal(s.count("send_turn"), 0); });
test("대화 05 stt 시간 초과와 늦은 결과", () => { const s = new Sim(); s.press(); s.release(); assert.ok(has(s.fire("stt"), "enqueue")); s.stt("늦음"); assert.equal(s.count("send_turn"), 0); });
test("대화 06 받아 적는 중에 누르면 두 녹음을 이어 붙임", () => { const s = new Sim(); s.press(); const a = s.release() as any; assert.ok(has(s.press(), "cancel_transcribe")); const b = s.release() as any; assert.deepEqual(get(b, "transcribe").wavs, [a.wav, b.wav]); });
test("대화 07 받아 적는 중에 누른 것이 탭이면 둘 다 버림", () => { const s = new Sim(); s.press(); const a = s.release() as any; s.press(); const b = s.release(100) as any; assert.ok(!has(b, "transcribe")); for (const w of [a.wav, b.wav]) assert.ok(has(s.all, "discard_wav", f => f.wav === w), `${w}를 버리지 않음`); });
test("대화 08 말 없이 턴이 끝나면 대기로", () => { const s = new Sim(); const t = s.talk(); s.ev({ t: "turn_done", turnId: t }); assert.ok(has(s.ev({ t: "notice", id: "n", text: "끝남" }), "send_turn", f => f.origin === "notice")); });
test("대화 09 턴 실패를 안내하고 공백 채우기를 끔", () => { const s = new Sim(); const t = s.talk(); const e = s.ev({ t: "turn_failed", turnId: t, message: "한도 초과" }); assert.equal(get(e, "enqueue").source, "fixed"); assert.ok(has(s.all, "filler", f => f.on === false)); });
test("대화 10 다른 턴의 문장은 무시", () => { const s = new Sim(); s.talk(); assert.ok(!has(s.sentence("다른-턴", "옛말"), "enqueue")); });
test("대화 11 말은 끝났고 턴이 진행 중이면 이어지는 문장을 받음", () => { const s = new Sim(); const t = s.talk(); s.sentence(t, "하나."); s.playAll(); assert.ok(has(s.sentence(t, "둘."), "enqueue")); });

test("끼어들기 01 생각 중 탭은 중단", () => { const s = new Sim(); const t = s.talk(); s.press(); const r = s.release(100); assert.ok(has(s.all, "interrupt_turn", f => f.turnId === t)); assert.ok(!has(r, "transcribe")); });
test("끼어들기 02 생각 중 새 발화는 글자가 나온 뒤 중단", () => { const s = new Sim(); const t = s.talk(); s.press(); s.release(); assert.equal(s.count("interrupt_turn"), 0, "글자가 나오기 전에 중단함"); const e = s.stt("아니 다른 거"); assert.equal(get(e, "interrupt_turn").turnId, t); assert.notEqual(get(e, "send_turn").turnId, t); });
test("끼어들기 03 생각 중 무음이면 하던 추론을 계속", () => { const s = new Sim(); const t = s.talk(); s.press(); s.release(); s.stt(null); assert.equal(s.count("interrupt_turn"), 0); assert.ok(has(s.sentence(t, "답."), "enqueue")); });
test("끼어들기 04 말하는 중 탭은 중단하고 비움", () => { const s = new Sim(); const t = s.talk(); s.sentence(t, "하나."); s.sentence(t, "둘."); s.start(); s.press(); s.release(100); assert.ok(has(s.all, "interrupt_turn")); assert.ok(has(s.all, "clear_queue")); assert.equal(s.q.length, 0); });
test("끼어들기 05 말하는 중 새 발화: 들은 데까지를 붙여 보냄", () => { const s = new Sim(); const t = s.talk(); s.sentence(t, "첫 문장입니다."); s.sentence(t, "둘째 문장입니다."); s.start(); s.end(); s.start(); s.press(); s.release(); assert.equal(s.count("interrupt_turn"), 0); const e = s.stt("그럼 삭제는?"); assert.ok(has(e, "interrupt_turn")); assert.ok(has(s.all, "clear_queue")); assert.ok(get(e, "send_turn").heardUntil, "heardUntil이 없음"); });
test("끼어들기 06 말하는 중 무음이면 끊긴 문장부터", () => { const s = new Sim(); const t = s.talk(); s.sentence(t, "하나."); s.sentence(t, "둘."); s.start(); s.press(); assert.ok(s.held, "대기열을 보관하지 않음"); s.release(); const e = s.stt(null); assert.ok(has(e, "resume_queue")); assert.equal(s.count("send_turn"), 1); assert.equal(s.q[0]?.text, "하나."); });

test("대기열 01 바쁠 때 온 소식은 끝난 뒤에", () => { const s = new Sim(); const t = s.talk(); assert.ok(!has(s.ev({ t: "notice", id: "n", text: "끝남" }), "send_turn")); s.sentence(t, "답."); s.ev({ t: "turn_done", turnId: t }); const m = s.mark(); s.playAll(); const n = get(m(), "send_turn"); assert.equal(n.origin, "notice"); assert.ok(!has(m(), "filler", f => f.on && f.turnId === n.turnId), "소식 턴에 공백 채우기를 켬"); });
test("대기열 02 승인 대기가 소식보다 먼저", () => { const s = new Sim(); const t = s.talk(); s.ev({ t: "notice", id: "n", text: "끝남" }); s.ev({ t: "action_proposed", actionId: "a1", question: Q("a1"), label: "push" }); const m = s.mark(); s.ev({ t: "turn_done", turnId: t }); assert.ok(has(m(), "enqueue", f => f.text === Q("a1"))); assert.ok(!has(m(), "send_turn")); });
test("대기열 03 미뤄 둔 실행 결과가 소식보다 먼저", () => { const s = granted(); s.fire("grace"); s.press(); s.ev({ t: "action_done", actionId: "a1", ok: true, message: "push했어요" }); s.ev({ t: "notice", id: "n", text: "끝남" }); const m = s.mark(); s.release(100); s.playAll(); const i = m().findIndex(f => f.t === "enqueue" && f.text.includes("push했어요")), j = m().findIndex(f => f.t === "send_turn"); assert.ok(i >= 0 && j > i, `결과 ${i}, 소식 ${j}`); });

function granted(id = "a1") { const s = judging(id); verdict(s, "approve", id); assert.ok(!s.timers.has("grace"), "안내가 끝나기 전에 유예가 시작됨"); s.playAll(); assert.equal(s.timers.get("grace")?.ms, 3000); return s; }
test("승인 01 전체 경로, 한 번만 실행", () => {
  const s = asking(); assert.ok(!s.timers.has("answer")); s.start(); s.end(); assert.equal(s.timers.get("answer")?.ms, 20000);
  s.press(); const r = s.release() as any; assert.deepEqual([get(r, "judge").actionId, get(r, "judge").wav], ["a1", r.wav]); assert.equal(s.timers.get("judge")?.ms, 5000);
  verdict(s, "approve"); noExec(s); s.playAll(); noExec(s); const key = s.timers.get("grace")!.key; assert.equal(get(s.fire("grace"), "execute").actionId, "a1"); assert.equal(s.timers.get("exec")?.ms, 120000);
  s.ev({ t: "timer", name: "grace", key }); verdict(s, "approve"); const e = s.ev({ t: "action_done", actionId: "a1", ok: true, message: "push했어요" }); assert.ok(has(e, "enqueue", f => f.text.includes("push했어요"))); s.playAll(); assert.equal(s.count("execute"), 1);
});
test("승인 02 무응답은 취소", () => { const s = awaiting(); const e = s.fire("answer"); assert.ok(has(e, "cancel_action")); assert.ok(has(e, "enqueue")); noExec(s); });
test("승인 03 답이 탭이거나 마이크 오류면 취소", () => { for (const k of ["tap", "mic"]) { const s = awaiting(); s.press(); k === "tap" ? s.release(100) : s.ev({ t: "mic_error", reason: "failed" }); assert.ok(has(s.all, "cancel_action"), k); assert.equal(s.count("judge"), 0); noExec(s); } });
test("승인 04 거절, 무음, 실패는 취소", () => { for (const v of ["reject", "no_speech", "failed"]) { const s = judging(); const e = verdict(s, v); assert.ok(has(e, "cancel_action"), v); assert.ok(has(e, "enqueue"), v); s.playAll(); noExec(s); } });
test("승인 05 모호하면 한 번만 다시 묻고 취소", () => { const s = judging(); assert.ok(has(verdict(s, "ambiguous"), "enqueue", f => f.text.includes(Q("a1")))); assert.equal(s.count("cancel_action"), 0); s.playAll(); s.press(); s.release(); assert.ok(has(verdict(s, "ambiguous"), "cancel_action")); s.playAll(); noExec(s); });
test("승인 06 판정 5초 초과는 취소, 늦은 승인은 무시", () => { const s = judging(); assert.ok(has(s.fire("judge"), "cancel_action")); verdict(s, "approve"); s.playAll(); noExec(s); assert.ok(!s.timers.has("grace")); });
test("승인 07 다른 지시면 취소하고 같은 녹음을 받아 적음", () => { const s = awaiting(); s.press(); const r = s.release() as any; const e = verdict(s, "other"); assert.ok(has(e, "cancel_action")); assert.deepEqual(get(e, "transcribe").wavs, [r.wav]); noExec(s); });
test("승인 08 판정 중 누르면 취소", () => { const s = judging(); s.press(); assert.ok(has(s.all, "cancel_action")); verdict(s, "approve"); assert.ok(has(s.release(), "transcribe")); noExec(s); });
test("승인 09 유예 중 누르면 취소(안내 중, 안내 뒤)", () => { for (const k of ["안내 중", "안내 뒤"]) { const s = judging(); verdict(s, "approve"); s.start(); let key = "x"; if (k === "안내 뒤") { s.end(); key = s.timers.get("grace")!.key; } s.press(); assert.ok(has(s.all, "cancel_action"), k); s.ev({ t: "timer", name: "grace", key }); noExec(s); } });
test("승인 10 질문을 끊고 한 승인은 다시 묻기, 그 뒤 모호하면 취소", () => { const s = asking(); s.start(); s.press(); s.release(); const e = verdict(s, "approve"); assert.ok(has(e, "enqueue", f => f.text.includes(Q("a1")))); assert.ok(!s.timers.has("grace")); noExec(s); s.playAll(); s.press(); s.release(); assert.ok(has(verdict(s, "ambiguous"), "cancel_action")); noExec(s); });
test("승인 11 질문을 끊고 거절하거나 탭이면 취소", () => { for (const k of ["reject", "tap"]) { const s = asking(); s.start(); s.press(); if (k === "tap") s.release(100); else { s.release(); verdict(s, "reject"); } assert.ok(has(s.all, "cancel_action"), k); noExec(s); } });
test("승인 12 끊긴 뒤 끝까지 듣고 승인하면 실행", () => { const s = asking(); s.start(); s.press(); s.release(); verdict(s, "approve"); s.playAll(); s.press(); s.release(); verdict(s, "approve"); s.playAll(); assert.ok(has(s.fire("grace"), "execute")); });
test("승인 13 실행 중 누르면 계속하고 결과는 대화 뒤에", () => { const s = granted(); s.fire("grace"); s.press(); s.release(); const m = s.mark(); s.ev({ t: "action_done", actionId: "a1", ok: false, message: "push가 실패했어요" }); assert.ok(!has(m(), "enqueue", f => f.text.includes("실패했어요"))); s.stt("그건 그렇고"); const t = s.turn(); s.sentence(t, "네."); s.ev({ t: "turn_done", turnId: t }); s.playAll(); assert.ok(has(m(), "enqueue", f => f.text.includes("push가 실패했어요"))); assert.equal(s.count("cancel_action"), 0); assert.equal(s.count("execute"), 1); });
test("승인 14 실행 120초 초과 안내, 다시 실행하지 않고 결과는 나중에", () => { const s = granted(); s.fire("grace"); assert.ok(has(s.fire("exec"), "enqueue")); s.playAll(); const m = s.mark(); s.ev({ t: "action_done", actionId: "a1", ok: true, message: "push했어요" }); s.playAll(); assert.ok(has(m(), "enqueue", f => f.text.includes("push했어요")), "늦은 결과를 말하지 않음"); assert.equal(s.count("execute"), 1); });
test("승인 15 두 작업은 하나씩, 승인은 그 작업에만", () => { const s = new Sim(); const t = s.talk(); for (const id of ["a1", "a2"]) s.ev({ t: "action_proposed", actionId: id, question: Q(id), label: "push" }); s.ev({ t: "turn_done", turnId: t }); assert.ok(!has(s.all, "enqueue", f => f.text === Q("a2"))); s.start(); s.end(); s.press(); s.release(); verdict(s, "approve"); s.start(); s.end(); s.fire("grace"); s.ev({ t: "action_done", actionId: "a1", ok: true, message: "됐어요" }); s.playAll(); assert.ok(has(s.all, "enqueue", f => f.text === Q("a2"))); assert.deepEqual(s.all.filter(f => f.t === "execute").map(f => f.actionId), ["a1"]); });
test("승인 16 승인 절차 중에는 공백 채우기를 켜지 않음", () => { const s = asking(); const m = s.mark(); s.start(); s.end(); s.press(); s.release(); verdict(s, "approve"); s.playAll(); s.fire("grace"); assert.ok(!has(m(), "filler", f => f.on)); });

test("타이머 늦게 온 것은 무시", () => { const s = new Sim(); s.press(); s.release(); const old = s.timers.get("stt")!; s.stt("안녕"); const n = s.all.length; s.ev({ t: "timer", name: "stt", key: old.key }); assert.equal(s.all.length, n); s.ev({ t: "timer", name: "grace", key: "없는 키" }); assert.equal(s.all.length, n); });

test("지시 1a 일반 문장 재생 실패는 다음으로", () => { const s = new Sim(); const t = s.talk(); s.sentence(t, "하나."); s.sentence(t, "둘."); s.ev({ t: "turn_done", turnId: t }); s.start(); s.end("failed"); assert.equal(s.q[0]?.text, "둘."); s.playAll(); assert.ok(has((s.press(), s.release()), "transcribe")); });
test("지시 1b 질문 재생 실패는 취소", () => { const s = asking(); s.start(); s.end("failed"); assert.ok(has(s.all, "cancel_action")); assert.ok(!s.timers.has("answer")); noExec(s); });
test("지시 1c 유예 안내 재생 실패는 취소", () => { const s = judging(); verdict(s, "approve"); s.start(); s.end("failed"); assert.ok(has(s.all, "cancel_action")); assert.ok(!s.timers.has("grace")); noExec(s); });
test("지시 2 유예 안내에 작업 이름이 들어감", () => { const s = awaiting(); s.press(); s.release(); assert.match(get(verdict(s, "approve"), "enqueue").text, /push/); });
test("지시 3 설정한 시간을 씀", () => { const s = new Sim({ ...config, tapMs: 500, approval: { answerMs: 111, judgeMs: 222, graceMs: 333, execMs: 444 } }); s.press(); assert.ok(!has(s.release(400), "transcribe")); asking("a1", s); s.start(); s.end(); assert.equal(s.timers.get("answer")?.ms, 111); s.press(); s.release(); assert.equal(s.timers.get("judge")?.ms, 222); verdict(s, "approve"); s.playAll(); assert.equal(s.timers.get("grace")?.ms, 333); s.fire("grace"); assert.equal(s.timers.get("exec")?.ms, 444); });
test("지시 4 enqueue에 turnId와 focus", () => { const s = new Sim(); const t = s.talk(); const e = get(s.sentence(t, "여기를 보세요.", { focus: "s2" }), "enqueue"); assert.equal(e.turnId, t); assert.equal(e.focus, "s2"); });

// 무작위 순서로도 지켜야 하는 성질. execute는 아래 조건을 모두 만족할 때만 나올 수 있다.
test("성질 승인 없이는 실행되지 않는다(무작위)", () => {
  let seed = Number(process.env.SEED ?? 7); const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }, pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)]!; let executed = 0;
  for (let i = 0; i < Number(process.env.FUZZ ?? 3000); i++) {
    const s = new Sim(), old: Any[] = []; let act = 0, no = 0;
    const stage = new Map<string, string>(); // 설계의 조건을 시험 쪽에서 따로 추적: asked → heard → answered → approved → told
    const ex = new Set<string>(); let answering: string | null = null, noticeId: string | null = null; let seen = 0;
    const watch = () => { for (; seen < s.events.length; seen++) { const e = s.events[seen]!, f = e.effect;
      if (f?.t === "enqueue") { const q = [...stage.keys()].find(k => f.text.includes(Q(k))); if (q) { stage.set(q, `asked:${f.id}`); } else for (const [k, v] of stage) if (v === "approved") { stage.set(k, `telling:${f.id}`); } }
      if (e.t === "play_ended") for (const [k, v] of stage) { if (v === `asked:${e.id}`) stage.set(k, e.outcome === "done" ? "heard" : "asked:x"); if (v === `telling:${e.id}`) stage.set(k, e.outcome === "done" ? "told" : "void"); }
      if (e.t === "key_down") for (const [k, v] of stage) if (v === "approved" || v === "told" || v.startsWith("telling") || v === "answered") stage.set(k, "void");
      if (f?.t === "judge" && stage.get(f.actionId) === "heard") stage.set(f.actionId, "answered");
      if (e.t === "judged") stage.set(e.actionId, stage.get(e.actionId) === "answered" && e.verdict === "approve" ? "approved" : stage.get(e.actionId) === "answered" ? "void" : stage.get(e.actionId)!);
      if (f?.t === "cancel_action") { stage.set(f.actionId, "void"); ex.add(f.actionId); }
      if (f?.t === "execute") { const v = stage.get(f.actionId); assert.ok(v === "told", `조건 없이 실행(${v}) seed=${process.env.SEED ?? 7} 회차=${i}\n${s.events.slice(-25).map(x => JSON.stringify(x)).join("\n")}`); assert.ok(!ex.has(f.actionId), "취소했거나 이미 실행한 작업을 다시 실행"); ex.add(f.actionId); executed++; } } };
    for (let j = 0; j < 60; j++) {
      const c: (() => void)[] = [
        () => { s.press(); }, () => { s.press(); s.release(pick([100, 1000, 1000, 1000])); }, () => { s.press(); s.release(); }, () => s.start(), () => { if (!s.cur) s.start(); if (s.cur) s.end(pick(["done", "done", "done", "failed", "stopped"])); }, () => { if (!s.cur) s.start(); if (s.cur) s.end(); }, () => { if (!s.cur) s.start(); if (s.cur) s.end(); },
        () => { const t = s.all.findLast(f => f.t === "transcribe"); if (t) s.stt(pick(["네", null, "다른 일"])); }, () => { const t = s.all.findLast(f => f.t === "send_turn"); if (t) { s.sentence(t.turnId, `문장${no++}.`); } }, () => { const t = s.all.findLast(f => f.t === "send_turn"); if (t) s.ev({ t: pick(["turn_done", "turn_done", "turn_failed"]), turnId: t.turnId, message: "x" }); },
        () => { if (act < 3) { const id = `a${++act}`; stage.set(id, "new"); s.ev({ t: "action_proposed", actionId: id, question: Q(id), label: "push" }); } }, () => s.ev({ t: "notice", id: `n${no++}`, text: "소식" }),
        () => { const k = s.all.findLast(f => f.t === "judge"); if (k) verdict(s, pick(["approve", "approve", "approve", "reject", "ambiguous", "no_speech", "other"]), k.actionId); }, () => { if (act) verdict(s, "approve", `a${1 + Math.floor(rnd() * act)}`); },
        () => { const n = pick([...s.timers.keys()]); if (n) { old.push({ name: n, key: s.timers.get(n)!.key }); s.fire(n); } }, () => { if (s.timers.has("grace")) { old.push({ ...s.timers.get("grace") }); s.fire("grace"); } }, () => { const o = pick(old); if (o) s.ev({ t: "timer", name: o.name, key: o.key }); },
        () => { const x = s.all.findLast(f => f.t === "execute"); if (x) s.ev({ t: "action_done", actionId: x.actionId, ok: rnd() > 0.5, message: "결과" }); },
      ]; pick(c)(); watch(); if (s.last.some(f => f.t === "start_timer")) for (const t of s.timers.values()) if (rnd() < 0.1) old.push({ name: t.name, key: t.key });
    }
  }
  assert.ok(executed > 0, "무작위 시험이 실행 경로에 한 번도 닿지 않아 의미가 없음");
  console.log(`# 무작위 시험 중 정상 실행 ${executed}회, 위반 0회`);
});
