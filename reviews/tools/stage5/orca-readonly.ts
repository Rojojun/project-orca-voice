// 실제 Orca에 읽기만 한다. 다른 세션의 내용은 출력하지 않고 수와 길이만 견준다.
import { execFileSync } from "node:child_process"; import { pathToFileURL } from "node:url"; import { mkdirSync } from "node:fs";
const D = pathToFileURL(process.env.DAEMON! + "/src/").href; const { Runner } = await import(D + "policy/run.ts"); const { Tools } = await import(D + "tools/index.ts");
const ORCA = "/Applications/Orca.app/Contents/Resources/bin/orca"; mkdirSync("cwd", { recursive: true });
const env = { HOME: process.env.HOME!, USER: process.env.USER!, PATH: "/usr/bin:/bin", LANG: "en_US.UTF-8" };
const o = (...a: string[]) => { try { return JSON.parse(execFileSync(ORCA, [...a, "--json"], { env, encoding: "utf8", maxBuffer: 1 << 26 })); } catch (e: any) { try { return JSON.parse(e.stdout); } catch { return { ok: false }; } } };
const inbox = () => JSON.stringify(o("orchestration", "inbox", "--limit", "50").result?.messages?.map((m: any) => [m.id, m.read, m.status, m.delivered_at, m.read_at]) ?? null);
const before = inbox();
const runner = new Runner({ bins: { orca: ORCA, git: "/x", gh: "/x", curl: "/x" }, cwd: process.cwd() + "/cwd", env: process.env, log: (l: string) => console.log("  기록:", l) });
const tools = new Tools({ runner, home: env.HOME, log: console.log, turn: () => null, onOpened: () => console.log("!! 열림"), onCall: () => {} });
const time = async (n: string, a: any) => { const s = performance.now(); const r = await tools.call(n, a); return { ...r, ms: Math.round(performance.now() - s) }; };
const l = await time("list_state", {}); const ps = o("worktree", "ps", "--limit", "100").result.worktrees.filter((w: any) => !w.isArchived);
const agents = ps.flatMap((w: any) => w.agents ?? []);
console.log("list_state", l.ok, l.ms + "ms", l.text.length + "자", l.text.split("\n")[0], "| 직접:", "작업 공간", ps.length, "에이전트", agents.length, "working", agents.filter((a: any) => a.state === "working").length, "| agent list:", o("agent", "list").result.agents.length);
console.log("  작업 공간 이름 모두 있음", ps.every((w: any) => l.text.includes(w.path)), "| 에이전트 주소 모두 있음", agents.filter((a: any) => a.address).every((a: any) => l.text.includes(a.address)));
for (const a of agents.slice(0, 3)) { const r = await time("read_agent", { target: a.address }); console.log("read_agent", r.ok, r.ms + "ms", r.text.length + "자", r.text.split("\n")[0].slice(0, 90)); }
const fin = l.text.match(/ctx_\w+/)?.[0]; if (fin) { const r = await time("read_agent", { target: fin }); console.log("끝난 워커 read_agent", r.ok, r.ms + "ms", r.text.length + "자", r.text.split("\n")[0].slice(0, 90)); }
const W = "id:" + ps[0].worktreeId; const raw: string[][] = [["status"], ["repo", "list"], ["worktree", "list", "--limit", "5"], ["worktree", "ps", "--since", "7d"], ["search", "orca", "--limit", "3"], ["search", "orca", "--since", "7d"], ["search", "orca", "--since", "2026-12-20T00:00:00Z"], ["ports", "--worktree", W], ["agent", "installed"], ["orchestration", "run-list", "--limit", "3"], ["orchestration", "inbox", "--limit", "3"], ["automations", "list"], ["workspace", "cleanup", "report"], ["project", "list"], ["tab", "list", "--worktree", "all"], ["orchestration", "worker-list", "--limit", "200"], ["terminal", "list", "--limit", "5"], ["reference", "list", "--worktree", W]];
for (const a of raw) { const r = await time("orca_read", { args: a }); console.log("orca_read", r.ok ? "됨" : "안 됨", r.ms + "ms", r.text.length + "자", a.map((x) => (x.startsWith("id:") ? "id:…" : x)).join(" "), r.ok ? "" : "→ " + r.text.slice(0, 170)); }
console.log("메시지함 그대로", before !== "null" && before === inbox());
