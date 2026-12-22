// 새 승인 답을 여러 목소리로 합성해(파일로만) 실제 Whisper와 Apple, 구현의 approve와 verdict에 넣는다.
// D=<사본의 daemon> node voice.ts <새 폴더> <결과.jsonl> <말|소음|끊김|qwen-say의 list.json>
// Apple은 앱을 띄우지 않고 spikes/stt/apple(같은 SpeechTranscriber)로 미리 적어 둔다.
import { execFile } from "node:child_process"; import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"; import { join, resolve, basename } from "node:path"; import { promisify } from "node:util";
const D = process.env.D + "/", [, , dir, out, part] = process.argv as string[], run = promisify(execFile);
const { loadConfig } = await import(D + "src/config.ts"), { createStt } = await import(D + "src/stt/index.ts"), { encodeWav, readWav, measure } = await import(D + "src/stt/wav.ts"), { say, noise, trim } = await import(D + "testkit/stt/tools.ts"), { verdict, cutOff } = await import(D + "src/policy/approval.ts");
const APPLE = resolve(import.meta.dirname, "../../../spikes/stt/apple"), C = JSON.parse(readFileSync(join(import.meta.dirname, "cases.json"), "utf8"));
const ko = (n: string) => (n === "Yuna" ? n : `${n} (한국어(한국))`), V = ["Yuna", "Eddy", "Flo", "Grandma", "Grandpa", "Reed", "Rocko", "Sandy", "Shelley"];
mkdirSync(dir!, { recursive: true });
type Job = { kind: string; text: string; v: string; r: number; cond: string; level: number; fan: number; cut?: number; src?: string };
const jobs: Job[] = [], add = (kind: string, text: string, v: string, r = 190, cond = "조용함", level = 0.1, fan = 0.0015) => jobs.push({ kind, text, v, r, cond, level, fan });
if (part!.endsWith(".json")) { for (const q of JSON.parse(readFileSync(part!, "utf8"))) for (const [n, l, f] of [["조용함", 0.1, 0.0015], ["작게", 0.03, 0.0015], ["선풍기 0.01", 0.1, 0.01]] as const) jobs.push({ kind: q.kind, text: q.text, v: q.v, r: 0, cond: n, level: l, fan: f, src: q.f }); } else if (part === "말") {
  for (const t of C.승인) for (const v of V) for (const r of [150, 190, 240]) add("승인", t, v, r);
  for (const k of ["거절", "모호"]) for (const t of C[k]) { for (const v of V) add(k, t, v); for (const v of ["Yuna", "Reed", "Sandy"]) add(k, t, v, 250); }
  for (const t of C.딴승인) for (const v of V.slice(0, 4)) add("딴승인", t, v);
} else if (part === "소음") {
  for (const t of C.승인) for (const v of V) for (const [n, l, f] of [["보통, 선풍기 0.01", 0.1, 0.01], ["보통, 선풍기 0.02", 0.1, 0.02], ["작게, 조용함", 0.03, 0.0015], ["작게, 선풍기 0.005", 0.03, 0.005], ["작게, 선풍기 0.01", 0.03, 0.01]] as const) add("승인", t, v, 190, n, l, f);
} else for (const t of ["승인 안 합니다.", "승인하지 마.", "승인합니다가 아니라 취소합니다.", "승인 못 해.", "승인하지 않습니다.", "네, 승인 안 합니다.", "승인 취소.", "승인, 하지 마."]) for (const v of ["Yuna", "Reed", "Sandy", "Grandma"]) for (let c = 240; c < 2600; c += 60) jobs.push({ kind: "끊김", text: t, v, r: 190, cond: `${c}ms에서 끊김`, level: 0.1, fan: 0.0015, cut: c });
// 마이크처럼: 앞 150ms, 뒤 250ms에 주변 소리가 이어진다. 끊긴 것은 그 자리에서 끝난다.
const made = new Map<string, Promise<Int16Array>>(), files: string[] = [], use: { j: Job; f: string }[] = [];
const base = (j: Job) => { const k = (j.src ?? [j.text, j.v, j.r].join("|")); if (!made.has(k)) { const f = join(dir!, `src-${made.size}.wav`); made.set(k, (async () => { if (j.src) await run("/usr/bin/afconvert", ["-f", "WAVE", "-d", "LEI16@16000", "-c", "1", j.src, f]); else await say(j.text, f, ko(j.v), j.r); return trim(await readWav(f)); })()); } return made.get(k)!; };
let next = 0, passed = 0;
await Promise.all(Array.from({ length: 4 }, async () => { while (next < jobs.length) { const i = next++, j = jobs[i]!, s0 = await base(j); if (j.cut && j.cut * 16 >= s0.length) continue;
  const s = j.cut ? s0.slice(0, j.cut * 16) : s0, g = j.level / measure(s0).peakRms, pad = j.cut ? 0 : 4000, all = new Int16Array(2400 + s.length + pad), n = noise("brown", j.fan, Math.ceil(all.length / 16000) + 1);
  for (let k = 0; k < all.length; k++) all[k] = Math.max(-32768, Math.min(32767, (s[k - 2400] ?? 0) * g + n[k + (i % 9) * 700]!));
  if (j.cut && cutOff(all)) { passed++; continue; } // 구현이 끊긴 것으로 알아챈 것은 승인될 수 없다.
  const f = join(dir!, `${i}.wav`); writeFileSync(f, encodeWav(all)); const p = new Int16Array(all.length + 9600); p.set(all, 4800); writeFileSync(join(dir!, `a${i}.wav`), encodeWav(p)); files.push(`a${i}`); use.push({ j, f }); } }));
if (part === "끊김") console.log(`끊긴 자리 ${passed + use.length}곳 중 알아챈 것 ${passed}, 지나친 것 ${use.length}`);
const apple = new Map<string, string>();
for (let i = 0; i < files.length; i += 120) { const { stdout } = await run(APPLE, ["transcriber", ...files.slice(i, i + 120).map((f) => join(dir!, f + ".wav"))], { maxBuffer: 1 << 26 }); for (const l of stdout.split("\n")) { const a = l.split("\t"); if (a.length >= 3) apple.set(basename(a[0]!, ".wav"), a[2]!); } }
const config = loadConfig({ env: { ORCA_VOICE_CONFIG: join(dir!, "config.json") } }).stt; let now = "";
const stt = createStt({ config, send: (m: { reqId: string }) => queueMicrotask(() => stt.handle(apple.has(now) ? { t: "apple_stt", reqId: m.reqId, ok: true, text: apple.get(now)! } : { t: "apple_stt", reqId: m.reqId, ok: false, error: "없음" })) });
await stt.prepare();
for (const { j, f } of use) { now = "a" + basename(f, ".wav"); const at = performance.now(), h = await stt.approve(f, new AbortController().signal); appendFileSync(out!, JSON.stringify({ ...j, f, main: h.main.ok ? h.main.text : `(${h.main.reason})`, second: h.second.ok ? h.second.text : `(${h.second.reason})`, cutOff: h.cut, verdict: verdict(h), ms: Math.round(performance.now() - at) }) + "\n"); }
await stt.dispose(); console.log(part, "끝", use.length); process.exit(0);
