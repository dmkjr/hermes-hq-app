// The own chat of a task or a tile, with a Bot on the person's own Mac. It is in no list, and the task or the tile
// opens it. The first message makes it, also when the Mac is away until later.

import Foundation

nonisolated struct HQMacStart: Codable, Hashable, Sendable {
    var title: String?
    var hidden = false
    /// The task that keeps the chat.
    var task: String?

    /// Nil for an ordinary chat.
    init?(_ extra: [String: JSONValue], account: GatewayAccount) {
        guard account.isHQ, extra["hidden"]?.bool == true else { return nil }
        title = extra["title"]?.nonEmptyString
        hidden = true
    }

    var params: [String: JSONValue] {
        var params: [String: JSONValue] = hidden ? ["hidden": true] : [:]
        if let title { params["title"] = .string(title) }
        return params
    }

    /// A first message for this chat that still waits for the Mac. The page opened again goes on with it.
    @MainActor static func waiting(_ extra: [String: JSONValue], profile: String, account: GatewayAccount) -> HQMacSend? {
        guard let start = HQMacStart(extra, account: account), let title = start.title else { return nil }
        return HQMacOutbox.shared.first(account.id) { $0.chat == nil && $0.profile == profile && $0.start?.title == title }
    }

    /// Told when the Mac made a task's chat while its page was closed: account, task, Bot, chat.
    @MainActor static var made: ((GatewayAccount, String, String, String) -> Void)?
}

extension LiveChatSession {
    /// This new chat belongs to a task.
    func hqStarts(task: String) {
        guard account.isHQ, storedSessionId == nil else { return }
        hq.start?.task = task
        hqAdopt()
    }
}
