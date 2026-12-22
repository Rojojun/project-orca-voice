// 설치된 앱의 Apple 인식기를 시험에 쓴다. 앱을 시험 방식(--stdio-test)으로 직접 실행하므로 소리, 마이크, 권한 창이 없다.
import { spawn } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { LineReader, encode, parseAppLine } from "../../src/protocol.ts";
import type { AppleSttReply, AppleSttRequest } from "../../src/stt/apple.ts";

const APP = join(homedir(), "Library/Application Support/orca-voice/OrcaVoice.app/Contents/MacOS/OrcaVoice");

export type TestApp = { send: (m: AppleSttRequest) => void; close: () => Promise<void> };

/** dir에는 앱의 기록이 남는다. */
export function startApp(dir: string, onReply: (m: AppleSttReply) => void): TestApp {
  if (!existsSync(APP)) throw new Error(`${APP}가 없습니다. scripts/build-app.sh를 먼저 실행하세요.`);
  const config = join(dir, "app-config.json");
  writeFileSync(config, JSON.stringify({ hotkey: "ctrl+shift+f19" })); // 시험하는 동안 실제 단축키를 차지하지 않는다.
  const child = spawn(APP, ["--stdio-test", "--data-dir", dir], {
    stdio: ["pipe", "pipe", "ignore"], env: { ...process.env, ORCA_VOICE_CONFIG: config },
  });
  const exited = new Promise<void>((r) => child.on("exit", () => r()));
  child.on("error", () => {});
  child.stdin.on("error", () => {});
  const lines = new LineReader();
  child.stdout.setEncoding("utf8").on("data", (s: string) => {
    for (const line of lines.push(s)) {
      const p = parseAppLine(line);
      if (p.kind === "message" && p.msg.t === "apple_stt") onReply(p.msg);
    }
  });
  return {
    send: (m) => void child.stdin.write(encode(m)),
    close: async () => {
      child.stdin.end();
      const timer = setTimeout(() => child.kill("SIGKILL"), 5_000);
      await exited;
      clearTimeout(timer);
    },
  };
}
