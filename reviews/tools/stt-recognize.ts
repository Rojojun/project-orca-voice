// 문장을 합성해 인식하고 판정한다(소리는 파일로만). 사용: DAEMON=<vendor/ 옆의 daemon 폴더> node stt-recognize.ts <목록 tsv> <결과 json> [command|approval] [yuna,fast,reed,sandy,cut100,cut200,snr10]
import { readFileSync, writeFileSync, mkdirSync } from "node:fs"; import { join } from "node:path";
const D=process.env.DAEMON!+"/"; const {loadConfig}=await import(D+"src/config.ts"),{createStt}=await import(D+"src/stt/index.ts"),{bare}=await import(D+"src/stt/normalize.ts"),{encodeWav,readWav}=await import(D+"src/stt/wav.ts"),{say,noise,newDir}=await import(D+"testkit/stt/tools.ts");
const [,,list,out,mode="command",conds="yuna"]=process.argv; const dir=newDir("judge");
const C:Record<string,{v:string,r:number,cut?:number,snr?:number}>={yuna:{v:"Yuna",r:190},fast:{v:"Yuna",r:250},reed:{v:"Reed (한국어(한국))",r:190},sandy:{v:"Sandy (한국어(한국))",r:190},cut100:{v:"Yuna",r:190,cut:100},cut200:{v:"Yuna",r:190,cut:200},snr10:{v:"Yuna",r:190,snr:10}};
const rows=readFileSync(list!,"utf8").trim().split("\n").map(l=>l.split("\t")).map(a=>({id:a[0]!,text:a[2]!,must:a[4]!}));
const miss=(t:string,m:string)=>{const g=bare(t);return m.startsWith("=")?(g===bare(m)?[]:[m]):m.split(" & ").filter(p=>!p.split(",").some(a=>g.includes(bare(a))))};
const config=loadConfig({env:{ORCA_VOICE_CONFIG:join(dir,"config.json")}}).stt;
const stt=createStt({config,send:(m:any)=>stt.handle({t:"apple_stt",reqId:m.reqId,ok:false,error:"앱 없음"})});
const res:any[]=[];
for(const c of conds.split(",")){const o=C[c]!;mkdirSync(join(dir,c));
 for(const r of rows){const f=join(dir,c,r.id+".wav");await say(r.text,f,o.v,o.r);let s:Int16Array=await readWav(f);
  if(o.cut){let e=s.length;const pk=s.reduce((a,x)=>Math.max(a,Math.abs(x)),0);while(e>0&&Math.abs(s[e-1]!)<pk*0.02)e--;s=s.slice(0,Math.max(0,e-o.cut*16))}
  if(o.snr){const n=noise("brown",1,Math.ceil(s.length/16000));let e=0;for(const x of s)e+=x*x;const rms=Math.sqrt(e/s.length)/10**(o.snr/20);let ne=0;for(const x of n)ne+=x*x;const k=rms/Math.sqrt(ne/n.length);s=s.map((x,i)=>Math.max(-32768,Math.min(32767,x+n[i]!*k)))}
  writeFileSync(f,encodeWav(s));
  const x=await stt.transcribe(f,{mode:mode as any,terms:config.terms,signal:new AbortController().signal});const text=x.ok?x.text:`(${x.reason})`;const lost=miss(text,r.must);res.push({c,id:r.id,said:r.text,text,lost,ms:x.ok?x.ms:null});}}
await stt.dispose();writeFileSync(out!,JSON.stringify(res,null,1));
for(const c of conds.split(",")){const a=res.filter(x=>x.c===c),ok=a.filter(x=>!x.lost.length).length;console.log(`${c}: ${ok}/${a.length}`);for(const x of a.filter(x=>x.lost.length))console.log(`   ${x.id} ${x.said} → ${x.text}`)}
console.log("폴더",dir);
