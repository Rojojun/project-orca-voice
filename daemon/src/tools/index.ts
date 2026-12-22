// 음성 Claude가 쓰는 데몬 도구(설계 6절). 읽기, 화면 열기, 보호된 워커를 띄우고 다루는 일이 있다.
// 결과의 앞뒤에 적는 글은 데몬이 Claude에게 하는 말이고, Orca에서 온 글은 모두 자료로 표시한다.
import { statSync } from "node:fs";
import { isAbsolute, join, normalize, relative } from "node:path";
import { createSdkMcpServer, tool } from "@anthropic-ai/claude-agent-sdk";
import type { McpSdkServerConfigWithInstance } from "@anthropic-ai/claude-agent-sdk";
import { z } from "zod";
import { readCommands } from "../policy/classify.ts";
import type { AskedBy, Request } from "../policy/actions.ts";
import type { Runner } from "../policy/run.ts";
import { isDangling, realest } from "../policy/secrets.ts";
import type { Said, Worker, Workers } from "../worker/index.ts";
import { Orca } from "./orca.ts";
import type { Failure, OrcaTarget, Snapshot } from "./orca.ts";
import { Recent, resolve } from "./resolve.ts";
import type { Resolution } from "./resolve.ts";
import { SHOW_HTML, SHOW_HTML_ABOUT, showHtml } from "./show_html.ts";
import type { Conclude, Draw } from "./show_html.ts";
import { asData, clip, oneLine } from "./untrusted.ts";

export const SERVER = "orca";
const NAMES = ["list_state", "read_agent", "open_view", "orca_read", "start_worker", "message_worker", "answer_worker", "stop_worker", "restore_lost", "set_speech", "show_html", "request_action"] as const;
const READS: readonly string[] = ["list_state", "read_agent", "orca_read"];
export type ToolName = (typeof NAMES)[number];
/** Claude에게 보이는 이름 */
export const DAEMON_TOOLS: string[] = NAMES.map((n) => `mcp__${SERVER}__${n}`);

export type ToolResult = {
  ok: boolean;
  text: string;
  /** 사용자의 화면에 연 것의 종류 */
  opened?: string;
  /** 바꾼 일. 사용자가 끊은 뒤에 끝났으면 다음 메시지에서 알려 준다. */
  did?: string;
};

/** 목소리와 빠르기. 조절할 수 없으면 null */
export type SpeechNow = { voices: { id: string; name: string }[]; voice: string | null; rate: number | null; normal: number; min: number; max: number };
export type SpeechControl = { now: () => SpeechNow; setVoice: (id: string) => void; setRate: (rate: number) => void };

export type ToolsOptions = {
  runner: Runner;
  speech: SpeechControl;
  workers: Workers;
  home: string;
  log: (line: string) => void;
  /** 지금 답하는 턴 */
  turn: () => string | null;
  /** 화면을 열었다. turn은 도구를 부를 때 답하던 턴이다. */
  onOpened: (what: string, turn: string | null) => void;
  /** 그림을 화면에 더한다. 없으면 띄울 수 없다고 답한다. */
  draw?: Draw;
  /** 그림의 결론을 아직 말하지 않았으면 말한다. */
  conclude?: Conclude;
  /** 승인받을 일을 데몬에 맡긴다. 대상을 확정했으면 ok이고, 묻는 것은 데몬이 한다. 없으면 받지 않는다. */
  request?: (req: Request, from: AskedBy | null) => Promise<{ ok: boolean; why: string }>;
  onDid?: (what: string, turn: string | null) => void;
  /** 보호되지 않은 세션에 대한 부탁이라 실행하지 않았다. */
  onHeld?: (name: ToolName) => void;
  onCall: (name: ToolName, phase: "start" | "end", result?: { ok: boolean; ms: number }) => void;
  now?: () => number;
};

const target = z.string().max(200);
const SHAPES = {
  list_state: {
    target: target.optional().describe("대상 하나만 볼 때, 사용자가 부른 말 그대로. 예: \"로그인 워커\", \"그 워커\". 전체를 볼 때는 뺀다."),
    for_change: z.boolean().optional().describe("그 대상에게 무엇을 시키거나 전하거나 멈추게 하려는 부탁이면 true. 대상이 하나로 분명할 때만 정해 준다."),
  },
  read_agent: {
    target: target.describe("사용자가 부른 말 그대로, 또는 list_state가 준 번호"),
  },
  open_view: {
    kind: z.enum(["file", "diff", "terminal", "workspace"]).describe("file: 파일, diff: 파일의 바뀐 부분, terminal: 에이전트나 터미널의 화면, workspace: 작업 공간"),
    target: z.string().max(1_000).describe("file과 diff는 절대 경로. terminal과 workspace는 사용자가 부른 말 그대로, 또는 list_state가 준 번호"),
  },
  start_worker: {
    place: target.describe("일할 작업 공간. 사용자가 부른 이름 그대로, 또는 list_state가 준 번호. 사용자가 말하지 않았고 앞의 대화로도 분명하지 않으면 부르지 말고 묻는다."),
    task: z.string().min(1).max(8_000).describe("맡길 일. 워커는 이 대화를 모르므로, 사용자가 말한 목적, 대상, 조건을 빠짐없이 적는다. 사용자가 말하지 않은 것을 더하지 않는다."),
    name: z.string().min(1).max(40).describe("부르기 쉬운 짧은 한국어 이름. 하는 일로 짓는다. 예: \"로그인 버그\""),
    new_workspace: z.boolean().describe("새 작업 공간(git worktree)을 만들어 거기서 일하게 할지. 사용자가 새로 만들라고 했거나 그러자는 제안에 동의했을 때만 true"),
    model: z.enum(["opus", "sonnet", "haiku"]).optional().describe("사용자가 모델을 정했을 때만"),
  },
  message_worker: {
    target: target.describe("사용자가 부른 말 그대로. \"그 워커\"라고 했으면 \"그 워커\""),
    text: z.string().min(1).max(8_000).describe("전할 지시. 사용자가 말한 뜻을 바꾸지 않고, 워커가 알아들을 수 있게 완전한 문장으로 적는다."),
  },
  answer_worker: {
    target: target.describe("질문한 워커. 사용자가 부른 말 그대로, 또는 [알림]에 적힌 이름"),
    text: z.string().min(1).max(8_000).describe("사용자의 답. 사용자가 말하지 않은 결정을 더하지 않는다."),
  },
  stop_worker: { target: target.describe("사용자가 부른 말 그대로") },
  restore_lost: { target: target.describe("파일이나 브랜치가 사라졌다고 알려진 워커. 사용자가 부른 말 그대로, 또는 [알림]에 적힌 이름") },
  set_speech: {
    voice: z.string().min(1).max(40).optional().describe("바꿀 목소리. 사용자가 부른 말 그대로. 예: \"차분한 여성\""),
    speed: z.union([z.enum(["faster", "slower", "normal"]), z.number().min(0.5).max(3)]).optional().describe("faster: 조금 빠르게, slower: 조금 느리게, normal: 처음 빠르기. 사용자가 몇 배인지 말했으면 그 수"),
  },
  show_html: SHOW_HTML,
  request_action: {
    kind: z.enum(["push", "create_pr", "merge_pr", "delete_workspace", "delete_branch", "delete_files", "tell_session", "close_terminal", "open_url"])
      .describe("push: 브랜치 올리기, create_pr: PR 만들기, merge_pr: PR 병합, delete_workspace: 작업 공간 지우기, delete_branch: 브랜치 지우기, delete_files: 파일이나 폴더 지우기, tell_session: 이 앱이 띄우지 않은 에이전트에게 지시하기, close_terminal: 이 앱이 띄우지 않은 에이전트나 터미널 끝내기, open_url: 웹 주소 열기"),
    target: target.optional().describe("push, PR, delete_workspace, delete_branch는 작업 공간, tell_session과 close_terminal은 에이전트나 터미널. 사용자가 부른 이름 그대로, 또는 list_state가 준 번호. delete_files와 open_url에는 뺀다."),
    branch: z.string().max(200).optional().describe("push, create_pr, delete_branch의 브랜치. push와 create_pr에서 빼면 그 작업 공간의 지금 브랜치"),
    remote: z.string().max(100).optional().describe("push할 원격. 사용자가 말했을 때만"),
    base: z.string().max(200).optional().describe("create_pr이 병합될 브랜치. 사용자가 말했을 때만"),
    title: z.string().max(200).optional().describe("create_pr의 제목"),
    body: z.string().max(8_000).optional().describe("create_pr의 본문. 마크다운"),
    number: z.number().int().min(1).max(9_999_999).optional().describe("merge_pr의 PR 번호"),
    method: z.enum(["merge", "squash", "rebase"]).optional().describe("merge_pr의 방법. 사용자가 말했을 때만"),
    paths: z.array(z.string().max(1_000)).max(20).optional().describe("delete_files가 지울 것의 절대 경로"),
    text: z.string().max(400).optional().describe("tell_session으로 전할 말. 사용자가 말한 뜻을 바꾸지 않는다. 앱이 그대로 읽어 주고 승인을 받으므로 짧게 적는다."),
    url: z.string().max(2_000).optional().describe("open_url로 열 주소"),
    include_unsaved: z.boolean().optional().describe("delete_workspace에서 커밋하지 않은 변경까지 지울지. 사용자가 그래도 된다고 말했을 때만 true"),
    asked_by: target.optional().describe("워커가 물어본 일이면 그 워커의 이름. 끝나면 앱이 그 워커에게 결과를 답한다."),
  },
  orca_read: {
    args: z.array(z.string().max(1_000)).max(20).describe("orca 뒤에 올 인자를 하나씩 나눈 목록. 예: [\"worktree\", \"list\", \"--limit\", \"20\"]"),
  },
};

const DESCRIPTIONS: Record<ToolName, string> = {
  list_state: "Orca의 작업 공간, 에이전트(워커), 끝난 워커, 터미널의 상태를 본다. target을 주면 그 하나만 자세히 본다.",
  read_agent: "에이전트(워커)가 한 말이나 터미널의 출력을 읽는다. 끝난 워커도 읽을 수 있다.",
  open_view: "사용자의 Orca 화면에 파일, 바뀐 부분, 터미널, 작업 공간을 연다. 사용자가 보여 달라고 했을 때만 쓴다.",
  start_worker: "보호된 워커를 띄워 일을 맡긴다. 워커는 작업 폴더 안에서만 고칠 수 있고, 삭제와 push는 하지 못한다.",
  message_worker: "이 앱이 띄운 워커에게 지시를 전한다. 일을 끝내고 쉬는 워커에게는 새 일로 맡긴다.",
  answer_worker: "워커가 물어본 질문에 사용자의 답을 전한다.",
  stop_worker: "이 앱이 띄운 워커를 멈추고 그 터미널을 닫는다. 고친 파일은 그대로 남는다.",
  restore_lost: "워커가 일하는 동안 사라진 파일과 브랜치를 사본에서 되돌린다. 사용자가 되돌리라고 했을 때만 쓴다. 지금 있는 파일은 덮어쓰지 않는다.",
  set_speech: "네 목소리나 말하는 빠르기를 바꾼다. 다음 문장부터 바뀌고, 앱을 다시 켜도 남는다.",
  show_html: SHOW_HTML_ABOUT,
  request_action: "삭제, push, PR, 웹 주소 열기, 이 앱이 띄우지 않은 세션에 하는 일을 부탁한다. 바로 실행되지 않는다. 앱이 대상을 확인해 사용자에게 직접 묻고, 사용자가 말로 승인해야만 한 번 실행한다. 사용자가 그 일을 시켰거나, 워커가 물은 일을 사용자가 하라고 했을 때만 쓴다.",
  orca_read: `다른 도구로 알 수 없는 Orca 정보를 읽기 전용 명령으로 본다. 쓸 수 있는 명령: ${readCommands().join(" / ")}`,
};

/** "더 빨리"라고 했을 때 바꾸는 폭. 귀로 차이를 알 만큼이다. */
const RATE_STEP = 0.15;
const READ_MAX = 6_000;
const LIST_MAX = 12_000;

export class Tools {
  #o: ToolsOptions;
  #orca: Orca;
  #recent: Recent;
  #aliases: string[] = [];

  constructor(options: ToolsOptions) {
    this.#o = options;
    this.#orca = new Orca(options.runner);
    this.#recent = new Recent(options.now);
  }

  /** Claude를 띄울 때마다 새로 만든다. 서버 하나는 프로세스 하나에만 붙는다. */
  server(): McpSdkServerConfigWithInstance {
    const define = <N extends ToolName>(name: N) =>
      tool(name, DESCRIPTIONS[name], SHAPES[name], async (args) => {
        const r = await this.call(name, args);
        return { content: [{ type: "text" as const, text: r.text }], isError: !r.ok };
      }, { annotations: { readOnlyHint: READS.includes(name) } });
    return createSdkMcpServer({ name: SERVER, alwaysLoad: true, tools: NAMES.map(define) });
  }

  /** 던지지 않는다. 실패도 Claude가 말로 전할 수 있는 글로 돌려준다. */
  async call(name: ToolName, args: unknown): Promise<ToolResult> {
    const startedAt = performance.now();
    const turn = this.#o.turn();
    this.#o.onCall(name, "start");
    let r: ToolResult;
    try {
      r = await this.#run(name, args);
    } catch (e) {
      this.#o.log(`도구 오류: ${name}: ${String(e)}`);
      r = { ok: false, text: "도구가 실패했다. 사용자에게 지금은 할 수 없다고 말한다." };
    }
    this.#o.onCall(name, "end", { ok: r.ok, ms: Math.round(performance.now() - startedAt) });
    if (r.opened !== undefined) this.#o.onOpened(r.opened, turn);
    if (r.did !== undefined) this.#o.onDid?.(r.did, turn);
    return r;
  }

  /** 받아쓰기에 힌트로 줄 이름. 최근에 말한 것부터 */
  aliases(): string[] {
    return this.#aliases;
  }

  /** 방금 띄운 워커. "그 워커"로 부를 수 있게 한다. */
  noteStarted(terminal: string): void {
    this.#recent.note(terminal);
  }

  /** 이름을 미리 읽어 둔다. 실패해도 대화에는 영향이 없다. */
  async warm(): Promise<void> {
    await this.#snapshot().catch((e: unknown) => this.#o.log(`Orca의 이름을 읽지 못함: ${String(e)}`));
  }

  async #run(name: ToolName, raw: unknown): Promise<ToolResult> {
    switch (name) {
      case "list_state": {
        const a = z.object(SHAPES.list_state).parse(raw);
        const said = a.target?.trim() ?? "";
        return said === "" && a.for_change !== true ? this.#list() : this.#one(said, a.for_change === true);
      }
      case "read_agent":
        return this.#read(z.object(SHAPES.read_agent).parse(raw).target);
      case "open_view": {
        const a = z.object(SHAPES.open_view).parse(raw);
        return a.kind === "file" || a.kind === "diff" ? this.#openFile(a.kind, a.target) : this.#openPlace(a.kind, a.target);
      }
      case "start_worker":
        return this.#start(z.object(SHAPES.start_worker).parse(raw));
      case "message_worker": {
        const a = z.object(SHAPES.message_worker).parse(raw);
        return this.#onWorker(name, a.target, "에게 지시를 전함", (w) => this.#o.workers.message(w, a.text));
      }
      case "answer_worker": {
        const a = z.object(SHAPES.answer_worker).parse(raw);
        return this.#onWorker(name, a.target, "에게 답을 전함", (w) => this.#o.workers.answer(w, a.text));
      }
      case "stop_worker":
        return this.#onWorker(name, z.object(SHAPES.stop_worker).parse(raw).target, "를 멈춤", (w) => this.#o.workers.stop(w));
      case "restore_lost":
        return this.#restore(z.object(SHAPES.restore_lost).parse(raw).target);
      case "set_speech":
        return this.#speech(z.object(SHAPES.set_speech).parse(raw));
      case "show_html":
        return showHtml(z.object(SHAPES.show_html).parse(raw), this.#o.draw, this.#o.conclude);
      case "request_action":
        return this.#ask(z.object(SHAPES.request_action).parse(raw));
      case "orca_read":
        return this.#raw(z.object(SHAPES.orca_read).parse(raw).args);
    }
  }

  // ---- 워커 ----

  async #start(a: { place: string; task: string; name: string; new_workspace: boolean; model?: string | undefined }): Promise<ToolResult> {
    const s = await this.#snapshot();
    if (!s.ok) return failed(s);
    // 일할 곳은 하나로 분명해야 한다. 상태를 바꾸는 대상과 같은 규칙으로 고른다.
    const r = resolve(a.place, s.targets.filter((t) => t.kind === "workspace").map((t) => ({ ...t, kind: "live" as const })), true, new Recent());
    if (!r.ok) return { ok: false, text: `어느 작업 공간인지 정해지지 않았다. 띄우지 않았다. 아래 이름을 들어 어디인지 묻는다.\n${asData(s.worktrees.map((w) => `- "${w.name}": ${w.path}`).join("\n"))}` };
    const same = s.targets.find((t) => t.kind === "live" && t.name === oneLine(a.name));
    if (same) return { ok: false, text: `"${same.name}"라는 워커가 이미 떠 있다. 띄우지 않았다. 다른 이름을 지어 다시 부르거나, 그 워커에게 시키려는 것이면 message_worker를 쓴다.` };
    const place = s.worktrees.find((w) => w.id === r.target.id)!;
    const done = await this.#o.workers.start({ place, task: a.task, name: oneLine(a.name, 40), fresh: a.new_workspace, ...(a.model ? { model: a.model } : {}) });
    return { ...done, ...(done.ok ? { did: `"${oneLine(a.name, 40)}" 워커를 띄움` } : {}) };
  }

  /** 이 앱이 보호 설정으로 띄운 워커에게만 바로 한다. 그 밖의 세션은 승인이 있어야 한다. */
  async #onWorker(name: ToolName, said: string, did: string, act: (w: Worker) => Promise<Said>): Promise<ToolResult> {
    const s = await this.#snapshot();
    if (!s.ok) return failed(s);
    const r = resolve(said, s.targets, true, this.#recent);
    if (!r.ok) return unresolved(r);
    this.#mention(r.target, s);
    const w = this.#o.workers.find(r.target.terminal);
    if (!w) {
      this.#o.onHeld?.(name);
      return { ok: false, text: `실행하지 않았다. 승인 대기로 두지도 않았다. 아래는 이 앱이 띄운 워커가 아니라 사용자의 승인이 있어야 한다. 지시를 전하는 일이면 request_action의 tell_session으로, 끝내는 일이면 close_terminal로 승인을 받는다.\n${asData(line(r.target))}` };
    }
    const done = await act(w);
    return { ...done, ...(done.ok ? { did: `"${w.name}" 워커${did}` } : {}) };
  }

  async #restore(said: string): Promise<ToolResult> {
    const s = await this.#snapshot();
    if (!s.ok) return failed(s);
    // 멈추거나 꺼진 워커의 것도 되돌릴 수 있어야 한다. 사라진 것이 있는 워커 가운데서만 고른다.
    const { workers } = this.#o;
    const pool = workers.withLost().map((w) => ({ id: w.terminal, kind: "live" as const, name: w.name, aka: [], place: w.place, state: "사라진 것이 있음", terminal: w.terminal }));
    if (pool.length === 0) return { ok: false, text: "사라진 것으로 알려진 파일이나 브랜치가 없다." };
    const r = resolve(said, pool, true, this.#recent);
    const only = !r.ok && r.why === "no_recent" && pool.length === 1 ? pool[0]! : null;
    if (!r.ok && !only) return unresolved(r);
    const w = workers.find((only ?? (r as { target: OrcaTarget }).target).terminal)!;
    const done = await workers.restore(w);
    return { ...done, ...(done.ok ? { did: `"${w.name}" 워커가 일하는 동안 사라진 것을 되돌림` } : {}) };
  }

  // ---- 승인받을 일 ----

  /** 무엇에 하는 일인지 이름을 풀어 데몬에 맡긴다. 여기서는 아무것도 실행하지 않는다. */
  async #ask(a: z.infer<z.ZodObject<typeof SHAPES.request_action>>): Promise<ToolResult> {
    const { request, workers } = this.#o;
    if (!request) return { ok: false, text: "지금은 승인을 받을 수 없다. 하지 않았다고 말한다." };
    const s = await this.#snapshot();
    if (!s.ok) return failed(s);
    const lacks = (what: string): ToolResult => ({ ok: false, text: `${what} 빠졌다. 묻지 않았다. 사용자가 말하지 않았으면 무엇인지 묻는다.` });
    let from: AskedBy | null = null;
    if (a.asked_by !== undefined) {
      const r = resolve(a.asked_by, s.targets, true, this.#recent);
      if (!r.ok) return unresolved(r);
      const w = workers.find(r.target.terminal);
      if (!w?.questions[0]) return { ok: false, text: "그 워커가 기다리는 질문이 없다. 승인을 묻지 않았다. 사용자가 직접 시킨 일이면 asked_by를 빼고 다시 부른다." };
      from = { terminal: w.terminal, question: w.questions[0].id };
    }
    let req: Request;
    if (a.kind === "delete_files") {
      if (!a.paths?.length) return lacks("지울 파일의 경로가");
      req = { kind: a.kind, paths: a.paths.map((p) => (p.startsWith("~/") ? join(this.#o.home, p.slice(2)) : p)) };
    } else if (a.kind === "open_url") {
      if (a.url === undefined) return lacks("열 주소가");
      req = { kind: a.kind, url: a.url };
    } else if (a.kind === "tell_session" || a.kind === "close_terminal") {
      // 바꾸는 일의 대상은 떠 있는 에이전트에서만 고른다. 닫을 때는 에이전트가 없는 터미널도 같은 규칙으로 고른다.
      const pool = s.targets.flatMap((t) => (t.kind === "live" || t.kind === "finished" ? [t] : t.kind === "terminal" && a.kind === "close_terminal" ? [{ ...t, kind: "live" as const }] : []));
      const r = resolve(a.target ?? "", pool, true, this.#recent);
      if (!r.ok) return unresolved(r);
      const t = s.targets.find((x) => x.id === r.target.id)!;
      this.#mention(t, s);
      if (a.kind === "close_terminal") req = { kind: a.kind, target: t };
      else if (a.text === undefined) return lacks("전할 말이");
      else req = { kind: a.kind, target: t, text: a.text };
    } else {
      const r = resolve(a.target ?? "", s.targets.filter((t) => t.kind === "workspace").map((t) => ({ ...t, kind: "live" as const })), true, new Recent());
      if (!r.ok) return { ok: false, text: `어느 작업 공간인지 정해지지 않았다. 묻지 않았다. 아래 이름을 들어 어디인지 묻는다.\n${asData(s.worktrees.map((w) => `- "${w.name}": ${w.path}`).join("\n"))}` };
      const place = s.worktrees.find((w) => w.id === r.target.id)!;
      const { branch } = a;
      if (a.kind === "push") req = { kind: a.kind, place, branch, remote: a.remote };
      else if (a.kind === "delete_workspace") req = { kind: a.kind, place, unsaved: a.include_unsaved === true };
      else if (a.kind === "delete_branch") {
        if (branch === undefined) return lacks("지울 브랜치가");
        req = { kind: a.kind, place, branch };
      } else if (a.kind === "merge_pr") {
        if (a.number === undefined) return lacks("PR의 번호가");
        req = { kind: a.kind, place, number: a.number, method: a.method ?? "merge" };
      } else {
        if (a.title === undefined) return lacks("PR의 제목이");
        req = { kind: a.kind, place, branch, base: a.base, title: a.title, body: a.body ?? "" };
      }
    }
    const r = await request(req, from);
    if (!r.ok) return { ok: false, text: `승인을 묻지 않았고 실행하지 않았다. ${r.why} 이 까닭을 짧게 말한다.` };
    return { ok: true, text: "승인 대기. 아직 실행하지 않았다. 네 말이 끝나면 앱이 대상을 읽어 주고 승인을 직접 묻는다. \"확인을 여쭙겠습니다.\"처럼 한 문장만 말하고 끝낸다. 무엇을 하는지, 승인할지는 네가 묻지 않는다. 했다고도 하지 않는다. 결과는 다음 메시지의 [승인 결과: …]로 온다." };
  }

  // ---- 목소리와 빠르기 ----

  /** 하나라도 할 수 없으면 아무것도 바꾸지 않는다. */
  #speech({ voice, speed }: { voice?: string | undefined; speed?: "faster" | "slower" | "normal" | number | undefined }): ToolResult {
    const { speech } = this.#o;
    const s = speech.now();
    const current = s.voices.find((v) => v.id === s.voice)?.name;
    const names = `고를 수 있는 목소리: ${s.voices.map((v) => v.name).join(", ")}. 지금은 ${current ?? "알 수 없음"}.`;
    const told: string[] = [];
    let to: { id: string; name: string } | undefined;
    let rate: number | undefined;
    if (voice !== undefined) {
      if (s.voice === null) return { ok: false, text: "지금 쓰는 음성 엔진은 목소리를 바꿀 수 없다. 바꾸지 않았다. 그렇게 말한다." };
      const flat = (x: string): string => x.normalize("NFC").toLowerCase().replace(/목소리|[\s"'.]/g, "");
      const said = flat(voice);
      const same = s.voices.filter((v) => flat(v.name) === said || flat(v.id) === said);
      const hits = same.length > 0 ? same : s.voices.filter((v) => said.length > 1 && (flat(v.name).includes(said) || said.includes(flat(v.name))));
      if (hits.length !== 1) return { ok: false, text: `${hits.length > 1 ? "맞는 목소리가 여럿이다" : "그런 목소리가 없다"}. 바꾸지 않았다. 이름을 들어 어느 것인지 묻는다. ${names}` };
      to = hits[0]!;
      told.push(to.id === s.voice ? `목소리는 이미 "${to.name}"이다.` : `목소리를 "${to.name}"(으)로 바꿨다.`);
    }
    if (speed !== undefined) {
      if (s.rate === null) return { ok: false, text: "지금 앱은 말하는 빠르기를 바꿀 수 없다. 바꾸지 않았다. 그렇게 말한다." };
      const want = speed === "normal" ? s.normal : speed === "faster" ? s.rate + RATE_STEP : speed === "slower" ? s.rate - RATE_STEP : speed;
      rate = Math.round(Math.min(s.max, Math.max(s.min, want)) * 100) / 100;
      const edge = rate === s.max ? " 가장 빠른 값이다." : rate === s.min ? " 가장 느린 값이다." : "";
      told.push((rate === s.rate ? `빠르기는 그대로 ${rate}배다.` : `빠르기를 ${s.rate}배에서 ${rate}배로 바꿨다.`) + edge);
    }
    if (told.length === 0) return { ok: true, text: `${s.voice === null ? "목소리는 바꿀 수 없다." : names} ${s.rate === null ? "빠르기는 바꿀 수 없다." : `빠르기는 ${s.rate}배이고 ${s.min}배에서 ${s.max}배까지 된다.`}` };
    const did = told.join(" ");
    if (to && to.id !== s.voice) speech.setVoice(to.id);
    if (rate !== undefined && rate !== s.rate) speech.setRate(rate);
    return { ok: true, did: did.replace(/\.$/, ""), text: `${did} 다음 문장부터 그렇게 들린다. 한 문장으로만 말한다.` };
  }

  // ---- list_state ----

  async #list(): Promise<ToolResult> {
    const s = await this.#snapshot();
    if (!s.ok) return failed(s);
    const live = s.targets.filter((t) => t.kind === "live");
    const out: string[] = [];
    for (const w of s.worktrees) {
      out.push(`작업 공간 "${w.name}"${w.active ? " (지금 화면)" : ""}: ${w.path} (번호 ${w.id})`);
      for (const t of s.targets.filter((t) => t.place === w.name && (t.kind === "live" || t.kind === "terminal"))) out.push(`- ${line(t)}`);
    }
    const homeless = live.filter((t) => !s.worktrees.some((w) => w.name === t.place));
    if (homeless.length > 0) out.push("그 밖의 에이전트", ...homeless.map((t) => `- ${line(t)}`));
    const finished = s.targets.filter((t) => t.kind === "finished");
    if (finished.length > 0) out.push("끝난 워커(최근에 맡긴 것부터. 끝난 순서는 모른다)", ...finished.map((t) => `- ${line(t)}`));
    const working = live.filter((t) => t.state === "일하는 중").length;
    const gaps = s.gaps.length > 0 ? `\n읽지 못한 것: ${s.gaps.join(", ")}. 답이 완전하지 않을 수 있다고 말한다.` : "";
    return { ok: true, text: `에이전트 ${live.length}개가 떠 있고 그중 ${working}개가 일하는 중이다.\n${asData(out.join("\n"), LIST_MAX)}${gaps}` };
  }

  async #one(said: string, change: boolean): Promise<ToolResult> {
    const s = await this.#snapshot();
    if (!s.ok) return failed(s);
    const r = resolve(said, s.targets, change, this.#recent);
    if (!r.ok) return unresolved(r);
    this.#mention(r.target, s);
    const t = r.target;
    const about = !change ? named(r) : this.#o.workers.find(t.terminal)
      ? "대상은 이것 하나로 정해졌다. 이 앱이 띄운 워커라 message_worker, answer_worker, stop_worker로 바로 할 수 있다."
      : "대상은 이것 하나로 정해졌다. 다만 이 앱이 띄운 워커가 아니라 사용자의 승인이 있어야 한다. 지시하거나 끝내려면 request_action을 쓴다.";
    const inside = t.kind === "workspace" ? s.targets.filter((x) => x.kind !== "workspace" && x.place === t.name).map((x) => `- ${line(x)}`) : [];
    const last = t.last === undefined ? [] : [`마지막으로 한 말: ${clip(t.last, 1_500)}`];
    return { ok: true, text: `${about}\n${asData([line(t), ...inside, ...last].join("\n"))}` };
  }

  // ---- read_agent ----

  async #read(said: string): Promise<ToolResult> {
    const s = await this.#snapshot();
    if (!s.ok) return failed(s);
    const r = resolve(said, s.targets.filter((t) => t.kind !== "workspace"), false, this.#recent);
    if (!r.ok) return unresolved(r);
    this.#mention(r.target, s);
    const out = await this.#orca.output(r.target);
    if (!out.ok) return failed(out);
    return { ok: true, text: `${named(r)} ${out.source}이다. 뒤로 갈수록 새것이다.\n${asData(`${line(r.target)}\n\n${tail(out.text, READ_MAX)}`)}` };
  }

  // ---- open_view ----

  async #openFile(kind: "file" | "diff", said: string): Promise<ToolResult> {
    const path = normalize(said.startsWith("~/") ? join(this.#o.home, said.slice(2)) : said.trim());
    if (!isAbsolute(path)) return { ok: false, text: "절대 경로가 아니다. 어느 파일인지 Glob으로 찾거나 사용자에게 묻는다." };
    if (kind === "file" && !statSync(path, { throwIfNoEntry: false })?.isFile()) {
      return { ok: false, text: "그 경로에 파일이 없다. 열지 않았다." }; // 지운 파일의 diff는 볼 수 있어야 한다.
    }
    const s = await this.#snapshot();
    if (!s.ok) return failed(s);
    // 링크를 거쳐 작업 공간 밖의 파일이 열리지 않게 한다. 지운 파일은 남아 있는 폴더까지만 풀어 본다.
    const inside = (w: { path: string }): string | null => {
      const rel = relative(realest(w.path), realest(path));
      return rel === "" || rel.startsWith("..") || isAbsolute(rel) ? null : join(w.path, rel);
    };
    const place = isDangling(path) ? [] : s.worktrees.filter((w) => inside(w) !== null).sort((a, b) => b.path.length - a.path.length || Number(b.active) - Number(a.active));
    // 지금 화면에 보이는 작업 공간의 파일이면 거기에 연다. 아니면 그 파일을 담은 가장 가까운 작업 공간으로 간다.
    const at = place.find((w) => w.active) ?? place[0];
    if (!at) return { ok: false, text: "Orca에 등록된 작업 공간 밖의 파일이라 열 수 없다." };
    const r = await this.#orca.call(["file", kind === "file" ? "open" : "diff", inside(at)!, "--worktree", `id:${at.id}`, "--focus"], "change");
    if (!r.ok) return failed(r);
    return opened(kind === "file" ? "파일" : "바뀐 부분", `${oneLine(path, 200)}, 작업 공간 "${at.name}"`);
  }

  async #openPlace(kind: "terminal" | "workspace", said: string): Promise<ToolResult> {
    const s = await this.#snapshot();
    if (!s.ok) return failed(s);
    const pool = s.targets.filter((t) => (kind === "workspace") === (t.kind === "workspace"));
    const r = resolve(said, pool, false, this.#recent);
    if (!r.ok) return unresolved(r);
    this.#mention(r.target, s);
    const t = r.target;
    if (kind === "terminal" && t.terminal === undefined) return { ok: false, text: `${asData(t.name)}\n열려 있는 터미널이 없어서 보여 줄 수 없다.` };
    const args = kind === "terminal" ? ["terminal", "switch", "--terminal", t.terminal!] : ["worktree", "activate", "--worktree", `id:${t.id}`];
    const done = await this.#orca.call(args, "change");
    return done.ok ? opened(kind === "terminal" ? "터미널" : "작업 공간", t.name) : failed(done);
  }

  // ---- orca_read ----

  async #raw(args: string[]): Promise<ToolResult> {
    const r = await this.#orca.call(args, "read");
    return r.ok ? { ok: true, text: asData(JSON.stringify(r.result, null, 1), LIST_MAX) } : failed(r);
  }

  // ---- 공통 ----

  async #snapshot(): Promise<Snapshot | Failure> {
    const s = await this.#orca.snapshot();
    if (!s.ok) return s;
    for (const t of s.targets) {
      const w = t.kind === "live" ? this.#o.workers.find(t.terminal) : undefined;
      if (!w) continue;
      t.state += ", 이 앱이 띄운 워커";
      if (w.questions[0]) t.doing = `답을 기다리는 질문: ${oneLine(w.questions[0].text, 150)}`;
    }
    this.#rename(s);
    return s;
  }

  #mention(t: OrcaTarget, s: Snapshot): void {
    this.#recent.note(t.id);
    this.#rename(s);
  }

  #rename(s: Snapshot): void {
    const recent = this.#recent.ids();
    const rank = (t: OrcaTarget): number => (recent.includes(t.id) ? recent.indexOf(t.id) : recent.length);
    const named = s.targets.filter((t) => t.kind !== "terminal").sort((a, b) => rank(a) - rank(b)).map((t) => t.name);
    this.#aliases = [...new Set(named)].filter((n) => /\p{L}{2}/u.test(n) && n.length <= 24).slice(0, 12);
  }
}

// ---- Claude에게 줄 글 ----

function line(t: OrcaTarget): string {
  const parts = [
    `"${t.name}"`,
    t.kind === "terminal" ? "터미널" : t.kind === "workspace" ? "작업 공간" : "",
    t.state,
    t.kind !== "workspace" && t.place !== "" ? `작업 공간 "${t.place}"` : "",
    t.doing === undefined ? "" : `지금: ${t.doing}`,
  ].filter((p) => p !== "");
  return `${parts.join(", ")} (번호 ${t.id})`;
}

/** 어떻게 골랐는지 알려 주어, 잘못 골랐으면 사용자가 알아챌 수 있게 한다. */
function named(r: Extract<Resolution<OrcaTarget>, { ok: true }>): string {
  if (r.how === "similar") return "이름이 똑같은 것은 없고, 소리가 비슷한 것은 아래 하나뿐이다. 답할 때 그 이름을 먼저 말한다.";
  if (r.how === "recent" || r.how === "only") return "사용자가 이름을 말하지 않아 아래 것으로 보았다. 답할 때 그 이름을 먼저 말한다.";
  return "찾은 대상은 아래와 같다.";
}

function unresolved(r: Extract<Resolution<OrcaTarget>, { ok: false }>): ToolResult {
  const list = r.candidates.length > 0 ? `\n${asData(r.candidates.slice(0, 12).map((t) => `- ${line(t)}`).join("\n"))}` : "";
  const why = {
    many: "맞는 대상이 여럿이라 정하지 않았다. 스스로 고르지 말고 후보의 이름을 들어 어느 쪽인지 묻는다.",
    unsure: "이름이 똑같은 대상이 없다. 소리가 비슷한 후보가 맞는지 묻는다.",
    no_recent: "최근 10분 안에 말한 대상이 없다. 어느 것인지 묻는다.",
    finished: "맞는 것은 아래의 이미 끝난 워커뿐이라 실행하지 않았다. 끝났다고 말하고, 떠 있는 다른 워커인지 새로 띄울지 묻는다.",
    none: "그런 이름의 대상이 없다. 없다고 말하고, 있으면 떠 있는 것의 이름을 알려 준다.",
  }[r.why];
  return { ok: false, text: `${why}${list}` };
}

function opened(what: string, name: string): ToolResult {
  return { ok: true, opened: what, text: `${what} 하나를 화면에 열었다. 무엇을 열었는지 짧게 말한다.\n${asData(name)}` };
}

function failed(f: Failure): ToolResult {
  return { ok: false, text: `${f.why} 사용자에게 이 이유를 말로 알린다. 같은 도구를 되풀이해 부르지 않는다.` };
}

/** 출력은 끝이 새것이다. */
function tail(s: string, max: number): string {
  return s.length <= max ? s : `…(앞부분 ${s.length - max}자 줄임)…\n${s.slice(s.length - max)}`;
}
