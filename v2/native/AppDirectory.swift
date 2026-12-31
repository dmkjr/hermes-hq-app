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

        var symbol: String {
            switch self {
            case .nous: "person.crop.circle"
            case .composio: "key"
            case .hermes: "server.rack"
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

    /// The app ID matches names and prompts. The connection ID routes actions and sign-in results.
    var id: String { "\(source.rawValue)-\(appID)" }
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
    /// Connecting needs the one-time Composio key first.
    var setup = false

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
        for server in input.servers where server.source == "config" && server.name != "composio" && !listed.contains(server.name) {
            if let app = hermes(AppPreset(server), server: server, index: index, slugs: slugs) { add(app) }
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
            app.logo = words[app.appID]?.logo ?? ""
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
            return order == .orderedSame ? $0.rank < $1.rank : order == .orderedAscending
        }
    }

    struct Group: Identifiable, Sendable {
        let id: AppEntry.Source
        let rows: [AppEntry]
        var previewCount: Int { max(3, rows.prefix { $0.state != .available }.count) }
    }

    /// Keep search order within each provider and show the best match’s provider first.
    static func groups(_ apps: [AppEntry], searching: Bool = false) -> [Group] {
        let grouped = Dictionary(grouping: apps, by: \.source)
        let builtIn = Set(apps.filter { $0.source == .nous }.map(\.appID))
        var order = AppEntry.Source.allCases
        if searching {
            var seen = Set<AppEntry.Source>()
            order = apps.compactMap { seen.insert($0.source).inserted ? $0.source : nil }
        } else {
            let urgent = Set(apps.filter { $0.state == .attention }.map(\.source))
            order = order.filter(urgent.contains) + order.filter { !urgent.contains($0) }
        }
        return order.compactMap { source in
            guard let rows = grouped[source] else { return nil }
            if searching { return Group(id: source, rows: rows) }
            let sortedRows = rows.sorted { left, right in
                if left.rank != right.rank { return left.rank < right.rank }
                if left.state == .available {
                    // Give other services room to show apps that Nous doesn't offer.
                    if source != .nous, builtIn.contains(left.appID) != builtIn.contains(right.appID) {
                        return !builtIn.contains(left.appID)
                    }
                    let a = featuredOrder[left.appID] ?? Int.max, b = featuredOrder[right.appID] ?? Int.max
                    if a != b { return a < b }
                }
                return left.name.localizedStandardCompare(right.name) == .orderedAscending
            }
            return Group(id: source, rows: sortedRows)
        }
    }
    private static let featuredOrder = Dictionary(uniqueKeysWithValues: featured.enumerated().map { ($0.element.id, $0.offset) })

    /// Names first, so typing "git" lists GitHub before an app that only mentions it.
    static func search(_ apps: [AppEntry], _ query: String) -> [AppEntry] {
        let text = plain(query)
        guard !text.isEmpty else { return apps }
        return apps.compactMap { app -> (AppEntry, Int)? in
            let name = plain(app.name)
            let place = name.hasPrefix(text) ? 0 : name.split(separator: " ").contains { $0.hasPrefix(text) } ? 1
                : name.contains(text) || app.appID.contains(text) ? 2 : plain(app.about + " " + app.category + " " + app.source.title).contains(text) ? 3 : 9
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
