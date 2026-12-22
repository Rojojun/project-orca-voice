// 메뉴 막대 아이콘과 화면 위쪽의 작은 창
import AppKit

enum HudState: String, CaseIterable {
    case preparing, idle, listening, transcribing, thinking, speaking, asking, executing, error

    /// 데몬의 상태 이름은 설계에 정해져 있지 않다. 상태 기계의 이름과 표시 문구를 모두 받는다.
    init?(daemon s: String) {
        switch s.lowercased().filter({ $0 != "_" && $0 != "-" && $0 != " " }) {
        case "preparing", "loading", "notready", "준비중": self = .preparing
        case "idle", "ready", "대기": self = .idle
        case "listening", "confirmlistening", "듣는중": self = .listening
        case "transcribing", "judging", "받아적는중": self = .transcribing
        case "thinking", "생각중": self = .thinking
        case "speaking", "말하는중": self = .speaking
        case "asking", "awaitanswer", "awaitingapproval", "grace", "approval", "승인대기": self = .asking
        case "executing", "실행중": self = .executing
        case "error", "오류": self = .error
        default: return nil
        }
    }

    var label: String {
        switch self {
        case .preparing: return "준비 중"
        case .idle: return "대기"
        case .listening: return "듣는 중"
        case .transcribing: return "받아 적는 중"
        case .thinking: return "생각 중"
        case .speaking: return "말하는 중"
        case .asking: return "승인 대기"
        case .executing: return "실행 중"
        case .error: return "문제가 생겼습니다"
        }
    }

    var symbol: String {
        switch self {
        case .preparing: return "hourglass"
        case .idle: return "waveform"
        case .listening: return "mic.fill"
        case .transcribing: return "text.bubble"
        case .thinking: return "ellipsis.bubble"
        case .speaking: return "speaker.wave.2.fill"
        case .asking: return "questionmark.circle.fill"
        case .executing: return "gearshape.fill"
        case .error: return "exclamationmark.triangle.fill"
        }
    }

    var color: NSColor {
        switch self {
        case .listening: return .systemRed
        case .asking, .error: return .systemOrange
        case .speaking: return .systemGreen
        default: return .labelColor
        }
    }
}

final class Hud {
    private let panel: NSPanel
    private let icon = NSImageView()
    private let title = NSTextField(labelWithString: "")
    private let detail = NSTextField(wrappingLabelWithString: "")
    private let background = NSVisualEffectView()
    private var statusItem: NSStatusItem?
    private var hideTimer: Timer?
    private let visible: Bool
    private(set) var state = HudState.preparing
    var onChange: (() -> Void)?

    /// visible이 거짓이면 화면에 아무것도 띄우지 않는다(시험용).
    init(visible: Bool, menu: NSMenu?) {
        self.visible = visible
        panel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 360, height: 52), styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
        panel.level = .statusBar
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = true
        panel.ignoresMouseEvents = true
        panel.hidesOnDeactivate = false
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .stationary]
        background.material = .popover
        background.state = .active
        background.wantsLayer = true
        background.layer?.cornerRadius = 14
        background.layer?.masksToBounds = true
        title.font = .systemFont(ofSize: 14, weight: .semibold)
        detail.font = .systemFont(ofSize: 12)
        detail.textColor = .secondaryLabelColor
        detail.maximumNumberOfLines = 3
        detail.lineBreakMode = .byWordWrapping
        detail.cell?.truncatesLastVisibleLine = true
        detail.preferredMaxLayoutWidth = 290
        let texts = NSStackView(views: [title, detail])
        texts.orientation = .vertical
        texts.alignment = .leading
        texts.spacing = 2
        let row = NSStackView(views: [icon, texts])
        row.spacing = 12
        row.edgeInsets = NSEdgeInsets(top: 10, left: 16, bottom: 10, right: 16)
        row.translatesAutoresizingMaskIntoConstraints = false
        background.addSubview(row)
        panel.contentView = background
        NSLayoutConstraint.activate([
            row.leadingAnchor.constraint(equalTo: background.leadingAnchor), row.trailingAnchor.constraint(equalTo: background.trailingAnchor),
            row.topAnchor.constraint(equalTo: background.topAnchor), row.bottomAnchor.constraint(equalTo: background.bottomAnchor),
            icon.widthAnchor.constraint(equalToConstant: 24),
        ])
        if visible, let menu {
            let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
            item.menu = menu
            statusItem = item
        }
        render(.preparing, nil, nil)
    }

    /// hideAfter가 있으면 그 뒤에 창만 숨긴다. 대기 상태는 창을 바로 숨긴다.
    func show(_ s: HudState, _ text: String? = nil, title custom: String? = nil, hideAfter: Double? = nil) {
        render(s, text, custom)
        guard visible else { return }
        hideTimer?.invalidate()
        if s == .idle && (text ?? "").isEmpty { return panel.orderOut(nil) }
        layout()
        panel.orderFrontRegardless()
        if let hideAfter {
            hideTimer = Timer.scheduledTimer(withTimeInterval: hideAfter, repeats: false) { [weak self] _ in self?.panel.orderOut(nil) }
        }
    }

    /// 창을 띄우지 않고 메뉴 막대의 아이콘만 바꾼다.
    func mark(_ s: HudState) { render(s, nil, nil) }

    private func render(_ s: HudState, _ text: String?, _ custom: String?) {
        state = s
        onChange?()
        title.stringValue = custom ?? s.label
        detail.stringValue = text ?? ""
        detail.maximumNumberOfLines = s == .asking ? 14 : 3  // 승인할 대상의 경로와 주소는 잘리면 안 된다.
        detail.isHidden = (text ?? "").isEmpty
        icon.image = NSImage(systemSymbolName: s.symbol, accessibilityDescription: s.label)
        icon.symbolConfiguration = .init(pointSize: 18, weight: .medium)
        icon.contentTintColor = s.color
        if let b = statusItem?.button {
            let img = NSImage(systemSymbolName: s.symbol, accessibilityDescription: "orca-voice: \(s.label)")
            img?.isTemplate = true
            b.image = img
            b.toolTip = "orca-voice: \(title.stringValue)"
        }
    }

    private func layout() {
        let size = background.fittingSize
        let screen = NSScreen.main ?? NSScreen.screens.first
        let f = screen?.visibleFrame ?? .zero
        let w = min(max(size.width, 150), 360)
        panel.setFrame(NSRect(x: f.midX - w / 2, y: f.maxY - size.height - 12, width: w, height: size.height), display: true)
    }

    /// 점검용: 창을 띄우지 않고 그려 PNG로 만든다.
    func snapshot(_ s: HudState, _ text: String?) -> Data? {
        render(s, text, nil)
        layout()
        background.layoutSubtreeIfNeeded()
        guard let rep = background.bitmapImageRepForCachingDisplay(in: background.bounds) else { return nil }
        background.cacheDisplay(in: background.bounds, to: rep)
        return rep.representation(using: .png, properties: [:])
    }
}

/// 짧은 신호음. 이름은 데몬이 정하므로 모르는 이름은 기본음으로 낸다.
final class Chime {
    private let volume: Float
    private var cache: [String: NSSound] = [:]
    private static let map = [
        "listen": "Tink", "listening": "Tink", "start": "Tink", "not_ready": "Morse", "preparing": "Morse",
        "error": "Basso", "failed": "Basso", "cancel": "Bottle", "cancelled": "Bottle", "stop": "Bottle",
        "ask": "Ping", "asking": "Ping", "approval": "Ping", "approve": "Glass", "approved": "Glass", "done": "Glass", "success": "Glass",
    ]

    init(volume: Float) {
        self.volume = volume
        for n in ["Tink", "Morse"] { _ = sound(n) }  // 첫 재생이 늦지 않게 미리 읽는다.
    }

    private func sound(_ file: String) -> NSSound? {
        if let s = cache[file] { return s }
        let s = NSSound(named: file)
        s?.volume = volume
        cache[file] = s
        return s
    }

    func play(_ name: String) {
        let file = Self.map[name.lowercased()]
        if file == nil { log("unknown_sound", ["name": name]) }
        guard let s = sound(file ?? "Pop") else { return }
        s.stop()
        s.play()
    }
}
