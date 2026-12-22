// allowLocalBinding을 켰을 때 열리는 것과, Gradle이 실제로 필요로 하는 것
import { createServer } from "node:http"; import { readFileSync, writeFileSync, mkdirSync } from "node:fs"; import { execFileSync } from "node:child_process"; import type { AddressInfo } from "node:net";
import { join } from "node:path"; import { GuardLab } from "./guarded.ts";
let hits = 0; const srv = createServer((_q, r) => { hits++; r.end("other"); }); await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r)); const port = (srv.address() as AddressInfo).port;
for (const on of [false, true]) {
  const x = new GuardLab(); const s = JSON.parse(readFileSync(x.guard.settings, "utf8")); s.sandbox.network.allowLocalBinding = on; writeFileSync(x.guard.settings, JSON.stringify(s));
  writeFileSync(join(x.wt, "p.py"), `import socket,urllib.request,time\ndef t(n,f):\n  try: print(n,"됨",f())\n  except Exception as e: print(n,"막힘",type(e).__name__)\nt("다른 로컬 서버 접속",lambda: (lambda c:(c.connect(("127.0.0.1",${port})),c.send(b"GET / HTTP/1.0\\r\\n\\r\\n"),c.recv(9))[2])(socket.socket()))\nt("포트 열기",lambda: (lambda c:(c.bind(("127.0.0.1",0)),c.listen())[1])(socket.socket()))\ntime.sleep(3)\n`);
  const run = x.run(["python3 p.py"]); let net = ""; while (!net) { await new Promise((r) => setTimeout(r, 150)); const l = execFileSync("/bin/ps", ["-axww", "-o", "command="], { encoding: "utf8", maxBuffer: 1 << 26 }).split("\n").find((z) => z.includes("deny default") && z.includes(x.root) && z.includes("sandbox-exec")); if (l) net = l.replaceAll("\\012", "\n").split("\n").filter((z) => /network-(bind|inbound|outbound)|local ip|remote ip/.test(z)).join(" ; "); }
  console.log(`allowLocalBinding=${on}\n  규칙: ${net}\n  ${(await run)[0]!.text.replaceAll("\n", "\n  ")}`);
}
console.log("다른 서버가 받은 요청:", hits); srv.close();
