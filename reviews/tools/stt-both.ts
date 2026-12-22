// 두 엔진(설치된 앱의 Apple 포함)으로 문장을 인식해 주 결과로 판정한다. 소리는 파일로만. 사용: DAEMON=<vendor/ 옆의 daemon 폴더> node stt-both.ts <목록 tsv> <결과 json> [목소리]
import { readFileSync, writeFileSync } from "node:fs"; import { join } from "node:path"; const D=process.env.DAEMON!+"/";
const {loadConfig}=await import(D+"src/config.ts"),{createStt}=await import(D+"src/stt/index.ts"),{bare}=await import(D+"src/stt/normalize.ts"),{say,newDir}=await import(D+"testkit/stt/tools.ts"),{startApp}=await import(D+"testkit/stt/app.ts");
const dir=newDir("both");const rows=readFileSync(process.argv[2]!,"utf8").trim().split("\n").map(l=>l.split("\t")).map(a=>({id:a[0]!,g:a[1]!,text:a[2]!,must:a[4]!}));const voice=process.argv[4]??"Yuna";
const miss=(t:string,m:string)=>{const g=bare(t);return m.split(" & ").filter(p=>!p.split(",").some(a=>g.includes(bare(a))))};
const c=loadConfig({env:{ORCA_VOICE_CONFIG:join(dir,"config.json")}}).stt;let at=0,am=NaN;const app=startApp(dir,(m:any)=>{am=performance.now()-at;stt.handle(m)});const stt=createStt({config:c,send:(m:any)=>{at=performance.now();am=NaN;app.send(m)},log:(l:string)=>console.log("  기록:",l)});await stt.prepare();
await Promise.all(rows.map(r=>say(r.text,join(dir,r.id+".wav"),voice,190)));const res:any[]=[];
for(const r of rows){const x=await stt.transcribe(join(dir,r.id+".wav"),{mode:"command",terms:c.terms,signal:new AbortController().signal});const t=x.ok?x.text:`(${x.reason})`;res.push({...r,out:t,alt:x.ok?x.alt:undefined,keys:x.ok?Object.keys(x):[],lost:miss(t,r.must),altOk:!!(x.ok&&x.alt&&!miss(x.alt.text,r.must).length),ms:x.ok?x.ms:null,appleMs:am})}
await stt.dispose();await app.close();writeFileSync(process.argv[3]!,JSON.stringify(res,null,1));
for(const g of new Set(res.map(r=>r.g))){const q=res.filter(r=>r.g===g);console.log(g,q.filter(r=>!r.lost.length).length+"/"+q.length,"둘 중 하나",q.filter(r=>!r.lost.length||r.altOk).length)}
for(const r of res.filter(r=>r.lost.length))console.log("  ",r.id,r.text,"→",r.out,"| Apple:",r.alt?.text,r.altOk?"(맞음)":"");
const a=res.map(r=>r.appleMs).filter(Number.isFinite).sort((x,y)=>x-y);console.log("alt 모양:",[...new Set(res.filter(r=>r.alt).map(r=>JSON.stringify(Object.keys(r.alt))+r.alt.engine))],"alt 있음",res.filter(r=>r.alt).length,"Apple ms 중앙값",Math.round(a[a.length>>1]!),"최대",Math.round(a.at(-1)!),"Apple이 주 엔진보다 늦은 경우",res.filter(r=>r.appleMs>r.ms).length);
