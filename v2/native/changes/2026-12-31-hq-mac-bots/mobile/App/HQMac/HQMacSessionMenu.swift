// The menu of a chat with a Bot on the person's Mac, in the Sessions list. It offers what the Mac answers, and no more.

import UIKit

@MainActor enum HQMacProjectWords {
    /// Elsewhere a project is a saved name for a folder that stays. On the Mac nothing stays but its chats.
    static var remove: String { MorePages.context?.account.isHQ == true ? hqText("Delete Project…") : "Remove Saved Project…" }
}

extension SessionsOrganizer {
    /// The Mac refuses to rename, start over or delete a chat of a Bot this device may only look at, and any chat's
    /// while it takes no changes.
    func hqReadsOnly(_ session: SessionSummary) -> Bool {
        hqClosed || (store?.client as? OpenClawGatewayClient)?.desk.isReadOnly(session.profile) == true
    }
    var hqClosed: Bool { store?.hqClosed == true }

    /// Says why nothing new can be made now.
    func hqRefusesChanges() -> Bool {
        guard hqClosed else { return false }
        FailureAlert.present(title: hqText("You can only read here"), reason: hqText("HQ on your Mac doesn’t take changes right now."), detail: nil,
                             from: presenter)
        return true
    }

    /// Says that HQ on the Mac has to be updated first. False: it can do this, or has not said yet what it can do.
    func hqTooOld(_ method: String, _ title: String) -> Bool {
        guard let store, !store.hqMay(method) else { return false }
        FailureAlert.present(title: hqText(title), reason: HQMacOlder.words, detail: nil, from: presenter)
        return true
    }

    /// The menu of a Hermes chat, with Start Over, and without what the Mac has no answer for. `row`: see `menuNodes`.
    func hqMenu(_ session: SessionSummary, row: String? = nil) -> [BotMenuNode] {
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
        var main = [BotChatsUnder.shortcutNode(session, services: services)].compactMap { $0 }
        if !looks {
            main += [.action("Rename…", "pencil") { [weak self] in self?.rename(session) }, again]
            if store?.hqCanBranch == true {
                main.append(.action("Branch in New Chat", "arrow.triangle.branch") { [weak self] in self?.branch(session) })
            }
            if let new = newChatNode(for: session) { main.append(new) }
        }
        main.append(FavoritesPinAction.sessionNode(session, from: presenter))
        // A scheduled run belongs to its schedule, not to a project.
        if store?.hqHasProjects == true, !hqClosed, session.source != "cron" {
            main.append(BotMenuNode(title: "Move to Project", image: "folder", kind: .submenu(moveNodes(for: session))))
        }
        main.append(BotMenuNode(title: "More", image: "ellipsis.circle", kind: .submenu(hqMore(session))))
        let item = row ?? SessionListPipeline.key(session)
        let order: [BotMenuNode] = host?.chatMoves(item).map { moves in [
            .action("Move Up", "arrow.up", disabled: !moves.up) { [weak self] in self?.host?.moveChat(item, by: -1) },
            .action("Move Down", "arrow.down", disabled: !moves.down) { [weak self] in self?.host?.moveChat(item, by: 1) },
        ] } ?? []
        let words = archiveWords(session)
        let archive = BotMenuNode(title: "", kind: .inline([.action(words.menu, words.symbol) { [weak self] in self?.archive(session) }]))
        let delete = BotMenuNode(title: "", destructive: true, kind: .inline([
            .action("Delete Chat", "trash", destructive: true) { [weak self] in self?.deleteChat(session) },
        ]))
        return [BotMenuNode(title: "", kind: .tiles((hqClosed ? [] : [pin]) + [read, share])), BotMenuNode(title: "", kind: .inline(main))]
            + (order.isEmpty ? [] : [BotMenuNode(title: "", kind: .inline(order))]) + (hqClosed ? [] : [archive]) + (looks ? [] : [delete])
    }

    private func hqMore(_ session: SessionSummary) -> [BotMenuNode] {
        [
            BotMenuNode(title: "", kind: .inline(colorNodes(for: session))),
            .action(Self.exportTitle, "square.and.arrow.down") { [weak self] in self?.exportJSON(session) },
            .action("Copy Chat ID", "doc.on.doc") { [weak self] in self?.copyID(session) },
        ]
    }

    // MARK: Projects

    /// Move to Project › with the way out of a project. Nil: not a chat of a Bot on this Mac.
    func hqMoveNodes(for session: SessionSummary, _ projects: [BotMenuNode], _ new: BotMenuNode) -> [BotMenuNode]? {
        guard let store, store.account.isHQ else { return nil }
        let out: [BotMenuNode] = store.project(of: session) == nil ? [] : [
            .action(hqText("Other chats"), "tray") { [weak self] in self?.move(session, to: HQMacProjects.none) },
        ]
        let last = out + (store.hqMakesProjects ? [new] : [])
        return projects + (last.isEmpty ? [] : [BotMenuNode(title: "", kind: .inline(last))])
    }

    func hqDeleteProject(key: String, title: String, from host: UIViewController) {
        guard !hqTooOld("projects.delete", hqText("Couldn’t Delete Project")) else { return }
        TextPrompt.confirm(title: String(format: hqText("Delete “%@”?"), title), message: hqText("Its chats stay, under Other chats."),
                           action: hqText("Delete Project"), from: host) { [weak self] in
            self?.run(hqText("Couldn’t Delete Project"), {
                guard let store = self?.store else { throw CancellationError() }
                try await store.deleteProject(key: key)
                Haptics.play(.success)
                store.loadProjects(force: true)
            })
        }
    }

    /// A project is every Bot's, so none is asked for.
    var hqAnyBot: String? { services.account?.isHQ == true ? (services.bots.first { $0.id == "default" } ?? services.bots.first)?.id : nil }

    // MARK: New Chat

    /// The Mac refuses a new chat with a Bot this device may only look at.
    func hqCanStart(_ bot: String) -> Bool { !hqClosed && (store?.client as? OpenClawGatewayClient)?.desk.isReadOnly(bot) != true }

    func hqStartable(_ bots: [Bot]) -> [Bot] { services.account?.isHQ == true ? bots.filter { hqCanStart($0.id) } : bots }

    /// New Chat with nobody to start it with says why.
    func hqRefusesCompose(_ profile: String?) -> Bool {
        if hqRefusesChanges() { return true }
        guard services.account?.isHQ == true, !services.bots.isEmpty else { return false }
        if let profile { guard !hqCanStart(profile) else { return false } } else if services.bots.contains(where: { hqCanStart($0.id) }) { return false }
        FailureAlert.present(title: hqText("You can only read here"), reason: hqText("Start new chats with this Bot on your Mac."), detail: nil,
                             from: presenter)
        return true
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

extension HQMacDesk {
    /// This device may only look at that Bot, so it starts no chat with it.
    @MainActor static func onlyReads(_ bot: String, in services: any AppServices) -> Bool {
        guard services.account?.isHQ == true, let client = (services as? any PagesServices)?.gateway as? OpenClawGatewayClient else { return false }
        return client.desk.isReadOnly(bot)
    }
}

extension SessionsViewController {
    /// Two panes: a chat opened from another tab stays beside this list. A new empty one in its place took away the
    /// chat the person was in, and going back to that tab did not bring it back.
    func hqKeepsChat(beside split: RootSplitController) -> Bool {
        store?.account.isHQ == true && split.detail.viewControllers.first is ChatViewController
    }

    /// The project on show was deleted, here or on another device: the list of projects comes back by itself, and this says why.
    func hqNoteGone(project was: String?, page now: String?) {
        guard let was, now == nil, HQMacProjects.isMade(was), let store, store.view.pills == .projects, !searching,
              store.view.projectFilter == [was], !store.projectEntries().contains(where: { $0.key == was }) else { return }
        HQToast.show(HQMacProjects.goneWords, in: self)
        Task { [weak self] in self?.pickProject(nil) }
    }
}
