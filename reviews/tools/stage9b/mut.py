"""그림과 공백 채우기의 핵심을 망가뜨리고 시험이 실패하는지 본다. python3 -I mut.py <사본의 daemon> <새 폴더>"""
import os, shutil, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
SRC, OUT = sys.argv[1:3]; os.makedirs(OUT); F="src/filler/filler.ts"
M = [("진행음이 없음", F, "const PULSE_MS = 900;", "const PULSE_MS = 9_000;", "filler"), ("말 간격이 벌어지지 않음", F, "[900, 3_500, 6_000, 9_000, 12_000]", "[900, 900, 900, 900, 900]", "filler"),
 ("고민에 보통 말", F, "(t.worry ? THINKING : WAITING)", "(t.worry ? BUSY : WAITING)", "filler"), ("붙잡는 동안에도 말함", F, "!this.#held && !this.#disposed", "!this.#disposed", "filler"),
 ("약속을 거르지 않음", "src/filler/haiku.ts", 'if (/게요|겠습니다', 'if (/@@|@@겠습니다', "filler"), ("거르지 않고 그림", "src/visual/figure.ts", "${head}${sanitize(html)}", "${head}${html}", "figure"),
 ("표시를 소리로 읽음", "src/visual/figure.ts", 'sentence.replace(MARK, "").trim()', "sentence", "figure"), ("강조를 앞서 보내지 않음", "src/visual/pointer.ts", "end - LEAD_MS - this.#d.now()", "end + 900 - this.#d.now()", "figure"),
 ("끊긴 뒤에도 그림", "src/daemon.ts", "this.#turnId === null ? { ok: false, why: \"사용자가 끊었다.\" } : ", "", "figure")]
def run(i):
    n, f, a, b, t = M[i]; d = f"{OUT}/{i}/daemon"; shutil.copytree(SRC, d, symlinks=True, ignore=shutil.ignore_patterns("node_modules")); os.symlink(os.path.realpath(SRC + "/node_modules"), d + "/node_modules")
    s = open(f"{d}/{f}", encoding="utf-8").read(); assert s.count(a) == 1, (n, s.count(a)); open(f"{d}/{f}", "w", encoding="utf-8").write(s.replace(a, b))
    r = subprocess.run(["node", "--test", f"test/{t}.test.ts"], cwd=d, capture_output=True, text=True); return n, r.returncode, t
with ThreadPoolExecutor(2) as ex:
    for n, r, t in ex.map(run, range(len(M))): print("잡음" if r else "놓침", n, f"({t})")
