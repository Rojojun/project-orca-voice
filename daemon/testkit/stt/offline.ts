// 네트워크를 막은 샌드박스 안에서 돌린다. 밖으로 나갈 수 없음을 확인한 뒤 인식 결과를 JSON으로 적는다.
// 인자: 서버 경로, 모델 경로, WAV
import { connect } from "node:net";
import { WhisperEngine } from "../../src/stt/whisper.ts";

const [, , server, model, wav] = process.argv;
const outside = await new Promise<string>((resolve) => {
  const s = connect({ host: "1.1.1.1", port: 443, timeout: 3_000 });
  const done = (r: string): void => {
    s.destroy();
    resolve(r);
  };
  s.on("connect", () => done("connected"));
  s.on("timeout", () => done("timeout"));
  s.on("error", (e: NodeJS.ErrnoException) => done(e.code ?? e.message));
});
const engine = new WhisperEngine({ server: server!, model: model!, idleUnloadMs: 600_000 });
await engine.prepare(); // 처음 띄울 때는 GPU 코드를 컴파일하느라 인식 제한 시간(8초)을 넘길 수 있다.
const result = await engine.transcribe(wav!, { mode: "command", terms: [], signal: new AbortController().signal });
await engine.dispose();
console.log(JSON.stringify({ outside, result }));
