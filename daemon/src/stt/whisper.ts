// whisper-server를 자식으로 띄워 쓰는 엔진. 쓰지 않으면 내리고, 다음 prepare나 transcribe 때 다시 띄운다.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";
import { toResult } from "./normalize.ts";
import type { SttEngine, SttMode, SttResult } from "./types.ts";
import { RATE, encodeWav, readWav } from "./wav.ts";

export type WhisperOptions = {
  server: string;
  model: string;
  idleUnloadMs: number;
  /** 모델 적재까지 기다리는 시간 */
  startTimeoutMs?: number;
  /** 다시 띄우기와 재시도를 포함한 한 번의 인식 시간. 상태 기계의 stt 타이머(10초)보다 짧아야 Apple로 넘어갈 수 있다. */
  requestTimeoutMs?: number;
  log?: (line: string) => void;
};

const PROMPT_MAX = 300;
// 소리가 파일의 맨 처음부터 시작하면 짧은 말과 문장 끝을 더 자주 틀려서 앞뒤에 무음을 붙인다(docs/progress/stage2.md).
const PAD = RATE / 2;
const PROMPT_LEAD = "Orca에서 worktree 만들고 Claude 워커 띄우기.";

/** 용어 프롬프트. 앞의 용어부터 300자까지만 넣는다. */
export function buildPrompt(terms: string[]): string {
  let list = "";
  for (const term of terms) {
    if (PROMPT_LEAD.includes(term)) continue; // 첫 문장에 이미 있다.
    const next = list === "" ? term : `${list}, ${term}`;
    if (PROMPT_LEAD.length + next.length + 2 > PROMPT_MAX) break;
    list = next;
  }
  return list === "" ? PROMPT_LEAD : `${PROMPT_LEAD} ${list}.`;
}

// 데몬이 SIGKILL로 죽어도 서버가 남지 않게 한다. 데몬과 이어진 표준 입력이 닫히면 서버를 끝낸다.
const WATCHDOG = `
exec 3<&0
"$@" </dev/null 3<&- &
s=$!
( read -r _ <&3; kill -9 $s 2>/dev/null ) &
w=$!
wait $s; c=$?
kill $w 2>/dev/null
exit $c`;

type Server = { base: string; alive: boolean; exited: Promise<void>; kill: () => void; why: () => string };

class ServerReply extends Error {}

export class WhisperEngine implements SttEngine {
  readonly id = "whisper";
  #o: Required<WhisperOptions>;
  /** 뜨는 중이거나 떠 있는 서버 */
  #current: Promise<Server> | null = null;
  #all = new Set<Server>();
  #busy = 0;
  #idle: NodeJS.Timeout | undefined;
  #disposed = false;

  constructor(options: WhisperOptions) {
    this.#o = { startTimeoutMs: 30_000, requestTimeoutMs: 8_000, log: () => {}, ...options };
  }

  /** 이미 떠 있으면 바로 끝난다. 누를 때마다 불러 두면 말하는 동안 모델이 올라온다. */
  async prepare(): Promise<void> {
    await this.#whileBusy(() => this.#acquire());
  }

  transcribe(wavPath: string, opt: { mode: SttMode; terms: string[]; signal: AbortSignal }): Promise<SttResult> {
    return this.#whileBusy(() => this.#transcribe(wavPath, opt));
  }

  async dispose(): Promise<void> {
    this.#disposed = true;
    clearTimeout(this.#idle);
    await this.#unload();
  }

  async #transcribe(wavPath: string, opt: { mode: SttMode; terms: string[]; signal: AbortSignal }): Promise<SttResult> {
    const startedAt = performance.now();
    const deadline = AbortSignal.timeout(this.#o.requestTimeoutMs);
    const signal = AbortSignal.any([opt.signal, deadline]);
    // 승인 판정에는 용어 프롬프트를 쓰지 않는다(설계 8절).
    const prompt = opt.mode === "command" ? buildPrompt(opt.terms) : "";
    let audio: Buffer<ArrayBuffer>;
    try {
      const samples = await readWav(wavPath);
      const padded = new Int16Array(samples.length + PAD * 2);
      padded.set(samples, PAD);
      audio = encodeWav(padded);
    } catch (e) {
      return { ok: false, reason: "engine_error", detail: `녹음을 읽지 못함: ${describe(e)}` };
    }
    let detail = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      let server: Server | undefined;
      try {
        signal.throwIfAborted();
        server = await orAbort(this.#acquire(), signal);
        return toResult(await infer(server, audio, prompt, signal), Math.round(performance.now() - startedAt));
      } catch (e) {
        if (opt.signal.aborted) return { ok: false, reason: "aborted" };
        if (deadline.aborted) {
          server?.kill(); // 응답이 없는 서버는 다음에 새로 띄운다.
          return { ok: false, reason: "timeout" };
        }
        detail = describe(e);
        if (this.#disposed || e instanceof ServerReply) break;
        this.#o.log(`whisper-server 오류(${attempt + 1}번째): ${detail}`);
        if (server) {
          server.kill();
          await server.exited;
        }
      }
    }
    return { ok: false, reason: "engine_error", detail };
  }

  async #whileBusy<T>(work: () => Promise<T>): Promise<T> {
    this.#busy++;
    clearTimeout(this.#idle);
    try {
      return await work();
    } finally {
      if (--this.#busy === 0 && !this.#disposed) {
        this.#idle = setTimeout(() => void this.#unload(), this.#o.idleUnloadMs);
        this.#idle.unref();
      }
    }
  }

  async #unload(): Promise<void> {
    this.#current = null;
    const all = [...this.#all];
    for (const s of all) s.kill();
    await Promise.all(all.map((s) => s.exited));
  }

  #acquire(): Promise<Server> {
    if (this.#disposed) return Promise.reject(new Error("이미 정리한 엔진"));
    if (this.#current) return this.#current;
    const starting = this.#start();
    this.#current = starting;
    const forget = (): void => {
      if (this.#current === starting) this.#current = null;
    };
    starting.then((s) => s.exited.then(forget), forget);
    return starting;
  }

  async #start(): Promise<Server> {
    const port = await freePort();
    if (this.#disposed) throw new Error("이미 정리한 엔진");
    // 경로에 무작위 값을 넣어 그 포트를 먼저 차지한 다른 서버를 우리 것으로 착각하지 않고, 웹 페이지도 부를 수 없게 한다.
    const path = `/${randomBytes(16).toString("hex")}`;
    const server = this.#spawn(port, path);
    const until = performance.now() + this.#o.startTimeoutMs;
    while (server.alive) {
      if (await healthy(server)) return server;
      if (performance.now() > until) {
        server.kill();
        await server.exited;
        throw new Error(`whisper-server가 ${this.#o.startTimeoutMs}ms 안에 준비되지 않음`);
      }
      await sleep(25);
    }
    throw new Error(`whisper-server를 띄우지 못함: ${server.why()}`);
  }

  #spawn(port: number, path: string): Server {
    const args = [
      "-m", this.#o.model, "-l", "ko", "-bs", "5",
      "--host", "127.0.0.1", "--port", String(port), "--request-path", path,
    ];
    const child = spawn("/bin/sh", ["-c", WATCHDOG, "sh", this.#o.server, ...args], { stdio: ["pipe", "ignore", "pipe"] });
    let tail = "";
    child.stderr.setEncoding("utf8").on("data", (s: string) => (tail = (tail + s).slice(-500)));
    child.stdin.on("error", () => {}); // 서버가 먼저 끝난 경우
    const { promise: exited, resolve } = Promise.withResolvers<void>();
    const server: Server = {
      base: `http://127.0.0.1:${port}${path}`,
      alive: true,
      exited,
      kill: () => child.stdin.destroy(),
      why: () => tail.trim(),
    };
    const gone = (): void => {
      server.alive = false;
      this.#all.delete(server);
      resolve();
    };
    child.on("exit", gone);
    child.on("error", (e) => {
      tail += e.message;
      gone();
    });
    this.#all.add(server);
    return server;
  }
}

async function infer(server: Server, audio: Buffer<ArrayBuffer>, prompt: string, signal: AbortSignal): Promise<string> {
  const form = new FormData();
  form.set("file", new Blob([audio]), "audio.wav");
  form.set("response_format", "json");
  form.set("prompt", prompt);
  const res = await fetch(`${server.base}/inference`, { method: "POST", body: form, signal });
  const body = await res.text();
  if (!res.ok) throw new ServerReply(`HTTP ${res.status}: ${body.slice(0, 200)}`);
  const text = (JSON.parse(body) as { text?: unknown }).text;
  if (typeof text !== "string") throw new ServerReply("응답에 text가 없음");
  // 구간마다 줄바꿈이 붙는다. 낱말 사이의 빈칸은 다음 구간의 앞에 들어 있다.
  return text.replaceAll("\n", "");
}

async function healthy(server: Server): Promise<boolean> {
  try {
    const res = await fetch(`${server.base}/health`, { signal: AbortSignal.timeout(1_000) });
    await res.arrayBuffer();
    return res.ok;
  } catch {
    return false; // 모델을 다 읽은 뒤에야 포트를 연다.
  }
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.on("error", reject);
    s.listen(0, "127.0.0.1", () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });
}

function orAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = (): void => reject(signal.reason as Error);
    if (signal.aborted) return stop();
    signal.addEventListener("abort", stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", stop));
  });
}

function describe(e: unknown): string {
  if (!(e instanceof Error)) return String(e);
  return e.cause instanceof Error ? `${e.message}: ${e.cause.message}` : e.message;
}
