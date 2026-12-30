import Foundation
import Testing
@testable import HermesHQNative

/// A turn that ended while the app was away is told again after the reconnect. The push add-on alerted it by then.
@Suite("What ended while away isn't alerted a second time", .serialized)
@MainActor
struct ReconnectReplayAlertTests {
    private func told(replayed: Bool, delivers: Bool, secondary: Bool) -> [String] {
        let hub = NotificationHub(), owner = "fixture-replay-owner"
        hub.accountIdForOwner = { $0 == owner ? "fixture-replay-account" : nil }
        hub.remoteDelivers = { _, _ in delivers }
        hub.botMutes = { [:] }
        hub.foreground = { true }
        var told: [String] = []
        hub.socketAlert = { kind, _, _, _ in told.append(kind) }
        let entry = NotificationHub.Entry(who: NotificationWho(), stored: "20261003_101500_ab12cd", profile: "otto",
                                          badge: "20261003_101500_ab12cd", accountId: "fixture-replay-account", owner: owner)
        if secondary {
            hub.observeSecondaryTurnEnd(accountId: "fixture-replay-account", runtime: "runtime", seq: 1, failed: true,
                                        text: "Usage limit reached", entry: entry, replayed: replayed)
        } else {
            hub.observeTurnEnd(runtime: "runtime", seq: 1, failed: true, text: "Usage limit reached", entry: entry, replayed: replayed)
        }
        return told
    }

    @Test func theAddOnHasToldAFailureFromWhileAway() {
        for secondary in [false, true] {
            #expect(told(replayed: true, delivers: true, secondary: secondary).isEmpty)
            #expect(told(replayed: true, delivers: false, secondary: secondary) == ["turnError"], "nobody else told it")
            #expect(told(replayed: false, delivers: true, secondary: secondary) == ["turnError"], "live, with its reason, as before")
        }
    }
}
