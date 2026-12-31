// The code HQ on a Mac shows (docs/hq-host.md, "The code"). Read strictly: one part that is missing or odd refuses it.

import CoreImage
import Foundation

nonisolated struct HQMacCode: Sendable, Hashable {
    var macId: String
    var macName: String
    /// `host:port`, in the Mac's own order.
    var routes: [String]
    /// The certificate's SHA-256 as `HTTPTransport` compares it.
    var pin: String
    var bootstrapToken: String
    var expiresAt: Date

    enum Problem: Error, Sendable, Equatable { case notHQ, turnedOff, unsafe }

    /// nil: some other text or another product's code. Whether a code is too old is for the Mac to say: this device's
    /// clock can be wrong.
    static func read(_ text: String) -> Result<HQMacCode, Problem>? {
        guard let body = payload(in: text) else { return nil }
        guard HQOwnBots.on else { return .failure(.turnedOff) }
        guard let code = HQMacCode(body) else { return .failure(.unsafe) }
        return .success(code)
    }

    static func isHQ(_ text: String) -> Bool { payload(in: text) != nil }

    static func read(image data: Data) -> Result<HQMacCode, Problem> {
        guard let image = CIImage(data: data) else { return .failure(.notHQ) }
        let detector = CIDetector(ofType: CIDetectorTypeQRCode, context: nil, options: [CIDetectorAccuracy: CIDetectorAccuracyHigh])
        for case let found as CIQRCodeFeature in detector?.features(in: image) ?? [] {
            if let result = found.messageString.flatMap({ read($0) }) { return result }
        }
        return .failure(.notHQ)
    }

    private init?(_ body: JSONValue) {
        guard body["tls"]?.bool == true,
              let id = body["macId"]?.string.flatMap(UUID.init(uuidString:)),
              let address = body["url"]?.string, address.hasPrefix("wss://"), let first = HQMacRoute(String(address.dropFirst(6))),
              body["host"]?.string?.lowercased() == first.host, body["port"]?.int == first.port,
              let listed = body["routes"]?.array, (1...HQMacRoute.most).contains(listed.count),
              let token = body["bootstrapToken"]?.string, token.range(of: "^[A-Za-z0-9_-]{43}$", options: .regularExpression) != nil,
              let raw = body["tlsFingerprint"]?.string, let pin = OpenClawCertificate.normalize(raw),
              let expires = body["expiresAtMs"]?.double, expires.isFinite, expires > 0 else { return nil }
        let routes = listed.compactMap { $0.string.flatMap(HQMacRoute.init)?.text }
        guard routes.count == listed.count, routes.contains(first.text) else { return nil }
        macId = id.uuidString.lowercased()
        macName = HQMacRoute.name(body["macName"]?.string)
        self.routes = routes
        self.pin = pin
        bootstrapToken = token
        expiresAt = Date(timeIntervalSince1970: expires / 1000)
    }

    /// The JSON itself, its base64url, or a copied message with it inside.
    private static func payload(in text: String) -> JSONValue? {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.utf8.count <= 64 * 1024 else { return nil }
        if let body = product(Data(text.utf8)) { return body }
        for part in text.components(separatedBy: CharacterSet(charactersIn: " \t\r\n\"'<>()`,")) where part.count >= 40 {
            var base = part.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
            base += String(repeating: "=", count: (4 - base.count % 4) % 4)
            if let body = Data(base64Encoded: base).flatMap(product) { return body }
        }
        return nil
    }

    private static func product(_ data: Data) -> JSONValue? {
        guard let body = try? JSONValue.parseFast(data), body["product"]?.string?.lowercased() == HQMac.product else { return nil }
        return body
    }
}

/// One address of the Mac: `host:port`. Only a `.local` or `.ts.net` name, or a number of a private network or Tailscale.
nonisolated struct HQMacRoute: Sendable, Hashable {
    static let most = 12
    var host: String
    var port: Int
    var text: String { "\(host):\(port)" }
    var url: URL { URL(string: "wss://\(text)/")! }

    init?(_ text: String) {
        let parts = text.lowercased().split(separator: ":", omittingEmptySubsequences: false)
        guard parts.count == 2, parts[1].count <= 5, parts[1].allSatisfy({ $0.isASCII && $0.isNumber }),
              let port = Int(parts[1]), (1...65535).contains(port), Self.allowed(String(parts[0])) else { return nil }
        host = String(parts[0])
        self.port = port
    }

    var tailscale: Bool { host.hasSuffix(".ts.net") || GatewayAddress.tailnetAddress(host) }

    #if DEBUG
    /// The tests' stand-in Mac runs beside them, and so does the one of `v2/scripts/hq-phone-dev.ts` in a simulator.
    static let loopbackForTests = Locked(UserDefaults.standard.bool(forKey: "HQDebugMacBeside"))
    #endif

    static func allowed(_ host: String) -> Bool {
        if host.hasSuffix(".local") || host.hasSuffix(".ts.net") {
            return host.utf8.count <= 253
                && host.range(of: "^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\\.)+(local|net)$", options: .regularExpression) != nil
        }
        let parts = host.split(separator: ".", omittingEmptySubsequences: false)
        let n = parts.compactMap { part in part == "0" || !part.hasPrefix("0") ? UInt8(part) : nil }
        guard parts.count == 4, n.count == 4, host.allSatisfy({ $0.isASCII && ($0.isNumber || $0 == ".") }) else { return false }
        #if DEBUG
        if n[0] == 127, loopbackForTests.value { return true }
        #endif
        return n[0] == 10 || (n[0] == 172 && n[1] & 0xf0 == 16) || (n[0] == 192 && n[1] == 168)
            || (n[0] == 169 && n[1] == 254) || (n[0] == 100 && n[1] & 0xc0 == 64)
    }

    /// A Mac's name as people see it: one line, no control characters, never empty.
    static func name(_ raw: String?) -> String {
        let line = String(String.UnicodeScalarView((raw ?? "").unicodeScalars.filter {
            !CharacterSet.controlCharacters.contains($0) && !CharacterSet.newlines.contains($0)
        })).trimmingCharacters(in: .whitespaces)
        return line.isEmpty ? "Mac" : String(line.prefix(60))
    }

    /// The saved addresses worth trying now, the last good one first. A Tailscale address without Tailscale could be
    /// anybody's on a mobile network.
    static func usable(_ saved: [String], interfaces: [GatewayAddress.Interface]) -> [HQMacRoute] {
        let up = GatewayAddress.tailscaleUp(interfaces)
        return saved.prefix(most).compactMap(HQMacRoute.init).filter { up || !$0.tailscale }
    }
}

/// What the Mac says about itself after a sign-in it has accepted, and in `hq.phone.info`.
nonisolated struct HQPhoneInfo: Sendable, Equatable {
    var macId: String
    var macName: String
    var routes: [String]
    var readOnly: Bool

    init?(_ value: JSONValue?) {
        guard let value, let id = value["macId"]?.string.flatMap(UUID.init(uuidString:)) else { return nil }
        macId = id.uuidString.lowercased()
        macName = HQMacRoute.name(value["macName"]?.string)
        routes = Array((value["routes"]?.array ?? []).compactMap { $0.string.flatMap(HQMacRoute.init)?.text }.prefix(HQMacRoute.most))
        readOnly = value["readOnly"]?.bool == true
    }

    /// The new addresses with the one in use first. An empty list never empties the saved one.
    func ordered(using won: String?, saved: [String]) -> [String] {
        let next = routes.isEmpty ? saved : routes
        guard let won, next.contains(won) else { return next }
        return [won] + next.filter { $0 != won }
    }
}
