// 전역 단축키(Carbon). 손쉬운 사용이나 입력 모니터링 권한이 필요 없다.
import AppKit
import Carbon

struct KeyCombo: Equatable {
    var code: UInt32
    var modifiers: UInt32

    private static let named: [String: Int] = {
        var m: [String: Int] = [
            "space": kVK_Space, "return": kVK_Return, "enter": kVK_Return, "tab": kVK_Tab, "escape": kVK_Escape, "esc": kVK_Escape,
            "delete": kVK_Delete, "left": kVK_LeftArrow, "right": kVK_RightArrow, "up": kVK_UpArrow, "down": kVK_DownArrow,
            "a": kVK_ANSI_A, "b": kVK_ANSI_B, "c": kVK_ANSI_C, "d": kVK_ANSI_D, "e": kVK_ANSI_E, "f": kVK_ANSI_F, "g": kVK_ANSI_G,
            "h": kVK_ANSI_H, "i": kVK_ANSI_I, "j": kVK_ANSI_J, "k": kVK_ANSI_K, "l": kVK_ANSI_L, "m": kVK_ANSI_M, "n": kVK_ANSI_N,
            "o": kVK_ANSI_O, "p": kVK_ANSI_P, "q": kVK_ANSI_Q, "r": kVK_ANSI_R, "s": kVK_ANSI_S, "t": kVK_ANSI_T, "u": kVK_ANSI_U,
            "v": kVK_ANSI_V, "w": kVK_ANSI_W, "x": kVK_ANSI_X, "y": kVK_ANSI_Y, "z": kVK_ANSI_Z,
            "0": kVK_ANSI_0, "1": kVK_ANSI_1, "2": kVK_ANSI_2, "3": kVK_ANSI_3, "4": kVK_ANSI_4,
            "5": kVK_ANSI_5, "6": kVK_ANSI_6, "7": kVK_ANSI_7, "8": kVK_ANSI_8, "9": kVK_ANSI_9,
        ]
        let f = [
            kVK_F1, kVK_F2, kVK_F3, kVK_F4, kVK_F5, kVK_F6, kVK_F7, kVK_F8, kVK_F9, kVK_F10, kVK_F11, kVK_F12, kVK_F13, kVK_F14,
            kVK_F15, kVK_F16, kVK_F17, kVK_F18, kVK_F19, kVK_F20,
        ]
        for (i, k) in f.enumerated() { m["f\(i + 1)"] = k }
        return m
    }()

    /// "ctrl+shift+space" 형식. 보조 키 없이 쓸 수 있는 것은 F1~F20뿐이다(일반 글자 입력을 가로채지 않도록).
    static func parse(_ s: String) -> KeyCombo? {
        var mods = 0
        var key: String?
        for p in s.lowercased().split(separator: "+", omittingEmptySubsequences: false).map({ $0.trimmingCharacters(in: .whitespaces) }) {
            switch p {
            case "ctrl", "control": mods |= controlKey
            case "shift": mods |= shiftKey
            case "opt", "option", "alt": mods |= optionKey
            case "cmd", "command": mods |= cmdKey
            default:
                if key != nil { return nil }
                key = p
            }
        }
        guard let key, let code = named[key] else { return nil }
        let isFunctionKey = key.count > 1 && key.first == "f" && Int(key.dropFirst()) != nil
        if mods == 0 && !isFunctionKey { return nil }
        return KeyCombo(code: UInt32(code), modifiers: UInt32(mods))
    }
}

final class Hotkey {
    /// (눌렸는가, 키 이벤트가 생긴 시각 ms). 메인 스레드에서 불린다.
    var onKey: ((Bool, Double) -> Void)?
    private(set) var combo: KeyCombo?
    private var ref: EventHotKeyRef?
    private var handler: EventHandlerRef?
    private var nextId: UInt32 = 1
    private(set) var currentId: UInt32 = 0
    static let signature: OSType = 0x4F56_4F49  // "OVOI"

    /// 새 조합을 등록한다. 실패하면 이전 조합을 그대로 둔다.
    func register(_ s: String) throws {
        guard let c = KeyCombo.parse(s) else { throw AppError("단축키를 해석할 수 없습니다: \(s)") }
        if c == combo { return }
        try installHandler()
        var r: EventHotKeyRef?
        let id = nextId
        nextId += 1
        let st = RegisterEventHotKey(c.code, c.modifiers, EventHotKeyID(signature: Self.signature, id: id), GetApplicationEventTarget(), 0, &r)
        guard st == noErr, let r else { throw AppError("단축키 등록 실패(\(st)): \(s)") }
        if let old = ref { UnregisterEventHotKey(old) }
        ref = r
        combo = c
        currentId = id
    }

    func unregister() {
        if let r = ref { UnregisterEventHotKey(r) }
        ref = nil
        combo = nil
    }

    private func installHandler() throws {
        guard handler == nil else { return }
        var spec = [
            EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyPressed)),
            EventTypeSpec(eventClass: OSType(kEventClassKeyboard), eventKind: UInt32(kEventHotKeyReleased)),
        ]
        let st = InstallEventHandler(
            GetApplicationEventTarget(),
            { _, e, ctx in
                guard let e, let ctx else { return OSStatus(eventNotHandledErr) }
                let me = Unmanaged<Hotkey>.fromOpaque(ctx).takeUnretainedValue()
                var hk = EventHotKeyID()
                GetEventParameter(
                    e, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), nil, MemoryLayout<EventHotKeyID>.size, nil, &hk)
                guard hk.signature == Hotkey.signature else { return OSStatus(eventNotHandledErr) }
                // 이벤트가 만들어진 시각을 써서 전달 지연까지 측정값에 넣는다.
                let age = max(0, GetCurrentEventTime() - GetEventTime(e)) * 1000
                me.onKey?(GetEventKind(e) == UInt32(kEventHotKeyPressed), nowMs() - age)
                return noErr
            }, 2, &spec, Unmanaged.passUnretained(self).toOpaque(), &handler)
        guard st == noErr else { throw AppError("키 이벤트 처리기 등록 실패(\(st))") }
    }

    /// 점검용: 실제 키 대신 같은 Carbon 이벤트를 만들어 처리기까지의 경로를 확인한다.
    func sendSyntheticEvent(down: Bool) -> OSStatus {
        var ev: EventRef?
        var st = CreateEvent(
            nil, OSType(kEventClassKeyboard), UInt32(down ? kEventHotKeyPressed : kEventHotKeyReleased), GetCurrentEventTime(), 0, &ev)
        guard st == noErr, let ev else { return st }
        defer { ReleaseEvent(ev) }
        var hk = EventHotKeyID(signature: Self.signature, id: currentId)
        st = SetEventParameter(ev, EventParamName(kEventParamDirectObject), EventParamType(typeEventHotKeyID), MemoryLayout<EventHotKeyID>.size, &hk)
        guard st == noErr else { return st }
        return SendEventToEventTarget(ev, GetApplicationEventTarget())
    }
}
