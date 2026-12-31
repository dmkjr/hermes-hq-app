// What HQ says about the person's own Mac. The Mac goes by its name.

import Foundation

nonisolated enum HQMacWords {
    static var updateHQ: String { fill("Update HQ on this %@.", DeviceWord.name) }
    static var updateToUse: String { hqText("Update HQ to use Bots from your Mac.") }
    static var asleep: String { hqText("It may be asleep, or HQ is closed.") }
    static var sameWiFi: String { hqText("Join the same Wi-Fi as your Mac.") }
    static var tailscaleOff: String { hqText("Turn on Tailscale, or join the same Wi-Fi as your Mac.") }
    static var localNetworkOff: String { hqText("HQ isn’t allowed to use your local network. Turn on Local Network for HQ in Settings.") }
    static var codeUsed: String { hqText("This code no longer works. Show a new one on your Mac.") }
    static var codeBad: String { hqText("HQ can’t use this code. Show a new one on your Mac.") }
    static var notHQ: String { hqText("That isn’t the code from HQ on your Mac.") }
    static var refused: String { fill("Your Mac didn’t allow this %@.", DeviceWord.name) }
    static var clash: String { hqText("Another computer answered. Show a new code on your Mac.") }
    static var tryLater: String { hqText("Too many tries. HQ tries again in a moment.") }

    static var notReady: String { hqText("Your Mac isn’t ready yet. Unlock it, and HQ tries again.") }
    static var tryingAgain: String { fill("Your Mac couldn’t check this %@. HQ tries again.", DeviceWord.name) }
    /// In place of “Offline”: it is the Mac that can't be reached. Short enough for the line under a chat's title.
    static let away = "Mac away"
    static var noAnswer: String { hqText("Your Mac didn’t answer in time. Try again in a moment.") }
    static var connectionLost: String { hqText("The connection dropped before your Mac answered. Check that it went through, then try again.") }
    static var unreachable: String { hqText("Can’t reach your Mac. It may be asleep, or HQ is closed.") }
    static var didNot: String { hqText("Your Mac didn’t confirm the change. Try again.") }

    /// Why a change to a chat did not go through.
    static func reason(_ error: any Error) -> String {
        if SessionWrite.isBusy(error) { return hqText(SessionWrite.busyWords) }
        if let error = error as? RPCError {
            if error.isTimeout { return noAnswer }
            if error.isConnectionLost { return connectionLost }
            if error.isNotConnected { return unreachable }
            // The Mac's own sentence. Anything without its code comes from the app's inside.
            return error.openClaw?.code == nil || error.message.isEmpty ? didNot : hqText(error.message)
        }
        if let error = error as? HTTPError {
            switch error.status {
            case 404, 410: return chatGone
            case 408, 504: return noAnswer
            case 502, 503: return unreachable
            default: return didNot
            }
        }
        if error as? GatewayFailure == .timeout { return noAnswer }
        if error is GatewayFailure || error is URLError || error as? MenusError == .offline { return unreachable }
        if let words = (error as? LocalizedError)?.errorDescription { return hqText(words) }
        return didNot
    }
    static var chatGone: String { hqText("This chat is no longer on your Mac.") }
    /// In the message box while the Mac is away.
    static var writeAway: String { hqText("Sends when your Mac is back") }

    /// What an answer says that a later try can change.
    static func later(_ refusal: HQMacRefusal) -> String? {
        switch refusal {
        case .updateHQ: updateHQ
        case .unavailable: notReady
        case .tryAgain: tryingAgain
        default: nil
        }
    }

    /// An HQ code in a place for other codes.
    static var wrongPlace: String {
        HQOwnBots.on ? hqText("This code is from HQ on your Mac. Use it with Use Bots from my Mac.") : updateToUse
    }

    static var connection: String {
        hqText("Your Bots work on that Mac. This connection works on the same Wi-Fi, and anywhere with Tailscale on both.")
    }
    static var noAlerts: String { hqText("HQ can’t send alerts from your Mac yet. Open HQ to see what your Bots need.") }
    static var reconnecting: String { hqText("Reconnecting to your Mac…") }
    static func deleteBot(_ name: String) -> String {
        fill("%@’s notes, schedules and chats are deleted from your Mac. The files it made stay on your Mac. This can’t be undone.", name)
    }
    /// On the switch and before a Bot gets it.
    static var addModels: String { hqText("Add models in HQ on your Mac.") }
    static var fullMeans: String { hqText("A Bot with full access never asks. It can change or delete anything on your Mac.") }
    static func removedTitle(_ name: String) -> String { fill("%@ is no longer connected", name) }
    static var removedText: String { hqText("Its chats are gone from here. They are still on your Mac. To use its Bots again, scan a new code.") }
    static func signOut(_ lost: String) -> String {
        fill("Its chats and %@ are deleted here. Your Bots and chats stay on your Mac. To use them here again, scan a new code.", lost)
    }

    static func cantReach(_ name: String?) -> String {
        name.map { fill("Can’t reach %@", $0) } ?? hqText("Can’t reach your Mac")
    }

    static func say(_ problem: HQMacCode.Problem) -> String {
        switch problem {
        case .notHQ: notHQ
        case .turnedOff: updateToUse
        case .unsafe: codeBad
        }
    }

    /// Why the Mac did not answer, as the person can act on it.
    static func say(_ error: HQMacDialError, hasTailscaleRoute: Bool,
                    interfaces: [GatewayAddress.Interface] = GatewayAddress.systemInterfaces()) -> String {
        if error.localNetworkOff { return localNetworkOff }
        if error.failure == .tls { return clash }
        if hasTailscaleRoute, GatewayAddress.tailscaleUp(interfaces) { return asleep }
        // en*: Wi-Fi or a cable. Without one the phone is on mobile data.
        guard !interfaces.contains(where: { $0.name.hasPrefix("en") && !$0.address.contains(":") }) else { return asleep }
        return hasTailscaleRoute ? tailscaleOff : sameWiFi
    }

    /// The table holds the sentence with %@ where a name goes.
    static func fill(_ key: String, _ value: String) -> String {
        hqText(key).replacingOccurrences(of: "%@", with: value)
    }
}
