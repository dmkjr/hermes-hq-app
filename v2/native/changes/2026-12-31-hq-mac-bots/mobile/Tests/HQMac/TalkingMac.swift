// A small HQ on a Mac for the tests of chats and requests: the sign-in, whatever answer a test wants to each call, and
// the events it sends. It listens on this machine only, for as long as a test runs.

import CryptoKit
import Foundation
import Network
import Security
import Testing
import UIKit
@testable import HermesHQNative

nonisolated final class TalkingMac: @unchecked Sendable {
    enum Reply: Sendable {
        case ok(JSONValue)
        /// Answered as it was at the time of the question, but it takes that many seconds to arrive.
        case late(Double, JSONValue)
        case no(String, String = "Refused.", details: JSONValue = [:], wait: Int? = nil)
        /// The call arrives, its answer never does.
        case silence
        /// The call arrives and the connection goes with its answer.
        case lost
    }
    typealias Handler = @Sendable (JSONValue) -> Reply

    static let chat = "agent:otto:main"
    private let queue = DispatchQueue(label: "test.talking-mac")
    private var listener: NWListener!
    private var sockets: [NWConnection] = []
    private var signedIn: [NWConnection] = []
    private var handlers: [String: Handler] = [:]
    private var calls: [(method: String, params: JSONValue)] = []
    private var gone = false
    private let skew: Double
    private let extra: [String], features: [String]
    /// All it answers, as a Mac with an older HQ does: any other call is refused, and kept in `refused`.
    private let only: [String]?
    private var refusals: [String] = []
    /// This phone may use Bots with Full access.
    private let full: Bool
    private(set) var port: UInt16 = 0

    /// `skew`: how many seconds this Mac's clock is ahead. `extra`: what it answers besides the calls every HQ knows.
    /// `features`: what a known call learned since.
    init(skew: Double = 0, extra: [String] = [], features: [String] = [], full: Bool = false, only: [String]? = nil) async throws {
        self.skew = skew
        self.only = only
        self.extra = extra
        self.features = features
        self.full = full
        HQMacRoute.loopbackForTests.set(true)
        let tls = NWProtocolTLS.Options()
        sec_protocol_options_set_local_identity(tls.securityProtocolOptions, sec_identity_create(Self.identity.0)!)
        sec_protocol_options_set_min_tls_protocol_version(tls.securityProtocolOptions, .TLSv13)
        let parameters = NWParameters(tls: tls)
        let ws = NWProtocolWebSocket.Options()
        ws.autoReplyPing = true
        parameters.defaultProtocolStack.applicationProtocols.insert(ws, at: 0)
        // This fixture handles loopback clients only. Claim a port at bind time so another simulator
        // cannot take it between a probe and the real bind. FakeMac also serves the LAN certificate tests.
        parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: .any)
        listener = try NWListener(using: parameters)
        listener.newConnectionHandler = { [weak self] in self?.accept($0) }
        port = try await withCheckedThrowingContinuation { continuation in
            let waiting = Locked<CheckedContinuation<UInt16, Error>?>(continuation)
            let take = { @Sendable in waiting.mutate { held in defer { held = nil }; return held } }
            listener.stateUpdateHandler = { [weak self] state in
                switch state {
                case .ready: take()?.resume(returning: self?.listener.port?.rawValue ?? 0)
                case .failed(let error): take()?.resume(throwing: error)
                default: break
                }
            }
            listener.start(queue: queue)
        }
        on("agents.list") { _ in .ok(Self.agents()) }
        on("exec.approval.list") { _ in .ok(["approvals": []]) }
        on("question.list") { _ in .ok(["questions": []]) }
        on("chat.history") { _ in .ok(Self.history([])) }
        // The Bot works from the first message on.
        let sends = Locked(0)
        on("chat.send") { params in
            sends.mutate { $0 += 1 }
            return .ok(["runId": params["idempotencyKey"] ?? "", "status": sends.value == 1 ? "started" : "queued"])
        }
    }

    deinit { listener?.cancel() }

    func on(_ method: String, _ handler: @escaping Handler) { queue.sync { handlers[method] = handler } }
    func seen(_ method: String) -> [JSONValue] { queue.sync { calls.filter { $0.method == method }.map(\.params) } }
    var refused: [String] { queue.sync { refusals } }
    func stop() { queue.sync { listener.cancel(); sockets.forEach { $0.cancel() }; sockets = [] } }

    /// Asleep: every connection goes and none is taken, until it is back.
    func away(_ away: Bool) {
        queue.sync {
            gone = away
            if away { sockets.forEach { $0.cancel() }; sockets = []; signedIn = [] }
        }
    }

    func event(_ name: String, _ payload: JSONValue) {
        queue.sync { signedIn.forEach { send(["type": "event", "event": .string(name), "payload": payload], $0) } }
    }

    static func agents(readOnly: Bool = false) -> JSONValue {
        ["defaultId": "otto", "mainKey": "main", "agents": [["id": "otto", "name": "otto", "phone": .string(readOnly ? "read" : "full")]]]
    }

    static func history(_ messages: [JSONValue], running: String? = nil, above: String? = nil, text: String = "",
                        steps: [JSONValue] = []) -> JSONValue {
        var info: [String: JSONValue] = ["hasActiveRun": .bool(running != nil)]
        if let running { info["activeRunIds"] = [.string(running)] }
        var page: [String: JSONValue] = ["sessionKey": .string(chat), "sessionId": "s-1", "sessionInfo": .object(info),
                                         "messages": .array(messages)]
        if let running {
            var run: [String: JSONValue] = ["runId": .string(running), "text": .string(text)]
            if let above { run["above"] = .string(above) }
            if !steps.isEmpty { run["steps"] = .array(steps) }
            page["inFlightRun"] = .object(run)
        }
        return .object(page)
    }

    static func request(_ id: String = "ask-1", revision: String? = "r-1", _ changes: [String: JSONValue] = [:],
                        choices: [JSONValue] = ["allow-once", "allow-session", "deny"]) -> JSONValue {
        let now = Date().timeIntervalSince1970 * 1000
        var request: [String: JSONValue] = [
            "command": "rm -r build", "cwd": "/Users/me/Projects/demo", "description": "To start over with a clean build.",
            "title": "Run a command", "notes": [["“Allow in this chat” covers this exact command in this folder."]],
            "sessionKey": .string(chat),
        ]
        for (key, value) in changes { request[key] = value }
        var row: [String: JSONValue] = [
            "id": .string(id), "kind": "exec", "sessionKey": .string(chat), "agentId": "otto", "runId": "run-1",
            "request": .object(request), "allowedDecisions": .array(choices), "createdAtMs": .number(now), "expiresAtMs": .number(now + 1_800_000),
        ]
        if let revision { row["revision"] = .string(revision) }
        return .object(row)
    }

    private func accept(_ socket: NWConnection) {
        guard !gone else { return socket.cancel() }
        sockets.append(socket)
        socket.stateUpdateHandler = { [weak self, weak socket] state in
            guard let self, let socket, case .ready = state else { return }
            let now = ((Date().timeIntervalSince1970 + self.skew) * 1000).rounded()
            self.send(["type": "event", "event": "connect.challenge", "payload": ["nonce": "n-1", "ts": .number(now)]], socket)
            self.receive(socket)
        }
        socket.start(queue: queue)
    }

    private func receive(_ socket: NWConnection) {
        socket.receiveMessage { [weak self, weak socket] data, _, _, error in
            guard let self, let socket, error == nil, let data else { return }
            if let frame = try? JSONValue.parseFast(data), let id = frame["id"], let method = frame["method"]?.string {
                self.answer(id, method, frame["params"] ?? [:], socket)
            }
            self.receive(socket)
        }
    }

    private func answer(_ id: JSONValue, _ method: String, _ params: JSONValue, _ socket: NWConnection) {
        if method == "connect" {
            signedIn.append(socket)
            let methods = only ?? ["agents.list", "sessions.list", "chat.history", "chat.send", "chat.abort", "exec.approval.list",
                           "approval.resolve", "hq.approval.status", "question.list", "cron.list"] + extra
            var offers: [String: JSONValue] = ["methods": .array(methods.map(JSONValue.string)),
                                               "events": ["chat", "agent", "tick", "exec.approval.requested", "exec.approval.resolved"]]
            if !features.isEmpty { offers["extras"] = .array(features.map(JSONValue.string)) }
            return send(["type": "res", "id": id, "ok": true, "payload": [
                "type": "hello-ok", "protocol": 4, "server": ["version": "1", "connId": "c-1", "product": "hq"],
                "auth": ["role": "operator", "scopes": ["operator.read", "operator.write", "operator.approvals", "operator.questions"], "deviceToken": "t-1"],
                "features": .object(offers),
                "phone": ["macId": .string(Self.macId), "macName": "Studio Mac", "routes": [.string("127.0.0.1:\(port)")], "readOnly": false, "full": .bool(full)],
            ]], socket)
        }
        calls.append((method, params))
        if let only, !only.contains(method) {
            refusals.append(method)
            return send(["type": "res", "id": id, "ok": false, "error": ["code": "FORBIDDEN", "message": "This isn’t available on your phone.", "details": [:]]], socket)
        }
        switch handlers[method]?(params) ?? .no("INVALID_REQUEST", "unknown method: \(method)") {
        case .ok(let payload): send(["type": "res", "id": id, "ok": true, "payload": payload], socket)
        case .late(let seconds, let payload):
            queue.asyncAfter(deadline: .now() + seconds) { [weak self] in self?.send(["type": "res", "id": id, "ok": true, "payload": payload], socket) }
        case .no(let code, let message, let details, let wait):
            var error: [String: JSONValue] = ["code": .string(code), "message": .string(message), "details": details]
            if let wait { error["retryable"] = true; error["retryAfterMs"] = .number(Double(wait)) }
            send(["type": "res", "id": id, "ok": false, "error": .object(error)], socket)
        case .silence: break
        case .lost: socket.cancel()
        }
    }

    private func send(_ value: JSONValue, _ socket: NWConnection) {
        guard let data = try? value.encoded() else { return }
        let context = NWConnection.ContentContext(identifier: "text", metadata: [NWProtocolWebSocket.Metadata(opcode: .text)])
        socket.send(content: data, contentContext: context, isComplete: true, completion: .contentProcessed { _ in })
    }

    // MARK: A phone paired with it

    static let macId = "3f0c1d52-7a54-4b57-9f0e-5a1c2d3e4f50"
    static var pin: String { SHA256.hash(data: identity.1).map { String(format: "%02x", $0) }.joined() }

    /// `hq: false` is the same connection as an ordinary OpenClaw account.
    func stored(hq: Bool = true) -> StoredAccount {
        var saved = OpenClawCredentials(deviceToken: "t-1", devicePrivateKey: OpenClawDeviceIdentity.generatePrivateKey(), clientId: "openclaw-ios")
        saved.tlsFingerprint = OpenClawCertificate.normalize(Self.pin)
        if hq {
            saved.product = HQMac.product
            saved.macId = Self.macId
            saved.macName = "Studio Mac"
            saved.routes = ["127.0.0.1:\(port)"]
        }
        return StoredAccount(url: "https://127.0.0.1:\(port)", username: hq ? StoredAccount.hqUsername(macId: Self.macId) : StoredAccount.openClawUsername, label: "Studio Mac",
                                   engine: .openclaw, openclaw: saved)
    }

    func client(hq: Bool = true) -> OpenClawGatewayClient {
        let tag = UUID().uuidString
        return OpenClawGatewayClient(stored: stored(hq: hq), vault: AccountVault(service: "test.hq-mac.\(tag)", signedOutKey: "test.hq-mac.out.\(tag)"),
                                     timing: .init(maxReconnectSeconds: 0.4, baseReconnectSeconds: 0.1))
    }

    // Made for this file with openssl; it opens nothing and is trusted by nobody.
    nonisolated(unsafe) private static let identity: (SecIdentity, Data) = {
        var items: CFArray?
        SecPKCS12Import(Data(base64Encoded: p12, options: .ignoreUnknownCharacters)! as CFData,
                        [kSecImportExportPassphrase: "test"] as CFDictionary, &items)
        let entry = (items as! [[String: Any]])[0]
        let identity = entry[kSecImportItemIdentity as String] as! SecIdentity
        var certificate: SecCertificate?
        SecIdentityCopyCertificate(identity, &certificate)
        return (identity, SecCertificateCopyData(certificate!) as Data)
    }()
    private static let p12 = """
        MIIDOwIBAzCCAwEGCSqGSIb3DQEHAaCCAvIEggLuMIIC6jCCAccGCSqGSIb3DQEHBqCCAbgwggG0AgEAMIIBrQYJKoZIhvcNAQcBMBwGCiqGSI
        b3DQEMAQYwDgQII4Bjz4w0IpICAggAgIIBgEBLH8l7UuiHe1Qj+qz4h5dSqYt8GV4lwjtoRJNI5DqCRtORqkGrQYi1Dy3n6Sg19bXXvwlbg+li
        aHQJ87G/vTjpkUML90QRd+JD7sHTlVP5VOAK1Xwo+w1m7nCFDl3TncwjSFU+Wu//cXOXpfsCmTyI2r7FZbeD5SDT3+Z+fPfofiAsd/hCurrPQb
        4mVcHhkd4Hw4Ljj2uwXTDSJuaSbXt67XK+dtsGKwnEqpbZPFhbyOgTKnC2Z06y7IyH2chubxDWWkgiKxSEUsXHkxgTOd1HH6LUq8qX5AUtzpsc
        NKICpSz/xr+bAVVCgCc1h7C4bb+ZRZlfU4Rti8m+F0dav/exgovhFa8jdvCF+pahDLqVkjZPDpuC2vBn4imMiEQzKhaoRma39FuAz2/oNMjtGK
        /SVAUGBd/LwXhe2PIlKAdubD+ohN5u8/R6OF7QZihQ0H4LLD2QgNUAP+YG6BDy4JbELbbSWGdLj5l94mUjvfK2+ciFLeFJV0fcxSx3po1HezCC
        ARsGCSqGSIb3DQEHAaCCAQwEggEIMIIBBDCCAQAGCyqGSIb3DQEMCgECoIG0MIGxMBwGCiqGSIb3DQEMAQMwDgQIC8RfWGyKsm4CAggABIGQ31
        sgwQ2lTfYipIG6qq8FlXJZZdvJUB5LqjkrYCwqumYPy3rdXe8SJ5h+9SEELMUYUink2eEEa/I5ZYVgDgHeX+qzEia4wrX65Q71Iu3EdqetsGFh
        KpG5+o/xXxSWJH4b4gfbAotErJ7arS/rENCuJBmp1XgBI1+UgsJL6ID/vRNpZYvpbzOMZMmN+8G8IOkXMTowEwYJKoZIhvcNAQkUMQYeBABIAF
        EwIwYJKoZIhvcNAQkVMRYEFGjcw/T+SnQphKHumz/Xotw26iY/MDEwITAJBgUrDgMCGgUABBQgJX0aL1YlytNuclOEVsDDb7egogQIm2tVqjsS
        lMcCAggA
        """
}

extension TalkingMac {
    /// What the first HQ with a phone screen answers, and nothing it learned since.
    static let firstVersion = ["agents.list", "agent.identity.get", "sessions.list", "sessions.search", "sessions.create", "sessions.patch", "sessions.delete",
                               "sessions.reset", "chat.history", "chat.send", "chat.abort", "models.list", "question.list", "question.get", "question.resolve",
                               "exec.approval.list", "approval.resolve", "cron.list", "cron.get", "cron.runs", "cron.status", "cron.run", "cron.update",
                               "hq.approval.status", "hq.phone.info"]

    /// The whole app signed in to this Mac, with its tabs in a window, as after a launch. `size`: an iPad of that size.
    @MainActor final class Phone {
        let model: AppModel, tabs: MainTabController, window: UIWindow, account: GatewayAccount
        private let vault: AccountVault, mac: TalkingMac

        init(_ mac: TalkingMac, size: CGSize? = nil) async throws {
            self.mac = mac
            vault = Fixtures.testVault("talking-mac")
            vault.removeAll()
            let service = SignInService(store: AccountStore(vault: vault))
            account = try await service.adoptMac(mac.stored())
            HQMacOutbox.shared.purge(accountId: account.id)
            model = AppModel(signIn: service)
            model.activate(account)
            let app = model
            tabs = MainTabController(services: app) { app.makeChatScreen($0) }
            tabs.launchChatSettled = true
            let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
            window = UIWindow(windowScene: scene)
            if let size {
                // The two panes of an iPad.
                window.frame = CGRect(origin: .zero, size: size)
                let split = RootSplitController(tabs: tabs, size: size)
                split.setDebugSize(width: nil, height: nil)
                window.rootViewController = split
                window.makeKeyAndVisible()
                window.frame = CGRect(origin: .zero, size: size)
                split.view.frame = window.bounds
                split.view.layoutIfNeeded()
            } else {
                window.rootViewController = tabs
                window.makeKeyAndVisible()
            }
            try #require(await BotsTest.waitUntil(.seconds(20)) { app.connection == .ready && app.botsLoaded && !app.sessions.isEmpty })
        }

        func close() {
            window.isHidden = true
            window.rootViewController = nil
            model.client?.shutdown()
            HQMacOutbox.shared.purge(accountId: account.id)
            vault.removeAll()
            mac.stop()
        }
    }
}
