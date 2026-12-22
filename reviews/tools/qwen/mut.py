"""핵심 코드를 한 곳씩 망가뜨려 시험이 실패하는지 본다. 사용: python3 mut.py <사본의 daemon> <새 작업 폴더> <0|1>(나눠 돌리기)"""
import subprocess, sys, os
D, W, part = sys.argv[1], sys.argv[2], int(sys.argv[3])
M = [
 ("앞 대화의 불만·승인 무시", "src/filler/cue.ts", "if (!last) return false;\n  return (", "if (last || !last) return false;\n  return ("),
 ("실패해도 유나로 넘기지 않음", "src/speech/player.ts", 'this.#d.send({ t: "play", id: active.wire, text: active.text });\n  }\n\n  #append', "}\n\n  #append"),
 ("끼어들어도 합성을 취소하지 않음", "src/speech/qwen.ts", 'this.#send(worker, { t: "cancel", id: job.id }); // 취소했다는', "// 취소했다는"),
 ("끼어든 말에도 맞장구", "src/machine.ts", "!s.held && !s.turn && s.speech.length === 0", "true"),
 ("숫자를 말하는 스몰톡 허용", "src/filler/haiku.ts", "if (/\\d|(?:한|두", "if (/@@@|(?:@|두두"),
 ("맞장구 뒤 공백을 길게", "src/filler/filler.ts", "const FIRST_QUIET_MS = 700", "const FIRST_QUIET_MS = 3000"),
 ("쉬어도 모델을 내리지 않음", "src/speech/qwen.ts", "#touch(): void {\n    clearTimeout(this.#idle);", "#touch(): void {\n    if (this.#idle) return;\n    this.#idle = setTimeout(() => {}, 1); return;"),
 ("멈춘 뒤에도 조각을 이어 보냄", "src/speech/player.ts", "if (this.#active !== active || active.stopping || stream.closed) return this.#discard(r);", ""),
 ("목소리를 설정에 적으며 다른 값을 지움", "src/config.ts", "v.tts = { ...(isTree(v.tts) ? v.tts : {}), voice }", "v.tts = { voice }"),
 ("재생한 WAV를 지우지 않음", "src/speech/player.ts", "for (const wav of active.wavs) this.#remove(wav);", "{}"),
]
subprocess.run(["cp", "-cR", D, W], check=True)
for i, (n, f, a, b) in enumerate(M):
    if i % 2 != part: continue
    p = f"{W}/{f}"; s = open(p).read(); assert s.count(a) == 1, (n, s.count(a)); open(p, "w").write(s.replace(a, b))
    r = subprocess.run(["node", "--test", "--test-concurrency=2", "test/qwen.test.ts", "test/filler.test.ts", "test/config.test.ts"], cwd=W, capture_output=True, text=True, timeout=150)
    print("잡음" if r.returncode else "놓침", n, "|", "; ".join(dict.fromkeys(l.strip()[2:70] for l in r.stdout.split("\n") if l.strip().startswith("✖") and "failing" not in l))[:150], flush=True); open(p, "w").write(s)
