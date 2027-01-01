// Tasks and Tiles of the Bots on the person's own Mac. An HQ there from before them says nothing of them, and then the
// app has neither. What a Mac offered is remembered, so a tab for them stays while that Mac is away.

import Foundation

nonisolated enum HQMacWork: String, CaseIterable, Sendable {
    case tasks, tiles

    /// All of these, or the page would be half there.
    var methods: [String] {
        switch self {
        case .tasks: ["tasks.list", "tasks.create", "tasks.update", "tasks.delete"]
        case .tiles: ["hq.sync.get", "hq.sync.save", "hq.tiles.read"]
        }
    }

    static func key(_ account: String) -> String { "hq.mac.work.\(account)" }

    /// Whether an account has this page: Hermes always, OpenClaw never, a Mac when its HQ does.
    func on(_ client: (any GatewayClient)?, account: GatewayAccount? = nil) -> Bool {
        guard let account = account ?? client?.account else { return false }
        guard account.isHQ else { return !account.isOpenClaw }
        if let mac = client as? OpenClawGatewayClient, mac.openClawHandshake.isPopulated { return methods.allSatisfy(mac.hqCan) }
        return (UserDefaults.standard.stringArray(forKey: Self.key(account.id)) ?? []).contains(rawValue)
    }

    /// The Mac said what it can. True when that is not what was known of it.
    static func note(_ client: (any GatewayClient)?) -> Bool {
        guard let mac = client as? OpenClawGatewayClient, mac.account.isHQ, mac.openClawHandshake.isPopulated else { return false }
        let key = key(mac.account.id), now = allCases.filter { $0.methods.allSatisfy(mac.hqCan) }.map(\.rawValue)
        guard now != UserDefaults.standard.stringArray(forKey: key) ?? [] else { return false }
        UserDefaults.standard.set(now.isEmpty ? nil : now, forKey: key)
        NotificationCenter.default.post(name: changed, object: mac.account.id)
        return true
    }

    /// A Mac now has something it did not have, or the other way round (object: its account).
    static let changed = Notification.Name("hq.mac.work.changed")

    static func forget(_ account: String) {
        for key in [key(account), HQMacTasks.listsKey(account)] { UserDefaults.standard.removeObject(forKey: key) }
    }
}
