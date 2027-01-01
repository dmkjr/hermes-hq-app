import Foundation
import Testing
@testable import HermesHQNative

extension HQMacTests {
    @Suite("HQ away from home") struct Remote {
        @Test func onlyAConfirmedMacCanAddAnAwayRoute() throws {
            let host = "hq-" + String(repeating: "a", count: 32) + ".relay.example.com"
            let away = host + ":443"
            let local = "desk.local:18931"
            #expect(HQMacRoute(away) == nil)
            for invalid in [host + ":80", "example.com:443", away + "/more", "bad@" + away, away + "\n"] {
                #expect(HQMacRoute.remote(invalid) == nil)
            }
            let id = UUID().uuidString
            let enabled = try #require(HQPhoneInfo(["macId": .string(id), "routes": [.string(local)], "remote": .string(away)]))
            let saved = enabled.ordered(using: local, saved: [])
            #expect(saved == [local, away])
            #expect(HQMacRoute.usable(saved, interfaces: []).map(\.text) == saved)
            let disabled = try #require(HQPhoneInfo(["macId": .string(id), "routes": [.string(local)]]))
            #expect(disabled.ordered(using: away, saved: saved) == [local])
        }

        private var away: String { "hq-" + String(repeating: "a", count: 32) + ".relay.example.com:443" }
        private var local: String { "desk.local:18931" }

        private func qr(_ extra: [String: JSONValue] = [:]) throws -> String {
            var body: [String: JSONValue] = [
                "url": .string("wss://" + local), "host": "desk.local", "port": 18931, "tls": true, "product": "hq",
                "macId": .string(FakeMac.macId), "routes": [.string(local)], "expiresAtMs": 1800000000000,
                "tlsFingerprint": .string(String(repeating: "ab", count: 32)), "bootstrapToken": .string(FakeMac.code)
            ]
            body.merge(extra) { _, override in override }
            return try JSONValue.object(body).encoded().base64EncodedString()
        }

        @Test func neitherCodesNorFallbackURLsCanIntroduceARelay() throws {
            #expect(try HQMacCode.read(qr(["remote": .string(away)])) == .failure(.unsafe))
            #expect(try HQMacCode.read(qr(["routes": [.string(local), .string(away)]])) == .failure(.unsafe))
            #expect(try HQMacCode.read(qr(["url": .string("wss://" + away), "host": .string(String(away.dropLast(4))),
                                           "port": 443, "routes": [.string(away)]])) == .failure(.unsafe))
            for bad in ["https://" + away, "http://" + local, "https://alice@" + local, "https://" + local + "/other",
                        "https://" + local + "?test", "https://" + local + "#test"] {
                #expect(StoredAccount.pairedRoute(bad).isEmpty)
            }
            let relay = "hq-" + String(repeating: "b", count: 32)
            for bad in [relay + ".desk.local:443", relay + ".demo.ts.net:443", relay + ".fake.localhost:443",
                        away.uppercased(), away + "\r\n", away + " ", away + "#fragment", away + "?query", away + "@desk.local:443"] {
                #expect(HQMacRoute.remote(bad) == nil)
            }
            let phone = try #require(HQPhoneInfo(["macId": .string(FakeMac.macId), "routes": [.string(local), .string(away)]]))
            #expect(phone.ordered(using: away, saved: [away]) == [local])
        }

        @Test func aSavedRelayIsBoundToOnePairing() throws {
            let body = try qr()
            let code = try #require(HQMacCode.read(body)).get()
            let phone = try #require(HQPhoneInfo(["macId": .string(FakeMac.macId), "routes": [.string(local)], "remote": .string(away)]))
            let stored = StoredAccount(mac: code, phone: phone, route: local, token: "fixture-token",
                                       credentials: OpenClawCredentials(mac: code, known: nil), known: nil)
            let saved = try JSONDecoder().decode(StoredAccount.self, from: JSONEncoder().encode(stored))
            let base = try #require(URL(string: saved.url))
            let credentials = try #require(saved.openclaw)
            let peer = try #require(HQMacPair(credentials))
            #expect(peer.matches(saved))
            #expect(credentials.routes == [local] && credentials.macAddresses(base: base) == [local, away])
            var stale = saved
            stale.openclaw?.deviceToken = "new-device-token"
            #expect(!peer.matches(stale) && stale.openclaw?.macAddresses(base: base) == [local])
            stale = saved
            stale.openclaw?.tlsFingerprint = OpenClawCertificate.normalize(String(repeating: "cc", count: 32))
            #expect(!peer.matches(stale) && stale.openclaw?.macAddresses(base: base) == [local])
            stale = saved
            stale.openclaw?.macId = UUID().uuidString
            #expect(!peer.matches(stale) && stale.openclaw?.macAddresses(base: base) == [local])
            stale = saved
            stale.openclaw?.bootstrapToken = FakeMac.code
            #expect(!peer.matches(stale) && stale.openclaw?.macAddresses(base: base) == [local])
            var corrupt = credentials
            corrupt.macRemote = nil
            corrupt.routes = [away]
            #expect(corrupt.macAddresses(base: base) == [local])
            corrupt.macRemote = HQMacRemote(pair: peer, address: "public.example.com:443", first: true)
            #expect(corrupt.macAddresses(base: base) == [local])
        }

        @Test func relayRotationAndRevocationPreserveDirectAddresses() throws {
            let newer = away.replacingOccurrences(of: "relay", with: "updated")
            let enabled = try #require(HQPhoneInfo(["macId": .string(FakeMac.macId), "remote": .string(newer)]))
            let changed = enabled.ordered(using: away, saved: [away, local])
            #expect(changed == [local, newer])
            #expect(enabled.ordered(using: newer, saved: changed) == [newer, local])
            let malformed = try #require(HQPhoneInfo(["macId": .string(FakeMac.macId), "remote": .string(away + "/")]))
            #expect(malformed.ordered(using: newer, saved: changed) == [local])
            let disabled = try #require(HQPhoneInfo(["macId": .string(FakeMac.macId)]))
            #expect(disabled.ordered(using: newer, saved: changed) == [local])
            let many = (1...HQMacRoute.most).map { "mac-\($0).local:18931" }
            let ordered = enabled.ordered(using: many.last, saved: many)
            #expect(ordered.count == HQMacRoute.most && ordered[0] == many.last && ordered[1] == newer)
            #expect(HQMacRoute.usable(["studio.user.ts.net:18931", newer], interfaces: []).map(\.text) == [newer])
        }

        @Test func noDialWithoutThePinnedTransportAndNoGenericPairing() async throws {
            for pin: String? in [nil, "", "invalid", String(repeating: "aa", count: 32)] {
                let transport = HTTPTransport(cookies: false, tlsFingerprint: pin)
                defer { transport.invalidate() }
                #expect(transport.pinnedLeaf == nil)
                await #expect(throws: HQMacDialError(failure: .tls)) {
                    _ = try await HQMacDialer.dial([], transport: transport, interfaces: [])
                }
            }
            let body = try qr()
            let code = try #require(HQMacCode.read(body)).get()
            let pinned = HTTPTransport(cookies: false, tlsFingerprint: code.pin)
            defer { pinned.invalidate() }
            let unexpected = [away]
            await #expect(throws: HQMacDialError(failure: .invalidURL)) {
                _ = try await HQMacDialer.dial(unexpected, transport: pinned, interfaces: [])
            }
            var pairing = OpenClawCredentials(mac: code, known: nil)
            pairing.routes = [away]
            let base = try #require(URL(string: "https://" + away))
            #expect(pairing.macAddresses(base: base).isEmpty)
            guard case .failed(let error) = await HQMacHandshake.once(pairing) else { Issue.record("accepted public route"); return }
            #expect(error.failure == .invalidURL)
            let credentials = pairing
            await #expect(throws: GatewayFailure.invalidURL) {
                _ = try await OpenClawConnection.verifyHandshake(base: base, credentials: credentials)
            }
        }
    }
}
