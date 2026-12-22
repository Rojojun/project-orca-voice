"""3단계 앱의 --stdio-test를 설계 2절의 메시지 표로 확인한다. 소리가 나지 않도록 무음 WAV만 재생한다.
사용: python3 stage3-stdio.py <앱 실행 파일> <make-wavs.py가 만든 폴더> [--stt <말이 든 WAV>]
실행 전에 앱 코드를 읽고, 시작할 때 마이크를 열거나 권한을 요청하지 않는지 먼저 확인한다. 그런 코드가 있으면 실행하지 않는다.
text형 재생(play)은 소리가 나므로 여기서 시험하지 않는다. 음량을 0으로 하는 방법을 코드에서 확인한 뒤 따로 한다."""
import json,queue,subprocess,sys,threading,time
app,wavs=sys.argv[1:3]; stt=sys.argv[sys.argv.index("--stt")+1] if "--stt" in sys.argv else None
p=subprocess.Popen([app,"--stdio-test"],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.PIPE,text=True,bufsize=1)
Q=queue.Queue(); bad=[]; seen=[]; fails=0
def rd():
    for l in p.stdout:
        try: m=json.loads(l); assert isinstance(m,dict) and "t" in m; m["_"]=time.time()*1000; Q.put(m)
        except Exception: bad.append(l[:120])
threading.Thread(target=rd,daemon=True).start(); threading.Thread(target=lambda:[None for _ in p.stderr],daemon=True).start()
def send(**m): p.stdin.write(json.dumps(m,ensure_ascii=False)+"\n"); p.stdin.flush(); return time.time()*1000
def wait(f,sec=5):
    end=time.time()+sec
    while time.time()<end:
        try: m=Q.get(timeout=max(.01,end-time.time()))
        except queue.Empty: break
        seen.append(m)
        if f(m): return m
def ck(name,ok,info=""):
    global fails; fails+=not ok; print("통과" if ok else "실패",name,info)
try:
    h=wait(lambda m:m["t"]=="hello",10); ck("hello가 첫 메시지",bool(h) and seen[0] is h); ck("hello 형식",bool(h) and h.get("proto")==1 and isinstance(h.get("appVersion"),str) and h.get("mic") in("granted","denied","undetermined"),str(h))
    send(t="config",hotkey="ctrl+shift+space",maxRecordMs=60000,voice="auto"); send(t="ready"); send(t="hud",state="Idle"); send(t="모르는메시지",x=1); p.stdin.write("깨진 줄\n"); p.stdin.flush()
    for i,f in(("a","silence.wav"),("b","silent48k.wav")):
        send(t="play_audio",id=i,wav=f"{wavs}/{f}"); s=wait(lambda m:m["t"]=="play_started" and m.get("id")==i); e=wait(lambda m:m["t"]=="play_ended" and m.get("id")==i)
        d=(e["at"]-s["at"])/1000 if s and e else None; ck(f"play_audio {f}",bool(d) and e["outcome"]=="done" and abs(d-(2 if i=="a" else 1.5))<.4 and abs(s["at"]-s["_"])<1000,f"길이 {d}")
    send(t="play_audio",id="c",wav=f"{wavs}/silence.wav"); wait(lambda m:m["t"]=="play_started" and m.get("id")=="c"); time.sleep(.3); t=send(t="stop"); e=wait(lambda m:m["t"]=="play_ended" and m.get("id")=="c")
    ck("stop",bool(e) and e["outcome"]=="stopped" and e["_"]-t<300,f'{e and round(e["_"]-t)}ms'); time.sleep(.3)
    send(t="play_audio",id="d",wav=f"{wavs}/없는파일.wav"); e=wait(lambda m:m["t"]=="play_ended" and m.get("id")=="d"); ck("없는 파일은 failed",bool(e) and e["outcome"]=="failed")
    send(t="stop"); send(t="play_audio",id="e",wav=f"{wavs}/tap.wav"); e=wait(lambda m:m["t"]=="play_ended" and m.get("id")=="e"); ck("대기 중 stop 뒤에도 재생됨",bool(e) and e["outcome"]=="done")
    send(t="apple_stt",reqId="r1",wav=stt or f"{wavs}/silence.wav"); r=wait(lambda m:m["t"]=="apple_stt" and m.get("reqId")=="r1",20); ck("apple_stt 응답",bool(r) and isinstance(r.get("ok"),bool),str(r and {k:r[k] for k in r if k!="_"}))
    n=sum(m["t"]=="play_ended" for m in seen); ck("play_ended는 재생마다 한 번",n==5,str(n)); ck("표준 출력에 JSON만 나옴",not bad,str(bad[:2])); ck("누르지 않았는데 key나 recorded를 보내지 않음",not any(m["t"] in("key","recorded") for m in seen))
    p.stdin.close(); t=time.time()
    try: p.wait(8); ck("표준 입력이 닫히면 끝남",True,f"{time.time()-t:.1f}초, 코드 {p.returncode}")
    except subprocess.TimeoutExpired: ck("표준 입력이 닫히면 끝남",False,"설계는 데몬 쪽만 정했으므로 감점 전에 문서를 확인")
finally:
    if p.poll() is None: p.terminate()
print("실패",fails); sys.exit(bool(fails))
