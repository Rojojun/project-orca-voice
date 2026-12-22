// 상주하는 음성 Claude 하나(설계 5절). Agent SDK의 스트리밍 입력으로 열어 두고, 죽으면 resume으로 다시 연다.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { query } from "@anthropic-ai/claude-agent-sdk";
import type { HookInput, HookJSONOutput, McpServerConfig, Options, Query, SDKMessage, SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { readsSecret, secretRules } from "../policy/secrets.ts";
import { FILE_NOTE } from "../tools/untrusted.ts";

/** 음성 Claude가 쓸 수 있는 Claude Code의 도구. 이것과 데몬 도구가 전부다. 셸, 쓰기, 웹 도구는 주지 않는다. */
export const BRAIN_TOOLS = ["Read", "Glob", "Grep"];

/** 다른 Orca 세션이나 Claude 세션의 상태에 섞이지 않도록 지우는 환경 변수 */
const PRIVATE_ENV = /^(?:ORCA_|CLAUDE|AI_AGENT)/;

export type BrainEvents = {
  text: (turnId: string, delta: string) => void;
  /** 글 블록 하나가 끝났다. 남은 글자를 문장으로 내보낼 때다. */
  blockEnd: (turnId: string) => void;
  tool: (turnId: string, name: string) => void;
  done: (turnId: string) => void;
  failed: (turnId: string, reason: string) => void;
  /** 턴이 시작될 때마다 Claude가 알려 주는 실제 도구 목록 */
  session: (info: { sessionId: string; model: string; tools: string[] }) => void;
  /** 되풀이해 죽어서 포기했다. */
  dead: (reason: string) => void;
};

export type BrainOptions = {
  claude: string;
  model: string;
  effort: NonNullable<Options["effort"]>;
  systemPrompt: string;
  /** 데몬 도구. names는 Claude에게 보이는 이름의 전부이고, servers는 띄울 때마다 새로 만든다. */
  daemonTools?: { names: string[]; servers: () => Record<string, McpServerConfig> };
  /** 세션 ID(state.json)와 작업 폴더(brain/)를 둔다. */
  dataDir: string;
  env: Record<string, string | undefined>;
  on: BrainEvents;
  log: (line: string) => void;
  /** 이만큼 아무 소식이 없으면 실패로 본다. */
  stallMs?: number;
  /** 중단을 다시 부탁하는 간격 */
  interruptMs?: number;
};

const SECRET_NOTE = "키, 비밀번호, 자격 증명이 있을 수 있는 파일이라 읽지 않는다. 다른 방법으로 돌아가지 말고, 비밀 파일이라 읽을 수 없다고 사용자에게 말한다.";

/** resume할 대화가 없을 때 claude가 내는 말(2.1.355에서 확인) */
const NO_SESSION = /No conversation found/i;
const DEATHS = { count: 3, withinMs: 60_000 };
const MAX_INTERRUPTS = 5;
/** 이 횟수만큼 요청에 실패하면 더 기다리지 않고 알린다. */
const MAX_API_RETRIES = 3;

/** Claude가 처리하는 중인 메시지. 결과(result)가 올 때까지 남는다. */
type Turn = { id: string; interrupted: boolean; sawText: boolean; error?: string };

export class Brain {
  #o: Required<BrainOptions>;
  #q: Query | null = null;
  #inbox: Inbox | null = null;
  #turn: Turn | null = null;
  /** 앞 턴이 완전히 끝나기를 기다리는 메시지 */
  #next: { id: string; text: string } | null = null;
  /** 보내기 전에 중단된 말. 다음 메시지에 붙여 맥락을 잃지 않게 한다. */
  #unsent: string[] = [];
  #sessionId: string | null;
  #deaths: number[] = [];
  #stall: NodeJS.Timeout | undefined;
  #disposed = false;
  #ready = Promise.withResolvers<void>();

  constructor(options: BrainOptions) {
    this.#o = { stallMs: 90_000, interruptMs: 1_000, daemonTools: { names: [], servers: () => ({}) }, ...options };
    mkdirSync(this.#cwd, { recursive: true, mode: 0o700 });
    this.#sessionId = this.#loadSession();
    this.#ready.promise.catch(() => {}); // 기다리는 쪽이 없어도 죽지 않는다.
  }

  /** Claude를 띄운다. 말을 받을 준비가 되면 끝난다. */
  start(): Promise<void> {
    this.#open();
    return this.#ready.promise;
  }

  /** 앞 턴이 중단되는 중이면 그 결과를 받은 뒤에 보낸다. */
  send(turnId: string, text: string): void {
    this.#next = { id: turnId, text: [...this.#unsent, text].join("\n") };
    this.#unsent = [];
    this.#pump();
  }

  interrupt(turnId: string): void {
    if (this.#next?.id === turnId) {
      this.#unsent.push(this.#next.text);
      this.#next = null;
      return;
    }
    if (this.#turn?.id === turnId) this.#stop(this.#turn);
  }

  dispose(): void {
    this.#disposed = true;
    clearTimeout(this.#stall);
    this.#q?.close();
    this.#q = null;
    this.#ready.reject(new Error("정리함"));
  }

  // ---- 프로세스 ----

  get #allowed(): string[] {
    return [...BRAIN_TOOLS, ...this.#o.daemonTools.names];
  }

  get #cwd(): string {
    return join(this.#o.dataDir, "brain");
  }

  #open(): void {
    const { claude, model, effort, systemPrompt, env, log } = this.#o;
    const inbox = new Inbox();
    const q = query({
      prompt: inbox.stream(),
      options: {
        model,
        effort,
        systemPrompt,
        pathToClaudeCodeExecutable: claude,
        cwd: this.#cwd,
        env: Object.fromEntries(Object.entries(env).filter(([k]) => !PRIVATE_ENV.test(k))),
        tools: BRAIN_TOOLS,
        allowedTools: this.#allowed,
        mcpServers: this.#o.daemonTools.servers(),
        permissionMode: "dontAsk",
        settingSources: [], // 사용자의 훅, 플러그인, CLAUDE.md를 읽지 않는다.
        strictMcpConfig: true,
        disallowedTools: secretRules(),
        hooks: {
          PreToolUse: [{ matcher: BRAIN_TOOLS.join("|"), hooks: [async (input) => this.#guardRead(input)] }],
          PostToolUse: [{
            matcher: BRAIN_TOOLS.join("|"),
            hooks: [async () => ({ hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: FILE_NOTE } })],
          }],
        },
        includePartialMessages: true,
        stderr: (s) => log(`claude: ${s.trim()}`),
        ...(this.#sessionId === null ? {} : { resume: this.#sessionId }),
      },
    });
    this.#q = q;
    this.#inbox = inbox;
    void this.#read(q);
    q.initializationResult().then(
      () => this.#q === q && this.#ready.resolve(),
      () => {}, // 죽은 이유는 #read가 안다.
    );
    this.#pump();
  }

  /** 비밀 파일을 읽지 못하게 한다(SoT A12). 거부 규칙은 링크를 거친 경로를 놓칠 수 있어 여기서 풀어 본다. */
  #guardRead(input: HookInput): HookJSONOutput {
    let secret = true; // 확인하지 못하면 막는다.
    try {
      if (input.hook_event_name === "PreToolUse") secret = readsSecret(input.tool_input as Record<string, unknown>, input.cwd, this.#o.env.HOME ?? homedir());
    } catch (e) {
      this.#o.log(`읽을 파일을 확인하지 못함: ${String(e)}`);
    }
    if (!secret) return {};
    return { hookSpecificOutput: { hookEventName: "PreToolUse", permissionDecision: "deny", permissionDecisionReason: SECRET_NOTE } };
  }

  async #read(q: Query): Promise<void> {
    let why = "프로세스가 끝남";
    try {
      for await (const m of q) {
        if (this.#q !== q) return;
        this.#message(m);
      }
    } catch (e) {
      why = e instanceof Error ? e.message : String(e);
    }
    if (this.#q === q) this.#died(why);
  }

  #died(why: string): void {
    if (this.#disposed) return;
    this.#o.log(`Claude가 꺼짐: ${why}`);
    this.#q = null;
    this.#inbox = null;
    const turn = this.#endTurn();
    if (turn && !turn.interrupted) this.#o.on.failed(turn.id, "Claude가 중간에 꺼졌습니다. 다시 말씀해 주세요.");
    if (NO_SESSION.test(why)) {
      this.#o.log("이전 대화가 남아 있지 않아 새 대화로 시작합니다.");
      this.#saveSession(null);
    }
    const now = performance.now();
    this.#deaths = [...this.#deaths.filter((at) => now - at < DEATHS.withinMs), now];
    if (this.#deaths.length >= DEATHS.count) {
      this.#saveSession(null); // 이 대화 때문에 죽는 것이라면 다음에는 새 대화로 시작해야 한다.
      this.#ready.reject(new Error(why));
      this.#o.on.dead(why);
      return;
    }
    void sleep((this.#deaths.length - 1) * 1_000).then(() => this.#disposed || this.#open());
  }

  // ---- 턴 ----

  #pump(): void {
    if (!this.#next || this.#turn || !this.#inbox) return;
    const { id, text } = this.#next;
    this.#next = null;
    this.#turn = { id, interrupted: false, sawText: false };
    this.#watch();
    this.#inbox.push({
      type: "user",
      message: { role: "user", content: text },
      parent_tool_use_id: null,
      client_composed: true, // 받아 적은 말을 슬래시 명령이나 @파일로 풀지 않는다.
    });
  }

  #endTurn(): Turn | null {
    const turn = this.#turn;
    this.#turn = null;
    clearTimeout(this.#stall);
    return turn;
  }

  #fail(turn: Turn, reason: string): void {
    if (turn.interrupted) return;
    this.#stop(turn);
    this.#o.on.failed(turn.id, reason);
  }

  #stop(turn: Turn): void {
    if (turn.interrupted) return;
    turn.interrupted = true;
    clearTimeout(this.#stall);
    void this.#interruptUntilDone(turn, this.#q);
  }

  /** 턴이 시작되기 전에 부탁한 중단은 듣지 않을 수 있어, 결과가 올 때까지 되풀이한다. */
  async #interruptUntilDone(turn: Turn, q: Query | null): Promise<void> {
    const current = (): boolean => this.#turn === turn && this.#q === q && q !== null;
    for (let i = 0; i < MAX_INTERRUPTS && current(); i++) {
      q!.interrupt().catch((e: unknown) => this.#o.log(`중단 요청 실패: ${String(e)}`));
      await sleep(this.#o.interruptMs);
    }
    if (!current()) return;
    q!.close();
    this.#died("중단에 답하지 않아 다시 띄웁니다");
  }

  /** 소식이 끊긴 턴을 알아챈다. */
  #watch(): void {
    clearTimeout(this.#stall);
    const turn = this.#turn;
    if (!turn || turn.interrupted) return;
    this.#stall = setTimeout(() => this.#fail(turn, "Claude가 응답하지 않습니다."), this.#o.stallMs);
  }

  // ---- 메시지 ----

  #message(m: SDKMessage): void {
    this.#watch();
    const { on, log } = this.#o;
    if (m.type === "system" && m.subtype === "init") {
      this.#saveSession(m.session_id);
      on.session({ sessionId: m.session_id, model: m.model, tools: m.tools });
      const missing = this.#allowed.filter((t) => !m.tools.includes(t));
      if (missing.length > 0) log(`쓸 수 없는 도구가 있습니다: ${missing.join(", ")}`);
      const extra = m.tools.filter((t) => !this.#allowed.includes(t));
      if (extra.length > 0 && this.#turn) {
        log(`허락하지 않은 도구가 있어 답하지 않습니다: ${extra.join(", ")}`);
        this.#fail(this.#turn, "도구 설정이 예상과 달라서 멈췄습니다.");
      }
      return;
    }
    const turn = this.#turn;
    if (!turn) return;
    if (m.type === "result") {
      this.#endTurn();
      this.#saveSession(m.session_id);
      if (!turn.interrupted) this.#finish(turn, m);
      this.#pump();
      return;
    }
    if (turn.interrupted) return;
    if (m.type === "system" && m.subtype === "api_retry") {
      log(`Claude 요청 재시도 ${m.attempt}번째: ${m.error} ${m.error_status ?? "연결 안 됨"}`);
      if (m.usage_limit) this.#fail(turn, reasonFor("rate_limit"));
      else if (m.attempt >= MAX_API_RETRIES) this.#fail(turn, reasonFor(m.error_status === null ? "offline" : m.error));
    } else if (m.type === "assistant" && m.error !== undefined) {
      turn.error = m.error;
    } else if (m.type === "stream_event" && m.parent_tool_use_id === null) {
      const e = m.event;
      if (e.type === "content_block_start" && e.content_block.type === "tool_use") on.tool(turn.id, e.content_block.name);
      else if (e.type === "content_block_delta" && e.delta.type === "text_delta") {
        turn.sawText = true;
        on.text(turn.id, e.delta.text);
      } else if (e.type === "content_block_stop") on.blockEnd(turn.id);
    }
  }

  #finish(turn: Turn, m: Extract<SDKMessage, { type: "result" }>): void {
    const { on, log } = this.#o;
    if (m.is_error || m.subtype !== "success" || turn.error !== undefined) {
      log(`턴 실패: ${turn.error ?? m.subtype}: ${m.subtype === "success" ? m.result : m.errors.join(" / ")}`);
      on.failed(turn.id, reasonFor(turn.error ?? "unknown"));
      return;
    }
    if (!turn.sawText) {
      if (m.result.trim() === "") {
        log(`답이 비어 있음: ${m.stop_reason ?? "이유 없음"}`);
        on.failed(turn.id, "답이 비어 있었습니다.");
        return;
      }
      on.text(turn.id, m.result);
      on.blockEnd(turn.id);
    }
    on.done(turn.id);
  }

  // ---- 세션 ID ----

  get #stateFile(): string {
    return join(this.#o.dataDir, "state.json");
  }

  #loadSession(): string | null {
    try {
      const v = JSON.parse(readFileSync(this.#stateFile, "utf8")) as { sessionId?: unknown };
      return typeof v.sessionId === "string" ? v.sessionId : null;
    } catch {
      return null; // 처음 실행했거나 파일이 깨졌다. 새 대화로 시작한다.
    }
  }

  #saveSession(id: string | null): void {
    if (id === this.#sessionId) return;
    this.#sessionId = id;
    try {
      writeFileSync(this.#stateFile, JSON.stringify({ sessionId: id }) + "\n", { mode: 0o600 });
    } catch (e) {
      this.#o.log(`세션 ID를 저장하지 못함: ${String(e)}`);
    }
  }
}

/** 음성으로 읽을 실패 이유 */
function reasonFor(error: string): string {
  switch (error) {
    case "rate_limit":
    case "billing_error":
      return "Claude 사용량 한도에 걸렸습니다.";
    case "authentication_failed":
    case "oauth_org_not_allowed":
    case "account_on_hold":
    case "verification_required":
      return "Claude 로그인을 확인해 주세요.";
    case "overloaded":
    case "server_error":
      return "Claude 서버가 바쁩니다. 잠시 뒤 다시 말씀해 주세요.";
    case "offline":
      return "인터넷 연결을 확인해 주세요.";
    case "model_not_found":
      return "설정한 모델을 찾을 수 없습니다.";
    default:
      return "잠시 뒤 다시 말씀해 주세요.";
  }
}

/** query()에 넘기는 메시지 스트림 */
class Inbox {
  #items: SDKUserMessage[] = [];
  #wake: (() => void) | null = null;

  push(m: SDKUserMessage): void {
    this.#items.push(m);
    this.#wake?.();
  }

  async *stream(): AsyncGenerator<SDKUserMessage, void> {
    while (true) {
      for (let m = this.#items.shift(); m; m = this.#items.shift()) yield m;
      await new Promise<void>((r) => (this.#wake = r));
    }
  }
}
