// The person's Mac does not answer, or let this phone go: what the app says then. Kept chats stay readable meanwhile.

import UIKit

@MainActor enum HQMacAway {
    /// "Can’t reach Studio Mac. It may be asleep, or HQ is closed.", nil while it answers or for any other account.
    static func text(_ services: any AppServices) -> String? {
        guard let state = state(services) else { return nil }
        return sentence(state.title, state.reason)
    }

    /// One after the other, with the full stop that the second one has in its language.
    nonisolated static func sentence(_ title: String, _ reason: String) -> String {
        reason.isEmpty ? title : title + (reason.hasSuffix("。") ? "。" : ". ") + reason
    }

    static func state(_ services: any AppServices) -> (title: String, reason: String)? {
        guard let model = services as? AppModel, let account = model.account, account.isHQ,
              OutageClock.shared.isOffline(model.connection) else { return nil }
        return words(model.client?.lastFailure, for: model.signIn.store.stored(account))
    }

    static func words(_ failure: GatewayFailure?, for stored: StoredAccount?) -> (title: String, reason: String) {
        if case .gatewayError(let said?)? = failure { return (said, "") }   // HQ itself has to change first
        let routes = stored?.openclaw?.routes ?? []
        return (HQMacWords.cantReach(stored?.label ?? stored?.openclaw?.macName),
                HQMacWords.say(HQMacDialError(failure: failure ?? .unreachable),
                               hasTailscaleRoute: routes.compactMap(HQMacRoute.init).contains(where: \.tailscale)))
    }

    /// The Mac took this phone off its list: the account goes with everything kept for it, then the person is told.
    static func removed(_ account: GatewayAccount, from model: AppModel) {
        let name = model.signIn.store.stored(account)?.label ?? account.label
        model.signOut()
        Task {
            for _ in 0..<60 where model.signIn.store.stored(account) != nil { try? await Task.sleep(for: .milliseconds(250)) }
            try? await Task.sleep(for: .seconds(1))   // the next screen is in place
            let window = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first
            guard let host = FailureAlert.topmost(window?.rootViewController) else { return }
            let alert = UIAlertController(title: HQMacWords.removedTitle(name), message: HQMacWords.removedText, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: OfflineNotices.ok, style: .default))
            alert.view.accessibilityIdentifier = "hq-mac.removed"
            host.present(alert, animated: true)
        }
    }
}
