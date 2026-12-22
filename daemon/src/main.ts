// 데몬의 시작점. 표준 입출력으로 앱과 NDJSON을 주고받는다. 표준 출력에는 메시지만, 기록은 표준 오류에 쓴다.
import { homedir, tmpdir } from "node:os";
import { resolve } from "node:path";
import { loadConfig } from "./config.ts";
import { Daemon } from "./daemon.ts";
import { sweepLeftovers } from "./leftovers.ts";
import { acquireLock } from "./lock.ts";
import { LineReader, encode, parseAppLine } from "./protocol.ts";
import type { DaemonMessage } from "./protocol.ts";

const log = (line: string): void => console.error(`${new Date().toISOString()} ${line}`);
const send = (msg: DaemonMessage): void => void process.stdout.write(encode(msg));
/** 마지막 메시지가 다 나간 뒤에 끝낸다. */
const exit = (code: number): void => void process.stdout.write("", () => process.exit(code));

const config = loadConfig({ log });
const unlock = acquireLock(config.dataDir);
if (unlock) {
  process.on("exit", unlock);
  sweepLeftovers({ dataDir: config.dataDir, tempDir: tmpdir(), now: Date.now(), log });
  run();
} else {
  const message = "orca-voice가 이미 실행 중입니다. 메뉴 막대를 확인해 주세요.";
  log(message);
  // 음성 Claude는 하나뿐이라(D3) 다른 데몬이 쓰는 동안에는 쓸 수 없다.
  send({ t: "error", code: "claude_unavailable", message, fatal: true });
  exit(1);
}

function run(): void {
  const daemon = new Daemon({
    config,
    home: homedir(),
    projectRoot: resolve(import.meta.dirname, "../.."),
    env: process.env,
    send,
    log,
    exit,
  });
  const reader = new LineReader();
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk: string) => {
    for (const line of reader.push(chunk)) {
      const p = parseAppLine(line);
      if (p.kind === "message") daemon.receive(p.msg);
      else log(p.kind === "unknown" ? `모르는 메시지를 무시합니다: ${p.t}` : `잘못된 메시지를 무시합니다: ${p.why}`);
    }
  });
  const quit = (): void => void daemon.shutdown(0);
  process.stdin.on("end", quit); // 앱이 끝났다.
  process.stdin.on("error", quit);
  process.stdout.on("error", quit);
  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, quit);
}
