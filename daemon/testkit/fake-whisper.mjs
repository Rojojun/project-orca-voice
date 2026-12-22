#!/opt/homebrew/bin/node
// 가짜 whisper-server. -m으로 받은 JSON 파일이 동작을 정하고, 한 일을 그 옆의 .log에 JSON 줄로 적는다.
// { text, crash: 처음 몇 번의 요청에서 죽을지, hang: 답하지 않음, status, failStart }
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";

const arg = (name) => process.argv[process.argv.indexOf(name) + 1];
const file = arg("-m");
const log = (o) => appendFileSync(`${file}.log`, JSON.stringify(o) + "\n");
const plan = () => JSON.parse(readFileSync(file, "utf8"));
if (plan().failStart) {
  console.error("가짜 적재 실패");
  process.exit(3);
}
log({ start: process.pid, args: process.argv.slice(2) });
const root = arg("--request-path");
createServer(async (req, res) => {
  if (req.url === `${root}/health`) return res.end("{}");
  if (req.url !== `${root}/inference`) return res.writeHead(404).end();
  const form = await new Request("http://x", { method: "POST", headers: req.headers, body: req, duplex: "half" }).formData();
  const p = plan();
  const crashed = existsSync(`${file}.log`) ? readFileSync(`${file}.log`, "utf8").split('"crash"').length - 1 : 0;
  log({ request: process.pid, prompt: form.get("prompt"), bytes: form.get("file").size });
  res.on("close", () => res.writableEnded || log({ disconnected: process.pid }));
  if (crashed < (p.crash ?? 0)) {
    log({ crash: process.pid });
    process.exit(1);
  }
  if (p.hang) return;
  res.writeHead(p.status ?? 200).end(JSON.stringify({ text: p.text }));
}).listen(Number(arg("--port")), arg("--host"));
