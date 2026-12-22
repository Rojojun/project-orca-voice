// 3회차 새 표본. 돌리기 전에 고정한다. 앞 회차의 말과 소음은 쓰지 않는다.
import {writeFileSync,mkdirSync} from "node:fs";import {join} from "node:path";const D=process.env.DAEMON+"/";const {say,noise,trim}=await import(D+"testkit/stt/tools.ts"),{encodeWav,readWav}=await import(D+"src/stt/wav.ts");
const O=process.argv[2]!;mkdirSync(O);const J:any[]=[];const clip=(x:number)=>Math.max(-32768,Math.min(32767,Math.round(x)));const put=(m:any,s:Int16Array)=>{const f=join(O,J.length+".wav");writeFileSync(f,encodeWav(s));J.push({...m,f})};
const W=["워커 닫아 줘.","테스트 돌려 줘.","화면 꺼 줘.","다시 시작해.","이거 설명해 줘.","머지해 줘.","리베이스해 줘.","상태 알려 줘.","목록 보여 줘.","파일 찾아 줘.","코드 읽어 줘.","에러 고쳐 줘.","배포하지 마.","그건 하지 마.","지금 멈춰.","천천히 말해.","크게 말해 줘.","다음 거 해 줘.","어디까지 했어?","몇 개 남았어?","왜 실패했어?","터미널 열어 줘.","워커 불러 줘.","차이 보여 줘.","답변 짧게 해.","전부 취소해.","응, 그렇게 해.","아니, 됐어.","빌드 멈춰.","캐시 지워 줘."];
const jobs:[string,string,number,string][]=[];for(const w of W){jobs.push([w,"Yuna",190,"바짝"]);jobs.push([w,"Yuna",225,"작고 바짝"])}
for(const v of (process.argv[3]??"").split(",").filter(Boolean))for(const w of W.slice(0,10))jobs.push([w,v,190,"바짝"]);
for(const [w,v,r,k] of jobs){const t=join(O,"t.wav");await say(w,t,v,r);let s:Int16Array=trim(await readWav(t));if(k!=="바짝"){let m=0;for(const x of s)m=Math.max(m,Math.abs(x));s=s.map((x:number)=>clip(x*2600/m))}put({kind:"말",name:v+" "+k,said:w},s)}
let seed=77;const rnd=()=>(seed=(seed*16807)%2147483647)/2147483647;const N=(name:string,s:Int16Array)=>put({kind:"소음",name},s);const mk=(sec:number,f:(t:number,j:number)=>number)=>Int16Array.from({length:sec*16000},(_,j)=>clip(f(j/16000,j)+(rnd()-.5)*40));
for(const [n,sec] of [[9,2],[16,3],[5,1.5]] as const){const c=Array.from({length:n},()=>[rnd()*(sec-.1),3000+rnd()*7000,1800+rnd()*1500]);N("키보드",mk(sec,t=>c.reduce((x,[a,g,f])=>t>=a!&&t<a!+.03?x+g!*Math.exp(-(t-a!)*220)*(rnd()-.5+.6*Math.sin(2*Math.PI*f!*t)):x,0)))}
for(const [a,f] of [[.5,70],[1.1,95]] as const)N("문 닫힘",mk(2.5,t=>t<a?0:15000*Math.exp(-(t-a)*14)*Math.sin(2*Math.PI*f*t)+4000*Math.exp(-(t-a)*30)*(rnd()-.5)));
for(const [a,b] of [[600,1400],[1200,500]] as const)N("삐걱",mk(2,t=>{const u=(t-.4)/.8;return u<0||u>1?0:5000*Math.sin(Math.PI*u)*Math.sign(Math.sin(2*Math.PI*(a*u+(b-a)*u*u/2)*.8))}));
for(const [r,d] of [[.05,2.5],[.12,2],[.03,4]] as const){const n=noise("pink",r,d);N("한숨",n.map((v:number,j:number)=>clip(v*Math.sin(Math.PI*j/n.length)**2*1.8)))}
for(const n of [1,3]){let lp=0;const q=Array.from({length:n},(_,i)=>.3+i*.45);N("기침 "+n,mk(2.2,t=>{lp+=.35*((rnd()-.5)*26000-lp);const e=q.reduce((x,s)=>x+(t>s&&t<s+.3?Math.exp(-(t-s)*12):0),0);return e*(lp+3500*Math.sin(2*Math.PI*160*t))}))}
for(const f of [130,210])N("흠 소리",mk(1.6,t=>{const e=Math.min(1,t*8)*Math.min(1,(1.6-t)*6);return e*(3500*Math.sin(2*Math.PI*f*t+2*Math.sin(2*Math.PI*5*t)*.2)+900*Math.sin(4*Math.PI*f*t))}));
N("휘파람",mk(2.5,t=>4500*Math.sin(2*Math.PI*(1500*t+60*Math.sin(2*Math.PI*1.3*t)))*(Math.sin(2*Math.PI*1.1*t)>-.3?1:0)));
for(const r of [.04,.09]){const n=noise("white",r,3);N("종이",n.map((v:number,j:number)=>clip(v*(Math.floor(j/900)*7919%5<2?1.4:.1))))}
N("진동",mk(3,t=>(t%1<.5?6000:0)*Math.sin(2*Math.PI*155*t)*(.7+.3*Math.sin(2*Math.PI*31*t))));{const n=noise("brown",.05,4);N("선풍기",n.map((v:number,j:number)=>clip(v*(1+.5*Math.sin(j/16000*2*Math.PI*.8)))))}
writeFileSync(join(O,"list.json"),JSON.stringify(J,null,1));console.log("말",J.filter(j=>j.kind==="말").length,"소음",J.filter(j=>j.kind==="소음").length);
