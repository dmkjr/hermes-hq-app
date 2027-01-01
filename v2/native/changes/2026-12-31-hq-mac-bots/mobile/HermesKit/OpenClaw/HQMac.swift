// The mark of an account whose Bots run in HQ on the person's own Mac. Everything made for them asks one of these.

import Foundation
import os

nonisolated enum HQMac {
    static let product = "hq"
    static let cap = "hq-bots-1"
}

/// Whether links and photos in a reply may load by themselves. A Bot that runs in HQ on the Mac reads mail and files
/// there, and an address it writes could carry some of that away. So there only a tap opens one, as in the Mac app.
nonisolated enum WebReads {
    private static let kept = OSAllocatedUnfairLock(initialState: true)
    /// A test's own answer, so that tests beside it keep theirs.
    @TaskLocal static var asked: Bool?
    static var byThemselves: Bool {
        get { asked ?? kept.withLock { $0 } }
        set { kept.withLock { $0 = newValue } }
    }
}

extension GatewayCapabilities {
    /// What the Mac answers a phone: no pages, settings, skills or Talk.
    nonisolated static let hqMac: Self = [.profiles, .sessions, .chat, .execApprovals, .inlineAttachments, .cronJobs]
}

extension OpenClawCredentials {
    nonisolated var isHQ: Bool { product == HQMac.product }
}

extension StoredAccount {
    nonisolated var isHQ: Bool { username.hasPrefix(HQMac.product + ":") }
    /// The account name of a Mac: never "openclaw", so an older HQ keeps its hands off it.
    nonisolated static func hqUsername(macId: String) -> String { HQMac.product + ":" + macId }
}

extension GatewayAccount {
    /// `id` is `<url>|<username>`, and an address holds no `|`.
    nonisolated var isHQ: Bool {
        kind == .openclaw && id.split(separator: "|", maxSplits: 1).last?.hasPrefix(HQMac.product + ":") == true
    }
}
