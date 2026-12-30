import Foundation

/// Event-driven connection waiter replacing 500 ms spin loops in `PushSetupOffer` and `PluginUpdates`.
/// Listens for `gateway.ready` events on `client` and suspends cleanly with `PowerPolls` tolerance
/// instead of waking the CPU every 500 ms for up to 24 hours.
@MainActor enum ConnectionWatch {
    /// Sleeps up to `seconds`, waking early if `client` emits `gateway.ready` or the task is cancelled.
    /// Zero 500 ms spin wakeups; pauses when the app is occluded.
    static func wait(seconds: TimeInterval, client: (any GatewayClient)?) async {
        guard seconds > 0, !Task.isCancelled else { return }
        guard let client else {
            await PowerPolls.wait(.seconds(seconds), floor: .zero)
            return
        }
        let signal = WakeSignal()
        let stream = client.events(matching: ["gateway.ready"])
        let listener = Task { @MainActor in
            for await _ in stream {
                signal.signal()
                return
            }
        }
        let timer = Task { @MainActor in
            await PowerPolls.wait(.seconds(seconds), floor: .zero)
            signal.signal()
        }
        defer {
            listener.cancel()
            timer.cancel()
        }
        await withTaskCancellationHandler {
            await signal.wait()
        } onCancel: {
            Task { @MainActor in signal.signal() }
        }
    }

    /// Waits until `isReady()` becomes true or `timeout` elapses, waking on `gateway.ready` events
    /// and a coarse safety fallback (5 s while visible, suspended while occluded).
    static func waitUntilReady(
        client: (any GatewayClient)?,
        timeout: Duration,
        isReady: @escaping @MainActor () -> Bool
    ) async -> Bool {
        if isReady() { return true }
        let deadline = ContinuousClock.now + timeout
        while !Task.isCancelled {
            if isReady() { return true }
            let remaining = deadline - ContinuousClock.now
            if remaining <= .zero { return false }
            let remainingSec = Double(remaining.components.seconds) + Double(remaining.components.attoseconds) / 1e18
            let step = min(5.0, max(0.25, remainingSec))
            await wait(seconds: step, client: client)
        }
        return false
    }

    @MainActor private final class WakeSignal {
        private var continuation: CheckedContinuation<Void, Never>?
        private var done = false

        func wait() async {
            if done { return }
            await withCheckedContinuation { continuation = $0 }
        }

        func signal() {
            guard !done else { return }
            done = true
            continuation?.resume()
            continuation = nil
        }
    }
}
