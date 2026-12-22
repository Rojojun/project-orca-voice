"""평가용 WAV(16kHz 모노 16비트)를 소리 없이 파일로만 만든다.
사용: python3 make-wavs.py <새 출력 폴더> [문장 파일]
문장 파일은 한 줄에 한 문장. 항상 함께 만드는 것: silence.wav(2초 무음), noise.wav(2초 약한 잡음), tap.wav(0.1초), silent48k.wav(1.5초 무음, 48kHz 스테레오)"""
import concurrent.futures as cf,os,random,struct,subprocess,sys,wave
out=os.path.abspath(sys.argv[1]); os.makedirs(out)  # 있는 폴더에는 쓰지 않는다
def w(name,sec,amp,rate=16000,ch=1):
    r=random.Random(1); f=wave.open(f"{out}/{name}","wb"); f.setnchannels(ch); f.setsampwidth(2); f.setframerate(rate)
    n=int(sec*rate)*ch; f.writeframes(struct.pack(f"<{n}h",*[int(r.uniform(-amp,amp)) for _ in range(n)])); f.close()
w("silence.wav",2,0); w("noise.wav",2,400); w("tap.wav",.1,0); w("silent48k.wav",1.5,0,48000,2)
if len(sys.argv)>2:
    L=[l.strip() for l in open(sys.argv[2],encoding="utf-8") if l.strip()]
    def say(x): i,t=x; subprocess.run(["say","-v","Yuna","-r","190","-o",f"{out}/{i:02d}.wav","--data-format=LEI16@16000",t],check=True)
    with cf.ThreadPoolExecutor(4) as ex: list(ex.map(say,enumerate(L,1)))
    print(f"문장 {len(L)}개")
print("만든 파일:",", ".join(sorted(os.listdir(out))))
