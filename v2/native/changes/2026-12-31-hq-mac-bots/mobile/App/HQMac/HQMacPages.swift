// The pages an account on the person's own Mac has: its Bots, chats and schedules, and this app's own settings. The
// rest belongs to Hermes and OpenClaw, and the Mac answers none of it for a phone.

import SwiftUI

@MainActor enum HQMacPages {
    private static let rows: Set<String> = ["jobs", "sessions", "gateway", "hq2-guide", "build-notes", "discord-invite",
                                            PagesTabs.settingsRowID, PagesTabs.botsRowID]
    /// Pages behind an `openclaw:` id.
    private static let settings: Set<String> = ["openclaw:questions"]

    static func keeps(row id: String, for account: GatewayAccount?) -> Bool { account?.isHQ != true || rows.contains(id) }
    static func keeps(setting id: String, for account: GatewayAccount) -> Bool { !account.isHQ || settings.contains(id) }
}

/// Settings › the Mac: its name here and Sign Out are all there is to change.
struct HQMacConnectionSection: View {
    let name: String
    let signedOut: Bool
    let rename: () -> Void
    let signInAgain: () -> Void

    var body: some View {
        Section {
            if signedOut {
                Button(hqText("Show a new code"), action: signInAgain).accessibilityIdentifier("hq-mac.sign-in-again")
            }
            Button(action: rename) {
                LabeledContent {
                    Text(name).foregroundStyle(Color.hqLabel2)
                } label: { Text(hqText("Name")).foregroundStyle(Color.hqLabel) }
            }
            .accessibilityIdentifier("hq-mac.name")
        } header: { HQSectionLabel { Text(hqText("Connection")) } } footer: { HQSectionFooter {
            Text(HQMacWords.connection)
        } }
    }
}
