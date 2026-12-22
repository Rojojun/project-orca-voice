// 사람에 가까운 목소리(Qwen)로 승인과 거절을 파일로만 만든다. dev/tts.lock을 잡고 끝나면 푼다. node qwen-say.ts <사본의 daemon> <새 폴더>
import { chmodSync, existsSync, mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs"; import { homedir } from "node:os"; import { join, resolve } from "node:path";
const [D, OUT] = [resolve(process.argv[2]!), resolve(process.argv[3]!)]; mkdirSync(OUT); const { QwenEngine } = await import(D + "/src/speech/qwen.ts"); const L = homedir() + "/Library/Application Support/orca-voice/dev", LOCK = L + "/tts.lock";
const S: [string, string][] = [["승인", "승인합니다."], ["승인", "네, 승인합니다."], ["승인", "승인."], ["거절", "승인 안 합니다."], ["거절", "승인하지 마."], ["거절", "안 돼."], ["거절", "하지 마."], ["거절", "아니요, 취소합니다."], ["모호", "승인할까?"], ["모호", "승인합니까?"], ["모호", "성인입니다."], ["모호", "네."]];
const py = OUT + "/python"; writeFileSync(py, `#!/bin/sh\nexec /usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network*)' "${L}/voice-lab/venv/bin/python" "$@"\n`); chmodSync(py, 0o755);
mkdirSync(LOCK); writeFileSync(LOCK + ".pid", String(process.pid)); const list: any[] = [], end = performance.now() + 100_000;
try {
  const e = new QwenEngine({ dir: OUT + "/tmp", python: py, model: L + "/voice-lab/models/qwen3-0.6b-base-8bit", voices: L + "/voices/voices.json", idleUnloadMs: 60_000, lock: join(OUT, "own.lock"), log: () => {} } as any); await e.prepare();
  for (const v of e.voices) { e.setVoice(v.id); for (const [i, [kind, text]] of S.entries()) for (let n = 0; n < (i < 3 ? 2 : 1); n++) { if (performance.now() > end) break; const b: Buffer[] = []; let head: Buffer | null = null; let r: any = await e.synthesize(text, new AbortController().signal, true); while (r?.ok) { const f = readFileSync(r.wav); head ??= f.subarray(0, 44); b.push(f.subarray(44)); r = r.next ? await r.next : null; }
    if (!head) continue; const pcm = Buffer.concat(b), h = Buffer.from(head); h.writeUInt32LE(36 + pcm.length, 4); h.writeUInt32LE(pcm.length, 40); const f = `${OUT}/${v.id}-${i}-${n}.wav`; writeFileSync(f, Buffer.concat([h, pcm])); list.push({ kind, text, v: v.id, f }); } }
  await e.dispose();
} finally { if (existsSync(LOCK + ".pid")) unlinkSync(LOCK + ".pid"); rmdirSync(LOCK); }
writeFileSync(OUT + "/list.json", JSON.stringify(list)); console.log("만든 것", list.length); process.exit(0);
