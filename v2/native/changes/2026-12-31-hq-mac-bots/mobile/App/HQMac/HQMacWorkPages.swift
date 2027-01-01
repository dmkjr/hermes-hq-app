// Tasks and Tiles of the Bots on the person's own Mac: when the app has their pages, and what those say there.

import SwiftUI

extension HQMacPages {
    /// More's rows for these are the usual ones, not those made for OpenClaw.
    static func shares(_ page: String) -> Bool {
        page == "tasks" && on && HQMacWork.tasks.on(MorePages.context?.client)
    }

    static func installTasks() {
        HQMacStart.made = { account, task, bot, chat in
            let made = TodoChat(profile: bot, sessionId: chat)
            TaskChatLinks.remember(made, task: task, account: account, unsaved: true)
            guard let store = TasksHub.current, store.account.id == account.id else { return }   // else its page saves it
            TaskChatLinks.save(made, task: task, store: store, account: account)
        }
    }

    /// This Mac's HQ said what it can, or its account is on screen again.
    static func workReady(_ client: (any GatewayClient)? = MorePages.context?.client) {
        guard let client, client.account.isHQ, MorePages.context?.client === client else { return }
        if HQMacWork.note(client) { PagesTabs.moreRowsChanged() }
        guard HQMacWork.tasks.on(client), !TasksHub.isOff(client.account), let store = TasksHub.current else { return }
        store.prepare()
        Task { if !store.loading { await store.refresh() } }
    }
}

/// Settings › the Mac: Tasks on or off, for its Bots and every device.
struct HQMacTasksSection: View {
    let client: OpenClawGatewayClient

    var body: some View {
        if HQMacWork.tasks.on(client), let tasks = TasksSwitchRow() {
            Section { tasks } footer: { HQSectionFooter {
                Text(hqText("Off hides Tasks, and your Bots stop adding tasks. Your list is kept for when you turn it back on."))
            } }
        }
    }
}
