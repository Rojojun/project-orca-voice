"""e2e.py의 결과에서 뗀 뒤의 소리와 본답의 구간을 센다. 시각은 앱이 재생을 시작한 때이고 스피커에서 난 때가 아니다. 사용: python3 e2e-report.py <폴더> …"""
import glob, json, statistics as st, sys
J = lambda p: [json.loads(l) for l in open(p, encoding="utf-8") if l.strip()]
A = []
for d in [x for r in sys.argv[1:] for x in sorted(glob.glob(r + "/[0-9]*"))]:
    a, m = J(d + "/data/app-log.jsonl"), J(d + "/data/metrics.jsonl"); up = [x["at"] for x in a if x["ev"] == "key_up"][0]
    src = {x["id"]: x["source"] for x in m if x["ev"] == "play_started"}; S = []
    for x in a:
        if x["ev"] == "play_started" and x["at"] >= up:
            e = [y["at"] for y in a if y["ev"] == "play_ended" and y["id"] == x["id"] and y["at"] >= x["at"]]; i = x["id"].split("~")[0]
            S.append((x["at"] - up, (e or [x["at"]])[0] - up, "cue" if i.endswith("-cue") else "still" if "-w" in i else src.get(i, "?")))
    tick = [x["at"] - up for x in a if x["ev"] == "tick"]; ev = lambda n: next((x["at"] - up for x in m if x["ev"] == n and x["at"] >= up), None)
    main = next((s[0] for s in S if s[2] == "main"), None); q = 0; gap = 0
    for s in S:
        gap = max(gap, s[0] - q); q = s[1]
        if s[2] == "main": break
    ga = [S[i + 1][0] - s[1] for i, s in enumerate(S[:-1]) if s[2] == "cue"]
    r = dict(first=min(tick + [S[0][0]]) if S else None, speech=S[0][0] if S else None, main=main, gap=gap, aftercue=ga[0] if ga else None, rec=next((x["releaseToRecordedMs"] for x in a if x["ev"] == "utterance"), None), stt=ev("stt"), text=ev("first_text"), sent=ev("sentence"), synth=next((x["firstMs"] for x in m if x["ev"] == "synth" and x["at"] >= up and x["at"] - up > (ev("sentence") or 0)), None))
    A.append(r); print(d.split("/")[-2:], r, "순서", " ".join(f"{s[2]}@{s[0]}~{s[1]}" for s in S[:6]), "cue" if any(x["ev"] == "cue" and x["played"] for x in m) else "맞장구 없음")
for k in ("first", "speech", "main", "gap", "aftercue", "rec", "stt", "text", "sent", "synth"):
    v = [r[k] for r in A if r[k] is not None]; print(k, len(v), "회 중앙값", st.median(v) if v else "-", "최대", max(v) if v else "-")
