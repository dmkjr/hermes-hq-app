// Read and unread for the chats on the person's own Mac. The Mac keeps a mark, never when something was read, and a mark
// it did not take is no reason to call the whole list failed.

import Foundation

extension SessionStore {
    /// Nothing is written: this phone may only look, or HQ on the Mac changes nothing now. Dots go on this phone alone.
    var keepsReadsHere: Bool { readOnlyGateway || hqClosed || hqKeepsNoMarks }

    /// HQ on the Mac takes no changes now: nothing of its chats and projects is offered to change.
    var hqClosed: Bool { account.isHQ && (client as? OpenClawGatewayClient)?.desk.macReadOnly == true }

    /// The row goes back to what the Mac said last. Sent again later, a read could take away a newer mark.
    func hqMarkRefused(_ ticket: UnreadWriteTicket, _ error: any Error) {
        AppLog.note("sessions", "\(ticket.value ? "unread" : "read") of \(AppLog.tag(ticket.id)) not taken by the Mac")
        if ticket.value, ticket.prior != true {
            device.unread.markers[ticket.profile]?.removeAll { $0 == ticket.id }
            persistState()
        }
        // Somebody marked it anew: its next read has to name that mark.
        if (error as? RPCError)?.openClaw?.code == "CONFLICT" { Task { await refresh() } }
    }
}
