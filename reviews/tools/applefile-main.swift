// Apple 인식만 쓰는 도구. 앱의 AppleStt.swift와 함께 swift 패키지로 빌드한다. 표준 입력의 한 줄({"reqId","wav"})마다 받아 적는다. 단축키, 마이크, 소리, 창이 없어 사용자가 앱을 쓰는 동안에도 돌릴 수 있다. 사본의 testkit/stt/app.ts에서 앱 대신 이것을 띄운다.
import Foundation
struct AppError: Error, CustomStringConvertible { let description: String; init(_ d: String) { description = d } }
func put(_ o: [String: Any]) { var d = try! JSONSerialization.data(withJSONObject: o); d.append(0x0A); FileHandle.standardOutput.write(d) }
Thread.detachNewThread {
    while let l = readLine() {
        guard let o = try? JSONSerialization.jsonObject(with: Data(l.utf8)) as? [String: Any], let id = o["reqId"] as? String, let w = o["wav"] as? String else { continue }
        AppleStt.transcribe(w, timeout: 4) { r in
            switch r {
            case .success(let t): put(["t": "apple_stt", "reqId": id, "ok": true, "text": t])
            case .failure(let e): put(["t": "apple_stt", "reqId": id, "ok": false, "error": "\(e)"])
            }
        }
    }
    exit(0)
}
dispatchMain()
