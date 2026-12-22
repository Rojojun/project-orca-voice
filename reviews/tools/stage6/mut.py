import subprocess,sys,os,shutil,re
W=sys.argv[1]; n,f,a,b,tests=[
("훅: --to 허용","src/worker/guard-hook.ts",'val: ["--from", "--type"','val: ["--to", "--from", "--type"',["guard"]),
("공용 폴더 닫기 뺌","src/worker/guard-settings.ts","denyWrite: [...shared, ...gitFiles]","denyWrite: [...gitFiles]",["guard-real","guard"]),
("보내기 전 살아 있는지 안 봄","src/worker/index.ts","    if (!(await this.#alive(w))) return no(`\"${w.name}\" 워커는 이미 꺼졌다. 전하지 않았다. 새 워커를 띄울지 묻는다.`);","",["worker","worker-loop"]),
("사본 실패를 무시","src/worker/index.ts","if (!shot.ok) return no(shot.why + left);","if (!shot.ok) shot.why;",["worker"]),
("편지의 보낸 곳 안 봄","src/worker/index.ts","(from === x.terminal || from === x.dispatch) && ","",["worker"]),
("보내는 글의 비밀 안 봄","src/worker/index.ts","    const secret = secretIn(said);\n    if (secret !== null) return leaked(secret);\n    // 끝난","    // 끝난",["worker","secrets","tools","worker-loop"]),
("git 설정 출처 안 봄","src/policy/git.ts","const bad = await this.#tainted();","const bad = null as string | null;",["worker"]),
("자기 점검 무시","src/worker/index.ts",'check.stdout.trim() !== "ok"',"false",["worker"]),
("사라진 워커 안 알림","src/worker/index.ts","if (seen < 2 || w.state","if (seen >= 0 || w.state",["worker"]),
("파일 표시 훅 비움","src/brain/session.ts","additionalContext: FILE_NOTE }","additionalContext: \"\" }",["brain"]),
][int(sys.argv[2])]
d=f"{W}/m{sys.argv[2]}"; subprocess.run(["cp","-cR",f"{W}/copy",d],check=True); p=f"{d}/daemon/{f}"; t=open(p).read()
if t.count(a)!=1: print(n,"패턴 수",t.count(a)); sys.exit()
open(p,"w").write(t.replace(a,b)); r=subprocess.run(["node","--test",*[f"test/{x}.test.ts" for x in tests]],cwd=f"{d}/daemon",capture_output=True,text=True,timeout=170)
m=re.search(r"ℹ fail (\d+)",r.stdout); print(n,"→ 실패",m and m.group(1))
