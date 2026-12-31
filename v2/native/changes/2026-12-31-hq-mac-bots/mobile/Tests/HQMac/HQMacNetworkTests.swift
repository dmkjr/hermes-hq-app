// The pinned connection to a Mac's own certificate, over real sockets: at its .local name, at its private number, and
// refused with another pin.

import Foundation
import Testing
@testable import HermesHQNative

extension HQMacTests { struct Network {
    static let hello: @Sendable (JSONValue, Int) -> FakeMac.Answer = { _, _ in .hello(token: "t-1", phone: FakeMac.phone(routes: [])) }

    /// The names this machine has right now. Never written down: they are asked for on every run.
    static var here: [String] {
        var out: [String] = []
        var name = [CChar](repeating: 0, count: 256)
        gethostname(&name, 255)
        let host = String(cString: name).split(separator: ".").first.map(String.init) ?? ""
        if !host.isEmpty { out.append("\(host).local") }
        var list: UnsafeMutablePointer<ifaddrs>?
        getifaddrs(&list)
        defer { freeifaddrs(list) }
        for item in sequence(first: list, next: { $0?.pointee.ifa_next }) {
            guard let address = item?.pointee.ifa_addr, address.pointee.sa_family == UInt8(AF_INET) else { continue }
            var text = [CChar](repeating: 0, count: 64)
            getnameinfo(address, socklen_t(address.pointee.sa_len), &text, 64, nil, 0, NI_NUMERICHOST)
            let number = String(cString: text)
            if number.hasPrefix("192.168.") || number.hasPrefix("10.") { out.append(number) }
        }
        return out
    }

    private func firstFrame(_ host: String, _ mac: FakeMac, pin: String) async throws -> String {
        let transport = HTTPTransport(cookies: false, tlsFingerprint: OpenClawCertificate.normalize(pin))
        defer { transport.invalidate() }
        let task = try transport.webSocketTask(with: URLRequest(url: URL(string: "wss://\(host):\(mac.port)")!, timeoutInterval: 5))
        task.resume()
        defer { task.cancel(with: .normalClosure, reason: nil) }
        do {
            if case .string(let text) = try await task.receive() { return text }
            return ""
        } catch {
            if transport.takePinRejected(for: task) { throw GatewayFailure.tls }
            throw error
        }
    }

    @Test func aPinnedCertificateWorksAtEveryKindOfAddress() async throws {
        let mac = try await FakeMac(answer: Self.hello)
        defer { mac.stop() }
        let names = Self.here
        #expect(names.contains { $0.hasSuffix(".local") })
        for host in names + ["127.0.0.1"] {
            #expect(try await firstFrame(host, mac, pin: FakeMac.pin).contains("connect.challenge"), "\(host.hasSuffix(".local") ? ".local" : "number")")
        }
    }

    @Test func anotherCertificateIsRefusedAtEveryAddress() async throws {
        let mac = try await FakeMac(answer: Self.hello)
        defer { mac.stop() }
        for host in Self.here + ["127.0.0.1"] {
            await #expect(throws: GatewayFailure.tls) { try await firstFrame(host, mac, pin: String(repeating: "0", count: 64)) }
        }
    }
} }

// Against HQ's own door and not a stand-in, when it runs beside the simulator:
//   npx tsx scripts/hq-phone-dev.ts --port 18944 --dir <folder>      (in v2, with its scripted model)
//   TEST_RUNNER_HQ_PHONE_DEV=<folder> xcodebuild test-without-building … -only-testing:HermesHQNativeTests/HQMacTests/Real

extension HQMacTests {
    @MainActor @Suite(.enabled(if: ProcessInfo.processInfo.environment["HQ_PHONE_DEV"] != nil)) struct Real {
        private let folder = URL(fileURLWithPath: ProcessInfo.processInfo.environment["HQ_PHONE_DEV"] ?? "/dev/null")

        init() { HQMacRoute.loopbackForTests.set(true) }

        private func tell(_ command: String) throws { try Data().write(to: folder.appending(path: "do/" + command)) }

        private func wait(_ limit: Duration = .seconds(40), _ condition: () -> Bool) async -> Bool { await BotsTest.waitUntil(limit, condition) }

        @Test func pairsReadsIsRenamedAndRemoved() async throws {
            let vault = Fixtures.testVault("hqmac-real")
            vault.removeAll()
            defer { vault.removeAll() }
            let codeFile = folder.appending(path: "code.txt")
            let old = try String(contentsOf: codeFile, encoding: .utf8)
            try tell("code")
            #expect(await wait { (try? String(contentsOf: codeFile, encoding: .utf8)).map { $0 != old && !$0.isEmpty } == true })
            let code = try String(contentsOf: codeFile, encoding: .utf8)

            let service = SignInService(store: AccountStore(vault: vault))
            var numbers: Set<String> = []
            var account: GatewayAccount?
            let pairing = HQMacPairing(service: service, pause: 0.3) { account = $0 }
            #expect(pairing.use(code) == nil)
            #expect(await wait {
                if case .waiting(let number?) = pairing.phase { numbers.insert(number) }
                return account != nil
            })
            #expect(numbers.count == 1 && numbers.first?.count == 6)

            let model = AppModel(signIn: service)
            model.activate(try #require(account))
            #expect(await wait { model.connection == .ready })
            let client = try #require(model.client)
            let bots = try await client.openClawNativeRequest("agents.list", params: .object([:]), timeout: .seconds(10))
            let ids = Set((bots["agents"]?.array ?? []).compactMap { $0["id"]?.string })
            #expect(ids.isSuperset(of: ["otto", "wren"]))
            await #expect(throws: (any Error).self) {
                _ = try await client.openClawNativeRequest("config.get", params: .object([:]), timeout: .seconds(10))
            }

            let store = try #require(model.botStore)
            #expect(await wait { store.bots.first { $0.id == "otto" }?.preview?.isEmpty == false }, "the list shows what was said last")

            try tell("name+Attic+Mac")
            #expect(await wait { vault.peek()?.label == "Attic Mac" })
            try tell("name+Studio+Mac")

            try tell("down")
            #expect(await wait { model.connection != .ready })
            try tell("up")
            #expect(await wait { model.connection == .ready })

            try tell("remove")
            #expect(await wait { vault.peek() == nil && model.account == nil })
        }
    }
}
