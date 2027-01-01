// The pages an account on the person's own Mac has: its Bots, chats and schedules, and this app's own settings. The
// rest belongs to Hermes and OpenClaw, and the Mac answers none of it for a phone.

import SwiftUI

@MainActor enum HQMacPages {
    private static let rows: Set<String> = ["quick-actions", "jobs", "sessions", filesRowID, ConnectAppsScreens.directoryID, usageRowID, "gateway", "hq2-guide", "build-notes", "discord-invite",
                                            PagesTabs.settingsRowID, PagesTabs.botsRowID]
    /// Pages behind an `openclaw:` id.
    private static let settings: Set<String> = ["openclaw:questions"]

    /// The words for the person's own Mac where the shared ones name Hermes, or group chats it does not have.
    static var on: Bool { MorePages.context?.account.isHQ == true }
    static var dictate: String { on ? hqText("Dictate") : "Dictate with Hermes" }

    static let filesRowID = "hq-files"
    /// More › Files: what the Bots on the person's Mac made. Not there with an older HQ, which cannot say.
    static func filesRow() -> MoreRow? {
        guard on, let mac = HQMacBots(MorePages.context?.client), mac.offers("hq.files.list") else { return nil }
        return MoreRow(id: filesRowID, title: hqText("Files"), symbol: "folder", image: nil, tile: .systemBlue) {
            HQMacFilesPage.page(mac, named: { id in MorePages.context?.bots.first { $0.id == id }?.name }) { MorePages.context?.bots.map(\.id) ?? [] }
        }
    }

    static func keeps(row id: String, for account: GatewayAccount?, _ client: (any GatewayClient)? = nil) -> Bool {
        account?.isHQ != true || rows.contains(id) || work[id]?.on(client, account: account) == true
    }
    /// Pages that are the same as with other accounts, once the Mac has them.
    private static let work: [String: HQMacWork] = ["tasks": .tasks, "pinned": .tiles]
    /// Settings' groups with what this Mac takes from here: its providers, below the app's own preferences.
    static func settingsGroups(_ groups: [SettingsDirectory.Group], _ services: any AppServices) -> [SettingsDirectory.Group] {
        guard let mac = HQMacBots((services as? AppModel)?.client) else { return groups }
        var added: [SettingsDirectory.Group] = []
        if mac.hasProviders { added.append(SettingsDirectory.Group("Models & Providers", [.providers])) }
        if mac.hasApps { added.append(SettingsDirectory.Group("Connections", [.more(ConnectAppsScreens.directoryID)])) }
        var groups = groups
        groups.insert(contentsOf: added, at: min(1, groups.count))
        return groups
    }
    static func searchEntries(_ services: any AppServices) -> [SettingsSearchEntry] {
        offersProviders(services) ? SettingsSearch.rootPages.filter { $0.target == .root("providers") } : []
    }
    private static func offersProviders(_ services: any AppServices) -> Bool {
        HQMacBots((services as? AppModel)?.client)?.hasProviders == true
    }

    static let usageRowID = "hq-usage"
    /// More › Usage. Not there with an older HQ, which kept no counts.
    static func usageRow() -> MoreRow? {
        guard on, let mac = HQMacBots(MorePages.context?.client), mac.offers(HQMacBots.usageCall) else { return nil }
        return MoreRow(id: usageRowID, title: hqText("Usage"), symbol: "chart.bar.fill", image: nil, tile: .systemBlue) {
            HQMacUsagePage.page(mac) { id in MorePages.context?.bots.first { $0.id == id }?.name }
        }
    }
    static func keeps(setting id: String, for account: GatewayAccount) -> Bool { !account.isHQ || settings.contains(id) }
}

/// Favorites with the account of the person's own Mac: a list of its own, with the tiles that Mac can fill. The other
/// accounts keep theirs, and nothing of this one gets into it or into what they sync.
@MainActor enum HQMacFavorites {
    static let kinds: Set<QuickTileKind> = [.newChat, .openChat, .runJob, .search, .botCard, .chatSession, .jobCard, .page, .link, .section]
    private static let work: [QuickTileKind: HQMacWork] = [.addTask: .tasks, .tasks: .tasks, .dashboardTile: .tiles]

    static var on: Bool { MorePages.context?.account.isHQ == true }
    static func keeps(_ kind: QuickTileKind?) -> Bool {
        guard on, let kind else { return !on }
        return kinds.contains(kind) || work[kind]?.on(MorePages.context?.client) == true
    }

    /// The account on screen has its list on show.
    static func show(_ account: GatewayAccount?, _ defaults: UserDefaults = .standard) {
        let before = QuickTileStore.own.value
        let key = account.flatMap { $0.isHQ ? QuickTileStore.ownKey($0.id) : nil }
        if let key, let account { takeOver(account.id, key, defaults) }
        QuickTileStore.own.set(key)
        if before != key { NotificationCenter.default.post(name: QuickTileStore.didChange, object: nil) }
    }

    /// An earlier version kept these tiles among those of the other accounts. They move out once.
    static func takeOver(_ account: String, _ key: String, _ defaults: UserDefaults) {
        guard defaults.data(forKey: key) == nil, defaults.data(forKey: QuickTileStore.key) != nil else { return }
        var shared = QuickTileStore.load(defaults, key: QuickTileStore.key)
        // What Favorites started with here, never changed: the other accounts get their own start.
        if shared.pages.isEmpty, Set(shared.tiles.map(\.id)) == QuickTileStore.hqStarterIDs {
            defaults.removeObject(forKey: QuickTileStore.key)
            return
        }
        let mine = shared.tiles.filter { $0.gatewayId == account }
        guard !mine.isEmpty else { return }
        shared.tiles.removeAll { $0.gatewayId == account }
        QuickTileStore.save(QuickTileList(tiles: mine.map { var tile = $0; tile.pageId = nil; return tile }), defaults, notifySync: false, key: key)
        QuickTileStore.save(shared, defaults, notifySync: false, key: QuickTileStore.key)
    }

    /// What Favorites starts with here.
    static func starter(bot: String, name: String) -> [QuickTile] {
        func own(_ tile: QuickTile) -> QuickTile {
            var tile = tile
            (tile.bot, tile.botName) = (bot, name)
            return tile
        }
        return [own(QuickTile(id: "starter-bot", kind: .botCard, name: name, wide: true)),
                own(QuickTile(id: "starter-new-chat", kind: .newChat)), QuickTile(id: "starter-search", kind: .search)]
    }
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

/// Settings › the Mac: "This iPhone may use Bots with full access". On asks for Face ID or the passcode, off never does.
/// Not there with a Mac whose HQ does not know it.
struct HQMacFullSection: View {
    let mac: HQMacBots
    let online: Bool
    @State private var full = false
    @State private var busy = false
    @State private var problem: String?

    var body: some View {
        if mac.offers("hq.phone.full") {
            Section {
                Toggle(HQMacFull.title, isOn: Binding(get: { full }, set: { set($0) }))
                    .tint(Color.hqTint)
                    // Taking it away is always possible.
                    .disabled(busy || !online || (!full && mac.client.desk.macReadOnly))
                    .accessibilityIdentifier("hq-mac.full")
            } footer: { HQSectionFooter {
                VStack(alignment: .leading, spacing: dp(6)) {
                    Text(HQMacWords.fullMeans)
                    if let problem { Text(problem).foregroundStyle(Color.hqRed).accessibilityIdentifier("hq-mac.full.problem") }
                }
            } }
            .task {
                full = mac.hasFull
                for await chat in mac.client.desk.changes() where chat.isEmpty { full = mac.hasFull }
            }
        }
    }

    private func set(_ on: Bool) {
        guard !busy else { return }
        busy = true
        full = on   // the switch moves now and goes back when it did not happen
        Task {
            problem = await HQMacFull.set(on, mac: mac)
            full = mac.hasFull
            busy = false
        }
    }
}
