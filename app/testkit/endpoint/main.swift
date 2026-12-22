// 이미 있는 합성 음성으로 말끝 판단을 잰다. 소리를 내지 않고 앱도 띄우지 않는다.
//   scripts/endpoint-eval.sh
// 문장 가운데의 조용한 곳에 쉼을 넣어, 쉬는 동안 말을 잘라 버리는 비율과 말끝부터 판단까지의 시간을 센다.
// "모두 N초"는 원래 있던 쉼까지 합쳐 N초, "1초 더"는 원래 쉼에 1초를 더한 것이다.
import AVFoundation

let rate = 16000, window = 480

func read(_ path: String) -> [Double]? {
    guard let f = try? AVAudioFile(forReading: URL(fileURLWithPath: path)), f.length > 0,
        let b = AVAudioPCMBuffer(pcmFormat: f.processingFormat, frameCapacity: AVAudioFrameCount(f.length)), (try? f.read(into: b)) != nil,
        let p = b.floatChannelData?[0]
    else { return nil }
    let step = f.processingFormat.sampleRate / Double(rate)
    return (0..<Int(Double(b.frameLength) / step)).map { Double(p[Int(Double($0) * step)]) }
}

func levels(_ x: [Double]) -> [Double] {
    stride(from: 0, to: x.count - window + 1, by: window).map { i in (x[i..<i + window].reduce(0) { $0 + $1 * $1 } / Double(window)).squareRoot() }
}

struct Random {
    var s: UInt64 = 20261223
    mutating func next() -> Double {
        s = s &* 6364136223846793005 &+ 1442695040888963407
        return Double(s >> 33) / Double(1 << 31)
    }
    mutating func gauss() -> Double { (-2 * log(max(1e-12, next()))).squareRoot() * cos(2 * .pi * next()) }
}
var random = Random()
func noise(_ n: Int, _ rms: Double) -> [Double] { rms == 0 ? [Double](repeating: 0, count: n) : (0..<n).map { _ in random.gauss() * rms } }

/// 마이크처럼 0.1초씩 들어올 때 처음으로 말이 끝났다고(또는 말이 없었다고) 본 때. 못 정하면 nil
func decide(_ l: [Double], skip: Int, quietMs: Double) -> (ms: Double, verdict: Endpoint.Verdict)? {
    var got = 0
    while got < l.count * window {
        got += rate / 10
        let v = Endpoint.judge(Array(l[0..<min(l.count, got / window)]), skip: skip, quietMs: quietMs)
        if v != .listening { return (Double(got) / 16, v) }
    }
    return nil
}

func median(_ v: [Double]) -> Double { v.isEmpty ? .nan : v.sorted()[v.count / 2] }
func f(_ v: Double) -> String { String(format: "%.0f", v) }

let tink = read("/System/Library/Sounds/Tink.aiff") ?? []
let chimeSkip = Int(ProcessInfo.processInfo.environment["SKIP"] ?? "20")!

// 녹음마다 말소리의 처음과 끝, 문장 안에서 가장 조용한 곳을 찾는다.
struct Clip { let x: [Double], gap: Int?, pause: Double }
var clips: [Clip] = []
for path in CommandLine.arguments.dropFirst() {
    guard var x = read(path) else { continue }
    let l = levels(x), peak = l.max() ?? 0
    guard peak > 0.01, let first = l.firstIndex(where: { $0 > peak * 0.02 }), let last = l.lastIndex(where: { $0 > peak * 0.02 }) else { continue }
    // 다른 크기로 녹음된 파일을 실제 마이크에 가까운 크기로 맞춘다.
    let gain = 0.12 / peak
    x = x[first * window..<min(x.count, (last + 1) * window)].map { $0 * gain }
    let m = levels(x)
    // 쉼은 문장 가운데(양 끝 0.4초를 뺀 곳)의 조용한 구간에 넣는다.
    var gap: Int?
    if m.count > 34 { gap = (13..<m.count - 13).min { m[$0] < m[$1] }.map { $0 * window + window / 2 } }
    // 그곳에 원래 있던 쉼의 길이. 말소리의 가장 큰 구간의 5%보다 작으면 쉼으로 본다.
    var pause = 0.0
    if let g = gap.map({ $0 / window }), m[g] < 0.006 {
        var (a, b) = (g, g)
        while a > 0, m[a - 1] < 0.006 { a -= 1 }
        while b < m.count - 1, m[b + 1] < 0.006 { b += 1 }
        pause = Double(b - a + 1) * 0.03
    }
    clips.append(Clip(x: x, gap: gap, pause: pause))
}
let gaps = clips.filter { $0.gap != nil }.count
print("음성 \(clips.count)개, 쉼을 넣을 수 있는 것 \(gaps)개(원래 있던 쉼은 최대 \(f((clips.map(\.pause).max() ?? 0) * 1000))ms), 앞의 무시 구간 \(chimeSkip * 30)ms\n")
print("| 주변 소리 | 고요 기준 | 모두 1.0초 쉼 | 모두 1.2초 쉼 | 1초 더 쉼 | 쉼 없는 말을 자름 | 말끝부터 판단까지 중앙값 / 최대 | 끝을 못 찾음 |")
print("|---|---|---|---|---|---|---|---|")

/// 누르고 0.6초 뒤에 말을 시작한다. 앱의 신호음이 마이크에 작게 들어온다.
func scene(_ c: Clip, _ rest: Double, _ level: Double) -> (l: [Double], end: Double) {
    var talk = c.x
    if let g = c.gap, rest > 0 { talk.insert(contentsOf: [Double](repeating: 0, count: Int(rest * Double(rate))), at: g) }
    var x = [Double](repeating: 0, count: rate * 6 / 10) + talk + [Double](repeating: 0, count: rate * 5 / 2)
    for (i, v) in tink.enumerated() where rate / 10 + i < x.count { x[rate / 10 + i] += v * 0.1 }
    let n = noise(x.count, level)
    for i in x.indices { x[i] += n[i] }
    return (levels(x), Double(rate * 6 / 10 + talk.count) / 16)
}

// 주변 소리의 RMS. 0.003은 조용한 방, 0.01은 선풍기 옆 정도로 잡았다. 말소리의 가장 큰 구간은 0.12다.
for level in [0.0, 0.003, 0.01] {
    let plain = clips.map { scene($0, 0, level) }
    let broken = clips.filter { $0.gap != nil }
    let paused = [broken.map { scene($0, max(0, 1.0 - $0.pause), level) }, broken.map { scene($0, max(0, 1.2 - $0.pause), level) }, broken.map { scene($0, 1, level) }]
    for quiet in [1200.0, 1400, 1500, 1600, 1800, 2000] {
        var early = 0, missed = 0, waits: [Double] = []
        for s in plain {
            guard let d = decide(s.l, skip: chimeSkip, quietMs: quiet) else {
                missed += 1
                continue
            }
            if d.ms < s.end { early += 1 } else { waits.append(d.ms - s.end) }
        }
        func pct(_ n: Int, _ d: Int) -> String { String(format: "%d (%.1f%%)", n, 100 * Double(n) / Double(max(1, d))) }
        let cut = paused.map { set in pct(set.filter { s in decide(s.l, skip: chimeSkip, quietMs: quiet).map { $0.ms < s.end } ?? false }.count, gaps) }
        print("| \(level) | \(f(quiet))ms | \(cut.joined(separator: " | ")) | \(pct(early, clips.count)) | \(f(median(waits))) / \(f(waits.max() ?? .nan))ms | \(missed) |")
    }
}

// 아무 말이 없을 때. 신호음과 키 소리, 주변 소리만 있다.
print("\n| 말이 없을 때 | 결과 |\n|---|---|")
for (name, level, clicks) in [("고요", 0.0, false), ("조용한 방", 0.003, false), ("선풍기 옆", 0.01, false), ("조용한 방, 키보드 소리", 0.003, true)] {
    var x = noise(rate * 9, level)
    for (i, v) in tink.enumerated() { x[rate / 10 + i] += v * 0.1 }
    if clicks { for k in 1..<12 { for i in 0..<240 { x[k * rate * 7 / 10 + i] += random.gauss() * 0.05 } } }
    let d = decide(levels(x), skip: chimeSkip, quietMs: Endpoint.quietMs)
    print("| \(name) | \(d.map { "\(f($0.ms))ms, \($0.verdict)" } ?? "9초 안에 정하지 못함") |")
}

/// 신호음이 들어온 크기에 따라 신호음만으로 말이 시작된 것으로 보는가
print("\n| 마이크에 들어온 신호음의 크기(원음 대비) | 말하기 전 2.5초를 쉬었을 때 |\n|---|---|")
if let c = clips.first(where: { $0.gap != nil }) {
    for gain in [0.05, 0.2, 0.5, 1.0] {
        var x = [Double](repeating: 0, count: rate * 5 / 2) + c.x + [Double](repeating: 0, count: rate * 3)
        for (i, v) in tink.enumerated() { x[rate / 10 + i] += v * gain }
        let n = noise(x.count, 0.003)
        for i in x.indices { x[i] += n[i] }
        let end = Double(rate * 5 / 2 + c.x.count) / 16
        let d = decide(levels(x), skip: chimeSkip, quietMs: Endpoint.quietMs)
        print("| \(gain) | \(d.map { $0.ms < end ? "말하기 전에 끝냄(\(f($0.ms))ms)" : "정상, 말끝 뒤 \(f($0.ms - end))ms" } ?? "끝을 못 찾음") |")
    }
}
