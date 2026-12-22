// tick-mix.py의 목록을 실제 Whisper 엔진(앱의 설정 그대로)으로 인식한다. 사용: DAEMON=<사본의 daemon> node tick-stt.ts <list.json> <결과.json>
import { readFileSync, writeFileSync } from "node:fs"; const D = process.env.DAEMON + "/";
const { loadConfig } = await import(D + "src/config.ts"), { WhisperEngine } = await import(D + "src/stt/whisper.ts");
const c = loadConfig({ env: { ORCA_VOICE_CONFIG: process.argv[3] + ".cfg" } }).stt; const w = new WhisperEngine({ ...c.whisper }); await w.prepare?.();
const J = JSON.parse(readFileSync(process.argv[2]!, "utf8")), out: any[] = []; const t0 = performance.now();
for (const j of J) { const r: any = await w.transcribe(j.wav, { mode: "command", terms: c.terms, signal: new AbortController().signal }); out.push({ ...j, r: r.ok ? r.text : `<${r.reason}>` }); }
await w.dispose(); writeFileSync(process.argv[3]!, JSON.stringify(out, null, 1)); console.log(out.length, Math.round((performance.now() - t0) / 1000) + "초");
