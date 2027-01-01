// Public routes are learned through a signed-in, pinned socket. A QR code or the account's base URL
// can only supply direct addresses. Relay traffic uses the same TLS session as a direct connection.
import CryptoKit
import Foundation

extension HQMacRoute {
    nonisolated static func remote(_ text: String) -> Self? {
        guard text.utf8.count <= 220,
              text.range(of: #"^hq-[0-9a-f]{32}\.(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}:443\z"#,
                         options: .regularExpression) != nil else { return nil }
        let name = String(text.dropLast(4))
        guard !allowed(name), !name.hasSuffix(".localhost") else { return nil }
        return Self(publicName: name, port: 443)
    }

    private nonisolated init(publicName: String, port: Int) {
        host = publicName
        self.port = port
    }

    /// The last winner first. Give the relay a slot in the first race even on a Mac with many interfaces.
    nonisolated static func ordered(_ direct: [String], remote: String?, winner: String?) -> [String] {
        var result = Array(direct.prefix(most))
        if let winner, result.contains(winner) {
            result = [winner] + result.filter { $0 != winner }
        }
        if let remote {
            result = Array(result.prefix(most - 1))
            result.insert(remote, at: winner == remote || result.isEmpty ? 0 : 1)
        }
        return result
    }
}

/// A pending update can arrive after the same Mac has been paired again, including under the same certificate.
/// Never put a token on the notification bus.
nonisolated struct HQMacPair: Codable, Sendable, Hashable {
    let pin: String
    private let macId: String
    private let tokenHash: Data

    init?(_ credentials: OpenClawCredentials?) {
        guard let credentials, credentials.isHQ, let id = credentials.macId, UUID(uuidString: id) != nil,
              let pin = credentials.tlsFingerprint, OpenClawCertificate.normalize(pin) == pin,
              credentials.bootstrapToken == nil, credentials.token == nil, credentials.password == nil,
              let token = credentials.deviceToken, !token.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        self.pin = pin
        macId = id
        tokenHash = Data(SHA256.hash(data: Data(token.utf8)))
    }

    func matches(_ account: StoredAccount) -> Bool {
        account.username == StoredAccount.hqUsername(macId: macId) && HQMacPair(account.openclaw) == self
    }
}

nonisolated struct HQMacRemote: Codable, Sendable, Hashable {
    let pair: HQMacPair
    let address: String
    let first: Bool
}

extension OpenClawCredentials {
    /// Direct addresses and an authenticated relay live in distinct Keychain fields. A relay-shaped string in
    /// an older address list is never an authorization to contact that host.
    nonisolated mutating func learnMacRoutes(_ ordered: [String]) {
        routes = ordered.compactMap { HQMacRoute($0)?.text }
        macRemote = nil
        if let pair = HQMacPair(self), let relay = ordered.first(where: { HQMacRoute.remote($0) != nil }) {
            macRemote = HQMacRemote(pair: pair, address: relay, first: relay == ordered.first)
        }
    }

    nonisolated func macAddresses(base: URL) -> [String] {
        let saved = (routes ?? []).prefix(HQMacRoute.most).compactMap { HQMacRoute($0)?.text }
        let direct = saved.isEmpty ? StoredAccount.pairedRoute(base.absoluteString) : saved
        guard let macRemote, macRemote.pair == HQMacPair(self),
              let relay = HQMacRoute.remote(macRemote.address) else { return direct }
        return HQMacRoute.ordered(direct, remote: relay.text, winner: macRemote.first ? relay.text : direct.first)
    }
}
