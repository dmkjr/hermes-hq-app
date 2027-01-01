// Pairing, signing in and staying connected, over real sockets to a stand-in Mac.

import Foundation
import Testing
import UIKit
@testable import HermesHQNative

extension HQMacTests { @MainActor struct Connection {
    init() { HQMacRoute.loopbackForTests.set(true) }

    private let noInterfaces: [GatewayAddress.Interface] = []

    private func credentials(_ mac: FakeMac, routes: [String]? = nil, pin: String? = nil) throws -> OpenClawCredentials {
        let code = try #require(HQMacCode.read(mac.setupCode(routes: routes))).get()
        var made = OpenClawCredentials(mac: code, known: nil)
        if let pin { made.tlsFingerprint = OpenClawCertificate.normalize(pin) }
        return made
    }

    private func signedIn(_ mac: FakeMac, routes: [String]? = nil) throws -> OpenClawCredentials {
        var made = try credentials(mac, routes: routes)
        made.bootstrapToken = nil
        made.deviceToken = "t-1"
        return made
    }

    private final class Watch: Sendable {
        let states = Locked<[ConnectionState]>([])
        let failures = Locked<[GatewayFailure]>([])
        let ready = Locked(0)
        var callbacks: OpenClawConnection.Callbacks {
            .init(onReady: { _ in self.ready.mutate { $0 += 1 } }, onEvent: { _, _, _ in }, onState: { state in self.states.mutate { $0.append(state) } },
                  onFailure: { failure in if let failure { self.failures.mutate { $0.append(failure) } } }, onRetryDue: { _ in }, onDeviceToken: { _ in })
        }
    }

    private func open(_ mac: FakeMac, _ credentials: OpenClawCredentials, _ watch: Watch, key: String? = nil,
                      timing: OpenClawConnection.Timing = .init()) async -> OpenClawConnection {
        let connection = OpenClawConnection(base: URL(string: "https://127.0.0.1:\(mac.port)")!, credentials: credentials, policyKey: key,
                                            timing: timing, callbacks: watch.callbacks)
        await connection.start()
        return connection
    }

    private nonisolated static let hello: @Sendable (JSONValue, Int) -> FakeMac.Answer = { _, _ in .hello(token: "t-1", phone: FakeMac.phone(routes: [])) }

    /// The Mac this runs on may have other work, so these wait longer than the usual three seconds.
    private func waitUntil(_ timeout: Duration = .seconds(15), _ condition: () -> Bool) async -> Bool {
        await BotsTest.waitUntil(timeout, condition)
    }

    // MARK: Finding the Mac

    @Test func aDeadFirstAddressDoesNotHoldItUp() async throws {
        let mac = try await FakeMac(answer: Self.hello)
        defer { mac.stop() }
        let transport = HTTPTransport(cookies: false, tlsFingerprint: OpenClawCertificate.normalize(FakeMac.pin))
        defer { transport.invalidate() }
        let start = ContinuousClock.now
        // 10.255.255.1 answers nothing at all; port 1 refuses at once.
        let won = try await HQMacDialer.dial(["10.255.255.1:18931", "127.0.0.1:1", "127.0.0.1:\(mac.port)"], transport: transport, interfaces: noInterfaces)
        won.task.cancel(with: .normalClosure, reason: nil)
        #expect(won.route == "127.0.0.1:\(mac.port)")
        #expect(ContinuousClock.now - start < .seconds(4))
    }

    @Test func anotherComputerNeverWins() async throws {
        let mac = try await FakeMac(answer: Self.hello)
        defer { mac.stop() }
        let transport = HTTPTransport(cookies: false, tlsFingerprint: OpenClawCertificate.normalize(String(repeating: "0", count: 64)))
        defer { transport.invalidate() }
        await #expect(throws: HQMacDialError(failure: .tls)) {
            _ = try await HQMacDialer.dial(["127.0.0.1:\(mac.port)"], transport: transport, interfaces: noInterfaces)
        }
        #expect(mac.seen.isEmpty)
    }

    // MARK: Signing in

    @Test func signsTheMacsOwnTimeAndSaysWhatItKnows() async throws {
        let mac = try await FakeMac(skew: -86_400, answer: Self.hello)   // the Mac's clock is a day behind
        defer { mac.stop() }
        guard case .hello(let hello, let phone, _) = await HQMacHandshake.once(try credentials(mac)) else { Issue.record("no hello"); return }
        #expect(hello.deviceToken == "t-1" && phone.macName == "Studio Mac")
        let params = try #require(mac.seen.first)
        #expect(params["caps"]?.array?.contains("hq-bots-1") == true)
        #expect(abs((params["device"]?["signedAt"]?.double ?? 0) / 1000 - (Date().timeIntervalSince1970 - 86_400)) < 30)
        #expect(params["auth"]?["bootstrapToken"]?.string == FakeMac.code)
    }

    @Test func aHelloFromAnotherMacIsNoSignIn() async throws {
        let mac = try await FakeMac { _, _ in .hello(token: "t-1", phone: FakeMac.phone(routes: [], macId: "00000000-0000-4000-8000-000000000001")) }
        defer { mac.stop() }
        guard case .failed(let error) = await HQMacHandshake.once(try credentials(mac)) else { Issue.record("signed in"); return }
        #expect(error.failure == .notOpenClaw)
    }

    // MARK: Pairing

    private func pairing(_ name: String, _ answer: @escaping @Sendable (JSONValue, Int) -> FakeMac.Answer) async throws
        -> (mac: FakeMac, model: HQMacPairing, vault: AccountVault, done: Locked<GatewayAccount?>) {
        let mac = try await FakeMac(answer: answer)
        let vault = Fixtures.testVault(name)
        vault.removeAll()
        let done = Locked<GatewayAccount?>(nil)
        return (mac, HQMacPairing(service: SignInService(store: AccountStore(vault: vault)), pause: 0.05) { done.set($0) }, vault, done)
    }

    /// How often the code was shown. The saved account signs in by itself right after, without it.
    private func codes(_ mac: FakeMac) -> Int { mac.seen.filter { $0["auth"]?["bootstrapToken"]?.string != nil }.count }

    @Test func waitsForTheAnswerThenSaves() async throws {
        let (mac, model, vault, done) = try await pairing("hqmac-wait") { _, before in
            before < 3 ? .refuse(code: "PAIRING_REQUIRED", extra: ["requestId": "r-1", "number": "482913"])
                : .hello(token: "t-1", phone: FakeMac.phone(routes: ["127.0.0.1:18931"]))
        }
        defer { mac.stop(); vault.removeAll() }
        #expect(model.use(mac.setupCode()) == nil)
        #expect(await waitUntil { model.phase == .waiting(number: "482913") })
        #expect(await waitUntil { done.value != nil })
        #expect(model.phase == .done && codes(mac) == 4)
        #expect(Set(mac.seen.compactMap { $0["device"]?["id"]?.string }).count == 1)   // one phone, one key
        let saved = try #require(vault.peek())
        #expect(saved.username == "hq:" + FakeMac.macId && saved.label == "Studio Mac" && saved.openclaw?.deviceToken == "t-1")
        #expect(saved.openclaw?.bootstrapToken == nil)
    }

    @Test(arguments: [("HQ_PAIRING_REFUSED", HQMacWords.refused), ("AUTH_BOOTSTRAP_TOKEN_INVALID", HQMacWords.codeUsed), ("HQ_UPDATE_REQUIRED", HQMacWords.updateHQ)])
    func anAnswerEndsTheWait(_ code: String, _ words: String) async throws {
        let (mac, model, vault, _) = try await pairing("hqmac-no") { _, _ in .refuse(code: code) }
        defer { mac.stop(); vault.removeAll() }
        model.use(mac.setupCode())
        #expect(await waitUntil { model.phase == .failed(words) })
        #expect(mac.seen.count == 1 && vault.peek() == nil)
    }

    @Test func aBusyMacIsAskedAgainLater() async throws {
        let (mac, model, vault, done) = try await pairing("hqmac-rate") { _, before in
            before == 0 ? .refuse(code: "AUTH_RATE_LIMITED", extra: ["retryAfterMs": 1000]) : Self.hello(.null, 0)
        }
        defer { mac.stop(); vault.removeAll() }
        model.use(mac.setupCode())
        #expect(await waitUntil { model.trouble == HQMacWords.tryLater })
        #expect(await waitUntil { done.value != nil })
    }

    /// The Mac can't look at its phones while it is locked, and one wrong try says nothing about the code.
    @Test(arguments: [("UNAVAILABLE", HQMacWords.notReady), ("AUTH_REQUIRED", HQMacWords.tryingAgain), ("DEVICE_AUTH_SIGNATURE_INVALID", HQMacWords.tryingAgain)])
    func aCodeOutlivesATryThatDidNotWork(_ code: String, _ words: String) async throws {
        let (mac, model, vault, done) = try await pairing("hqmac-later") { _, before in
            before == 0 ? .refuse(code: code) : Self.hello(.null, 0)
        }
        defer { mac.stop(); vault.removeAll() }
        model.use(mac.setupCode())
        #expect(await waitUntil { model.trouble == words })
        #expect(await waitUntil { done.value != nil })
        #expect(codes(mac) == 2 && model.phase == .done, "\(codes(mac)) tries, \(model.phase)")
    }

    @Test func theSameMacAsksBeforeItIsReplaced() async throws {
        let (mac, model, vault, done) = try await pairing("hqmac-again") { _, before in .hello(token: "t-\(before)", phone: FakeMac.phone(routes: [])) }
        defer { mac.stop(); vault.removeAll() }
        model.use(mac.setupCode())
        #expect(await waitUntil { done.value != nil })
        let service = SignInService(store: AccountStore(vault: vault))
        try service.store.reload()
        let again = HQMacPairing(service: service, pause: 0.05) { done.set($0) }
        done.set(nil)
        again.use(mac.setupCode())
        #expect(again.phase == .replace && codes(mac) == 1)   // asked first, the code is not shown yet
        again.pair()
        #expect(await waitUntil { done.value != nil })
        #expect(service.store.accounts.count == 1 && codes(mac) == 2)
        // The new sign-in connects at once and may already have a newer key; the old one is never kept.
        let token = vault.peek()?.openclaw?.deviceToken
        #expect(token != nil && token != "t-0")
    }

    /// The code looks old by this device's clock. The Mac has its own, and it took the code.
    @Test func aClockThatIsAheadDoesNotStopPairing() async throws {
        let (mac, model, vault, done) = try await pairing("hqmac-clock", Self.hello)
        defer { mac.stop(); vault.removeAll() }
        #expect(model.use(mac.setupCode(changes: ["expiresAtMs": .number((Date().timeIntervalSince1970 - 660) * 1000)])) == nil)
        #expect(await waitUntil { done.value != nil })
        #expect(model.phase == .done)
    }

    @Test func aCodeIsNotTriedForever() async throws {
        let (mac, _, vault, _) = try await pairing("hqmac-forever") { _, _ in .refuse(code: "UNAVAILABLE") }
        defer { mac.stop(); vault.removeAll() }
        let model = HQMacPairing(service: SignInService(store: AccountStore(vault: vault)), pause: 0.05, giveUp: .milliseconds(500)) { _ in }
        model.use(mac.setupCode())
        #expect(await waitUntil { model.phase == .failed(HQMacWords.codeUsed) })
    }

    @Test func cancelStopsAsking() async throws {
        let (mac, model, vault, done) = try await pairing("hqmac-cancel") { _, _ in .refuse(code: "PAIRING_REQUIRED", extra: ["number": "111222"]) }
        defer { mac.stop(); vault.removeAll() }
        model.use(mac.setupCode())
        #expect(await waitUntil { mac.seen.count >= 2 })
        model.stop()
        try await Task.sleep(for: .milliseconds(300))
        let count = mac.seen.count
        try await Task.sleep(for: .milliseconds(400))
        #expect(mac.seen.count == count && done.value == nil)
    }

    // MARK: Staying connected

    @Test func newAddressesAndNamesAreSavedOnlyAfterSigningIn() async throws {
        let mac = try await FakeMac { _, _ in .hello(token: "t-1", phone: FakeMac.phone(routes: ["192.168.1.21:18931", "studio-mac.local:18931"], name: "Studio Mac 2")) }
        defer { mac.stop() }
        let vault = Fixtures.testVault("hqmac-news")
        vault.removeAll()
        defer { vault.removeAll() }
        let store = AccountStore(vault: vault)
        let service = SignInService(store: store)
        let code = try #require(HQMacCode.read(mac.setupCode())).get()
        let phone = try #require(HQPhoneInfo(FakeMac.phone(routes: [])))
        let stored = StoredAccount(mac: code, phone: phone, route: code.routes[0], token: "t-1", credentials: OpenClawCredentials(mac: code, known: nil), known: nil)
        _ = try await service.adoptMac(stored)
        let watch = Watch()
        let connection = await open(mac, try #require(stored.openclaw), watch, key: stored.key)
        defer { Task { await connection.shutdown() } }
        #expect(await waitUntil { vault.peek()?.label == "Studio Mac 2" })
        #expect(vault.peek()?.openclaw?.routes == ["192.168.1.21:18931", "studio-mac.local:18931"])
        mac.event("hq.phone.info", FakeMac.phone(routes: ["10.0.0.5:18931"], name: "Studio Mac 2"))
        #expect(await waitUntil { vault.peek()?.openclaw?.routes == ["10.0.0.5:18931"] })
        // Another Mac's word, or one with addresses that are not private, changes nothing.
        mac.event("hq.phone.info", FakeMac.phone(routes: ["10.0.0.6:18931"], macId: "00000000-0000-4000-8000-000000000001"))
        mac.event("hq.phone.info", FakeMac.phone(routes: ["8.8.8.8:18931"], name: "Studio Mac 2"))
        try await Task.sleep(for: .milliseconds(400))
        #expect(vault.peek()?.openclaw?.routes == ["10.0.0.5:18931"])
        #expect(vault.peek()?.openclaw?.tlsFingerprint == code.pin)
    }

    @Test func aMacThatGoesQuietIsDroppedAndDialledAgain() async throws {
        let mac = try await FakeMac(answer: Self.hello)
        defer { mac.stop() }
        var timing = OpenClawConnection.Timing()
        timing.tickTimeout = .milliseconds(500)
        timing.baseReconnectSeconds = 0.1
        let watch = Watch()
        let connection = await open(mac, try signedIn(mac), watch, timing: timing)
        defer { Task { await connection.shutdown() } }
        #expect(await waitUntil { watch.ready.value >= 2 })
    }

    @Test func aPingWithoutAnAnswerEndsTheConnection() async throws {
        let mac = try await FakeMac(answersPings: false, answer: Self.hello)
        defer { mac.stop() }
        var timing = OpenClawConnection.Timing()
        timing.pingInterval = .milliseconds(200)
        timing.pongTimeout = .milliseconds(300)
        timing.baseReconnectSeconds = 0.1
        let watch = Watch()
        let connection = await open(mac, try signedIn(mac), watch, timing: timing)
        defer { Task { await connection.shutdown() } }
        #expect(await waitUntil { watch.ready.value >= 2 })
    }

    @Test func ticksKeepItOpen() async throws {
        let mac = try await FakeMac(answer: Self.hello)
        defer { mac.stop() }
        var timing = OpenClawConnection.Timing()
        timing.tickTimeout = .milliseconds(900)
        timing.pingInterval = .milliseconds(300)
        let watch = Watch()
        let connection = await open(mac, try signedIn(mac), watch, timing: timing)
        defer { Task { await connection.shutdown() } }
        #expect(await waitUntil { watch.ready.value == 1 })
        for _ in 0..<8 { mac.event("tick", [:]); try await Task.sleep(for: .milliseconds(250)) }
        #expect(watch.ready.value == 1 && mac.socketsOpened == 1)
    }

    @Test func removedMeansSignedOutForGood() async throws {
        let mac = try await FakeMac { _, _ in .refuse(code: "HQ_PHONE_REMOVED") }
        defer { mac.stop() }
        let watch = Watch()
        let connection = await open(mac, try signedIn(mac), watch)
        defer { Task { await connection.shutdown() } }
        #expect(await waitUntil { watch.states.value.last == .signedOut(reason: HQMacRefusal.removedReason) })
        try await Task.sleep(for: .milliseconds(600))
        #expect(mac.seen.count == 1)
    }

    @Test func anUpdateIsSaidAndItKeepsTrying() async throws {
        let mac = try await FakeMac { _, before in before == 0 ? .refuse(code: "HQ_UPDATE_REQUIRED") : Self.hello(.null, 0) }
        defer { mac.stop() }
        var timing = OpenClawConnection.Timing()
        timing.baseReconnectSeconds = 0.1
        let watch = Watch()
        let connection = await open(mac, try signedIn(mac), watch, timing: timing)
        defer { Task { await connection.shutdown() } }
        #expect(await waitUntil { watch.ready.value == 1 })
        #expect(watch.failures.value.contains(.gatewayError(HQMacWords.updateHQ)))
    }

    @Test(arguments: [("AUTH_REQUIRED", HQMacWords.tryingAgain), ("DEVICE_AUTH_SIGNATURE_EXPIRED", HQMacWords.tryingAgain), ("UNAVAILABLE", HQMacWords.notReady)])
    func aTryThatDidNotWorkSignsNobodyOut(_ code: String, _ words: String) async throws {
        let mac = try await FakeMac { _, before in before < 2 ? .refuse(code: code) : Self.hello(.null, 0) }
        defer { mac.stop() }
        var timing = OpenClawConnection.Timing()
        timing.baseReconnectSeconds = 0.6
        let watch = Watch(), start = ContinuousClock.now
        let connection = await open(mac, try signedIn(mac), watch, timing: timing)
        defer { Task { await connection.shutdown() } }
        #expect(await waitUntil { watch.ready.value == 1 })
        #expect(ContinuousClock.now - start > .seconds(1), "each try waits longer than the one before")
        #expect(watch.failures.value.contains(.gatewayError(words)))
        #expect(!watch.states.value.contains { if case .signedOut = $0 { true } else { false } })
    }

    @Test(arguments: ["AUTH_DEVICE_TOKEN_MISMATCH", "AUTH_BOOTSTRAP_TOKEN_INVALID"])
    func aKeyThatIsNoLongerGoodSignsOut(_ code: String) async throws {
        let mac = try await FakeMac { _, _ in .refuse(code: code) }
        defer { mac.stop() }
        let watch = Watch()
        let connection = await open(mac, try signedIn(mac), watch)
        defer { Task { await connection.shutdown() } }
        #expect(await waitUntil { if case .signedOut = watch.states.value.last { true } else { false } })
        try await Task.sleep(for: .milliseconds(600))
        #expect(mac.seen.count == 1)
    }

    @Test func removalClearsTheAccountAndItsKeptChats() async throws {
        let mac = try await FakeMac { _, before in before == 0 ? Self.hello(.null, 0) : .refuse(code: "HQ_PHONE_REMOVED") }
        defer { mac.stop() }
        let vault = Fixtures.testVault("hqmac-removed")
        vault.removeAll()
        defer { vault.removeAll() }
        let service = SignInService(store: AccountStore(vault: vault))
        let model = AppModel(signIn: service)
        let code = try #require(HQMacCode.read(mac.setupCode())).get()
        let phone = try #require(HQPhoneInfo(FakeMac.phone(routes: [])))
        let account = try await service.adoptMac(StoredAccount(mac: code, phone: phone, route: code.routes[0], token: "t-1",
                                                               credentials: OpenClawCredentials(mac: code, known: nil), known: nil))
        model.activate(account)
        #expect(await waitUntil { model.connection == .ready })
        // "Know When a Bot Replies?" would promise alerts a Mac cannot send yet.
        #expect(!AppModel.sendsAlerts(model.account) && AppModel.sendsAlerts(nil))
        let folder = PagesCache.directory(for: account)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data("kept".utf8).write(to: folder.appendingPathComponent("probe.json"))
        // Removal presents its notice after sign-out. Keep this window in front until the notice is gone.
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let previous = scene.keyWindow
        let window = UIWindow(windowScene: scene), root = UIViewController()
        window.rootViewController = root
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            window.rootViewController = nil
            previous?.makeKey()
        }
        mac.drop()
        #expect(await waitUntil(.seconds(30)) { service.store.stored(account) == nil })
        #expect(await waitUntil { !FileManager.default.fileExists(atPath: folder.appendingPathComponent("probe.json").path) })
        #expect(vault.peek() == nil && model.account == nil)
        try #require(await waitUntil {
            guard let alert = root.presentedViewController as? UIAlertController else { return false }
            return alert.view.accessibilityIdentifier == "hq-mac.removed" && !alert.isBeingPresented && alert.transitionCoordinator == nil
        })
        root.dismiss(animated: false)
        #expect(await waitUntil { root.presentedViewController == nil })
    }
} }
