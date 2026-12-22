"""재생 기록에서 첫 소리와 무음을 직접 계산해 구현의 지연 보고서와 대조한다.
사용: python3 latency-check.py <기록.jsonl>
한 줄에 한 턴: {"turn":"t1","released":뗀 시각ms,"plays":[[시작ms,끝ms,"main|filler|fixed"],...],"cold":false}. 구현의 metrics.jsonl에서 이 형식으로 옮겨 쓴다.
cold가 참인 턴(whisper-server를 내린 뒤 첫 발화)은 중앙값에서 빼고 따로 적는다."""
import json,statistics as st,sys
warm=[]; gaps=[]; over=0
for l in open(sys.argv[1]):
    if not l.strip(): continue
    r=json.loads(l); P=sorted(r["plays"])
    if not P: print(r["turn"],"소리 없음"); continue
    f=(P[0][0]-r["released"])/1000; end=P[0][1]; g=[f]
    for a,b,_ in P[1:]: over+=a<end; g.append(max(0,(a-end)/1000)); end=max(end,b)
    gaps.append(max(g)); (warm.append(f) if not r.get("cold") else None)
    print(f'{r["turn"]}: 첫 소리 {f:.2f}초, 최대 무음 {max(g):.2f}초{" (내린 뒤 첫 발화)" if r.get("cold") else ""}')
print(f"표본 {len(warm)}, 첫 소리 중앙값 {st.median(warm):.2f}초, 최대 무음 {max(gaps):.2f}초, 겹침 {over}건" if warm else "표본 없음")
