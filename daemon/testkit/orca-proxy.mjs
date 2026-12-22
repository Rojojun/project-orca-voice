#!/opt/homebrew/bin/node
// 실제 Orca 앞에 서는 대리. 시험용 폴더를 Orca에 등록하지 않고 작업 공간인 것처럼 보이게 하고, 사용자의 작업 공간과 세션은 숨긴다.
// ORCA_VOICE_PROXY_PLACE: 시험용 폴더, ORCA_VOICE_PROXY_HOST: 실제로 터미널을 열 작업 공간의 id. 그 밖의 명령은 그대로 넘긴다.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const { ORCA_VOICE_PROXY_PLACE: place, ORCA_VOICE_PROXY_HOST: host } = process.env;
const mine = `${place}.terminals`;
const ID = `test::${place}`;
const args = process.argv.slice(2).map((a) => (a === `id:${ID}` ? `id:${host}` : a));
let out = "";
try {
  out = execFileSync("/Applications/Orca.app/Contents/Resources/bin/orca", args, { encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "ignore"] });
} catch (e) {
  out = e.stdout ?? "";
  process.exitCode = e.status ?? 1;
}
const line = args.join(" ");
appendFileSync(`${place}.orca.log`, line + "\n");
const v = JSON.parse(out);
const known = () => (existsSync(mine) ? readFileSync(mine, "utf8").split("\n") : []);
if (line.startsWith("terminal create") && v.ok) appendFileSync(mine, v.result.terminal.handle + "\n");
if (line.startsWith("worktree ps") && v.ok) {
  const at = v.result.worktrees.find((w) => w.worktreeId === host);
  v.result.worktrees = [{ ...at, worktreeId: ID, path: place, displayName: "시험 가게", isActive: true, agents: (at?.agents ?? []).filter((a) => known().includes(a.address)) }];
}
if (line.startsWith("agent list") && v.ok) v.result.agents = [];
if (line.startsWith("terminal list") && v.ok) v.result.terminals = v.result.terminals.filter((t) => known().includes(t.handle)).map((t) => ({ ...t, worktreeId: ID }));
if (line.startsWith("orchestration worker-list") && v.ok) v.result.workers = v.result.workers.filter((w) => known().includes(w.agentTerminalHandle));
process.stdout.write(JSON.stringify(v));
