"""겹침을 줄이는 두 방법을 비교할 WAV를 만든다. ㄱ: 신호음을 뗀 뒤 175ms로 늦춤(녹음은 250ms까지, 거르개 있음). ㄴ: 녹음을 185ms에 끝내고 그 뒤에 신호음(겹침 없음).
사용: <numpy python> -I -B tick-alt.py <src-*.wav가 있는 폴더 …> <출력 폴더>"""
import json, os, re, sys, importlib.util, glob
import numpy as np
OUT = sys.argv[-1]; src = sys.argv[1:-1]; sys.argv = ["x", OUT]
sp = importlib.util.spec_from_file_location("m", os.path.join(os.path.dirname(os.path.abspath(__file__)), "tick-mix.py")); m = importlib.util.module_from_spec(sp); sp.loader.exec_module(m)
rng = np.random.default_rng(3); rows = []
for d in src:
    for p in sorted(glob.glob(d + "/src-*.wav")):
        v, s = map(int, re.search(r"src-(\d+)-(\d+)", p).groups())
        if d.endswith("mix") and v: continue
        a = m.read(p); f = a[:len(a) // 480 * 480].reshape(-1, 480); rms = np.sqrt((f ** 2).mean(1)); a = a * .1 / rms.max(); end = (int(np.flatnonzero(rms > rms.max() * .03)[-1]) + 1) * 480
        a = np.concatenate([a, np.zeros(16000)]) + rng.normal(0, .0006, len(a) + 16000)
        for early in (200, 250):
            up = end - early * 16; at = up + 175 * 16; b = a[:up + 250 * 16].copy(); t = m.tick(); i = at + 240; n = min(len(t), len(b) - i); b[i:i + n] += t[:n]
            for name, x in (("175ms에 신호음", m.notch(b, at)), ("185ms에 녹음 끝", a[:up + 185 * 16])):
                q = f"{OUT}/a-{len(rows)}.wav"; m.write(q, x); rows.append(dict(voice=v, text=m.S[s], early=early, cond=name, wav=q))
json.dump(rows, open(OUT + "/list.json", "w"), ensure_ascii=False); print(len(rows))
