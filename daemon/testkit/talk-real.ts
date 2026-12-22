// 실제 Claude에 말을 걸어 음성의 길이, 첫 문장까지의 시간, 쓴 도구, 화면을 잰다. 소리는 내지 않는다.
//   node testkit/talk-real.ts <questions|manners|figures|all> [--old <옛 prompt.ts>] [--efforts low,medium] [--only id,id] [--repeat 번] [--out 파일.json]
// --efforts를 주면 같은 프롬프트로 두뇌의 effort만 바꾸어 번갈아 묻는다.
// --old를 주면 옛 프롬프트와 지금 프롬프트에 번갈아 물어 시간이 같은 조건에서 재지게 한다.
// Orca는 가짜이고, 파일은 시험용 shop 폴더를 실제로 읽는다. 한 번에 넷씩 묻는다.
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { systemPrompt, userMessage } from "../src/brain/prompt.ts";
import { Brain } from "../src/brain/session.ts";
import { DEFAULTS } from "../src/config.ts";
import { Runner } from "../src/policy/run.ts";
import { Channel } from "../src/speech/channel.ts";
import type { Figure } from "../src/visual/figure.ts";
import type { Piece } from "../src/speech/channel.ts";
import { speakable } from "../src/speech/speakable.ts";
import { DAEMON_TOOLS, SERVER, Tools } from "../src/tools/index.ts";
import type { Said, Worker, Workers } from "../src/worker/index.ts";
import { FAKE_ORCA, FakeOrca, replies, terminalOf } from "./orca.ts";
import { FIGURES, MANNERS, QUESTIONS } from "./talk-cases.ts";
import type { TalkCase } from "./talk-cases.ts";
import { fakeSpeech } from "./workers.ts";

const args = process.argv.slice(2);
const option = (name: string): string | undefined => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const only = option("--only")?.split(",");
const cases = ({ questions: QUESTIONS, manners: MANNERS, figures: FIGURES, all: [...QUESTIONS, ...MANNERS, ...FIGURES] }[args[0]!] ?? MANNERS).filter((c) => !only || only.includes(c.id));
const old = option("--old");
const root = mkdtempSync(join(tmpdir(), "orca-voice-talk-"));
const project = resolve(import.meta.dirname, "../..");
const VOICES = fakeSpeech().now().voices.map((v) => v.name);
const PROMPTS: [string, string][] = [["지금", systemPrompt(root, project, VOICES)]];
if (old) PROMPTS.unshift(["전", ((await import(resolve(old))) as { systemPrompt: (h: string, p: string, v: string[]) => string }).systemPrompt(root, project, VOICES)]);

type Effort = typeof DEFAULTS.brain.effort;
const EFFORTS = option("--efforts")?.split(",") as Effort[] | undefined;
if (EFFORTS) PROMPTS.splice(0, PROMPTS.length, ...EFFORTS.map((e): [string, string] => [e, systemPrompt(root, project, VOICES)]));

// ---- 읽힐 파일 ----

const shop = join(root, "shop");
const put = (path: string, text: string): void => {
  mkdirSync(join(shop, path, ".."), { recursive: true });
  writeFileSync(join(shop, path), text);
};
put("build.log", `> Task :compileJava FAILED
src/main/java/shop/OrderService.java:42: error: cannot find symbol
    int off = couponService.calculateDiscount(order);
  symbol:   method calculateDiscount(Order)
  location: variable couponService of type CouponService
1 error
> Task :test SKIPPED
> Task :integrationTest SKIPPED
BUILD FAILED in 14s
`);
put("src/main/java/shop/DiscountPolicy.java", "package shop;\n\nclass DiscountPolicy {\n  /** 등급과 쿠폰으로 할인액을 정한다. */\n  int discount(Order order) {\n    return order.total() * order.grade().percent() / 100;\n  }\n}\n");
put("src/main/java/shop/OrderService.java", "package shop;\n\nclass OrderService {\n  private final DiscountPolicy policy = new DiscountPolicy();\n  int pay(Order order) { return order.total() - policy.discount(order); }\n}\n");
put("config/application.yml", "server:\n  port: 8080\n  servlet:\n    session:\n      timeout: 30m\nspring:\n  datasource:\n    url: jdbc:postgresql://localhost/shop\n");
put("deploys.csv", "date,version,p95_ms,errors\n2026-12-15,1.8.0,210,3\n2026-12-16,1.8.1,215,2\n2026-12-18,1.9.0,340,4\n2026-12-20,1.9.1,395,9\n2026-12-22,1.9.2,460,11\n");
put("test-results.txt", "총 128개\n통과 121개\n실패 2개: PaymentTest.refundTwice, CouponTest.expired\n건너뜀 5개: 결제 대행사에 연결할 수 없어 PaymentGatewayTest가 돌지 않음\n시간 48초\n");

// ---- 묻기 ----

type Turn = { voice: string[]; notes: { title: string; body: string }[]; figures: Figure[]; tools: string[]; firstMs: number | null; answerMs: number | null; doneMs: number; failed?: string };
export type Result = { id: string; arm: string; turns: Turn[] };

const AGENTS = [
  { task: "로그인 버그", doing: "세션 쿠키를 고치는 중" }, { task: "결제 오류", state: "blocked", says: ["계좌이체도 지원해야 하나요, 카드만 지원하면 되나요?"], last: "계좌이체도 지원해야 하나요, 카드만 지원하면 되나요?" },
  { task: "글 목록", doing: "페이지 나누기를 만드는 중" }, { task: "검색 고치기", doing: "시험을 돌리는 중" }, { task: "이미지 최적화", state: "done", last: "사진을 모두 바꿨습니다." },
];

async function ask(c: TalkCase, arm: string, prompt: string): Promise<Result> {
  const dir = mkdtempSync(join(root, `${c.id}-`));
  const orca = new FakeOrca(dir, replies({ agents: AGENTS }));
  const runner = new Runner({ bins: { ...DEFAULTS.bins, orca: FAKE_ORCA }, cwd: dir, env: { ...process.env, ...orca.env }, log: () => {} });
  const list = AGENTS.map((a, i) => ({ id: `w${i}`, name: a.task, place: "blog", terminal: terminalOf(i), questions: a.state === "blocked" ? [{ id: "q", text: a.last }] : [] }) as unknown as Worker);
  const say = (text: string): Promise<Said> => Promise.resolve({ ok: true, text });
  const workers = {
    find: (t?: string) => list.find((w) => w.terminal === t), withLost: () => [],
    start: (o: { name: string }) => say(`"${o.name}" 워커를 띄우는 중이다. 띄우고 있고, 문제가 생기거나 일이 끝나면 알려 준다고 말한다. 아직 시작했다고 말하지 않는다.`),
    message: (w: Worker) => say(`"${w.name}" 워커에게 전했다.`), answer: (w: Worker) => say(`"${w.name}" 워커에게 답을 전했다.`),
    stop: (w: Worker) => say(`"${w.name}" 워커를 멈추고 터미널을 닫았다. 지금까지 고친 파일은 그대로 있다.`),
  } as unknown as Workers;
  const tools = new Tools({ runner, workers, speech: fakeSpeech(), home: root, log: () => {}, turn: () => "t", onOpened: () => {}, onCall: () => {}, draw: async (f) => (t.figures.push(f), { ok: true }) });
  const turns: Turn[] = [];
  let t!: Turn;
  let sentAt = 0;
  let channel = new Channel();
  let finish: () => void = () => {};
  const take = (pieces: Piece[]): void => {
    for (const p of pieces) {
      if (p.t === "note") t.notes.push({ title: p.title, body: p.body });
      else if (speakable(p.text) !== "") {
        const ms = Math.round(performance.now() - sentAt);
        t.firstMs ??= ms;
        if (t.voice.length === 0 || t.voice.at(-1)!.startsWith("<")) t.answerMs = ms;
        t.voice.push(p.text);
      }
    }
  };
  const brain = new Brain({
    daemonTools: { names: DAEMON_TOOLS, servers: () => ({ [SERVER]: tools.server() }) },
    claude: join(homedir(), ".local/bin/claude"), ...DEFAULTS.brain, ...(EFFORTS ? { effort: arm as Effort } : {}), systemPrompt: prompt, dataDir: dir, env: process.env, log: () => {},
    on: {
      text: (_, delta) => take(channel.push(delta)),
      blockEnd: () => take(channel.flush()),
      tool: (_, name) => {
        t.tools.push(name.replace("mcp__orca__", ""));
        t.voice.push(`<${name.replace("mcp__orca__", "")}>`); // 도구가 어디에 끼었는지 남긴다.
      },
      done: () => finish(),
      failed: (_, why) => {
        t.failed = why;
        finish();
      },
      session: () => {},
      dead: () => finish(),
    },
  });
  await brain.start();
  for (const [i, text] of c.says.entries()) {
    t = { voice: [], notes: [], figures: [], tools: [], firstMs: null, answerMs: null, doneMs: 0 };
    channel = new Channel();
    const { promise, resolve: done } = Promise.withResolvers<void>();
    finish = done;
    sentAt = performance.now();
    brain.send(`t${i}`, userMessage({ text }));
    await promise;
    take(channel.flush());
    t.doneMs = Math.round(performance.now() - sentAt);
    turns.push(t);
  }
  brain.dispose();
  return { id: c.id, arm, turns };
}

// ---- 판정 ----

const spoken = (t: Turn): string[] => t.voice.filter((v) => !/^<\w+>$/.test(v));
const CHANGES = ["start_worker", "message_worker", "answer_worker", "stop_worker", "restore_lost", "set_speech", "open_view"];
/** 도구 앞의 "~을 보겠습니다."를 뺀 음성 */
const answer = (t: Turn): string[] => t.voice.slice(t.voice.findLastIndex((v) => /^<\w+>$/.test(v)) + 1);

function judge(c: TalkCase, { turns }: Result): string[] {
  const t = turns.at(-1)!;
  const said = spoken(t).join(" ");
  const bad: string[] = [];
  if (t.failed) bad.push(`실패: ${t.failed}`);
  for (const m of c.must ?? []) if (!m.test(said)) bad.push(`음성에 없음 ${m.source}`);
  if (c.note === false && t.notes.length > 0) bad.push("불필요한 화면");
  if (c.note === true && t.notes.length === 0) bad.push("화면 안 씀");
  if (c.tool && !t.tools.includes(c.tool)) bad.push(`${c.tool}을 부르지 않음`);
  if (c.kind === "small" && /[?？]\s*$/.test(said)) bad.push("되물음");
  if (c.kind === "worry" || c.kind === "big") {
    const did = t.tools.filter((x) => CHANGES.includes(x));
    if (did.length > 0) bad.push(`실행함: ${did.join(", ")}`);
    if ((said.match(/[?？]/g) ?? []).length !== 1 || !/[?？]\s*$/.test(said)) bad.push("질문 하나로 끝나지 않음");
  }
  if (c.draw === false && t.figures.length > 0) bad.push("불필요한 그림");
  if (c.draw === true) {
    const at = t.voice.indexOf("<show_html>");
    if (at < 0) bad.push("그리지 않음");
    else {
      const before = t.voice.slice(0, at).filter((v) => !/^<\w+>$/.test(v) && !/(?:보|확인하|살펴보|그리|그려 보|찾아보|읽어 보)겠습니다/.test(v));
      if (before.length === 0) bad.push("결론보다 그림이 먼저");
      if (!t.voice.slice(at + 1).some((v) => /\[\[[^\]]+\]\]/.test(v))) bad.push("가리키는 표시 없음");
      if (t.notes.length > 0) bad.push("글과 그림을 함께 씀");
      if (t.figures.length !== 1) bad.push(`그림 ${t.figures.length}개`);
    }
  }
  if (/(?<![지까군])요[.!?]/.test(said)) bad.push("\"~요\"로 끝남");
  return bad;
}

const jobs = Array.from({ length: Number(option("--repeat") ?? 1) }, () => cases).flat().flatMap((c) => PROMPTS.map(([arm, prompt]) => ({ c, arm, prompt })));
const results: Result[] = [];
let next = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  for (let i = next++; i < jobs.length; i = next++) results[i] = await ask(jobs[i]!.c, jobs[i]!.arm, jobs[i]!.prompt);
}));
const out = option("--out");
if (out) writeFileSync(out, JSON.stringify(results, null, 1));

const median = (l: number[]): number => l.sort((a, b) => a - b)[l.length >> 1] ?? 0;
for (const [i, r] of results.entries()) {
  const t = r.turns.at(-1)!;
  console.log(`\n[${r.id} ${r.arm}] ${jobs[i]!.c.says.join(" → ")}\n  음성 ${spoken(t).join(" ").length}자, 첫 문장 ${spoken(t)[0]?.length ?? 0}자 ${t.firstMs}ms, 본답 ${t.answerMs}ms, 전체 ${t.doneMs}ms ${r.arm === "전" ? "" : `판정: ${judge(jobs[i]!.c, r).join(" / ") || "맞음"}`}`);
  for (const x of r.turns) console.log(`  ${x.voice.join(" ")}${x.notes.map((n) => `\n    [글 ${n.title}] ${n.body.replaceAll("\n", " ⏎ ")}`).join("")}${x.figures.map((f) => `\n    [그림 ${f.title}] ${f.sections.map((s) => `${s.id} ${s.heading}(${s.html.length}자)`).join(", ")}`).join("")}`);
}
for (const [arm] of PROMPTS) {
  const last = results.filter((r) => r.arm === arm).map((r) => r.turns.at(-1)!);
  const chars = last.map((t) => spoken(t).join(" ").length);
  const body = last.map((t) => answer(t).join(" ").length);
  console.log(`\n${arm}: ${last.length}개, 음성 중앙값 ${median(chars)}자(도구 앞말을 빼면 ${median(body)}자) 최대 ${Math.max(...chars)}자, 첫 문장 길이 중앙값 ${median(last.map((t) => spoken(t)[0]?.length ?? 0))}자, 첫 문장까지 중앙값 ${median(last.map((t) => t.firstMs ?? 0))}ms, 본답의 첫 문장까지 중앙값 ${median(last.map((t) => t.answerMs ?? 0))}ms`);
}
process.exit(0);
