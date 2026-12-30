// Bounded concurrency gate and singleflight helper for OpenClaw Dashboards previews & widget ticket refresh (I-15 / IP-8).

import Foundation

@MainActor
final class OpenClawBoundedGate {
    let maxConcurrent: Int
    private var running = 0
    private var waiters: [(id: UUID, cont: CheckedContinuation<Bool, Never>)] = []

    init(maxConcurrent: Int) {
        self.maxConcurrent = max(1, maxConcurrent)
    }

    func acquire() async -> Bool {
        guard !Task.isCancelled else { return false }
        if running < maxConcurrent {
            running += 1
            return true
        }
        let waiterId = UUID()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { cont in
                waiters.append((waiterId, cont))
            }
        } onCancel: {
            Task { @MainActor in
                if let idx = self.waiters.firstIndex(where: { $0.id == waiterId }) {
                    self.waiters.remove(at: idx).cont.resume(returning: false)
                }
            }
        }
    }

    func release() {
        while !waiters.isEmpty {
            let next = waiters.removeFirst()
            next.cont.resume(returning: true)
            return
        }
        running = max(0, running - 1)
    }

    func cancelAllWaiters() {
        let pending = waiters
        waiters.removeAll()
        for w in pending {
            w.cont.resume(returning: false)
        }
    }
}
