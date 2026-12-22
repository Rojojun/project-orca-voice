// Orca와 함께 켜고 끄는 규칙(D25). 시각과 바깥 상태를 받아 답만 하므로 가짜 시계로 시험할 수 있다.
import Foundation

public let orcaBundleID = "com.stablyai.orca"
public let watcherBundleID = "dev.orcavoice.app.watcher"

/// 앱이 적고 감시자가 읽는 상태. ~/Library/Application Support/orca-voice/orca-link.json
public struct LinkState: Codable, Equatable {
    /// 함께 켜고 끄기. nil이면 아직 정하지 않았다(첫 실행).
    public var follow: Bool?
    /// 사용자가 앱을 직접 끈 때에 돌고 있던 Orca. 그 Orca가 도는 동안에는 다시 띄우지 않는다.
    public var quitDuring: String?
    /// Orca가 꺼져서 앱이 스스로 끝냈다.
    public var autoQuit: Bool?
    /// 사용자가 마지막으로 켠 방식. 감시자도 이대로 띄운다.
    public var args: [String]?
    public var config: String?
    public init() {}

    /// 앱을 지금 띄워야 하는가. orca는 돌고 있는 Orca의 이름표다.
    public func shouldLaunch(orca: String?, appRunning: Bool) -> Bool {
        guard follow == true, !appRunning, let orca else { return false }
        return orca != quitDuring
    }

    /// 앱이 막 끝났을 때. 스스로 끝내는 동안 Orca가 다시 켜진 경우에만 다시 띄운다. 고장으로 꺼진 앱을 되풀이해 띄우지 않는다.
    public func shouldRelaunch(orca: String?) -> Bool { autoQuit == true && shouldLaunch(orca: orca, appRunning: false) }
}

public struct LinkFile {
    public let url: URL
    public init(_ u: URL) { url = u }
    public static var standard: LinkFile {
        LinkFile(FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Application Support/orca-voice/orca-link.json"))
    }

    /// 없거나 읽을 수 없으면 아무것도 정하지 않은 상태다. 이때 감시자는 앱을 띄우지 않는다.
    public func read() -> LinkState {
        (try? Data(contentsOf: url)).flatMap { try? JSONDecoder().decode(LinkState.self, from: $0) } ?? LinkState()
    }

    public func update(_ change: (inout LinkState) -> Void) throws {
        var s = read()
        let before = s
        change(&s)
        if s == before { return }
        let e = JSONEncoder()
        e.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try e.encode(s).write(to: url, options: .atomic)
        try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: url.path)
    }
}

/// Orca가 꺼진 뒤 앱이 언제 끝낼지 정한다.
public struct Follower {
    /// Orca가 업데이트로 다시 켜지는 동안 기다리는 시간(초)
    public static let graceSec = 60.0
    /// 하던 일이 끝나지 않을 때 더 기다리는 한도(초). 승인한 작업의 한도(120초)보다 길게 잡는다.
    public static let busySec = 180.0

    public enum Action: Equatable {
        case stay
        /// 이만큼 뒤에 다시 묻는다. 그 전에 하던 일이 끝나면 바로 다시 묻는다.
        case wait(Double)
        case quit
    }

    private let grace: Double
    private let busyLimit: Double
    private var goneAt: Double?
    private var usedAt = -Double.infinity

    public init(grace: Double = graceSec, busy: Double = busySec) {
        self.grace = grace
        busyLimit = busy
    }

    /// 앱을 Orca 없이 켰다면 Orca가 켜졌다 꺼질 때까지 끝내지 않는다. 그래서 running이 거짓인 것만으로는 부르지 않는다.
    public mutating func orcaGone(at now: Double) { if goneAt == nil { goneAt = now } }
    public mutating func orcaBack() { goneAt = nil }
    /// 사용자가 단축키를 썼다. Orca가 없어도 대화하는 동안에는 끝내지 않는다.
    public mutating func used(at now: Double) { usedAt = now }

    public func decide(busy: Bool, now: Double) -> Action {
        guard let goneAt else { return .stay }
        let due = max(goneAt, usedAt) + grace
        if now < due { return .wait(due - now) }
        if busy, now < due + busyLimit { return .wait(due + busyLimit - now) }
        return .quit
    }
}

/// 파일 잠금. 프로세스가 어떻게 끝나도 풀린다. 이미 다른 프로세스가 잡고 있으면 nil
public final class ProcessLock {
    private let fd: Int32
    public init?(_ url: URL) {
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        fd = open(url.path, O_CREAT | O_RDWR | O_CLOEXEC, 0o600)
        guard fd >= 0 else { return nil }
        if flock(fd, LOCK_EX | LOCK_NB) != 0 {
            close(fd)
            return nil
        }
    }
    deinit { close(fd) }
}
