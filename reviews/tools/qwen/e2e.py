"""시험용 앱(번들 ID와 단축키가 다름, 음량 0, 가짜 마이크)이 실제 데몬·Whisper·Qwen·Claude를 띄워 말한 뒤의 소리 시각을 잰다.
dev/tts.lock을 잡고 돌고, 끝나면 푼다. 사용: python3 -I -B e2e.py <사본> <시험용 앱> <새 출력 폴더> <wav:뗄 때(말끝 기준 ms)> …"""
import json, os, signal, subprocess, sys, time, wave
import array
COLD, KILL = os.environ.get("COLD"), os.environ.get("KILL")   # COLD: 모델을 내린 뒤 말함. KILL: 본답이 나오는 중에 앱을 SIGKILL
SRC, APP, OUT = sys.argv[1:4]; os.makedirs(OUT)
LOCK = os.path.expanduser("~/Library/Application Support/orca-voice/dev/tts.lock")
def speech_end(p):
    with wave.open(p) as w: a = array.array("h", w.readframes(w.getnframes())); r = w.getframerate()
    n = r // 33; L = [max(map(abs, a[i:i + n])) for i in range(0, len(a) - n, n)]; m = max(L)
    return (max(i for i, v in enumerate(L) if v > m * .03) + 1) * n / r * 1000
def rows(p): return [json.loads(l) for l in open(p, encoding="utf-8") if l.strip()] if os.path.exists(p) else []
for _ in range(500):
    try: os.mkdir(LOCK); break
    except FileExistsError: time.sleep(1)   # 다른 워커가 쓰는 중이면 기다린다
else: sys.exit("잠금을 얻지 못함")
open(LOCK + ".pid", "w").write(str(os.getpid()))
procs = []
try:
    for i, spec in enumerate(sys.argv[4:]):
        wav, off = spec.rsplit(":", 1); d = f"{OUT}/{i}"; os.makedirs(d + "/tmp"); data = d + "/data"
        json.dump({"hotkey": "ctrl+shift+f19", "dataDir": data, "tts": {"engine": "qwen", "voice": "jackson"}, **({"qwen": {"idleUnloadMs": 2000}} if COLD else {})}, open(d + "/config.json", "w"))
        up = speech_end(wav) + int(off); at = 7000 if COLD else 1500; keys = f"{at}-{at + up:.0f}"
        env = {k: os.environ[k] for k in ("HOME", "USER", "LOGNAME") if k in os.environ}
        env.update(PATH="/usr/bin:/bin:/usr/sbin:/sbin", ORCA_VOICE_CONFIG=d + "/config.json", TMPDIR=d + "/tmp/")
        p = subprocess.Popen([APP, "--daemon-test", "--data-dir", data, "--project", SRC, "--fake-mic", wav, "--simulate-keys", keys], env=env, stdin=subprocess.DEVNULL, stdout=open(d + "/out", "w"), stderr=open(d + "/err", "w"))
        procs.append(p); t0 = time.time(); m = data + "/metrics.jsonl"
        while time.time() - t0 < 70 and p.poll() is None:
            time.sleep(.3); r = rows(m); t = [x for x in r if x["ev"] in ("turn_done", "turn_failed")]
            ps = [x["id"] for x in r if x["ev"] == "play_started" and x.get("source") != "filler"]; pe = {x["id"] for x in r if x["ev"] == "play_ended"}
            if KILL and ps:
                L = [l.split(None, 2) for l in subprocess.run(["ps", "-axo", "pid=,ppid=,command="], capture_output=True, text=True).stdout.splitlines()]; tree = {str(p.pid)}
                for _ in range(5): tree |= {x[0] for x in L if x[1] in tree}
                p.kill(); time.sleep(3); left = [l for l in subprocess.run(["ps", "-axo", "pid=,command="], capture_output=True, text=True).stdout.splitlines() if l.split()[0] in tree and l.split()[0] != str(p.pid)]
                print("강제 종료 전", len(tree), "개, 3초 뒤 남은 것", [l[:120] for l in left], "임시 파일", [f for _, _, fs in os.walk(d) for f in fs if f.endswith(".wav")]); break
            if t and ps and set(ps) <= pe and time.time() * 1000 - max(x["at"] for x in r if x["ev"] == "play_ended") > 1500: break
        p.send_signal(signal.SIGTERM)
        try: p.wait(10)
        except subprocess.TimeoutExpired: p.kill()
        print(i, os.path.basename(wav), off, f"{time.time() - t0:.0f}초", flush=True)
finally:
    for p in procs:
        if p.poll() is None: p.kill()
    os.unlink(LOCK + ".pid"); os.rmdir(LOCK)
