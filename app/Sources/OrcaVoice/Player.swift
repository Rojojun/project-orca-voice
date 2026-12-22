// 문장과 WAV 재생. 한 번에 하나만 재생하며 시작과 끝 시각을 알린다. 메인 스레드에서만 부른다.
import AVFoundation

enum Outcome: String { case done, stopped, failed }

final class Player {
    var onStarted: ((_ id: String, _ at: Double) -> Void)?
    var onEnded: ((_ id: String, _ at: Double, _ outcome: Outcome) -> Void)?
    var voiceSetting = "auto" { didSet { if voiceSetting != oldValue { voice = Self.pickVoice(voiceSetting) } } }
    private(set) lazy var voice: AVSpeechSynthesisVoice? = Self.pickVoice(voiceSetting)
    var isPlaying: Bool { current != nil }

    private final class Item {
        let id: String
        var buffers: [AVAudioPCMBuffer] = []
        var played = 0
        var pass = 0            // 장치가 바뀌어 다시 예약할 때마다 늘어난다. 이전 예약의 완료 알림을 구별한다.
        var complete = false    // 더 올 버퍼가 없음
        var started = false
        var isText = false
        var open = false        // play_audio의 more: 같은 id의 소리가 더 온다
        init(_ id: String) { self.id = id }
        var seconds: Double { buffers.reduce(0) { $0 + Double($1.frameLength) / $1.format.sampleRate } }
    }

    let engine = AVAudioEngine()
    let node = AVAudioPlayerNode()
    /// 음높이를 바꾸지 않고 빠르기만 바꾼다. 재생 경로에 하나만 두므로 이어 붙인 소리의 이음새에 영향이 없다.
    let pace = AVAudioUnitTimePitch()
    /// 다음 소리부터 쓴다.
    var rate: Float = 1
    /// 말을 들었다는 짧은 신호. 문장과 따로 낸다.
    private let ticker = AVAudioPlayerNode()
    private lazy var tickSound = Self.makeTick()
    /// 말한 소리가 스피커에 닿기까지 장치가 더 쓰는 시간(ms). 앱이 알 수 있는 값일 뿐 귀로 잰 값은 아니다.
    var outputDelayMs: Double { engine.isRunning ? engine.outputNode.presentationLatency * 1000 : 0 }
    private let synth = AVSpeechSynthesizer()
    private let volume: Float
    private var connected: AVAudioFormat?
    private var current: Item?
    private var idleTimer: Timer?
    /// 다 오기 전에 끝난 소리의 id. 늦게 온 나머지를 새 소리로 재생하지 않는다.
    private var dropped: String?
    /// 이어질 소리를 기다리는 한도(초)
    var lateLimit = 10.0

    init(volume: Float) {
        self.volume = volume
        engine.attach(node)
        engine.attach(pace)
        engine.attach(ticker)
        NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak self] _ in
            DispatchQueue.main.async { self?.deviceChanged() }
        }
    }

    static func pickVoice(_ setting: String) -> AVSpeechSynthesisVoice? {
        let all = AVSpeechSynthesisVoice.speechVoices()
        let ko = all.filter { $0.language == "ko-KR" }.sorted { $0.quality.rawValue > $1.quality.rawValue }
        if setting != "auto" {
            if let v = all.first(where: { $0.identifier == setting }) ?? ko.first(where: { $0.name.hasPrefix(setting) }) { return v }
            log("voice_not_found", ["voice": setting])
        }
        return ko.first { $0.identifier.contains("Yuna") || $0.name.hasPrefix("Yuna") } ?? ko.first
    }

    /// 앱을 띄운 뒤 첫 합성만 1.7초쯤 걸린다. 버리는 합성을 한 번 해 둔다.
    func warmUp(_ done: ((Double) -> Void)? = nil) {
        let t0 = nowMs()
        synthesize("네") { b in if b == nil { done?(nowMs() - t0) } }
    }

    /// 합성 결과를 순서대로 넘긴다. 마지막에 nil을 한 번 넘긴다.
    func synthesize(_ text: String, _ sink: @escaping (AVAudioPCMBuffer?) -> Void) {
        let u = AVSpeechUtterance(string: text)
        u.voice = voice
        var ended = false
        synth.write(u) { b in
            let pcm = (b as? AVAudioPCMBuffer).flatMap { $0.frameLength > 0 ? Self.toFloat($0) : nil }
            DispatchQueue.main.async {
                guard !ended else { return }
                if pcm == nil { ended = true }
                sink(pcm)
            }
        }
    }

    private static func toFloat(_ b: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        guard let f = AVAudioFormat(standardFormatWithSampleRate: b.format.sampleRate, channels: b.format.channelCount),
            let o = AVAudioPCMBuffer(pcmFormat: f, frameCapacity: b.frameLength), let c = AVAudioConverter(from: b.format, to: f)
        else { return nil }
        do { try c.convert(to: o, from: b) } catch { return nil }
        return o.frameLength > 0 ? o : nil
    }

    func play(id: String, text: String) {
        let item = begin(id)
        item.isText = true
        guard voice != nil else {
            log("play_failed", ["id": id, "message": "한국어 음성이 없습니다"])
            return end(item, .failed)
        }
        synthesize(text) { [weak self] b in
            guard let self, self.current === item else { return }
            if let b { self.add(b, to: item) } else { self.finishInput(item) }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self] in
            guard let self, self.current === item, !item.started else { return }
            log("play_failed", ["id": id, "message": "합성 시간 초과"])
            self.end(item, .failed)
        }
    }

    /// more면 같은 id의 다음 소리가 온다. 앞 소리에 틈 없이 이어 붙이고, 끝 알림은 마지막 소리 뒤에 한 번만 보낸다.
    /// 마지막에는 more 없이 부른다. 이때 wav가 비어 있으면 더할 소리 없이 끝맺는다.
    func play(id: String, wav: String, more: Bool = false) {
        let joined = current.flatMap { $0.id == id && $0.open ? $0 : nil }
        let item = joined ?? begin(id)
        item.open = more
        if joined != nil, wav.isEmpty { return more ? waitForMore(item) : finishInput(item) }
        do {
            let f = try AVAudioFile(forReading: URL(fileURLWithPath: wav))
            guard f.length > 0, let b = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: AVAudioFrameCount(f.length)) else {
                throw AppError("빈 음성 파일")
            }
            try f.read(into: b)
            guard b.frameLength > 0 else { throw AppError("빈 음성 파일") }
            add(b, to: item)
            if more { waitForMore(item) } else { finishInput(item) }
        } catch {
            log("play_failed", ["id": id, "message": "\(error)"])
            end(item, .failed)
        }
    }

    func isDropped(_ id: String) -> Bool { dropped == id }
    func drop(_ id: String) { dropped = id }

    private func waitForMore(_ item: Item) {
        let count = item.buffers.count
        DispatchQueue.main.asyncAfter(deadline: .now() + item.seconds / Double(min(pace.rate, 1)) + lateLimit) { [weak self] in
            guard let self, self.current === item, item.open, item.buffers.count == count else { return }
            log("play_failed", ["id": item.id, "message": "이어질 소리가 오지 않음"])
            self.end(item, .failed)
        }
    }

    /// 곧 소리를 낼 것이므로 출력 장치를 미리 켠다. 꺼진 장치를 켜는 시간이 첫 소리에 들지 않게 한다.
    func wake() {
        guard current == nil else { return }
        do {
            try prepareEngine(connected ?? tickSound.format)
            sleepLater(90)
        } catch { log("wake_failed", ["message": "\(error)"]) }
    }

    /// 신호를 내고 낸 시각을 돌려준다.
    func tick() -> Double? {
        do {
            try prepareEngine(connected ?? tickSound.format)
            engine.connect(ticker, to: engine.mainMixerNode, format: tickSound.format)
            ticker.stop()
            ticker.scheduleBuffer(tickSound)
            ticker.play()
            if current == nil { sleepLater(30) }
            return nowMs()
        } catch {
            log("tick_failed", ["message": "\(error)"])
            return nil
        }
    }

    static let tickHz = 620.0
    /// 부드러운 "톡" 소리 70ms
    private static func makeTick() -> AVAudioPCMBuffer {
        let f = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1)!, n = 1680
        let b = AVAudioPCMBuffer(pcmFormat: f, frameCapacity: AVAudioFrameCount(n))!
        b.frameLength = AVAudioFrameCount(n)
        for i in 0..<n {
            let t = Double(i) / 24000
            b.floatChannelData![0][i] = Float(0.1 * min(1, t / 0.004) * exp(-t * 45) * sin(2 * .pi * tickHz * t))
        }
        return b
    }

    func stop() { if let c = current { end(c, .stopped) } }

    private func begin(_ id: String) -> Item {
        stop()
        idleTimer?.invalidate()
        let item = Item(id)
        pace.rate = rate
        pace.bypass = rate == 1
        current = item
        return item
    }

    private func add(_ b: AVAudioPCMBuffer, to item: Item) {
        item.buffers.append(b)
        do {
            if item.buffers.count == 1 { try prepareEngine(b.format) }
            schedule(b, item)
            if !item.started {
                item.started = true
                node.play()
                onStarted?(item.id, nowMs())
            }
        } catch {
            log("play_failed", ["id": item.id, "message": "\(error)"])
            end(item, .failed)
        }
    }

    private func finishInput(_ item: Item) {
        guard current === item else { return }
        item.complete = true
        if item.buffers.isEmpty {
            log("play_failed", ["id": item.id, "message": "합성된 소리가 없습니다"])
            return end(item, .failed)
        }
        checkDone(item)
        watch(item)
    }

    /// 장치 문제로 완료 알림이 오지 않아도 데몬이 멈추지 않게 한다.
    private func watch(_ item: Item) {
        let pass = item.pass
        DispatchQueue.main.asyncAfter(deadline: .now() + item.seconds / Double(min(pace.rate, 1)) + 5) { [weak self] in
            guard let self, self.current === item, item.pass == pass else { return }
            log("play_failed", ["id": item.id, "message": "재생 완료 알림 없음"])
            self.end(item, .failed)
        }
    }

    private func schedule(_ b: AVAudioPCMBuffer, _ item: Item) {
        let pass = item.pass
        node.scheduleBuffer(b, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            DispatchQueue.main.async {
                guard let self, self.current === item, item.pass == pass else { return }
                item.played += 1
                self.checkDone(item)
            }
        }
    }

    private func checkDone(_ item: Item) {
        if item.complete, item.played == item.buffers.count { end(item, .done) }
    }

    private func end(_ item: Item, _ outcome: Outcome) {
        guard current === item else { return }
        current = nil
        if item.open { dropped = item.id }
        node.stop()
        pace.reset()  // 안에 남은 앞 소리가 다음 소리에 섞이지 않게 한다.
        if item.isText, !item.complete { synth.stopSpeaking(at: .immediate) }
        onEnded?(item.id, nowMs(), outcome)
        // 말이 없는 동안 출력 장치를 계속 붙잡지 않는다.
        sleepLater(30)
    }

    private func sleepLater(_ sec: Double) {
        idleTimer?.invalidate()
        idleTimer = Timer.scheduledTimer(withTimeInterval: sec, repeats: false) { [weak self] _ in
            if let self, self.current == nil { self.engine.stop() }
        }
    }

    private func prepareEngine(_ f: AVAudioFormat) throws {
        if connected != f {
            engine.stop()
            engine.disconnectNodeOutput(node)
            engine.disconnectNodeOutput(pace)
            engine.connect(node, to: pace, format: f)
            engine.connect(pace, to: engine.mainMixerNode, format: f)
            connected = f
        }
        engine.mainMixerNode.outputVolume = volume
        if !engine.isRunning {
            engine.prepare()
            try engine.start()
        }
    }

    /// 이어폰을 꽂는 등 출력 장치가 바뀌면 엔진이 멈춘다. 읽던 문장을 처음부터 다시 읽는다.
    private func deviceChanged() {
        guard !engine.isRunning, let item = current, item.started, let f = item.buffers.first?.format else { return }
        log("output_changed", ["id": item.id])
        item.pass += 1
        item.played = 0
        node.stop()
        connected = nil
        do {
            try prepareEngine(f)
            for b in item.buffers { schedule(b, item) }
            node.play()
            if item.complete { watch(item) }
        } catch {
            log("play_failed", ["id": item.id, "message": "\(error)"])
            end(item, .failed)
        }
    }
}
