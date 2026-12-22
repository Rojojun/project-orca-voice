// swift-tools-version: 6.2
import PackageDescription

let v5: [SwiftSetting] = [.swiftLanguageMode(.v5)]

let package = Package(
    name: "OrcaVoice",
    platforms: [.macOS("26.0")],
    targets: [
        // Orca와 함께 켜고 끄는 규칙. 앱과 감시자가 같이 쓴다.
        .target(name: "OrcaLink", path: "Sources/OrcaLink", swiftSettings: v5),
        .executableTarget(name: "OrcaVoice", dependencies: ["OrcaLink"], path: "Sources/OrcaVoice", swiftSettings: v5),
        // 로그인 항목으로 도는 작은 감시자
        .executableTarget(name: "OrcaVoiceWatcher", dependencies: ["OrcaLink"], path: "Sources/OrcaVoiceWatcher", swiftSettings: v5),
    ]
)
