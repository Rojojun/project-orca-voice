// 엔진을 띄운 채 기다리는 프로그램. 데몬이 끝날 때 whisper-server가 남지 않는지 시험할 때 자식으로 띄운다.
// 인자: 서버 경로, 모델 경로, 끝내는 방법(wait: 밖에서 죽일 때까지, exit: 정리하지 않고 process.exit)
import { WhisperEngine } from "../../src/stt/whisper.ts";

const [, , server, model, how] = process.argv;
await new WhisperEngine({ server: server!, model: model!, idleUnloadMs: 600_000 }).prepare();
if (how === "exit") process.exit(0);
console.log("ready");
setInterval(() => {}, 1_000);
