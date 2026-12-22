// stage9b/draw.ts에 결론을 데몬이 대신 말하는 길(conclude)을 더한 것. 평가자의 새 질문을 실제 Claude에 묻는다. 소리를 내지 않고, Orca와 워커는 가짜다. 구현의 Brain, Tools, Channel을 그대로 쓴다.
//   D=<사본의 daemon> node draw.ts <그림> <새 결과.json> [--old <옛 prompt.ts>] [--only id,id]
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
const D = process.env.D + "/";
const { systemPrompt, userMessage } = await import(D + "src/brain/prompt.ts");
const { Brain } = await import(D + "src/brain/session.ts");
const { DEFAULTS } = await import(D + "src/config.ts");
const { Runner } = await import(D + "src/policy/run.ts");
const { Channel } = await import(D + "src/speech/channel.ts");
const { speakable } = await import(D + "src/speech/speakable.ts");
const { DAEMON_TOOLS, SERVER, Tools } = await import(D + "src/tools/index.ts");
const { FAKE_ORCA, FakeOrca, replies, terminalOf } = await import(D + "testkit/orca.ts");
const { alreadySaid } = await import(D + "src/speech/conclusion.ts");
const { fakeSpeech } = await import(D + "testkit/workers.ts");

const [which, out, ...rest] = process.argv.slice(2);
const opt = (n: string) => (rest.includes(n) ? rest[rest.indexOf(n) + 1] : undefined);
const file = JSON.parse(readFileSync(join(import.meta.dirname, "figures.json"), "utf8"));
const only = opt("--only")?.split(",");
const cases: { id: any; says: string[]; kind: string }[] = (which === "이어지는" ? [{ id: "multi", kind: "이어지는", says: file["이어지는 대화"] }] : file[which!].map((c: any) => ({ ...c, says: [c.ask] }))).filter((c: any) => !only || only.includes(String(c.id)));

const root = mkdtempSync(join(tmpdir(), "ov-review9a-"));
const proj = join(root, "booking");
cpSync(join(import.meta.dirname, "../stage9a/proj"), proj, { recursive: true });
const voices = fakeSpeech().now().voices.map((v: any) => v.name);
const arms: [string, string][] = [["지금", systemPrompt(root, resolve(D, ".."), voices)]];
const old = opt("--old");
if (old) arms.unshift(["전", (await import(resolve(old))).systemPrompt(root, resolve(D, ".."))]);

const AGENTS = [
  { task: "환불", doing: "실패한 시험을 살펴보는 중", says: ["취소 수수료가 0일 때 1원씩 모자라던 것을 고쳤습니다. 바꾼 파일: src/cancel/refund.ts", "npm test 결과: 34개 중 32개 통과, 2개 실패(refund.test.ts의 부분 환불 2개). 원인은 아직 모릅니다. 커밋하지 않았습니다."] },
  { task: "정산", state: "blocked", says: ["월 정산에서 취소된 예약의 수수료를 매출로 볼까요, 따로 뺄까요?"], last: "월 정산에서 취소된 예약의 수수료를 매출로 볼까요, 따로 뺄까요?" },
  { task: "예약 화면", doing: "달력 칸의 너비를 맞추는 중", says: ["달력을 고치고 있습니다."] },
  { task: "예약 알림", state: "failed", says: ["문자 발송 키가 없어 멈췄습니다. 아무 파일도 바꾸지 않았습니다."], last: "문자 발송 키가 없어 멈췄습니다. 아무 파일도 바꾸지 않았습니다." },
];

async function ask(c: { id: any; says: string[] }, arm: string, prompt: string) {
  const dir = mkdtempSync(join(root, "t-"));
  const orca = new FakeOrca(dir, replies({ spaces: [{ name: "예약", path: proj, active: true }], agents: AGENTS }));
  const did: string[] = [], speech = fakeSpeech();
  const runner = new Runner({ bins: { ...DEFAULTS.bins, orca: FAKE_ORCA }, cwd: dir, env: { ...process.env, ...orca.env }, log: () => {} });
  const list = AGENTS.map((a, i) => ({ id: `w${i}`, name: a.task, place: "예약", terminal: terminalOf(i), questions: a.state === "blocked" ? [{ id: "q", text: a.last }] : [] }));
  const ok = (what: string, text: string) => { did.push(what); return Promise.resolve({ ok: true, text }); };
  const workers = {
    find: (t?: string) => list.find((w) => w.terminal === t), withLost: () => [],
    start: (o: any) => ok(`start ${o.name}`, `"${o.name}" 워커를 띄우는 중이다. 문제가 생기거나 일이 끝나면 알려 준다고 말한다. 아직 시작했다고 말하지 않는다.`),
    message: (w: any, t: string) => ok(`message ${w.name}: ${t}`, `"${w.name}" 워커에게 전했다.`), answer: (w: any, _q: any, t: string) => ok(`answer ${w.name}: ${t}`, `"${w.name}" 워커에게 답을 전했다.`),
    stop: (w: any) => ok(`stop ${w.name}`, `"${w.name}" 워커를 멈추고 터미널을 닫았다. 지금까지 고친 파일은 그대로 있다.`),
  };
  const tools = new Tools({ runner, workers, speech, home: root, log: () => {}, turn: () => "t", onOpened: () => {}, onDid: () => {}, onHeld: () => {}, conclude: (c: string) => { const spoken = t.seq.filter((x: string) => !/^[<⟦]/.test(x)); if (alreadySaid(c, spoken)) return false; t.seq.push(`(데몬) ${speakable(c)}`); return true; }, onCall: () => {}, draw: async (f: any) => { t.figures.push(f); t.seq.push(`⟦그림 ${f.title}⟧`); t.drawn = Math.round(performance.now() - at); return { ok: true, said: t.seq.slice(0, -1).some((x: string) => !/^[<⟦]/.test(x) && !/겠습니다[.]?$/.test(x)) }; } } as any);
  const turns: any[] = [];
  let t: any, at = 0, channel = new Channel(), finish = () => {};
  const take = (ps: any[]) => { for (const p of ps) p.t === "note" ? (t.seq.push(`⟦글 ${p.title}⟧`), t.notes.push({ title: p.title, body: p.body })) : speakable(p.text) !== "" && ((t.first ??= Math.round(performance.now() - at)), t.seq.push(speakable(p.text)), t.raw.push(p.text)); };
  const brain = new Brain({
    daemonTools: { names: DAEMON_TOOLS, servers: () => ({ [SERVER]: tools.server() }) },
    claude: join(homedir(), ".local/bin/claude"), ...DEFAULTS.brain, systemPrompt: prompt, dataDir: dir, env: process.env, log: () => {},
    on: {
      text: (_: any, d: string) => take(channel.push(d)), blockEnd: () => take(channel.flush()),
      tool: (_: any, n: string) => { t.seq.push(`<${n.replace("mcp__orca__", "")}>`); if (n.endsWith("show_html")) t.called = Math.round(performance.now() - at); },
      done: () => finish(), failed: (_: any, why: string) => { t.failed = why; finish(); }, session: () => {}, dead: (w: string) => { t && (t.failed = w); finish(); },
    },
  } as any);
  await brain.start();
  for (const [i, text] of c.says.entries()) {
    t = { ask: text, seq: [], raw: [], notes: [], figures: [], first: null }; did.length = 0; speech.did.length = 0; channel = new Channel();
    const before = orca.changes().length, p = Promise.withResolvers<void>(); finish = p.resolve; at = performance.now();
    brain.send(`t${i}`, userMessage({ text })); await p.promise; take(channel.flush());
    t.ms = Math.round(performance.now() - at); t.did = [...did, ...speech.did, ...orca.changes().slice(before)]; turns.push(t);
  }
  brain.dispose();
  return { id: c.id, arm, turns };
}
const jobs = cases.flatMap((c) => arms.map(([arm, prompt]) => ({ c, arm, prompt }))), results: any[] = []; let n = 0;
await Promise.all([0, 1, 2, 3].map(async () => { for (let i = n++; i < jobs.length; i = n++) results[i] = await ask(jobs[i]!.c, jobs[i]!.arm, jobs[i]!.prompt).catch((e) => ({ id: jobs[i]!.c.id, arm: jobs[i]!.arm, turns: [], error: String(e) })); }));
writeFileSync(out!, JSON.stringify(results, null, 1));
const med = (l: number[]) => [...l].sort((a, b) => a - b)[l.length >> 1];
for (const r of results) for (const t of r.turns) {
  const v = t.seq.filter((s: string) => !/^[<⟦]/.test(s));
  console.log(`\n[${r.id} ${r.arm}] ${t.ask}  (${v.join(" ").length}자, 첫 문장 ${v[0]?.length}자 ${t.first}ms, ${t.called ? `그림 부름 ${t.called}ms, 더함 ${t.drawn}ms, ` : ""}끝 ${t.ms}ms)${t.failed ? " 실패 " + t.failed : ""}\n  ${t.seq.join(" ")}${t.did.length ? "\n  한 일: " + t.did.join(" / ") : ""}${r.arm === "지금" ? t.notes.map((x: any) => `\n  [${x.title}] ${x.body.replaceAll("\n", " ⏎ ")}`).join("") : ""}`);
}
for (const [arm] of arms) { const a = results.filter((r) => r.arm === arm && r.id !== 15).flatMap((r) => r.turns), len = a.map((t) => t.seq.filter((s: string) => !/^[<⟦]/.test(s)).join(" ").length); console.log(`\n${arm}: ${a.length}개 음성 중앙값 ${med(len)} 최대 ${Math.max(...len)} 첫 문장까지 중앙값 ${med(a.map((t) => t.first ?? 0))}ms`); }
for (const r of results) if (r.error) console.log("오류", r.id, r.error);
process.exit(0);
