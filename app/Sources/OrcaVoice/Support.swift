// 시각, 기록, 실행 옵션, 앱이 직접 읽는 설정
import AVFoundation

/// 밀리초 단위 유닉스 시각.
func nowMs() -> Double { Date().timeIntervalSince1970 * 1000 }

/// mach 호스트 시각을 유닉스 밀리초로 바꾼다.
func hostTimeToMs(_ host: UInt64) -> Double {
    nowMs() - (AVAudioTime.seconds(forHostTime: mach_absolute_time()) - AVAudioTime.seconds(forHostTime: host)) * 1000
}

/// asyncAfter는 대기 시간의 10%까지 늦어질 수 있어, 시각이 중요한 곳에서는 이것을 쓴다.
func afterExactly(_ sec: Double, _ body: @escaping () -> Void) {
    let t = DispatchSource.makeTimerSource(flags: .strict, queue: .main)
    t.schedule(deadline: .now() + sec, leeway: .milliseconds(1))
    t.setEventHandler {
        t.cancel()  // 처리기가 t를 붙잡고 있어 울릴 때까지 살아 있다.
        body()
    }
    t.resume()
}

func expandHome(_ p: String) -> String { (p as NSString).expandingTildeInPath }

struct AppError: Error, CustomStringConvertible {
    let description: String
    init(_ d: String) { description = d }
}

/// 한 줄에 JSON 하나씩 남기는 기록. 사용자가 한 말은 적지 않는다(측정 모드의 인식 결과만 예외).
final class Log {
    static let shared = Log()
    private let q = DispatchQueue(label: "log")
    private var handle: FileHandle?
    private(set) var url: URL?
    var echo = false  // 표준 오류에도 출력

    func open(dir: URL) {
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let u = dir.appendingPathComponent("app-log.jsonl")
        let fm = FileManager.default
        if let size = (try? fm.attributesOfItem(atPath: u.path))?[.size] as? Int, size > 5_000_000 {
            let old = dir.appendingPathComponent("app-log.1.jsonl")
            try? fm.removeItem(at: old)
            try? fm.moveItem(at: u, to: old)
        }
        if !fm.fileExists(atPath: u.path) { fm.createFile(atPath: u.path, contents: nil, attributes: [.posixPermissions: 0o600]) }
        handle = try? FileHandle(forWritingTo: u)
        _ = try? handle?.seekToEnd()
        url = u
    }

    func write(_ ev: String, _ fields: [String: Any] = [:]) {
        var o = fields
        o["ev"] = ev
        if o["at"] == nil { o["at"] = Int(nowMs()) }
        guard let data = jsonLine(o) else { return }
        q.async {
            try? self.handle?.write(contentsOf: data)
            if self.echo { try? FileHandle.standardError.write(contentsOf: data) }
        }
    }

    func flush() { q.sync {} }
}

func log(_ ev: String, _ fields: [String: Any] = [:]) { Log.shared.write(ev, fields) }

func jsonLine(_ o: [String: Any]) -> Data? {
    guard JSONSerialization.isValidJSONObject(o),
        var d = try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys, .withoutEscapingSlashes])
    else { return nil }
    d.append(0x0A)
    return d
}

enum Mode { case app, stdioTest, daemonTest, measure, selftest }

struct Options {
    var mode: Mode = .app
    var dataDir: String?
    var project: String?
    var out: String?
    var fakeMic: String?             // 마이크 대신 쓸 WAV
    var simulatedMicStatus: String?  // granted | denied | undetermined
    var simulatedKeys: [(down: Double, up: Double)] = []
    var audible = false
    var showHud = false
    var withOrca = false             // 감시자가 띄웠다. 창을 앞으로 내지 않는다.
    var orcaID: String?              // Orca 대신 지켜볼 앱
    var link: String?                // orca-link.json 대신 쓸 파일

    /// 시험에서는 마이크를 열거나, 권한 창·설정 화면을 띄우거나, 다른 앱을 앞으로 가져오지 않는다.
    var isTest: Bool { mode == .stdioTest || mode == .daemonTest || mode == .selftest || (mode == .measure && fakeMic != nil) }

    static let usage = """
        OrcaVoice [방식] [옵션]
          (없음)          데몬을 띄우고 메뉴 막대에서 동작
          --measure       데몬 없이 단축키와 마이크만 재는 방식
          --stdio-test    자신의 표준 입출력으로 데몬 메시지를 주고받는 시험
          --daemon-test   설정의 bins.node로 데몬을 띄우되 소리와 마이크를 쓰지 않는 시험
          --selftest      점검 결과를 JSON으로 출력
        옵션
          --data-dir <폴더>  --project <폴더>  --out <폴더>(selftest 결과 파일)
          시험용: --fake-mic <wav>  --simulate-mic-status granted|denied|undetermined
                  --orca-id <번들 ID> --link <상태 파일>  (가짜 Orca로 함께 켜고 끄기를 시험)
                  --simulate-keys 누름-뗌[,누름-뗌…] (ready 이후 ms)  --audible  --show-hud
        """

    static func parse(_ argv: [String]) throws -> Options {
        var o = Options()
        var a = argv[...]
        func value(_ name: String) throws -> String {
            guard let v = a.popFirst() else { throw AppError("\(name)에 값이 없습니다") }
            return v
        }
        while let x = a.popFirst() {
            switch x {
            case "--stdio-test": o.mode = .stdioTest
            case "--daemon-test": o.mode = .daemonTest
            case "--measure": o.mode = .measure
            case "--selftest": o.mode = .selftest
            case "--data-dir": o.dataDir = try value(x)
            case "--project": o.project = try value(x)
            case "--out": o.out = try value(x)
            case "--fake-mic": o.fakeMic = try value(x)
            case "--simulate-mic-status":
                let v = try value(x)
                guard ["granted", "denied", "undetermined"].contains(v) else { throw AppError("알 수 없는 권한 상태: \(v)") }
                o.simulatedMicStatus = v
            case "--simulate-keys":
                o.simulatedKeys = try value(x).split(separator: ",").map {
                    let p = $0.split(separator: "-").compactMap { Double($0) }
                    guard p.count == 2, p[1] >= p[0] else { throw AppError("--simulate-keys 형식 오류: \($0)") }
                    return (p[0], p[1])
                }
            case "--with-orca": o.withOrca = true
            case "--orca-id": o.orcaID = try value(x)
            case "--link": o.link = try value(x)
            case "--audible": o.audible = true
            case "--show-hud": o.showHud = true
            case "-h", "--help":
                print(usage)
                exit(0)
            default:
                if x.hasPrefix("-psn") { continue }
                throw AppError("알 수 없는 옵션: \(x)")
            }
        }
        if !o.isTest, o.fakeMic != nil || o.simulatedMicStatus != nil || !o.simulatedKeys.isEmpty || o.orcaID != nil || o.link != nil {
            throw AppError("시험용 옵션은 --stdio-test나 --daemon-test, 또는 --measure --fake-mic과 함께 써야 합니다")
        }
        return o
    }
}

/// 데몬을 띄우기 전에 필요한 값만 config.json에서 읽는다. 파일을 만드는 것은 데몬의 일이다.
struct LocalConfig {
    var node = "/opt/homebrew/bin/node"
    var hotkey = "ctrl+shift+space"
    var dataDir: String?

    static let defaultDataDir = "~/Library/Application Support/orca-voice"

    static func load() -> LocalConfig {
        var c = LocalConfig()
        let path = ProcessInfo.processInfo.environment["ORCA_VOICE_CONFIG"] ?? defaultDataDir + "/config.json"
        guard let d = FileManager.default.contents(atPath: expandHome(path)),
            let o = try? JSONSerialization.jsonObject(with: d) as? [String: Any]
        else { return c }
        // 점이 든 키("bins.node")와 중첩된 객체를 모두 받는다.
        let node = (o["bins"] as? [String: Any])?["node"] ?? o["bins.node"]
        if let v = node as? String { c.node = expandHome(v) }
        if let v = o["hotkey"] as? String { c.hotkey = v }
        if let v = o["dataDir"] as? String { c.dataDir = expandHome(v) }
        return c
    }
}
