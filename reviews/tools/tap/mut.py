"""톡의 핵심을 망가뜨리고 tap.test.ts가 실패하는지 본다. python3 -I mut.py <사본의 daemon> <새 폴더>"""
import os, shutil, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
SRC, OUT = sys.argv[1:3]; os.makedirs(OUT)
M = [("승인 답도 톡으로 들음", 's.hands = s.name === "Listening" && s.fresh;', 's.hands = s.fresh || s.name === "ConfirmListening";'), ("말하는 중의 톡도 듣기", 's.fresh = s.name === "Idle";', "s.fresh = true;"), ("말이 없어도 받아 적음", "      if (tap || silent) {", "      if (tap) {"), ("조용히 그만두지 않음", "} else if (s.hands) {", "} else if (false) {"), ("앞의 톡이 다음 말에 남음", "    s.hands = false;\n", "")]
def run(i):
    n, a, b = M[i]; d = f"{OUT}/{i}/daemon"; shutil.copytree(SRC, d, symlinks=True, ignore=shutil.ignore_patterns("node_modules")); os.symlink(SRC + "/node_modules", d + "/node_modules")
    p = d + "/src/machine.ts"; s = open(p, encoding="utf-8").read(); c = s.count(a); assert c >= 1, n; open(p, "w", encoding="utf-8").write(s.replace(a, b))
    r = subprocess.run(["node", "--test", "test/tap.test.ts"], cwd=d, capture_output=True, text=True); return n, c, r.returncode
with ThreadPoolExecutor(2) as ex:
    for n, c, r in ex.map(run, range(len(M))): print("잡음" if r else "놓침", n, f"(바꾼 곳 {c})")
