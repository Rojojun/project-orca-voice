// 앱과 데몬이 표준 입출력으로 주고받는 NDJSON 메시지(설계 2절). 한 줄에 JSON 하나다.
import type { MachineEvent } from "./machine.ts";
import type { PlayOutcome } from "./speech/types.ts";

export const PROTO = 1;

export type MicStatus = "granted" | "denied" | "undetermined";

export type ErrorCode =
  | "proto_mismatch"
  | "stt_unavailable"
  | "claude_unavailable"
  | "hotkey_failed"
  | "audio_failed";

export type ErrorMessage = { t: "error"; code: ErrorCode; message: string; fatal: boolean };

export type AppMessage =
  | { t: "hello"; proto: number; appVersion: string; mic: MicStatus; more?: boolean; rate?: boolean; heard?: boolean; ping?: boolean }
  /** 데몬이 멈추지 않았는지 묻는다. 데몬은 바로 pong으로 답한다. */
  | { t: "ping"; n: number }
  | { t: "quit" }
  | { t: "key"; down: boolean; at: number }
  /** 짧게 눌렀다 뗐다. 녹음은 계속하면서 listen을 기다린다. 뗌(key)은 듣기가 끝날 때 보낸다. */
  | { t: "tap"; at: number }
  /** quietMs는 톡 눌러 말한 때의 말끝부터 끝났다고 판단하기까지의 시간, silent는 말이 없었다는 뜻이다. */
  | { t: "recorded"; wav: string; ms: number; peakRms: number; silent?: boolean; quietMs?: number }
  | { t: "mic"; status: string }
  | { t: "play_started"; id: string; at: number }
  | { t: "play_ended"; id: string; at: number; outcome: PlayOutcome }
  /** 메뉴에서 목소리를 골랐다. */
  | { t: "voice"; id: string }
  /** 메뉴에서 빠르기를 골랐다. */
  | { t: "rate"; rate: number }
  | { t: "apple_stt"; reqId: string; ok: boolean; text?: string; error?: string }
  | ErrorMessage;

export type DaemonMessage =
  /** voices는 메뉴에서 고를 목소리이고 voiceId는 지금 쓰는 것이다. voice는 앱이 직접 읽을 때의 시스템 음성이다. */
  | { t: "config"; hotkey: string; maxRecordMs: number; tapMs?: number; voice: string; voices?: { id: string; name: string }[]; voiceId?: string; rate?: number; /** 핑에 답할 수 있다. hello의 ping이 참인 앱에만 쓴다. */ ping?: true }
  | { t: "pong"; n: number }
  /** 목소리가 바뀌었다. */
  | { t: "voice"; id: string }
  /** 다음 소리부터 이 빠르기로 재생한다(0.8~1.6). hello의 rate가 참인 앱에만 쓴다. */
  | { t: "rate"; rate: number }
  | { t: "ready" }
  | { t: "bye" }
  | { t: "play"; id: string; text: string }
  /** more면 같은 id의 소리가 더 온다. 앱이 틈 없이 잇고 끝을 한 번만 알린다. hello의 more가 참인 앱에만 쓴다. 끝맺을 때의 wav는 빌 수 있다. */
  | { t: "play_audio"; id: string; wav: string; more?: boolean }
  | { t: "stop" }
  /** tap의 답. on이면 말이 끝날 때까지 듣고, 아니면 바로 끝낸다. */
  | { t: "listen"; at: number; on: boolean }
  | { t: "apple_stt"; reqId: string; wav: string }
  | { t: "hud"; state: string; text?: string }
  | { t: "sound"; name: string }
  | { t: "activate"; bundleId: string }
  | ErrorMessage;

type Check = (v: unknown) => boolean;
const str: Check = (v) => typeof v === "string";
const num: Check = (v) => typeof v === "number" && Number.isFinite(v);
const bool: Check = (v) => typeof v === "boolean";
const oneOf = (...xs: string[]): Check => (v) => typeof v === "string" && xs.includes(v);
const opt = (c: Check): Check => (v) => v === undefined || c(v);

const APP_FIELDS: { [T in AppMessage["t"]]: Record<string, Check> } = {
  hello: { proto: num, appVersion: str, mic: oneOf("granted", "denied", "undetermined"), more: opt(bool), rate: opt(bool), heard: opt(bool), ping: opt(bool) },
  ping: { n: num },
  quit: {},
  key: { down: bool, at: num },
  tap: { at: num },
  recorded: { wav: str, ms: num, peakRms: num, silent: opt(bool), quietMs: opt(num) },
  mic: { status: str },
  play_started: { id: str, at: num },
  play_ended: { id: str, at: num, outcome: oneOf("done", "stopped", "failed") },
  voice: { id: str },
  rate: { rate: num },
  apple_stt: { reqId: str, ok: bool, text: opt(str), error: opt(str) },
  error: {
    code: oneOf("proto_mismatch", "stt_unavailable", "claude_unavailable", "hotkey_failed", "audio_failed"),
    message: str,
    fatal: bool,
  },
};

export type Parsed =
  | { kind: "message"; msg: AppMessage }
  | { kind: "unknown"; t: string }                 // 모르는 t. 기록하고 무시한다.
  | { kind: "invalid"; why: string };              // JSON이 아니거나 필드가 틀림. 기록하고 무시한다.

export function parseAppLine(line: string): Parsed {
  let v: unknown;
  try {
    v = JSON.parse(line);
  } catch {
    return { kind: "invalid", why: "JSON이 아님" };
  }
  if (typeof v !== "object" || v === null || typeof (v as { t?: unknown }).t !== "string") {
    return { kind: "invalid", why: "t가 없음" };
  }
  const msg = v as Record<string, unknown> & { t: string };
  if (!Object.hasOwn(APP_FIELDS, msg.t)) return { kind: "unknown", t: msg.t };
  for (const [k, ok] of Object.entries(APP_FIELDS[msg.t as AppMessage["t"]])) {
    if (!ok(msg[k])) return { kind: "invalid", why: `${msg.t}.${k}의 형식이 틀림` };
  }
  return { kind: "message", msg: msg as unknown as AppMessage };
}

export function encode(msg: DaemonMessage): string {
  return JSON.stringify(msg) + "\n";
}

/** 표준 입력 조각을 줄로 나눈다. 글자 중간에서 잘리지 않도록 스트림에 utf8을 설정하고 쓴다. */
export class LineReader {
  #rest = "";

  push(chunk: string): string[] {
    const lines = (this.#rest + chunk).split("\n");
    this.#rest = lines.pop() ?? "";
    return lines.map((l) => l.trim()).filter((l) => l !== "");
  }
}

/** 앱 메시지 중 상태 기계가 받는 것만 이벤트로 바꾼다. 나머지는 null. */
export function toMachineEvent(msg: AppMessage): MachineEvent | null {
  switch (msg.t) {
    case "key":
      return msg.down ? { t: "key_down", at: msg.at } : null; // 뗌은 recorded가 알린다.
    case "recorded":
      return { t: "recorded", wav: msg.wav, ms: msg.ms, peakRms: msg.peakRms, ...(msg.silent === true ? { silent: true } : {}) };
    case "tap":
      return { t: "tapped", at: msg.at };
    case "mic":
      if (msg.status === "granted") return null;
      // "undetermined"도 권한이 없어 열지 못한 것이다.
      return { t: "mic_error", reason: msg.status === "denied" || msg.status === "undetermined" ? "denied" : "failed" };
    case "error":
      // 권한은 있는데 마이크를 열지 못하면 mic은 "granted"이고 이유가 audio_failed로 온다.
      return msg.code === "audio_failed" && !msg.fatal ? { t: "mic_error", reason: "failed" } : null;
    case "play_started":
      return { t: "play_started", id: msg.id, at: msg.at };
    case "play_ended":
      return { t: "play_ended", id: msg.id, at: msg.at, outcome: msg.outcome };
    default:
      return null;
  }
}
