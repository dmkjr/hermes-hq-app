// What a chat screen does differently for a Bot on the person's Mac: the request card, the words under a message that
// is not on the Mac yet, and Bots that can only be read here.

import UIKit

@MainActor
final class HQMacChatScreen {
    private weak var screen: ChatViewController?
    private weak var live: LiveChatSession?
    private let client: OpenClawGatewayClient
    private let unlock: HQMacUnlock
    let card = HQMacApprovalCard()
    private var watching: Task<Void, Never>?
    /// The request an answer is on its way for, and why the last answer to it did not count.
    private var busy: String?
    private var words: (id: String, text: String)?
    private var allowed: HQMacApprovalShown?
    private var readOnly: String?

    /// Nil for every other chat.
    init?(_ screen: ChatViewController, unlock: HQMacUnlock = .shared) {
        guard let live = screen.session as? LiveChatSession, live.account.isHQ,
              let client = live.client as? OpenClawGatewayClient else { return nil }
        (self.screen, self.live, self.client, self.unlock) = (screen, live, client, unlock)
        card.onTap = { [weak self] shown, tap in self?.tapped(shown, tap) }
        let changes = client.desk.changes()
        watching = Task { [weak self] in
            for await _ in changes { self?.sync() }
        }
    }

    deinit { watching?.cancel() }

    // MARK: Read only

    var viewOnlyReason: String? { client.desk.isReadOnly(live?.profile ?? "") ? hqText("Use this Bot on your Mac") : nil }

    // MARK: Requests

    private var open: [HQMacApproval] {
        guard let live, viewOnlyReason == nil else { return [] }
        let keys = Set([live.readSessionId, live.storedSessionId, live.runtimeSessionId].compactMap { $0 }.filter { !$0.isEmpty })
        return keys.flatMap { client.desk.approvals(session: $0) }.sorted { ($0.created, $0.id) < ($1.created, $1.id) }
    }

    func sync() {
        guard let screen, screen.macApprovalReady else { return }
        if readOnly != viewOnlyReason {
            readOnly = viewOnlyReason
            screen.hqReadOnlyChanged()
        }
        let open = open
        if let words, !open.contains(where: { $0.id == words.id }) { self.words = nil }
        let next = allowed ?? open.first.map { first in
            HQMacApprovalShown(approval: first, bot: screen.botName, count: open.count, busy: busy == first.id,
                               words: words?.id == first.id ? words?.text : nil)
        }
        if card.update(next) { screen.setMacApproval(next == nil ? nil : card) }
    }

    private func tapped(_ shown: HQMacApprovalShown, _ tap: HQMacApprovalCard.Tap) {
        switch tap {
        case .close:
            allowed = nil
            sync()
        case .stop:
            allowed = nil
            live?.stop()
            sync()
        case .answer(let answer):
            Task { await self.answer(shown.approval, answer) }
        }
    }

    private func answer(_ approval: HQMacApproval, _ answer: HQMacAnswer) async {
        guard busy == nil else { return }
        busy = approval.id
        words = nil
        sync()
        var proof: HQMacProof?
        if answer.allows {
            switch await unlock.prove(approval) {
            case .allowed(let made): proof = made
            case .refused: return finish()
            case .cannot(let why): return finish(why, for: approval)
            }
        }
        switch await client.hqAnswer(approval, answer, proof: proof) {
        case .done:
            Haptics.play(.success)
            finish()
        case .closed(let closed):
            if answer == .deny, closed.allowed {
                Haptics.play(.warning)
                allowed = HQMacApprovalShown(approval: approval, bot: screen?.botName ?? "", allowed: closed)
                finish()
            } else {
                finish()
                screen?.showNotice(closed.words)
            }
        case .failed(let why):
            Haptics.play(.error)
            finish(why, for: approval)
        }
    }

    private func finish(_ why: String? = nil, for approval: HQMacApproval? = nil) {
        busy = nil
        if let why, let approval {
            if open.contains(where: { $0.id == approval.id }) { words = (approval.id, why) } else { screen?.showNotice(why) }
            HQAnnounce.say(why)
        }
        sync()
    }

    // MARK: The words under a message

    /// True: this message is one of these, and the tap was answered here.
    func lineTapped(_ messageId: String, from row: UIView?) -> Bool {
        guard let live, let line = live.hqLine(messageId) else { return false }
        Haptics.play(.selection)
        switch line {
        case .refused(let reason):
            ask(hqText("Not sent"), hqText(reason), [again(hqText("Try Again"), messageId)], messageId, row)
        case .lost(let reason, _, let stray):
            let why = stray ? hqText("The chat you wrote this in was deleted, so it was not sent.") : hqText(reason)
            ask(hqText("Not sent"), why, live.hqChoices(messageId).map { choice in
                UIAlertAction(title: hqText(choice == .here ? "Send in This Chat" : "Send in Main Chat"), style: .default) { [weak self] _ in
                    self?.live?.hqSendOn(messageId, choice)
                    if choice == .main, live.storedSessionId != OpenClawTranslation.canonicalSessionKey(agentId: live.profile) {
                        self?.screen?.showNotice(hqText("It goes to the Bot’s main chat now."))
                    }
                }
            }, messageId, row)
        case .old:
            ask(hqText("Send this now?"), hqText("It waited for your Mac for more than an hour."), [again(hqText("Send"), messageId)], messageId, row)
        case .away:
            ask(hqText("Waiting for your Mac"), hqText("This goes out when HQ is open here and your Mac can be reached."), [], messageId, row)
        }
        return true
    }

    private func again(_ title: String, _ id: String) -> UIAlertAction {
        UIAlertAction(title: title, style: .default) { [weak self] _ in self?.live?.hqSendAgain(id) }
    }

    private func ask(_ title: String, _ message: String, _ choices: [UIAlertAction], _ id: String, _ row: UIView?) {
        guard let screen, screen.presentedViewController == nil else { return }
        let sheet = UIAlertController(title: title, message: message, preferredStyle: .actionSheet)
        choices.forEach(sheet.addAction)
        sheet.addAction(UIAlertAction(title: hqText("Remove"), style: .destructive) { [weak self] _ in self?.live?.hqRemove(id) })
        sheet.addAction(UIAlertAction(title: hqText("Cancel"), style: .cancel))
        let source: UIView = row ?? screen.view
        sheet.popoverPresentationController?.sourceView = source
        sheet.popoverPresentationController?.sourceRect = source.bounds
        screen.present(sheet, animated: true)
    }
}
