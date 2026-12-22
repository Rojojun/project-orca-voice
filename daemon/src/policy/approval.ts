// 음성 승인(설계 8절). 녹음 하나가 분명한 승인인지 정하는 순수 함수와, 승인 하나로 명령 하나만 여는 기록이다.
// 틀리게 들어도 안전한 쪽(취소, 다시 묻기)으로만 틀리게 한다. 승인이 되는 길은 아래의 첫 번째 규칙 하나뿐이다.
import type { Verdict } from "../machine.ts";
import { bare } from "../stt/normalize.ts";
import type { SttResult } from "../stt/types.ts";
import type { Program } from "./classify.ts";

/** 같은 녹음을 서로 독립된 두 인식기가 적은 것 */
export type Heard = {
  main: SttResult;
  second: SttResult;
  /** 말하는 중에 녹음이 끝났다. "승인 안 해"에서 "승인"만 남은 것일 수 있다. */
  cut: boolean;
};

/** 기호와 공백을 뺀 글이 이것과 완전히 같아야 승인이다. "응", "네", "그래"는 승인이 아니다. */
const YES: ReadonlySet<string> = new Set(["승인합니다", "네승인합니다", "승인"]);

/** 한 인식기에서라도 들리면 거절이다. 틀려도 취소로만 이어지므로 넓게 잡는다. 기호와 공백을 뺀 글에서 찾는다. */
const NO = /취소|아니|아냐|아뇨|안(?:해|돼|되|된|할|합|함|한|하)|못(?:해|하|합)|하지(?:마|말|않)|지(?:마|말)|않|말(?:아|고|자|라)|마세요|마요|그만|멈춰|멈추|중지|중단|스톱|싫|거절|거부|반려|보류|나중에|아직|기다려|잠깐|잠시|미승인|불승인|stop|cancel|^no/;

/** 주 인식기의 글이 이보다 길면 답이 아니라 다른 지시다. */
const LONG = 10;

/** 승인 답 표. 위에서부터 먼저 맞는 것이다. 질문을 끝까지 들었는지는 상태 기계가 따로 본다. */
export function verdict({ main, second, cut }: Heard): Verdict {
  const [a, b] = [main, second].map((r) => (r.ok ? bare(r.text) : ""));
  const asking = [main, second].some((r) => r.ok && /[?？]/.test(r.text)); // "승인?"은 되묻는 말이다.
  const said = YES.has(a!) && YES.has(b!);
  if (said && !cut && !asking) return "approve";
  if (!main.ok) return NO.test(b!) ? "reject" : main.reason === "no_speech" ? "no_speech" : "failed";
  // 한쪽만 말을 듣지 못한 것은 두 결과가 다른 것이고, 한쪽이 고장 난 것은 확인하지 못한 것이다.
  if (!second.ok && second.reason !== "no_speech") return NO.test(a!) ? "reject" : "failed";
  if ([...a!].length > LONG) return "other";
  if (NO.test(a!) || NO.test(b!)) return "reject";
  return "ambiguous";
}

const EDGE = 480; // 30ms(16kHz)
/** 끝에서 조용해야 하는 길이(150ms). 낱말 사이에서 숨을 막는 틈은 이보다 짧아서, 그 틈에서 잘린 것도 알아챈다. */
const TAIL = 5;
const LOUD = 0.25;

/**
 * 말이 녹음의 끝에서 잘렸는가. 우리말은 부정이 끝에 온다("승인 안 해", "승인하지 마"). 앱은 키를 뗀 뒤에도 조용해질 때까지 최대 0.25초를 더 녹음하므로, 다 말한 답은 끝이 조용하다.
 * 합성한 거절을 말 중간의 1,189곳에서 잘라 재니 놓친 것이 1~7곳이었고, 온전한 녹음 60개는 모두 온전하다고 보았다(docs/progress/stage7.md).
 * 처음은 보지 않는다. 누르자마자 말한 온전한 답도 첫 30ms부터 크다.
 */
export function cutOff(samples: Int16Array): boolean {
  const rms = (from: number, to: number): number => {
    let sum = 0;
    for (let i = from; i < to; i++) sum += samples[i]! ** 2;
    return Math.sqrt(sum / Math.max(1, to - from));
  };
  const n = samples.length;
  if (n < EDGE * TAIL * 2) return true;
  let peak = 0;
  for (let i = 0; i + EDGE <= n; i += EDGE) peak = Math.max(peak, rms(i, i + EDGE));
  for (let k = 1; k <= TAIL; k++) if (rms(n - EDGE * k, n - EDGE * (k - 1)) > peak * LOUD) return true;
  return false;
}

/** 승인 하나로 실행할 수 있는 명령 하나. 글자 하나라도 다르면 열리지 않고, 한 번 쓰면 사라진다. policy/actions.ts만 만든다. */
export class Approved {
  #command: string | null;

  constructor(program: Program, args: readonly string[]) {
    this.#command = JSON.stringify([program, ...args]);
  }

  take(program: Program, args: readonly string[]): boolean {
    if (this.#command === null || this.#command !== JSON.stringify([program, ...args])) return false;
    this.#command = null;
    return true;
  }
}
