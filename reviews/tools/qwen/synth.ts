// 실제 Qwen으로 새 문장을 만들어 첫 조각까지의 시간, 목소리 바꾸기, 메모리, 내렸다 올리기를 잰다. 네트워크를 막는다. 소리는 파일로만 남긴다.
// dev/tts.lock을 잡고 돌고 끝나면 푼다. 사용: node synth.ts <사본의 daemon> <새 출력 폴더>
import { chmodSync, copyFileSync, mkdirSync, readFileSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs"; import { homedir } from "node:os"; import { join, resolve } from "node:path"; import { execFileSync } from "node:child_process"; import { setTimeout as sleep } from "node:timers/promises";
const [D, OUT] = [resolve(process.argv[2]!), resolve(process.argv[3]!)]; mkdirSync(OUT);
const { QwenEngine } = await import(D + "/src/speech/qwen.ts"); const L = homedir() + "/Library/Application Support/orca-voice/dev", LOCK = L + "/tts.lock";
const S = ["네, 그렇게 하겠습니다.", "그 파일은 건드리지 않았습니다.", "시험 335개 중 2개가 실패했습니다.", "아직 확인하지 못했습니다.", "main.ts의 42번째 줄이 문제입니다.", "메모리를 2.5GB 쓰고 있습니다.", "지우지 않고 그대로 두었습니다.", "로그인 워커가 답을 기다립니다.", "JWT와 OAuth2를 비교해 보겠습니다.", "푸시는 하지 않았습니다.", "인덱스가 많으면 쓰기가 느려집니다.", "어느 쪽부터 보시겠습니까?"];
const py = OUT + "/python"; writeFileSync(py, `#!/bin/sh\nexec /usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network*)' "${L}/voice-lab/venv/bin/python" "$@"\n`); chmodSync(py, 0o755);
mkdirSync(LOCK); writeFileSync(LOCK + ".pid", String(process.pid)); const out: any[] = [], logs: string[] = [], stats: any[] = [];
try {
  const e = new QwenEngine({ dir: OUT + "/tmp", python: py, model: L + "/voice-lab/models/qwen3-0.6b-base-8bit", voices: L + "/voices/voices.json", idleUnloadMs: 4000, log: (l: string) => logs.push(l), onStat: (s: any) => stats.push(s) });
  const alive = (p: number) => { try { process.kill(p, 0); return true; } catch { return false; } };
  let t = performance.now(); await e.prepare(); console.log("적재", Math.round(performance.now() - t), "ms, 목소리", e.voice);
  const say = async (text: string, name: string) => { const t = performance.now(); let r: any = await e.synthesize(text, new AbortController().signal, true); const first = Math.round(performance.now() - t); const b: Buffer[] = []; let head: Buffer | null = null; while (r) { if (!r.ok) { console.log("실패", text, r); break; } const f = readFileSync(r.wav); head ??= f.subarray(0, 44); b.push(f.subarray(44)); unlinkSync(r.wav); r = r.next ? await r.next : null; }
    if (!head) return; const pcm = Buffer.concat(b), h = Buffer.from(head); h.writeUInt32LE(36 + pcm.length, 4); h.writeUInt32LE(pcm.length, 40); const f = `${OUT}/${name}.wav`; writeFileSync(f, Buffer.concat([h, pcm])); out.push({ text, first, all: Math.round(performance.now() - t), sec: +(pcm.length / 48000).toFixed(2), parts: b.length, voice: e.voice, wav: f }); };
  for (const [i, s] of S.entries()) await say(s, "s" + i);
  const m = out.map((o) => o.first).sort((a, b) => a - b); console.log("첫 조각 중앙값", (m[5]! + m[6]!) / 2, "최소", m[0], "최대", m.at(-1));
  for (const v of e.voices) { e.setVoice(v.id); await say("그 파일은 지우지 않고 두었습니다.", "v-" + v.id); } console.log("목소리별 첫 조각", out.slice(12).map((o) => `${o.voice} ${o.first}ms ${o.sec}초`).join(", "));
  const pid = e.pid!; console.log("메모리(엔진이 잰 값)", Math.max(...stats.map((s) => s.memMb)), "MB"); await sleep(5500); console.log("쉰 뒤 프로세스", alive(pid) ? "남음" : "사라짐"); e.setVoice("jackson"); t = performance.now(); await e.prepare(); console.log("다시 올리기", Math.round(performance.now() - t), "ms");
  const q = e.pid!; await e.dispose(); await sleep(200); console.log("정리 뒤", alive(q) ? "남음" : "사라짐");
} finally { unlinkSync(LOCK + ".pid"); rmdirSync(LOCK); }
writeFileSync(OUT + "/list.json", JSON.stringify(out, null, 1)); console.log(logs.join("\n"));
