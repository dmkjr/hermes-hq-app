// Finds the Mac among its saved addresses. The first one to answer with the challenge, under the pinned certificate,
// is it; the rest are dropped. Nothing about this phone is sent before that.

import Foundation

nonisolated struct HQMacDialError: Error, Sendable, Equatable {
    var failure: GatewayFailure
    /// iOS keeps this app off the local network (iPhone Settings, Privacy & Security).
    var localNetworkOff = false
}

nonisolated enum HQMacDialer {
    struct Timing: Sendable {
        /// The next address joins in after this long, or at once when one fails.
        var stagger: Duration = .milliseconds(400)
        var perRoute: Duration = .seconds(8)
        static let standard = Timing()
    }
    /// The Mac takes three sockets at a time from a phone that has not signed in yet.
    static let atOnce = 3

    struct Won: Sendable {
        var task: URLSessionWebSocketTask
        var route: String
        var challenge: JSONValue
    }

    private enum Step: Sendable { case won(Won), failed(HQMacDialError), next }

    static func dial(_ saved: [String], transport: HTTPTransport, maximumMessageSize: Int = 64 << 20, timing: Timing = .standard,
                     interfaces: [GatewayAddress.Interface] = GatewayAddress.systemInterfaces()) async throws(HQMacDialError) -> Won {
        var waiting = HQMacRoute.usable(saved, interfaces: interfaces)
        guard !waiting.isEmpty else { throw HQMacDialError(failure: saved.isEmpty ? .invalidURL : .tailscaleOff) }
        let answer: Result<Won, HQMacDialError> = await withChildTasks(of: Step.self) { group in
            var running = 0
            var failures: [HQMacDialError] = []
            func start() {
                let route = waiting.removeFirst()
                running += 1
                group.addTask { await attempt(route, transport: transport, maximumMessageSize: maximumMessageSize, limit: timing.perRoute) }
            }
            func wait() { group.addTask { try? await Task.sleep(for: timing.stagger); return .next } }
            start()
            wait()
            while let step = await group.next() {
                switch step {
                case .won(let won):
                    group.cancelAll()
                    // A second one may have answered in the same moment.
                    while let late = await group.next() { if case .won(let extra) = late { extra.task.cancel(with: .goingAway, reason: nil) } }
                    if Task.isCancelled { won.task.cancel(with: .goingAway, reason: nil); return .failure(.init(failure: .connectionChanged)) }
                    return .success(won)
                case .failed(let failure):
                    running -= 1
                    failures.append(failure)
                    if !waiting.isEmpty, !Task.isCancelled { start() }
                case .next:
                    if !waiting.isEmpty, !Task.isCancelled {
                        if running < atOnce { start() }
                        if !waiting.isEmpty { wait() }
                    }
                }
                if running == 0, waiting.isEmpty || Task.isCancelled { group.cancelAll(); break }
            }
            return .failure(worst(failures))
        }
        return try answer.get()
    }

    /// Somebody else's computer can sit at a home number while the person is away: only when every address showed
    /// another certificate is that the reason.
    private static func worst(_ all: [HQMacDialError]) -> HQMacDialError {
        if let blocked = all.first(where: \.localNetworkOff) { return blocked }
        if !all.isEmpty, all.allSatisfy({ $0.failure == .tls }) { return all[0] }
        if let offline = all.first(where: { $0.failure == .offline }) { return offline }
        return all.first { $0.failure != .tls } ?? HQMacDialError(failure: .unreachable)
    }

    private static func attempt(_ route: HQMacRoute, transport: HTTPTransport, maximumMessageSize: Int, limit: Duration) async -> Step {
        let task: URLSessionWebSocketTask
        do { task = try transport.webSocketTask(with: URLRequest(url: route.url, timeoutInterval: 15)) } catch {
            return .failed(HQMacDialError(failure: GatewayFailure.from(error)))
        }
        task.maximumMessageSize = maximumMessageSize
        let late = Locked(false)
        let timer = Task {
            try? await Task.sleep(for: limit)
            guard !Task.isCancelled else { return }
            late.set(true)
            task.cancel(with: .goingAway, reason: nil)
        }
        defer { timer.cancel() }
        do {
            let message = try await withTaskCancellationHandler {
                task.resume()
                return try await task.receive()
            } onCancel: { task.cancel(with: .goingAway, reason: nil) }
            guard !Task.isCancelled, case .event("connect.challenge", let challenge, _) = OpenClawFrame.decode(message) else {
                task.cancel(with: .goingAway, reason: nil)
                return .failed(HQMacDialError(failure: .notOpenClaw))
            }
            return .won(Won(task: task, route: route.text, challenge: challenge))
        } catch {
            if transport.takePinRejected(for: task) { return .failed(HQMacDialError(failure: .tls)) }
            if late.value { return .failed(HQMacDialError(failure: .timeout)) }
            return .failed(HQMacDialError(failure: GatewayFailure.from(error), localNetworkOff: localNetworkOff(error)))
        }
    }

    /// iOS names the reason only inside the error's network path.
    static func localNetworkOff(_ error: any Error) -> Bool {
        let error = error as NSError
        return error.domain == NSURLErrorDomain
            && String(describing: error.userInfo["_NSURLErrorNWPathKey"] ?? "").localizedCaseInsensitiveContains("local network prohibited")
    }
}

extension OpenClawFrame {
    nonisolated static func decode(_ message: URLSessionWebSocketTask.Message) -> OpenClawInboundFrame {
        switch message {
        case .string(let text): decode(text)
        case .data(let data): decode(data)
        @unknown default: .unknown
        }
    }

    /// The Mac wants its own time back to the millisecond, whatever this phone's clock says. The one-use nonce keeps an
    /// old signature from being used again.
    nonisolated static func challengeTimestamp(_ value: JSONValue?, for credentials: OpenClawCredentials) -> ChallengeTimestampDecision {
        guard credentials.isHQ else { return evaluateChallengeTimestamp(value) }
        guard let ts = safeChallengeTimestampMs(from: value) else { return .reject(reason: "invalid connect challenge timestamp") }
        return .accept(ts)
    }
}
