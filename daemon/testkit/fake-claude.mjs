#!/opt/homebrew/bin/node
// 가짜 claude. Agent SDK와 stream-json으로 말한다. 받은 메시지의 낱말이 동작을 정하고, 한 일을 FAKE_CLAUDE_LOG에 적는다.
// "도구호출 <이름> <JSON>"은 데몬 도구를 실제로 부르고, 결과를 기록에 적은 뒤 성공했는지를 말한다.
// 그 앞에 "앞말 <JSON 문자열>"이 있으면 도구를 부르기 전에 그 글을 말한다.
// "훅확인 <이름> <JSON>"은 데몬이 맡긴 그 이름의 훅을 모두 부르고, 돌려받은 것을 기록에 적는다.
// "그대로 <JSON 문자열>"은 그 글을 답으로 낸다. "그대로멈춤"이면 글 블록을 끝내지 않고 멈춰 있는다.
// "지연 <a> <b>"는 a(ms) 뒤에 글자를 내기 시작해 b에 문장을 끝낸다.
// FAKE_HAIKU: {"ms":걸리는 시간,"say":[문장…]}. 스몰톡을 차례로 하나씩 답한다.
// FAKE_CLAUDE_LAG: 중단된 턴의 결과를 이만큼(ms) 늦게 보낸다. 바쁜 컴퓨터를 흉내 낸다.
// FAKE_CLAUDE_TOOLS: 알려 줄 도구 목록(기본은 --tools 그대로). FAKE_CLAUDE_BROKEN: 시작하자마자 죽는다.
import { appendFileSync } from "node:fs";
import { setTimeout as sleep } from "node:timers/promises";

// 맞장구를 맡는 haiku도 이 파일로 뜬다. 한 일을 따로 적고, 판단은 think, 스몰톡은 하지 않는다고 답한다.
const isHaiku = process.argv.some((a) => a.includes("haiku"));
const log = (o) => appendFileSync(process.env.FAKE_CLAUDE_LOG + (isHaiku ? ".haiku" : ""), JSON.stringify(o) + "\n");
const out = (o) => process.stdout.write(JSON.stringify({ uuid: crypto.randomUUID(), session_id: session, ...o }) + "\n");
const option = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
  ?? (process.argv.includes(`--${name}`) ? process.argv[process.argv.indexOf(`--${name}`) + 1] : undefined);

const resume = option("resume");
const session = resume ?? "session-1";
// 값은 적지 않는다. 시험 환경의 비밀이 파일에 남지 않게 한다.
log({ start: process.pid, args: process.argv.slice(2), env: Object.keys(process.env) });
if (process.env.FAKE_CLAUDE_BROKEN) process.exit(1);
if (resume === "missing") {
  console.error("No conversation found with session ID: missing");
  out({ type: "result", subtype: "error_during_execution", is_error: true, errors: ["No conversation found with session ID: missing"] });
  process.exit(1);
}

const queue = [];
let turn = null;
let deaf = 0; // 이만큼의 중단 요청을 못 들은 척한다.

let rest = "";
process.stdin.setEncoding("utf8").on("data", (s) => {
  const lines = (rest + s).split("\n");
  rest = lines.pop();
  for (const l of lines.filter(Boolean)) receive(JSON.parse(l));
});
process.stdin.on("end", () => process.exit(0));

/** 데몬 도구 서버(SDK가 이 프로세스의 표준 입출력으로 잇는다)에 MCP 메시지를 보내고 답을 기다린다. */
const waiting = new Map();
function mcp(method, params) {
  const id = crypto.randomUUID();
  const message = { jsonrpc: "2.0", id: waiting.size + 1, method, params };
  process.stdout.write(JSON.stringify({ type: "control_request", request_id: id, request: { subtype: "mcp_message", server_name: "orca", message } }) + "\n");
  return new Promise((resolve) => waiting.set(id, resolve));
}
let daemonTools = null;
let hooks = {};
function hook(callback_id, input) {
  const id = crypto.randomUUID();
  process.stdout.write(JSON.stringify({ type: "control_request", request_id: id, request: { subtype: "hook_callback", callback_id, input } }) + "\n");
  return new Promise((resolve) => waiting.set(id, resolve));
}

function receive(m) {
  if (m.type === "control_response") {
    const r = m.response.response;
    waiting.get(m.response.request_id)?.(r?.mcp_response ? r.mcp_response.result : m.response.subtype === "success" && !("mcp_response" in (r ?? {})) ? r : { error: m.response });
    return;
  }
  if (m.type === "control_request") {
    if (m.request.subtype === "interrupt") {
      log({ interrupt: turn?.text ?? null });
      if (deaf > 0) deaf--;
      else turn?.abort.abort();
    }
    if (m.request.subtype === "initialize") {
      hooks = m.request.hooks ?? {};
      log({ systemPrompt: m.request.systemPrompt, hooks: m.request.hooks });
      if (m.request.sdkMcpServers?.includes("orca")) daemonTools = mcp("tools/list", {}).then((r) => r.tools);
    }
    const response = { subtype: "success", request_id: m.request_id, response: { commands: [], agents: [], models: [], account: {} } };
    process.stdout.write(JSON.stringify({ type: "control_response", response }) + "\n");
  } else if (m.type === "user") {
    log({ user: m.message.content });
    queue.push(m.message.content);
    if (!turn) void work();
  }
}

async function work() {
  while (queue.length > 0) {
    const text = queue.shift();
    turn = { text, abort: new AbortController() };
    const own = (process.env.FAKE_CLAUDE_TOOLS ?? option("tools")).split(",");
    const tools = [...own, ...((await daemonTools) ?? []).map((t) => `mcp__orca__${t.name}`)];
    out({ type: "system", subtype: "init", model: option("model"), tools });
    try {
      await answer(text, turn.abort.signal);
    } catch {
      await sleep(Number(process.env.FAKE_CLAUDE_LAG ?? 0));
      log({ stopped: text });
      out({ type: "result", subtype: "error_during_execution", is_error: true, errors: [] });
    }
    turn = null;
  }
}

const event = (e) => out({ type: "stream_event", parent_tool_use_id: null, event: e });
async function block(text, signal, gap = 1, hang = 0) {
  event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
  for (const part of text.match(/.{1,5}/gsu)) {
    event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: part } });
    await sleep(gap, undefined, { signal });
  }
  if (hang) await sleep(hang, undefined, { signal });
  event({ type: "content_block_stop", index: 0 });
}
const done = (result = "") => out({ type: "result", subtype: "success", is_error: false, result, stop_reason: "end_turn" });

let talks = 0;
async function answer(text, signal) {
  if (isHaiku && process.env.FAKE_HAIKU && !text.includes('"cue"')) {
    const { ms, say } = JSON.parse(process.env.FAKE_HAIKU);
    await sleep(ms, undefined, { signal });
    return done(JSON.stringify({ say: say[talks++ % say.length] }));
  }
  if (isHaiku) return done(text.includes('"cue"') ? '{"cue":"think"}' : '{"say":null}');
  if (text.includes("죽어")) {
    await block("말하다가 ", signal);
    process.exit(1);
  }
  if (text.includes("한도")) {
    out({ type: "assistant", parent_tool_use_id: null, error: "rate_limit", message: { role: "assistant", content: [] } });
    out({ type: "result", subtype: "success", is_error: true, result: "limit" });
    return;
  }
  if (text.includes("오프라인")) {
    for (let attempt = 1; ; attempt++) {
      out({ type: "system", subtype: "api_retry", attempt, max_retries: 10, retry_delay_ms: 10, error_status: null, error: "unknown" });
      await sleep(10, undefined, { signal });
    }
  }
  const raw = /그대로(멈춤)? (".*")/s.exec(text);
  if (raw) {
    await block(JSON.parse(raw[2]), signal, 1, raw[1] ? 60_000 : 0);
    return done();
  }
  const late = /지연 (\d+) (\d+)/.exec(text);
  if (late) {
    const [from, to] = [Number(late[1]), Number(late[2])];
    await sleep(from, undefined, { signal });
    event({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } });
    event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "여기까지 " } });
    await sleep(to - from, undefined, { signal });
    event({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "살펴본 답입니다. " } });
    event({ type: "content_block_stop", index: 0 });
    return done();
  }
  if (text.includes("조용")) return done("");
  if (text.includes("통째로")) return done("한 번에 온 답이에요.");
  if (text.includes("고집")) deaf = 1;
  if (text.includes("먹통")) deaf = 1000;
  if (/멈춰 있어|고집|먹통/.test(text)) await sleep(60_000, undefined, { signal });
  const asked = /훅확인 (\w+) (\{.*\})/.exec(text);
  if (asked) {
    const input = { hook_event_name: asked[1], session_id: session, transcript_path: "/x", cwd: process.cwd(), ...JSON.parse(asked[2]) };
    const ids = (hooks[asked[1]] ?? []).filter((h) => new RegExp(`^(?:${h.matcher})$`).test(input.tool_name)).flatMap((h) => h.hookCallbackIds);
    log({ hook: await Promise.all(ids.map((id) => hook(id, input))) });
    await block("훅을 불렀어요.", signal);
    return done();
  }
  const call = /도구호출 (\w+) (\{.*\})/.exec(text);
  if (call) {
    const first = /앞말 ("(?:[^"\\]|\\.)*")/.exec(text);
    if (first) await block(JSON.parse(first[1]), signal);
    event({ type: "content_block_start", index: 0, content_block: { type: "tool_use", id: "x", name: `mcp__orca__${call[1]}`, input: {} } });
    event({ type: "content_block_stop", index: 0 });
    const stopped = new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    stopped.catch(() => {});
    const r = await Promise.race([mcp("tools/call", { name: call[1], arguments: JSON.parse(call[2]) }), stopped]);
    log({ tool: call[1], isError: r.isError ?? false, text: r.content?.map((c) => c.text).join("") ?? JSON.stringify(r) });
    await block(r.isError || r.error ? "도구가 실패했어요." : "도구로 확인했어요.", signal);
    return done();
  }
  if (text.includes("도구")) {
    await block("파일을 볼게요.", signal);
    event({ type: "content_block_start", index: 1, content_block: { type: "tool_use", id: "x", name: "Read", input: {} } });
    event({ type: "content_block_stop", index: 1 });
    await sleep(20, undefined, { signal });
    await block("다 봤어요.", signal);
    return done();
  }
  if (text.includes("길게")) {
    await block(Array.from({ length: 20 }, (_, i) => `${i + 1}번째 긴 문장이에요. `).join(""), signal, 5);
    return done();
  }
  await block(`답이에요: ${text.split("\n")[0]}.`, signal);
  done();
}
