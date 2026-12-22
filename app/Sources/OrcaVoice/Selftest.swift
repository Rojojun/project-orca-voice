// --selftest: 마이크와 권한 창 없이 앱의 기능을 점검하고 JSON 하나를 출력한다. 소리는 음량 0으로 낸다.
import AVFoundation
import AppKit
import OrcaLink

final class Selftest {
    private let out: URL
    private var checks: [[String: Any]] = []
    private let player = Player(volume: 0)
    private var events: [(id: String, at: Double, what: String)] = []
    private let sample = "승인합니다. 워커 세 개의 상태를 알려 주세요."

    init(_ opt: Options) throws {
        out = URL(fileURLWithPath: opt.out ?? NSTemporaryDirectory() + "orca-voice-selftest-\(getpid())")
        try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
    }

    private func spin(until: () -> Bool, timeout: Double) {
        let end = Date().addingTimeInterval(timeout)
        while !until(), Date() < end { RunLoop.main.run(until: Date().addingTimeInterval(0.005)) }
    }

    private func check(_ name: String, _ body: () throws -> [String: Any]) {
        let t0 = nowMs()
        var r: [String: Any] = ["name": name]
        do {
            r["detail"] = try body()
            r["ok"] = true
        } catch {
            r["error"] = "\(error)"
            r["ok"] = false
        }
        r["ms"] = Int(nowMs() - t0)
        checks.append(r)
    }

    private func expect(_ c: Bool, _ why: @autoclosure () -> String) throws { if !c { throw AppError(why()) } }

    private func ended(_ id: String) -> (at: Double, outcome: String)? {
        events.first { $0.id == id && $0.what != "started" }.map { ($0.at, $0.what) }
    }
    private func started(_ id: String) -> Double? { events.first { $0.id == id && $0.what == "started" }?.at }

    /// 노드가 실제로 내보낸 소리의 최대값. 음량 0은 믹서에서 걸리므로 재생 내용을 확인할 수 있다.
    private func measuringPeak(_ body: () throws -> Void) rethrows -> Float {
        var peak: Float = 0
        let lock = NSLock()
        player.node.installTap(onBus: 0, bufferSize: 1024, format: nil) { b, _ in
            guard let p = b.floatChannelData?[0] else { return }
            var m: Float = 0
            for i in 0..<Int(b.frameLength) { m = max(m, abs(p[i])) }
            lock.lock()
            peak = max(peak, m)
            lock.unlock()
        }
        defer { player.node.removeTap(onBus: 0) }
        try body()
        lock.lock()
        defer { lock.unlock() }
        return peak
    }

    func run() -> Bool {
        player.onStarted = { [unowned self] id, at in events.append((id, at, "started")) }
        player.onEnded = { [unowned self] id, at, o in events.append((id, at, o.rawValue)) }
        let synth = out.appendingPathComponent("synth.wav")
        let fake = out.appendingPathComponent("recorded.wav")
        var synthSeconds = 0.0

        check("bundle") {
            let usage = Bundle.main.object(forInfoDictionaryKey: "NSMicrophoneUsageDescription") as? String
            // 시험용으로 따로 빌드한 앱만 이 키를 갖는다.
            let want = Bundle.main.object(forInfoDictionaryKey: "OrcaVoiceTestID") as? String ?? "dev.orcavoice.app"
            try expect(Bundle.main.bundleIdentifier == want, "번들 안에서 실행되지 않음")
            try expect(!(usage ?? "").isEmpty, "마이크 사용 목적 문구 없음")
            return ["id": Bundle.main.bundleIdentifier!, "micUsage": usage!, "micStatus": MicPermission.status]
        }
        check("hotkey_parse") {
            let ok = ["ctrl+shift+space", "Cmd+Opt+K", "f13", "ctrl + 1"]
            let bad = ["", "space", "ctrl+", "ctrl+a+b", "hyper+x", "ctrl+f21"]
            for s in ok { try expect(KeyCombo.parse(s) != nil, "해석 실패: \(s)") }
            for s in bad { try expect(KeyCombo.parse(s) == nil, "잘못 허용: \(s)") }
            return ["accepted": ok, "rejected": bad]
        }
        check("hotkey_register") {
            let h = Hotkey()
            var got: [Bool] = []
            h.onKey = { d, _ in got.append(d) }
            defer { h.unregister() }
            let combo = LocalConfig.load().hotkey  // 시험 설정으로 사용자의 단축키를 피할 수 있다.
            try h.register(combo)
            for d in [true, false] {
                let st = h.sendSyntheticEvent(down: d)
                try expect(st == noErr, "이벤트 처리 실패 \(st)")
            }
            try expect(got == [true, false], "누름과 뗌을 받지 못함: \(got)")
            let before = h.combo
            try expect((try? h.register("nonsense")) == nil && h.combo == before, "잘못된 단축키가 이전 등록을 지움")
            return ["hotkey": combo, "events": ["pressed", "released"], "note": "실제 키가 아니라 만든 Carbon 이벤트"]
        }
        check("tts_to_file") {
            try expect(player.voice != nil, "한국어 음성 없음")
            var file: AVAudioFile?
            var done = false
            var failure: Error?
            var first: Double?
            var peak: Float = 0
            let t0 = nowMs()
            player.synthesize(sample) { b in
                guard let b else {
                    done = true
                    return
                }
                if first == nil { first = nowMs() - t0 }
                for i in 0..<Int(b.frameLength) { peak = max(peak, abs(b.floatChannelData![0][i])) }
                do {
                    if file == nil {
                        file = try AVAudioFile(
                            forWriting: synth,
                            settings: [
                                AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: b.format.sampleRate, AVNumberOfChannelsKey: 1,
                                AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false,
                            ])
                    }
                    try file?.write(from: b)
                } catch { failure = error }
            }
            spin(until: { done }, timeout: 15)
            file = nil  // 닫아야 머리글이 완성된다.
            if let failure { throw failure }
            try expect(done, "합성이 끝나지 않음")
            let f = try AVAudioFile(forReading: synth)
            synthSeconds = Double(f.length) / f.processingFormat.sampleRate
            try expect(synthSeconds > 1 && peak > 0.01, "소리가 없음: \(synthSeconds)초, 최대 \(peak)")
            return ["file": synth.path, "seconds": synthSeconds, "peak": Double(peak), "voice": player.voice!.identifier, "firstBufferMs": Int(first ?? -1)]
        }
        check("play_text") {
            let t0 = nowMs()
            player.play(id: "text", text: "상태를 확인했어요.")
            spin(until: { ended("text") != nil }, timeout: 15)
            guard let s = started("text"), let e = ended("text") else { throw AppError("재생 알림 없음") }
            try expect(e.outcome == "done", "결과가 \(e.outcome)")
            try expect(e.at - s > 500, "재생이 너무 짧음: \(e.at - s)ms")
            return ["startMs": Int(s - t0), "playedMs": Int(e.at - s), "outcome": e.outcome]
        }
        check("play_audio") {
            let peak = measuringPeak {
                player.play(id: "wav", wav: synth.path)
                spin(until: { ended("wav") != nil }, timeout: synthSeconds + 8)
            }
            guard let s = started("wav"), let e = ended("wav") else { throw AppError("재생 알림 없음") }
            try expect(e.outcome == "done", "결과가 \(e.outcome)")
            let played = (e.at - s) / 1000
            try expect(abs(played - synthSeconds) < 0.5, "재생 \(played)초, 파일 \(synthSeconds)초")
            try expect(peak > 0.01, "내보낸 소리가 없음")
            player.play(id: "missing", wav: out.appendingPathComponent("no-such.wav").path)
            try expect(ended("missing")?.outcome == "failed", "없는 파일이 failed로 끝나지 않음")
            return ["playedSeconds": played, "fileSeconds": synthSeconds, "renderedPeak": Double(peak), "missingFile": "failed"]
        }
        check("play_more") {
            // 끊김 없는 사인파를 넷으로 잘라 이어 보낸다. 이음새가 비면 내보낸 소리에 0이 이어진다.
            let rate = 24000.0, size = 7200
            let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 1)!
            var parts: [String] = []
            for p in 0..<4 {
                let b = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(size))!
                b.frameLength = AVAudioFrameCount(size)
                for i in 0..<size { b.floatChannelData![0][i] = 0.3 * Float(sin(Double(p * size + i) * 0.1)) }
                let u = out.appendingPathComponent("part-\(p).wav")
                let f = try AVAudioFile(
                    forWriting: u,
                    settings: [
                        AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: rate, AVNumberOfChannelsKey: 1, AVLinearPCMBitDepthKey: 16,
                        AVLinearPCMIsFloatKey: false,
                    ])
                try f.write(from: b)
                parts.append(u.path)
            }
            func notices(_ id: String) -> Int { events.filter { $0.id == id }.count }

            // 1. 이음새
            var heard: [Float] = []
            let lock = NSLock()
            player.play(id: "more", wav: parts[0], more: true)
            player.node.installTap(onBus: 0, bufferSize: 1024, format: nil) { b, _ in
                guard let p = b.floatChannelData?[0] else { return }
                lock.lock()
                heard.append(contentsOf: UnsafeBufferPointer(start: p, count: Int(b.frameLength)))
                lock.unlock()
            }
            for p in 1..<4 {
                spin(until: { false }, timeout: 0.1)
                player.play(id: "more", wav: parts[p], more: true)
            }
            try expect(ended("more") == nil, "마지막 소리가 오기 전에 끝남")
            player.play(id: "more", wav: "", more: false)
            spin(until: { ended("more") != nil }, timeout: 5)
            player.node.removeTap(onBus: 0)
            guard let s = started("more"), let e = ended("more") else { throw AppError("재생 알림 없음") }
            lock.lock()
            let loud = heard.indices.filter { abs(heard[$0]) > 0.005 }
            lock.unlock()
            let gap = zip(loud, loud.dropFirst()).map { $1 - $0 }.max() ?? 0
            try expect(e.outcome == "done" && notices("more") == 2, "알림이 시작과 끝 하나씩이 아님")
            try expect(loud.count > size * 3, "내보낸 소리가 모자람: \(loud.count)")
            try expect(Double(gap) / rate < 0.002, "이음새가 \(Double(gap) / rate * 1000)ms 빔")
            try expect(abs((e.at - s) - 1200) < 300, "재생 \(e.at - s)ms")

            // 2. 늦게 온 소리는 이어서 재생하고 끝도 그 뒤에 알린다.
            player.play(id: "late", wav: parts[0], more: true)
            spin(until: { false }, timeout: 0.8)
            try expect(ended("late") == nil, "다음 소리를 기다리지 않고 끝남")
            player.play(id: "late", wav: parts[1], more: false)
            spin(until: { ended("late") != nil }, timeout: 3)
            guard let ls = started("late"), let le = ended("late") else { throw AppError("늦은 소리의 알림 없음") }
            try expect(le.outcome == "done" && le.at - ls > 1000, "늦은 소리를 재생하지 않음: \(le.at - ls)ms")

            // 3. 멈춘 뒤에 온 나머지는 버린다. 다음 소리는 정상이다.
            player.play(id: "cut", wav: parts[0], more: true)
            spin(until: { false }, timeout: 0.1)
            player.stop()
            try expect(ended("cut")?.outcome == "stopped" && player.isDropped("cut"), "멈춘 소리의 나머지를 버리지 않음")
            // 4. 다른 id가 오면 앞의 것을 멈추고 새로 시작한다.
            player.play(id: "old", wav: parts[0], more: true)
            player.play(id: "new", wav: parts[1], more: false)
            spin(until: { ended("new") != nil }, timeout: 3)
            try expect(ended("old")?.outcome == "stopped" && player.isDropped("old") && ended("new")?.outcome == "done", "바뀐 소리 처리 오류")
            // 5. 이어질 소리가 끝내 오지 않거나 읽을 수 없으면 실패로 끝낸다.
            player.lateLimit = 0.3
            player.play(id: "never", wav: parts[0], more: true)
            spin(until: { ended("never") != nil }, timeout: 3)
            player.lateLimit = 10
            player.play(id: "broken", wav: parts[0], more: true)
            player.play(id: "broken", wav: out.appendingPathComponent("no-such.wav").path, more: true)
            try expect(ended("never")?.outcome == "failed" && ended("broken")?.outcome == "failed", "오지 않는 소리가 failed로 끝나지 않음")
            for id in ["late", "cut", "old", "new", "never", "broken"] { try expect(notices(id) == 2, "\(id): 알림이 \(notices(id))개") }
            return ["longestGapMs": Double(gap) / rate * 1000, "playedMs": Int(e.at - s)]
        }
        check("play_stop") {
            var r: [String: Any] = [:]
            for (id, start) in [
                ("stop-text", { [unowned self] in player.play(id: "stop-text", text: String(repeating: sample, count: 4)) }),
                ("stop-wav", { [unowned self] in player.play(id: "stop-wav", wav: synth.path) }),
            ] {
                start()
                spin(until: { started(id) != nil }, timeout: 8)
                spin(until: { false }, timeout: 0.4)
                try expect(started(id) != nil && ended(id) == nil, "\(id): 재생 중이 아님")
                let t0 = nowMs()
                player.stop()
                guard let e = ended(id) else { throw AppError("\(id): 중단 알림 없음") }
                try expect(e.outcome == "stopped" && !player.node.isPlaying, "\(id): \(e.outcome)")
                r[id + "Ms"] = (nowMs() - t0).rounded()
            }
            // 중단한 문장의 남은 버퍼가 다음 문장에 섞이지 않는지
            player.play(id: "after", text: "네, 멈췄어요.")
            spin(until: { ended("after") != nil }, timeout: 10)
            try expect(ended("after")?.outcome == "done", "중단 뒤 재생 실패")
            try expect(events.filter { $0.id == "stop-text" }.count == 2, "중단한 문장의 알림이 더 옴")
            return r
        }
        check("record_wav") {
            // 진짜 마이크 대신 합성 음성을 실제 속도로 흘려 녹음 경로 전체를 지난다.
            var got: Result<Recording, Error>?
            var first: Double?
            let rec = Recorder(source: FileMic(synth), url: fake)
            rec.onFirstBuffer = { a, _ in first = a }
            let t0 = nowMs()
            rec.start()
            spin(until: { false }, timeout: synthSeconds + 0.2)
            let up = nowMs()
            rec.finish(releasedAt: up) { got = $0 }
            spin(until: { got != nil }, timeout: 3)
            guard let r = try got?.get() else { throw AppError("녹음 결과 없음") }
            let f = try AVAudioFile(forReading: r.wav)
            try expect(f.fileFormat.sampleRate == 16000 && f.fileFormat.channelCount == 1, "형식이 16kHz 모노가 아님")
            let sec = Double(f.length) / 16000
            try expect(abs(sec - (up - t0) / 1000) < 0.15, "녹음 \(sec)초, 누른 시간 \((up - t0) / 1000)초")
            try expect(r.peakRms > 0.01 && r.peakRms <= 1, "peakRms \(r.peakRms)")
            return ["seconds": sec, "peakRms": r.peakRms, "firstBufferMs": Int((first ?? 0) - t0), "finishMs": Int(nowMs() - up)]
        }
        check("apple_stt") {
            var texts: [String: Any] = [:]
            for (name, u) in [("synth", synth), ("recorded", fake)] {
                var got: Result<String, Error>?
                let t0 = nowMs()
                AppleStt.transcribe(u.path, timeout: 15) { got = $0 }
                spin(until: { got != nil }, timeout: 16)
                guard let s = try got?.get() else { throw AppError("응답 없음") }
                try expect(s.contains("승인합니다"), "\(name): 인식 결과가 다름: \(s)")
                texts[name] = s
                texts[name + "Ms"] = Int(nowMs() - t0)
            }
            var bad: Result<String, Error>?
            AppleStt.transcribe("/nonexistent.wav", timeout: 5) { bad = $0 }
            spin(until: { bad != nil }, timeout: 6)
            if case .failure = bad {} else { throw AppError("없는 파일이 실패로 끝나지 않음") }
            return texts
        }
        check("ndjson") {
            var s = LineSplitter()
            let bytes = Data("{\"t\":\"play\",\"text\":\"안녕\"}\n{\"t\":\"stop\"}\n{\"t\"".utf8)
            var lines: [Data] = []
            for b in bytes { lines += s.push(Data([b])) }  // 한글 글자 가운데에서도 잘린다.
            try expect(lines.count == 2 && s.flush() == Data("{\"t\"".utf8), "줄 나누기 오류")
            let o = try JSONSerialization.jsonObject(with: lines[0]) as? Message
            try expect(o?["text"] as? String == "안녕", "한글이 깨짐")
            return ["lines": lines.count]
        }
        check("restart_policy") {
            var p = RestartPolicy()
            let d = [0.0, 2, 5, 10].map { p.nextDelay(now: $0) }
            try expect(d == [1, 2, 4, nil], "대기 시간 \(d)")
            var slow = RestartPolicy()
            let e = [0.0, 100, 200, 300].map { slow.nextDelay(now: $0) }
            try expect(e == [1, 1, 1, 1], "가끔 죽는 경우 \(e)")
            return ["delays": [1, 2, 4], "then": "give_up"]
        }
        check("heartbeat") {
            var h = Heartbeat()
            for _ in 0..<100 {
                try expect(!h.beat(), "답하는 데몬을 멈춘 것으로 봄")
                h.answered()
            }
            var n = 0
            while !h.beat() { n += 1 }
            try expect(n == Heartbeat.limit, "\(n)번")
            return ["seconds": Double(n + 1) * Heartbeat.everySec]
        }
        check("voice_menu") {
            let menu = NSMenu()
            AppDelegate.fillVoices(menu, [("a", "가"), ("b", "나")], "b", nil)
            try expect(menu.items.map(\.title) == ["가", "나"] && menu.items.map(\.state) == [.off, .on], "목소리 메뉴가 다름")
            try expect(menu.items.map { $0.representedObject as? String } == ["a", "b"], "목소리 id가 다름")
            AppDelegate.fillVoices(menu, [], nil, nil)
            try expect(menu.items.count == 1 && menu.items[0].action == nil, "빈 목록")
            AppDelegate.fillRates(menu, 1.2, nil)
            try expect(menu.items.count == Controller.rates.count + 1 && menu.items.first { $0.state == .on }?.title == "1.2배", "속도 메뉴가 다름")
            return [:]
        }
        check("play_rate") {
            // 사인파를 넷으로 이어 보내 빨라진 만큼 짧아지는지, 음높이가 그대로인지, 이음새가 비지 않는지 본다.
            let parts = (0..<4).map { out.appendingPathComponent("part-\($0).wav").path }
            var detail: [String: Any] = [:]
            defer { player.rate = 1 }
            for rate in [Float(1.15), 1.6, 0.8] {
                player.rate = rate
                let id = "rate-\(rate)"
                var heard: [Float] = []
                let lock = NSLock()
                player.play(id: id, wav: parts[0], more: true)
                player.pace.installTap(onBus: 0, bufferSize: 1024, format: nil) { b, _ in
                    guard let p = b.floatChannelData?[0] else { return }
                    lock.lock()
                    heard.append(contentsOf: UnsafeBufferPointer(start: p, count: Int(b.frameLength)))
                    lock.unlock()
                }
                for p in 1..<4 { player.play(id: id, wav: parts[p], more: p < 3) }
                spin(until: { ended(id) != nil }, timeout: 5)
                player.pace.removeTap(onBus: 0)
                guard let s = started(id), let e = ended(id) else { throw AppError("재생 알림 없음") }
                lock.lock()
                let loud = heard.indices.filter { abs(heard[$0]) > 0.03 }
                lock.unlock()
                guard let a = loud.first, let z = loud.last else { throw AppError("소리가 없음") }
                let gap = zip(loud, loud.dropFirst()).map { $1 - $0 }.max() ?? 0
                var crossings = 0
                for i in (a + 1)...z where heard[i - 1] < 0 && heard[i] >= 0 { crossings += 1 }
                let hz = Double(crossings) / (Double(z - a) / 24000), want = 0.1 * 24000 / (2 * Double.pi)
                let ms = e.at - s, expected = 1200 / Double(rate)
                try expect(abs(hz / want - 1) < 0.02, "\(rate)배: 음높이가 \(hz)Hz, 원래 \(want)Hz")
                try expect(Double(gap) / 24000 < 0.002, "\(rate)배: 이음새가 \(Double(gap) / 24)ms 빔")
                try expect(e.outcome == "done" && abs(ms - expected) < 250, "\(rate)배: 재생 \(ms)ms, 기대 \(expected)ms")
                // 끝 알림이 이르면 말끝이 잘린다.
                try expect(Double(z - a) / 24 > expected - 60, "\(rate)배: 내보낸 소리 \(Double(z - a) / 24)ms, 기대 \(expected)ms")
                detail["\(rate)"] = "\(Int(ms))ms, 이음새 \(Double(gap) / 24)ms, \(Int(hz))Hz, 소리 \(Int(Double(z - a) / 24))ms"
            }
            return detail
        }
        check("release") {
            // 가짜 마이크로 떼는 때를 바꿔 가며, 말이 끝났으면 바로 끝나고 말하는 중이면 끝까지 듣는지 본다.
            let talk = out.appendingPathComponent("talk.wav")
            let tone = (0..<16000).map { Int16(9000 * sin(2 * .pi * 200 * Double($0) / 16000)) }
            try writeWav(tone, to: talk)  // 1초 동안 말하고 그 뒤는 조용하다.
            var detail: [String: Any] = [:]
            for (name, hold, quick) in [("말이 끝난 뒤", 1.4, true), ("말하는 중", 0.7, false)] {
                let r = Recorder(source: FileMic(talk, chunk: 0.1), url: out.appendingPathComponent("release.wav"))
                r.start()
                spin(until: { false }, timeout: hold)
                let up = nowMs()
                var quiet: Double?
                r.whenQuiet(releasedAt: up) { _ in quiet = nowMs() - up }
                spin(until: { quiet != nil }, timeout: 0.25)
                var rec: Recording?
                r.finish(releasedAt: quiet == nil ? up + 250 : up) { rec = try? $0.get() }
                spin(until: { rec != nil }, timeout: 1)
                guard let rec else { throw AppError("\(name): 녹음이 끝나지 않음") }
                let ms = Double(rec.frames) / 16
                try expect((quiet != nil) == quick, "\(name): 조용함 판단 \(String(describing: quiet))")
                if quick { try expect(quiet! < 135, "\(name): \(quiet!)ms") } else { try expect(ms > hold * 1000 + 100, "\(name): 녹음 \(ms)ms") }
                detail[name] = "판단 \(quiet.map { "\(Int($0))ms" } ?? "안 함"), 녹음 \(Int(ms))ms"
            }
            // 신호음은 거의 사라지고 다른 소리는 남아야 한다.
            func level(_ hz: Double) -> Double {
                var s = (0..<3200).map { Int16(3000 * sin(2 * .pi * hz * Double($0) / 16000)) }
                Recorder.removeTick(&s, from: 0)
                return (s[800..<3200].reduce(0.0) { $0 + Double($1) * Double($1) } / 2400).squareRoot() / (3000 / 2.0.squareRoot())
            }
            try expect(level(Player.tickHz) < 0.05 && level(250) > 0.85 && level(1500) > 0.85, "걸러 내기: \(level(Player.tickHz)) \(level(250)) \(level(1500))")
            guard let at = player.tick() else { throw AppError("신호음을 내지 못함") }
            detail["신호음"] = "\(Int(nowMs() - at))ms"
            return detail
        }
        check("endpoint") {
            func level(_ parts: [(Double, Double)]) -> [Double] { parts.flatMap { [Double](repeating: $0.0, count: Int($0.1 / 0.03)) } }
            let quiet = 0.001, talk = level([(0.1, 0.12), (0.02, 0.06), (0.08, 0.12)])
            let word = level([(quiet, 1)]) + talk + talk
            func first(_ l: [Double], skip: Int = 20) -> (ms: Int, v: Endpoint.Verdict)? {
                for n in 1...l.count {
                    let v = Endpoint.judge(Array(l[..<n]), skip: skip)
                    if v != .listening { return (n * 30, v) }
                }
                return nil
            }
            let end = word.count
            let a = first(word + level([(quiet, 3)]))
            try expect(a?.v == .ended(speechEnd: end) && a!.ms == end * 30 + 1800, "말끝 \(String(describing: a))")
            // 1초 쉬고 이어 말하면 자르지 않는다.
            let b = first(word + level([(quiet, 1)]) + talk + level([(quiet, 3)]))
            try expect(b?.v == .ended(speechEnd: end + 33 + talk.count), "쉬는 말 \(String(describing: b))")
            try expect(first(level([(quiet, 7)]))?.v == .silent && first(level([(quiet, 7)]))!.ms < 5100, "무음")
            try expect(first(level([(0.03, 7)]))?.v == .silent, "선풍기 같은 일정한 소리")
            // 음악처럼 오르내리는 주변 소리 옆에서 작게 말해도 듣기가 끝난다.
            var soft: [Double] = (0..<260).map { (i: Int) -> Double in
                let wave: Double = abs(sin(Double(i) * Double.pi / 17))
                return 0.0055 + 0.0045 * wave
            }
            for (i, v) in (talk + talk).enumerated() { soft[33 + i] = max(soft[33 + i], v * 0.3) }
            let e = first(soft)
            try expect(e != nil && e!.ms < (33 + talk.count * 2) * 30 + 2000, "음악 옆의 작은 말 \(String(describing: e))")
            // 앱의 신호음은 말이 아니다. 그 뒤 3초를 생각하고 말해도 기다린다.
            let c = first(level([(quiet, 0.1), (0.05, 0.3), (quiet, 3)]) + talk + talk + level([(quiet, 3)]))
            try expect(c != nil && c!.ms > 5000, "신호음을 말로 봄 \(String(describing: c))")
            // 4.8초에 말을 시작해도 5초에 그만두지 않는다.
            let d = first(level([(quiet, 4.8)]) + talk + talk + talk + level([(quiet, 3)]))
            if case .ended = d?.v {} else { throw AppError("늦게 시작한 말 \(String(describing: d))") }
            // "응" 같은 짧은 말도 버리지 않는다. 딸깍 소리 하나는 말이 아니다.
            if case .ended = first(level([(quiet, 1), (0.1, 0.12), (quiet, 6)]))?.v {} else { throw AppError("짧은 말을 버림") }
            try expect(first(level([(quiet, 1)]) + [0.1] + level([(quiet, 6)]))?.v == .silent, "딸깍 소리")
            return ["판단": "말끝 뒤 \(a!.ms - end * 30)ms"]
        }
        check("hands_free") {
            // 0.5초 뒤에 1초 말하고 조용해진다. 말끝 0.5초 뒤까지만 파일에 남는지 본다.
            let talk = out.appendingPathComponent("hands.wav")
            var tone = [Int16](repeating: 0, count: 24000)
            for i in 8000..<24000 { tone[i] = Int16(9000 * sin(Double(i) * 2 * Double.pi * 200 / 16000)) }
            try writeWav(tone, to: talk)
            let r = Recorder(source: FileMic(talk, chunk: 0.1), url: out.appendingPathComponent("hands-out.wav"))
            var verdict: Endpoint.Verdict?, since = 0.0, rec: Recording?
            let t0 = nowMs()
            r.start()
            r.watchEnd { v, s in
                (verdict, since) = (v, s)
                r.finish(releasedAt: nowMs(), trim: true) { rec = try? $0.get() }
            }
            spin(until: { rec != nil }, timeout: 6)
            guard let rec, case .ended = verdict else { throw AppError("끝나지 않음: \(String(describing: verdict))") }
            let total = nowMs() - t0, ms = Double(rec.frames) / 16
            try expect(abs(ms - 2000) < 70, "녹음 \(ms)ms")
            try expect(since > 1790 && since < 2050 && total < 3700, "말끝부터 \(since)ms, 전체 \(total)ms")
            // 누르고 있는 동안에는 저절로 끝나지 않는다.
            let held = Recorder(source: FileMic(talk, chunk: 0.1), url: out.appendingPathComponent("hands-held.wav"))
            var early = false
            held.start()
            held.watchEnd { _, _ in early = true }
            held.pauseEnd()
            spin(until: { early }, timeout: 3.8)
            held.cancel()
            try expect(!early, "누르고 있는데 끝냄")
            return ["sinceSpeechMs": Int(since), "recordedMs": Int(ms)]
        }
        check("orca_rules") {
            var s = LinkState()
            try expect(!s.shouldLaunch(orca: "1@1", appRunning: false), "정하지 않았는데 띄움")
            s.follow = true
            try expect(s.shouldLaunch(orca: "1@1", appRunning: false) && !s.shouldLaunch(orca: "1@1", appRunning: true) && !s.shouldLaunch(orca: nil, appRunning: false), "띄우기")
            s.quitDuring = "1@1"
            try expect(!s.shouldLaunch(orca: "1@1", appRunning: false) && s.shouldLaunch(orca: "2@9", appRunning: false), "직접 끈 뒤")
            s.quitDuring = nil
            try expect(!s.shouldRelaunch(orca: "1@1"), "고장으로 꺼진 앱을 다시 띄움")
            s.autoQuit = true
            try expect(s.shouldRelaunch(orca: "1@1") && !s.shouldRelaunch(orca: nil), "끝내는 사이에 돌아온 Orca")
            s.follow = false
            try expect(!s.shouldLaunch(orca: "1@1", appRunning: false) && !s.shouldRelaunch(orca: "1@1"), "끈 기능")

            // 가짜 시계(초)
            var f = Follower()
            try expect(f.decide(busy: false, now: 1e6) == .stay, "Orca 없이 켠 앱을 끝냄")
            f.orcaGone(at: 100)
            f.orcaGone(at: 130)  // 여러 번 와도 처음부터 센다.
            try expect(f.decide(busy: false, now: 100) == .wait(60) && f.decide(busy: false, now: 159) == .wait(1) && f.decide(busy: false, now: 160) == .quit, "기다리는 시간")
            f.orcaBack()
            try expect(f.decide(busy: false, now: 500) == .stay, "업데이트로 다시 켜졌는데 끝냄")
            f.orcaGone(at: 1000)
            try expect(f.decide(busy: true, now: 1060) == .wait(180) && f.decide(busy: false, now: 1061) == .quit && f.decide(busy: true, now: 1240) == .quit, "하던 일")
            f.used(at: 1050)
            try expect(f.decide(busy: false, now: 1060) == .wait(50) && f.decide(busy: false, now: 1110) == .quit, "쓰는 중")
            return ["graceSec": Follower.graceSec, "busySec": Follower.busySec]
        }
        check("orca_menu") {
            final class FakeItem: LoginItem {
                var status = LoginItemStatus.off, next = LoginItemStatus.on, broken = false, calls: [String] = []
                func register() throws {
                    calls.append("register")
                    if broken { throw AppError("가짜 오류") }
                    status = next
                }
                func unregister() throws {
                    calls.append("unregister")
                    status = .off
                }
            }
            let file = LinkFile(out.appendingPathComponent("link-\(getpid())-\(Int(nowMs())).json"))
            func make(_ i: FakeItem?) -> Lifecycle { Lifecycle(file: file, item: i, orcaID: "dev.orcavoice.test.none") }
            let item = FakeItem()
            // 시험용 빌드와 감시자가 띄운 앱은 등록하지 않는다.
            make(nil).start(args: nil, config: nil, byWatcher: false)
            make(item).start(args: nil, config: nil, byWatcher: true)
            try expect(item.calls.isEmpty && file.read().follow == nil, "묻지 않고 등록함")
            // 먼저 말로 알린다. 다 들려주기 전에는 등록하지 않고, 듣지 못했거나 그사이 메뉴에서 정했으면 그대로 둔다.
            var told: [(Bool) -> Void] = []
            for heard in [false, true] {
                let f = LinkFile(out.appendingPathComponent("intro-\(heard)-\(getpid())-\(Int(nowMs())).json"))
                let i = FakeItem()
                let first = Lifecycle(file: f, item: i, orcaID: "dev.orcavoice.test.none")
                first.onIntroduce = { told.append($0) }
                first.start(args: nil, config: nil, byWatcher: false)
                try expect(told.count == 1 && i.calls.isEmpty && first.menuState == .off, "알리기 전에 등록함")
                told.removeFirst()(heard)
                try expect(i.calls == (heard ? ["register"] : []) && f.read().follow == (heard ? true : nil), "알린 뒤: \(i.calls)")
                if heard {
                    first.toggle()
                    try expect(first.menuState == .off, "메뉴에서 끄기")
                } else {
                    first.start(args: nil, config: nil, byWatcher: false)
                    try expect(told.count == 1, "듣지 못했으면 다음에 다시 알림")
                    first.toggle()
                    first.toggle()
                    told.removeFirst()(true)
                    try expect(first.menuState == .off && i.calls == ["register", "unregister"], "그사이 끈 것을 다시 켬")
                }
            }
            try expect(Controller.introText.contains(Lifecycle.menuTitle), "메뉴 이름이 다름")
            let base = expandHome(LocalConfig.defaultDataDir)
            try expect(WatcherLoginItem.isHome(URL(fileURLWithPath: base + "/dev/jackson/OrcaVoice.app")) && !WatcherLoginItem.isHome(URL(fileURLWithPath: base + "/dev/qwen-test-app/OrcaVoice.app")), "등록할 수 있는 자리")
            // 설치한 앱의 첫 실행에서만 한 번
            let l = make(item)
            l.start(args: ["--project", "/p"], config: "/c.json", byWatcher: false)
            try expect(item.calls == ["register"] && l.menuState == .on && file.read().args == ["--project", "/p"] && file.read().config == "/c.json", "첫 실행")
            l.toggle()
            try expect(l.menuState == .off && file.read().follow == false && item.status == .off, "메뉴에서 끄기")
            make(item).start(args: [], config: nil, byWatcher: false)
            try expect(item.calls == ["register", "unregister"], "끈 뒤의 실행에서 다시 등록함")
            item.next = .needsApproval
            var notices: [String] = []
            l.onNotice = { t, _ in notices.append(t) }
            l.toggle()
            try expect(l.menuState == .mixed && notices.count == 1, "허용이 필요한 경우")
            item.status = .off
            item.broken = true
            l.toggle()
            try expect(l.menuState == .off && file.read().follow == false && notices.count == 2, "등록 실패")
            try expect(WatcherLoginItem.forInstalledApp(try Options.parse(["--selftest"])) == nil, "시험 방식에서 로그인 항목을 쓸 수 있음")
            // 잠금은 하나만 잡힌다.
            let u = out.appendingPathComponent("test.lock")
            var first = ProcessLock(u)
            try expect(first != nil && ProcessLock(u) == nil, "잠금")
            first = nil
            try expect(ProcessLock(u) != nil, "잠금 풀기")
            return ["calls": item.calls]
        }
        check("hud_render") {
            let hud = Hud(visible: false, menu: nil)
            for s in ["Idle", "Listening", "Transcribing", "Thinking", "Speaking", "Asking", "AwaitAnswer", "ConfirmListening", "Judging", "Grace", "Executing", "awaiting_approval"] {
                try expect(HudState(daemon: s) != nil, "모르는 상태: \(s)")
            }
            var files: [String] = []
            let ask = "blog 저장소의 feature-login 브랜치를 origin에 push할까요? 커밋 세 개입니다. push 전 검사는 건너뜁니다. 하려면 '승인합니다', 아니면 '취소'라고 말해 주세요."
            for (s, t) in [(HudState.listening, nil), (.asking, "\(ask)\nssh://git@github.example.com/team/blog.git ← feature-login 0123456789")] as [(HudState, String?)] {
                guard let png = hud.snapshot(s, t) else { throw AppError("그리기 실패") }
                let u = out.appendingPathComponent("hud-\(s.rawValue).png")
                try png.write(to: u)
                files.append(u.path)
            }
            return ["files": files]
        }

        let ok = checks.allSatisfy { $0["ok"] as? Bool == true }
        let result: [String: Any] = ["ok": ok, "checks": checks, "out": out.path]
        let d = try! JSONSerialization.data(withJSONObject: result, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
        try? FileHandle.standardOutput.write(contentsOf: d + Data([0x0A]))
        return ok
    }
}
