"""새 문장에 쉼과 주변 소리를 섞어 구현의 말끝 판단(levels)에 넣는다. 소리를 내지 않는다. python3 -I noise.py <levels> <wav 폴더>"""
import array, math, os, random, subprocess, sys, wave
from concurrent.futures import ThreadPoolExecutor
LV, W = sys.argv[1:3]; random.seed(5)
S = ["환불 워커가 지금 뭐 하는지 알려 줘", "어제 올린 배포 기록 좀 찾아봐 줄래", "정산 쪽은 내일 다시 보자", "로그인 화면이 너무 느린 것 같은데 왜 그럴까", "그 파일 말고 설정 파일을 열어 줘", "이번 주에 끝내야 하는 게 뭐가 있지", "아니야 그건 하지 말고 그냥 둬", "테스트 두 개가 왜 깨졌는지 봐 줘"]
V = ["Yuna", "Eddy (한국어(한국))", "Sandy (한국어(한국))"]
def mk(a):
    i, j = a; p = f"{W}/{i}-{j}.wav"
    if not os.path.exists(p): subprocess.run(["say", "-v", V[j], "-o", p, "--data-format=LEI16@16000", S[i]], check=True)
    with wave.open(p) as w: x = array.array("h", w.readframes(w.getnframes()))
    n = 480; return [math.sqrt(sum(v * v for v in x[k:k + n]) / n) / 32768 for k in range(0, len(x) - n, n)]
with ThreadPoolExecutor(3) as ex: L = list(ex.map(mk, [(i, j) for i in range(len(S)) for j in range(len(V))]))
def trim(l): m = max(l) * .03; a = [k for k, v in enumerate(l) if v > m]; return l[a[0]:a[-1] + 1]
L = [trim(l) for l in L]; N = 2000
def scale(l, peak): m = max(l); return [v * peak / m for v in l]
def fan(r): return [r * random.gauss(1, .06) for _ in range(N)]
def talk(r):
    o = []
    while len(o) < N: o += random.choice(L) + [0] * random.randint(3, 25)
    return scale(o[:N], r)
def music(r): return [r * (.55 + .45 * abs(math.sin(k * math.pi / 17))) for k in range(N)]
def keys(r):
    o = [.002] * N; k = 5
    while k < N: o[k] = r; k += random.randint(4, 14)
    return o
R = {"조용": lambda: fan(.002), "선풍기 .01": lambda: fan(.01), "선풍기 .02": lambda: fan(.02), "TV 말소리 .01": lambda: talk(.01), "TV 말소리 .03": lambda: talk(.03), "TV 말소리 .06": lambda: talk(.06), "음악 .01": lambda: music(.01), "음악 .03": lambda: music(.03), "타자 .05": lambda: keys(.05)}
jobs = []
for rn, r in R.items():
    for pk, pn in ((.12, "보통"), (.03, "작은 목소리"), (.4, "큰 목소리")):
        for gap in (0, 1.0):
            for l in L:
                s = scale(l, pk)
                if gap:
                    mid = range(len(s) // 3, 2 * len(s) // 3); c = min(mid, key=lambda k: s[k]); s = s[:c] + [0] * round(gap / .03) + s[c:]
                x = [0] * 20 + s; e = len(x); x += [0] * (N - e); jobs.append(((rn, pn, gap), e, [math.hypot(a, b) for a, b in zip(x, r())]))
    for _ in range(8): jobs.append(((rn, "말 없음", 0), 0, r()))
def run(c):
    t = "\n".join(f"{i} 19 1800 " + " ".join(f"{v:.5f}" for v in jobs[i][2]) for i in c) + "\n"
    return subprocess.run([LV], input=t, capture_output=True, text=True, check=True).stdout.splitlines()
G = {}
with ThreadPoolExecutor(4) as ex:
    for out in ex.map(run, [range(k, len(jobs), 4) for k in range(4)]):
        for o in out: i, kind, n, _ = o.split(); k, e, _x = jobs[int(i)]; G.setdefault(k, []).append((kind, int(n), e))
print("주변 소리 | 목소리 | 쉼 | 개수 | 자름 | 말로 보지 않음 | 60초까지 안 끝남 | 말끝부터 중앙값/최대(초)")
for k, v in G.items():
    if k[1] == "말 없음": print(*k[:2], "|", len(v), "| 5초쯤 그만둠", sum(a == "말없음" for a, _, _ in v), "| 끝(받아쓰기로)", sorted(round(n * .03, 1) for a, n, _ in v if a == "끝"), "| 안 끝남", sum(a == "없음" for a, _, _ in v)); continue
    d = sorted((n - e) * .03 for a, n, e in v if a == "끝" and n >= e); print(*k, "|", len(v), "|", sum(a == "끝" and n < e for a, n, e in v), "|", sum(a == "말없음" for a, _, _ in v), "|", sum(a == "없음" for a, _, _ in v), "|", f"{d[len(d) // 2]:.2f}/{d[-1]:.2f}" if d else "-")
