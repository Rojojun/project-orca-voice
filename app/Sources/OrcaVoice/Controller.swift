// 앱의 중심: 단축키, 녹음, 재생, 표시를 데몬 메시지와 잇는다. 모두 메인 스레드에서 돈다.
import AVFoundation
import AppKit
import OrcaLink

final class Controller {
    private let opt: Options
    private let cfg: LocalConfig
    private let dataDir: URL
    private let project: String
    private let recordings: URL
    let hotkey = Hotkey()
    /// Orca와 함께 켜고 끄기. 시험에서는 --link를 준 때에만 있다.
    private(set) var lifecycle: Lifecycle?
    private let player: Player
    private let chime: Chime
    private var hud: Hud!

    private var link: PipeLink?
    private var daemon: DaemonProcess?
    private var policy = RestartPolicy()
    private var lastFatal: String?
    private var heart = Heartbeat()
    private var heartTimer: Timer?
    private var pings = 0
    /// 데몬이 꺼져 다시 띄우는 중. lost면 하던 대화가 끊겼다.
    private var restarting: Restarting?
    private struct Restarting { var lost: Bool }
    /// 처음 켰을 때의 안내. 준비되면 말하고, 끝까지 들려주었는지를 넘긴다.
    private var introduction: ((Bool) -> Void)?
    private var ready = false
    private var maxRecordMs = 60000.0
    /// 이보다 짧게 눌렀다 떼면 톡이다. 데몬과 같은 값을 쓴다.
    private var tapMs = 300.0
    private var lastMicStatus = ""

    /// 누름부터 recorded를 보낼 때까지.
    private final class Session {
        let recorder: Recorder
        let downAt: Double
        var releasedAt: Double?  // 뗀 시각. 녹음은 이보다 releaseTailMs 뒤에 끝난다.
        var endAt: Double?
        var ticked = false       // 신호를 이미 냈다.
        var tapAt: Double?       // 톡 눌렀다 뗀 시각. 데몬이 이어 들을지 답할 때까지 계속 녹음한다.
        var hands = false        // 톡 눌러 말하는 중(D15)
        var silent = false
        var quietMs: Double?     // 말끝부터 끝났다고 판단하기까지
        init(_ r: Recorder, _ at: Double) {
            recorder = r
            downAt = at
        }
    }
    /// 말끝을 말하면서 키를 떼도 "하지 마"가 잘리지 않게 더 녹음하는 시간.
    private static let releaseTailMs = 250.0
    /// 뗀 뒤 이때까지 녹음이 끝나지 않으면 짧은 신호를 먼저 낸다(D32의 0.2초에서 장치의 지연을 뺐다).
    private static let tickMs = 130.0
    private var lastSession: Session?
    private var recording: Session?   // 녹음 중. 뗀 뒤 더 녹음하는 동안도 포함한다.
    private var finishing: Session?   // 끝의 소리를 기다리는 중(최대 0.25초)
    private var outbox: [Message] = []  // finishing 동안 생긴 메시지. recorded 뒤에 보내 순서를 지킨다.
    private var heldAt: Double?
    /// 톡 눌러 말한 것이 저절로 끝난 때. 바로 뒤의 톡은 끝내려고 누른 것이라 취소로 보지 않는다.
    private var autoEndedAt = -Double.infinity
    private static let lateTapMs = 700.0
    /// 그런 때에 눌러, 톡인지 새로 말하려는 것인지 아직 모르는 누름. 소리는 처음부터 녹음해 둔다.
    private var early: Session?
    private var muteRelease = false   // 데몬에 알리지 않은 누름의 뗌도 알리지 않는다.
    private var ownWavs: Set<URL> = []

    private var quitting = false
    private var finished = false
    private var onQuit: (() -> Void)?
    private var pendingStt = 0
    private var pendingKeys = 0
    private var micTimer: Timer?

    init(_ opt: Options) throws {
        self.opt = opt
        cfg = LocalConfig.load()
        let temp = URL(fileURLWithPath: NSTemporaryDirectory())
        let testDir = temp.appendingPathComponent("orca-voice-test").path
        // 시험은 명시하지 않으면 사용자의 데이터 폴더에 쓰지 않는다.
        let dir = opt.dataDir ?? cfg.dataDir ?? (opt.isTest ? testDir : LocalConfig.defaultDataDir)
        dataDir = URL(fileURLWithPath: expandHome(dir))
        project = opt.project ?? Bundle.main.object(forInfoDictionaryKey: "OrcaVoiceProjectDir") as? String ?? FileManager.default.currentDirectoryPath
        recordings = temp.appendingPathComponent("orca-voice-recordings")
        let volume: Float = opt.isTest && !opt.audible ? 0 : 1
        player = Player(volume: volume)
        chime = Chime(volume: volume * 0.4)
        try FileManager.default.createDirectory(at: recordings, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
    }

    // MARK: 시작

    func start(menu: NSMenu) {
        Log.shared.echo = opt.isTest
        Log.shared.open(dir: dataDir)
        hud = Hud(visible: !opt.isTest || opt.showHud, menu: menu)
        log("app_start", ["pid": Int(getpid()), "version": appVersion, "mode": "\(opt.mode)", "mic": micStatus, "voice": player.voice?.identifier ?? "none"])
        player.onStarted = { [weak self] id, at in self?.playStarted(id, at) }
        player.onEnded = { [weak self] id, at, o in self?.playEnded(id, at, o) }
        player.warmUp { log("tts_warm", ["ms": Int($0)]) }
        hotkey.onKey = { [weak self] down, at in self?.key(down, at) }
        registerHotkey(cfg.hotkey)
        lastMicStatus = micStatus
        micTimer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in self?.checkMicStatus() }
        if !opt.isTest {
            removeStaleRecordings()
            // 권한 창은 앱을 앞으로 가져온다. Orca와 함께 켜졌을 때는 처음 말하려고 누를 때 묻는다.
            if !opt.withOrca, micStatus == "undetermined" { requestMic() }
        }
        switch opt.mode {
        case .stdioTest:
            attach(PipeLink(read: 0, write: 1))
            link?.onClosed = { [weak self] in self?.stdinClosed() }
            link?.startReading()
        case .measure:
            ready = true
            hud.show(.idle, "측정 방식: \(cfg.hotkey)를 누른 채 말해 보세요", hideAfter: 6)
            simulateKeys()
        default:
            startLifecycle()
            startDaemon()
        }
    }

    private func startLifecycle() {
        guard opt.mode == .app || opt.link != nil else { return }
        let l = Lifecycle(
            file: opt.link.map { LinkFile(URL(fileURLWithPath: $0)) } ?? .standard, item: WatcherLoginItem.forInstalledApp(opt),
            orcaID: opt.orcaID ?? orcaBundleID, follower: opt.link == nil ? Follower() : Follower(grace: 3, busy: 6))
        l.isBusy = { [weak self] in self?.isBusy ?? false }
        l.onQuit = { NSApp.terminate(nil) }
        l.onNotice = { [weak self] title, text in self?.hud.show(.error, text, title: title, hideAfter: 10) }
        hud.onChange = { [weak l] in DispatchQueue.main.async { l?.check() } }
        l.onIntroduce = { [weak self] done in self?.introduction = done }
        lifecycle = l
        var args: [String] = []
        if let p = opt.project { args += ["--project", p] }
        if let d = opt.dataDir { args += ["--data-dir", d] }
        l.start(args: opt.isTest ? nil : args, config: ProcessInfo.processInfo.environment["ORCA_VOICE_CONFIG"], byWatcher: opt.withOrca)
    }

    private var isBusy: Bool {
        recording != nil || finishing != nil || early != nil || player.isPlaying || ![.idle, .preparing, .error].contains(hud.state)
    }

    private var appVersion: String { Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0" }

    private func attach(_ l: PipeLink) {
        link = l
        l.onMessage = { [weak self, weak l] m in if let self, let l, self.link === l { self.receive(m) } }
        l.send(["t": "hello", "proto": 1, "appVersion": appVersion, "mic": micStatus, "more": true, "rate": true, "heard": true, "ping": true])
    }

    private func startDaemon() {
        guard !quitting else { return }
        if opt.withOrca { hud.mark(.preparing) } else { hud.show(.preparing) }
        do {
            let d = try DaemonProcess(node: cfg.node, project: project, stderr: dataDir.appendingPathComponent("daemon-stderr.log"))
            daemon = d
            d.onExit = { [weak self, weak d] code in if let self, let d, self.daemon === d { self.daemonExited("종료 코드 \(code)") } }
            log("daemon_start", ["pid": Int(d.pid)])
            attach(d.link)
        } catch { daemonExited("\(error)") }
    }

    /// 데몬이 핑에 답할 수 있다고 알렸을 때부터 묻는다. 옛 데몬에는 묻지 않는다.
    private func startHeartbeat() {
        heart = Heartbeat()
        heartTimer?.invalidate()
        heartTimer = Timer.scheduledTimer(withTimeInterval: Heartbeat.everySec, repeats: true) { [weak self] _ in
            guard let self, let d = self.daemon, !self.quitting else { return }
            if self.heart.beat() {
                log("daemon_hung", ["pid": Int(d.pid)])
                self.heartTimer?.invalidate()
                return d.killHung()  // 뒤는 daemonExited가 한다.
            }
            self.pings += 1
            self.link?.send(["t": "ping", "n": self.pings])
        }
    }

    private static let brokenText = "음성 처리 프로그램이 계속 꺼져서 멈췄습니다."

    private func daemonExited(_ why: String) {
        log("daemon_exit", ["message": why])
        heartTimer?.invalidate()
        let lost = isBusy
        daemon = nil
        link = nil
        ready = false
        if quitting { return finishQuit() }
        cancelRecording()
        player.stop()
        guard let delay = policy.nextDelay(now: nowMs() / 1000) else {
            log("daemon_give_up", ["message": lastFatal ?? why])
            hud.show(.error, lastFatal ?? why, title: "데몬이 멈췄습니다")
            chime.play("error")
            restarting = nil
            player.play(id: "local:daemon", text: "\(lastFatal ?? Self.brokenText) 고친 뒤에 메뉴 막대에서 데몬 다시 시작을 눌러 주세요.")
            return
        }
        log("daemon_restart_wait", ["seconds": delay])
        hud.show(.preparing, "다시 연결하고 있습니다")
        // 되풀이해 꺼질 때마다 말하지 않는다.
        if restarting == nil { player.play(id: "local:restart", text: "음성 처리 프로그램이 멈춰 다시 켜고 있습니다.") }
        restarting = Restarting(lost: lost || restarting?.lost == true)
        DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in if self?.daemon == nil { self?.startDaemon() } }
    }

    /// 메뉴의 "데몬 다시 시작". 돌고 있는 데몬은 건드리지 않는다.
    func restartDaemon() {
        guard opt.mode != .measure, daemon == nil, !quitting else { return }
        policy.reset()
        lastFatal = nil
        startDaemon()
    }

    /// 메뉴의 "목소리". 데몬이 다음 문장부터 바꾸고 설정에 적은 뒤, 바뀐 목소리를 알려 준다.
    private(set) var voices: [(id: String, name: String)] = []
    private(set) var voiceId: String?
    /// 메뉴의 "속도"
    static let rates: [Float] = [0.8, 0.9, 1, 1.15, 1.3, 1.45, 1.6]
    var rate: Float { player.rate }
    private func setRate(_ r: Float) { player.rate = min(max(r, 0.8), 1.6) }
    func chooseRate(_ r: Float) { send(["t": "rate", "rate": (Double(r) * 100).rounded() / 100]) }
    func chooseVoice(_ id: String) { send(["t": "voice", "id": id]) }

    func openLogs() { NSWorkspace.shared.open(dataDir) }

    // MARK: 데몬에서 온 메시지

    private func receive(_ m: Message) {
        let t = m["t"] as? String ?? ""
        let id = m["id"] as? String
        switch t {
        case "config":
            if let s = m["hotkey"] as? String { registerHotkey(s) }
            if let n = (m["maxRecordMs"] as? NSNumber)?.doubleValue, n > 0 { maxRecordMs = n }
            if let n = (m["tapMs"] as? NSNumber)?.doubleValue, n > 0 { tapMs = n }
            if let v = m["voice"] as? String { player.voiceSetting = v }
            if let list = m["voices"] as? [Message] {
                voices = list.compactMap { v in (v["id"] as? String).flatMap { id in (v["name"] as? String).map { (id, $0) } } }
            }
            if let v = m["voiceId"] as? String { voiceId = v }
            if let r = (m["rate"] as? NSNumber)?.floatValue { setRate(r) }
            if m["ping"] as? Bool == true { startHeartbeat() }
            log("config", ["voice": player.voice?.identifier ?? "none", "maxRecordMs": Int(maxRecordMs)])
        case "pong": heart.answered()
        case "ready":
            guard !ready else { return }
            ready = true
            lastFatal = nil
            log("ready")
            if hud.state == .preparing { hud.show(.idle) }
            if let r = restarting {
                restarting = nil
                log("daemon_back", ["lost": r.lost])
                sayLocal("local:ready", r.lost ? "다시 준비됐습니다. 조금 전 말씀은 다시 해 주세요." : "다시 준비됐습니다.")
            } else if introduction != nil {
                sayLocal(Self.introID, Self.introText)
            }
            simulateKeys()
        case "play":
            guard let id, let text = m["text"] as? String else { return missing(t, id) }
            if refusePlayback(id) { return }
            player.play(id: id, text: text)
        case "play_audio":
            guard let id, let wav = m["wav"] as? String else { return missing(t, id) }
            let more = m["more"] as? Bool ?? false
            if player.isDropped(id) { return log("play_dropped", ["id": id]) }
            if refusePlayback(id) {
                if more { player.drop(id) }
                return
            }
            player.play(id: id, wav: wav, more: more)
        case "stop": player.stop()
        case "listen": listen((m["at"] as? NSNumber)?.doubleValue ?? 0, m["on"] as? Bool ?? false)
        case "rate":
            if let r = (m["rate"] as? NSNumber)?.floatValue { setRate(r) }
            log("rate", ["rate": Double(player.rate)])
        case "voice":
            if let id { voiceId = id }
            log("voice", ["id": voiceId ?? "none"])
        case "apple_stt":
            guard let req = m["reqId"] as? String else { return missing(t, nil) }
            guard let wav = m["wav"] as? String else {
                return send(["t": "apple_stt", "reqId": req, "ok": false, "error": "wav가 없습니다"])
            }
            appleStt(req, wav)
        case "hud":
            let raw = m["state"] as? String ?? ""
            let text = m["text"] as? String
            log("hud", ["state": raw])
            // 녹음하는 동안의 표시는 앱이 정한다. 늦게 온 "말하는 중"이 "듣는 중"을 덮지 않게 한다.
            if recording != nil, HudState(daemon: raw) != .listening { return }
            if let s = HudState(daemon: raw) {
                if s == .listening, recording == nil { return }  // 마이크가 닫혀 있는데 "듣는 중"이라고 하지 않는다.
                hud.show(s, text)
            } else {
                log("unknown_hud_state", ["state": raw])
                hud.show(hud.state, text, title: raw)
            }
        case "sound":
            let name = m["name"] as? String ?? ""
            log("sound", ["name": name])
            // 첫 버퍼 때 앱이 이미 냈다.
            if name == "heard" { return tick(lastSession) }
            if recording != nil, ["listen", "listening", "start"].contains(name.lowercased()) { return }
            chime.play(name)
        case "activate": activate(m["bundleId"] as? String ?? "")
        case "error":
            let msg = m["message"] as? String ?? ""
            log("daemon_error", ["code": m["code"] as? String ?? "", "message": msg, "fatal": m["fatal"] as? Bool ?? false])
            if m["fatal"] as? Bool == true { lastFatal = msg }
            hud.show(.error, msg, hideAfter: 8)
        case "bye":
            log("bye")
            if quitting || opt.mode == .stdioTest { finishQuit() }
        default: log("unknown_message", ["t": t])
        }
    }

    static let introID = "local:intro"
    static let introText = "준비됐습니다. 이제부터 Orca를 켜고 끄면 저도 함께 켜지고 꺼집니다. 원하지 않으시면 메뉴 막대에서, Orca와 함께 켜고 끄기를 꺼 주세요."

    /// 앱이 직접 하는 말. 앞의 말이 아직 나오고 있으면 끝난 뒤에 한다. 사용자가 말하기 시작했으면 하지 않는다.
    private func sayLocal(_ id: String, _ text: String) {
        if player.isPlaying { return DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { [weak self] in self?.sayLocal(id, text) } }
        guard ready, !quitting, !isBusy else {
            if id == Self.introID { introduced(false) }
            return
        }
        player.play(id: id, text: text)
    }

    private func introduced(_ heard: Bool) {
        let done = introduction
        introduction = nil
        done?(heard)
    }

    private func missing(_ t: String, _ id: String?) {
        log("bad_message", ["t": t])
        if let id { send(["t": "play_ended", "id": id, "at": Int(nowMs()), "outcome": Outcome.failed.rawValue]) }
    }

    /// 듣는 동안에는 소리를 내지 않는다. 누르기 직전에 데몬이 보낸 문장이 늦게 올 수 있다.
    private func refusePlayback(_ id: String) -> Bool {
        guard recording != nil else { return false }
        log("play_refused_while_listening", ["id": id])
        playEnded(id, nowMs(), .stopped)
        return true
    }

    private func playStarted(_ id: String, _ at: Double) {
        log("play_started", ["id": id, "at": Int(at), "outputDelayMs": round4(player.outputDelayMs)])
        if !id.hasPrefix("local:") { send(["t": "play_started", "id": id, "at": Int(at)]) }
    }

    private func playEnded(_ id: String, _ at: Double, _ o: Outcome) {
        log("play_ended", ["id": id, "at": Int(at), "outcome": o.rawValue])
        if id == Self.introID { introduced(o == .done) }
        if !id.hasPrefix("local:") { send(["t": "play_ended", "id": id, "at": Int(at), "outcome": o.rawValue]) }
        exitIfDrained()
    }

    private func appleStt(_ req: String, _ wav: String) {
        pendingStt += 1
        let t0 = nowMs()
        AppleStt.transcribe(wav, timeout: 10) { [weak self] r in
            guard let self else { return }
            self.pendingStt -= 1
            var m: Message = ["t": "apple_stt", "reqId": req]
            switch r {
            case .success(let s):
                m["ok"] = true
                m["text"] = s
            case .failure(let e):
                m["ok"] = false
                m["error"] = "\(e)"
            }
            log("apple_stt", ["reqId": req, "ok": m["ok"]!, "ms": Int(nowMs() - t0)])
            self.send(m)
            self.exitIfDrained()
        }
    }

    private func activate(_ bundle: String) {
        log("activate", ["bundleId": bundle, "skipped": opt.isTest])
        guard !opt.isTest else { return }
        guard let u = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundle) else { return log("activate_failed", ["bundleId": bundle]) }
        let c = NSWorkspace.OpenConfiguration()
        c.activates = true
        NSWorkspace.shared.openApplication(at: u, configuration: c) { _, e in
            if let e { log("activate_failed", ["bundleId": bundle, "message": "\(e)"]) }
        }
    }

    private func send(_ m: Message) {
        if finishing != nil { outbox.append(m) } else { link?.send(m) }
    }

    private func flushOutbox() {
        let q = outbox
        outbox = []
        q.forEach { link?.send($0) }
    }

    // MARK: 마이크 권한

    private var micStatus: String { opt.simulatedMicStatus ?? (opt.fakeMic != nil ? "granted" : MicPermission.status) }

    private func checkMicStatus() {
        let s = micStatus
        guard s != lastMicStatus else { return }
        lastMicStatus = s
        log("mic_status", ["status": s])
        send(["t": "mic", "status": s])
    }

    private func requestMic() {
        log("mic_request")
        NSApp.activate()  // 메뉴 막대 앱의 권한 창이 다른 창 뒤에 숨지 않게 한다.
        AVCaptureDevice.requestAccess(for: .audio) { [weak self] _ in DispatchQueue.main.async { self?.checkMicStatus() } }
    }

    func openMicSettings() {
        NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone")!)
    }

    /// 마이크를 쓸 수 없을 때. 안내 음성은 mic 메시지를 받은 데몬이 말한다.
    private func micUnavailable(_ status: String) {
        lastMicStatus = status
        log("mic_unavailable", ["status": status])
        send(["t": "mic", "status": status])
        hud.show(.error, "시스템 설정 > 개인정보 보호 및 보안 > 마이크", title: "마이크 권한이 필요합니다", hideAfter: 8)
        if opt.isTest { return log("mic_settings_skipped") }
        if status == "undetermined" { return requestMic() }
        if link == nil { player.play(id: "local:mic", text: "마이크 권한이 필요합니다.") }
        openMicSettings()
    }

    /// 권한은 있는데 열지 못했을 때. 데몬이 권한 문제와 구별하도록 status를 failed로 보내고 이유는 audio_failed로 알린다.
    private func micFailed(_ s: Session, _ why: String) {
        s.recorder.cancel()
        if finishing === s { finishing = nil }
        if recording === s { recording = nil }
        log("mic_failed", ["message": why])
        // 이 실패는 다음 누름보다 먼저 일어난 일이므로 쌓인 메시지보다 먼저 보낸다.
        link?.send(["t": "mic", "status": "failed"])
        link?.send(["t": "error", "code": "audio_failed", "message": why, "fatal": false])
        flushOutbox()
        if recording == nil { hud.show(.error, why, title: "마이크를 열지 못했습니다", hideAfter: 6) }
        chime.play("error")
        exitIfDrained()
    }

    // MARK: 누름과 뗌

    private func registerHotkey(_ s: String) {
        do {
            try hotkey.register(s)
            log("hotkey_registered", ["hotkey": s])
        } catch {
            log("hotkey_failed", ["message": "\(error)"])
            send(["t": "error", "code": "hotkey_failed", "message": "\(error)", "fatal": false])
            hud.show(.error, "\(error)", title: "단축키를 쓸 수 없습니다", hideAfter: 8)
        }
    }

    func key(_ down: Bool, _ at: Double) { down ? press(at) : release(at) }

    private func press(_ at: Double) {
        // 녹음 중의 누름은 반복 입력이다. 녹음이 끝났는데 뗌을 못 받은 경우에는 새 누름으로 본다.
        if heldAt != nil, recording != nil || early != nil { return }
        heldAt = at
        muteRelease = false
        lifecycle?.used()
        log("key_down", ["at": Int(at), "ready": ready])
        guard ready, !quitting else {
            muteRelease = true
            if daemon == nil, link == nil, opt.mode != .measure, hud.state == .error { return chime.play("error") }
            hud.show(.preparing, nil, hideAfter: 3)
            return chime.play("not_ready")
        }
        if let s = recording {
            // 톡 눌러 말하는 중에 다시 눌렀다. 떼면 길게 눌렀다 뗀 때처럼 끝난다.
            if s.hands { return s.recorder.pauseEnd() }
            // 뗀 뒤 더 녹음하던 중이면 바로 끝낸다. 그 recorded가 이번 누름보다 먼저 간다.
            if let t = s.tapAt { send(["t": "key", "down": false, "at": Int(t)]) }
            finishRecording(s, at: at)
        }
        if at - autoEndedAt < Self.lateTapMs, micStatus == "granted" {
            let s = makeSession(at)
            early = s
            afterExactly(max(0, at + tapMs - nowMs()) / 1000) { [weak self] in
                guard let self, self.early === s else { return }
                self.early = nil
                self.begin(at, s)  // 길게 누르고 있다. 새로 말하는 것이다.
            }
            return
        }
        begin(at, nil)
    }

    private func begin(_ at: Double, _ started: Session?) {
        // 누름을 먼저 알린다. 순서가 바뀌면 데몬이 문장이 끝난 줄 알고 다음 문장을 보낼 수 있다.
        send(["t": "key", "down": true, "at": Int(at)])
        player.stop()
        let status = micStatus
        guard status == "granted" else { return micUnavailable(status) }
        startRecording(started ?? makeSession(at), early: started != nil)
    }

    /// 마이크를 열고 녹음을 시작한다. 표시와 신호음은 startRecording을 부른 뒤에 나온다.
    private func makeSession(_ at: Double) -> Session {
        let url = recordings.appendingPathComponent("rec-\(UUID().uuidString).wav")
        ownWavs.insert(url)
        let source: MicSource
        if let f = opt.fakeMic { source = FileMic(URL(fileURLWithPath: f), chunk: 0.1) } else if opt.isTest { source = ClosedMic() } else { source = EngineMic() }
        let r = Recorder(source: source, url: url)
        let s = Session(r, at)
        r.onFirstBuffer = { [weak self] arrived, capture in
            log(
                "mic_first_buffer",
                ["at": Int(arrived), "captureStartAt": Int(capture), "sinceKeyMs": Int(arrived - at), "captureSinceKeyMs": Int(capture - at)])
            if let self, self.recording === s { self.listening(s) }
        }
        r.onFailure = { [weak self] why in
            guard let self, self.recording === s || self.finishing === s else { return }
            self.micFailed(s, why)
        }
        r.start()
        return s
    }

    private func listening(_ s: Session) {
        hud.show(.listening, s.hands ? Self.handsHint : nil)
        chime.play("listen")
        s.recorder.chimed(at: nowMs())
        player.wake()
    }
    private static let handsHint = "말씀이 끝나면 저절로 마칩니다. 다시 톡 누르면 바로 마칩니다."

    private func startRecording(_ s: Session, early: Bool) {
        let at = s.downAt
        recording = s
        // 이미 소리가 들어오고 있었다면(early) 첫 버퍼 알림은 지나갔다.
        if early { s.recorder.hasAudio { [weak self] in if $0, let self, self.recording === s { self.listening(s) } } }
        let limit = max(0, maxRecordMs - (nowMs() - at)) / 1000
        afterExactly(limit) { [weak self] in
            guard let self, self.recording === s else { return }
            log("max_record", ["ms": Int(self.maxRecordMs)])
            if s.hands { self.send(["t": "key", "down": false, "at": Int(nowMs())]) }
            self.finishRecording(s, at: at + self.maxRecordMs)
        }
    }

    private func release(_ at: Double) {
        guard let downAt = heldAt else { return }
        heldAt = nil
        log("key_up", ["at": Int(at), "holdMs": Int(at - downAt)])
        if muteRelease { return }
        if let s = early {
            early = nil
            s.recorder.cancel()
            return log("late_tap", ["sinceEndMs": Int(downAt - autoEndedAt)])
        }
        if let s = recording, !s.hands, at - downAt < tapMs { return tapped(s, at) }
        send(["t": "key", "down": false, "at": Int(at)])
        guard let s = recording else { return }
        s.releasedAt = at
        lastSession = s
        hud.show(.transcribing)
        s.recorder.whenQuiet(releasedAt: at) { [weak self] end in
            guard let self, self.recording === s else { return }
            self.finishRecording(s, at: end)
        }
        afterExactly(max(0, at + Self.tickMs - nowMs()) / 1000) { [weak self] in
            guard let self, self.recording === s else { return }
            s.recorder.hasSpeech { if $0, self.heldAt == nil { self.tick(s) } }
        }
        let end = at + Self.releaseTailMs
        afterExactly(max(0, end - nowMs()) / 1000) { [weak self] in
            guard let self, self.recording === s else { return }
            self.finishRecording(s, at: end)
        }
    }

    // MARK: 톡 눌러 말하기

    /// 톡의 뜻(듣기 시작 또는 멈춤)은 데몬의 상태 기계가 정한다. 답을 기다리는 동안에도 녹음은 이어진다.
    private func tapped(_ s: Session, _ at: Double) {
        s.releasedAt = at
        s.tapAt = at
        if opt.mode == .measure { return listen(at.rounded(.down), true) }
        send(["t": "tap", "at": Int(at)])
        afterExactly(1) { [weak self] in
            guard let self, self.recording === s, !s.hands, s.tapAt == at else { return }
            log("listen_timeout")
            self.listen(at.rounded(.down), false)
        }
    }

    private func listen(_ at: Double, _ on: Bool) {
        guard let s = recording, !s.hands, let tapAt = s.tapAt, tapAt.rounded(.down) == at else { return log("late_listen") }
        log("listen", ["on": on])
        guard on else {
            send(["t": "key", "down": false, "at": Int(tapAt)])
            return finishRecording(s, at: tapAt)
        }
        s.hands = true
        s.releasedAt = nil
        if hud.state == .listening { hud.show(.listening, Self.handsHint) }
        s.recorder.watchEnd { [weak self] verdict, sinceSpeech in
            guard let self, self.recording === s, self.heldAt == nil else { return }
            let now = nowMs()
            s.releasedAt = now
            s.silent = verdict == .silent
            if !s.silent {
                s.quietMs = sinceSpeech
                self.autoEndedAt = now
                self.lastSession = s
            }
            log("listen_end", ["silent": s.silent, "sinceSpeechMs": Int(sinceSpeech)])
            self.send(["t": "key", "down": false, "at": Int(now)])
            self.finishRecording(s, at: now, trim: true)
        }
        // 마이크가 열리지 않으면 말끝도 알 수 없다. 60초를 기다리지 않는다.
        afterExactly(3) { [weak self] in
            guard let self, self.recording === s else { return }
            s.recorder.hasAudio { if !$0, self.recording === s { self.micFailed(s, "마이크에서 소리가 들어오지 않습니다") } }
        }
    }

    /// 말을 들었다는 신호. 한 번 말할 때 한 번만 낸다.
    private func tick(_ s: Session?) {
        guard let s, !s.ticked, heldAt == nil else { return }
        s.ticked = true
        guard let at = player.tick() else { return }
        s.recorder.ticked(at: at)
        log("tick", ["at": Int(at), "sinceKeyUpMs": Int(at - (s.releasedAt ?? at)), "outputDelayMs": round4(player.outputDelayMs)])
    }

    /// trim이면 이미 들어온 소리로 바로 끝낸다. 말끝을 정한 뒤의 소리는 기다릴 필요가 없다.
    private func finishRecording(_ s: Session, at: Double, trim: Bool = false) {
        recording = nil
        // 앞 녹음의 마무리가 아직이면 끝난 뒤에 이어서 한다.
        if let prev = finishing, prev !== s {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.01) { [weak self] in self?.finishRecording(s, at: at, trim: trim) }
            return
        }
        finishing = s
        s.endAt = at
        let ms = (s.releasedAt ?? at) - s.downAt  // 누르고 있던 시간. 데몬이 탭인지 가릴 때 쓴다.
        if heldAt == nil || ms >= maxRecordMs { hud.show(ms < tapMs || s.silent ? .idle : .transcribing) }
        s.recorder.finish(releasedAt: at, trim: trim) { [weak self] r in
            guard let self, self.finishing === s else { return }
            switch r {
            case .failure(let e): self.micFailed(s, "\(e)")
            case .success(let rec) where rec.frames == 0 && ms >= 1000: self.micFailed(s, "마이크에서 소리가 들어오지 않습니다")
            case .success(let rec): self.recorded(s, rec, ms)
            }
        }
        // 장치가 응답하지 않으면 마무리가 영영 오지 않는다.
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
            guard let self, self.finishing === s else { return }
            self.micFailed(s, "마이크가 응답하지 않습니다")
        }
    }

    private func recorded(_ s: Session, _ r: Recording, _ ms: Double) {
        finishing = nil
        var f: [String: Any] = [
            "keyDownAt": Int(s.downAt), "keyUpAt": Int(s.releasedAt ?? s.endAt ?? 0), "holdMs": Int(ms), "audioMs": Int(Double(r.frames) / Recorder.rate * 1000),
            "peakRms": round4(r.peakRms), "releaseToRecordedMs": Int(nowMs() - (s.releasedAt ?? s.endAt ?? 0)),
        ]
        if let a = r.firstBufferAt {
            f["micFirstBufferAt"] = Int(a)
            f["keyToFirstBufferMs"] = Int(a - s.downAt)
        }
        if let c = r.captureStartAt { f["keyToCaptureStartMs"] = Int(c - s.downAt) }
        if let o = r.speechOnsetMs { f["speechOnsetMs"] = Int(o) }
        if s.hands { f["hands"] = true }
        if let q = s.quietMs { f["sinceSpeechMs"] = Int(q) }
        log("utterance", f)
        if opt.mode == .measure { return measured(r, f) }
        var m: Message = ["t": "recorded", "wav": r.wav.path, "ms": Int(ms), "peakRms": round4(r.peakRms)]
        if s.silent { m["silent"] = true }
        if let q = s.quietMs { m["quietMs"] = Int(q) }
        link?.send(m)
        flushOutbox()
        exitIfDrained()
    }

    private func round4(_ v: Double) -> Double { (v * 10000).rounded() / 10000 }

    private func cancelRecording() {
        (recording ?? finishing)?.recorder.cancel()
        finishing?.recorder.cancel()
        early?.recorder.cancel()
        early = nil
        recording = nil
        finishing = nil
        outbox = []
        if heldAt != nil { muteRelease = true }
    }

    // MARK: 측정 방식

    /// 마지막 녹음 하나만 남겨 첫 음절이 잘렸는지 들어 볼 수 있게 한다.
    private func measured(_ r: Recording, _ f: [String: Any]) {
        let dir = dataDir.appendingPathComponent("measure")
        let last = dir.appendingPathComponent("last.wav")
        let fm = FileManager.default
        try? fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try? fm.removeItem(at: last)
        do { try fm.moveItem(at: r.wav, to: last) } catch { return log("measure_failed", ["message": "\(error)"]) }
        let open = f["keyToCaptureStartMs"].map { "마이크 \($0)ms" } ?? "마이크 열리기 전에 뗌"
        AppleStt.transcribe(last.path, timeout: 10) { [weak self] res in
            var o: [String: Any] = ["wav": last.path]
            var text = ""
            switch res {
            case .success(let s):
                text = s
                o["text"] = s
            case .failure(let e): o["error"] = "\(e)"
            }
            log("measure_result", o)
            if self?.recording == nil { self?.hud.show(.idle, text.isEmpty ? "인식된 말이 없습니다" : text, title: open, hideAfter: 8) }
        }
    }

    // MARK: 시험용 입력

    private func simulateKeys() {
        pendingKeys = opt.simulatedKeys.count
        for k in opt.simulatedKeys {
            afterExactly(k.down / 1000) { [weak self] in self?.key(true, nowMs()) }
            afterExactly(k.up / 1000) { [weak self] in
                self?.key(false, nowMs())
                self?.pendingKeys -= 1
                self?.exitIfDrained()
            }
        }
    }

    private var inputClosed = false

    /// 표준 입력이 닫혀도 진행 중인 재생, 인식, 녹음의 결과는 내보내고 끝낸다.
    private func stdinClosed() {
        inputClosed = true
        log("stdin_closed")
        exitIfDrained()
        DispatchQueue.main.asyncAfter(deadline: .now() + 60) { [weak self] in self?.finishQuit() }
    }

    private func exitIfDrained() {
        guard inputClosed else { return }
        if player.isPlaying || pendingStt > 0 || pendingKeys > 0 || recording != nil || finishing != nil { return }
        finishQuit()
    }

    // MARK: 종료

    func quit(_ done: @escaping () -> Void) {
        onQuit = done
        guard !quitting else { return }
        quitting = true
        log("quit")
        hotkey.unregister()
        micTimer?.invalidate()
        heartTimer?.invalidate()
        cancelRecording()
        player.stop()
        guard let link, !inputClosed else { return finishQuit() }
        link.send(["t": "quit"])
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
            guard let self, !self.finished else { return }
            log("bye_timeout")
            self.finishQuit()
        }
    }

    private func finishQuit() {
        guard !finished else { return }
        finished = true
        let end = { [self] in
            link?.flush()
            for u in ownWavs { try? FileManager.default.removeItem(at: u) }
            log("app_exit")
            Log.shared.flush()
            if let onQuit { onQuit() } else { exit(0) }
        }
        if let d = daemon { d.shutDown(end) } else { end() }
    }

    /// 앱이 비정상 종료돼 남은 녹음을 지운다. 이 앱이 만든 이름만, 한 시간이 지난 것만 대상으로 한다.
    private func removeStaleRecordings() {
        let fm = FileManager.default
        for u in (try? fm.contentsOfDirectory(at: recordings, includingPropertiesForKeys: [.contentModificationDateKey])) ?? [] {
            guard u.lastPathComponent.hasPrefix("rec-"), u.pathExtension == "wav",
                let d = try? u.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate, d.timeIntervalSinceNow < -3600
            else { continue }
            try? fm.removeItem(at: u)
        }
    }
}

/// 시험 방식에서 --fake-mic 없이 누른 경우. 진짜 마이크를 열지 않는다.
final class ClosedMic: MicSource {
    func start(_ onBuffer: @escaping (AVAudioPCMBuffer, Double) -> Void) throws { throw AppError("시험 방식에서는 마이크를 열지 않습니다") }
    func stop() {}
}
