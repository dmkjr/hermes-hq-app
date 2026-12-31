// Connect Apps keeps one search across providers. Each sign-in belongs to a specific provider.

import SwiftUI
import UIKit

@MainActor @Observable
final class ConnectAppsList {
    let services: any AppServices
    let capabilities: CapabilitiesModel
    let composio: ComposioModel
    @ObservationIgnored weak var presenter: UIViewController? {
        didSet { capabilities.presenter = presenter; composio.presenter = presenter; capabilities.managed?.presenter = presenter }
    }
    @ObservationIgnored var show: ((AppEntry) -> Void)?

    private(set) var apps: [AppEntry] = []
    private(set) var uniqueAppCount = 0
    private(set) var categories: [String] = []
    private var presets: [AppPreset]?
    var query = ""
    var category = ""
    var browsing = false
    private(set) var mine: [AppEntry] = []
    private(set) var popular: [AppEntry] = []
    private(set) var ideas: [AppDirectory.Idea] = []
    /// Connectors other people made that fit the search, from the bundled list.
    private(set) var community: [AppEntry] = []
    private(set) var communityTotal = 0
    /// The search `community` answers.
    private(set) var communityFor = ""
    /// Community connectors this bot already has, by server name.
    private var installed: [String: CommunityConnector] = [:]
    /// The app being connected, from the tap until its sign-in ended.
    private(set) var busy: String?
    private(set) var errors: [String: String] = [:]
    /// Connecting this app waits for the one-time Composio setup.
    var setup: AppEntry?
    @ObservationIgnored private let flow = ComposioConnect()
    @ObservationIgnored private var serverFlow: McpSignIn?
    @ObservationIgnored private var work: Task<Void, Never>?
    @ObservationIgnored private var lastHomeReload: Date?
    @ObservationIgnored private var directory: Task<ConnectorIndex?, Never>?
    @ObservationIgnored private var identified: [McpServer]?
    /// Community apps whose page is open. They aren't in `apps` until the bot has them.
    @ObservationIgnored private var opened: [String: AppEntry] = [:]
    /// A direct connector gets a new ID once the bot has it, and its open page follows.
    private var became: [String: String] = [:]

    static var index: [String: String] { ComposioDirectoryCache.snapshot().index }
    static var slugs: [String: String] { ComposioDirectoryCache.snapshot().slugs }
    static func name(_ slug: String) -> String { AppDirectory.name(slug, index: index, slugs: slugs) }

    init(services: any AppServices, profile: String?, composio: ComposioModel? = nil) {
        self.services = services
        capabilities = CapabilitiesModel(services: services, profile: profile, tab: .connectors)
        self.composio = composio ?? ComposioModel(services: services, browseFirst: true)
    }

    var readOnly: Bool { capabilities.readOnly }
    var managed: ManagedAppsModel? { capabilities.managed }
    var bot: Bot? { services.bots.first { $0.id == capabilities.profile } }
    var botName: String { capabilities.botName }

    /// Paint progressively once any provider (managed apps, presets, or cached rows) settles instead
    /// of blocking the entire list behind the slowest upstream call.
    var loading: Bool {
        guard services.connection == .ready else { return apps.isEmpty }
        if !apps.isEmpty { return false }
        if let managed, managed.phase != .loading { return false }
        if presets != nil { return false }
        return (managed != nil && managed?.phase == .loading) || (ConnectAppsFeature.isOn && composio.phase == .loading) || presets == nil
    }

    var input: AppDirectory.Input {
        AppDirectory.Input(managed: managed?.apps ?? [], presets: presets ?? [], servers: capabilities.servers ?? [],
                           linked: composio.phase == .ready ? composio.connected ?? [] : [], composio: ConnectAppsFeature.isOn,
                           composioReady: composio.phase == .ready,
                           hidden: composio.needsOwnApp.subtracting(composio.ownAuthConfigs),
                           picked: capabilities.servers == nil ? [] : PickedConnectors.shared.apps, community: installed)
    }

    func rebuild(_ input: AppDirectory.Input) {
        let snap = ComposioDirectoryCache.snapshot()
        apps = AppDirectory.merge(input, index: snap.index, slugs: snap.slugs)
        uniqueAppCount = Set(apps.map(\.appID)).count
        mine = AppDirectory.mine(apps)
        popular = AppDirectory.popular(apps, 8)
        ideas = AppDirectory.ideas(apps, 4)
        identify(input.servers)
        categories = Set(apps.map(\.category)).filter { !$0.isEmpty }.sorted { $0.localizedStandardCompare($1) == .orderedAscending }
    }

    func app(_ id: String) -> AppEntry? {
        became[id].flatMap { next in apps.first { $0.id == next } } ?? apps.first { $0.id == id } ?? opened[id]
    }
    func isPage(_ page: String, for id: String) -> Bool { page == id || became[page] == id }

    // MARK: The community list

    private func list() async -> ConnectorIndex? {
        if directory == nil { directory = Task.detached(priority: .userInitiated) { ConnectorIndex.bundled() } }
        return await directory?.value
    }

    /// The caller's task is cancelled when the person types on.
    func findCommunity(_ query: String, limit: Int) async {
        guard !query.isEmpty, category.isEmpty else { (community, communityTotal, communityFor) = ([], 0, query); return }
        try? await Task.sleep(for: .milliseconds(150))
        guard !Task.isCancelled, let list = await list(), !Task.isCancelled else {
            if !Task.isCancelled { (community, communityTotal, communityFor) = ([], 0, query) }
            return
        }
        let text = String(query.prefix(200))
        let found = await Task.detached(priority: .userInitiated) { list.search(text, limit: limit) }.value
        guard !Task.isCancelled else { return }
        (community, communityTotal, communityFor) = (found.rows.map(AppDirectory.community), found.total, query)
    }

    /// Name the servers that came from the list. Most bots have none, and then the list isn't read.
    private func identify(_ servers: [McpServer]) {
        guard servers != identified else { return }
        identified = servers
        let own = servers.filter { server in
            server.source == "config" && server.name != "composio" && server.url != nil
                && !PickedConnectors.shared.apps.contains { CommunityConnector.same($0.url, server.url) }
        }
        guard !own.isEmpty, PickedConnectors.shared.showCommunity else { installed = [:]; return }
        Task {
            guard let list = await list() else { return }
            let found = await Task.detached { own.compactMap { server in list.connector(at: server.url).map { (server.name, $0) } } }.value
            guard identified == servers else { return }
            installed = Dictionary(found, uniquingKeysWith: { first, _ in first })
        }
    }

    func open(_ app: AppEntry) {
        if app.by == .community, app.state == .available { opened[app.id] = app }
        show?(app)
    }

    func ask(_ text: String) {
        guard let bot else { return }
        ConnectAppsChat.open(bot: bot, prefill: text, from: presenter) {}
    }

    // MARK: Reading

    func start() {
        Task { _ = await ComposioDirectoryCache.warm() }
        capabilities.appear()
        if ConnectAppsFeature.isOn, composio.phase == .loading {
            Task {
                await composio.start()
                if composio.phase == .ready { lastHomeReload = Date() }
            }
        }
        if presets == nil { Task { await loadPresets() } }
    }

    func appeared() {
        capabilities.appear()
        capabilities.load()
        guard ConnectAppsFeature.isOn, composio.phase != .loading else { return }
        // The key can be added or removed on the Composio page.
        let linked = ComposioModel.confirmedAccount == composio.accountId
        if (composio.phase == .setup && linked) || (composio.phase == .ready && !linked) {
            Task {
                await composio.start()
                if composio.phase == .ready { lastHomeReload = Date() }
            }
        } else if composio.phase == .ready {
            let fresh = lastHomeReload.map { Date().timeIntervalSince($0) < 60 } ?? false
            if !fresh || composio.connected == nil || composio.connectedError != nil {
                lastHomeReload = Date()
                Task { await composio.loadHome() }
            }
        }
    }

    func disappeared() {
        capabilities.disappear()
    }

    func refresh() async {
        errors = [:]
        lastHomeReload = Date()
        async let servers: Void = capabilities.refresh()
        async let catalog: Void = loadPresets()
        async let project: Void = refreshComposio()
        _ = await (servers, catalog, project)
    }

    private func refreshComposio() async {
        guard ConnectAppsFeature.isOn else { return }
        if composio.phase == .ready { await composio.loadHome() } else { await composio.start() }
    }

    /// Hermes 1.0 lists its servers over the socket; older ones on the catalog page.
    private func loadPresets() async {
        guard let store = capabilities.store else { presets = []; return }
        let profile = capabilities.profile
        var found: [AppPreset] = []
        if let value = try? await store.client.call("mcp.catalog", ["profile": .string(profile)], timeout: .seconds(20)) {
            found = (value["servers"]?.array ?? []).compactMap { AppPreset($0) }
        }
        if found.isEmpty { found = ((try? await store.mcpCatalog(profile)) ?? nil)?.map { AppPreset($0) } ?? [] }
        guard profile == capabilities.profile else { return }
        presets = found
    }

    func choose(_ bot: Bot) {
        guard busy == nil, bot.id != capabilities.profile else { return }
        presets = nil
        errors = [:]
        became = [:]
        capabilities.profile = bot.id
        Task { await loadPresets() }
    }

    // MARK: Connecting

    /// Waiting for the person in the browser.
    func waiting(_ app: AppEntry) -> Bool {
        guard busy == app.id else { return false }
        return switch app.source {
        case .nous: managed?.waiting(app.slug) ?? false
        case .hermes: serverFlow != nil
        case .composio: flow.phase == .signIn || flow.phase == .checking
        }
    }

    func canOpenAgain(_ app: AppEntry) -> Bool { app.source == .nous && waiting(app) }
    func openAgain(_ app: AppEntry) { managed?.openAgain(app.slug) }

    func cancel() {
        guard let busy, let app = app(busy) else { return }
        switch app.source {
        case .nous: managed?.stopWaiting(app.slug)
        case .hermes: serverFlow?.cancel()
        case .composio: flow.cancel()
        }
        if app.source == .nous { work?.cancel(); self.busy = nil }
    }

    func connect(_ app: AppEntry) {
        guard busy == nil, !readOnly else { return }
        errors[app.id] = nil
        if app.setup { setup = app; return }
        Haptics.play(.light)
        busy = app.id
        work = Task {
            let failure: String?
            do { failure = try await sign(in: app) }
            catch { failure = error is CancellationError ? "" : (error as? ComposioError)?.message ?? (error as? BotWriteError)?.reason ?? CapabilitiesStore.detail(error) }
            guard !Task.isCancelled else { return }
            serverFlow = nil
            if failure == nil { await reload(app) }
            busy = nil
            if let failure {
                if !failure.isEmpty { errors[app.id] = failure; HQAnnounce.say(failure) }
                return
            }
            HQAnnounce.say("\(app.name) connected")
            show?(self.app(app.id) ?? app)
        }
    }

    private func reload(_ app: AppEntry) async {
        switch app.source {
        case .nous: await managed?.reload()
        case .hermes: await capabilities.reloadServers()
        case .composio: await composio.loadHome()
        }
        rebuild(input)
    }

    /// Nil when the account is connected, "" when the person stopped, else why it failed.
    private func sign(in app: AppEntry) async throws -> String? {
        let window = presenter?.viewIfLoaded?.window
        switch app.source {
        case .nous:
            guard let managed else { return "Couldn’t start this sign-in. Try again." }
            managed.connect(app.slug, reconnect: app.state != .available)
            repeat { try await Task.sleep(for: .milliseconds(250)) } while managed.busy.contains(app.slug) || managed.waiting(app.slug)
            let target = managed.operation(for: app.slug)?.target(app.slug)
            if target?.state == .connected { return nil }
            guard let target else { return "" }   // it never started: the page already said why
            return target.detail.isEmpty ? "The sign-in didn’t finish. Try again." : target.detail
        case .hermes:
            return try await addServer(app, window: window)
        case .composio:
            guard let session = composio.session else { return "Set up Composio before connecting this app." }
            let page = try await composio.client.toolkits(session: session.id, slugs: [app.slug], limit: 5)
            if let toolkit = page.items.first(where: { $0.slug == app.slug }), toolkit.noAuth { return nil }
            await flow.run(client: composio.client, session: session.id, slug: app.slug, window: window)
            switch flow.outcome {
            case .connected: return nil
            case .failed(let reason): return reason
            case .needsOwnApp: return ComposioSignIn.ownAppMessage(app.name)
            case .unfinished, nil: return ""
            }
        }
    }

    /// Adds a connector from the list by its address, then signs in if it asks for that.
    private func addListed(_ app: AppEntry, url: String, store: CapabilitiesStore, window: UIWindow?) async throws -> String? {
        let profile = capabilities.profile
        await capabilities.reloadServers()
        guard profile == capabilities.profile, let servers = capabilities.servers else { return "Couldn’t reach your gateway. Try again." }
        guard !servers.contains(where: { CommunityConnector.same(url, $0.url) }) else {
            return "This Bot already has this connector. Refresh to see it."
        }
        let slugs = Self.slugs
        let name = ConnectorIndex.serverName(app.by == .picked ? app.slug : app.name, url: url, taken: servers.map(\.name)) {
            app.by == .community && ConnectorIndex.isKnownApp($0, slugs: slugs)
        }
        func add(signIn: Bool) async throws {
            try await store.mcpAdd(name, config: signIn ? ["url": .string(url), "auth": "oauth"] : ["url": .string(url)], bearer: nil, profile: profile)
        }
        func undo() async { try? await store.mcpRemove(name, profile: profile); await capabilities.reloadServers() }
        func finish() async {
            await store.reloadMcp()
            await capabilities.reloadServers()
            became[app.id] = AppEntry.Source.hermes.rawValue + "-" + AppDirectory.id(name)
        }
        if app.by == .community || PickedConnectors.shared.apps.first(where: { $0.url == url })?.open == true {
            // The list doesn't say who needs a sign-in, so let Hermes try without one first.
            try await add(signIn: false)
            let tried = try? await store.mcpTest(name, profile: profile, refresh: true)
            if tried?.ok == true { await finish(); return nil }
            await undo()
            let asks = tried?.error?.range(of: #"\b401\b|authentication required|unauthorized"#, options: [.regularExpression, .caseInsensitive]) != nil
            guard tried?.oauthNeeded == true || asks else { return "This connector isn’t answering right now. Nothing was added." }
        }
        try await add(signIn: true)
        await capabilities.reloadServers()
        guard profile == capabilities.profile, capabilities.servers?.contains(where: { $0.name == name }) == true else {
            await undo()
            return "Hermes couldn’t add this app. Refresh and try again."
        }
        let flow = McpSignIn(store: store)
        serverFlow = flow
        switch await flow.run(server: name, profile: profile, serverURL: url, window: window) {
        case .signedIn: await finish(); return nil
        case .cancelled: await undo(); return ""
        case .failed(let reason): await undo(); return reason
        }
    }

    private func addServer(_ app: AppEntry, window: UIWindow?) async throws -> String? {
        guard let store = capabilities.store else { return "Couldn’t reach your gateway. Try again." }
        if let url = app.url { return try await addListed(app, url: url, store: store, window: window) }
        let profile = capabilities.profile
        await capabilities.reloadServers()
        let added = capabilities.servers?.contains { $0.name == app.slug } != true
        if added {
            let preset = presets?.first { $0.name == app.slug }
            if preset?.legacy == true {
                try await store.installCatalog(app.slug, env: [:], profile: profile)
            } else {
                _ = try await store.client.call("mcp.servers.add", ["profile": .string(profile), "name": .string(app.slug), "preset": .string(app.slug)],
                                                timeout: .seconds(30))
            }
            await store.reloadMcp()
            await capabilities.reloadServers()
        }
        func undo() async { if added { try? await store.mcpRemove(app.slug, profile: profile); await capabilities.reloadServers() } }
        guard profile == capabilities.profile, let server = capabilities.servers?.first(where: { $0.name == app.slug }) else {
            return "Hermes couldn’t add this app. Refresh and try again."
        }
        let signsIn = server.auth == "oauth" || presets?.first { $0.name == app.slug }?.needsSignIn == true
        guard signsIn, server.oauthTokensPresent != true || server.status == "needs_auth" else { return nil }
        let flow = McpSignIn(store: store)
        serverFlow = flow
        switch await flow.run(server: app.slug, profile: profile, serverURL: server.url, window: window) {
        case .signedIn: await store.reloadMcp(); return nil
        case .cancelled: await undo(); return ""
        case .failed(let reason): await undo(); return reason
        }
    }

    /// The key is saved: turn it on for this bot and go straight on to the app's sign-in.
    func setupFinished(allow: Bool) {
        guard var app = setup, composio.phase == .ready else { return }
        setup = nil
        if allow, let bot, composio.botStates?[bot.id] != .on { composio.setBot(bot, on: true) }
        app.setup = false
        rebuild(input)
        connect(self.app(app.id).map { var next = $0; next.setup = false; return next } ?? app)
    }
}

// MARK: - The page

final class ConnectAppsListController: ConnectSearchHost<HQScaledRoot<ConnectAppsListView>> {
    let model: ConnectAppsList
    private let router: SettingsRouter

    init(services: any AppServices, profile: String?) {
        let model = ConnectAppsList(services: services, profile: profile)
        let router = SettingsRouter(services: services, navigation: nil)
        self.model = model
        self.router = router
        super.init(services: services) { input in HQScaledRoot(ConnectAppsListView(model: model, input: input)) }
        title = ConnectAppsScreens.directoryTitle
        navigationItem.largeTitleDisplayMode = .never
        model.presenter = self
        model.show = { [weak self] app in self?.open(app.id) }
        let item = UIBarButtonItem(image: UIImage(systemName: "ellipsis"), menu: UIMenu(children: [
            UIDeferredMenuElement.uncached { [weak self] done in MainActor.assumeIsolated { done(self?.menuItems() ?? []) } }
        ]))
        item.accessibilityLabel = "Connection Options"
        item.accessibilityIdentifier = "connect-apps.options"
        navigationItem.rightBarButtonItem = item
    }

    @MainActor required dynamic init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = HQPalette.groupedPage
        ListBarAppearance.pinTitle(in: self, grouped: true)   // the header is the page's grey, not a white band
        model.start()
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        router.navigation = navigationController
        model.presenter = self
        model.appeared()
    }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        model.disappeared()
    }

    private func open(_ id: String) {
        guard let navigationController else { return }
        // A sign-in that ends on the app's own page updates it in place.
        if let page = navigationController.topViewController as? ConnectAppPageController, model.isPage(page.id, for: id) { return }
        guard navigationController.topViewController === self || navigationController.topViewController is ConnectAppPageController else { return }
        navigationController.pushViewController(ConnectAppPageController(model: model, id: id, router: router), animated: true)
    }

    private func menuItems() -> [UIMenuElement] {
        let bots = model.capabilities.pickerBots
        var items: [UIMenuElement] = []
        if bots.count > 1 {
            items.append(UIMenu(title: "Connect for", options: .displayInline, children: bots.map { bot in
                UIAction(title: bot.name, state: bot.id == model.capabilities.profile ? .on : .off) { [weak self] _ in self?.model.choose(bot) }
            }))
        }
        var more = [UIAction(title: "Servers and Connectors", image: UIImage(systemName: "powerplug")) { [weak self] _ in
            guard let self else { return }
            self.router.push(CapabilitiesViewController(services: self.model.services, profile: self.model.capabilities.profile, tab: .connectors))
        }]
        if ConnectAppsFeature.isOn, model.composio.phase == .ready {
            more.append(UIAction(title: "Composio Settings", image: UIImage(systemName: "key")) { [weak self] _ in
                guard let self else { return }
                self.router.push(ConnectAppsScreens.makeRoot(services: self.model.services))
            })
        }
        items.append(UIMenu(options: .displayInline, children: more))
        return items
    }
}

struct ConnectAppsListView: View {
    @Bindable var model: ConnectAppsList
    let input: BotChatInput
    @State private var shown = 60

    private var search: String { model.query.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var filtering: Bool { !search.isEmpty || !model.category.isEmpty || model.browsing }

    var body: some View {
        let results = filtering ? results : []
        List {
            if model.readOnly {
                Section { Text("This gateway is read-only. You can browse apps here.").foregroundStyle(Color.hqLabel2) }
            }
            if filtering {
                found(results)
            } else if model.loading {
                Section { ForEach(0..<6, id: \.self) { _ in SkeletonLine() } } header: { HQSectionLabel { Text("Connect Apps") } }
            } else {
                home
            }
        }
        .hqGroupedPage()
        .listStyle(.insetGrouped)
        .hqMacForm(settings: true)
        .accessibilityIdentifier("connect-apps.list")
        .refreshable { await model.refresh() }
        .onChange(of: model.input, initial: true) { _, input in model.rebuild(input) }
        .onChange(of: search) { shown = 60 }
        .task(id: [search, model.category, String(shown)]) { await model.findCommunity(search, limit: shown) }
        .onChange(of: first(results)?.id, initial: true) {
            input.onChange = { [weak model] text in if model?.query != text { model?.query = text } }
            input.firstMatch(first(results)) { model.open($0) }
        }
        .onChange(of: model.query, initial: true) { input.showSearchResults(for: model.query) }
        .sheet(item: $model.setup) { app in ConnectAppSetupSheet(model: model, app: app) }
    }

    private var results: [AppEntry] {
        let rows = model.category.isEmpty ? model.apps : model.apps.filter { $0.category == model.category }
        return AppDirectory.oneEach(search.isEmpty ? AppDirectory.sorted(rows) : AppDirectory.search(rows, search))
    }

    private func first(_ results: [AppEntry]) -> AppEntry? { search.isEmpty ? nil : results.first ?? model.community.first }

    @ViewBuilder private var home: some View {
        if keyIssue {
            Section { keyRow } header: { HQSectionLabel { Text("Needs attention") } }
        }
        if let managed = model.managed, managed.phase == .signedOut, !model.readOnly {
            Section {
                NousAccountBox(nous: managed.nous, botName: model.botName, unavailable: false, readOnly: model.readOnly)
                    .task {
                        managed.nous.presenter = model.presenter
                        await managed.nous.refresh(profile: managed.profile)
                    }
            } header: { HQSectionLabel { Text("Nous") } }
        }
        if !model.mine.isEmpty {
            Section { ForEach(model.mine, content: row) } header: { HQSectionLabel { Text("Your apps") } }
        }
        if !model.ideas.isEmpty {
            Section { ForEach(model.ideas, content: idea) } header: { HQSectionLabel { Text("Things \(model.botName) could do") } }
        }
        if !model.popular.isEmpty {
            Section { ForEach(model.popular, content: row) } header: { HQSectionLabel { Text("Popular") } }
        }
        Section {
            if model.composio.connectedError != nil || composioFailed {
                Button("Some Composio apps couldn’t be checked. Try again.") { Task { await model.refresh() } }
                    .foregroundStyle(Color.hqTint)
            }
            Button { model.browsing = true } label: {
                BrowseRowLabel(title: "Browse all apps", count: model.uniqueAppCount)
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("connect-apps.browse")
        }
    }

    private func idea(_ idea: AppDirectory.Idea) -> some View {
        let ready = idea.app.state == .connected
        return Button { if ready { model.ask(String(localized: String.LocalizationValue(idea.text))) } else { model.open(idea.app) } } label: {
            HStack(spacing: dp(12)) {
                ConnectAppMark(app: idea.app, size: 28)
                VStack(alignment: .leading, spacing: dp(2)) {
                    Text(LocalizedStringKey(idea.text)).foregroundStyle(Color.hqLabel)
                    Group { if ready { Text(verbatim: idea.app.name) } else { Text("Connect \(idea.app.name) first") } }
                        .font(Font.hq(.subheadline)).foregroundStyle(Color.hqLabel2)
                }
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.vertical, dp(4))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("connect-apps.idea-\(idea.app.appID)")
    }

    private var composioFailed: Bool { if case .failed = model.composio.phase { true } else { false } }
    /// Composio refused the key saved on this device.
    private var keyIssue: Bool { ConnectAppsFeature.isOn && model.composio.phase == .setup && model.composio.setupNotice?.isError == true }

    private var keyRow: some View {
        HStack(spacing: dp(12)) {
            ConnectorSymbolTile(name: "Composio key", symbol: "key", size: 34)
            VStack(alignment: .leading, spacing: dp(2)) {
                Text("Composio key").foregroundStyle(Color.hqLabel)
                Text("The key stopped working, so its apps can’t be used").font(Font.hq(.subheadline)).foregroundStyle(Color.hqOrange)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button("Update key") {
                model.setup = AppEntry(appID: "", source: .composio, slug: "", name: "", about: "", state: .attention)
            }
            .hqRowActionButtonStyle().disabled(model.readOnly)
            .accessibilityIdentifier("connect-apps.update-key")
        }
        .padding(.vertical, dp(4))
    }

    @ViewBuilder private func found(_ results: [AppEntry]) -> some View {
        Section {
            if !model.categories.isEmpty {
                Picker("Category", selection: $model.category) {
                    Text("All").tag("")
                    ForEach(model.categories, id: \.self) { Text($0).tag($0) }
                }
                .accessibilityIdentifier("connect-apps.category")
            }
            if search.isEmpty {
                Button("Back to apps") { model.browsing = false; model.category = "" }
                    .foregroundStyle(Color.hqTint)
                    .accessibilityIdentifier("connect-apps.popular")
            }
        }
        let community = results.count > shown || model.communityFor != search ? [] : model.community
        let settled = !model.loading && model.communityFor == search
        if !results.isEmpty {
            Section { ForEach(results.prefix(shown), content: row) } header: {
                HQSectionLabel { Text(LocalizedStringKey(!search.isEmpty ? "Best matches" : model.category.isEmpty ? "All apps" : model.category)) }
            }
        }
        if !community.isEmpty {
            Section { ForEach(community, content: row) } header: {
                VStack(alignment: .leading, spacing: dp(3)) {
                    HQSectionLabel { Text("Community") }
                    Text("Made by others, not reviewed by HQ").font(Font.hq(.subheadline)).foregroundStyle(Color.hqLabel2)
                }.textCase(nil)
            }
        }
        if results.count > shown || (!community.isEmpty && model.communityTotal > community.count) {
            Section { Button("Show more apps") { shown += 60 }.foregroundStyle(Color.hqTint) }
        }
        if !search.isEmpty, settled, model.bot != nil {
            Section {
                VStack(alignment: .leading, spacing: dp(3)) {
                    Text("Not here? It can still be done").foregroundStyle(Color.hqLabel)
                    Text("\(model.botName) can try the website in its browser.").font(Font.hq(.subheadline)).foregroundStyle(Color.hqLabel2)
                }
                .fixedSize(horizontal: false, vertical: true)
                Button("Ask \(model.botName) to do it") {
                    model.ask(String(localized: "Use your browser to help me with this: \(search)"))
                }
                .foregroundStyle(Color.hqTint)
                .accessibilityIdentifier("connect-apps.ask")
            }
        }
        if results.isEmpty, community.isEmpty, settled {
            Section { Text("No matching apps").foregroundStyle(Color.hqLabel2).accessibilityIdentifier("connect-apps.none") }
        }
    }

    private func row(_ app: AppEntry) -> some View {
        ConnectAppCell(model: model, app: app) { model.open(app) }
    }
}

/// A community connector never borrows a known app's logo.
struct ConnectAppMark: View {
    let app: AppEntry
    let size: CGFloat
    var body: some View {
        if let key = app.logoKey { AppLogo(slug: key, name: app.name, logo: app.logo, size: dp(size)) }
        else {
            Text(String(app.name.prefix(1)).uppercased()).font(Font.hqSystem(size: dp(size) * 0.5, weight: .semibold)).foregroundStyle(.white)
                .frame(width: dp(size), height: dp(size))
                .background(Color.hqTint, in: RoundedRectangle(cornerRadius: dp(size) * 0.24))
                .accessibilityHidden(true)
        }
    }
}

/// One app: its name opens its page, its button connects it.
struct ConnectAppCell: View {
    @Bindable var model: ConnectAppsList
    let app: AppEntry
    let open: () -> Void

    var body: some View {
        HStack(spacing: dp(12)) {
            Button(action: open) {
                HStack(spacing: dp(12)) {
                    ConnectAppMark(app: app, size: 34)
                    VStack(alignment: .leading, spacing: dp(2)) {
                        Text(app.name).foregroundStyle(Color.hqLabel)
                        if app.by == .community, app.state == .available, let host = app.host {
                            Text(verbatim: host).font(Font.hq(.subheadline)).foregroundStyle(Color.hqLabel2).lineLimit(1)
                        } else {
                            words(app.via, Color.hqLabel2)
                        }
                        detail
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityElement(children: .combine)
            .accessibilityIdentifier("app-row-\(app.id)")
            if app.by == .community, app.state == .available, model.busy != app.id {
                // Connecting waits until the person has seen who runs it.
                Button("Review", action: open).hqRowActionButtonStyle()
                    .accessibilityLabel("Review \(app.name) from \(app.host ?? "")")
                    .accessibilityIdentifier("app-review-\(app.id)")
            } else {
                ConnectAppAction(model: model, app: app, manage: open)
            }
        }
        .padding(.vertical, dp(4))
        // A list starts the line at the first words, which would be the letter of an app without a picture.
        .alignmentGuide(.listRowSeparatorLeading) { _ in dp(34 + 12) }
    }

    @ViewBuilder private var detail: some View {
        if let error = model.errors[app.id] {
            words(error, Color.hqRed)
        } else if model.waiting(app) {
            words("Finish signing in in your browser", Color.hqLabel2)
        } else if let issue = app.issue {
            words(issue, Color.hqOrange)
        } else if app.state == .connected {
            HStack(spacing: dp(4)) {
                Image(systemName: "checkmark.circle").foregroundStyle(Color.hqGreen).accessibilityHidden(true)
                if let account = app.account, !account.isEmpty { Text(verbatim: account) } else { Text("Connected") }
            }
            .font(Font.hq(.subheadline)).foregroundStyle(Color.hqLabel2)
        } else if app.state == .pending {
            words("Sign-in pending", Color.hqLabel2)
        } else if !app.about.isEmpty {
            words(app.about, Color.hqLabel2).lineLimit(2)
        }
    }

    private func words(_ text: String, _ color: Color) -> some View {
        Text(LocalizedStringKey(text)).font(Font.hq(.subheadline)).foregroundStyle(color).fixedSize(horizontal: false, vertical: true)
    }
}

/// The one button beside an app: Connect, Reconnect, Manage, or the way out of a sign-in that waits.
struct ConnectAppAction: View {
    @Bindable var model: ConnectAppsList
    let app: AppEntry
    var wide = false
    var manage: () -> Void = {}

    var body: some View {
        if model.busy == app.id {
            HStack(spacing: dp(8)) {
                if model.canOpenAgain(app) {
                    Button("Open again") { model.openAgain(app) }.hqRowActionButtonStyle()
                        .accessibilityIdentifier("app-open-again-\(app.id)")
                } else {
                    ProgressView()
                }
                if model.waiting(app) {
                    Button { model.cancel() } label: { Image(systemName: "xmark").frame(width: 44, height: 44) }
                        .buttonStyle(.plain).foregroundStyle(Color.hqLabel2)
                        .accessibilityLabel("Cancel sign-in")
                        .accessibilityIdentifier("app-cancel-\(app.id)")
                }
            }
        } else if app.state == .connected || app.state == .pending {
            if !wide {
                Button("Manage", action: manage).hqRowActionButtonStyle()
                    .accessibilityLabel("Manage \(app.name) via \(app.provider)")
                    .accessibilityIdentifier("app-manage-\(app.id)")
            }
        } else if app.state == .off {
            Text("Off").font(Font.hq(.subheadline)).foregroundStyle(Color.hqLabel2)
        } else {
            let again = app.state == .attention
            let button = Button { model.connect(app) } label: {
                Text(again ? "Reconnect" : app.setup ? "Set up" : "Connect").font(Font.hq(wide ? .body : .subheadline, weight: .semibold))
                    .frame(maxWidth: wide ? .infinity : nil, minHeight: wide ? 30 : nil)
            }
            .disabled(model.busy != nil || model.readOnly)
            .accessibilityLabel(again ? "Reconnect \(app.name) via \(app.provider)" : app.setup ? "Set up \(app.name) via Composio" : "Connect \(app.name) via \(app.provider)")
            .accessibilityIdentifier("app-connect-\(app.id)")
            if wide { button.hqProminentButtonStyle() } else { button.hqRowActionButtonStyle() }
        }
    }
}

// MARK: - One-time setup

private struct ConnectAppSetupSheet: View {
    @Bindable var model: ConnectAppsList
    let app: AppEntry
    @State private var allow = true

    var body: some View {
        NavigationStack {
            ConnectAppsSetupView(model: model.composio, selectedApp: app.name.isEmpty ? nil : app.name,
                                 botName: app.name.isEmpty ? nil : model.botName, allow: $allow)
                .task { await model.composio.findGatewayKey() }
                .navigationTitle(app.name.isEmpty ? "Update Composio key" : "Set up Composio")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel") { model.setup = nil }
                            .disabled(model.composio.settingUp)
                            .accessibilityIdentifier("connect-apps.back-to-apps")
                    }
                }
        }
        .interactiveDismissDisabled(model.composio.settingUp)
        .onChange(of: model.composio.settingUp) { _, busy in
            guard !busy, model.composio.phase == .ready else { return }
            if app.name.isEmpty { model.setup = nil } else { model.setupFinished(allow: allow) }
        }
    }
}

// MARK: - One app

final class ConnectAppPageController: UIHostingController<HQScaledRoot<ConnectAppPageView>> {
    let id: String
    private let model: ConnectAppsList

    init(model: ConnectAppsList, id: String, router: SettingsRouter) {
        self.id = id
        self.model = model
        super.init(rootView: HQScaledRoot(ConnectAppPageView(model: model, id: id, router: router)))
        title = model.app(id)?.name
        navigationItem.largeTitleDisplayMode = .never
        rootView.content.host = { [weak self] in self }
    }

    @MainActor required dynamic init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        model.presenter = self
        model.appeared()
    }
}

struct ConnectAppPageView: View {
    @Bindable var model: ConnectAppsList
    let id: String
    let router: SettingsRouter
    var host: () -> UIViewController? = { nil }
    @State private var asking: String?

    var body: some View {
        List {
            if let app = model.app(id) {
                header(app)
                if app.state == .connected { tryIt(app) }
                if app.state != .available { access(app) }
                let others = AppDirectory.otherWays(model.apps, app)
                if !others.isEmpty, model.busy != app.id { otherWays(others) }
            }
        }
        .hqGroupedPage()
        .listStyle(.insetGrouped)
        .hqMacForm(settings: true)
        .accessibilityIdentifier("app-page")
        .onChange(of: model.input) { _, input in model.rebuild(input) }
        .sheet(item: $model.setup) { app in ConnectAppSetupSheet(model: model, app: app) }
    }

    private func header(_ app: AppEntry) -> some View {
        Section {
            VStack(spacing: dp(10)) {
                ConnectAppMark(app: app, size: 72)
                Text(app.name).font(Font.hq(.title2, weight: .hqBold)).foregroundStyle(Color.hqLabel)
                if let host = app.host { quiet(app.via); Text(verbatim: host).font(Font.hq(.subheadline, weight: .medium)).foregroundStyle(Color.hqLabel) }
                else { quiet(app.setup ? "Composio · Project key required" : app.via) }
                if app.state == .available || app.source == .composio { quiet(app.explanation(bot: model.botName)) }
                if model.waiting(app) {
                    quiet("Finish signing in in your browser. HQ notices when you’re done.")
                } else if app.state == .connected {
                    // Not a Label: a list gives a Label's icon a wide column, which strands the tick.
                    HStack(spacing: dp(6)) {
                        Image(systemName: "checkmark").accessibilityHidden(true)
                        if let account = app.account, !account.isEmpty { Text("Connected as \(account)") } else { Text("Connected") }
                    }
                        .font(Font.hq(.subheadline, weight: .medium)).foregroundStyle(Color.hqGreen)
                        .accessibilityElement(children: .combine)
                        .accessibilityIdentifier("app-page.connected")
                } else if let issue = app.issue {
                    Text(LocalizedStringKey(issue)).font(Font.hq(.subheadline)).foregroundStyle(Color.hqOrange)
                } else if app.state == .off {
                    quiet("Turned off. Turn it on under “Account and permissions”.")
                } else if !app.about.isEmpty {
                    quiet(app.about)
                }
                if app.state != .connected || model.busy == app.id {
                    ConnectAppAction(model: model, app: app, wide: true).padding(.top, dp(6))
                }
                if let error = model.errors[app.id] {
                    Text(error).font(Font.hq(.subheadline)).foregroundStyle(Color.hqRed).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("app-page.error")
                }
            }
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .padding(.vertical, dp(8))
            .listRowBackground(Color.clear)
        }
    }

    private func quiet(_ text: String) -> some View {
        Text(LocalizedStringKey(text)).font(Font.hq(.subheadline)).foregroundStyle(Color.hqLabel2).fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private func tryIt(_ app: AppEntry) -> some View {
        if let bot = model.bot {
            Section {
                ForEach(ComposioCatalog.tryIt(slug: app.appID, name: app.name), id: \.self) { prompt in
                    Button {
                        asking = prompt
                        ConnectAppsChat.open(bot: bot, prefill: prompt, from: host()) { asking = nil }
                    } label: {
                        HStack(spacing: dp(12)) {
                            Text(prompt).foregroundStyle(Color.hqLabel).frame(maxWidth: .infinity, alignment: .leading)
                                .fixedSize(horizontal: false, vertical: true)
                            if asking == prompt { ProgressView().accessibilityLabel("Opening Chat") }
                            else { Text("Ask \(bot.name)").font(Font.hq(.subheadline)).foregroundStyle(Color.hqTint) }
                        }
                        .padding(.vertical, dp(4))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(asking != nil)
                }
            } header: { HQSectionLabel { Text("Try it") } }
        }
    }

    private func otherWays(_ apps: [AppEntry]) -> some View {
        Section {
            ForEach(apps) { app in
                Button { model.open(app) } label: {
                    HStack {
                        line(app.via, app.state == .connected ? "Connected" : app.setup ? "Project key required" : "")
                        SettingsChevron()
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("app-other-\(app.id)")
            }
        } header: { HQSectionLabel { Text("Other ways to connect") } }
    }

    @ViewBuilder private func access(_ app: AppEntry) -> some View {
        Section {
            switch app.source {
            case .nous:
                line("Bots", "Every bot signed in to this Nous account")
            case .hermes:
                line("Bots", "Only \(model.botName)")
            case .composio:
                Button { router.push(UIHostingController(rootView: ConnectAppsBotsView(model: model.composio)).titled("Bots")) } label: {
                    HStack {
                        line("Bots", composioBots)
                        SettingsChevron()
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("app-page.bots")
            }
            Button { manage(app) } label: {
                HStack {
                    line("Account and permissions", "Change what bots can do, add an account or disconnect")
                    SettingsChevron()
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("app-page.manage")
        } header: { HQSectionLabel { Text("Access") } }
    }

    private var composioBots: String {
        let on = model.composio.onBots
        if model.composio.allBots { return "All bots" }
        guard let bot = model.bot, !on.contains(where: { $0.id == bot.id }), model.composio.botStates != nil else {
            return ComposioCatalog.nameList(on.map(\.name))
        }
        return on.isEmpty ? "No bot can use it yet. Choose bots" : "\(bot.name) can’t use it yet. Choose bots"
    }

    private func line(_ title: String, _ detail: String) -> some View {
        VStack(alignment: .leading, spacing: dp(2)) {
            Text(LocalizedStringKey(title)).foregroundStyle(Color.hqLabel)
            if !detail.isEmpty {
                Text(LocalizedStringKey(detail)).font(Font.hq(.subheadline)).foregroundStyle(Color.hqLabel2).fixedSize(horizontal: false, vertical: true)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, dp(4))
    }

    private func manage(_ app: AppEntry) {
        switch app.source {
        case .nous:
            router.push(ManagedAppController(model: model.capabilities, slug: app.slug, router: router))
        case .hermes:
            guard let server = model.capabilities.servers?.first(where: { $0.name == app.slug }) else { return }
            router.push(ConnectorPageController(model: model.capabilities, server: server, router: router))
        case .composio:
            guard let toolkit = model.composio.connected?.first(where: { $0.slug == app.slug }) else { return }
            router.push(ConnectAppController(model: model.composio, toolkit: toolkit) { [router] in router.push($0) })
        }
    }
}
