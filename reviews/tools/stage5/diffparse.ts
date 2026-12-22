// 분류기가 "실행"이라고 한 인자를 실제 orca CLI의 해석기도 같은 명령, 같은 플래그로 읽는지 본다. 명령은 실행하지 않는다.
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
const D = process.env.DAEMON!; const { classify } = await import(pathToFileURL(D + "/src/policy/classify.ts").href);
const r = createRequire("/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/cli/index.js");
const A = r("./arguments/args.js"), SP = r("./specs/index.js").COMMAND_SPECS, CS = r("./discovery/command-spec.js");
const paths = SP.flatMap((s: any) => CS.specPaths(s));
console.log("CLI 명령", SP.length, "경로", paths.length);
const cli = (argv: string[]) => { const p = A.normalizeCommandPositionals(SP, A.parseArgs(argv, paths, SP)); let err = ""; try { A.validateCommandAndFlags(SP, p); } catch (e: any) { err = e.message; } return { path: p.commandPath.join(" "), flags: p.flags as Map<string, unknown>, err, help: A.resolveHelpPath(p) }; };
// 1. 허용한 명령의 꼴이 CLI에서도 통하는가
const src = (await import("node:fs")).readFileSync(D + "/src/policy/classify.ts", "utf8");
const block = src.slice(src.indexOf("const ORCA:"), src.indexOf("/** 승인 대상으로 이미"));
const names = [...block.matchAll(/^  "?([a-z][a-z -]*?)"?: (?:read|\{)/gm)].map((m) => m[1]!);
const V: Record<string, string[]> = { "--limit": ["5", "9999"], "--since": ["7d"], "--worktree": ["path:/a b", "id:x::/y", "all"], "--repo": ["name:x"], "--state": ["done"], "--terminal": ["term_a"], "--cursor": ["abc=", "5"], "--run": ["run_1"], "--dispatch": ["ctx_1"], "--id": ["run_1", "abc"], "--task": ["task_1"], "--query": ["x y"] };
const FL = [...Object.keys(V), "--full", "--screen", "--focus", "--json"];
const allPaths = [...new Set(paths.map((p: string[]) => p.join(" ")))] as string[];
const words = [...new Set(paths.flat())] as string[];
const EV = ["rm", "remove", "run", "send", "all", "active", "help", "/etc/hosts", "/a b", "orca_session_id:1", "abc", "x y", "-h", "-", "—force", "－－force", "\u2010-x", "a\u200b", "=", "a=b", "--", "@/etc/passwd", "run_1", "term_a", "ctx_1", "5", ...words];
let seed = Number(process.env.SEED ?? 7); const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff); const pick = <T>(a: T[]): T => a[Math.floor(rnd() * a.length)]!;
console.log("허용 명령", names.length);
for (const n of names) if (!SP.some((s: any) => CS.specPaths(s).some((p: string[]) => p.join(" ") === n))) console.log("  CLI에 없는 명령:", n);
const N = Number(process.env.N ?? 400000); let run = 0; const bad = new Map<string, string>(), rejected = new Map<string, string>(), longer = new Set<string>();
for (let i = 0; i < N; i++) {
  const n = rnd() < 0.8 ? pick(names) : pick(allPaths); const argv = n.split(" "); const k = Math.floor(rnd() * 5);
  for (let j = 0; j < k; j++) { const x = rnd(); if (x < 0.6) { const f = pick(FL); argv.push(f); if (V[f] && rnd() < 0.93) argv.push(rnd() < 0.8 ? pick(V[f]!) : pick(EV)); } else argv.push(pick(EV)); }
  const d = classify("orca", argv); if (d.do !== "run") continue; run++;
  const c = cli(argv); const key = d.command.slice(5);
  if (c.path !== key || c.help) bad.set(`${key} → ${c.path}`, JSON.stringify(argv));
  else if (c.err) rejected.set(`${key}: ${c.err}`, JSON.stringify(argv));
  for (const a of argv) if (a.startsWith("--") && !c.flags.has(a.slice(2))) bad.set(`${key} 플래그 ${a}`, JSON.stringify(argv));
}
console.log("시도", N, "분류기가 실행이라 한 것", run); console.log("다르게 읽힌 것", bad.size); for (const [k, v] of [...bad].slice(0, 20)) console.log("  ", k, v);
console.log("CLI가 거절할 허용 명령", rejected.size); for (const [k, v] of [...rejected].slice(0, 20)) console.log("  ", k, v);
