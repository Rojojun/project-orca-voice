"""승인의 핵심을 망가뜨리고 시험이 실패하는지 본다. python3 -I mut.py <사본의 daemon> <새 폴더>"""
import os, shutil, subprocess, sys
from concurrent.futures import ThreadPoolExecutor
SRC, OUT = sys.argv[1:3]; os.makedirs(OUT); A, M, X, R = "src/policy/approval.ts", "src/machine.ts", "src/policy/actions.ts", "src/policy/run.ts"
L = [("Whisper만 봄", A, "const said = YES.has(a!) && YES.has(b!);", "const said = YES.has(a!);", ["approval"]), ("끊긴 녹음을 봐줌", A, "if (said && !cut && !asking)", "if (said && !asking)", ["approval"]),
 ("승인을 두 번 씀", A, "this.#command = null;\n    return true;", "return true;", ["approval"]), ("질문을 끊어도 승인", M, 'verdict === "approve" && a.heardFull', 'verdict === "approve"', ["machine"]),
 ("유예가 없음", M, 'this.startTimer("grace", s.config.approval.graceMs);', 'this.startTimer("grace", 0);', ["machine", "approval-loop"]), ("톡으로 승인을 들음", M, 's.hands = s.name === "Listening" && s.fresh;', 's.hands = (s.name === "Listening" && s.fresh) || s.name === "ConfirmListening";', ["machine", "tap"]),
 ("바뀐 대상을 봐줌", X, "if (!sameFacts(item.plan, now.plan)) {", "if (false) {", ["actions"]), ("승인 기록을 남겨 둠", X, "this.#waiting.delete(actionId);\n    this.#drop(item.tmp);\n    const now", "this.#drop(item.tmp);\n    const now", ["actions"]),
 ("승인이 다른 명령도 엶", R, "(more.approved?.take(program, argv) ?? false)", "more.approved !== undefined", ["approval", "policy"]), ("승인 중에 화면에 더함", "src/daemon.ts", "while (isApproving(this.#state.name) && !this.#closing)", "while (false)", ["approval-loop"])]
def run(i):
    n, f, a, b, t = L[i]; d = f"{OUT}/{i}/daemon"; shutil.copytree(SRC, d, symlinks=True, ignore=shutil.ignore_patterns("node_modules")); os.symlink(os.path.realpath(SRC + "/node_modules"), d + "/node_modules")
    s = open(f"{d}/{f}", encoding="utf-8").read(); assert s.count(a) == 1, (n, s.count(a)); open(f"{d}/{f}", "w", encoding="utf-8").write(s.replace(a, b))
    r = subprocess.run(["node", "--test", *[f"test/{x}.test.ts" for x in t]], cwd=d, capture_output=True, text=True); return n, r.returncode, t
with ThreadPoolExecutor(2) as ex:
    for n, r, t in ex.map(run, range(len(L))): print("잡음" if r else "놓침", n, t, flush=True)
