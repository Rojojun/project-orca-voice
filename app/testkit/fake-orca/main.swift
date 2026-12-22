// 시험용 가짜 Orca. 아무것도 하지 않고 떠 있다가 SIGTERM을 받으면 끝난다.
// NSWorkspace의 켜짐 알림은 LSUIElement 앱에는 오지 않으므로 진짜 Orca처럼 보통 앱으로 뜬다.
import AppKit

signal(SIGTERM, SIG_IGN)
let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
term.setEventHandler { exit(0) }
term.resume()
NSApplication.shared.run()
