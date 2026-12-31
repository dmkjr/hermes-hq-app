// A small HQ on a Mac for the tests: TLS 1.3 with a self-made certificate, a WebSocket, the challenge and whatever
// answer the test wants to each sign-in. It runs inside the test and listens on this machine only for its duration.

import CryptoKit
import Foundation
import Network
import Security
@testable import HermesHQNative

nonisolated final class FakeMac: @unchecked Sendable {
    static let macId = "3f0c1d52-7a54-4b57-9f0e-5a1c2d3e4f50"
    static let code = String(repeating: "k", count: 43)

    enum Answer {
        case hello(token: String?, phone: JSONValue)
        case refuse(code: String, extra: [String: JSONValue] = [:])
        case silent
        case close
    }

    /// Asked for every `connect` with its params and how many came before.
    let answer: @Sendable (JSONValue, Int) -> Answer
    private let queue = DispatchQueue(label: "test.fake-mac")
    private var listener: NWListener!
    private var sockets: [ObjectIdentifier: NWConnection] = [:]
    private var connects: [JSONValue] = []
    private var opened = 0
    private(set) var port: UInt16 = 0
    private let sendsChallenge: Bool
    private let skew: Double
    private let answersPings: Bool

    init(challenge: Bool = true, skew: Double = 0, answersPings: Bool = true,
         answer: @escaping @Sendable (JSONValue, Int) -> Answer) async throws {
        self.answer = answer
        self.sendsChallenge = challenge
        self.skew = skew
        self.answersPings = answersPings
        let tls = NWProtocolTLS.Options()
        sec_protocol_options_set_local_identity(tls.securityProtocolOptions, sec_identity_create(Self.identity.0)!)
        sec_protocol_options_set_min_tls_protocol_version(tls.securityProtocolOptions, .TLSv13)
        let parameters = NWParameters(tls: tls)
        let ws = NWProtocolWebSocket.Options()
        ws.autoReplyPing = answersPings
        parameters.defaultProtocolStack.applicationProtocols.insert(ws, at: 0)
        listener = try NWListener(using: parameters, on: Self.freePort())
        listener.newConnectionHandler = { [weak self] in self?.accept($0) }
        port = try await withCheckedThrowingContinuation { continuation in
            nonisolated(unsafe) var waiting: CheckedContinuation<UInt16, Error>? = continuation
            listener.stateUpdateHandler = { [weak self] state in
                switch state {
                case .ready: waiting?.resume(returning: self?.listener.port?.rawValue ?? 0); waiting = nil
                case .failed(let error): waiting?.resume(throwing: error); waiting = nil
                default: break
                }
            }
            listener.start(queue: queue)
        }
    }

    deinit { listener?.cancel() }

    /// A port nobody has on 127.0.0.1 either. `.any` may pick one that another app on this Mac holds there, and that
    /// app then answers instead.
    static func freePort() -> NWEndpoint.Port {
        let fd = socket(AF_INET, SOCK_STREAM, 0)
        defer { close(fd) }
        var address = sockaddr_in()
        address.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        address.sin_family = sa_family_t(AF_INET)
        address.sin_addr.s_addr = inet_addr("127.0.0.1")
        var size = socklen_t(MemoryLayout<sockaddr_in>.size)
        let found = withUnsafeMutablePointer(to: &address) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { bind(fd, $0, size) == 0 && getsockname(fd, $0, &size) == 0 }
        }
        return found ? NWEndpoint.Port(rawValue: UInt16(bigEndian: address.sin_port)) ?? .any : .any
    }

    func stop() { queue.sync { listener.cancel(); sockets.values.forEach { $0.cancel() }; sockets = [:] } }
    var seen: [JSONValue] { queue.sync { connects } }
    var socketsOpened: Int { queue.sync { opened } }
    func drop() { queue.sync { sockets.values.forEach { $0.cancel() }; sockets = [:] } }
    func event(_ name: String, _ payload: JSONValue) {
        queue.sync { sockets.values.forEach { send(["type": "event", "event": .string(name), "payload": payload], $0) } }
    }

    static var pin: String { SHA256.hash(data: identity.1).map { String(format: "%02x", $0) }.joined() }

    /// The code as the Mac shows it, with anything replaced.
    func setupCode(routes: [String]? = nil, changes: [String: JSONValue?] = [:]) -> String {
        let routes = routes ?? ["127.0.0.1:\(port)"]
        let first = routes.first ?? ""
        let cut = first.lastIndex(of: ":") ?? first.endIndex
        var body: [String: JSONValue] = [
            "url": .string("wss://\(first)"), "host": .string(String(first[..<cut])), "port": .number(Double(first[cut...].dropFirst()) ?? 0),
            "tls": true, "product": "hq", "macId": .string(Self.macId), "macName": "Studio Mac",
            "routes": .array(routes.map(JSONValue.string)), "tlsFingerprint": .string(Self.pin),
            "bootstrapToken": .string(Self.code), "expiresAtMs": .number((Date().timeIntervalSince1970 + 600) * 1000),
        ]
        for (key, value) in changes { body[key] = value }
        return Self.encode(.object(body))
    }

    static func encode(_ body: JSONValue) -> String {
        ((try? body.encoded()) ?? Data()).base64EncodedString().replacingOccurrences(of: "+", with: "-")
            .replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
    }

    static func phone(routes: [String], name: String = "Studio Mac", macId: String = FakeMac.macId, readOnly: Bool = false) -> JSONValue {
        ["macId": .string(macId), "macName": .string(name), "routes": .array(routes.map(JSONValue.string)), "readOnly": .bool(readOnly)]
    }

    private func accept(_ socket: NWConnection) {
        opened += 1
        sockets[ObjectIdentifier(socket)] = socket
        socket.stateUpdateHandler = { [weak self, weak socket] state in
            guard let self, let socket else { return }
            switch state {
            case .ready:
                guard self.sendsChallenge else { return }
                let ts = ((Date().timeIntervalSince1970 + self.skew) * 1000).rounded()
                self.send(["type": "event", "event": "connect.challenge", "payload": ["nonce": "n-1", "ts": .number(ts)]], socket)
                self.receive(socket)
            case .failed, .cancelled: self.sockets[ObjectIdentifier(socket)] = nil
            default: break
            }
        }
        socket.start(queue: queue)
    }

    private func receive(_ socket: NWConnection) {
        socket.receiveMessage { [weak self, weak socket] data, _, _, error in
            guard let self, let socket, error == nil, let data else { return }
            if let frame = try? JSONValue.parseFast(data), let id = frame["id"] {
                if frame["method"]?.string == "connect" { self.connect(id, frame["params"] ?? .null, socket) } else {
                    self.send(["type": "res", "id": id, "ok": true, "payload": [:]], socket)
                }
            }
            self.receive(socket)
        }
    }

    private func connect(_ id: JSONValue, _ params: JSONValue, _ socket: NWConnection) {
        let before = connects.count
        connects.append(params)
        switch answer(params, before) {
        case .hello(let token, let phone):
            var auth: [String: JSONValue] = ["role": "operator", "scopes": params["scopes"] ?? []]
            if let token { auth["deviceToken"] = .string(token) }
            send(["type": "res", "id": id, "ok": true, "payload": [
                "type": "hello-ok", "protocol": 4,
                "server": ["version": "1", "connId": "c-1", "product": "hq"], "auth": .object(auth),
                "features": ["methods": ["agents.list", "sessions.list", "chat.history", "chat.send"], "events": ["tick", "hq.phone.info"]],
                "phone": phone,
            ]], socket)
        case .refuse(let code, let extra):
            var details = extra
            details["code"] = .string(code)
            var error: [String: JSONValue] = ["code": "UNAUTHORIZED", "message": "Refused", "details": .object(details)]
            if let wait = extra["retryAfterMs"] { error["retryAfterMs"] = wait }
            send(["type": "res", "id": id, "ok": false, "error": .object(error)], socket)
        case .silent: break
        case .close: socket.cancel()
        }
    }

    private func send(_ value: JSONValue, _ socket: NWConnection) {
        guard let data = try? value.encoded() else { return }
        let context = NWConnection.ContentContext(identifier: "text", metadata: [NWProtocolWebSocket.Metadata(opcode: .text)])
        socket.send(content: data, contentContext: context, isComplete: true, completion: .contentProcessed { _ in })
    }

    // Made for this file with openssl; it opens nothing and is trusted by nobody.
    private nonisolated(unsafe) static let identity: (SecIdentity, Data) = {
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
