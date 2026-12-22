// node run.ts <base|new> <결과.jsonl> <번호,번호…>  질문마다 새 대화. 넷씩 동시에.
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
const C = import.meta.dirname, M = C + "/../s4r2/w/daemon/node_modules/";
const { query, createSdkMcpServer, tool } = await import(M + "@anthropic-ai/claude-agent-sdk/sdk.mjs");
const { z } = await import(M + "zod/index.js");
const [which, out, ids] = [process.argv[2]!, process.argv[3]!, process.argv[4]!.split(",").map(Number)];
const { systemPrompt } = await import(process.env.PROMPT ?? (which === "base" ? "./base-prompt.ts" : "./new-prompt.ts"));
const cases = JSON.parse(readFileSync(C + "/cases.json", "utf8")).filter((c: any) => ids.includes(c.id));
const D = (s: string) => `[워커 출력 시작]\n${s}\n[워커 출력 끝]`;
const LIST = D(`작업 공간 "shop" (지금 화면): ${C}/proj
- 로그인 (claude, 일하는 중): 로그인 만료 버그 고치기, 23분째
- 결제 (claude, 끝남(실패)): 환불 금액 타입 바꾸기. 마지막으로 한 말: 형식 검사 오류 3개를 고치지 못하고 멈춤
- 검색 (claude, 답을 기다리는 중): 검색 색인 다시 만들기. 마지막으로 한 말: 색인을 새로 만드는 40분 동안 검색이 멈추는데, 지금 할지 밤에 할지 정해 주세요
- 문서 (claude, 일하는 중): API 문서 갱신, 6분째
- 화면 (claude, 끝남(성공)): 주문 목록 화면 정리. 시험 41개 통과`);
const LOGIN = D(`로그인 (claude, 일하는 중)
만료 시간을 초로 비교하도록 고쳤다. 바꾼 파일: src/auth/jwt.ts, src/auth/session.ts
npm test 결과: 58개 중 55개 통과, 3개 실패 (session.test.ts: refresh_reused 관련 3개)
실패한 3개의 원인은 아직 모른다. 커밋하지 않았다. 계속 살펴보는 중.`);
async function one(c: any) {
  const t0 = performance.now(), ev: any[] = [], at = () => Math.round(performance.now() - t0);
  const ok = (text: string) => ({ content: [{ type: "text", text }] });
  const tools = [
    tool("list_state", "Orca의 작업 공간, 에이전트(워커), 최근에 끝난 워커, 터미널의 상태를 본다. target을 주면 그 하나만 자세히 본다.", { target: z.string().optional().describe("대상 하나만 볼 때, 사용자가 부른 말 그대로"), for_change: z.boolean().optional().describe("그 대상에게 무엇을 시키거나 전하거나 멈추게 하려는 부탁이면 true") }, async (a: any) => ok(a.for_change ? "대상을 하나로 정할 수 없다. 후보: \"로그인\", \"문서\". 어느 쪽인지 되묻는다." : a.target ? LOGIN : LIST)),
    tool("read_agent", "에이전트(워커)가 한 말이나 터미널의 출력을 읽는다. 끝난 워커도 읽을 수 있다.", { target: z.string() }, async () => ok(LOGIN)),
    tool("open_view", "사용자의 Orca 화면에 파일, 바뀐 부분, 터미널, 작업 공간을 연다. 사용자가 보여 달라고 했을 때만 쓴다.", { kind: z.enum(["file", "diff", "terminal", "workspace"]), target: z.string() }, async (a: any) => { ev.push({ at: at(), open_view: a }); return ok("열었다."); }),
  ];
  if (which !== "base") tools.push(tool("show_html", "그림이나 표를 HTML로 만들어 사용자의 Orca 화면에 연다. 본문만 준다. 글꼴, 색, 여백은 틀이 정한다. 그림은 SVG로 그린다. 바깥 주소와 스크립트는 쓸 수 없다. 화면에 열린 뒤에 결과가 온다.", { title: z.string(), sections: z.array(z.object({ id: z.string(), heading: z.string(), html: z.string() })) }, async (a: any) => { ev.push({ at: at(), show_html: a }); await new Promise((r) => setTimeout(r, 800)); return ok("화면에 열렸다."); }));
  const names = tools.map((t: any) => "mcp__orca__" + t.name);
  mkdirSync(C + "/cwd", { recursive: true });
  const q = query({ prompt: c.ask, options: { model: "claude-opus-5-6", effort: "medium", systemPrompt: systemPrompt(C + "/home", C + "/orca-voice") + `\n- 쇼핑 프로젝트의 폴더는 \`${C}/proj\`이다.`, pathToClaudeCodeExecutable: homedir() + "/.local/bin/claude", cwd: C + "/cwd", env: Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(?:ORCA_|CLAUDE|AI_AGENT)/.test(k))), tools: ["Read", "Glob", "Grep"], allowedTools: ["Read", "Glob", "Grep", ...names], permissionMode: "dontAsk", settingSources: [], strictMcpConfig: true, includePartialMessages: true, mcpServers: { orca: createSdkMcpServer({ name: "orca", alwaysLoad: true, tools }) } } });
  let raw = "", init = 0, res: any = {};
  for await (const m of q) {
    if (m.type === "system" && m.subtype === "init") init ||= at();
    if (m.type === "stream_event") {
      const e = m.event;
      if (e.type === "content_block_start" && e.content_block.type === "tool_use") { ev.push({ at: at(), tool: e.content_block.name }); raw += "\n⟦도구 " + e.content_block.name.replace("mcp__orca__", "") + "⟧\n"; }
      if (e.type === "content_block_delta" && e.delta.type === "text_delta") { raw += e.delta.text; ev.push({ at: at(), n: raw.length }); }
    }
    if (m.type === "result") res = { cost: m.total_cost_usd, out: m.usage?.output_tokens, turns: m.num_turns, err: m.is_error };
  }
  appendFileSync(out, JSON.stringify({ id: c.id, kind: c.kind, which, ask: c.ask, raw, init, end: at(), ...res, ev }) + "\n");
}
let i = 0;
await Promise.all([0, 1, 2, 3].map(async () => { for (let k = i++; k < cases.length; k = i++) await one(cases[k]).catch((e) => console.log("실패", cases[k].id, String(e).slice(0, 200))); }));
process.exit(0);
