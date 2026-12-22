// Apple 온디바이스 인식(SpeechTranscriber). 승인 교차 확인과 예비 엔진으로 쓴다.
import AVFoundation
import Speech

enum AppleStt {
    static func transcribe(_ path: String) async throws -> String {
        guard SpeechTranscriber.isAvailable else { throw AppError("이 맥에서 SpeechTranscriber를 쓸 수 없습니다") }
        // 모델을 몰래 내려받지 않는다. 설치되지 않았으면 실패로 알린다.
        // AssetInventory.status는 모델이 있어도 이 앱이 예약하지 않았으면 supported를 돌려주므로 쓰지 않는다.
        guard await SpeechTranscriber.installedLocales.contains(where: { $0.identifier(.bcp47) == "ko-KR" }) else {
            throw AppError("한국어 인식 모델이 설치되지 않았습니다")
        }
        let m = SpeechTranscriber(locale: Locale(identifier: "ko_KR"), preset: .transcription)
        let file = try AVAudioFile(forReading: URL(fileURLWithPath: path))
        guard file.length > 0 else { return "" }
        let an = SpeechAnalyzer(modules: [m], options: .init(priority: .userInitiated, modelRetention: .processLifetime))
        let text = Task { () -> String in
            var s = ""
            for try await r in m.results { s += String(r.text.characters) }
            return s
        }
        do {
            if let end = try await an.analyzeSequence(from: file) {
                try await an.finalizeAndFinish(through: end)
            } else {
                await an.cancelAndFinishNow()
            }
        } catch {
            text.cancel()
            await an.cancelAndFinishNow()
            throw error
        }
        return try await text.value.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// 결과나 시간 초과 중 먼저 온 것 하나만 메인 스레드로 알린다.
    static func transcribe(_ path: String, timeout: Double, _ done: @escaping (Result<String, Error>) -> Void) {
        var finished = false
        let once: (Result<String, Error>) -> Void = { r in
            DispatchQueue.main.async {
                guard !finished else { return }
                finished = true
                done(r)
            }
        }
        let task = Task {
            do { once(.success(try await transcribe(path))) } catch { once(.failure(error)) }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + timeout) {
            if !finished { task.cancel() }
            once(.failure(AppError("시간 초과")))
        }
    }
}
