# 표준 입력의 hook JSON을 보고 맞장구를 칠지 정한다. 0이면 친다. 1이면 맞장구 없이 답이 늦을 때만 한마디 한다. 2이면 아무 소리도 내지 않는다.
# 기준: 시간이 걸리는 부탁이나 질문이면 친다. 짧은 대답, 끊긴 말, 불만이나 지적, 멈추라는 말이면 치지 않는다.
import json, re, sys
p = json.load(sys.stdin).get("prompt", "")
p = re.sub(r"You have \d+ orchestration messages?\. Run `[^`]*`\.?", "", p)
p = re.sub(r"<(task-notification|system-reminder)>.*?</\1>", "", p, flags=re.S).strip()
def no(c=1): sys.exit(c)
if not p or p[0] in "!/" or sys.argv[1] == "off" or re.search(r"(멈춰|그만|조용|하지 마|글로만)", p): no(2)
if len(re.sub(r"\s", "", p)) < 8: no()
if re.search(r"(싫|틀렸|잘못|아니야|아니라고|그게 아니|왜 자꾸|안 돼|안 되잖|답답|짜증|멈춰|그만|조용|하지 마)", p): no()
last = re.sub(r"[\s.!?~]+$", "", p)
ask = re.search(r"(줘|줘봐|주세요|할까|될까|있을까|있어|있니|인지|거야|거지|뭐야|궁금해|궁금하거든|어때|싶어|싶은데|좋겠어|해봐|하자|하도록 해|알려|보여)$", last) or p.rstrip().endswith("?")
sys.exit(0 if ask else 1)
