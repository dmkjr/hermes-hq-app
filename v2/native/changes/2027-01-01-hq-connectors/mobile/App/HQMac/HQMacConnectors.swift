import SwiftUI

/// The HQ account uses the existing Connect Apps route and saved tab. Only its own Mac can
/// supply the project, sign-in and permissions, even when a shortcut outlives an account switch.
@MainActor enum HQMacConnectors {
    static let title = "Connectors"
    static var add: String { hqText("Add Connector") }
    static var search: String { hqText("Search for Slack, Notion or another app") }
    static var setup: String {
        hqText("Add your Composio project key once, then sign in to the app and choose which Bots can use it.")
    }

    static var keywords: [String] {
        [title, add, "add connector", "connect apps", "connected apps", "integrations", "Composio",
         "API key", "bot access", "calendar", "reminders"] + ComposioCatalog.featured.map(\.name)
    }

    static func available(_ mac: HQMacBots?) -> Bool {
        ConnectAppsFeature.isOn && mac?.hasApps == true
    }

    static func page(_ services: any AppServices) -> UIViewController? {
        guard let app = services as? AppModel, let account = app.account, account.isHQ,
              let mac = HQMacBots(app.client), mac.client.account.id == account.id, available(mac) else { return nil }
        return ConnectAppsScreens.makeRoot(services: app, browseFirst: true)
    }

    static func grantLabel(automatic: Bool) -> String {
        automatic ? hqText("Allow changes without asking") : hqText("Ask before changes")
    }

    static func allApps(_ bot: String, automatic: Bool) -> String {
        automatic
            ? HQMacWords.fill("%@ can use all apps and make changes without asking. Turn off access to all apps under Bot access to choose accounts.", bot)
            : HQMacWords.fill("%@ can use all apps. Turn this off under Bots before choosing accounts.", bot)
    }
}

/// Before setup this focuses the bundled directory. After setup the same action opens
/// the project's catalog. Selecting an app never authorizes it on the person's behalf.
struct HQMacAddConnector: View {
    let browse: () -> Void

    var body: some View {
        Button(action: browse) {
            ConnectorWayRow(title: HQMacConnectors.add, detail: HQMacConnectors.search, symbol: "plus")
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("hq-mac.apps.add")
    }
}
