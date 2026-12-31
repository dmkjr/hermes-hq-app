// Keep each provider’s connections independent, including when the same app uses both.
// The desktop's `appDirectory.ts` has the same rules.

import Foundation

nonisolated struct AppEntry: Identifiable, Sendable, Equatable {
    enum Source: String, Sendable, CaseIterable {
        case nous, composio, hermes

        var title: String {
            switch self {
            case .nous: "Nous"
            case .hermes: "Bot server"
            case .composio: "Composio"
            }
        }

        var via: String {
            switch self {
            case .nous: "Via Nous"
            case .hermes: "Via Bot server"
            case .composio: "Via Composio"
            }
        }

        func explanation(bot: String, setup: Bool) -> String {
            switch self {
            case .nous: "Bots signed in to the same Nous account share these apps."
            case .hermes: "These apps connect directly to \(bot) on this gateway."
            case .composio: setup
                ? "Composio is a separate service. Bots with the project key can use every app in the project."
                : "Bots with this Composio project key can use every app in the project."
            }
        }
    }
    enum State: Int, Sendable { case connected, attention, pending, off, available }
    /// HQ tried a picked app. Nobody at HQ has reviewed a community one.
    enum Origin: Sendable { case picked, community }

    /// The app ID matches names and prompts. The connection ID routes actions and sign-in results.
    var id: String { by == .community && state == .available ? "community-\(slug)" : "\(source.rawValue)-\(appID)" }
    var appID: String
    var source: Source
    /// The name the chosen method uses for this app.
    var slug: String
    var name: String
    var about: String
    var category = ""
    var state: State
    var issue: String?
    var account: String?
    var logo = ""
    /// What its picture is kept under. Without one the app shows its first letter.
    var logoKey: String?
    /// Connecting needs the one-time Composio key first.
    var setup = false
    /// Connects straight to this address through the bot's own Hermes.
    var url: String?
    /// Who runs a direct connector, as its web address.
    var host: String?
    var by: Origin?

    var via: String {
        switch by {
        case .picked: "Picked by HQ"
        case .community: "Community"
        case nil: source.via
        }
    }
    /// The provider's name for VoiceOver, after "via".
    var provider: String { host ?? source.title }

    func explanation(bot: String) -> String {
        switch by {
        case .community:
            String(localized: "\(host ?? name) runs this connector, and nobody at HQ has reviewed it. It sees whatever \(bot) sends it, so connect it only if you trust that site.")
        case .picked: String(localized: "Connects \(bot) straight to this app. HQ checked that its sign-in opens.")
        case nil: source.explanation(bot: bot, setup: setup)
        }
    }

    fileprivate var rank: Int {
        switch state {
        case .attention: 0
        case .connected: 1
        case .pending: 2
        case .off: 3
        case .available: 4
        }
    }
}

/// A server the gateway can add without asking for keys (`mcp.catalog`, or the older catalog page's entries).
nonisolated struct AppPreset: Sendable, Equatable {
    var name: String
    var about: String
    var connectorSlug: String?
    var remote: Bool
    var needsKeys: Bool
    var installed: Bool
    /// Known only from the older catalog.
    var needsSignIn: Bool?
    /// From the older catalog: added through its install route.
    var legacy = false

    @MainActor init(_ entry: McpCatalogEntry) {
        name = entry.name; about = entry.shortDescription; connectorSlug = entry.connectorSlug
        remote = entry.transport != "stdio"; needsKeys = entry.requiredEnv.contains(where: \.required)
        installed = entry.installed; needsSignIn = entry.needsSignIn; legacy = true
    }

    /// A server the bot already has.
    init(_ server: McpServer) {
        name = server.name; about = server.description ?? ""; connectorSlug = nil
        remote = server.transport != "stdio"; needsKeys = false; installed = true
    }

    init?(_ row: JSONValue) {
        guard let name = ManagedWire.text(row["name"]) else { return nil }
        self.name = name
        about = ManagedWire.text(row["description"]) ?? ""
        connectorSlug = ManagedWire.text(row["connector_slug"])
        let transport = ManagedWire.text(row["transport"])?.lowercased() ?? ""
        remote = transport.contains("http") || transport.contains("sse")
        needsKeys = !(row["requires"]?.array ?? []).isEmpty
        installed = row["installed"]?.bool ?? false
    }
}

nonisolated enum AppDirectory {
    struct Input: Sendable, Equatable {
        var managed: [ManagedApp] = []
        var presets: [AppPreset] = []
        var servers: [McpServer] = []
        var linked: [ComposioToolkit] = []
        var composio = true
        var composioReady = false
        /// Apps Composio can't sign in to without the owner's own app.
        var hidden: Set<String> = []
        /// Well-known apps that connect straight from Hermes. Empty while the bot's servers are loading.
        var picked: [PickedConnectors.App] = []
        /// Community connectors the bot already has, by server name.
        var community: [String: CommunityConnector] = [:]
    }

    static func id(_ slug: String) -> String {
        let plain = slug.lowercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber) }
        return plain.hasSuffix("mcp") ? String(plain.dropLast(3)) : plain
    }

    static let featured: [(id: String, about: String)] = [
        ("gmail", "Search mail and draft replies"),
        ("googlecalendar", "Plan meetings and check availability"),
        ("googledrive", "Find files and shared folders"),
        ("notion", "Search pages and organize notes"),
        ("github", "Review issues and pull requests"),
        ("slack", "Find messages and follow channels"),
        ("linear", "Track issues and projects"),
        ("dropbox", "Browse and share files"),
        ("todoist", "Add and check off tasks"),
        ("stripe", "Look up payments and customers"),
        ("airtable", "Read and update your bases"),
        ("outlook", "Search mail and plan your week"),
        ("googledocs", "Read, write and edit documents"),
        ("figma", "Look through designs and comments"),
        ("asana", "Follow projects and tasks"),
        ("hubspot", "Look up contacts and deals"),
    ]
    private static let about = Dictionary(uniqueKeysWithValues: featured.map { ($0.id, $0.about) })

    /// Slugs by app. "notion" and "notion_mcp" are one app; the plain listing gives it its name.
    static func slugs(_ index: [String: String]) -> [String: String] {
        var out: [String: String] = [:]
        for slug in index.keys.sorted() where out[id(slug)] == nil || !slug.hasSuffix("mcp") { out[id(slug)] = slug }
        return out
    }

    static func name(_ slug: String, index: [String: String], slugs: [String: String]) -> String {
        slugs[id(slug)].flatMap { index[$0] } ?? McpCatalog.title(connectorSlug: nil, name: slug)
    }

    static func merge(_ input: Input, index: [String: String], slugs: [String: String]) -> [AppEntry] {
        var best: [String: AppEntry] = [:]
        var words: [String: (about: String, category: String, logo: String)] = [:]
        func add(_ app: AppEntry) {
            guard !app.appID.isEmpty else { return }
            let known = words[app.appID]
            words[app.appID] = (known?.about.isEmpty == false ? known!.about : app.about,
                             known?.category.isEmpty == false ? known!.category : app.category,
                             known?.logo.isEmpty == false ? known!.logo : app.logo)
            if let current = best[app.id], current.state.rawValue <= app.state.rawValue { return }
            best[app.id] = app
        }
        for app in input.managed { add(nous(app)) }
        let servers = Dictionary(input.servers.map { ($0.name, $0) }, uniquingKeysWith: { first, _ in first })
        for preset in input.presets {
            guard let app = hermes(preset, server: servers[preset.name], index: index, slugs: slugs) else { continue }
            add(app)
        }
        // Newer Hermes lists no presets, so a bot's own servers are read directly. Plugins manage theirs, and
        // "composio" is the project itself.
        let listed = Set(input.presets.map(\.name))
        var have = Set<String>()
        for server in input.servers where server.source == "config" && server.name != "composio" && !listed.contains(server.name) {
            guard var app = hermes(AppPreset(server), server: server, index: index, slugs: slugs) else { continue }
            if let pick = input.picked.first(where: { CommunityConnector.same($0.url, server.url) }) {
                have.insert(pick.slug)
                (app.name, app.host, app.by) = (pick.name, CommunityConnector.host(pick.url), .picked)
                if app.about.isEmpty { app.about = pick.description }
            } else if let from = input.community[server.name] {
                (app.name, app.host, app.by) = (from.name, from.host, .community)
                (app.logo, app.logoKey) = (from.icon, from.icon.isEmpty ? nil : from.url)
                if app.about.isEmpty { app.about = from.about }
            }
            add(app)
        }
        for pick in input.picked where !have.contains(pick.slug) {
            add(AppEntry(appID: id(pick.slug), source: .hermes, slug: pick.slug, name: pick.name, about: pick.description, state: .available,
                         logo: pick.icon ?? "", url: pick.url, host: CommunityConnector.host(pick.url), by: .picked))
        }
        if input.composio {
            for toolkit in input.linked where toolkit.connected { add(composio(toolkit, ready: input.composioReady)) }
            for (id, slug) in slugs where !input.hidden.contains(slug) {
                add(AppEntry(appID: id, source: .composio, slug: slug, name: index[slug] ?? slug, about: "", state: .available,
                             setup: !input.composioReady))
            }
        }
        return best.values.map { app in
            var app = app
            app.about = about[app.appID] ?? words[app.appID]?.about ?? app.about
            app.category = words[app.appID]?.category ?? ""
            if app.by != .community { app.logo = words[app.appID]?.logo ?? "" }
            // Only names HQ already knows are looked up, never what someone called their own server.
            if app.logoKey == nil, slugs[app.appID] != nil || !app.logo.isEmpty { app.logoKey = slugs[app.appID] ?? app.slug }
            return app
        }
    }

    private static func nous(_ app: ManagedApp) -> AppEntry {
        let state: AppEntry.State = switch app.state {
        case .off: .off
        case .available: .available
        case .connecting: .pending
        case .broken, .expired: .attention
        default: .connected
        }
        let issue: String? = state != .attention ? nil : app.state == .broken ? "Connection failed"
            : app.connectionStatus == "revoked" ? "Access was removed" : app.connectionStatus == "inactive" ? "Account inactive" : "Sign-in expired"
        return AppEntry(appID: id(app.slug), source: .nous, slug: app.slug, name: app.name, about: app.description, category: app.category,
                        state: state, issue: issue, account: state == .available ? nil : app.accountLabel, logo: app.logoURL ?? "")
    }

    private static func hermes(_ preset: AppPreset, server: McpServer?, index: [String: String], slugs: [String: String]) -> AppEntry? {
        let installed = preset.installed || server != nil
        // Servers that run a command or ask for keys are set up on the Connectors page, not with one tap.
        guard installed || (preset.remote && !preset.needsKeys) else { return nil }
        let id = id(preset.connectorSlug ?? preset.name)
        let signIn = server?.status == "needs_auth" || (server?.auth == "oauth" && server?.oauthTokensPresent == false)
        let issue: String? = !installed ? nil : signIn ? "Sign in to finish" : server?.status == "failed" ? "Connection failed" : nil
        return AppEntry(appID: id, source: .hermes, slug: preset.name,
                        name: slugs[id].flatMap { index[$0] } ?? McpCatalog.title(connectorSlug: preset.connectorSlug, name: preset.name),
                        about: preset.about,
                        state: !installed ? .available : server?.enabled == false ? .off : issue != nil ? .attention : .connected, issue: issue)
    }

    private static func composio(_ toolkit: ComposioToolkit, ready: Bool) -> AppEntry {
        AppEntry(appID: id(toolkit.slug), source: .composio, slug: toolkit.slug, name: toolkit.name, about: toolkit.description,
                 state: toolkit.needsSignIn ? .attention : .connected, issue: toolkit.needsSignIn ? "Sign-in expired" : nil,
                 account: toolkit.account.map { ComposioAlias.shown($0.alias) }, logo: toolkit.logo, setup: !ready)
    }

    static func sorted(_ apps: [AppEntry]) -> [AppEntry] {
        apps.sorted {
            let order = $0.name.localizedStandardCompare($1.name)
            if order != .orderedSame { return order == .orderedAscending }
            return $0.rank != $1.rank ? $0.rank < $1.rank : $0.id < $1.id
        }
    }

    static func community(_ row: CommunityConnector) -> AppEntry {
        AppEntry(appID: "community", source: .hermes, slug: row.url, name: row.name, about: row.about, state: .available,
                 logo: row.icon, logoKey: row.icon.isEmpty ? nil : row.url, url: row.url, host: row.host, by: .community)
    }

    /// What the person already has, with anything that needs them first.
    static func mine(_ apps: [AppEntry]) -> [AppEntry] {
        apps.filter { $0.state != .available }.sorted {
            if $0.rank != $1.rank { return $0.rank < $1.rank }
            let order = $0.name.localizedStandardCompare($1.name)
            return order == .orderedSame ? $0.id < $1.id : order == .orderedAscending
        }
    }

    // Nous signs in with one tap, a direct connector needs no extra account, and Composio needs a key.
    private static func ease(_ app: AppEntry) -> Int { app.source == .nous ? 0 : app.source == .hermes ? 1 : 2 }

    /// One entry per app: every connection the person has, else the easiest way to connect it.
    static func oneEach(_ apps: [AppEntry]) -> [AppEntry] {
        let have = Set(apps.lazy.filter { $0.state != .available }.map(\.appID))
        var best: [String: AppEntry] = [:]
        for app in apps where app.state == .available && !have.contains(app.appID) {
            if let current = best[app.appID], ease(current) <= ease(app) { continue }
            best[app.appID] = app
        }
        return apps.filter { $0.state != .available || best[$0.appID]?.id == $0.id }
    }

    /// The same app through another provider.
    static func otherWays(_ apps: [AppEntry], _ app: AppEntry) -> [AppEntry] {
        apps.filter { $0.appID == app.appID && $0.id != app.id }.sorted { ease($0) < ease($1) }
    }

    /// Well-known apps to start with. The ones that connect without a key come first.
    static func popular(_ apps: [AppEntry], _ count: Int) -> [AppEntry] {
        let picks = Dictionary(uniqueKeysWithValues: PickedConnectors.shared.apps.enumerated().map { (id($0.element.slug), $0.offset) })
        let ranked = oneEach(apps).compactMap { app -> (AppEntry, Int)? in
            guard app.state == .available, let place = featuredOrder[app.appID] ?? picks[app.appID].map({ featured.count + $0 }) else { return nil }
            return (app, place + (app.setup ? 1000 : 0))
        }
        return ranked.sorted { $0.1 < $1.1 }.prefix(count).map(\.0)
    }

    struct Idea: Identifiable, Sendable {
        let app: AppEntry
        let text: String
        var id: String { app.id }
    }

    /// Things to ask for, from the person's own apps first.
    static func ideas(_ apps: [AppEntry], _ count: Int) -> [Idea] {
        var seen = Set<String>()
        let from = mine(apps).filter { $0.state == .connected } + popular(apps, 20).filter { !$0.setup }
        return Array(from.compactMap { app in
            asks[app.appID].flatMap { seen.insert(app.appID).inserted ? Idea(app: app, text: $0) : nil }
        }.prefix(count))
    }
    private static let asks = [
        "gmail": "Summarize my unread email from today",
        "googlecalendar": "What’s on my calendar tomorrow?",
        "googledrive": "Find the latest version of our budget sheet",
        "notion": "Find my notes about the product launch",
        "github": "What pull requests are waiting for my review?",
        "slack": "Catch me up on what I missed today",
        "linear": "What issues are assigned to me?",
        "dropbox": "Find the file I edited most recently",
        "todoist": "What do I need to do today?",
        "stripe": "How did this week’s payments compare with last week?",
        "airtable": "List my bases and what each one is for",
        "outlook": "Summarize my unread email from today",
    ]
    private static let featuredOrder = Dictionary(uniqueKeysWithValues: featured.enumerated().map { ($0.element.id, $0.offset) })

    /// Names first, so typing "git" lists GitHub before an app that only mentions it.
    static func search(_ apps: [AppEntry], _ query: String) -> [AppEntry] {
        let text = plain(query)
        guard !text.isEmpty else { return apps }
        return apps.compactMap { app -> (AppEntry, Int)? in
            let name = plain(app.name)
            let place = name.hasPrefix(text) ? 0 : name.split(separator: " ").contains { $0.hasPrefix(text) } ? 1
                : name.contains(text) || app.appID.contains(text) ? 2 : plain(app.about + " " + app.category + " " + (app.host ?? "") + " " + app.source.title).contains(text) ? 3 : 9
            guard place < 9 else { return nil }
            // Something the person already uses first, then the well-known apps.
            let priority = app.state == .connected ? 0 : app.state != .available ? 10 : about[app.appID] != nil ? 20 : 30
            return (app, place * 100 + priority + (AppEntry.Source.allCases.firstIndex(of: app.source) ?? 0))
        }
        .sorted { $0.1 != $1.1 ? $0.1 < $1.1 : $0.0.name.localizedStandardCompare($1.0.name) == .orderedAscending }
        .map(\.0)
    }

    private static func plain(_ text: String) -> String {
        text.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: .current).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Composio's own sign-in links, as Bots write them in a reply. The app is named only when a single well-known one fits.
    static func signInLinks(_ text: String, index: [String: String], slugs: [String: String]) -> [(url: URL, slug: String?)] {
        guard text.contains("connect.composio.dev/link/"),
              let pattern = try? NSRegularExpression(pattern: #"(?:\[([^\]\n]*)\]\()?(https://connect\.composio\.dev/link/[\w-]+)"#) else { return [] }
        var order: [String] = [], labels: [String: String] = [:]
        let whole = text as NSString
        for match in pattern.matches(in: text, range: NSRange(location: 0, length: whole.length)) {
            let link = whole.substring(with: match.range(at: 2))
            let label = match.range(at: 1).location == NSNotFound ? "" : whole.substring(with: match.range(at: 1))
            if labels[link] == nil { order.append(link) }
            if labels[link, default: ""].isEmpty { labels[link] = label }
        }
        func app(in text: String) -> String? {
            let words = " " + plain(text).components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty }.joined(separator: " ") + " "
            let hits = featured.filter { words.contains(" " + plain(name($0.id, index: index, slugs: slugs)) + " ") }
            return hits.count == 1 ? slugs[hits[0].id] ?? hits[0].id : nil
        }
        return order.prefix(5).compactMap { link in
            URL(string: link).map { ($0, app(in: labels[link] ?? "") ?? (order.count == 1 ? app(in: text) : nil)) }
        }
    }
}
