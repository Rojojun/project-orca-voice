"""first.ts의 기록에서 신호음, 진행음, 첫 말소리, 본답을 나눠 센다. python3 -I read.py <first.ts의 결과 폴더>…"""
import json, os, sys, statistics as st
rows = []
for d in sys.argv[1:]:
    L = [json.loads(l) for l in open(d + "/data/app-log.jsonl") if l.strip()]; M = [json.loads(l) for l in open(d + "/data/metrics.jsonl") if l.strip()]
    res = json.load(open(d + "/result.json"))["rows"] if os.path.exists(d + "/result.json") else []
    src = {m["id"]: m["source"] for m in M if m["ev"] == "play_started"}; downs = [l["at"] for l in L if l["ev"] == "key_down"]
    for i, down in enumerate(downs):
        nxt = downs[i + 1] if i + 1 < len(downs) else 1e18; seg = [l for l in L if down <= l["at"] < nxt]; up = next((l["at"] for l in seg if l["ev"] == "key_up"), None)
        if up is None: continue
        end = next((l for l in seg if l["ev"] == "listen_end"), None); t0 = end["at"] - end["sinceSpeechMs"] if end else up; seen = [l for l in seg if l["at"] >= up]
        one = lambda f: next((l["at"] - t0 for l in seen if f(l)), None)
        plays = [(p["at"], next((e["at"] for e in seen if e["ev"] == "play_ended" and e["id"] == p["id"]), p["at"]), src.get(p["id"].split("~")[0], src.get(p["id"], "?"))) for p in seen if p["ev"] == "play_started"]
        spk = [p for p in plays if p[2] != "pulse"]; main = next((p[0] for p in plays if p[2] in ("main", "fixed")), None); tick = next((l for l in seen if l["ev"] == "tick"), None)
        def gap(sp):  # 본답이 시작될 때까지 가장 긴 빈 시간
            e, w = t0 if not end else end["at"], 0
            for a, b in sorted(sp):
                if main and a > main: break
                w = max(w, a - e); e = max(e, b)
            return round(w)
        t = [(tick["at"], tick["at"] + 90)] if tick else []; r = res[i] if i < len(res) else {}
        rows.append(dict(say=r.get("say", "?"), how="톡" if end else "길게", load=r.get("load"), tick=tick and round(tick["at"] - t0), keyup=tick and tick.get("sinceKeyUpMs"), speech=round(spk[0][0] - t0) if spk else None, src=spk[0][2] if spk else None, main=round(main - t0) if main else None, judged=end and end["sinceSpeechMs"], gapAll=gap(t + [p[:2] for p in plays]), gapSpeech=gap([p[:2] for p in spk]), pulses=sum(p[2] == "pulse" for p in plays)))
for r in rows: print(json.dumps(r, ensure_ascii=False))
for h in ("길게", "톡"):
    for k in ("tick", "speech", "main", "gapAll", "gapSpeech"):
        v = [r[k] for r in rows if r["how"] == h and r[k] is not None]
        if v: print(h, k, f"{len(v)}회 중앙값 {round(st.median(v))} 최소 {min(v)} 최대 {max(v)}")
