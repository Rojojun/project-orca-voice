// 진짜 데몬에 진짜 Claude와 Haiku를 붙여, 사용자에게 들리는 말의 차례와 시각을 적는다. 소리, 받아쓰기, Orca는 가짜다.
//   node testkit/heard-real.ts <figures|gripes|all> [--only id,id] [--repeat 번] [--out 파일.json]
// figures는 묻는 말마다 데몬을 새로 띄운다(앞의 답을 보고 배우지 않게). 한 번에 둘씩 띄운다.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { TestContext } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { ALL, fileName } from "../src/filler/phrases.ts";
import { QwenEngine } from "../src/speech/qwen.ts";
import { DaemonRig } from "./daemon.ts";
import { FAKE_ORCA, replies } from "./orca.ts";
import { newDir } from "./stt/tools.ts";

type Case = { id: string; says: string; files?: Record<string, string>; must?: RegExp };
const STEPS = "배포 1.9.3\n1/5 이미지 만들기 ........ 성공 41s\n2/5 이미지 올리기 ........ 성공 12s\n3/5 DB 마이그레이션 ...... 실패 8s\n     V42__add_coupon.sql: column \"coupon_id\" already exists\n4/5 서버 바꾸기 .......... 건너뜀\n5/5 상태 확인 ............ 건너뜀\n결과: 실패\n";
const PIPE = "job lint      ok      22s\njob unit      ok      3m10s\njob e2e       failed  6m02s  checkout.spec.ts: 결제 버튼을 찾지 못함\njob publish   skipped (e2e가 실패함)\njob notify    skipped\n";
const FIGURES: Case[] = [
  { id: "d1", says: "의 deploy.log를 보고 배포가 어디까지 됐는지 그림으로 보여 줘.", files: { "deploy.log": STEPS }, must: /실패|멈[췄춰]|막[혔혀]/ },
  { id: "d2", says: "에서 어제 배포가 어느 단계에서 멈췄는지 그려 줘. 기록은 deploy.log에 있어.", files: { "deploy.log": STEPS }, must: /실패|멈[췄춰]|막[혔혀]/ },
  { id: "d3", says: "의 ci.txt를 읽고 파이프라인이 어떻게 흘러갔는지 그림으로 그려 줘.", files: { "ci.txt": PIPE }, must: /실패|멈[췄춰]|막[혔혀]/ },
];
const GRIPES: Case[] = [
  { id: "u1", says: "정산 폴더는 건드리지 마." },
  { id: "u2", says: "아니 그거 말고, 내가 그 얘기 한 적 없잖아." },
  { id: "u3", says: "테스트가 너무 느려서 요즘 좀 지치네." },
  { id: "u4", says: "요즘 이 프로젝트에 정이 안 가." },
  { id: "u5", says: "하지 말라고 몇 번을 말했는데 왜 또 그래?" },
  { id: "u6", says: "그냥 처음부터 새로 짜는 게 낫지 않나." },
];

const args = process.argv.slice(2);
const option = (name: string): string | undefined => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const only = option("--only")?.split(",");
const pick = (l: Case[]): Case[] => l.filter((c) => !only || only.includes(c.id));
const repeat = Number(option("--repeat") ?? 1);

const cleanup: (() => void)[] = [];
const t = { after: (f: () => void) => void cleanup.push(f) } as unknown as TestContext;
const FAKE = resolve(import.meta.dirname, "fake-qwen.mjs");

function wav(ms: number): Buffer {
  const b = Buffer.alloc(44 + 48 * ms);
  b.write("RIFF", 0, "latin1");
  b.writeUInt32LE(24_000, 24);
  b.write("data", 36, "latin1");
  b.writeUInt32LE(48 * ms, 40);
  for (let i = 0; i < 24 * ms; i++) b.writeInt16LE(Math.round(Math.sin(i / 9) * 9000), 44 + i * 2);
  return b;
}

async function open(): Promise<DaemonRig> {
  const dir = newDir("heard");
  const [model, voices] = [join(dir, "plan.json"), join(dir, "voices.json")];
  writeFileSync(model, JSON.stringify({ audioMs: 2_000 }));
  writeFileSync(voices, JSON.stringify({ voices: [{ id: "v", name: "시험", ref: "a.wav", text: "기준 글" }] }));
  const phrases = join(dir, "data/phrases", new QwenEngine({ dir: join(dir, "x"), voices }).voiceKey);
  mkdirSync(phrases, { recursive: true });
  for (const p of ALL) writeFileSync(join(phrases, fileName(p)), wav(p.length > 6 ? 1_800 : 500));
  const x = new DaemonRig(t, {
    dir, realTime: true, orca: replies({}),
    apple: () => (JSON.parse(readFileSync(join(dir, "whisper.json"), "utf8")) as { text: string }).text,
    config: { bins: { claude: join(homedir(), ".local/bin/claude"), orca: FAKE_ORCA }, tts: { engine: "qwen", voice: "v" }, qwen: { python: FAKE, model, voices } },
  });
  x.send({ t: "hello", proto: 1, appVersion: "시험", mic: "granted" });
  await x.until(() => x.of("ready").length > 0, "ready", 60_000);
  await sleep(2_500); // Haiku를 데우는 물음이 끝난다.
  return x;
}

type Heard = { at: number; who: string; text: string };
export type HeardResult = { id: string; says: string; heard: Heard[]; pulses: number; quietMs: number; bad: string[] };

async function ask(x: DaemonRig, c: Case): Promise<HeardResult> {
  const place = join(x.dir, "shop");
  mkdirSync(place, { recursive: true });
  for (const [f, body] of Object.entries(c.files ?? {})) writeFileSync(join(place, f), body);
  const says = c.files ? `${place} 폴더${c.says}` : c.says;
  x.hears(says);
  const [n, m0, talk0] = [x.sent.length, x.metrics().length, lines(x).length];
  x.press();
  x.release();
  const up = Date.now();
  await x.until(() => x.idleSince(n), `"${c.id}"의 답`, 180_000);
  await sleep(100);
  const m = x.metrics().slice(m0);
  const said = lines(x).slice(talk0);
  const [answers, fills] = [said.filter((l) => l.who === "답"), said.filter((l) => l.who === "안내")];
  const heard: Heard[] = [];
  for (const e of m) {
    if (e.ev === "tool") heard.push({ at: e.at - up, who: "도구", text: e.name.replace("mcp__orca__", "") });
    if (e.ev === "tool_done") heard.push({ at: e.at - up, who: "도구 끝", text: `${e.name} ${e.ok ? "됨" : "실패"}` });
    if (e.ev !== "play_started" || e.source === "pulse") continue;
    const text = e.source === "main" ? answers.shift()?.text : e.id.endsWith("-cue") ? "(맞장구)" : fills.shift()?.text;
    heard.push({ at: e.at - up, who: e.source === "main" ? "답" : "안내", text: text ?? "?" });
  }
  const sounds = m.filter((e) => e.ev === "play_started" || e.ev === "play_ended");
  let [quietMs, last] = [0, up];
  for (const e of sounds) {
    if (e.ev === "play_started") quietMs = Math.max(quietMs, e.at - last);
    last = e.at;
  }
  return { id: c.id, says: c.says, heard, pulses: m.filter((e) => e.ev === "play_started" && e.source === "pulse").length, quietMs, bad: judge(c, heard) };
}

const lines = (x: DaemonRig): { who: string; text: string }[] =>
  (existsSync(join(x.data, "conversation.log")) ? readFileSync(join(x.data, "conversation.log"), "utf8") : "").split("\n").flatMap((l) => { const p = /^\S+ (\S+): (.*)$/.exec(l); return p ? [{ who: p[1]!, text: p[2]! }] : []; });

function judge(c: Case, heard: Heard[]): string[] {
  const bad: string[] = [];
  if (!c.must) {
    for (const h of heard) if (h.who === "안내" && /살펴보고|보고 있습니다|진행/.test(h.text)) bad.push(`일하는 척: ${h.text}`);
    return bad;
  }
  const drawn = heard.findIndex((h) => h.who === "도구 끝" && h.text.startsWith("show_html"));
  if (drawn < 0) return ["그리지 않음"];
  const guide = heard.findLastIndex((h) => h.who === "답" && /\[\[|보시면|칸|위쪽|아래쪽/.test(h.text));
  const told = heard.map((h, i) => ({ ...h, i })).filter((h) => h.who === "답" && c.must!.test(h.text));
  if (told.length === 0) bad.push("결론을 말하지 않음");
  else if (guide >= 0 && told[0]!.i > guide) bad.push("안내가 결론보다 먼저");
  return bad;
}

const results: HeardResult[] = [];
const jobs: (() => Promise<void>)[] = [];
const show = (r: HeardResult): void => {
  results.push(r);
  console.log(`\n[${r.id}] ${r.says}  → ${r.bad.join(" / ") || "맞음"} (진행음 ${r.pulses}, 가장 긴 침묵 ${(r.quietMs / 1000).toFixed(2)}초)`);
  for (const h of r.heard) console.log(`  ${(h.at / 1000).toFixed(1).padStart(5)} ${h.who}: ${h.text}`);
};
const close = async (x: DaemonRig): Promise<void> => {
  x.send({ t: "quit" });
  await x.exited();
};
if (args[0] !== "gripes") for (let i = 0; i < repeat; i++) for (const c of pick(FIGURES)) jobs.push(async () => { const x = await open(); show(await ask(x, c)); await close(x); });
if (args[0] !== "figures") for (let i = 0; i < repeat; i++) jobs.push(async () => { const x = await open(); for (const c of pick(GRIPES)) show(await ask(x, c)); await close(x); });

let failed = 0;
await Promise.all([0, 1].map(async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) await job().catch((e: unknown) => { failed++; console.log(`\n실패: ${String(e).slice(0, 600)}`); });
}));
for (const f of cleanup) f();
const out = option("--out");
if (out) writeFileSync(out, JSON.stringify(results, null, 1));
console.log(`\n맞음 ${results.filter((r) => r.bad.length === 0).length}/${results.length}, 끝내지 못함 ${failed}`);
process.exit(0);
