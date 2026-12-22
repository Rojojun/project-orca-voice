// 시작점: 옵션 해석, 메뉴, 종료 신호
import AppKit
import OrcaLink

final class AppDelegate: NSObject, NSApplicationDelegate, NSMenuDelegate, NSMenuItemValidation {
    let opt: Options
    var controller: Controller?
    var signals: [DispatchSourceSignal] = []
    var activity: NSObjectProtocol?
    var lock: ProcessLock?

    init(_ o: Options) { opt = o }

    func applicationDidFinishLaunching(_ n: Notification) {
        if opt.mode == .selftest {
            do { exit(try Selftest(opt).run() ? 0 : 1) } catch { fail("\(error)") }
        }
        // 앱은 하나만 돈다. 실행 파일을 직접 띄우면 LSMultipleInstancesProhibited가 막지 못한다.
        if opt.mode == .app || opt.link != nil {
            let link = opt.link.map { URL(fileURLWithPath: $0) } ?? LinkFile.standard.url
            lock = ProcessLock(link.deletingLastPathComponent().appendingPathComponent("app.lock"))
            if lock == nil {
                try? FileHandle.standardError.write(contentsOf: Data("OrcaVoice: 이미 실행 중입니다. 메뉴 막대를 확인해 주세요.\n".utf8))
                exit(0)
            }
        }
        // 메뉴 막대 앱이 App Nap으로 느려지지 않게 한다. 맥이 잠드는 것은 막지 않는다.
        activity = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "음성 단축키 대기")
        // 시험에서는 SIGUSR1이 메뉴의 "종료"를 누른 것과 같다.
        for s in [SIGTERM, SIGINT, SIGHUP] + (opt.isTest ? [SIGUSR1] : []) {
            signal(s, SIG_IGN)
            let src = DispatchSource.makeSignalSource(signal: s, queue: .main)
            src.setEventHandler { [unowned self] in if s == SIGUSR1 { quit() } else { NSApp.terminate(nil) } }
            src.resume()
            signals.append(src)
        }
        do {
            let c = try Controller(opt)
            controller = c
            c.start(menu: menu())
        } catch { fail("\(error)") }
    }

    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let c = controller else { return .terminateNow }
        // terminateLater는 별도의 실행 루프 모드로 들어가 타이머가 멈추므로, 정리가 끝난 뒤 직접 끝낸다.
        c.quit { exit(0) }
        return .terminateCancel
    }

    private func fail(_ m: String) -> Never {
        try? FileHandle.standardError.write(contentsOf: Data("OrcaVoice: \(m)\n".utf8))
        exit(1)
    }

    private func menu() -> NSMenu {
        let m = NSMenu()
        for (title, action, key) in [
            ("데몬 다시 시작", #selector(restart), ""), ("마이크 설정 열기", #selector(mic), ""), ("기록 폴더 열기", #selector(logs), ""),
            ("종료", #selector(quit), "q"),
        ] {
            let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
            i.target = self
            m.addItem(i)
        }
        // 고를 목소리는 데몬이 알려 준다. 열 때마다 지금 상태로 채운다.
        let voice = NSMenuItem(title: "목소리", action: nil, keyEquivalent: "")
        voice.submenu = NSMenu()
        voice.submenu!.delegate = self
        m.insertItem(voice, at: 1)
        let rate = NSMenuItem(title: "속도", action: nil, keyEquivalent: "")
        rate.submenu = NSMenu(title: "rate")
        rate.submenu!.delegate = self
        m.insertItem(rate, at: 2)
        let follow = NSMenuItem(title: Lifecycle.menuTitle, action: #selector(follow), keyEquivalent: "")
        follow.target = self
        m.insertItem(follow, at: 3)
        return m
    }

    func menuNeedsUpdate(_ menu: NSMenu) {
        if menu.title == "rate" { return Self.fillRates(menu, controller?.rate ?? 1, self) }
        Self.fillVoices(menu, controller?.voices ?? [], controller?.voiceId, self)
    }

    static func fillVoices(_ menu: NSMenu, _ voices: [(id: String, name: String)], _ now: String?, _ target: AnyObject?) {
        menu.removeAllItems()
        for v in voices {
            let i = menu.addItem(withTitle: v.name, action: #selector(chooseVoice), keyEquivalent: "")
            i.target = target
            i.representedObject = v.id
            i.state = v.id == now ? .on : .off
        }
        if voices.isEmpty { menu.addItem(withTitle: "고를 수 있는 목소리가 없습니다", action: nil, keyEquivalent: "") }
    }

    static func fillRates(_ menu: NSMenu, _ now: Float, _ target: AnyObject?) {
        menu.removeAllItems()
        // 설정 파일에 목록에 없는 값을 적었어도 지금 값이 보이게 한다.
        for r in Set(Controller.rates + [now]).sorted() {
            let i = menu.addItem(withTitle: String(format: "%g배", (Double(r) * 100).rounded() / 100), action: #selector(chooseRate), keyEquivalent: "")
            i.target = target
            i.representedObject = NSNumber(value: r)
            i.state = r == now ? .on : .off
        }
    }

    @objc func chooseRate(_ i: NSMenuItem) { if let r = i.representedObject as? NSNumber { controller?.chooseRate(r.floatValue) } }
    @objc func chooseVoice(_ i: NSMenuItem) { if let id = i.representedObject as? String { controller?.chooseVoice(id) } }
    @objc func restart() { controller?.restartDaemon() }
    @objc func mic() { controller?.openMicSettings() }
    @objc func logs() { controller?.openLogs() }
    @objc func follow() { controller?.lifecycle?.toggle() }
    @objc func quit() {
        controller?.lifecycle?.userQuit()
        NSApp.terminate(nil)
    }

    /// 메뉴를 열 때마다 부른다. 로그인 항목은 시스템 설정에서도 바뀔 수 있다.
    func validateMenuItem(_ i: NSMenuItem) -> Bool {
        guard i.action == #selector(follow) else { return true }
        i.state = controller?.lifecycle?.menuState ?? .off
        i.toolTip = i.state == .mixed ? "시스템 설정 > 일반 > 로그인 항목에서 허용해야 합니다" : nil
        return controller?.lifecycle?.canToggle ?? false
    }
}

// 설정을 따로 쓰는 사본(scripts/make-jackson.sh)은 어떻게 켜도 그 설정을 쓴다. 데몬과 감시자에도 이 값이 간다.
if let c = Bundle.main.object(forInfoDictionaryKey: "OrcaVoiceConfig") as? String { setenv("ORCA_VOICE_CONFIG", c, 0) }

let options: Options
do { options = try Options.parse(Array(CommandLine.arguments.dropFirst())) } catch {
    try? FileHandle.standardError.write(contentsOf: Data("OrcaVoice: \(error)\n\(Options.usage)\n".utf8))
    exit(2)
}
// 시험이 설정을 빠뜨려도 사용자의 단축키를 차지하거나 사용자의 기록에 쓰지 않게 한다.
if options.isTest, ProcessInfo.processInfo.environment["ORCA_VOICE_CONFIG"] == nil {
    try? FileHandle.standardError.write(contentsOf: Data("OrcaVoice: 시험 방식에는 ORCA_VOICE_CONFIG가 필요합니다. 사용자의 설정으로 시험하지 않습니다.\n".utf8))
    exit(2)
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let delegate = AppDelegate(options)
app.delegate = delegate
app.run()
