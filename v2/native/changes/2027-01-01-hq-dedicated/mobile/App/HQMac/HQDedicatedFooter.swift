import SwiftUI

/// Read status only after a verified sign-in. Never carry another account’s result across a switch.
struct HQDedicatedFooter: View {
    let mac: HQMacBots?
    let online: Bool
    @State private var system: HQDedicated?
    @State private var failed = false

    var body: some View {
        Group {
            if !online {
                Text(hqText("Offline. Check that HQ is running and both devices are on the same network or Tailscale."))
            } else if let system {
                Text(system.connected + " " + hqText("Chats and schedules run there while your laptop is off. A missed job runs once when HQ starts again."))
            } else if failed {
                Text(hqText("HQ couldn’t check where your Bots are running. Reopen this page to try again."))
            } else {
                Text(HQMacWords.connection)
            }
        }
        .accessibilityIdentifier("hq-mac.connection-status")
        .task(id: online) {
            system = nil
            failed = false
            guard online, let mac, mac.offers("hq.phone.info") else { return }
            do {
                let info = try await mac.ask("hq.phone.info", [:])
                if !Task.isCancelled { system = HQDedicated.from(info) }
            } catch {
                if !Task.isCancelled { failed = true }
            }
        }
    }
}
