import Foundation
import Testing
@testable import HermesHQNative

extension HQMacTests {
    struct Dedicated {
        @Test func aDedicatedCodeKeepsTheSamePrivateRoutesAndCertificateChecks() throws {
            var fields: [String: JSONValue] = [
                "product": "hq", "tls": true, "dedicated": "linux", "macName": "Garden",
                "macId": "4b380f36-5feb-4b8c-b99a-752bee97802c",
                "routes": ["100.74.80.9:18931"], "url": "wss://100.74.80.9:18931",
                "host": "100.74.80.9", "port": 18931, "expiresAtMs": 1893456000000,
                "bootstrapToken": .string(String(repeating: "t", count: 43)),
                "tlsFingerprint": .string(String(repeating: "ab", count: 32))
            ]
            func read() throws -> HQMacCode {
                let data = try JSONValue.object(fields).encoded()
                return try #require(HQMacCode.read(data.base64EncodedString())).get()
            }
            let code = try read()
            #expect(code.dedicated == .linux)
            #expect(HQMacRoute.usable(code.routes, interfaces: []).isEmpty)
            #expect(HQDedicated.from(["dedicated": "darwin"]) == .darwin)
            #expect(HQDedicated.from(["macName": "Older Mac"]) == nil)
            fields["tlsFingerprint"] = nil
            #expect(throws: HQMacCode.Problem.unsafe) { try read() }
            fields["tlsFingerprint"] = .string(String(repeating: "ab", count: 32))
            fields["routes"] = ["203.0.113.4:18931", "100.74.80.9:18931"]
            #expect(throws: HQMacCode.Problem.unsafe) { try read() }
        }
    }
}
