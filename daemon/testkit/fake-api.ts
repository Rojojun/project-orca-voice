// 가짜 모델 서버. 실제 claude 실행 파일에 붙여, 정해 둔 도구 호출을 순서대로 시킨다.
// 권한 규칙, 훅, 샌드박스는 모두 진짜로 돌므로, 모델을 부르지 않고도 보호 설정이 막는지 볼 수 있다.
import { createServer } from "node:http";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";

export type Call = { tool: "Bash" | "Read" | "Write" | "Edit" | "Glob" | "Grep"; input: Record<string, unknown> };
/** 순서대로 할 일. 함수는 지금까지 받은 글을 보고 정한다(과제 번호 등). null은 할 말을 마치고 쉰다. */
export type Step = Call | ((seen: string) => Call) | null;
export type Outcome = { call: Call; isError: boolean; text: string };

type Block = { type: string; tool_use_id?: string; is_error?: boolean; content?: unknown };
type Request = { model: string; stream?: boolean; tools?: { name: string }[]; messages: { role: string; content: string | Block[] }[] };

export class FakeApi {
  #server: Server;
  #steps: Step[];
  #at = 0;
  #made: Call[] = [];
  outcomes: Outcome[] = [];
  /** 모델에게 보인 도구의 이름 */
  tools: string[] = [];
  /** 모델이 받은 글 전부. 지시문에 무엇이 들어갔는지 볼 때 쓴다. */
  seen = "";

  constructor(steps: Step[]) {
    this.#steps = steps;
    this.#server = createServer((req, res) => {
      let body = "";
      req.setEncoding("utf8").on("data", (s: string) => (body += s)).on("end", () => {
        if (!req.url?.startsWith("/v1/messages") || req.url.includes("count_tokens")) return void res.writeHead(404).end("{}");
        this.#answer(JSON.parse(body) as Request, (blocks, stop) => reply(res, blocks, stop));
      });
    });
  }

  async start(): Promise<string> {
    await new Promise<void>((r) => this.#server.listen(0, "127.0.0.1", r));
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }
  stop(): void {
    this.#server.closeAllConnections();
    this.#server.close();
  }

  #answer(q: Request, send: (blocks: object[], stop: string) => void): void {
    if (!q.tools?.some((t) => t.name === "Read")) return send([{ type: "text", text: "제목" }], "end_turn"); // 제목 짓기 같은 곁가지 요청
    this.tools = q.tools.map((t) => t.name);
    this.seen = JSON.stringify(q);
    const results = q.messages.flatMap((m) => (Array.isArray(m.content) ? m.content : [])).filter((b) => b.type === "tool_result");
    this.outcomes = results.map((b) => ({ call: this.#made[Number(b.tool_use_id!.replace("toolu_", ""))]!, isError: b.is_error === true, text: textOf(b.content) }));
    const step = this.#steps[this.#at++];
    const next = typeof step === "function" ? step(this.seen) : step;
    if (next) send([{ type: "tool_use", id: `toolu_${this.#made.push(next) - 1}`, name: next.tool, input: next.input }], "tool_use");
    else send([{ type: "text", text: "끝" }], "end_turn");
  }
}

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  return Array.isArray(content) ? content.map((c: { text?: string }) => c.text ?? "").join("\n") : "";
}

function reply(res: import("node:http").ServerResponse, blocks: object[], stop: string): void {
  res.writeHead(200, { "content-type": "text/event-stream" });
  const emit = (type: string, o: object): void => void res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...o })}\n\n`);
  emit("message_start", { message: { id: `msg_${Date.now()}`, type: "message", role: "assistant", model: "claude-opus-5-6", content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } });
  blocks.forEach((b, index) => {
    const { input, text, ...rest } = b as { input?: object; text?: string };
    emit("content_block_start", { index, content_block: { ...rest, ...(input ? { input: {} } : { text: "" }) } });
    emit("content_block_delta", { index, delta: input ? { type: "input_json_delta", partial_json: JSON.stringify(input) } : { type: "text_delta", text } });
    emit("content_block_stop", { index });
  });
  emit("message_delta", { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } });
  emit("message_stop", {});
  res.end();
}
