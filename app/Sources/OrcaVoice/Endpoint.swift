// 톡 눌러 말할 때 말이 끝났는지 소리 크기로 판단한다(D15). 순수 함수라 파일로 빠르게 시험할 수 있다.
import Foundation

enum Endpoint {
    /// 한 구간의 길이(ms). Recorder가 재는 음량의 단위다.
    static let windowMs = 30.0
    /// 이만큼 조용하면 말이 끝난 것으로 본다. 1초쯤 쉬는 말을 자르지 않게 여유를 둔다(docs/progress/app-tap-lifecycle.md).
    static let quietMs = 1800.0
    /// 이때까지 말을 시작하지 않으면 그만둔다.
    static let giveUpMs = 5000.0
    /// 말로 인정하는 가장 짧은 소리의 합. 키 소리나 짧은 잡음 뒤의 고요를 말끝으로 보지 않는다.
    static let voicedMs = 150.0

    enum Verdict: Equatable {
        case listening
        /// 말이 끝났다. speechEnd는 마지막 말소리 다음 구간의 번호다.
        case ended(speechEnd: Int)
        /// 아무 말도 없었다.
        case silent
    }

    /// levels는 녹음 시작부터의 구간별 RMS(0~1). 앞의 skip 구간(키를 누른 소리와 앱의 신호음)만으로는 말을 시작한 것으로 보지 않는다.
    /// 처음부터 다시 셈하므로, 말이 커지거나 주변 소리를 알게 되면 앞의 판단도 함께 바로잡힌다.
    static func judge(_ levels: [Double], skip: Int = 0, quietMs: Double = quietMs) -> Verdict {
        let n = levels.count
        guard n > 0 else { return .listening }
        let limit = threshold(levels, skip: skip)
        var voiced = 0, early = 0, last = 0
        var i = 0
        while i < n {
            guard levels[i] >= limit else {
                i += 1
                continue
            }
            var j = i
            while j < n, levels[j] >= limit { j += 1 }
            if j - i >= 2 {  // 30ms짜리 딸깍 소리는 세지 않는다.
                voiced += max(0, j - max(i, skip))
                early += max(0, min(j, skip) - i)
                last = j
            }
            i = j
        }
        let quiet = Double(n - last) * windowMs
        if Double(voiced) * windowMs >= voicedMs { return quiet >= quietMs ? .ended(speechEnd: last) : .listening }
        guard Double(n) * windowMs >= giveUpMs else { return .listening }
        if voiced + early == 0 { return .silent }
        // 아주 짧은 소리뿐이다. 말인지는 받아쓰기가 가린다.
        return quiet >= quietMs ? .ended(speechEnd: last) : .listening
    }

    /// 말소리와 주변 소리를 가르는 크기
    static func threshold(_ levels: [Double], skip: Int = 0) -> Double {
        let rest = levels.count > skip ? Array(levels[skip...]) : levels
        let peak = rest.max() ?? 0
        let noise = rest.sorted()[rest.count / 10]
        // 크기가 오르내리지 않으면 선풍기 같은 일정한 소리다. 두드러진 소리가 없으므로 말로 보지 않는다.
        if peak < noise * 3 { return max(0.006, noise * 3) }
        // 쉬지 않고 말하면 noise도 말소리다. 가장 큰 소리의 1/3쯤보다 높게 잡지 않아야 작은 음절을 놓치지 않는다.
        // 더 낮추면(1/5) 선풍기나 음악 옆에서 작게 말할 때 주변 소리가 늘 경계를 넘어 듣기가 끝나지 않는다.
        return max(0.006, peak * 0.05, min(noise * 2.5, peak * 0.35))
    }
}
