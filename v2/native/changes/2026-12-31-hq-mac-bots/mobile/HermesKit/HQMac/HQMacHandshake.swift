// The Mac's answers to a sign-in (docs/hq-host.md, "Signing in"), and one whole sign-in for pairing.

import Foundation

nonisolated enum HQMacRefusal: Sendable, Equatable {
    case waiting(number: String?)
    case refused
    case codeUsed
    case updateHQ
    case removed
    case rateLimited(seconds: Double)
    /// Another key took this phone's place: only a new code helps.
    case signIn
    /// This one try was wrong. The next may be right.
    case tryAgain
    /// The Mac can’t open what it keeps about its phones yet.
    case unavailable
    case other

    static let removedReason = "hq-phone-removed"

    init(_ error: OpenClawErrorPayload?) {
        switch error?.detailCode ?? error?.code {
        case "PAIRING_REQUIRED": self = .waiting(number: Self.number(error?.details?["number"]))
        case "HQ_PAIRING_REFUSED": self = .refused
        case "AUTH_BOOTSTRAP_TOKEN_INVALID": self = .codeUsed
        case "HQ_UPDATE_REQUIRED": self = .updateHQ
        case "HQ_PHONE_REMOVED": self = .removed
        case "AUTH_RATE_LIMITED", "RATE_LIMITED":
            let wait = (error?.details?["retryAfterMs"]?.double ?? error?.retryAfterMs.map(Double.init) ?? 30_000) / 1000
            self = .rateLimited(seconds: wait.isFinite ? min(max(wait, 1), 600) : 30)
        case "AUTH_DEVICE_TOKEN_MISMATCH": self = .signIn
        case "UNAVAILABLE": self = .unavailable
        case "AUTH_REQUIRED": self = .tryAgain
        case let code?: self = code.hasPrefix("DEVICE_AUTH_") ? .tryAgain : .other
        case nil: self = .other
        }
    }

    private static func number(_ value: JSONValue?) -> String? {
        let text = value?.string ?? value?.int.map { String(format: "%06d", $0) }
        guard let digits = text?.filter({ !$0.isWhitespace }), digits.count == 6, digits.allSatisfy({ $0.isASCII && $0.isNumber }) else { return nil }
        return digits
    }
}

nonisolated enum HQMacHandshake {
    enum Outcome: Sendable {
        case hello(OpenClawHandshakeResult, HQPhoneInfo, route: String)
        case refused(HQMacRefusal)
        case failed(HQMacDialError)
    }

    /// One try: find the Mac, answer its challenge, read the reply. Keeps nothing open.
    static func once(_ credentials: OpenClawCredentials, dial timing: HQMacDialer.Timing = .standard, timeout: Duration = .seconds(12),
                     appVersion: String = OpenClawConnection.defaultAppVersion) async -> Outcome {
        guard credentials.isHQ, credentials.tlsFingerprint != nil else { return .failed(HQMacDialError(failure: .tls)) }
        let transport = HTTPTransport(cookies: false, tlsFingerprint: credentials.tlsFingerprint)
        defer { transport.invalidate() }
        let won: HQMacDialer.Won
        do { won = try await HQMacDialer.dial(credentials.routes ?? [], transport: transport, maximumMessageSize: 1 << 20, timing: timing) } catch {
            return .failed(error)
        }
        let task = won.task
        defer { task.cancel(with: .normalClosure, reason: nil) }
        let timer = Task {
            try? await Task.sleep(for: timeout)
            if !Task.isCancelled { task.cancel(with: .goingAway, reason: nil) }
        }
        defer { timer.cancel() }
        do {
            guard let nonce = won.challenge["nonce"]?.nonEmptyString,
                  case .accept(let ts) = OpenClawFrame.challengeTimestamp(won.challenge["ts"], for: credentials) else {
                return .failed(HQMacDialError(failure: .notOpenClaw))
            }
            let params = try OpenClawFrame.connectParams(credentials: credentials, nonce: nonce, challengeTs: ts, appVersion: appVersion)
            return try await withTaskCancellationHandler {
                try await task.send(.string(OpenClawFrame.encodeRequest(id: "pair", method: "connect", params: params)))
                while true {
                    guard case .response("pair", let ok, let payload, let error) = OpenClawFrame.decode(try await task.receive()) else { continue }
                    guard ok else { return .refused(HQMacRefusal(error)) }
                    guard let hello = payload, OpenClawConnection.validateHelloOK(hello) == nil,
                          let phone = phone(in: hello, for: credentials) else { return .failed(HQMacDialError(failure: .notOpenClaw)) }
                    return .hello(OpenClawHandshakeResult(
                        serverVersion: hello["server"]?["version"]?.string ?? "", connId: "", deviceToken: OpenClawFrame.extractDeviceToken(from: hello),
                        methods: [], events: [], rawHello: hello), phone, route: won.route)
                }
            } onCancel: { task.cancel(with: .goingAway, reason: nil) }
        } catch {
            return .failed(HQMacDialError(failure: GatewayFailure.from(error)))
        }
    }

    /// The hello comes from HQ, and from the Mac this account was made with.
    static func phone(in hello: JSONValue, for credentials: OpenClawCredentials) -> HQPhoneInfo? {
        guard hello["server"]?["product"]?.string == HQMac.product, let phone = HQPhoneInfo(hello["phone"]),
              phone.macId == credentials.macId else { return nil }
        return phone
    }
}

/// Who to tell when a verified connection brings news of the Mac. The connection knows the account only by its key.
nonisolated enum HQMacNews {
    struct Item: Sendable { var key: String; var phone: HQPhoneInfo; var routes: [String] }
    static let all = Broadcast<Item>()
    static let renamed = Notification.Name("hq.mac.renamed")
}
