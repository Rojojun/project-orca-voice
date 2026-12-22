// Orca가 켜지고 꺼지는 것을 NSWorkspace 알림으로만 안다. 주기적으로 확인하지 않고, Orca에 아무것도 보내지 않는다.
import AppKit

public final class OrcaMonitor {
    public let bundleID: String
    /// 켜졌으면 이름표, 모두 꺼졌으면 nil. 메인 스레드에서 불린다.
    public var onChange: ((String?) -> Void)?
    private var tokens: [NSObjectProtocol] = []

    public init(_ id: String) {
        bundleID = id
        let c = NSWorkspace.shared.notificationCenter
        for n in [NSWorkspace.didLaunchApplicationNotification, NSWorkspace.didTerminateApplicationNotification] {
            tokens.append(
                c.addObserver(forName: n, object: nil, queue: .main) { [weak self] note in
                    guard let self, let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
                        app.bundleIdentifier == self.bundleID
                    else { return }
                    let ended = n == NSWorkspace.didTerminateApplicationNotification ? app.processIdentifier : nil
                    self.onChange?(self.current(except: ended))
                })
        }
    }

    deinit { tokens.forEach(NSWorkspace.shared.notificationCenter.removeObserver) }

    /// 돌고 있는 Orca의 이름표. 여럿이면 가장 나중에 켜진 것이다. 프로세스 번호는 다시 쓰이므로 켜진 시각을 함께 적는다.
    public func current(except pid: pid_t? = nil) -> String? {
        NSRunningApplication.runningApplications(withBundleIdentifier: bundleID)
            .filter { !$0.isTerminated && $0.processIdentifier != pid }
            .max { ($0.launchDate ?? .distantPast) < ($1.launchDate ?? .distantPast) }
            .map { "\($0.processIdentifier)@\(Int($0.launchDate?.timeIntervalSince1970 ?? 0))" }
    }
}
