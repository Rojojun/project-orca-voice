// 사용: DAEMON=<daemon 폴더> [SEED=1] [N=3000] [CALM=1: 누름을 줄여 승인 경로를 많이 지난다] node stage1-integration.mjs
// 상태 기계+대기열+재생기에 메시지가 늦게 도착하는 가짜 앱을 붙인 무작위 시험. 안전, 겹침, 멈춤을 본다.
const D=process.env.DAEMON+"/src/"; const {step,initialState}=await import(D+"machine.ts"),{Player}=await import(D+"speech/player.ts"),{SpeechQueue,applySpeechEffect}=await import(D+"speech/queue.ts");
const CALM=!!process.env.CALM;let seed=+(process.env.SEED??1);const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; },pick=a=>a[Math.floor(rnd()*a.length)];
const stat={exec:0,runs:0,bad:{}};const bad=(k,log)=>{if(!stat.bad[k]){stat.bad[k]={n:0,log:log.slice(-(+process.env.TAIL||45))}}stat.bad[k].n++};
for(let i=0;i<+(process.env.N??3000);i++){stat.runs++;
 let st=initialState({tapMs:300,maxRecordMs:60000,approval:{answerMs:1,graceMs:1,judgeMs:1,execMs:1}}),now=0,log=[],toApp=[],toD=[],timers=new Map(),turns=[],trs=[],judges=[],running=[],cancelled=new Set(),curTurn=null;
 const app={cur:null,down:false,rec:0};const told=new Map();// actionId -> 상태
 let inbox=[],busy=false;const ev=e=>{inbox.push(e);if(busy)return;busy=true;while(inbox.length){const x=inbox.shift();log.push("→ "+JSON.stringify(x));if(x.t==="play_ended"&&x.outcome==="done")for(const h of heard.values()){if(h.q===x.id)h.qDone=true;if(h.g===x.id)h.gDone=true}if(x.t==="judged"&&x.verdict==="approve"){const h=heard.get(x.actionId);if(h)h.ok=h.answered}const r=step(st,x);st=r.state;for(const f of r.effects)fx(f)}busy=false};
 const player=new Player({engine:{id:"s",kind:"text",prepare:async()=>{}},send:m=>toApp.push(m),emit:e=>queue.handle(e),now:()=>now});const queue=new SpeechQueue({player,emit:e=>ev(e),now:()=>now});
 let pressSince=0;const appr=new Map();
 const heard=new Map();const fx=f=>{if(f.t==="enqueue"){const m=/^(a\d+) 할까요/.exec(f.text);if(m)heard.set(m[1],{q:f.id});else if(f.text.startsWith("승인으로 들었어요"))for(const h of heard.values())if(h.ok&&!h.g)h.g=f.id}if(f.t==="judge"){const h=heard.get(f.actionId);h.answered=!!h.qDone}if(f.t==="execute"){const h=heard.get(f.actionId);if(!h?.ok)bad("질문을 끝까지 듣지 않은 승인으로 실행",log);if(!h?.gDone)bad("유예 안내를 끝까지 듣기 전에 실행",log)}log.push("   "+JSON.stringify(f));applySpeechEffect(queue,f);
  if(f.t==="start_timer")timers.set(f.name,f);if(f.t==="cancel_timer")timers.delete(f.name);if(f.t==="send_turn"){turns.push(f.turnId);curTurn=f.turnId}if(f.t==="interrupt_turn"&&curTurn===f.turnId)curTurn=null;
  if(f.t==="transcribe")trs.push(f.reqId);if(f.t==="judge")judges.push(f.actionId);if(f.t==="cancel_action")cancelled.add(f.actionId);
  if(f.t==="execute"){stat.exec++;if(cancelled.has(f.actionId))bad("취소된 작업 실행",log);if(appr.get(f.actionId)!==st_press())bad("승인 뒤 누름이 있었는데 실행",log);running.push(f.actionId)}};
 let presses=0;const st_press=()=>presses;
 const appPlay=m=>{if(app.cur)bad("겹쳐 재생",log);if(app.down&&rnd()<.5){toD.push({t:"play_ended",id:m.id,at:now,outcome:"stopped"});return}app.cur=m.id;toD.push({t:"play_started",id:m.id,at:now})};
 const appStop=()=>{if(app.cur){toD.push({t:"play_ended",id:app.cur,at:now,outcome:"stopped"});app.cur=null}};
 const dA=()=>{const m=toApp.shift();if(!m)return;log.push("앱← "+JSON.stringify(m));if(m.t==="stop")appStop();else appPlay(m)};
 const dD=()=>{const m=toD.shift();if(!m)return;if(m.t==="key_down"){presses++;ev(m)}else if(m.t.startsWith("play_"))player.handle(m);else ev(m)};
 const press=()=>{if(app.down||(CALM&&rnd()<.55))return;app.down=true;const first=rnd()<.5;if(first)appStop();toD.push({t:"key_down",at:now});if(!first)appStop()};
 const release=()=>{if(!app.down)return;app.down=false;toD.push({t:"recorded",wav:"/w"+now,ms:CALM?900:pick([100,900,900,900]),peakRms:.1})};
 const fin=()=>{if(app.cur){toD.push({t:"play_ended",id:app.cur,at:now,outcome:rnd()<.93?"done":"failed"});app.cur=null}};
 let n=0,acts=0;const sent=()=>{if(curTurn)ev({t:"sentence",turnId:curTurn,id:"m"+(++n),text:"문장 "+n,source:pick(["main","main","filler"])})};
 const done=()=>{if(curTurn){const t=curTurn;curTurn=null;ev({t:pick(["turn_done","turn_done","turn_done","turn_failed"]),turnId:t,message:"x"})}};
 const stt=()=>{const r=trs.pop();if(r)ev({t:"stt_result",reqId:r,result:pick([{ok:true,text:"말",ms:1},{ok:true,text:"말",ms:1},{ok:false,reason:"no_speech"},{ok:false,reason:"engine_error"}])})};
 const judge=()=>{const a=judges.pop();if(a){const v=CALM&&rnd()<.5?"approve":pick(["approve","approve","approve","reject","ambiguous","no_speech","failed","other"]);if(v==="approve")appr.set(a,presses);ev({t:"judged",actionId:a,verdict:v})}};
 const adone=()=>{const a=running.shift();if(a)ev({t:"action_done",actionId:a,ok:rnd()<.5,message:""})};
 const fire=()=>{const k=pick([...timers.keys()]);if(k){const t=timers.get(k);timers.delete(k);ev({t:"timer",name:k,key:t.key})}};
 const A=[press,release,release,dA,dA,dA,dD,dD,dD,fin,fin,stt,stt,sent,sent,done,judge,judge,adone,()=>{if(rnd()<.4)fire()},()=>{if(rnd()<.3)ev({t:"notice",id:"n",text:"소식"})},()=>{if(CALM?acts<6:acts<3&&rnd()<.4)ev({t:"action_proposed",actionId:"a"+(++acts),question:"a"+acts+" 할까요?",label:"push"})}];
 for(let j=0;j<120;j++){now+=Math.floor(rnd()*400);pick(A)()}
 // 정리: 더 누르지 않고 모두 배달하면 쉬는 상태로 돌아와야 한다
 release();for(let j=0;j<400;j++){now+=500;dD();dA();dD();if(j%3==0)fin();dD();stt();judge();adone();if(j%5==0)done();if(j>200&&j%7==0)fire()}
 if(st.name!=="Idle"||st.speech.length||st.held||timers.size||st.proposals.length||st.notices.length||st.results.length)bad(`끝나지 않음 ${st.name}`,log);
 if(app.cur)bad("앱 재생이 남음",log);
}
console.log(JSON.stringify({runs:stat.runs,exec:stat.exec,bad:Object.fromEntries(Object.entries(stat.bad).map(([k,v])=>[k,v.n]))}));for(const[k,v]of Object.entries(stat.bad))console.log("==",k,"\n"+v.log.join("\n"));
