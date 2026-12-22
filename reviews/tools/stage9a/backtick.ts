// 백틱 바로 뒤에 표시가 붙은 경우. D=<사본의 daemon> node backtick.ts
const D = process.env.D + "/"; const { Channel } = await import(D + "src/speech/channel.ts"), { speakable } = await import(D + "src/speech/speakable.ts");
for (const s of [
  "포트를 쓰는 것부터 찾습니다.\n<note title=\"명령\">\n`lsof -i :8080`</note>\n화면에 명령을 적었습니다.",
  "포트를 쓰는 것부터 찾습니다.\n<note title=\"명령\">\n```sh\nlsof -i :8080\n```</note>\n화면에 명령을 적었습니다. 볼륨은 되살릴 수 없습니다.",
  "바꾼 파일은 `src/a.ts`<note title=\"파일\">\n- a\n</note>\n화면에 적었습니다.",
]) { const c = new Channel(), o = [...c.push(s), ...c.flush()]; console.log("\n음성:", o.filter((x: any) => x.t === "sentence").map((x: any) => speakable(x.text)), "\n글:", o.filter((x: any) => x.t === "note").map((x: any) => x.body)); }
