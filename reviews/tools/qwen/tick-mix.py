"""말끝에 겹치는 신호음과 그 거르개가 인식에 주는 영향을 재기 위한 WAV를 만든다. 소리는 파일로만 다룬다.
사용: <numpy가 있는 python> -I -B tick-mix.py <출력 폴더>
Recorder.swift와 Player.swift의 식(신호음, removeTick, 뗀 뒤 130ms, 최대 250ms)을 그대로 옮겼다."""
import concurrent.futures as cf, json, math, os, subprocess, sys, wave
import numpy as np
OUT = sys.argv[1]; R = 16000; HZ = 620.0
S = ["그건 안 돼", "그건 하지 마", "아니 취소해", "지우지 마", "푸시하지 마", "삭제하면 안 돼", "아직 보내지 마", "그 워커는 멈추지 마",
     "그거 말고 다른 거", "합치지 말고 기다려", "지금은 하지 말아 줘", "커밋은 안 했으면 해", "그 파일은 건드리지 마", "승인 안 해", "아니 그만해", "워커 끄지 마",
     "배포는 하면 안 돼", "그렇게 하지 말자"]
V = ["Yuna", "Eddy (한국어(한국))", "Shelley (한국어(한국))"]   # 이름이 틀리면 say가 말없이 Yuna로 바꾼다
ONLY = [int(x) for x in sys.argv[2].split(",")] if len(sys.argv) > 2 else [0, 1, 2]
def say(j):
    p = f"{OUT}/src-{j[0]}-{j[1]}.wav"
    subprocess.run(["say", "-v", V[j[0]], "-r", "190", "-o", p, "--data-format=LEI16@16000", S[j[1]]], check=True); return j, p
def read(p):
    with wave.open(p, "rb") as w: return np.frombuffer(w.readframes(w.getnframes()), "<i2").astype(float) / 32768
def write(p, a):
    with wave.open(p, "wb") as w: w.setnchannels(1); w.setsampwidth(2); w.setframerate(R); w.writeframes((np.clip(a, -1, 1) * 32767).astype("<i2").tobytes())
def tick():
    t = np.arange(int(.07 * R)) / R
    return .1 * np.minimum(1, t / .004) * np.exp(-t * 45) * np.sin(2 * np.pi * HZ * t)
def notch(a, at):
    a = a.copy(); to = min(len(a), at + int(R * .2)); w = 2 * math.pi * HZ / R; al = math.sin(w) / 4; c = -2 * math.cos(w); a0 = 1 + al
    x1 = y1 = a[at - 1]; x2 = y2 = a[at - 2]
    for i in range(at, to):
        x = a[i]; y = (x + c * x1 + x2 - c * y1 - (1 - al) * y2) / a0; x2, x1, y2, y1 = x1, x, y1, y; a[i] = y
    return a
if __name__ == "__main__":
    rows = []; rng = np.random.default_rng(3)
    with cf.ThreadPoolExecutor(4) as ex: made = list(ex.map(say, [(v, s) for v in ONLY for s in range(len(S))]))
    for (v, s), p in made:
        a = read(p); f = a[:len(a) // 480 * 480].reshape(-1, 480); rms = np.sqrt((f ** 2).mean(1)); a = a * .1 / rms.max()
        end = (int(np.flatnonzero(rms > rms.max() * .03)[-1]) + 1) * 480   # 말이 끝난 표본
        a = np.concatenate([a, np.zeros(R)]) + rng.normal(0, .0006, len(a) + R)
        q = f"{OUT}/full-{v}-{s}.wav"; write(q, a); rows.append(dict(voice=v, text=S[s], early=0, cond="자르지 않음", wav=q))
        for early in (200, 250):   # 말이 끝나기 몇 ms 전에 뗐나
            up = end - early * 16; at = up + 130 * 16; stop = up + 250 * 16
            for name, gain, filt in [("그대로", 0, 0), ("거르개만", 0, 1), ("큰 신호음+거르개", 1, 1)]:
                b = a[:stop].copy(); t = tick() * gain; i = at + 15 * 16; n = min(len(t), stop - i); b[i:i + n] += t[:n]
                if filt: b = notch(b, at)
                q = f"{OUT}/m-{v}-{s}-{early}-{len(rows)}.wav"; write(q, b); rows.append(dict(voice=v, text=S[s], early=early, cond=name, wav=q))
    json.dump(rows, open(f"{OUT}/list.json", "w"), ensure_ascii=False); print(len(rows), "개")
