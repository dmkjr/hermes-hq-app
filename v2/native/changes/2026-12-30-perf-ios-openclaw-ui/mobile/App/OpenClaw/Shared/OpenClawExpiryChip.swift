// Adaptive finite TimelineSchedule & scene-aware wrapper for OpenClaw countdown badges (I-31 / OC-10).
// Replaces unconditional 1 Hz TimelineView(.periodic(from: .now, by: 1)) on pending approvals & questions:
// - 0 future ticks when paused (scenePhase != .active), when expiresAt == nil, or once expired.
// - 60s cadence while > 60s remain, landing cleanly at the 60s mark.
// - 1s cadence only for the final 60s, stopping immediately at expiry.

import SwiftUI

nonisolated struct OpenClawExpirySchedule: TimelineSchedule, Sendable {
    let expiresAt: Date?
    let paused: Bool

    init(expiresAt: Date?, paused: Bool) {
        self.expiresAt = expiresAt
        self.paused = paused
    }

    init(expiresAtMs: Double?, paused: Bool) {
        if let ms = expiresAtMs, ms > 0 {
            self.expiresAt = Date(timeIntervalSince1970: ms / 1000.0)
        } else {
            self.expiresAt = nil
        }
        self.paused = paused
    }

    func entries(from startDate: Date, mode: Mode) -> Entries {
        Entries(startDate: startDate, expiresAt: expiresAt, paused: paused, lowFrequency: mode == .lowFrequency)
    }

    struct Entries: Sequence, IteratorProtocol, Sendable {
        private var nextDate: Date?
        private let expiresAt: Date?
        private let paused: Bool
        private let lowFrequency: Bool
        private var emittedInitial = false

        init(startDate: Date, expiresAt: Date?, paused: Bool, lowFrequency: Bool) {
            self.nextDate = startDate
            self.expiresAt = expiresAt
            self.paused = paused
            self.lowFrequency = lowFrequency
        }

        mutating func next() -> Date? {
            guard let current = nextDate else { return nil }
            if !emittedInitial {
                emittedInitial = true
                // When paused, no expiry, or already expired, emit the initial frame once and stop.
                guard !paused, let expiresAt, expiresAt > current else {
                    nextDate = nil
                    return current
                }
                nextDate = advance(from: current, toward: expiresAt)
                return current
            }
            guard !paused, let expiresAt else {
                nextDate = nil
                return nil
            }
            if current >= expiresAt {
                nextDate = nil
                return current
            }
            nextDate = advance(from: current, toward: expiresAt)
            return current
        }

        private func advance(from cursor: Date, toward expiry: Date) -> Date {
            let remaining = expiry.timeIntervalSince(cursor)
            if lowFrequency || remaining > 60.0 {
                // Step by 60s, clamping cleanly onto the 60s threshold (or expiry in low-frequency mode).
                let step = lowFrequency ? Swift.min(60.0, remaining) : Swift.max(1.0, Swift.min(60.0, remaining - 60.0))
                return cursor.addingTimeInterval(step)
            }
            let step = Swift.max(0.25, Swift.min(1.0, remaining))
            return cursor.addingTimeInterval(step)
        }
    }
}

struct OpenClawExpiryTimelineView<Content: View>: View {
    let expiresAtMs: Double?
    @ViewBuilder let content: (Date) -> Content
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        TimelineView(OpenClawExpirySchedule(expiresAtMs: expiresAtMs, paused: scenePhase != .active)) { context in
            content(context.date)
        }
    }
}
