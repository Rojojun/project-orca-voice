// 평가자의 순서. D=<사본의 daemon> node state.ts
import assert from "node:assert/strict"; const D = process.env.D + "/";
const { Driver, CONFIG } = await import(D + "testkit/driver.ts"); const { step } = await import(D + "src/machine.ts");
const t = (n: string, f: () => void) => { try { f(); console.log("ok  ", n); } catch (e: any) { console.log("FAIL", n, String(e.message).slice(0, 300)); } };
const d = () => new Driver(), exec = (x: any) => x.all.filter((e: any) => e.t === "execute").length;
t("말하는 중에 눌렀는데 떼기 전에 말이 끝남: 멈춤으로 보고 듣지 않는다", () => { const x = d().speaking().key(); x.tapped(); assert.equal(x.one("listen").on, false); });
t("승인을 묻는 중에 눌러 톡: 녹음이 길고 승인이라고 들려도 실행하지 않는다", () => { const x = d().awaiting().key().tapped(); assert.equal(x.one("listen").on, false); x.rec(90); assert.equal(exec(x), 0); });
t("승인 답의 녹음이 silent로 오면 취소한다", () => { const x = d().awaiting().key(); x.send({ t: "recorded", wav: "/s", ms: 5000, peakRms: 0, silent: true }); assert.equal(exec(x), 0); assert.ok(x.all.some((e: any) => e.t === "cancel_action")); });
t("듣는 중에 승인 요청이 옴: 그 말은 승인 답이 되지 않는다", () => { const x = d().key().tapped(); x.propose(); x.rec(3000).stt("승인합니다"); assert.equal(exec(x), 0); assert.ok(!x.all.some((e: any) => e.t === "judge")); });
t("톡을 두 번 알려도 듣기가 이어진다", () => { const x = d().key().tapped(); x.tapped(); assert.equal(x.one("listen").on, true); x.is("Listening"); });
t("누름이 두 번 와도(뗌을 놓침) 이어진다", () => { const x = d().key().tapped(); x.key(); x.is("Listening"); x.rec(2000).is("Transcribing"); });
t("듣는 중에 마이크가 실패하면 알리고 다음을 받는다", () => { const x = d().key().tapped().send({ t: "mic_error", reason: "failed" }).is("Speaking").played().is("Idle"); x.key().tapped(); assert.equal(x.one("listen").on, true); });
t("무작위 20,000번: 판정이 승인이 아니면 실행이 없고, 어느 상태에서도 멈춰 있지 않는다", () => {
  let seed = 99; const rnd = (n: number) => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) % n; const stuck: Record<string, number> = {};
  for (let r = 0; r < 200; r++) {
    let s = d().state, i = 0; const go = (e: any) => { const o = step(s, e); s = o.state; for (const f of o.effects) assert.notEqual(f.t, "execute"); };
    for (; i < 100; i++) go([{ t: "key_down", at: i }, { t: "tapped", at: i }, { t: "recorded", wav: "/" + i, ms: [90, 2000][rnd(2)], peakRms: .1, ...(rnd(3) ? {} : { silent: true }) }, { t: "stt_result", reqId: s.sttReqId ?? "", result: { ok: true, text: ["승인합니다", "하지 마", "말"][rnd(3)], ms: 1 } }, { t: "turn_done", turnId: s.turn?.id ?? "" }, { t: "action_proposed", actionId: "a" + i, question: "할까요?", label: "push" }, { t: "play_ended", id: s.speech[0]?.id ?? "", at: i, outcome: "done" }, { t: "judged", actionId: s.action?.id ?? "", verdict: ["reject", "unclear"][rnd(2)] }, { t: "notice", id: "n" + i, text: "소식" }][rnd(9)]);
    for (let k = 0; k < 400 && s.name !== "Idle"; k++, i++) { // 앱이 정상으로 답하고 타이머가 다 울리면 쉬는 상태로 와야 한다.
      if (s.name === "Listening" || s.name === "ConfirmListening") go({ t: "recorded", wav: "/e" + i, ms: 5000, peakRms: 0, silent: true });
      else if (s.speech[0]) { go({ t: "play_started", id: s.speech[0].id, at: i }); if (s.speech[0]) go({ t: "play_ended", id: s.speech[0].id, at: i, outcome: "done" }); }
      else if (s.turn) go({ t: "turn_done", turnId: s.turn.id });
      else { const [n, key] = Object.entries(s.timers).find(([, v]) => v) ?? []; if (n) go({ t: "timer", name: n, key }); else go({ t: "stt_result", reqId: s.sttReqId ?? "", result: { ok: false, reason: "no_speech" } }); }
    }
    if (s.name !== "Idle") stuck[s.name] = (stuck[s.name] ?? 0) + 1;
  }
  assert.deepEqual(stuck, {});
});
