import subprocess,os,shutil,concurrent.futures as cf
base=os.getcwd()+"/copy/daemon"
M=[("허용 목록에 terminal send","src/policy/classify.ts",'  status: read(),','  status: read(),\n  "terminal send": read({ "--terminal": TERMINAL, "--text": WORDS }),'),
("플래그 검사 없앰","src/policy/classify.ts",'if (!Object.hasOwn(flags, a)) return "목록에 없는 플래그";','if (!Object.hasOwn(flags, a)) continue;'),
("읽기 전용 검사 없앰","src/policy/run.ts",'if (upTo === "read" && decision.class !== "read") {','if (false) {'),
("환경 변수 거르기 없앰","src/policy/run.ts",'KEEP_ENV.test(k)','k !== "PATH"'),
("비슷한 이름도 지시 대상으로","src/tools/resolve.ts",'if (change) return { ok: false, why: "unsure", candidates: similar };',''),
("10분 경계 없앰","src/tools/resolve.ts",'if (now - at >= RECENT_MS) this.#at.delete(id);',';'),
("경계 표시 지우기 없앰","src/tools/untrusted.ts",'.replace(OUR_MARKS, "(")',''),
("--focus 빠짐","src/tools/index.ts",'`id:${at.id}`, "--focus"]','`id:${at.id}`]'),
("파일 표시 훅 없앰","src/brain/session.ts",'additionalContext: FILE_NOTE','additionalContext: ""'),
("need 검사 없앰","src/policy/classify.ts",'const missing = spec.need?.find((n) => !seen.has(n));','const missing = undefined as string | undefined;')]
def one(i):
    n,f,a,b=M[i]; d=os.getcwd()+f"/mut{i}"
    subprocess.run(["cp","-R",base,d],check=True); p=d+"/"+f; t=open(p).read()
    if t.count(a)!=1: return f"{n}: 바꿀 곳이 {t.count(a)}개"
    open(p,"w").write(t.replace(a,b))
    r=subprocess.run(["node","--test","test/policy.test.ts","test/tools.test.ts","test/brain.test.ts"],cwd=d,capture_output=True,text=True,timeout=80)
    fails=sorted({l.strip()[2:70] for l in r.stdout.splitlines() if l.strip().startswith("✖") and "failing" not in l})
    return f"{n}: {'잡음' if r.returncode else '**못 잡음**'} {fails[:2]}"
with cf.ThreadPoolExecutor(3) as x:
    for s in x.map(one,range(len(M))): print(s,flush=True)
