// Talk with a Bot on the person's own Mac. This device writes down what is said and reads the reply out: the Mac gets
// the words as an ordinary message. An approval is never given by voice (`openVoiceCard` sends the person to the chat).

import Foundation

extension LiveChatSession {
    /// Said over a running reply: that reply stops first. The message keeps its own place like a typed one.
    func hqSendSpoken(_ text: String) {
        interruptForVoice()
        hqSend(text, display: nil, attachments: [])
    }

    /// A Bot on the Mac waits for a yes in this chat: the voice says so, and only a tap there answers it.
    var hqVoiceCard: VoiceQuestion? {
        guard account.isHQ, let desk = (client as? OpenClawGatewayClient)?.desk, !desk.isReadOnly(profile) else { return nil }
        let chats = Set([readSessionId, storedSessionId, runtimeSessionId].compactMap { $0 })
        return chats.flatMap { desk.approvals(session: $0) }.filter { $0.isOpen() }.min { ($0.created, $0.id) < ($1.created, $1.id) }
            .map { SpokenApproval.inChat("mac|\($0.id)") }
    }
}
