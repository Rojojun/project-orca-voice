// 짧은 명령을 버리는지와 말 없는 소리가 명령이 되는지를 실제 두 엔진(설치된 앱의 Apple 포함)으로 센다. 소리는 파일로만 만든다. 약 70초.
// 사용: DAEMON=<vendor/ 옆의 daemon 폴더> node stt-short-words.ts [추가할 말 ...]   버린 말은 거르지 않은 Whisper의 글과 견줘, 바르게 적혔던 것만 센다.
import { writeFileSync } from "node:fs"; import { join } from "node:path"; const D=process.env.DAEMON!+"/";
const {loadConfig}=await import(D+"src/config.ts"),{createStt}=await import(D+"src/stt/index.ts"),{WhisperEngine}=await import(D+"src/stt/whisper.ts"),{bare}=await import(D+"src/stt/normalize.ts"),{encodeWav,readWav}=await import(D+"src/stt/wav.ts"),{say,newDir,noise,trim}=await import(D+"testkit/stt/tools.ts"),{startApp}=await import(D+"testkit/stt/app.ts");
const dir=newDir("short");const c=loadConfig({env:{ORCA_VOICE_CONFIG:join(dir,"config.json")}}).stt;const app=startApp(dir,(m:any)=>stt.handle(m));const stt=createStt({config:c,send:app.send});await stt.prepare();
const clip=(x:number)=>Math.max(-32768,Math.min(32767,x));const J:{k:string,name:string,said:string,s:Int16Array}[]=[];
{let i=0;const add=(name:string,s:Int16Array)=>J.push({k:"소음",name:name+"-"+ ++i,said:"",s});
 for(const [r,f,d] of [[.02,.4,3],[.04,.9,2],[.08,.6,5],[.06,1.3,3],[.03,.5,6],[.1,.8,2]] as const)add("숨",noise("brown",r,d).map((v:number,j:number)=>clip(v*(.08+Math.abs(Math.sin(j/16000*Math.PI*f))**3))));
 for(const [r,f] of [[.02,2.5],[.05,3.5],[.03,5]] as const)add("바스락",noise("white",r,3).map((v:number,j:number)=>clip(v*(Math.sin(j/16000*Math.PI*f)>.6?1:.06))));
 for(const [a,b] of [[196,247],[294,370],[131,165]] as const)add("화음",Int16Array.from({length:64000},(_,j)=>{const t=j/16000,u=t%1;return 4000*Math.exp(-2*u)*Math.min(1,u*60)*(Math.sin(2*Math.PI*a*t)+Math.sin(2*Math.PI*b*t)+.5*Math.sin(2*Math.PI*a*3*t))}));
 for(const f of [180,420,900])add("삐 소리",Int16Array.from({length:32000},(_,j)=>(j%8000<3000?5000:20)*Math.sin(2*Math.PI*f*j/16000)));
 for(const p of [.4,.13])add("두드림",Int16Array.from({length:48000},(_,j)=>{const u=(j/16000)%p;return 12000*Math.exp(-60*u)*Math.sin(2*Math.PI*140*u)+(j*7919%41-20)}));
 for(const sp of [80,300])add("오르내리는 소리",Int16Array.from({length:48000},(_,j)=>{const t=j/16000;return 5000*Math.sin(2*Math.PI*(300*t+sp*Math.sin(2*Math.PI*.7*t)))*(.3+.7*Math.sin(Math.PI*t/3))}));
 {const w=noise("white",.05,3);let lp=0;add("기침 같은 소리",w.map((v:number,j:number)=>{lp+=.25*(v-lp);const t=j/16000;const e=[.4,.9,1.9].reduce((x,s)=>x+(t>s?Math.exp(-(t-s)*9):0),0);return clip(lp*9*e+v*.03)}))}
}
const X=[...process.argv.slice(2),"푸시해 줘.","브랜치 지워 줘.","워커 멈춰 줘.","그림 띄워 줘.","한 번 더 말해.","소리 좀 줄여.","표로 보여 줘.","디프 보여 줘.","로그 열어 줘.","빌드 돌려 줘.","계획 세워 줘.","이어서 해 줘.","메시지 읽어 줘.","리뷰해 줘.","커밋해 줘.","되돌려 줘.","질문 있어?","요약해 줘.","저장해 줘.","잠깐 기다려."];
for(const [i,w] of X.entries())for(const r of [190,235]){const f=join(dir,i+"-"+r+".wav");await say(w,f,"Yuna",r);const s:Int16Array=await readWav(f);J.push({k:"말",name:r===190?"바짝 자름":"빠르게",said:w,s:r===190?trim(s):s})}
const o=()=>({mode:"command" as const,terms:c.terms,signal:new AbortController().signal});const raw=new WhisperEngine({...c.whisper});let lost=0,wrong=0,kept=0,pass=0,sounds=0;
const same=(a:string,b:string)=>bare(a).replace(/commit/g,"커밋").replace(/push/g,"푸시").replace(/branch/g,"브랜치").replace(/diff/g,"디프")===bare(b);
for(const [i,j] of J.entries()){const f=join(dir,"x"+i+".wav");writeFileSync(f,encodeWav(j.s));const r=await stt.transcribe(f,o());
 if(j.k==="소음"){sounds++;if(r.ok){pass++;console.log("통과한 소리:",j.name,"→",r.text.slice(0,40),"| alt",r.alt?.text)}continue}
 if(r.ok){same(r.text,j.said)?kept++:wrong++;continue}
 const w=await raw.transcribe(f,o());if(w.ok&&same(w.text,j.said)){lost++;console.log("버린 말:",j.said,`(${j.name}) Whisper는 "${w.text}"`)}else wrong++}
console.log(`바르게 적힌 말 ${kept+lost}개 중 버림 ${lost}개, 틀리게 적힌 말 ${wrong}개. 말 없는 소리 ${sounds}개 중 통과 ${pass}개`);
await stt.dispose();await raw.dispose();await app.close();
