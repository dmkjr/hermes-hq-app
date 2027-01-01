// [hq-mac] What the share sheet, Shortcuts and Ask Bot say while the current account is HQ on the person's own Mac.
// Opening HQ would change nothing there, so none of them asks for it.

import Foundation

nonisolated enum HQMacNotYet {
    static let words = "This isn’t available for Bots on your Mac yet."

    /// `StoredAccount.isHQ`, for the share extension, which has no HermesKit.
    static func covers(username: String) -> Bool { username.hasPrefix("hq:") }
}
