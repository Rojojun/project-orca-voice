// 한 줄에 "이름 skip quietMs 크기…"(30ms마다)를 받아 구현의 판단이 처음 나온 구간을 낸다. swiftc -O Endpoint.swift main.swift
import Foundation
while let l = readLine() {
    let p = l.split(separator: " "); let v = p[3...].compactMap { Double($0) }; var out = "없음 -1 -1"
    for n in 1...min(v.count, 2000) {
        switch Endpoint.judge(Array(v[0..<n]), skip: Int(p[1])!, quietMs: Double(p[2])!) {
        case .listening: continue
        case .ended(let e): out = "끝 \(n) \(e)"
        case .silent: out = "말없음 \(n) -1"
        }
        break
    }
    print(p[0], out)
}
