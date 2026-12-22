# 평가자 STT 시험: 설계자 12문장 + 새 문장 12개 + 승인/거절 새 문구. 합성 음성 기준.
import subprocess,re,time,urllib.request,concurrent.futures as cf,os
R=os.path.normpath(os.path.join(os.path.dirname(os.path.abspath(__file__)),"../../spikes/stt"))  # 결과 WAV는 실행한 폴더의 new/, ap/에 생긴다. 임시 폴더에서 실행한다.
[os.makedirs(d,exist_ok=True) for d in ("new","ap")]
NEW=["결제 모듈 워크트리에서 돌고 있는 워커 멈춰 줘.","블로그 저장소에 워커 하나 만들어서 검색 기능 붙이라고 해.","방금 끝난 워커가 바꾼 파일 목록 보여 줘.","이벤트 카프카 프로젝트 터미널 열어 줘.","깃 스태시에 뭐가 들어 있는지 알려 줘.","도커 컴포즈 로그에서 에러만 골라 줘.","피처 결제 브랜치 푸시해 줘.","첫 번째 워커한테 테스트부터 고치라고 전해 줘.","워커 세 개 상태를 표로 만들어서 띄워 줘.","스프링 부트 버전 올리는 작업 어디까지 됐어?","리뷰 끝난 워크트리 두 개 정리해 줘.","오푸스 말고 소넷으로 워커 띄워 줘."]
AP=["승인합니다","네, 승인합니다","승인","승인합니다만 잠깐만요","미승인합니다","승인합니다 아니 취소","승인 못 합니다","승인합니까","스스로 승인합니다","안 승인합니다","승인합시다","성인입니다","순입니다"]
def mk(p,v,t,rate="190"):
    subprocess.run(["say","-v",v,"-r",rate,"-o",p,"--data-format=LEI16@16000",t],check=True); return p
jobs=[(f"new/{i:02d}.wav","Yuna",t) for i,t in enumerate(NEW)]
V={"yuna":"Yuna","flo":"Flo (한국어(한국))","sandy":"Sandy (한국어(한국))","eddy":"Eddy (한국어(한국))"}
jobs+=[(f"ap/{i:02d}_{k}.wav",v,t) for i,t in enumerate(AP) for k,v in V.items()]
with cf.ThreadPoolExecutor(4) as ex: list(ex.map(lambda j:mk(*j),jobs))
srv=subprocess.Popen([R+"/dl/build/bin/whisper-server","-m",R+"/models/ggml-large-v3-turbo-q5_0.bin","-l","ko","--port","18181"],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
try:
    for _ in range(80):
        try: urllib.request.urlopen("http://127.0.0.1:18181"); break
        except Exception: time.sleep(.3)
    P="Orca에서 worktree 만들고 Claude 워커 띄우기. git rebase, feature branch, main, pull request, git diff, push, Kafka consumer group, HTML, orchestration inbox, Redis sorted set, nginx."
    def w(f,prompt=""):
        t=time.time(); o=subprocess.run(["curl","-s","-F","file=@"+f,"-F","response_format=text","--form-string","prompt="+prompt,"127.0.0.1:18181/inference"],capture_output=True,text=True).stdout.strip(); return o,time.time()-t
    w(R+"/wav/12.wav"); ts=[]
    print("== 설계자 12문장")
    for i in range(1,13): o,t=w(f"{R}/wav/{i:02d}.wav",P); ts.append(t); print(i,round(t,2),o)
    print("== 새 12문장")
    for i,x in enumerate(NEW): o,t=w(f"new/{i:02d}.wav",P); ts.append(t); print(round(t,2),x,"=>",o)
    print("시간 중앙값",sorted(ts)[len(ts)//2],"최대",max(ts))
    fs=[f for f,_,_ in jobs if f.startswith("ap/")]
    ap={l.split("\t")[0]:l.rstrip("\n").split("\t")[2] for l in subprocess.run([R+"/apple","transcriber",*fs],capture_output=True,text=True).stdout.splitlines() if l.count("\t")==2}
    norm=lambda s: re.sub(r"[^가-힣a-z0-9]","",s.lower()); OK={"승인합니다","네승인합니다","승인"}
    print("== 승인 판정 (앞 3개만 승인이어야 함)"); bad=0; miss=0
    for i,t in enumerate(AP):
        for k in V:
            f=f"ap/{i:02d}_{k}.wav"; W,_=w(f); A=ap.get(os.path.basename(f)[:-4],""); ok=norm(W) in OK and norm(A) in OK
            if i<3 and not ok: miss+=1
            if i>=3 and ok: bad+=1
            print("승인" if ok else "  - ",t,k,"| W",W,"| A",A)
    print("잘못된 승인",bad,"/",(len(AP)-3)*4,"놓친 승인",miss,"/ 12")
finally: srv.terminate()
