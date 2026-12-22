"""metrics.jsonl에서 뗀 뒤 첫 소리까지를 구간별로 나눈다. 사용: python3 stage4-segments.py <metrics.jsonl> ...
표준 출력은 구간(ms), latency-check.py에 넣을 줄은 표준 오류로 낸다. 내린 뒤의 첫 발화는 따로 파일을 주어 구분한다."""
import json,statistics as st,sys
R=[]
for f in sys.argv[1:]:
    r=None; pl={}
    for m in map(json.loads,open(f)):
        e=m["ev"]
        if e=="key": r=None if m["down"] else {"turn":str(len(R)+1),"released":m["at"],"plays":[],"t":{},"id":None}; R+=[r] if r else []
        elif e=="play_started" and r and m["turnId"]==r["id"]: pl[m["id"]]=(m["at"],r); r["t"].setdefault("play",m["at"])
        elif e=="play_ended" and m["id"] in pl: a,q=pl[m["id"]]; q["plays"].append([a,m["at"],"main"])
        elif r and e=="stt": r["t"]["stt"]=m["at"]; r["ms"]=m["ms"]
        elif r and e=="turn": r["id"]=m["turnId"]
        elif r and e in("first_text","sentence") and m["turnId"]==r["id"]: r["t"].setdefault(e,m["at"])
V=[]
print("뗌→녹음 도착 | 인식 | 첫 글자 | 첫 문장 | 소리 | 합")
for r in R:
    t=r["t"]
    if len(t)<4: continue
    v=[t["stt"]-r["ms"]-r["released"],r["ms"],t["first_text"]-t["stt"],t["sentence"]-t["first_text"],t["play"]-t["sentence"],t["play"]-r["released"]]; V.append(v); print(v)
    print(json.dumps({k:r[k] for k in("turn","released","plays")}),file=sys.stderr)
print("중앙값",[round(st.median(c)) for c in zip(*V)])
