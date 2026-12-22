"""tick-stt.ts의 결과에서 조건별로 부정이 사라진 문장을 센다. 사용: python3 tick-report.py <out.json>"""
import json, re, sys, collections
R = json.load(open(sys.argv[1])); C = ["그대로", "거르개만", "작은 신호음+거르개", "큰 신호음+거르개", "큰 신호음"]
MUST = {"그건 안 돼": "안 ?돼|안 ?되", "그건 하지 마": "하지 ?마", "아니 취소해": "취소", "지우지 마": "지우지 ?마", "푸시하지 마": "하지 ?마", "삭제하면 안 돼": "안 ?돼|안 ?되", "아직 보내지 마": "내지 ?마", "그 워커는 멈추지 마": "추지 ?마",
 "그거 말고 다른 거": "말고", "합치지 말고 기다려": "말고", "지금은 하지 말아 줘": "말아", "커밋은 안 했으면 해": "안 ?했", "그 파일은 건드리지 마": "리지 ?마", "승인 안 해": "안 ?해", "아니 그만해": "그만", "워커 끄지 마": "끄지 ?마|크지 ?마", "배포는 하면 안 돼": "안 ?돼|안 ?되", "그렇게 하지 말자": "말자"}
n = collections.Counter(); tot = collections.Counter()
for r in R:
    r["ok"] = bool(re.search(MUST[r["text"]], r["r"])); tot[r["early"], r["cond"]] += 1; n[r["early"], r["cond"]] += not r["ok"]
for e in (100, 200, 250): print(f"말끝 {e}ms 전에 뗌:", ", ".join(f"{c} {n[e, c]}/{tot[e, c]}" for c in C))
base = {(r["voice"], r["text"], r["early"]): r for r in R if r["cond"] == "그대로"}
print("\n그대로는 맞았는데 달라진 것")
for r in R:
    b = base[r["voice"], r["text"], r["early"]]
    if b["ok"] and not r["ok"]: print(f"  {r['early']} {r['cond']} 목소리{r['voice']} | {r['text']} → {r['r']}")
print("\n그대로도 틀린 것"); [print(f"  {k[2]} 목소리{k[0]} | {k[1]} → {b['r']}") for k, b in base.items() if not b["ok"]]
