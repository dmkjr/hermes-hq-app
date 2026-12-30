// [tasks] The add-on's silent "tasks" push (hermes-hq-push 0.9.110+): the shared list changed on another device, or a bot
// changed it. The list is read and this device's due reminders are set again without the app being opened, so a task made
// on one device rings on all of them. iOS may hold a silent push back (Low Power Mode, an app swiped away), so opening
// the app still reads the list as before.

import Foundation

@MainActor
enum TaskPushWake {
    /// True when the list was read.
    static func woke(owner: String?) async -> Bool {
        guard let owner else { return false }
        if let store = TasksHub.current {
            guard NotificationHub.shared.ownerForAccountId?(store.account.id) == owner,
                  !store.needsAddOn, !TasksHub.isOff(store.account) else { return false }
            await store.refresh()
            await TaskReminders.settled()
            return store.error == nil
        }
        // iOS started the app in the background: nothing is on screen and no list is made yet. Only the gateway in use
        // rings here, as when the app is open.
        let accounts = AccountStore()
        guard (try? await accounts.reloadOffMain()) != nil, let account = accounts.current, let stored = accounts.storedCurrent,
              stored.hasSession, PushPolicy.owner(url: stored.url, username: stored.username) == owner,
              !TasksHub.isOff(account) else { return false }
        let answer = await AccountREST.call(stored, method: "GET", path: TasksAPI.base, body: nil)
        guard let tasks = await Self.decodeList(status: answer.status, data: answer.data) else { return false }
        // The app may have been opened while the list was read: its own list sets the reminders then.
        guard TasksHub.current == nil else { return true }
        TaskReminders.sync(tasks, account: TileWidgetIndex.key(account.id), owner: owner, accountId: account.id)
        await TaskReminders.settled()
        return true
    }

    /// Off-main decode wrapper for background task wakeups.
    @concurrent
    nonisolated static func decodeList(status: Int, data: Data?) async -> [TodoTask]? {
        list(status: status, data: data)
    }

    /// The tasks in an answer; nil leaves the reminders as they are (no answer, an add-on without Tasks, Tasks off).
    nonisolated static func list(status: Int, data: Data?) -> [TodoTask]? {
        guard status == 200, let data, let answer = try? JSONDecoder().decode(TodoListAnswer.self, from: data),
              answer.settings?.enabled != false else { return nil }
        return answer.tasks
    }
}
