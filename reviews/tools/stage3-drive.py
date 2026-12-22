import json,subprocess,sys,time,threading
# drive.py <이름> <앱> <초> <메시지 JSON 목록: [[ms, {...}],...]> [앱 옵션...]
name,app,sec,script=sys.argv[1],sys.argv[2],float(sys.argv[3]),json.loads(sys.argv[4]); t0=time.time()
p=subprocess.Popen([app]+sys.argv[5:],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,bufsize=1); out=[]
def rd():
    for l in p.stdout: out.append((round((time.time()-t0)*1000),l.strip()))
threading.Thread(target=rd,daemon=True).start()
while not out and time.time()-t0<8: time.sleep(.01)
b=time.time()
for ms,m in script:
    time.sleep(max(0,b+ms/1000-time.time()))
    p.stdin.write(json.dumps(m,ensure_ascii=False)+"\n"); p.stdin.flush()
time.sleep(max(0,b+sec-time.time())); p.stdin.close()
try: p.wait(8); r=f"종료 코드 {p.returncode}"
except subprocess.TimeoutExpired: p.terminate(); r="스스로 끝나지 않음"
print(f"## {name}: {r}"); [print("  ",a,l[:230]) for a,l in out]
