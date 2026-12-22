#!/opt/homebrew/bin/node
// 실제 Orca 앞에 서는 대리(whole-real.ts용). 상태는 실제 것을 보여 주고, 바꾸는 명령은 이 시험이 만든 것에만 넘긴다.
// - 시험용 폴더를 Orca에 등록하지 않고 작업 공간 하나처럼 더해 보인다. 터미널은 거기에만 열 수 있다.
// - 탭은 뒤에서만 연다(--focus와 --split을 뺀다). 사용자의 화면을 바꾸는 명령은 넘기지 않는다.
// ORCA_VOICE_PROXY_PLACE: 시험용 폴더, ORCA_VOICE_PROXY_HOST: 실제로 터미널을 열 작업 공간의 id
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync } from "node:fs";

const { ORCA_VOICE_PROXY_PLACE: place, ORCA_VOICE_PROXY_HOST: host } = process.env;
const ID = `test::${place}`;
const mineFile = `${place}.mine`; // 만든 터미널, 탭, 디스패치
const mine = existsSync(mineFile) ? readFileSync(mineFile, "utf8").split("\n").filter(Boolean) : [];
const args = process.argv.slice(2);
const line = args.join(" ");
const log = (how) => appendFileSync(`${place}.orca.log`, `${how} ${line}\n`);
const refuse = (message) => {
  log("막음");
  process.stdout.write(JSON.stringify({ ok: false, error: { code: "not_allowed", message } }));
  process.exit(1);
};

const READS = /^(?:worktree (?:ps|list|show|current)|agent (?:list|show|read)|terminal (?:list|show|read|wait)|repo list|status|tab list|orchestration (?:worker-list|worker-read|task-list|run-list))\b/;
const value = (flag) => args[args.indexOf(flag) + 1];
if (!READS.test(line)) {
  const targets = args.flatMap((a) => a.match(/\b(?:term|ctx)_[\w-]+/g) ?? []);
  if (targets.some((t) => !mine.includes(t))) refuse("시험이 만들지 않은 대상이다");
  if (/^terminal create /.test(line)) {
    if (value("--worktree") !== `id:${ID}`) refuse("시험용 폴더가 아니다");
  } else if (/^(?:tab close|eval) /.test(line)) {
    if (!mine.includes(value("--page"))) refuse("시험이 연 탭이 아니다");
  } else if (/^tab switch /.test(line)) {
    log("보류");
    process.stdout.write(JSON.stringify({ ok: true, result: { switched: 0, browserPageId: value("--page") } }));
    process.exit(0);
  } else if (!/^(?:tab create |terminal close |orchestration (?:run-create|worker-start|worker-stop|send|reply|check) )/.test(line)) refuse("시험에서는 넘기지 않는 명령이다");
}
log("넘김");
const real = args.map((a) => (a === `id:${ID}` ? `id:${host}` : a)).filter((a, i, all) => a !== "--focus" && a !== "--split" && all[i - 1] !== "--split");
let out = "";
try {
  out = execFileSync("/Applications/Orca.app/Contents/Resources/bin/orca", real, { encoding: "utf8", maxBuffer: 1 << 26, stdio: ["ignore", "pipe", "ignore"] });
} catch (e) {
  out = e.stdout ?? "";
  process.exitCode = e.status ?? 1;
}
const v = JSON.parse(out);
const keep = (id) => id && !mine.includes(id) && appendFileSync(mineFile, id + "\n");
if (v.ok) {
  if (line.startsWith("terminal create")) keep(v.result.terminal.handle);
  if (line.startsWith("tab create")) keep(v.result.browserPageId);
  if (line.startsWith("orchestration worker-start")) for (const id of new Set(out.match(/\bctx_[\w-]+/g) ?? [])) keep(id);
  const ours = (h) => mine.includes(h);
  if (line.startsWith("worktree ps")) {
    const at = v.result.worktrees.find((w) => w.worktreeId === host);
    const agents = at?.agents ?? [];
    if (at) at.agents = agents.filter((a) => !ours(a.address));
    v.result.worktrees.push({ ...at, worktreeId: ID, path: place, displayName: "시험 가게", isActive: false, agents: agents.filter((a) => ours(a.address)) });
  }
  if (line.startsWith("terminal list")) for (const t of v.result.terminals) if (ours(t.handle)) t.worktreeId = ID;
}
process.stdout.write(JSON.stringify(v));
