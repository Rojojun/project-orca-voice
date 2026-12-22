// 누르는 동안의 녹음. 결과는 16kHz 모노 16비트 WAV
import AVFoundation

enum MicPermission {
    static var status: String {
        switch AVCaptureDevice.authorizationStatus(for: .audio) {
        case .authorized: return "granted"
        case .notDetermined: return "undetermined"
        default: return "denied"
        }
    }
}

protocol MicSource: AnyObject {
    /// onBuffer는 (버퍼, 버퍼 첫 샘플이 녹음된 시각 ms)를 받는다. 메인이 아닌 스레드에서 불린다.
    func start(_ onBuffer: @escaping (AVAudioPCMBuffer, Double) -> Void) throws
    func stop()
}

/// 실제 마이크. 누를 때마다 새로 만들므로 장치가 바뀌어도 현재 입력 장치를 쓴다.
final class EngineMic: MicSource {
    private let engine = AVAudioEngine()
    private let lock = NSLock()
    private var stopped = false
    private var observer: NSObjectProtocol?

    func start(_ onBuffer: @escaping (AVAudioPCMBuffer, Double) -> Void) throws {
        // 권한이 없을 때 입력 노드를 건드리면 권한 창이 뜰 수 있다.
        guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else { throw AppError("마이크 권한 없음") }
        try open(onBuffer)
        // 녹음 중 장치가 바뀌면 엔진이 멈춘다. 새 장치로 이어서 녹음한다.
        observer = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { [weak self] _ in
            DispatchQueue.global(qos: .userInitiated).async {
                guard let self else { return }
                self.lock.lock()
                defer { self.lock.unlock() }
                guard !self.stopped, !self.engine.isRunning else { return }
                self.engine.inputNode.removeTap(onBus: 0)
                do {
                    try self.open(onBuffer)
                    log("mic_reopened")
                } catch { log("mic_reopen_failed", ["message": "\(error)"]) }
            }
        }
    }

    private func open(_ onBuffer: @escaping (AVAudioPCMBuffer, Double) -> Void) throws {
        let input = engine.inputNode
        let fmt = input.outputFormat(forBus: 0)
        guard fmt.sampleRate > 0, fmt.channelCount > 0 else { throw AppError("입력 장치가 없습니다") }
        input.installTap(onBus: 0, bufferSize: 1024, format: fmt) { b, t in
            let at = t.isHostTimeValid ? hostTimeToMs(t.hostTime) : nowMs() - Double(b.frameLength) / fmt.sampleRate * 1000
            onBuffer(b, at)
        }
        engine.prepare()
        try engine.start()
    }

    func stop() {
        lock.lock()
        defer { lock.unlock() }
        guard !stopped else { return }
        stopped = true
        if let o = observer { NotificationCenter.default.removeObserver(o) }
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
    }
}

/// 시험용: 파일을 실제 속도로 흘려보낸다. 파일이 끝나면 무음을 보낸다.
final class FileMic: MicSource {
    private let url: URL
    private var timer: DispatchSourceTimer?
    private let q = DispatchQueue(label: "filemic")
    /// 한 번에 보내는 길이(초). 실제 마이크는 0.1초쯤씩 온다.
    private let chunk: Double
    init(_ url: URL, chunk: Double = 0.02) {
        self.url = url
        self.chunk = chunk
    }

    func start(_ onBuffer: @escaping (AVAudioPCMBuffer, Double) -> Void) throws {
        let file = try AVAudioFile(forReading: url)
        let fmt = file.processingFormat
        let n = AVAudioFrameCount(fmt.sampleRate * chunk)
        let t = DispatchSource.makeTimerSource(queue: q)
        t.schedule(deadline: .now() + chunk, repeating: chunk, leeway: .milliseconds(1))
        t.setEventHandler { [chunk] in
            guard let b = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: n) else { return }
            if file.framePosition < file.length { try? file.read(into: b, frameCount: n) }
            if b.frameLength == 0 {
                b.frameLength = n
                for c in 0..<Int(fmt.channelCount) { b.floatChannelData?[c].update(repeating: 0, count: Int(n)) }
            }
            onBuffer(b, nowMs() - chunk * 1000)
        }
        timer = t
        t.resume()
    }

    func stop() {
        timer?.cancel()
        timer = nil
    }
}

struct Recording {
    var wav: URL
    var frames: Int
    var peakRms: Double
    var firstBufferAt: Double?   // 첫 버퍼가 앱에 도착한 시각
    var captureStartAt: Double?  // 첫 버퍼의 첫 샘플이 녹음된 시각
    var speechOnsetMs: Double?   // 녹음 시작부터 소리가 0.01을 넘을 때까지. 0에 가까우면 첫 음절이 잘렸을 수 있다.
}

/// 녹음 한 번. 누를 때마다 새로 만든다.
final class Recorder {
    static let rate = 16000.0
    private static let window = 480  // 30ms
    /// 마이크 버퍼는 약 0.1초씩 늦게 온다. 뗀 시각까지의 소리가 들어올 때까지 기다리는 한도.
    private static let tailWait = 0.25

    var onFirstBuffer: ((_ arrivedAt: Double, _ captureStartAt: Double) -> Void)?
    var onFailure: ((String) -> Void)?

    private let q = DispatchQueue(label: "recorder", qos: .userInteractive)
    private let source: MicSource
    private let url: URL
    private var samples: [Int16] = []
    private var firstBufferAt: Double?
    private var captureStartAt: Double?
    private var captureEndAt = 0.0
    private var closed = false
    /// 30ms 구간별 음량. 뗀 뒤 말이 끝났는지 바로 알 수 있게 녹음하면서 잰다.
    private var levels: [Double] = []
    /// 톡 눌러 말하는 중이면 말이 끝났을 때 부를 것(D15)
    private var endWatch: ((_ verdict: Endpoint.Verdict, _ sinceSpeechMs: Double) -> Void)?
    /// 키가 눌려 있는 동안에는 말끝을 정하지 않는다. 떼는 것이 끝이다.
    private var endPaused = false
    /// 누른 소리와 앱의 신호음이 들어 있어 말로 보지 않는 앞부분(구간 수)
    private var skip = 0
    /// 말끝에서 0.5초 뒤까지의 샘플 수. 말끝을 기다린 고요는 받아 적을 필요가 없다.
    private var speechEnd: Int?
    private var quietWatch: (from: Double, done: (_ end: Double) -> Void)?
    /// 뗀 뒤 이만큼은 더 듣고, 직전 quietNeed 동안 조용했으면 말이 끝난 것으로 본다.
    static let quietAfterMs = 100.0
    private static let quietNeed = 7  // 30ms 구간 수(0.21초)
    private var tickAt: Double?
    private var pending: (releasedAt: Double, trim: Bool, done: (Result<Recording, Error>) -> Void)?

    init(source: MicSource, url: URL) {
        self.source = source
        self.url = url
    }

    func start() {
        q.async { [self] in
            guard !closed else { return }
            var resampler: Resampler?
            do {
                try source.start { [weak self] buf, at in
                    if resampler?.input != buf.format { resampler = Resampler(from: buf.format) }
                    guard let self, let s = resampler?.convert(buf) else { return }
                    let arrived = nowMs()
                    let end = at + Double(buf.frameLength) / buf.format.sampleRate * 1000
                    self.q.async { self.append(s, at: at, end: end, arrived: arrived) }
                }
            } catch {
                closed = true
                source.stop()
                DispatchQueue.main.async { self.onFailure?("\(error)") }
            }
        }
    }

    private func append(_ s: [Int16], at: Double, end: Double, arrived: Double) {
        guard !closed else { return }
        if firstBufferAt == nil {
            firstBufferAt = arrived
            captureStartAt = at
            DispatchQueue.main.async { self.onFirstBuffer?(arrived, at) }
        }
        samples += s
        captureEndAt = end
        while (levels.count + 1) * Self.window <= samples.count { levels.append(rms(levels.count * Self.window)) }
        checkQuiet()
        checkEnd()
        if let p = pending, end >= p.releasedAt { complete() }
    }

    /// trim이면 watchEnd가 정한 말끝까지만 남기고, 이미 들어온 소리로 바로 끝낸다.
    func finish(releasedAt: Double, trim: Bool = false, _ done: @escaping (Result<Recording, Error>) -> Void) {
        q.async { [self] in
            guard !closed, pending == nil else { return }
            pending = (releasedAt, trim, done)
            if trim || captureEndAt >= releasedAt { return complete() }
            q.asyncAfter(deadline: .now() + Self.tailWait) { self.complete() }
        }
    }

    /// 뗀 뒤 말이 이미 끝나 있으면 done을 메인에서 한 번 부른다. 아직 말하는 중이면 조용해질 때 부른다.
    func whenQuiet(releasedAt: Double, _ done: @escaping (_ end: Double) -> Void) {
        q.async { [self] in
            let from = releasedAt + Self.quietAfterMs
            quietWatch = (from, done)
            q.asyncAfter(deadline: .now() + max(0, from - nowMs()) / 1000, flags: .enforceQoS) { self.checkQuiet() }
        }
    }

    /// 톡 눌러 말하기를 시작한다. 말이 끝나거나 끝내 말이 없으면 done을 메인에서 한 번 부른다.
    func watchEnd(_ done: @escaping (_ verdict: Endpoint.Verdict, _ sinceSpeechMs: Double) -> Void) { q.async { self.endWatch = done } }
    func pauseEnd() { q.async { self.endPaused = true } }

    /// 앱이 듣기 신호음을 냈다. 이 소리가 끝날 때까지는 말을 시작한 것으로 보지 않는다.
    func chimed(at: Double) {
        q.async { [self] in
            if let start = captureStartAt { skip = max(0, Int((at + Self.chimeMs - start) / Endpoint.windowMs)) }
        }
    }
    /// 신호음 Tink의 길이(564ms)
    private static let chimeMs = 570.0

    private func checkEnd() {
        guard let done = endWatch, !endPaused, !closed, pending == nil else { return }
        let verdict = Endpoint.judge(levels, skip: skip)
        guard verdict != .listening else { return }
        endWatch = nil
        var since = 0.0
        if case .ended(let i) = verdict {
            speechEnd = min(samples.count, i * Self.window + Int(Self.rate * 0.5))
            since = nowMs() - (captureEndAt - Double(samples.count - i * Self.window) / Self.rate * 1000)
        }
        DispatchQueue.main.async { done(verdict, since) }
    }

    /// 마이크에서 소리가 한 번이라도 왔는가
    func hasAudio(_ done: @escaping (Bool) -> Void) {
        q.async { [self] in
            let yes = firstBufferAt != nil
            DispatchQueue.main.async { done(yes) }
        }
    }

    private func checkQuiet() {
        // 마이크가 밀려 최근 소리를 모르면 판단하지 않는다.
        guard let w = quietWatch, !closed, nowMs() >= w.from, captureEndAt >= w.from - Self.quietAfterMs, levels.count >= Self.quietNeed else { return }
        let peak = levels.max() ?? 0
        let noise = levels.sorted()[levels.count / 10] * 2  // 조용한 방이 아니어도 주변 소리를 말로 보지 않는다.
        let limit = max(0.004, peak * 0.03, min(noise, peak * 0.1))
        guard levels.suffix(Self.quietNeed).allSatisfy({ $0 < limit }) else { return }
        quietWatch = nil
        let end = captureEndAt
        DispatchQueue.main.async { w.done(end) }
    }

    /// 이때 신호음을 냈다. 마이크에 들어간 신호음을 녹음에서 걸러 낸다.
    func ticked(at: Double) { q.async { self.tickAt = at } }

    /// 신호음의 음높이만 좁게 걸러 낸다. 겹친 말소리의 나머지는 그대로 남는다.
    static func removeTick(_ s: inout [Int16], from: Int) {
        let from = max(0, from), to = min(s.count, from + Int(rate * 0.2))
        guard from < to else { return }
        let w = 2 * Double.pi * Player.tickHz / rate, alpha = sin(w) / 4, c = -2 * cos(w), a0 = 1 + alpha
        var (x1, x2, y1, y2) = (Double(s[max(0, from - 1)]), Double(s[max(0, from - 2)]), Double(s[max(0, from - 1)]), Double(s[max(0, from - 2)]))
        for i in from..<to {
            let x = Double(s[i]), y = (x + c * x1 + x2 - c * y1 - (1 - alpha) * y2) / a0
            (x2, x1, y2, y1) = (x1, x, y1, y)
            s[i] = Int16(max(-32768, min(32767, y.rounded())))
        }
    }

    /// 지금까지 말소리가 있었는가
    func hasSpeech(_ done: @escaping (Bool) -> Void) {
        q.async { [self] in
            let yes = (levels.max() ?? 0) >= 0.01
            DispatchQueue.main.async { done(yes) }
        }
    }

    func cancel() {
        q.async { [self] in
            guard !closed else { return }
            closed = true
            source.stop()
        }
    }

    private func complete() {
        guard !closed, let p = pending else { return }
        closed = true
        let r = Result { () throws -> Recording in
            if let t = tickAt { Self.removeTick(&samples, from: samples.count - Int((captureEndAt - t) * Self.rate / 1000)) }
            if p.trim, let speechEnd { samples.removeLast(samples.count - speechEnd) }
            try writeWav(samples, to: url)
            let levels = rmsLevels()
            let onset = levels.firstIndex { $0 > 0.01 }.map { Double($0 * Self.window) / Self.rate * 1000 }
            return Recording(
                wav: url, frames: samples.count, peakRms: levels.max() ?? 0, firstBufferAt: firstBufferAt, captureStartAt: captureStartAt,
                speechOnsetMs: onset)
        }
        DispatchQueue.main.async { p.done(r) }
        source.stop()
    }

    private func rms(_ i: Int) -> Double {
        let part = samples[i..<min(i + Self.window, samples.count)]
        return (part.reduce(0.0) { $0 + pow(Double($1) / 32768, 2) } / Double(part.count)).squareRoot()
    }

    /// 30ms 구간별 RMS(0~1).
    private func rmsLevels() -> [Double] {
        stride(from: 0, to: samples.count, by: Self.window).map(rms)
    }
}

/// 임의의 PCM 버퍼를 16kHz 모노 16비트로 바꾼다. 버퍼 사이의 연속성을 지킨다.
final class Resampler {
    let input: AVAudioFormat
    private let mono: AVAudioFormat
    private let out: AVAudioFormat
    private let conv: AVAudioConverter

    init?(from f: AVAudioFormat) {
        guard f.commonFormat == .pcmFormatFloat32, !f.isInterleaved || f.channelCount == 1,
            let m = AVAudioFormat(standardFormatWithSampleRate: f.sampleRate, channels: 1),
            let o = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: Recorder.rate, channels: 1, interleaved: true),
            let c = AVAudioConverter(from: m, to: o)
        else { return nil }
        input = f
        mono = m
        out = o
        conv = c
    }

    func convert(_ b: AVAudioPCMBuffer) -> [Int16]? {
        let n = Int(b.frameLength)
        guard n > 0, let src = b.floatChannelData, let m = AVAudioPCMBuffer(pcmFormat: mono, frameCapacity: b.frameLength) else { return nil }
        m.frameLength = b.frameLength
        let dst = m.floatChannelData![0]
        let ch = Int(b.format.channelCount)
        for i in 0..<n {
            var v: Float = 0
            for c in 0..<ch { v += src[c][i] }
            dst[i] = v / Float(ch)
        }
        let cap = AVAudioFrameCount(Double(n) * Recorder.rate / input.sampleRate) + 64
        guard let o = AVAudioPCMBuffer(pcmFormat: out, frameCapacity: cap) else { return nil }
        var given = false
        var err: NSError?
        let st = conv.convert(to: o, error: &err) { _, status in
            if given {
                status.pointee = .noDataNow
                return nil
            }
            given = true
            status.pointee = .haveData
            return m
        }
        guard st != .error else { return nil }
        return Array(UnsafeBufferPointer(start: o.int16ChannelData![0], count: Int(o.frameLength)))
    }
}

/// 16kHz 모노 16비트 WAV를 쓴다. 샘플이 없어도 올바른 빈 WAV가 된다.
func writeWav(_ s: [Int16], to url: URL) throws {
    var d = Data()
    func u32(_ v: Int) { withUnsafeBytes(of: UInt32(v).littleEndian) { d.append(contentsOf: $0) } }
    func u16(_ v: Int) { withUnsafeBytes(of: UInt16(v).littleEndian) { d.append(contentsOf: $0) } }
    let rate = Int(Recorder.rate)
    let bytes = s.count * 2
    d.append(contentsOf: "RIFF".utf8)
    u32(36 + bytes)
    d.append(contentsOf: "WAVEfmt ".utf8)
    u32(16)
    u16(1)
    u16(1)
    u32(rate)
    u32(rate * 2)
    u16(2)
    u16(16)
    d.append(contentsOf: "data".utf8)
    u32(bytes)
    s.withUnsafeBytes { d.append(contentsOf: $0) }
    guard FileManager.default.createFile(atPath: url.path, contents: d, attributes: [.posixPermissions: 0o600]) else {
        throw AppError("녹음 파일을 쓸 수 없습니다: \(url.path)")
    }
}
