// The person's Mac may run an older HQ. What it can't do is not offered; where a tap can still meet it, these words come.

import Foundation

nonisolated enum HQMacOlder {
    static var words: String { hqText("Update HQ on your Mac to use this.") }

    /// How a Mac refuses a call, or a field of one, that it has never heard of. "On your phone" would send the person
    /// to the wrong device.
    static func words(for error: RPCError) -> String? {
        let said = error.message.replacingOccurrences(of: "'", with: "’")
        switch error.openClaw?.code {
        case "FORBIDDEN" where said == "This isn’t available on your phone.",
             "INVALID_REQUEST" where said == "This setting can’t be changed on your phone.": return words
        default: return nil
        }
    }
}

extension OpenClawGatewayClient {
    /// This Mac said what it can do, and `method` is not among it.
    nonisolated func hqLacks(_ method: String) -> Bool { account.isHQ && openClawHandshake.isPopulated && !hqCan(method) }
    /// This Mac keeps marks, a level of thinking and a look for a chat only since it says so.
    nonisolated var hqLacksLook: Bool { account.isHQ && openClawHandshake.isPopulated && !hqHas("session.look") }
}

extension SessionStore {
    private var hqMac: OpenClawGatewayClient? { client as? OpenClawGatewayClient }

    /// False only for a Mac whose HQ is too old for `method`. Before it has answered nothing is known, so nothing is ruled out.
    func hqMay(_ method: String) -> Bool { hqMac?.hqLacks(method) != true }

    /// New Project can be offered.
    var hqMakesProjects: Bool { hqHasProjects && hqMay("projects.create") }

    /// Read and unread stay on this phone: that Mac takes no marks from it.
    var hqKeepsNoMarks: Bool { hqMac?.hqLacksLook == true }
}

extension LiveChatSession {
    func hqMay(_ method: String) -> Bool { (client as? OpenClawGatewayClient)?.hqLacks(method) != true }
}
