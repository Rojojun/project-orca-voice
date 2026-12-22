"""Recorder.checkQuiet의 규칙(뗀 뒤 100ms, 직전 0.21초가 조용함)이, 예전 방식(250ms 더 녹음)이면 담겼을 말을 자르는지 센다.
사용: <numpy python> -I -B early-end.py <src-*.wav 폴더> [소음 크기]"""
import glob, sys, wave
import numpy as np
noise = float(sys.argv[2]) if len(sys.argv) > 2 else .0006; rng = np.random.default_rng(1); rows = []
for p in sorted(glob.glob(sys.argv[1] + "/src-*.wav")):
    with wave.open(p) as w: a = np.frombuffer(w.readframes(w.getnframes()), "<i2") / 32768
    f = lambda x: np.sqrt((x[:len(x) // 480 * 480].reshape(-1, 480) ** 2).mean(1))
    a = a * .1 / f(a).max(); a = np.concatenate([a, np.zeros(16000)]); clean = f(a); a = a + rng.normal(0, noise, len(a)); L = f(a)
    loud = np.flatnonzero(clean > .003); end = loud[-1] + 1; first = loud[0]
    for up in range(first + 10, end + 1):          # 뗀 때(30ms 단위)
        stop = up + 3                              # 100ms 뒤(버퍼 0.1초 단위라 실제로는 이보다 조금 늦을 수 있다)
        x = L[:stop]
        lim = max(.004, x.max() * .03, min(np.sort(x)[len(x) // 10] * 2, x.max() * .1))
        cut = bool((x[-7:] < lim).all()); lost = int((clean[stop:up + 8] > .003).sum())
        rows.append((p, end - up, cut and lost > 0, lost))
print("소음", noise, "| 떼는 경우", len(rows), "| 잘린 경우", sum(r[2] for r in rows), "| 말끝 250ms 안에서 뗀 경우", sum(r[1] <= 8 for r in rows), "중 잘림", sum(r[2] for r in rows if r[1] <= 8))
