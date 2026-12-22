"""10단계의 핵심을 망가뜨리고 시험이 실패하는지 본다. python3 -I mut.py <사본> <새 폴더>"""
import os, shutil, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
SRC, OUT = sys.argv[1:3]; os.makedirs(OUT)
L = [("멈춘 뒤 취소했다고 말하지 않음", "daemon/src/machine.ts", "if (s.untold) this.say(SAY.cancelled);\n        else this.enterIdle();", "this.enterIdle();", "tap"),
 ("그림의 결론을 대신 말하지 않음", "daemon/src/speech/output.ts", "alreadySaid(conclusion, this.#spoken)", "true", "figure"),
 ("불만에도 살펴본다고 말함", "daemon/src/filler/filler.ts", "t.tool === null && (t.worry || t.gripe || !t.worth)", "false", "filler"),
 ("목소리 모델을 다시 해 보지 않음", "daemon/src/speech/qwen.ts", "performance.now() - this.#gaveUpAt >= this.#o.giveUpMs", "false", "recovery"),
 ("남은 녹음을 치우지 않음", "daemon/src/leftovers.ts", "const JOINED = /^joined-", "const JOINED = /^nothing-", "recovery"),
 ("묻지 않고 옛 앱을 끝냄", "scripts/start-jackson.sh", '[[ "$answer" == [yY] ]]', '[[ "$answer" == * ]]', "jackson"),
 ("--back이 함께 켜기를 끄지 않음", "scripts/start-jackson.sh", "follow: false }", "follow: true }", "jackson")]
def run(i):
    n, f, a, b, t = L[i]; d = f"{OUT}/{i}"; shutil.copytree(SRC, d, symlinks=True, ignore=shutil.ignore_patterns("node_modules", "build")); os.symlink(os.path.realpath(SRC + "/daemon/node_modules"), d + "/daemon/node_modules") if not os.path.lexists(d + "/daemon/node_modules") else None
    s = open(f"{d}/{f}", encoding="utf-8").read(); assert s.count(a) == 1, (n, s.count(a)); open(f"{d}/{f}", "w", encoding="utf-8").write(s.replace(a, b))
    r = subprocess.run(["node", "--test", f"test/{t}.test.ts"], cwd=d + "/daemon", capture_output=True, text=True); return n, r.returncode, t
with ThreadPoolExecutor(2) as ex:
    for n, r, t in ex.map(run, range(len(L))): print("잡음" if r else "놓침", n, t, flush=True)
