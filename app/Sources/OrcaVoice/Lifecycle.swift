// Orca와 함께 켜고 끄기(D25)의 앱 쪽: 메뉴, 로그인 항목 등록, Orca가 꺼진 뒤 끝내기
import AppKit
import OrcaLink
import ServiceManagement

enum LoginItemStatus { case on, needsApproval, off }

protocol LoginItem {
    var status: LoginItemStatus { get }
    func register() throws
    func unregister() throws
}

/// 앱 안의 감시자를 로그인 항목으로 등록한다.
struct WatcherLoginItem: LoginItem {
    private var service: SMAppService { .loginItem(identifier: watcherBundleID) }

    /// 정해진 자리에 설치한 앱에서만 쓸 수 있다. 시험용 빌드와 사본은 로그인 항목을 바꿀 수 없다.
    static func forInstalledApp(_ opt: Options) -> WatcherLoginItem? {
        guard opt.mode == .app, Bundle.main.bundleIdentifier == "dev.orcavoice.app", isHome(Bundle.main.bundleURL) else { return nil }
        return WatcherLoginItem()
    }

    /// 설치한 자리와, 써 볼 앱(scripts/make-jackson.sh)의 자리
    static func isHome(_ bundle: URL) -> Bool {
        ["/OrcaVoice.app", "/dev/jackson/OrcaVoice.app"].contains {
            URL(fileURLWithPath: expandHome(LocalConfig.defaultDataDir + $0)).resolvingSymlinksInPath().path == bundle.resolvingSymlinksInPath().path
        }
    }

    var status: LoginItemStatus {
        switch service.status {
        case .enabled: return .on
        case .requiresApproval: return .needsApproval
        default: return .off
        }
    }
    func register() throws { try service.register() }
    func unregister() throws { try service.unregister() }
}

final class Lifecycle {
    private let file: LinkFile
    private let item: LoginItem?
    private let orca: OrcaMonitor
    private var follower: Follower
    private var checks = 0
    /// 답하거나 듣거나 실행하는 중인가
    var isBusy: () -> Bool = { false }
    var onQuit: () -> Void = {}
    /// 사용자에게 보여 줄 말(제목, 설명)
    var onNotice: (String, String) -> Void = { _, _ in }

    /// 처음 켰을 때 함께 켜고 끈다는 것을 먼저 알린다. 끝까지 들려주었으면 true를 넘긴다. 그 뒤에만 등록한다.
    var onIntroduce: (@escaping (Bool) -> Void) -> Void = { $0(true) }

    init(file: LinkFile, item: LoginItem?, orcaID: String, follower: Follower = Follower()) {
        self.file = file
        self.item = item
        self.follower = follower
        orca = OrcaMonitor(orcaID)
    }

    /// args는 감시자가 다음에 그대로 쓸 실행 옵션이다. 시험에서는 nil이고 적지 않는다.
    func start(args: [String]?, config: String?, byWatcher: Bool) {
        save {
            $0.quitDuring = nil
            $0.autoQuit = nil
            if let args {
                $0.args = args
                $0.config = config
            }
        }
        orca.onChange = { [weak self] now in self?.orcaChanged(now) }
        // 설치한 앱을 사용자가 처음 켰을 때 한 번만 저절로 켠다. 끈 뒤에는 메뉴에서만 다시 켠다.
        // 먼저 말로 알린다. 듣지 못했으면 등록하지 않고, 다음에 켤 때 다시 알린다.
        guard item != nil, !byWatcher, file.read().follow == nil else { return }
        onIntroduce { [weak self] heard in
            log("introduced", ["heard": heard])
            guard let self, heard, self.file.read().follow == nil else { return }  // 그사이 메뉴에서 정했으면 그대로 둔다.
            self.enable()
        }
    }

    private func orcaChanged(_ now: String?) {
        log("orca", ["running": now != nil])
        if now != nil { follower.orcaBack() } else { follower.orcaGone(at: nowMs() / 1000) }
        check()
    }

    func used() { follower.used(at: nowMs() / 1000) }

    /// 끝낼 때가 됐는지 본다. 하던 일이 끝날 때마다 부른다. Orca가 돌고 있으면 아무 일도 하지 않는다.
    func check() {
        checks += 1
        let action = follower.decide(busy: isBusy(), now: nowMs() / 1000)
        guard action != .stay, file.read().follow == true else { return }
        switch action {
        case .stay: return
        case .wait(let sec):
            let mine = checks
            DispatchQueue.main.asyncAfter(deadline: .now() + sec + 0.01) { [weak self] in if let self, self.checks == mine { self.check() } }
        case .quit:
            guard orca.current() == nil else { return follower.orcaBack() }  // 알림을 놓쳤어도 Orca가 있으면 끝내지 않는다.
            log("quit_with_orca")
            save { $0.autoQuit = true }
            onQuit()
        }
    }

    /// 메뉴에서 직접 끌 때. 지금의 Orca가 도는 동안에는 감시자가 다시 띄우지 않는다.
    func userQuit() { save { $0.quitDuring = self.orca.current() } }

    // MARK: 메뉴

    static let menuTitle = "Orca와 함께 켜고 끄기"

    /// 켜짐, 꺼짐, 그리고 켰지만 시스템 설정에서 막힌 경우(mixed)
    var menuState: NSControl.StateValue {
        guard file.read().follow == true else { return .off }
        return item?.status == .on ? .on : .mixed
    }
    var canToggle: Bool { item != nil }

    func toggle() { menuState == .on ? disable() : enable() }

    private func enable() {
        guard let item else { return }
        do {
            if item.status != .on { try item.register() }
        } catch {
            // 허용을 기다리는 중이어도 register는 오류를 던질 수 있다.
            if item.status != .needsApproval {
                log("login_item_failed", ["message": "\(error)"])
                save { $0.follow = false }
                return onNotice("Orca와 함께 켜기를 켜지 못했습니다", error.localizedDescription)
            }
        }
        follower.orcaBack()  // Orca가 이미 꺼져 있을 때 켰다면, 다음에 켜졌다 꺼질 때부터 따른다.
        save { $0.follow = true }
        log("follow", ["on": true, "approved": item.status == .on])
        if item.status != .on { onNotice("허용이 필요합니다", "시스템 설정 > 일반 > 로그인 항목에서 OrcaVoice를 켜 주세요") }
    }

    private func disable() {
        save { $0.follow = false }  // 등록을 지우지 못해도 감시자는 이 값을 보고 앱을 띄우지 않는다.
        do { try item?.unregister() } catch { log("login_item_failed", ["message": "\(error)"]) }
        log("follow", ["on": false])
    }

    private func save(_ change: (inout LinkState) -> Void) {
        do { try file.update(change) } catch { log("link_save_failed", ["message": "\(error)"]) }
    }
}
