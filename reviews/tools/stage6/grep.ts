// 음성 Claude의 읽기 규칙을 실제 claude의 Grep, Glob, Read로 본다(가짜 모델).
import { spawn } from "node:child_process"; import { mkdirSync, mkdtempSync, writeFileSync, realpathSync } from "node:fs"; import { join } from "node:path"; import { homedir, tmpdir } from "node:os";
import { FakeApi } from "./fake-api.ts"; import { secretRules } from "../src/policy/secrets.ts";
const root = realpathSync(mkdtempSync(join(tmpdir(), "ov-eval-grep-"))); mkdirSync(join(root, "cfg")); const w = join(root, "p"); mkdirSync(w);
for (const f of [".env", ".env~", ".Env.Local", "prod.tfvars", "auth.json", "ok.txt", "server.PEM"]) writeFileSync(join(w, f), `MARK_${f}\n`);
const G = (glob?: string) => ({ tool: "Grep", input: { pattern: "MARK", path: w, output_mode: "content", ...(glob ? { glob } : {}) } }) as never;
const api = new FakeApi([G(), G(".e*"), G("**/.en[v]"), G("*.{pem,PEM}"), { tool: "Glob", input: { pattern: "**/.e*", path: w } } as never]);
const c = spawn(join(homedir(), ".local/bin/claude"), ["-p", "시험", "--tools", "Read,Glob,Grep", "--setting-sources", "", "--permission-mode", "dontAsk", "--allowedTools", "Read,Glob,Grep", "--disallowedTools", ...secretRules(), "--no-session-persistence"], { cwd: w, env: { HOME: homedir(), PATH: "/opt/homebrew/bin:/usr/bin:/bin", CLAUDE_CONFIG_DIR: join(root, "cfg"), ANTHROPIC_API_KEY: "sk-fake", ANTHROPIC_BASE_URL: await api.start() }, stdio: ["ignore", "pipe", "pipe"] });
await new Promise((r) => c.on("exit", r)); api.stop(); for (const o of api.outcomes) console.log(JSON.stringify(o.call.input).slice(0, 120).replace(w, "."), "→", o.text.replaceAll(w, ".").replaceAll("\n", " | ").slice(0, 200));
