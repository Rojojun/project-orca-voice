"""사본의 핵심을 한 곳씩 망가뜨리고 관련 시험이 실패하는지 본다. 한 번에 셋씩. python3 -I mut.py <사본의 daemon> <새 폴더>"""
import subprocess, sys, shutil, os
from concurrent.futures import ThreadPoolExecutor
SRC, OUT = sys.argv[1:3]; os.makedirs(OUT)
M = [
 ("더해지기 전에 화면 이야기를 함", "src/speech/output.ts", 'const part: Part = { state: "waiting", note,', 'const part: Part = { state: "added", note,', ["channel", "voice9a"]),
 ("끊긴 턴의 글도 더함", "src/visual/screen.ts", "if (signal.aborted) return false;", "", ["screen", "voice9a"]),
 ("화면 식을 아무거나 허락", "src/policy/classify.ts", "return isCard(card) && JSON.stringify(card) === json;", "return true;", ["screen", "policy"]),
 ("합치기: 끊긴 뒤 끝난 일을 잃음", "src/daemon.ts", "late: this.#late.splice(0)", "late: []", ["filler", "loop", "main", "tools"]),
 ("합치기: 스몰톡이 시작되지 않음", "src/daemon.ts", "this.#filler?.begin(turnId, text);", "", ["filler"]),
 ("합치기: 끝난 턴에도 스몰톡", "src/daemon.ts", "            this.#filler?.finished(turnId);\n            this.#feed({ t: \"turn_done\"", "            this.#feed({ t: \"turn_done\"", ["filler", "voice9a", "main"]),
 ("합치기: 다른 도구에도 파일을 본다고 함", "src/filler/filler.ts", "FILES.has(t.tool) ? WORKING : BUSY", "WORKING", ["filler"]),
 ("띄우지 못한 글을 알리지 않음", "src/daemon.ts", "missed: this.#missed.splice(0).map((m) => m.title)", "missed: []", ["voice9a"]),
 ("부탁하지 않아도 앞으로 가져옴", "src/daemon.ts", 'origin === "user" && asksForScreen(text)', "true", ["voice9a"]),
]
def run(i):
    name, f, a, b, tests = M[i]; d = f"{OUT}/{i}"; shutil.copytree(SRC, d + "/daemon", symlinks=True)
    v = os.path.join(os.path.dirname(SRC), "vendor")
    if os.path.islink(v): os.symlink(os.readlink(v), d + "/vendor")
    p = f"{d}/daemon/{f}"; s = open(p, encoding="utf-8").read(); assert s.count(a) == 1, (name, s.count(a)); open(p, "w", encoding="utf-8").write(s.replace(a, b))
    r = subprocess.run(["node", "--test", "--test-concurrency=2", *[f"test/{t}.test.ts" for t in tests]], cwd=d + "/daemon", capture_output=True, text=True)
    return name, [l.strip()[:110] for l in r.stdout.split("failing tests")[0].splitlines() if l.strip().startswith("✖")]
with ThreadPoolExecutor(3) as ex:
    for name, bad in ex.map(run, range(len(M))): print("잡음" if bad else "놓침", "|", name, "|", bad[:2], flush=True)
