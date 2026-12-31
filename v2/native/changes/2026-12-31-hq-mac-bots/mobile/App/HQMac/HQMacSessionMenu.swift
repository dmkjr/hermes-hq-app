// The menu of a chat with a Bot on the person's Mac, in the Sessions list. It offers what the Mac answers, and no more.

import UIKit

extension SessionsOrganizer {
    /// The Mac refuses to rename, start over or delete a chat of a Bot this device may only look at.
    func hqReadsOnly(_ session: SessionSummary) -> Bool {
        (store?.client as? OpenClawGatewayClient)?.desk.isReadOnly(session.profile) == true
    }

    func hqMenu(_ session: SessionSummary) -> [BotMenuNode] {
        let read = BotMenuNode.action(session.unread ? "Mark Read" : "Mark Unread", session.unread ? "envelope.open" : "envelope.badge") { [weak self] in
            self?.toggleRead(session)
        }
        let share = BotMenuNode.action(MenuWords.share, "square.and.arrow.up") { [weak self] in self?.share(session) }
        let again = BotMenuNode.action("Start Over…", "arrow.counterclockwise") { [weak self] in self?.hqStartOver(session) }
        let looks = hqReadsOnly(session)
        // A Bot's own chat always stays.
        guard !session.isMainChat else {
            return [BotMenuNode(title: "", kind: .tiles([read, share]))] + (looks ? [] : [BotMenuNode(title: "", kind: .inline([again]))])
        }
        let pin = BotMenuNode.action(Self.pinned(session) ? "Unpin" : "Pin", Self.pinned(session) ? "pin.slash" : "pin") { [weak self] in self?.pin(session) }
        let words = archiveWords(session)
        let archive = BotMenuNode(title: "", kind: .inline([.action(words.menu, words.symbol) { [weak self] in self?.archive(session) }]))
        guard !looks else { return [BotMenuNode(title: "", kind: .tiles([pin, read, share])), archive] }
        return [
            BotMenuNode(title: "", kind: .tiles([pin, read, share])),
            BotMenuNode(title: "", kind: .inline([
                .action("Rename…", "pencil") { [weak self] in self?.rename(session) },
                again,
            ])),
            archive,
            BotMenuNode(title: "", destructive: true, kind: .inline([
                .action("Delete Chat", "trash", destructive: true) { [weak self] in self?.deleteChat(session) },
            ])),
        ]
    }

    private func hqStartOver(_ session: SessionSummary) {
        guard let host, let top = FailureAlert.topmost(host) else { return }
        let alert = UIAlertController(title: hqText("Start this chat over?"),
                                      message: hqText("Its messages are removed on your Mac too. This cannot be undone."), preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: hqText("Cancel"), style: .cancel))
        alert.addAction(UIAlertAction(title: hqText("Start Over"), style: .destructive) { [weak self] _ in
            guard let self else { return }
            run(hqText("Couldn’t Start Over"), {
                guard let client = self.store?.client else { throw MenusError.offline }
                _ = try await client.call("session.reset", .object(["session_id": .string(session.id)]), timeout: .seconds(15))
                self.services.refreshSessions()
            })
        })
        top.present(alert, animated: true)
    }
}
