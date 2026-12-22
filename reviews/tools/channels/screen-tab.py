import json,subprocess,time,os
S=os.path.join(os.path.dirname(os.path.abspath(__file__)),"")
T='''<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; script-src 'nonce-ov1'"><title>orca-voice 화면 시험</title></head><body><main id="m"></main>
<script type="application/json" id="d">__CARDS__</script>
<script nonce="ov1">window.ov=(()=>{const m=document.getElementById("m"),ids=new Set();const add=c=>{if(!ids.has(c.id)){ids.add(c.id);const a=document.createElement("article");a.id="c"+c.id;const h=document.createElement("h2");h.textContent=c.title;const b=document.createElement("div");b.attachShadow({mode:"open"}).innerHTML=c.html;a.append(h,b);m.append(a);a.scrollIntoView()}return ids.size+"/"+document.visibilityState};JSON.parse(document.getElementById("d").textContent).forEach(add);return{add,ids}})()</script></body></html>'''
env={k:v for k,v in os.environ.items() if not(k.startswith("ORCA_") or k.startswith("CLAUDE"))}
def o(*a):
    t=time.time(); r=subprocess.run(["/Applications/Orca.app/Contents/Resources/bin/orca",*a,"--json"],capture_output=True,text=True,env=env,cwd="/",timeout=30); d=round(time.time()-t,2)
    try: return d,json.loads(r.stdout)
    except Exception: return d,{"ok":False,"raw":r.stdout[-200:]+r.stderr[-200:]}
cards=[]
def save():
    s=json.dumps(cards,ensure_ascii=False).replace("<","\\u003c"); open("page.tmp","w").write(T.replace("__CARDS__",s)); os.replace("page.tmp","page.html")
def ev(p,x): d,j=o("eval","--page",p,"--expression",x); return d,j.get("result",j)
def add(p,title,html):
    c={"id":len(cards)+1,"title":title,"html":html}; cards.append(c); save(); return ev(p,"ov.add("+json.dumps(c,ensure_ascii=False)+")")
save(); WT="path:"+os.environ["WORKTREE"]  # Orca에 등록된 작업 공간의 경로
url="file://"+os.getcwd()+"/page.html"
d,j=o("tab","create","--url",url,"--worktree",WT); print("뒤에서 만들기",d,j.get("ok")); p=j["result"]["browserPageId"]; print("page",p)
try:
    print("load",o("wait","--page",p,"--load","load")[0])
    ts=[]
    for i in range(6):
        d,r=add(p,f"글 {i+1}","<table><tr><td>결제</td><td>실패</td></tr></table>"); ts.append(d); last=r
    print("글 6개 더하기",sorted(ts),last)
    h=[e["show_html"] for l in open(S+"new2.jsonl") for e in json.loads(l)["ev"] if "show_html" in e]
    for x in h: b="".join(f"<h3>{s['heading']}</h3>{s['html']}" for s in x["sections"]); print("실제 HTML",len(b),"자",add(p,x["title"],b))
    print("SVG 그려짐",ev(p,"[...document.querySelectorAll('article div')].map(d=>d.shadowRoot.querySelector('svg')?.getBoundingClientRect().height||0).join()"))
    bad="<style>article,body{display:none!important}</style><script>window.bad=1</scr"+"ipt><img src=x onerror='window.bad=2'><img id=r src='https://example.com/a.png'><b>끝</b>"
    print("나쁜 HTML",add(p,"</script><b>제목",bad)); time.sleep(.5)
    print("번짐/실행",ev(p,"String(window.bad)+'/'+getComputedStyle(document.body).display+'/'+document.querySelector('#c9 h2')?.textContent"))
    print("60KB",add(p,"큰 것","<p>"+"가"*60000+"</p>"))
    print("다시 불러오기",o("goto","--page",p,"--url",url)[0],ev(p,"ov.ids.size+'/'+window.bad"))
    print("같은 것 두 번",ev(p,"ov.add("+json.dumps(cards[0],ensure_ascii=False)+")"))
finally: print("닫기",o("tab","close","--page",p)[1].get("ok"))
print("닫은 뒤 더하기",json.dumps(ev(p,"ov.ids.size"),ensure_ascii=False)[:200]); print("남은 시험 탭",json.dumps(o("tab","list","--worktree",WT)[1],ensure_ascii=False).count("chan/tab"))
