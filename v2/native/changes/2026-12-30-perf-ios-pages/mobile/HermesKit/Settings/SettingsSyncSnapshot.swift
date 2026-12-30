import Foundation
import Synchronization

/// Tracks known per-account / per-profile synced `UserDefaults` keys so `SettingsSync` can read
/// the explicit synced key set without ever calling `UserDefaults.dictionaryRepresentation()`.
nonisolated enum SettingsSyncKeyRegistry {
    private static let state = Mutex<Set<String>>([])

    static func note(_ localKey: String) {
        guard !localKey.isEmpty else { return }
        state.withLock { _ = $0.insert(localKey) }
    }

    static func snapshot() -> Set<String> {
        state.withLock { $0 }
    }

    /// The deterministic account-scoped keys that depend only on `accountId`.
    static func deterministicAccountKeys(accountId: String) -> [String] {
        guard !accountId.isEmpty else { return [] }
        return [
            "hq.favorite-commands|\(accountId)",
            "hermes.desktop.favorite-models|\(accountId)",
            "hermes.desktop.model-presets|\(accountId)",
            "dispatch.chat.recentModels|\(accountId)",
            "hq.models.folded-providers|\(accountId)",
            "pages.kanbanTab.override.\(accountId)",
            "hq.tileModels.default|\(accountId)",
            "hq.tileModels.fallback|\(accountId)",
            "hq.tileModels.overrides|\(accountId)",
            "hq.tileModels.applied|\(accountId)",
        ]
    }

    /// Per-profile account keys for a given profile name.
    static func profileKeys(accountId: String, profile: String) -> [String] {
        guard !accountId.isEmpty else { return [] }
        let clean = profile.isEmpty ? "default" : profile
        return [
            "hqn.defaultProjectFolder.\(accountId).\(clean)",
            "pages.filesRoot.\(accountId).\(clean)",
            "hqn.botMessageColour.\(accountId).\(clean)",
        ]
    }
}
