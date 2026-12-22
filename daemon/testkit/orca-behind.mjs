#!/opt/homebrew/bin/node
// 실제 Orca 앞에 서는 대리. 화면 탭을 뒤에서만 열고(--split과 --focus를 뺀다), 읽기와 우리 탭의 명령 말고는 아무것도 넘기지 않는다.
// ORCA_VOICE_FAKE_BEHIND: 넘긴 명령과 답을 적을 파일. 끝난 뒤 여기 적힌 탭만 닫는다.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";

const args = process.argv.slice(2);
const line = args.join(" ");
const READS = /^(?:worktree (?:ps|list|show|current)|agent (?:list|show|read)|terminal (?:list|show|read)|repo list|status|tab list|orchestration (?:worker-list|task-list|run-list))\b/;
if (!READS.test(line) && !/^(?:tab (?:create|switch|close)|eval) /.test(line)) {
  process.stdout.write(JSON.stringify({ ok: false, error: { code: "not_allowed", message: "시험에서는 바꾸는 명령을 넘기지 않는다" } }));
  process.exit(1);
}
// 탭을 바꾸는 명령은 사용자가 보는 화면을 건드릴 수 있어 넘기지 않고 된 것처럼 답한다.
if (line.startsWith("tab switch ")) {
  const out = JSON.stringify({ ok: true, result: { switched: 0, browserPageId: args[args.indexOf("--page") + 1] } });
  appendFileSync(process.env.ORCA_VOICE_FAKE_BEHIND, JSON.stringify({ from: Date.now(), to: Date.now(), args, out, held: true }) + "\n");
  process.stdout.write(out);
  process.exit(0);
}
const behind = args.filter((a, i) => a !== "--focus" && a !== "--split" && args[i - 1] !== "--split");
const from = Date.now();
let out = "";
try {
  out = execFileSync("/Applications/Orca.app/Contents/Resources/bin/orca", behind, { encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "ignore"] });
} catch (e) {
  out = e.stdout ?? "";
  process.exitCode = e.status ?? 1;
}
const keep = /^(?:tab|eval|worktree ps|agent list)/.test(line);
appendFileSync(process.env.ORCA_VOICE_FAKE_BEHIND, JSON.stringify({ from, to: Date.now(), args, out: keep ? out : "" }) + "\n");
process.stdout.write(out);
