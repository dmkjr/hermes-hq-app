// A permission of one Bot on the paired Mac. Older Macs don't advertise the opt-in.
import SwiftUI

extension HQMacBotEditorModel {
    var offersAutoApproval: Bool { mac.offers("hq.bot.approvals") }

    var canChangeAutoApproval: Bool {
        state == .ready && !saving && !stale && !barred && mac.changes("hq.bot.approvals")
            && (autoApprove || choices.contains(.full))
    }

    func approvalSwitch(confirm: @escaping () -> Void) -> Binding<Bool> {
        Binding(get: { self.autoApprove }, set: { on in
            guard self.canChangeAutoApproval else { return }
            if on { confirm() } else { self.setAutoApproval(false) }
        })
    }

    var approvalWarning: String {
        let impact = hqText("With Full access and auto-approval, this Bot can run commands, delete files, change skills, send messages and make purchases in connected apps without asking, even during scheduled work.")
        if mac.hasFull { return impact }
        return impact + "\n\n" + HQMacWords.fill("This %@ will be allowed to use such Bots.", DeviceWord.name)
            + " " + hqText("Allow Full access in Settings → Phones on your Mac.")
    }
}

struct HQMacBotApprovalRow: View {
    let model: HQMacBotEditorModel
    @State private var confirming = false

    var body: some View {
        SwitchRow(title: hqText("Auto-approve all requests"),
                  subtitle: model.loaded?.autoApprove == true && model.access == .full
                      ? hqText("Turning this off keeps Full access. Choose Ask first to review file changes and commands.")
                      : hqText("Requires Full access. Applies to all chats and scheduled work for this Bot."),
                  isOn: model.approvalSwitch { confirming = true }, disabled: !model.canChangeAutoApproval)
            .accessibilityIdentifier("hq-bot.auto-approve")
            .alert(HQMacWords.fill("Auto-approve all requests for %@?", model.cleanName.isEmpty ? hqText("this Bot") : model.cleanName),
                   isPresented: $confirming) {
                Button(hqText("Turn On"), role: .destructive) { model.setAutoApproval(true) }
                Button(hqText("Cancel"), role: .cancel) {}
            } message: {
                Text(model.approvalWarning)
            }
    }
}

extension HQMacBots {
    /// The proof for giving access alone cannot authorize automatic approvals. The Bot and revision must
    /// still match the confirmation, including for a Bot that already has Full access.
    nonisolated func approvalParams(_ change: HQMacBotChange, bot: HQMacBot?, proof: HQMacFullProof?) throws -> [String: JSONValue] {
        var params = change.params
        guard let on = change.autoApprove else { return params }
        guard changes("hq.bot.approvals"), bot?.barred != true, (change.access ?? bot?.access) == .full else {
            throw Self.unproven
        }
        if on {
            guard proof?.covers(.autoApprove(bot?.id, bot?.revision)) == true else { throw Self.unproven }
            params["confirmAutoApprove"] = true
        }
        params["autoApprove"] = .bool(on)
        return params
    }
}
