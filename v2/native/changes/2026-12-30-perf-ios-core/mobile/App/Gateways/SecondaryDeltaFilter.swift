// Off-MainActor event coalescing and off-main disk cache preloading for pooled secondary gateways.
import Foundation
import Synchronization

nonisolated struct SecondaryGatewayCacheBundle: Sendable {
    var launch: LaunchStoreSnapshot
    var groups: GroupStore.Snapshot
    var photos: BotPhotoPreload
}

nonisolated enum SecondaryGatewayPerf {
    /// Filters high-frequency secondary `message.delta` frames off `@MainActor`:
    /// admits only the first delta per session until a phase-resetting event arrives,
    /// matching `AppModel.makeGatewayEventFilter()`.
    static func makeEventFilter() -> @Sendable (GatewayEvent) -> Bool {
        let nonDeltaTypes: Set<String> = [
            "sessions.changed",
            "message.start",
            "message.complete",
            "tool.start",
            "tool.complete",
            "error",
            "session.interrupt",
        ]
        let replyingSessions = Mutex<Set<String>>([])
        return { event in
            let type = event.type
            if type == "gateway.ready" {
                replyingSessions.withLock { $0.removeAll() }
                return false
            }
            let sid = event.sessionId
            if type == "message.delta" {
                return replyingSessions.withLock { set in
                    if set.count > 256 { set.removeAll() }
                    return set.insert(sid).inserted
                }
            }
            guard nonDeltaTypes.contains(type) else { return false }
            if !sid.isEmpty, type != "sessions.changed" {
                _ = replyingSessions.withLock { $0.remove(sid) }
            }
            return true
        }
    }

    @concurrent
    static func preloadCaches(account: GatewayAccount, directory: URL) async -> SecondaryGatewayCacheBundle {
        async let launch = LaunchStoreSnapshot.load(account: account, directory: directory)
        async let groups = GroupStore.preload(account: account, directory: directory)
        async let photos = BotPhotoStore.preload(cacheDirectory: directory, account: account)
        return await SecondaryGatewayCacheBundle(launch: launch, groups: groups, photos: photos)
    }
}
