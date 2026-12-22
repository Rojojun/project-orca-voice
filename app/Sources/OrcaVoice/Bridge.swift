// 데몬과의 연결: NDJSON 송수신, 데몬 프로세스, 다시 띄우기 규칙
import Foundation

typealias Message = [String: Any]

/// 바이트 조각을 줄로 나눈다. 여러 바이트 글자나 줄이 조각 사이에서 잘려도 된다.
struct LineSplitter {
    private var buf = Data()
    mutating func push(_ d: Data) -> [Data] {
        buf.append(d)
        var lines: [Data] = []
        while let i = buf.firstIndex(of: 0x0A) {
            lines.append(Data(buf[buf.startIndex..<i]))
            buf = Data(buf[(i + 1)...])
        }
        return lines
    }
    /// 입력이 끝났을 때 줄바꿈 없이 남은 마지막 줄.
    mutating func flush() -> Data? {
        defer { buf = Data() }
        return buf.isEmpty ? nil : buf
    }
}

/// 읽기와 쓰기 파일 디스크립터 위의 NDJSON. 콜백은 메인 스레드에서 불린다.
final class PipeLink {
    var onMessage: ((Message) -> Void)?
    var onClosed: (() -> Void)?
    private let rfd: Int32
    private let wfd: Int32
    private let wq = DispatchQueue(label: "bridge.write")
    private var broken = false

    init(read: Int32, write: Int32) {
        rfd = read
        wfd = write
        _ = fcntl(write, F_SETNOSIGPIPE, 1)  // 상대가 죽어도 앱은 죽지 않는다.
    }

    func startReading() {
        Thread.detachNewThread { [self] in
            var splitter = LineSplitter()
            var buf = [UInt8](repeating: 0, count: 65536)
            while true {
                let n = read(rfd, &buf, buf.count)
                if n < 0, errno == EINTR { continue }
                if n <= 0 { break }
                splitter.push(Data(buf[0..<n])).forEach(deliver)
            }
            if let last = splitter.flush() { deliver(last) }
            DispatchQueue.main.async { self.onClosed?() }
        }
    }

    private func deliver(_ line: Data) {
        if line.allSatisfy({ $0 == 0x20 || $0 == 0x0D || $0 == 0x09 }) { return }
        guard let o = try? JSONSerialization.jsonObject(with: line) as? Message, o["t"] is String else {
            log("bad_line", ["bytes": line.count])
            return
        }
        DispatchQueue.main.async { self.onMessage?(o) }
    }

    func send(_ m: Message) {
        guard let d = jsonLine(m) else { return log("send_failed", ["message": "JSON으로 바꿀 수 없음"]) }
        wq.async { [self] in
            guard !broken else { return }
            d.withUnsafeBytes { p in
                var off = 0
                while off < p.count {
                    let n = write(wfd, p.baseAddress! + off, p.count - off)
                    if n < 0, errno == EINTR { continue }
                    if n <= 0 {
                        broken = true
                        return log("send_failed", ["errno": Int(errno)])
                    }
                    off += n
                }
            }
        }
    }

    func flush() { _ = wq.sync { broken } }
}

/// 죽으면 1, 2, 4초 뒤에 다시 띄운다. 최근 60초 안에 다시 띄운 것이 세 번 모두 실패하면 멈춘다.
struct RestartPolicy {
    private var attempts: [Double] = []
    /// 다음 대기 시간(초). nil이면 포기한다.
    mutating func nextDelay(now: Double) -> Double? {
        attempts.removeAll { now - $0 > 60 }
        guard attempts.count < 3 else { return nil }
        let d = [1.0, 2.0, 4.0][attempts.count]
        attempts.append(now)
        return d
    }
    mutating func reset() { attempts = [] }
}

/// 데몬이 죽지 않고 멈춘 것을 알아챈다. 물을 때마다 세고 답이 오면 지운다.
/// 시각이 아니라 답하지 않은 물음의 수로 정하므로, 맥이 잠들었다 깨어나도 잘못 끝내지 않는다.
struct Heartbeat {
    static let everySec = 3.0, limit = 5
    private var unanswered = 0
    /// 물을 때가 됐다. true면 앞의 물음에 오래 답하지 않은 것이다.
    mutating func beat() -> Bool {
        if unanswered >= Self.limit { return true }
        unanswered += 1
        return false
    }
    mutating func answered() { unanswered = 0 }
}

final class DaemonProcess {
    let link: PipeLink
    var onExit: ((Int32) -> Void)?
    private let p = Process()
    private let stdinPipe = Pipe()
    private let stdoutPipe = Pipe()

    init(node: String, project: String, stderr: URL) throws {
        p.executableURL = URL(fileURLWithPath: node)
        p.arguments = [project + "/daemon/src/main.ts"]
        p.currentDirectoryURL = URL(fileURLWithPath: project)
        p.standardInput = stdinPipe
        p.standardOutput = stdoutPipe
        if !FileManager.default.fileExists(atPath: stderr.path) {
            FileManager.default.createFile(atPath: stderr.path, contents: nil, attributes: [.posixPermissions: 0o600])
        }
        let err = try FileHandle(forWritingTo: stderr)
        if try err.seekToEnd() > 5_000_000 { try err.truncate(atOffset: 0) }
        p.standardError = err
        link = PipeLink(read: stdoutPipe.fileHandleForReading.fileDescriptor, write: stdinPipe.fileHandleForWriting.fileDescriptor)
        p.terminationHandler = { [weak self] p in
            // 마지막에 보낸 메시지(error, bye)를 먼저 처리하도록 잠시 기다린다.
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { self?.onExit?(p.terminationStatus) }
        }
        try p.run()
        link.startReading()
    }

    var pid: Int32 { p.processIdentifier }
    var isRunning: Bool { p.isRunning }

    /// 멈춰서 말을 듣지 않는다. 끝나면 onExit가 불린다. 자식은 표준 입력이 닫히는 것을 보고 스스로 끝난다.
    func killHung() { if p.isRunning { kill(p.processIdentifier, SIGKILL) } }

    /// 표준 입력을 닫고 1초 기다린 뒤 남아 있으면 SIGTERM, 다시 1초 뒤 SIGKILL.
    func shutDown(_ done: @escaping () -> Void) {
        link.flush()
        try? stdinPipe.fileHandleForWriting.close()
        wait(1) { [self] in
            guard p.isRunning else { return done() }
            log("daemon_sigterm")
            p.terminate()
            wait(1) { [self] in
                if p.isRunning {
                    log("daemon_sigkill")
                    kill(p.processIdentifier, SIGKILL)
                }
                done()
            }
        }
    }

    private func wait(_ sec: Double, _ then: @escaping () -> Void) {
        if !p.isRunning || sec <= 0 { return then() }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { self.wait(sec - 0.05, then) }
    }
}
