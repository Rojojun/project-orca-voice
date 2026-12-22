// 로그인 항목으로 도는 감시자. Orca가 켜지면 OrcaVoice.app을 앞으로 내지 않고 띄운다.
// 끄는 일은 앱이 스스로 한다. 모델과 데몬은 건드리지 않으며, Orca에는 아무것도 하지 않는다.
//   시험용: OrcaVoiceWatcher --orca-id <번들 ID> --app <앱 경로> --link <상태 파일>
import AppKit
import OrcaLink

func fail(_ m: String) -> Never {
    try? FileHandle.standardError.write(contentsOf: Data("OrcaVoiceWatcher: \(m)\n".utf8))
    exit(2)
}

var orcaID = orcaBundleID
// OrcaVoice.app/Contents/Library/LoginItems/OrcaVoiceWatcher.app
var appURL = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
var file = LinkFile.standard
var args = CommandLine.arguments.dropFirst()
while let a = args.popFirst() {
    guard let v = args.popFirst() else { fail("\(a)에 값이 없습니다") }
    switch a {
    case "--orca-id": orcaID = v
    case "--app": appURL = URL(fileURLWithPath: v)
    case "--link": file = LinkFile(URL(fileURLWithPath: v))
    default: fail("알 수 없는 옵션: \(a)")
    }
}
guard let appID = Bundle(url: appURL)?.bundleIdentifier else { fail("앱을 찾을 수 없습니다: \(appURL.path)") }
guard let lock = ProcessLock(file.url.deletingLastPathComponent().appendingPathComponent("watcher.lock")) else { exit(0) }

func note(_ m: String) {
    // 로그인 항목의 표준 오류는 보이지 않으므로 통합 로그에 남긴다.
    NSLog("OrcaVoiceWatcher: %@", m)
}

final class Watcher {
    let orca = OrcaMonitor(orcaID)
    let appID: String
    private var tracked: NSRunningApplication?
    private var ending: NSKeyValueObservation?

    init(_ id: String) { appID = id }

    func start() {
        orca.onChange = { [unowned self] now in if now != nil { launch() } }
        launch()  // 감시자보다 Orca가 먼저 켜져 있을 수 있다.
    }

    private var app: NSRunningApplication? {
        NSRunningApplication.runningApplications(withBundleIdentifier: appID).first { !$0.isTerminated }
    }

    private func launch() {
        let state = file.read()
        if let app { return track(app) }
        guard state.shouldLaunch(orca: orca.current(), appRunning: false) else { return }
        let c = NSWorkspace.OpenConfiguration()
        c.activates = false
        c.addsToRecentItems = false
        c.arguments = (state.args ?? []) + ["--with-orca"]
        if let path = state.config { c.environment = ["ORCA_VOICE_CONFIG": path] }
        note("Orca가 켜져 앱을 띄웁니다")
        NSWorkspace.shared.openApplication(at: appURL, configuration: c) { app, error in
            DispatchQueue.main.async { [self] in
                if let error { note("앱을 띄우지 못함: \(error.localizedDescription)") }
                if let app { track(app) }
            }
        }
    }

    /// 앱이 스스로 끝내는 몇 초 사이에 Orca가 다시 켜지면, 다 끝난 뒤에 다시 띄운다.
    private func track(_ app: NSRunningApplication) {
        guard tracked != app else { return }
        tracked = app
        ending = app.observe(\.isTerminated, options: [.initial, .new]) { [weak self] app, _ in
            guard app.isTerminated else { return }
            DispatchQueue.main.async {
                guard let self, self.tracked == app else { return }
                self.tracked = nil
                self.ending = nil
                if file.read().shouldRelaunch(orca: self.orca.current()) { self.launch() }
            }
        }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let watcher = Watcher(appID)
watcher.start()
app.run()
