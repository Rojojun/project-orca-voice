// 데몬이 남기는 기록 두 가지. 지연을 재는 metrics.jsonl에는 말의 내용을 적지 않고, 대화는 conversation.log에만 적는다.
import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";
import type { FillerMetric } from "./filler/filler.ts";
import type { SpeechSource, PlayOutcome } from "./speech/types.ts";

const MAX_BYTES = 5_000_000;

/** at은 모두 밀리초 단위의 유닉스 시각이다. scripts/latency-report.ts가 읽는다. */
export type Metric =
  | { ev: "daemon_start"; at: number; pid: number }
  | { ev: "ready"; at: number; ms: number }
  | { ev: "key"; at: number; down: boolean }
  /** 톡 눌러 말한 발화. 뗌(key)은 말이 끝났다고 판단한 때이고, 실제 말끝은 그보다 quietMs 앞이다. */
  | { ev: "endpoint"; at: number; quietMs: number }
  /** 누를 때 시작한 모델 적재가 끝남. ms가 크면 서버가 내려가 있던 것이다. */
  | { ev: "stt_prepared"; at: number; ms: number; ok: boolean }
  | { ev: "stt"; at: number; reqId: string; ok: boolean; ms: number; reason?: string; alt: boolean }
  | { ev: "turn"; at: number; turnId: string; origin: "user" | "notice" }
  | { ev: "session"; at: number; model: string; tools: string[] }
  | { ev: "first_text" | "interrupt" | "turn_done"; at: number; turnId: string }
  | { ev: "turn_failed"; at: number; turnId: string; reason: string }
  | { ev: "tool"; at: number; turnId: string; name: string }
  /** 데몬 도구가 끝남 */
  | { ev: "tool_done"; at: number; name: string; ok: boolean; ms: number }
  /** 워커를 띄우고 다룬 일. count는 사라지거나 되돌린 것의 수 */
  | { ev: "worker"; at: number; what: string; id?: string; ms?: number; count?: number }
  /** 승인 절차. kind는 일의 종류이고 대상은 적지 않는다. */
  | { ev: "action"; at: number; id: string; what: "asked" | "refused" | "done" | "failed" | "skipped" | "cancelled"; kind?: string; why?: string; ms?: number }
  /** 승인 답 하나를 판정했다. */
  | { ev: "judged"; at: number; id: string; verdict: string; cut: boolean; ms: number }
  /** 승인이 필요해 실행하지 않은 부탁 */
  | { ev: "held"; at: number; name: string }
  /** 화면에 더한 글. 제목과 내용은 적지 않는다. */
  | { ev: "note"; at: number; turnId: string; ok: boolean; ms: number; chars: number }
  /** 한 답에서 말한 글자의 수. 200자를 넘어도 자르지 않는다. */
  | { ev: "answer"; at: number; turnId: string; chars: number; notes: number; long: boolean }
  | { ev: "sentence"; at: number; turnId: string; id: string }
  | FillerMetric
  | { ev: "voice"; at: number; id: string }
  /** 인식기(stt)나 목소리(tts)를 다른 것으로 바꿔 쓰기 시작했거나(ok가 거짓) 돌아왔다. */
  | { ev: "trouble"; at: number; id: string; ok: boolean }
  | { ev: "rate"; at: number; rate: number }
  /** 문장 하나의 합성. firstMs는 첫 조각까지의 시간 */
  | { ev: "synth"; at: number; ms: number; firstMs: number; onsetMs: number; chars: number; speed: number; memMb: number }
  | { ev: "tts_prepared"; at: number; ms: number; ok: boolean }
  | { ev: "play_started"; at: number; turnId: string; id: string; source: SpeechSource | "pulse"; chars: number }
  | { ev: "play_ended"; at: number; id: string; outcome: PlayOutcome };

export class Journal {
  #dir: string;
  #log: (line: string) => void;

  constructor(dataDir: string, log: (line: string) => void) {
    this.#dir = dataDir;
    this.#log = log;
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    for (const name of ["metrics.jsonl", "conversation.log"]) this.#rotate(join(dataDir, name));
  }

  metric(m: Metric): void {
    this.#append("metrics.jsonl", JSON.stringify(m));
  }

  /** 사람이 읽는 대화 기록 */
  say(who: "나" | "답" | "안내" | "오류" | "알림" | "화면", text: string): void {
    const time = new Date().toLocaleTimeString("sv-SE"); // 21:03:07
    this.#append("conversation.log", `${time} ${who}: ${text.replace(/\s+/g, " ")}`);
  }

  #append(name: string, line: string): void {
    try {
      appendFileSync(join(this.#dir, name), line + "\n", { mode: 0o600 });
    } catch (e) {
      this.#log(`기록하지 못함: ${name}: ${String(e)}`); // 기록 때문에 대화가 멈추면 안 된다.
    }
  }

  /** 시작할 때 너무 크면 이전 것 하나만 남기고 새로 쓴다. */
  #rotate(path: string): void {
    try {
      if (statSync(path).size > MAX_BYTES) renameSync(path, `${path}.1`);
    } catch {
      // 아직 없는 파일이다.
    }
  }
}
