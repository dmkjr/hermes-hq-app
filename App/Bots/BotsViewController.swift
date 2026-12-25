// The Bots tab (spec 02 §6–7, spec 06 §6): pinned tiles, sections, rows, Hidden at the bottom. A collection view
// with a compositional layout and a diffable data source; roster changes apply as animated snapshots and changed
// rows are reconfigured in place, so nothing flashes.

import SwiftUI
import UIKit

/// The completion and watchdog belong to a particular pull, never to a list redraw.
@MainActor final class ListPullCycle {
    private var generation = 0
    private weak var scroll: UIScrollView?
    private var releasePending = false

    func begin(_ scroll: UIScrollView, timeout: TimeInterval = 8) -> Int {
        generation &+= 1
        self.scroll = scroll
        releasePending = false
        let token = generation
        DispatchQueue.main.asyncAfter(deadline: .now() + timeout) { [weak self] in self?.finish(token) }
        return token
    }

    func finish(_ token: Int) {
        guard token == generation, let scroll, !releasePending else { return }
        if scroll.isDragging {
            releasePending = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.016) { [weak self] in
                guard let self, token == self.generation else { return }
                self.releasePending = false
                self.finish(token)
            }
            return
        }
        self.scroll = nil
        scroll.refreshControl?.endRefreshing()
    }

    func finishCurrent() { finish(generation) }
}

/// [botslist] Filter › Show and Activity for this run of the app. A gateway switch rebuilds the tabs
/// (`MainTabController.gatewayDidSwitch`); the filters picked on the list carry over it, as the web list keeps Activity
/// when its Gateway choice changes (`S/ui-bots/roster-filters.ts`, parity §3 L240). Signing out clears them.
@MainActor enum BotsFilterMemory {
    static var activity: BotActivityFilter = .all
    static var kind: BotKindFilter = .all
    static func reset() { activity = .all; kind = .all }
}

final class BotsViewController: UIViewController, UICollectionViewDelegate, UISearchResultsUpdating {
    private let services: any AppServices
    private let makeChat: (any ChatSessionModel) -> UIViewController
    /// Called when the roster changes (`services.onBotsChange`), even while the list is off screen: the tab controller
    /// updates its badges and the Sessions rows (which show their owner's name and head).
    var onDataChange: (() -> Void)?
    #if targetEnvironment(macCatalyst)
    /// [bots-rail] A room changed (its unread mark, a pin, a new room): the Mac's folded rail draws rooms too.
    var onRoomsChange: (() -> Void)?
    #endif

    /// [m9/ipad] The placeholder beside the list drops "Choose an item" while the list is empty; it hears when that flips.
    /// UIKit's `contentUnavailableConfiguration` can't be overridden (it lives in an extension), so writes go through here.
    private var emptyConfiguration: (any UIContentConfiguration)? {
        get { BackdropState.unwrap(contentUnavailableConfiguration) }
        set {
            let flipped = (contentUnavailableConfiguration == nil) != (newValue == nil)
            #if targetEnvironment(macCatalyst)
            // [mac] Mac polish #4: the right pane shows this state itself (the list is folded into the sidebar), so a
            // change from one state to another (Couldn’t Load Bots to No Bots Yet, a new reason) reaches it too.
            let changed = flipped || Self.words(of: BackdropState.unwrap(contentUnavailableConfiguration)) != Self.words(of: newValue)
            #else
            let changed = flipped
            #endif
            contentUnavailableConfiguration = BackdropState.wrap(newValue)   // [backdrop-cards] a soft card on Soft Cards
            guard changed else { return }
            NotificationCenter.default.post(name: DetailPlaceholderViewController.listStateChanged, object: self)
        }
    }

    #if targetEnvironment(macCatalyst)
    /// [mac] What an empty state says: its title, its line and its button's title.
    private static func words(of state: (any UIContentConfiguration)?) -> [String?] {
        guard let state = state as? UIContentUnavailableConfiguration else { return [] }
        return [state.text, state.secondaryText, state.button.title]
    }
    #endif

    nonisolated private enum Section: Hashable, Sendable { case list(BotListSectionID), tileShortcuts, loading, token, notice }
    nonisolated private enum Item: Hashable, Sendable {
        case tile(String), row(String), header(BotListSectionID), skeleton(Int)
        case notice(String)          // [offline] the slow-load or stale-list card ("slow" / "stale"), spec 3x-offline §4
        case token(String)           // the filter token under the bar (what it names)
        case hint(String)            // settings stream: an empty user section's hint row (section id)
        case room(String), roomTile(String)   // [groups] a group chat's row or pinned tile (room key)
        case chat(String)            // [chats-under] one of a bot's chats under its row (bot id + U+001F + session id)
        case more(String)            // [chats-under] "N more" under a bot's chats (bot id)
        // [all-gateways] Multi-gateway items keyed by ScopedBotKey / ScopedRoomKey wireKey (and gateway accountId for status row).
        case scopedTile(String), scopedRow(String), scopedRoom(String), scopedRoomTile(String), gatewayStatus(String)
    }

    private(set) var collectionView: UICollectionView!
    private var dataSource: UICollectionViewDiffableDataSource<Section, Item>!
    private var botsByID: [String: Bot] = [:]
    private var sections: [BotListSection] = []
    /// Collapsed sections, for this session only (Hidden starts collapsed, `HB/hidden-bots.ts`).
    private var collapsed: Set<BotListSectionID> = {
        #if DEBUG
        if UserDefaults.standard.bool(forKey: "HQDebugShowHidden") { return [] }   // Show Hidden Bots at launch, for pictures
        #endif
        return [.hidden]
    }()
    private var query = ""
    /// Filter › Activity (`S/ui-bots/filter-token.ts`), for this session.
    private(set) var activity: BotActivityFilter = BotsFilterMemory.activity { didSet { BotsFilterMemory.activity = activity } }
    /// [groups] Filter › Show (All, Bots, Group Chats), the rooms by key, and the Group Chats header's count.
    private(set) var kind: BotKindFilter = BotsFilterMemory.kind { didSet { BotsFilterMemory.kind = kind } }
    /// [bots-groupby] Filter › Group By: Sections, or None (one list by activity).
    private(set) var groupBy: BotGroupBy = BotGroupBy.saved { didSet { BotGroupBy.saved = groupBy } }
    private var roomsByID: [String: GroupRowModel] = [:]
    /// [chats-under] A chat and its appearance in this bot's list, by item key.
    private var chatRows: [String: (session: SessionSummary, first: Bool, last: Bool, showsPin: Bool)] = [:]
    /// [spring-drop] Files dragged in from outside the app: a bot's row (or a chat under it) held under them opens it.
    private(set) lazy var fileDrop: SessionFileDrop = {
        let drop = SessionFileDrop(list: collectionView)
        drop.target = { [weak self] point in self?.fileDropTarget(at: point) }
        return drop
    }()

    #if DEBUG
    /// [spring-drop] `SpringDropDebugHook`: the middle of `id`'s row in the list, once it is drawn.
    func debugRowCenter(_ id: String) -> CGPoint? {
        guard isViewLoaded, view.window != nil, let dataSource, let path = dataSource.indexPath(for: .row(id)),
              let cell = collectionView.cellForItem(at: path) else { return nil }
        return CGPoint(x: cell.frame.midX, y: cell.frame.midY)
    }
    #endif

    /// [spring-drop] The bot's row (its own chat) or a chat under it at `point` in the list, for a file drag.
    private func fileDropTarget(at point: CGPoint) -> SessionFileDrop.Target? {
        guard let path = collectionView.indexPathForItem(at: point), let item = dataSource.itemIdentifier(for: path),
              let cell = collectionView.cellForItem(at: path) else { return nil }
        switch item {
        case .row(let id), .tile(let id):
            guard let bot = botsByID[id] else { return nil }
            return SessionFileDrop.Target(key: "bot:" + id, view: cell, rect: cell.bounds.insetBy(dx: dp(6), dy: dp(2)), cornerRadius: dp(14),
                                          chat: .botChat(profile: bot.id), open: { [weak self] in self?.open(id) })
        case .chat(let key):
            guard let session = chatRows[key]?.session else { return nil }
            return SessionFileDrop.Target(key: "chat:" + key, view: cell, rect: cell.bounds.insetBy(dx: dp(6), dy: 1), cornerRadius: dp(12),
                                          chat: .session(profile: session.profile, id: session.id),
                                          open: { [weak self] in
                                              guard let self else { return }
                                              self.push(self.services.chat(for: session))
                                          })
        default:
            return nil
        }
    }
    private var moreCounts: [String: Int] = [:]
    private struct ChatLists {
        var automatic: [String: [SessionSummary]] = [:]
        var shortcuts: [String: [SessionSummary]] = [:]

        func pick(_ id: String) -> (shown: [SessionSummary], more: Int) {
            BotChatsUnder.pick(automatic[id] ?? [], bot: id, choice: BotChatsPrefs.choice(for: id), shortcuts: shortcuts[id] ?? [])
        }
    }
    private var chatLists = ChatLists()

    private func currentChatLists() -> ChatLists {
        let shortcuts = (services as? SessionsServices)?.sessionStore?.botShortcutRows ?? []
        let rows: [SessionSummary]
        if let app = Self.drawerApp(services), BotChatsPrefs.inUse {
            // The count on “N more” should agree with what opens, even with background runs enabled.
            rows = Self.drawerChats(app)
        } else {
            rows = services.sessionsOutsideKeptProjects
        }
        return ChatLists(automatic: Dictionary(grouping: rows, by: \.profile),
                         shortcuts: Dictionary(grouping: shortcuts, by: \.profile))
    }
    private var groupBlockCount = 0
    /// Accessibility sizes with pins past the six: the faces shown as rows under the Pinned header (`reload`).
    private var foldedTileCount = 0
    private var groups: (any GroupServices)? { services as? GroupServices }
    /// The trailing capsule: Filter, Search, + (shared with Sessions, whose third button is the pencil).
    private(set) var bar: PageBarCapsule!
    /// [bots-plus] What the + makes, for VoiceOver and the Mac's pointer tip: the bar's + and the Mac rail's + say the same.
    var createLabel: String { services is GroupServices ? "New Bot, Group Chat or Section" : "New Bot or Section" }   // [groups]
    func openSearchFromKeyboard() { bar?.openSearch() }   // [m9/ipad] Command-F
    private let searchController = UISearchController(searchResultsController: nil)
    private var signatures: [Item: Int] = [:]
    /// The rows wearing the working ring, whose hairlines the list hides.
    private var ringedRows: Set<Item> = []
    private let pull = ListPullCycle()
    private var reloadPending = false
    /// The roster changed while the list was off screen; reloaded when it comes back.
    private(set) var needsReload = false
    /// [perf] A reload is waiting for the navigation transition in flight to end (one per transition).
    private var reloadAfterTransition = false
    // [offline] §4.1: when the skeleton came on show, and whether the slow delay has passed (the slow card).
    private lazy var slowDelay = HQDelayedShow(after: RosterStateCopy.slowAfter, onShow: { [weak self] in
        guard let self else { return }
        HQAnnounce.say(RosterStateCopy.slowLoad)
        if self.view.window == nil { self.needsReload = true } else { self.reload(animated: true) }
    })
    private var slowShown: Bool { slowDelay.isShown }
    /// [offline] §4.2: when Try Again was tapped; its read is out until a newer failure (or a good list) arrives.
    private var noticeRetryAt: Date?
    private var noticeRetrying: Bool {
        guard let tapped = noticeRetryAt, let failure = rosterStates?.rosterFailure else { return false }
        return failure.at < tapped
    }
    private var timeObserver: NSObjectProtocol?
    private var lookObserver: NSObjectProtocol?
    private var styleObserver: NSObjectProtocol?   // [chats-under]
    private var ringObserver: NSObjectProtocol?    // [working-ring]
    private var allGatewaysObserver: NSObjectProtocol?   // [all-gateways]
    private var gatewayGroupsObserver: NSObjectProtocol? // [all-gateways]
    private var gatewayFocusObserver: NSObjectProtocol?  // [all-gateways]
    private var gatewayPoolObserver: UUID?               // [all-gateways]
    private var muteObserver: UUID?
    /// [all-gateways] Latest multi-gateway roster snapshot when All Gateways Together is active (nil when off).
    private var unifiedRoster: UnifiedGatewayRoster?

    /// Menus and confirmations are presented outside the bot's gateway section.
    func actionName(for bot: Bot) -> String {
        guard let id = services.account?.id, let unifiedRoster else { return bot.name }
        let key = ScopedBotKey(accountId: id, profile: bot.id)
        return unifiedRoster.botsByWireKey[key.wireKey]?.actionName ?? bot.name
    }

    private var appModel: AppModel? { services as? AppModel }
    private var isAllGatewaysActive: Bool { appModel?.isAllGatewaysActive ?? false }
    /// Settings stream (1x-settings §5): menus, swipes, sections, drag and drop, the + and Settings buttons.
    private(set) var organizer: BotsOrganizer?
    /// Settings stream (1x-settings §4.6): the gateway switcher on the title.
    private var titleSwitcher: GatewayTitleSwitcher?

    /// [more-bots] A tester, 2026-11-14: with the Bots tab turned off (Settings › Tabs) there was no way back to
    /// the list, and the main bot's chat (where a plugin update's restart is asked) could only be reached from it. More
    /// then lists Bots, and this is that page: the same list, pushed on More's stack, where its chats open too. [mac]
    /// On the Mac, which has no More and whose sidebar loses the bots with the place, it is the first of Tools. The
    /// tab's own list stays the one the roster and the rooms report to (`services.onBotsChange` has one listener) and
    /// the one everything else opens chats through; it passes each change on to the copies (`setNeedsReload`).
    let inMore: Bool
    private static let moreCopies = NSHashTable<BotsViewController>.weakObjects()
    #if DEBUG
    /// `-HQPagesBotsCopyOpen` (PagesDebug): the copies alive now.
    static var copies: [BotsViewController] { moreCopies.allObjects }
    #endif

    init(services: any AppServices, makeChat: @escaping (any ChatSessionModel) -> UIViewController, inMore: Bool = false) {
        self.services = services
        self.makeChat = makeChat
        self.inMore = inMore
        super.init(nibName: nil, bundle: nil)
        title = "Bots"
        if !inMore {
            services.onBotsChange = { [weak self] in
                self?.onDataChange?()
                self?.setNeedsReload()
                self?.openPendingIfReady()      // [botslist] a pick that waited for the roster
                for copy in Self.moreCopies.allObjects { copy.openPendingIfReady() }   // [more-bots]
            }
            groups?.onGroupsChange = { [weak self] in
                self?.setNeedsReload()   // [groups] a room changed
                #if targetEnvironment(macCatalyst)
                self?.onRoomsChange?()   // [bots-rail] the folded rail's rooms too
                #endif
            }
        }
        // Inline: the large title sits on the bar row beside its buttons (owner: the separate title row put the list too low).
        // [more-bots] A page pushed on More has the bar's own title beside Back, as Jobs there.
        navigationItem.largeTitleDisplayMode = inMore ? .never : .inline
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        hqPlaceMacEmptyTitle()   // [mac] Stress test 2026-10-28 round 7: the title level with the detail placeholder's
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = HQPalette.listPanel   // [portal] the desktop's panel on the Mac; `panePage` elsewhere
        if DeviceWord.isMac { PortalGrainView.install(.panel, in: view) }
        collectionView = UICollectionView(frame: view.bounds, collectionViewLayout: makeLayout())
        collectionView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        collectionView.backgroundColor = HQPalette.listPanelRows
        collectionView.delegate = self
        collectionView.alwaysBounceVertical = true
        collectionView.keyboardDismissMode = .onDrag
        collectionView.accessibilityIdentifier = "bots.list"
        // The bar holds the large title and the trailing capsule: clear, with the soft edge, over this list
        // (`ListBarAppearance`), as every tab's.
        ListBarAppearance.apply(to: navigationItem)
        view.addSubview(collectionView)
        ListBarAppearance.pinTitle(in: self, softEdgeAround: collectionView)
        // [backdrop] Theme › App Background. [soft-cards] A section's name draws with a card's room on one: again as that flips.
        PageBackdrop.install(in: self, clearing: [collectionView]).onCardsChange = { [weak self] in BackdropCards.redraw(self?.dataSource) }

        let refresh = UIRefreshControl()
        refresh.addAction(UIAction { [weak self] _ in self?.pulledToRefresh() }, for: .valueChanged)
        collectionView.hqInstallRefresh(refresh)

        // One capsule top right. The search field stays folded away until the magnifier opens it.
        searchController.searchResultsUpdater = self
        searchController.obscuresBackgroundDuringPresentation = false
        searchController.searchBar.placeholder = DeviceWord.isMac ? "Search Bots" : "Search"   // [mac] stress test #66
        searchController.searchBar.searchTextField.accessibilityIdentifier = "bots.search.field"
        let hasOrganizer = services is SettingsServices
        bar = PageBarCapsule(host: self, configuration: .init(
            page: "bots",
            filterMenu: { [weak self] in
                Haptics.play(.selection)
                return self?.filterMenu() ?? []
            },
            search: searchController,
            // [bots-plus] A + for what Bots makes (New Bot, New Group Chat, New Section…), not the pencil: the pencil
            // always means a new chat, as on Sessions (owner 2026-11-03, menu review #3). Same menu, same order; the id
            // stays "bots.compose" (the capsule's third button), which the UI tests use.
            compose: hasOrganizer ? .menu({ [weak self] in self?.organizer?.composeMenu() ?? [] }) : nil,
            composeLabel: createLabel,
            composeSymbol: "plus"))
        bar.install()   // [filters-only] Filter stays on the bar, whatever the list (`updateBar`)
        if usesChatDrawer {
            // Keep Filter, Search and + in their familiar places. A symbol fits beside the gateway title even
            // in a narrow list pane, and opens the same chat list when the swipe is assigned to something else.
            let chats = UIBarButtonItem(image: UIImage(systemName: "bubble.left.and.bubble.right"),
                                        primaryAction: UIAction { [weak self] _ in self?.openAllChats(of: nil) })
            chats.accessibilityIdentifier = "bots.all-chats"
            chats.accessibilityLabel = "All Chats"
            chats.accessibilityHint = "Shows chats for all bots on the current gateway."
            navigationItem.rightBarButtonItems = (navigationItem.rightBarButtonItems ?? []) + [chats]
        }
        // [bots-plus] On the Mac a + is hairline strokes: one weight step heavier, as Jobs' + (#58), so it reads as heavy
        // as the Filter and the magnifier beside it. Nothing changes on the iPhone or iPad.
        if let plus = bar.composeItem { DesktopBars.markThin(plus) }

        if let settings = services as? SettingsServices {
            // Settings stream: compose, menus, drag and drop, the gateway switcher.
            let organizer = BotsOrganizer(host: self, services: services, settings: settings)
            self.organizer = organizer
            collectionView.dragDelegate = organizer
            collectionView.dropDelegate = organizer
            #if DEBUG
            // UI tests that only long-press turn drag off (`-HQDebugNoDrag YES`): XCUITest waits on the pending lift.
            collectionView.dragInteractionEnabled = !UserDefaults.standard.bool(forKey: "HQDebugNoDrag")
            #else
            collectionView.dragInteractionEnabled = true
            #endif
            if !inMore {   // [more-bots] the gateway switcher is on the tabs' titles; a page under More has Back
                let switcher = GatewayTitleSwitcher(host: self, services: services, settings: settings, baseTitle: "Bots")
                switcher.onDeactivate = { [weak self] in self?.updateSubtitle() }
                titleSwitcher = switcher
            }
        } else if !inMore {
            let account = UIBarButtonItem(image: UIImage(systemName: "person.crop.circle"),
                                          primaryAction: UIAction { [weak self] _ in self?.showAccount() })
            account.accessibilityLabel = "Account"
            navigationItem.leftBarButtonItem = account
        }

        configureDataSource()
        if inMore {
            Self.moreCopies.add(self)   // [more-bots] the tab's list hears the roster and the rooms, and tells this one
        }
        // A mute set or ended (here, in Bot Info, or by its time running out): the rows' bells.
        muteObserver = BotMuteCenter.shared.observe { [weak self] in self?.setNeedsReload(animated: false) }
        // Midnight (and clock or zone changes): "11:58 PM" becomes "Yesterday". Only rows whose time string changed
        // are reconfigured. Posted on main; a block observer anyway.
        timeObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.significantTimeChangeNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.setNeedsReload(animated: false) }
        }
        // Desktop Look on or off, or Top Edge Soft or Hard: the first section's top gap follows them (`openingGap`).
        var edge = TopEdgeStyle.current
        // [chats-under] Settings › Appearance › Chats Under Bots changed the line's style: the chats redraw.
        styleObserver = NotificationCenter.default.addObserver(forName: BotChatsStyle.changed, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.setNeedsReload(animated: false) }
        }
        // [working-ring] Working Ring on or off: the hairlines beside a working row are asked again (the ring itself
        // follows the switch on its own, `WorkingRingGate`).
        ringObserver = NotificationCenter.default.addObserver(forName: WorkingRing.didChange, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.setNeedsReload(animated: false) }
        }
        // [all-gateways] Reload both this list and the Mac sidebar when All Gateways mode, gateway order/collapse,
        // focused gateway, or any secondary pooled gateway changes.
        allGatewaysObserver = NotificationCenter.default.addObserver(forName: AllGatewaysMode.didChange, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.onDataChange?()
                self?.reload(animated: true)
            }
        }
        gatewayGroupsObserver = NotificationCenter.default.addObserver(forName: GatewayGroupPrefs.didChange, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.onDataChange?()
                self?.reload(animated: true)
            }
        }
        gatewayFocusObserver = NotificationCenter.default.addObserver(forName: .hqGatewayDidFocus, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.onDataChange?()
                self?.reload(animated: false)
            }
        }
        if let appModel {
            gatewayPoolObserver = appModel.gatewayPool.observe { [weak self] in
                guard let self, self.isAllGatewaysActive else { return }
                self.onDataChange?()
                self.setNeedsReload()
            }
        }
        lookObserver = NotificationCenter.default.addObserver(forName: Theme.didChange, object: nil, queue: .main) { [weak self] note in
            let look = note.userInfo?["look"] as? Bool == true
            MainActor.assumeIsolated {
                guard let self else { return }
                let edgeChanged = TopEdgeStyle.current != edge
                edge = TopEdgeStyle.current
                // Chat rows' highlight insets track the bot face's column (`BotChatsMetrics.textX`), which moves with look, density and UI scale.
                for cell in self.collectionView.visibleCells { cell.setNeedsUpdateConfiguration() }
                guard look || edgeChanged else { return }
                self.collectionView.collectionViewLayout.invalidateLayout()
            }
        }
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (vc: BotsViewController, previous) in
            if previous.preferredContentSizeCategory.isAccessibilityCategory
                != vc.traitCollection.preferredContentSizeCategory.isAccessibilityCategory {
                vc.reload(animated: false)
            }
        }
        reload(animated: false)
    }

    isolated deinit {
        if let timeObserver { NotificationCenter.default.removeObserver(timeObserver) }
        if let lookObserver { NotificationCenter.default.removeObserver(lookObserver) }
        if let ringObserver { NotificationCenter.default.removeObserver(ringObserver) }
        if let styleObserver { NotificationCenter.default.removeObserver(styleObserver) }
        if let allGatewaysObserver { NotificationCenter.default.removeObserver(allGatewaysObserver) }
        if let gatewayGroupsObserver { NotificationCenter.default.removeObserver(gatewayGroupsObserver) }
        if let gatewayFocusObserver { NotificationCenter.default.removeObserver(gatewayFocusObserver) }
        if let gatewayPoolObserver { appModel?.gatewayPool.stopObserving(gatewayPoolObserver) }
        if let muteObserver { BotMuteCenter.shared.stopObserving(muteObserver) }
    }

    // [presence] The rows' browser lines are read from the plugin's list only while the list is on screen
    // (docs/spec/3x-presence.md §5.2).
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        PresenceHooks.botsListShown?(self, true)
        if inMore { services.setBotsListShown(true) }
        prioritizeVisibleDetails()
        schedulePeek()
    }

    private func prioritizeVisibleDetails() {
        guard viewIfLoaded?.window != nil, let store = (services as? AppModel)?.botStore, store.phase == .slim else { return }
        // Diffable applies a new roster on the next layout pass.
        DispatchQueue.main.async { [weak self, weak store] in
            guard let self, self.viewIfLoaded?.window != nil else { return }
            store?.prioritizeVisibleDetails(self.collectionView.indexPathsForVisibleItems.sorted().compactMap { path in
                switch self.dataSource.itemIdentifier(for: path) {
                case .row(let id), .tile(let id): return id
                default: return nil
                }
            })
        }
    }

    // MARK: - One-time swipe peek [botslist] (parity §3 L161, docs/spec/3x-botslist.md §6)

    /// The first trailing action of a bot row is Mute (`BotsOrganizer.trailingActions`): its colour and bell show.
    private let swipePeek = SwipePeek(key: SwipePeek.botsKey, markerId: "bots.peek", revealColor: .systemIndigo, symbol: "bell.slash.fill")

    /// Once per install, the first ordinary row (not a tile, not hidden, not a group chat) hints at its swipe actions.
    private func schedulePeek() {
        guard organizer != nil, isViewLoaded else { return }
        swipePeek.schedule(in: self, collectionView: collectionView, ready: { [weak self] in
            guard let self else { return false }
            return self.query.isEmpty && !self.searchController.isActive && !self.collectionView.isEditing
        }, rows: { [weak self] in
            guard let self else { return [] }
            return self.collectionView.indexPathsForVisibleItems.sorted().compactMap { path in
                guard case .row(let id) = self.dataSource.itemIdentifier(for: path), self.botsByID[id]?.hidden == false else { return nil }
                return self.collectionView.cellForItem(at: path) as? UICollectionViewListCell
            }
        })
    }

    /// A finger on the list ends a peek in flight at once.
    func scrollViewWillBeginDragging(_ scrollView: UIScrollView) { swipePeek.cancel() }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        PresenceHooks.botsListShown?(self, false)
        if inMore { services.setBotsListShown(false) }
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        if needsReload {
            // [perf] A pop back to a list already showing rows reloads once the slide has landed (the changed rows
            // animate in then), not in the pop's first frame. A first showing, a tab switch, an unanimated pop and
            // the skeleton or an empty list reload in place, so a wrong state never slides in.
            let snapshot = dataSource.snapshot()
            if animated, let coordinator = transitionCoordinator, snapshot.numberOfItems > 0,
               !snapshot.sectionIdentifiers.contains(.loading) {
                reloadWhenTransitionEnds(coordinator)
            } else {
                reload(animated: false)
            }
        }
        // As a table view controller does: the row you came back from fades its highlight with the pop.
        guard !paneKeepsSelection, let selected = collectionView.indexPathsForSelectedItems, !selected.isEmpty else { return }
        if let coordinator = transitionCoordinator {
            coordinator.animate(alongsideTransition: { _ in
                selected.forEach { self.collectionView.deselectItem(at: $0, animated: true) }
            }, completion: { context in
                if context.isCancelled { selected.forEach { self.collectionView.selectItem(at: $0, animated: false, scrollPosition: []) } }
            })
        } else {
            selected.forEach { collectionView.deselectItem(at: $0, animated: animated) }
        }
    }

    // MARK: - Layout

    private func makeLayout() -> UICollectionViewLayout {
        let layout = BackdropCardLayout { [weak self] index, environment in   // [soft-cards] one card behind joined sections
            guard let self, let section = self.dataSource?.sectionIdentifier(for: index) else { return nil }
            let large = environment.traitCollection.preferredContentSizeCategory.isAccessibilityCategory
            // [backdrop-cards] On Soft Cards the pinned faces and the rows right under them are one card.
            let snapshot = self.dataSource.snapshot()
            // The pinned bots (faces, or rows at accessibility sizes) and the bots' rows after them.
            func isPinned(_ at: Int) -> Bool {
                guard at >= 0, at < snapshot.numberOfSections, case .list(.tiles) = snapshot.sectionIdentifiers[at] else { return false }
                return true
            }
            // The bots in no section, which follow the pinned ones with no title between: the two are one card. A
            // section with a name of its own ("Work") is a card of its own, and the pinned bots then are too.
            func isLoose(_ at: Int) -> Bool {
                guard at >= 0, at < snapshot.numberOfSections, case .list(.unassigned) = snapshot.sectionIdentifiers[at] else { return false }
                return true
            }
            if case .list(.tiles) = section, !large {
                return self.tileSection(environment, count: snapshot.numberOfItems(inSection: section),
                                        first: index == 0, joinBelow: isLoose(index + 1))
            }
            // [mac-audit] Owner 2026-11-02 #9: bots in no section after a section's rows (or its folded header) stand
            // apart, as the rail draws a rule before them; with no header they read as the last section's ("Notes"
            // under "Work"). Spec 02 §7: they keep no header of their own.
            var apart = false
            if DeviceWord.isMac, case .list(.unassigned) = section, index > 0,
               case .list(let above)? = self.dataSource?.sectionIdentifier(for: index - 1) {
                switch above { case .pinned, .user: apart = true; default: break }
            }
            let list = self.listSection(environment, first: index == 0, apart: apart)
            // [backdrop-cards] The bots' and group chats' sections; the filter token and the notices stay as they are.
            if case .list = section {
                var join: BackdropCards.Join = isPinned(index - 1) && isLoose(index) ? .above : []
                if isPinned(index), isLoose(index + 1) { join.insert(.below) }
                // A group chat's faces end 3 pt over where a bot's face does (1 pt in Compact): that much less under a card's last one.
                var lastIsRoom = false
                let count = self.collectionView.numberOfItems(inSection: index)
                if count > 0, case .room? = self.dataSource?.itemIdentifier(for: IndexPath(item: count - 1, section: index)) { lastIsRoom = true }
                BackdropCards.card(list, on: BackdropCards.on(self), join: join, extraBottom: lastIsRoom && !join.contains(.below) ? (Density.compact ? -1 : -3) : 0)
            }
            return list
        }
        BackdropCards.register(in: layout)   // [backdrop-cards]
        return layout
    }

    /// Three columns, gaps 12 pt down and 4 pt across, 4 pt above and 8 pt below; one or two tiles sit centred.
    /// `first`: the tiles open the list, so they start `openingGap` down, clear of the bar's soft edge (owner 2026-10-19 and
    /// 2026-10-20: the blur sat over the tops of the pinned faces; the edge follows the bar and can't be shortened; at
    /// 24 pt its fade still reached 3 pt into the faces). Desktop Look's bar is solid, with no fade to clear.
    /// The room above the list's first block: 40 pt clears the soft edge's fade; the hard edge stops on a straight line
    /// at the bar, so 16 pt is enough there (owner 2026-11-04: use the room the hard bar freed).
    /// Room above the list's first block: on Mac `macCanvas` already gives `canvasTopInset` above the bar, so
    /// `MacInset.top` (16 pt) avoids overly tall blank space; on iPhone/iPad keep 40 pt for the soft edge fade.
    private static var openingGap: CGFloat {
        if DeviceWord.isMac { return MacInset.top }
        return TopEdgeStyle.current == .hard ? 16 : 40
    }

    private func tileSection(_ environment: NSCollectionLayoutEnvironment, count: Int, first: Bool, joinBelow: Bool = false) -> NSCollectionLayoutSection {
        // [mac] The faces centre in the room left of the scroller's lane, as the rows stop short of it (`listSection`).
        let lane = BackdropCards.on(self) ? 0 : ScrollBarLane.listTrailing
        let width = environment.container.effectiveContentSize.width - lane
        let side: CGFloat = DeviceWord.isMac ? ListGutter.side : 8
        let gap: CGFloat = DeviceWord.isMac ? MacSpacing.xs : 4
        let maxColumns = DeviceWord.isMac ? max(4, min(6, Int(floor((width - 2 * side + gap) / 76)))) : 3
        let tile = floor((width - 2 * side - CGFloat(maxColumns - 1) * gap) / CGFloat(maxColumns))
        let columns = max(1, min(maxColumns, count))
        let groupWidth = CGFloat(columns) * tile + CGFloat(columns - 1) * gap
        let item = NSCollectionLayoutItem(layoutSize: .init(widthDimension: .absolute(tile), heightDimension: .estimated(DeviceWord.isMac ? 78 : 124)))
        let group = NSCollectionLayoutGroup.horizontal(
            layoutSize: .init(widthDimension: .absolute(groupWidth), heightDimension: .estimated(DeviceWord.isMac ? 78 : 124)),
            repeatingSubitem: item, count: columns)
        group.interItemSpacing = .fixed(gap)
        let section = NSCollectionLayoutSection(group: group)
        section.interGroupSpacing = 12
        let inset = max(side, (width - groupWidth) / 2)
        // [mac] Stress test 2026-10-28 round 7: on the Mac the Desktop Look's tiles started 4 pt under the bar (about 6–9
        // on the screen against the iOS look's ~30); there they open with the iOS look's room in both looks.
        let roomy = !Theme.isDesktop || DeviceWord.isMac
        // [top-bar-gap] The iPhone and iPad's Desktop Look: the look's room under its bar's edge, not 4 pt.
        // [soft-cards] On Soft Cards the first card stands one gap under the bar, as on every page.
        let top = first ? (BackdropCards.on(self) ? BackdropCards.gap : roomy ? Self.openingGap : 4 + DesktopRows.underBar) : 4
        // [soft-cards] A card of faces alone ends at the names: the room under them is the card's own, and the next card
        // one gap on (it stood 18 pt off, every other card 10).
        let alone = BackdropCards.on(self) && !joinBelow
        section.contentInsets = NSDirectionalEdgeInsets(top: top, leading: inset, bottom: alone ? 0 : 8, trailing: inset + lane)
        // [backdrop-cards] The faces' names too. Joined to the rows under them, the faces stand as far under the card's
        // top as the last row stands over its foot.
        BackdropCards.card(section, on: BackdropCards.on(self), keepWidth: true, join: joinBelow ? .below : [],
                           extraTop: joinBelow ? (Density.compact ? 4 : 7) + BackdropCards.grown(12) : 0)
        return section
    }

    /// `first`: rows open the list (no pinned faces, or the faces drawn as rows at accessibility sizes), so they start
    /// `openingGap` down, clear of the bar's edge, as the tiles do (`tileSection`).
    /// `apart`: [mac] the unassigned rows under a section, set off by a header's room without its words.
    private func listSection(_ environment: NSCollectionLayoutEnvironment, first: Bool, apart: Bool = false) -> NSCollectionLayoutSection {
        var config = UICollectionLayoutListConfiguration(appearance: .plain)
        config.backgroundColor = .clear
        // [botsminimal] No rules between the rows, in either look (owner, 2026-10-27).
        config.showsSeparators = false
        config.leadingSwipeActionsConfigurationProvider = { [weak self] indexPath in
            // [groups] A room: Unread (full swipe) and Pin.
            if let self, let room = self.rowRoom(at: indexPath), let groups = self.groups { return GroupActions.leadingSwipes(for: room, services: groups) }
            guard let self, let bot = self.bot(at: indexPath) else { return nil }
            // Settings stream: Unread (full swipe) and Pin (parity §3, `row-swipes.ts`).
            if let organizer = self.organizer { return organizer.leadingActions(for: bot) }
            var list: [UIContextualAction] = []
            if bot.unread {
                let read = UIContextualAction(style: .normal, title: "Read") { [weak self] _, _, done in
                    self?.services.markRead(bot)
                    done(true)
                }
                read.image = UIImage(systemName: BotExtrasRules.readSymbol(unread: true, filled: true))
                read.backgroundColor = HQPalette.tint
                list.append(read)
            }
            guard !list.isEmpty else { return nil }
            let actions = UISwipeActionsConfiguration(actions: list)
            actions.performsFirstActionWithFullSwipe = bot.unread
            return actions
        }
        // Settings stream: trailing More and Mute (full swipe).
        config.trailingSwipeActionsConfigurationProvider = { [weak self] indexPath in
            // [groups] A room: More and Mute (full swipe).
            if let self, let room = self.rowRoom(at: indexPath), let groups = self.groups {
                return GroupActions.trailingSwipes(for: room, services: groups, list: self)
            }
            guard let self, let bot = self.bot(at: indexPath) else { return nil }
            return self.organizer?.trailingActions(for: bot)
        }
        let section = NSCollectionLayoutSection.list(using: config, layoutEnvironment: environment)
        if first, BackdropCards.on(self) { section.contentInsets.top = BackdropCards.gap }   // [soft-cards] as the tiles
        else if first && (!Theme.isDesktop || DeviceWord.isMac) { section.contentInsets.top = Self.openingGap }   // [mac] Round 7: as the tiles
        else if first { section.contentInsets.top += DesktopRows.underBar }   // [top-bar-gap] as the tiles
        if apart { section.contentInsets.top = 24 }
        // [mac] The scroller runs in a lane of its own beside the rows, not over a chosen row's box, its time or its pin
        // (owner 2026-11-23, as Sessions' lists 2026-11-22). On Soft Cards the card keeps the lane (`BackdropCards.card`).
        if !BackdropCards.on(self) { section.contentInsets.trailing += ScrollBarLane.listTrailing }
        return section
    }

    // MARK: - Cells

    private func configureDataSource() {
        let rowRegistration = UICollectionView.CellRegistration<SoftCardListCell, String> { [weak self] cell, _, id in
            guard let self, let bot = self.botsByID[id] else { return }
            var actions = self.actions(for: bot)
            actions.moves = self.pinMoveActions(for: bot)   // [a11y] a pinned bot drawn as a row at accessibility sizes
                + self.rowMoveActions(for: bot)              // [manualorder] Move Up / Move Down within its block
            let muted = BotMuteCenter.shared.isMuted(id)
            cell.contentConfiguration = UIHostingConfiguration {
                BotRowView(bot: bot, time: ListTime.string(bot.lastActive), actions: actions, muted: muted)
            }.hqMargins()
            .margins(.all, 0)
            cell.accessibilityIdentifier = "bot-row-\(id)"
            // [botslist] A redraw during the swipe peek keeps the row out (the hosting content is new each time).
            DispatchQueue.main.async { [weak self, weak cell] in if let cell { self?.swipePeek.keep(cell) } }
            cell.configurationUpdateHandler = { cell, state in
                #if targetEnvironment(macCatalyst)
                if DeviceWord.isMac { cell.backgroundConfiguration = MacListFocus.background(cell, state); return }   // [mac] Stress test 2026-10-28 #54
                #endif
                if Theme.isDesktop { cell.backgroundConfiguration = DesktopLayout.rowBackground(state); return }   // [desktoplook2]
                var background = UIBackgroundConfiguration.clear()
                background.backgroundColor = state.isHighlighted || state.isSelected ? HQPalette.cellPressed : .clear
                cell.backgroundConfiguration = background
            }
        }
        // [perf] A tile's content is built here (this runs again on a reconfigure, so data changes still rebuild it);
        // a press, a release or the deselect run alongside a pop only flips `press`, which dims the face in place.
        let tileRegistration = UICollectionView.CellRegistration<UICollectionViewCell, String> { [weak self] cell, _, id in
            cell.accessibilityIdentifier = "bot-tile-\(id)"
            guard let self, let bot = self.botsByID[id] else { return }
            let press = TilePress(cell.configurationState, marks: self.paneKeepsSelection)
            let moves = self.pinMoveActions(for: bot)
            cell.contentConfiguration = UIHostingConfiguration {
                PinnedTileView(bot: bot, press: press, muted: BotMuteCenter.shared.isMuted(id), moves: moves)
            }.hqMargins()
            .margins(.all, 0)
            cell.configurationUpdateHandler = { [weak self] _, state in press.update(state, marks: self?.paneKeepsSelection ?? false) }
            #if targetEnvironment(macCatalyst)
            MacHover.ownsHover(cell) { press.hover($0) }   // [mac] the face's halo, not the rows' square (owner 2026-10-28)
            cell.backgroundConfiguration = .clear()
            #endif
        }
        // [groups] A room's row and its pinned tile (App/Groups/GroupRowView.swift).
        let roomRegistration = UICollectionView.CellRegistration<SoftCardListCell, String> { [weak self] cell, _, id in
            guard let self, let room = self.roomsByID[id], self.groups != nil else { return }
            cell.contentConfiguration = UIHostingConfiguration {
                GroupRowView(room: room, time: ListTime.string(room.time))
            }.hqMargins()
            .margins(.all, 0)
            cell.accessibilityIdentifier = "room-row-\(room.name)"
            cell.configurationUpdateHandler = { cell, state in
                #if targetEnvironment(macCatalyst)
                if DeviceWord.isMac { cell.backgroundConfiguration = MacListFocus.background(cell, state); return }   // [mac] Stress test 2026-10-28 #54
                #endif
                if Theme.isDesktop { cell.backgroundConfiguration = DesktopLayout.rowBackground(state); return }   // [desktoplook2]
                var background = UIBackgroundConfiguration.clear()
                background.backgroundColor = state.isHighlighted || state.isSelected ? HQPalette.cellPressed : .clear
                cell.backgroundConfiguration = background
            }
        }
        let roomTileRegistration = UICollectionView.CellRegistration<UICollectionViewCell, String> { [weak self] cell, _, id in
            cell.accessibilityIdentifier = "room-tile-\(self?.roomsByID[id]?.name ?? id)"
            guard let room = self?.roomsByID[id] else { return }
            let press = TilePress(cell.configurationState, marks: self?.paneKeepsSelection ?? false)   // [perf] as the bot tile's
            cell.contentConfiguration = UIHostingConfiguration { GroupTileView(room: room, press: press) }.hqMargins()
                .margins(.all, 0)
            cell.configurationUpdateHandler = { [weak self] _, state in press.update(state, marks: self?.paneKeepsSelection ?? false) }
            #if targetEnvironment(macCatalyst)
            MacHover.ownsHover(cell) { press.hover($0) }   // [mac] as the bot tile's
            cell.backgroundConfiguration = .clear()
            #endif
        }
        let headerRegistration = UICollectionView.CellRegistration<SoftCardListCell, BotListSectionID> { [weak self] cell, _, id in
            guard let self, let section = self.sections.first(where: { $0.id == id }) else { return }
            let collapsed = self.collapsed.contains(id)
            if case .user(let sectionId) = id, let organizer = self.organizer {
                // Settings stream: a user section's header; [botsminimal] its menu is a hold on the name
                // (`organizer.sectionContextMenu`), VoiceOver gets the same items as actions. The drop target highlights.
                let highlighted = organizer.dropTarget == id
                let actions = organizer.sectionNodes(sectionId).compactMap { node -> BotSectionHeaderView.Action? in
                    guard case .action(let run) = node.kind, !node.disabled else { return nil }
                    return .init(name: node.title, run: run)
                }
                cell.contentConfiguration = UIHostingConfiguration {
                    BotSectionHeaderView(title: section.title ?? "", count: section.bots.count + section.rooms.count, collapsed: collapsed,
                                         unit: section.rooms.isEmpty ? ("bot", "bots") : ("chat", "chats"), actions: actions)
                        .background(highlighted ? Color.hqTint.opacity(0.12) : Color.clear, in: RoundedRectangle(cornerRadius: dp(12), style: .continuous))
                }.hqMargins()
                .margins(.all, 0)
                .minSize(height: BackdropCards.live ? 0 : nil)   // [soft-cards] on a card the name is 34 pt, under a list row's 44 pt least
                cell.accessibilityIdentifier = "section-header-\(section.title ?? "")"
            } else if id == .unassigned {
                // [bots-groupby] Unassigned, once there are sections: its bots and group chats; a drop target lights up.
                let highlighted = self.organizer?.dropTarget == id
                cell.contentConfiguration = UIHostingConfiguration {
                    BotSectionHeaderView(title: section.title ?? "", count: section.bots.count + section.rooms.count, collapsed: collapsed,
                                         unit: section.rooms.isEmpty ? ("bot", "bots") : ("chat", "chats"))
                        .background(highlighted ? Color.hqTint.opacity(0.12) : Color.clear, in: RoundedRectangle(cornerRadius: dp(12), style: .continuous))
                }.hqMargins()
                .margins(.all, 0)
                .minSize(height: BackdropCards.live ? 0 : nil)   // [soft-cards] on a card the name is 34 pt, under a list row's 44 pt least
                cell.accessibilityIdentifier = "section-header-unassigned"
            } else if id == .groups || id != .hidden && id != .pinned && section.bots.isEmpty && !section.rooms.isEmpty
                        || { if case .groupSection = id { true } else { false } }() {
                // [groups] The Group Chats header (every room of the block) and a room sub-block's; a drop target lights up.
                let count = id == .groups ? self.groupBlockCount : section.rooms.count
                let highlighted = self.organizer?.dropTarget == id
                cell.contentConfiguration = UIHostingConfiguration {
                    BotSectionHeaderView(title: section.title ?? "", count: count, collapsed: collapsed, unit: ("group chat", "group chats"))
                        .background(highlighted ? Color.hqTint.opacity(0.12) : Color.clear, in: RoundedRectangle(cornerRadius: dp(12), style: .continuous))
                }.hqMargins()
                .margins(.all, 0)
                .minSize(height: BackdropCards.live ? 0 : nil)   // [soft-cards] on a card the name is 34 pt, under a list row's 44 pt least
                cell.accessibilityIdentifier = id == .groups ? "section-header-groups" : "section-header-group-\(section.title ?? "")"
            } else if case .gateway(let accountId) = id, let meta = self.unifiedRoster?.metaByAccountId[accountId] {
                let gwCollapsed = GatewayGroupPrefs.isCollapsed(accountId)
                let ordered = self.unifiedRoster?.orderedAccountIds ?? []
                let actions: [BotSectionHeaderView.Action] = {
                    var list: [BotSectionHeaderView.Action] = []
                    if let idx = ordered.firstIndex(of: accountId), ordered.count > 1 {
                        if idx > 0 { list.append(.init(name: "Move Up") { GatewayGroupPrefs.move(accountId, by: -1, among: ordered) }) }
                        if idx < ordered.count - 1 { list.append(.init(name: "Move Down") { GatewayGroupPrefs.move(accountId, by: 1, among: ordered) }) }
                    }
                    return list
                }()
                cell.contentConfiguration = UIHostingConfiguration {
                    BotSectionHeaderView(
                        title: meta.title,
                        count: meta.itemCount,
                        collapsed: gwCollapsed,
                        unit: ("bot", "bots"),
                        actions: actions,
                        gatewayTone: meta.tone,
                        gatewayStatus: meta.statusLabel,
                        gatewaySymbol: meta.kind.symbolName
                    )
                }.hqMargins()
                .margins(.all, 0)
                .minSize(height: BackdropCards.live ? 0 : nil)
                cell.accessibilityIdentifier = "section-header-gateway-\(meta.title)"
            } else {
                // The folded faces count too; under Hidden, its rooms (UX study #254), and under Pinned the pinned rooms
                // past the tiles (audit 05-6). With rooms among them VoiceOver says "chats", not "bots" (audit 05-9).
                let count = section.bots.count + (id == .pinned ? self.foldedTileCount : 0) + section.rooms.count
                cell.contentConfiguration = UIHostingConfiguration {
                    BotSectionHeaderView(title: section.title ?? "", count: count, collapsed: collapsed,
                                         unit: section.rooms.isEmpty ? ("bot", "bots") : ("chat", "chats"))
                }.hqMargins()
                .margins(.all, 0)
                .minSize(height: BackdropCards.live ? 0 : nil)   // [soft-cards] on a card the name is 34 pt, under a list row's 44 pt least
                if case .hidden = id { cell.accessibilityIdentifier = "section-header-hidden" }      // settings stream (UI tests)
            }
            #if targetEnvironment(macCatalyst)
            // Fit the section header's hover box below its top spacing (matching `BotSectionHeaderView`) and aligned with the rows below.
            cell.configurationUpdateHandler = { cell, _ in
                if cell.focusEffect != nil { cell.focusEffect = nil }
                var background = UIBackgroundConfiguration.clear()
                let topGap: CGFloat = Theme.isDesktop ? 10 : BackdropCards.live ? 0 : Density.compact ? 4 : 8
                var insets = MacSelection.insets
                insets.top += topGap
                background.backgroundInsets = insets
                background.cornerRadius = MacSelection.radius
                cell.backgroundConfiguration = background
            }
            #else
            cell.backgroundConfiguration = .clear()
            #endif
        }
        let hintRegistration = UICollectionView.CellRegistration<SoftCardListCell, String> { cell, _, id in
            if id.hasPrefix("group:") {   // [groups] an empty room sub-block while a room is dragged
                cell.contentConfiguration = UIHostingConfiguration { GroupSectionHintView() }.hqMargins().margins(.all, 0)
                cell.backgroundConfiguration = .clear()
                return
            }
            if id == Self.pinnedOverflowHint {   // under the Pinned section's rows: why they are not tiles
                cell.contentConfiguration = UIHostingConfiguration {
                    BotSectionHintView(text: BotListLayout.pinnedOverflowHint, identifier: "pinned-hint")
                }.hqMargins().margins(.all, 0)
                cell.backgroundConfiguration = .clear()
                return
            }
            cell.contentConfiguration = UIHostingConfiguration { BotSectionHintView() }.hqMargins().margins(.all, 0)
            cell.backgroundConfiguration = .clear()
        }
        let tokenRegistration = UICollectionView.CellRegistration<SoftCardListCell, String> { [weak self] cell, _, text in
            cell.contentConfiguration = UIHostingConfiguration {
                PageFilterToken(text: text) { self?.clearFilters() }
            }.hqMargins()
            .margins(.all, 0)
            cell.backgroundConfiguration = .clear()
        }
        let skeletonRegistration = UICollectionView.CellRegistration<SoftCardListCell, Int> { cell, _, _ in
            cell.contentConfiguration = UIHostingConfiguration { BotSkeletonRowView() }.hqMargins().margins(.all, 0)
            cell.backgroundConfiguration = .clear()
        }
        // [offline] §4.1, §4.2: the slow-load and stale-list card.
        let noticeRegistration = UICollectionView.CellRegistration<SoftCardListCell, String> { [weak self] cell, _, kind in
            guard let self else { return }
            let text = self.noticeText(kind), busy = kind == "stale" && self.noticeRetrying
            cell.contentConfiguration = UIHostingConfiguration {
                RosterNoticeCard(text: text, busy: busy) { [weak self] in self?.retryFromNotice(kind) }
            }.hqMargins()
            .margins(.all, 0)
            cell.backgroundConfiguration = .clear()
            cell.accessibilityIdentifier = "bots.notice.\(kind)"
        }
        // [chats-under] A bot's chat, and its "N more", pressed as a row is, with the mark fitted to the text column
        // (clear of the connector line) and stopped above the last row's tail.
        let chatBackground: (Bool) -> (UICollectionViewCell, UICellConfigurationState) -> Void = { last in
            { cell, state in
                let insets = BotChatsMetrics.highlightInsets(last: last)
                #if targetEnvironment(macCatalyst)
                if DeviceWord.isMac {
                    var background = MacListFocus.background(cell, state)
                    background.backgroundInsets = insets
                    cell.backgroundConfiguration = background
                    return
                }
                #endif
                if Theme.isDesktop {
                    var background = DesktopLayout.rowBackground(state)
                    background.backgroundInsets = insets
                    cell.backgroundConfiguration = background
                    return
                }
                var background = UIBackgroundConfiguration.clear()
                background.backgroundInsets = insets
                background.cornerRadius = dp(8)
                background.backgroundColor = state.isHighlighted || state.isSelected ? HQPalette.cellPressed : .clear
                cell.backgroundConfiguration = background
            }
        }
        let chatRegistration = UICollectionView.CellRegistration<SoftCardListCell, String> { [weak self] cell, _, key in
            guard let self, let row = self.chatRows[key] else { return }
            let tint = Self.chatOwner(.chat(key)).flatMap { self.botsByID[$0] }?.chatsTint ?? .hqStroke
            cell.contentConfiguration = UIHostingConfiguration {
                BotChatRowView(session: row.session, first: row.first, last: row.last, showsPin: row.showsPin, tint: tint)
            }.hqMargins()
                .margins(.all, 0)
                .minSize(height: 0)   // the row's own height, so its line meets the next row's
            cell.accessibilityIdentifier = "bot-chat-\(row.session.id)"
            cell.configurationUpdateHandler = chatBackground(row.last)
        }
        let moreRegistration = UICollectionView.CellRegistration<SoftCardListCell, String> { [weak self] cell, _, id in
            guard let self, let count = self.moreCounts[id] else { return }
            let name = self.botsByID[id]?.name ?? id
            let tint = self.botsByID[id]?.chatsTint ?? .hqStroke
            cell.contentConfiguration = UIHostingConfiguration { BotChatsMoreView(count: count, botName: name, tint: tint) }.hqMargins()
                .margins(.all, 0)
                .minSize(height: 0)
            cell.accessibilityIdentifier = "bot-chats-more-\(id)"
            cell.configurationUpdateHandler = chatBackground(true)
        }
        // [all-gateways] Scoped multi-gateway cell registrations (used only when All Gateways Together is on).
        let scopedRowRegistration = UICollectionView.CellRegistration<SoftCardListCell, String> { [weak self] cell, _, wireKey in
            guard let self, let item = self.unifiedRoster?.botsByWireKey[wireKey] else { return }
            let isPrimary = item.accountId == self.services.account?.id
            var actions = isPrimary ? self.actions(for: item.bot) : BotRowActions(
                open: { [weak self] in
                    guard let self, let appModel = self.appModel else { return }
                    appModel.focusGatewayForUnifiedOpen(accountId: item.accountId, from: self) { [weak self] in
                        self?.open(item.bot.id)
                    }
                },
                markRead: {}
            )
            if isPrimary { actions.moves = self.rowMoveActions(for: item.bot) }
            let muted = isPrimary && BotMuteCenter.shared.isMuted(item.bot.id)
            cell.contentConfiguration = UIHostingConfiguration {
                BotRowView(
                    bot: item.bot,
                    time: ListTime.string(item.bot.lastActive),
                    actions: actions,
                    muted: muted,
                    accountId: item.accountId,
                    gatewayTag: item.gatewayTag
                )
            }.hqMargins()
            .margins(.all, 0)
            cell.accessibilityIdentifier = "bot-row-\(item.gatewayTitle)-\(item.bot.id)"
            cell.configurationUpdateHandler = { cell, state in
                #if targetEnvironment(macCatalyst)
                if DeviceWord.isMac { cell.backgroundConfiguration = MacListFocus.background(cell, state); return }
                #endif
                if Theme.isDesktop { cell.backgroundConfiguration = DesktopLayout.rowBackground(state); return }
                var background = UIBackgroundConfiguration.clear()
                background.backgroundColor = state.isHighlighted || state.isSelected ? HQPalette.cellPressed : .clear
                cell.backgroundConfiguration = background
            }
        }
        let scopedTileRegistration = UICollectionView.CellRegistration<UICollectionViewCell, String> { [weak self] cell, _, wireKey in
            guard let self, let item = self.unifiedRoster?.botsByWireKey[wireKey] else { return }
            let press = TilePress(cell.configurationState, marks: self.paneKeepsSelection)
            let isPrimary = item.accountId == self.services.account?.id
            let muted = isPrimary && BotMuteCenter.shared.isMuted(item.bot.id)
            cell.contentConfiguration = UIHostingConfiguration {
                PinnedTileView(
                    bot: item.bot,
                    press: press,
                    muted: muted,
                    accountId: item.accountId,
                    gatewayTag: item.gatewayTag
                )
            }.hqMargins()
            .margins(.all, 0)
            cell.accessibilityIdentifier = "bot-tile-\(item.gatewayTitle)-\(item.bot.id)"
            cell.configurationUpdateHandler = { [weak self] _, state in press.update(state, marks: self?.paneKeepsSelection ?? false) }
            #if targetEnvironment(macCatalyst)
            MacHover.ownsHover(cell) { press.hover($0) }
            cell.backgroundConfiguration = .clear()
            #endif
        }
        let scopedRoomRegistration = UICollectionView.CellRegistration<SoftCardListCell, String> { [weak self] cell, _, wireKey in
            guard let self, let item = self.unifiedRoster?.roomsByWireKey[wireKey] else { return }
            var displayRoom = item.room
            if item.disambiguate {
                displayRoom.name = GatewayDisambiguation.label(name: item.room.name, gateway: item.gatewayTitle, multipleGateways: true)
            }
            cell.contentConfiguration = UIHostingConfiguration {
                GroupRowView(room: displayRoom, time: ListTime.string(displayRoom.time))
            }.hqMargins()
            .margins(.all, 0)
            cell.accessibilityIdentifier = "room-row-\(item.gatewayTitle)-\(item.room.name)"
            cell.configurationUpdateHandler = { cell, state in
                #if targetEnvironment(macCatalyst)
                if DeviceWord.isMac { cell.backgroundConfiguration = MacListFocus.background(cell, state); return }
                #endif
                if Theme.isDesktop { cell.backgroundConfiguration = DesktopLayout.rowBackground(state); return }
                var background = UIBackgroundConfiguration.clear()
                background.backgroundColor = state.isHighlighted || state.isSelected ? HQPalette.cellPressed : .clear
                cell.backgroundConfiguration = background
            }
        }
        let scopedRoomTileRegistration = UICollectionView.CellRegistration<UICollectionViewCell, String> { [weak self] cell, _, wireKey in
            guard let self, let item = self.unifiedRoster?.roomsByWireKey[wireKey] else { return }
            let press = TilePress(cell.configurationState, marks: self.paneKeepsSelection)
            cell.contentConfiguration = UIHostingConfiguration { GroupTileView(room: item.room, press: press) }
                .hqMargins()
                .margins(.all, 0)
            cell.accessibilityIdentifier = "room-tile-\(item.gatewayTitle)-\(item.room.name)"
            cell.configurationUpdateHandler = { [weak self] _, state in press.update(state, marks: self?.paneKeepsSelection ?? false) }
            #if targetEnvironment(macCatalyst)
            MacHover.ownsHover(cell) { press.hover($0) }
            cell.backgroundConfiguration = .clear()
            #endif
        }
        let gatewayStatusRegistration = UICollectionView.CellRegistration<SoftCardListCell, String> { [weak self] cell, _, accountId in
            let meta = self?.unifiedRoster?.metaByAccountId[accountId]
            let text: String = if meta?.isHydrating == true {
                "Loading bots…"
            } else if meta?.statusLabel == "Signed Out" {
                "Signed out — tap to sign in again"
            } else if meta?.statusLabel == "Sleeping" {
                "Sleeping — tap to wake"
            } else if meta?.statusLabel == "Offline" {
                "Offline — tap to reconnect"
            } else {
                "No bots yet"
            }
            let interactive = meta?.statusLabel == "Signed Out" || meta?.statusLabel == "Sleeping" || meta?.statusLabel == "Offline"
            cell.contentConfiguration = UIHostingConfiguration {
                HStack(spacing: dp(8)) {
                    Text(text)
                        .font(Font.hq(.footnote))
                        .foregroundStyle(interactive ? Color.hqTintText : Color.hqLabel2)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, Theme.isDesktop ? DesktopRows.gutter : ListGutter.side)
                .padding(.vertical, dp(10))
            }.hqMargins()
            .margins(.all, 0)
            cell.backgroundConfiguration = .clear()
            cell.accessibilityIdentifier = "gateway-status-\(meta?.title ?? accountId)"
        }
        dataSource = UICollectionViewDiffableDataSource<Section, Item>(collectionView: collectionView) { collectionView, indexPath, item in
            switch item {
            case .row(let id): collectionView.dequeueConfiguredReusableCell(using: rowRegistration, for: indexPath, item: id)
            case .tile(let id): collectionView.dequeueConfiguredReusableCell(using: tileRegistration, for: indexPath, item: id)
            case .header(let id): collectionView.dequeueConfiguredReusableCell(using: headerRegistration, for: indexPath, item: id)
            case .skeleton(let n): collectionView.dequeueConfiguredReusableCell(using: skeletonRegistration, for: indexPath, item: n)
            case .notice(let kind): collectionView.dequeueConfiguredReusableCell(using: noticeRegistration, for: indexPath, item: kind)
            case .hint(let id): collectionView.dequeueConfiguredReusableCell(using: hintRegistration, for: indexPath, item: id)
            case .token(let text): collectionView.dequeueConfiguredReusableCell(using: tokenRegistration, for: indexPath, item: text)
            case .room(let id): collectionView.dequeueConfiguredReusableCell(using: roomRegistration, for: indexPath, item: id)          // [groups]
            case .roomTile(let id): collectionView.dequeueConfiguredReusableCell(using: roomTileRegistration, for: indexPath, item: id)  // [groups]
            case .chat(let key): collectionView.dequeueConfiguredReusableCell(using: chatRegistration, for: indexPath, item: key)       // [chats-under]
            case .more(let id): collectionView.dequeueConfiguredReusableCell(using: moreRegistration, for: indexPath, item: id)          // [chats-under]
            case .scopedRow(let key): collectionView.dequeueConfiguredReusableCell(using: scopedRowRegistration, for: indexPath, item: key)
            case .scopedTile(let key): collectionView.dequeueConfiguredReusableCell(using: scopedTileRegistration, for: indexPath, item: key)
            case .scopedRoom(let key): collectionView.dequeueConfiguredReusableCell(using: scopedRoomRegistration, for: indexPath, item: key)
            case .scopedRoomTile(let key): collectionView.dequeueConfiguredReusableCell(using: scopedRoomTileRegistration, for: indexPath, item: key)
            case .gatewayStatus(let id): collectionView.dequeueConfiguredReusableCell(using: gatewayStatusRegistration, for: indexPath, item: id)
            }
        }
    }

    // MARK: - Data

    /// True when the list is in a window and not hidden inside a folded Mac list column or behind Settings.
    private var isVisiblyOnScreen: Bool {
        guard isViewLoaded, view.window != nil else { return false }
        var current: UIView? = view
        while let v = current {
            if v.isHidden { return false }
            current = v.superview
        }
        return true
    }

    /// Called by `RootSplitController` when the list pane transitions from hidden back to visible.
    func flushPendingReloadIfVisible() {
        if needsReload, isVisiblyOnScreen {
            reload(animated: false)
        }
    }

    /// Asks for a reload on the next turn of the run loop, so a burst of roster changes (stream events flipping
    /// `isWorking`, previews) becomes one reload. Off screen (another tab, a folded Mac pane, or a chat pushed over
    /// the list) the reload waits until revealed, so it never competes with a streaming chat.
    func setNeedsReload(animated: Bool = true) {
        // [more-bots] What the tab's list is told (the roster, a room, the Sessions list's chats) More's copy is told too.
        if !inMore { for copy in Self.moreCopies.allObjects { copy.setNeedsReload(animated: animated) } }
        guard isViewLoaded else { return }
        guard isVisiblyOnScreen else { needsReload = true; return }
        // [perf] Mid-slide (a pop, or a swipe back that can last seconds) the change folds into one reload at its end.
        if let coordinator = transitionCoordinator ?? navigationController?.transitionCoordinator {
            needsReload = true
            reloadWhenTransitionEnds(coordinator)
            return
        }
        guard !reloadPending else { return }
        reloadPending = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.reloadPending = false
            guard self.isVisiblyOnScreen else { self.needsReload = true; return }
            self.reload(animated: animated)
        }
    }

    /// [perf] Reloads when `coordinator`'s transition ends, if the list is still on screen and still needs it. A
    /// cancelled swipe back leaves the flag set for the next `viewWillAppear`; one that leaves the list showing (a
    /// cancelled push away) reloads on the next turn.
    private func reloadWhenTransitionEnds(_ coordinator: any UIViewControllerTransitionCoordinator) {
        guard !reloadAfterTransition else { return }
        reloadAfterTransition = true
        coordinator.animate(alongsideTransition: nil) { [weak self] context in
            guard let self else { return }
            self.reloadAfterTransition = false
            guard context.isCancelled else {
                if self.needsReload, self.view.window != nil { self.reload(animated: true) }
                return
            }
            DispatchQueue.main.async { [weak self] in
                guard let self, self.needsReload, self.view.window != nil else { return }
                self.reload(animated: true)
            }
        }
    }

    /// Rebuilds the snapshot from `services.bots` now. Same ids keep their cells; changed rows are reconfigured in
    /// place. Integration: call this (or `MainTabController.connectionDidChange()`) when `services.connection`
    /// changes — the skeleton, the offline empty state and the "Offline" / "Reconnecting…" subtitle read it, and
    /// `AppServices` has no connection callback yet.
    func reload(animated: Bool) {
        guard isViewLoaded else { return }
        needsReload = false
        var seen = Set<String>()
        let bots = services.bots.filter { seen.insert($0.id).inserted }
        botsByID = Dictionary(uniqueKeysWithValues: bots.map { ($0.id, $0) })
        let large = traitCollection.preferredContentSizeCategory.isAccessibilityCategory
        // [groups] The account's rooms, as rows.
        let rooms = groups?.groupStore?.rows() ?? []
        roomsByID = Dictionary(rooms.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        groupBlockCount = 0
        foldedTileCount = 0
        chatRows = [:]
        moreCounts = [:]
        chatLists = currentChatLists()

        var snapshot = NSDiffableDataSourceSnapshot<Section, Item>()
        if let token = BotsBar.token(kind: kind, activity: activity) {
            snapshot.appendSections([.token])
            snapshot.appendItems([.token(token)])
        }
        if let appModel, appModel.isAllGatewaysActive {
            let roster = appModel.unifiedRoster(query: query, activity: activity, kind: kind, showHiddenInSearch: !collapsed.contains(.hidden))
            unifiedRoster = roster
            populateUnifiedSnapshot(&snapshot, roster: roster, large: large)
        } else {
            unifiedRoster = nil
            if !query.isEmpty || activity != .all {
            // [groups] Show › narrows a search or an Activity filter to bots or to rooms; rooms follow the bots.
            let results = kind == .groups ? [] : BotsBar.results(bots, query: query, activity: activity, showHidden: !collapsed.contains(.hidden))
            // UX study #254: a hidden room is found only while Hidden is open, as a hidden bot.
            let roomResults = kind == .bots ? [] : GroupList.results(rooms.filter { !$0.hidden || !collapsed.contains(.hidden) }, query: query, activity: activity)
            sections = [BotListSection(id: .results, title: nil, bots: results, rooms: roomResults)]
            snapshot.appendSections([.list(.results)])
            snapshot.appendItems(withChats(results.map { .row($0.id) }, shortcutsOnly: true) + roomResults.map { .room($0.id) })
        } else if bots.isEmpty, showsSkeleton, rooms.isEmpty || kind == .bots {
            sections = []
            // [offline] §4.1: after a stalled first load the slow card stands over a shorter skeleton.
            if slowShown { snapshot.appendSections([.notice]); snapshot.appendItems([.notice("slow")]) }
            snapshot.appendSections([.loading])
            snapshot.appendItems((0..<(slowShown ? RosterStateCopy.slowSkeletonRows : RosterStateCopy.skeletonRows)).map { .skeleton($0) })
        } else {
            // [offline] §4.2: the last refresh failed and the last good list is still on show.
            if !bots.isEmpty, rosterStates?.rosterFailure != nil { snapshot.appendSections([.notice]); snapshot.appendItems([.notice("stale")]) }
            else { noticeRetryAt = nil }
            let composed = composeSections(bots: bots, rooms: rooms, kind: kind)
            sections = composed.sections
            groupBlockCount = composed.groupCount
            // [morepages] §6: every bot hidden and Hidden folded: the empty state stands in for the lone "Hidden" header.
            let allHidden = showsAllHidden(bots: bots)
            // At accessibility sizes the faces are rows: with pins past the six, they lead the overflow under the one
            // "Pinned" header (pin order kept) instead of sitting headerless above it. Display only: the sections and
            // the Pinned section's model are unchanged.
            let foldTiles = large && sections.contains { $0.id == .pinned && (!$0.bots.isEmpty || !$0.rooms.isEmpty) }
            let tileBots = foldTiles ? sections.first { $0.id == .tiles }?.bots ?? [] : []
            foldedTileCount = tileBots.count
            for section in sections {
                if allHidden, section.id == .hidden { continue }
                if foldTiles, section.id == .tiles, section.rooms.isEmpty { continue }
                snapshot.appendSections([.list(section.id)])
                switch section.id {
                case .tiles:
                    if !foldTiles {
                        let items = section.bots.map { large ? Item.row($0.id) : .tile($0.id) }
                        snapshot.appendItems(large ? withChats(items, shortcutsOnly: true) : items)
                    }
                    snapshot.appendItems(section.rooms.map { large ? .room($0.id) : .roomTile($0.id) })   // [groups]
                    // A face in the grid has no row for a shortcut. Keep the faces in their chosen order; only a
                    // bot with an explicit shortcut gets a labelled row for its chats just below the grid.
                    if !large {
                        let owners = section.bots.filter { chatLists.shortcuts[$0.id]?.isEmpty == false }
                        if !owners.isEmpty {
                            snapshot.appendSections([.tileShortcuts])
                            snapshot.appendItems(withChats(owners.map { .row($0.id) }, shortcutsOnly: true))
                        }
                    }
                case .results: snapshot.appendItems(section.bots.map { .row($0.id) })
                case .unassigned, .everything:
                    // [bots-groupby] With sections, Unassigned has a header and folds; its rooms are among its bots.
                    if section.title != nil { snapshot.appendItems([.header(section.id)]) }
                    // A block without a header can't be folded: rows folded under Unassigned stay listed once its
                    // header goes with the last section (audit 05-1: they vanished, with nothing left to unfold).
                    if !isFolded(section.id) { snapshot.appendItems(withChats(items(section))) }
                case .pinned where BotListLayout.isPinnedRows(section):
                    // [pinned-rows] Pinned Bots › Rows: the pins head the list as rows like the others (their chats under
                    // them too), no header and no fold; the pinned group chats follow the bots.
                    snapshot.appendItems(withChats(section.bots.map { .row($0.id) }) + section.rooms.map { .room($0.id) })
                case .groups:   // [groups]
                    snapshot.appendItems([.header(.groups)])
                    if !collapsed.contains(.groups) { snapshot.appendItems(section.rooms.map { .room($0.id) }) }
                case .groupSection(let id):   // [groups] a user section's rooms, inside Group Chats
                    guard !collapsed.contains(.groups) else { break }
                    snapshot.appendItems([.header(section.id)])
                    if !collapsed.contains(section.id) {
                        snapshot.appendItems(section.rooms.map { .room($0.id) })
                        if section.rooms.isEmpty { snapshot.appendItems([.hint("group:\(id)")]) }
                    }
                default:
                    snapshot.appendItems([.header(section.id)])
                    let lead = section.id == .pinned ? tileBots : []
                    if !collapsed.contains(section.id) {
                        // [bots-groupby] A user section's group chats are drawn among its bots, and so are Pinned's
                        // (pins past the tiles, audit 05-6).
                        if section.id == .hidden { snapshot.appendItems((lead + section.bots).map { .row($0.id) }) }
                        else { snapshot.appendItems(withChats(lead.map { .row($0.id) } + items(section))) }
                    }
                    if section.id == .hidden, !collapsed.contains(section.id) { snapshot.appendItems(section.rooms.map { .room($0.id) }) }   // UX study #254
                    // Past six pins: a line under the Pinned rows says why they are not tiles (with the faces folded in
                    // at accessibility sizes there are no tiles, so no line).
                    if section.id == .pinned, !foldTiles, !collapsed.contains(section.id) {
                        snapshot.appendItems([.hint(Self.pinnedOverflowHint)])
                    }
                    // Settings stream: an empty user section shows how to fill it.
                    if case .user(let id) = section.id, section.bots.isEmpty, section.rooms.isEmpty, !collapsed.contains(section.id) {
                        snapshot.appendItems([.hint(id)])
                    }
                }
            }
        }
        }
        let pinnedIndex = Dictionary(pinnedTileIDs.enumerated().map { ($1, $0) }, uniquingKeysWith: { first, _ in first })
        let sectionsByID = Dictionary(sections.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        var next: [Item: Int] = [:]
        next.reserveCapacity(snapshot.numberOfItems)
        for item in snapshot.itemIdentifiers { next[item] = signature(item, pinnedIndex: pinnedIndex, sectionsByID: sectionsByID) }
        let changed = snapshot.itemIdentifiers.filter { item in signatures[item].map { $0 != next[item] } ?? false }
        if !changed.isEmpty { snapshot.reconfigureItems(changed) }
        if query.isEmpty {
            AppLog.trace("bots", "list drawn: \(bots.count) bots, \(rooms.count) rooms, \(sections.count) sections, \(changed.count) reconfigured")
        }
        signatures = next
        let animate = animated && view.window != nil && !HQMotion.reduced
        dataSource.apply(snapshot, animatingDifferences: animate)
        // A row starts or stops working: its neighbours' hairlines are asked again.
        let rings = Set(snapshot.itemIdentifiers.filter { item in
            if case .row(let id) = item, let bot = botsByID[id] { return BotList.showsArc(bot) }
            return false
        })
        if rings != ringedRows {
            ringedRows = rings
            // [perf] The Desktop Look hides every hairline anyway: nothing to ask again (a look change invalidates).
            if !Theme.isDesktop { collectionView.collectionViewLayout.invalidateLayout() }
        }
        remarkOnShow()   // [m9/ipad]
        updateEmptyState(bots: bots)
        updateBar()
        updateSubtitle()
        prioritizeVisibleDetails()
        if !bots.isEmpty, view.window != nil { schedulePeek() }   // [botslist] the rows may arrive after the list showed
        armSlowTimer(skeleton: snapshot.sectionIdentifiers.contains(.loading))
    }

    /// The list's blocks for `bots` and `rooms` under Show › `kind`, unfiltered by search or Activity: the tiles, Pinned,
    /// the user sections, the unassigned rows, Group Chats and its sub-blocks, Hidden. Also the Group Chats header's
    /// count. [bots-rail] The Mac's folded rail draws the same blocks (`railSections`).
    private func composeSections(bots: [Bot], rooms: [GroupRowModel], kind: BotKindFilter) -> (sections: [BotListSection], groupCount: Int) {
        var groupCount = 0
        let pinsAsRows = BotPinnedLook.saved == .rows   // [pinned-rows]
        var sections = organizer?.sections() ?? BotList.compose(bots)       // settings stream: by id, empty sections kept
        if pinsAsRows, let tiles = sections.firstIndex(where: { $0.id == .tiles }) {
            // [pinned-rows] The old composer (no store yet) still makes tiles: they lead the pins' rows.
            let pins = sections[tiles].bots + (sections.first { $0.id == .pinned }?.bots ?? [])
            sections.removeAll { $0.id == .tiles || $0.id == .pinned }
            sections.insert(BotListSection(id: .pinned, title: nil, bots: pins), at: 0)
        }
        // [groups] Pinned rooms are tiles after the bots' tiles; the Group Chats block sits before Hidden.
        // Show › Group Chats keeps the user sections, without their bots, so the rooms are filed in them as under Show ›
        // All (audit 05-7: it fell back to the old Group Chats block); the sections no room is in are dropped below.
        if kind == .groups {
            sections = sections.compactMap { section in
                guard case .user = section.id else { return nil }
                return BotListSection(id: section.id, title: section.title, bots: [])
            }
        }
        var loose: [GroupRowModel] = [], filed: [(id: String, name: String, rooms: [GroupRowModel])] = []
        var pinnedRooms: [GroupRowModel] = []
        if kind != .bots, !rooms.isEmpty {
            let botTiles = sections.first { $0.id == .tiles }?.bots.count ?? 0
            let records = (organizer?.editing?.sectionRecords ?? []).filter { $0.id != RosterRules.pinnedSectionId }.map { (id: $0.id, name: $0.name) }
            let plan = GroupList.plan(rooms, freeTiles: pinsAsRows ? 0 : BotList.maxTiles - botTiles, sections: records,
                                      draggingRoom: organizer?.draggingRoom ?? false)
            groupCount = plan.count
            if !plan.tiles.isEmpty {
                if let index = sections.firstIndex(where: { $0.id == .tiles }) { sections[index].rooms = plan.tiles }
                else { sections.insert(BotListSection(id: .tiles, title: nil, bots: [], rooms: plan.tiles), at: 0) }
            }
            loose = plan.loose
            pinnedRooms = plan.overflow
            filed = plan.filed.map { ($0.id, $0.name, $0.rooms) }
            if pinsAsRows, !pinnedRooms.isEmpty {
                // [pinned-rows] Pinned group chats are rows of the pins' block too, after the bots, whatever Group By says.
                let pinned = Set(pinnedRooms.map(\.id))
                loose.removeAll { pinned.contains($0.id) }
                if let index = sections.firstIndex(where: { $0.id == .pinned }) { sections[index].rooms = pinnedRooms }
                else { sections.insert(BotListSection(id: .pinned, title: nil, bots: [], rooms: pinnedRooms), at: 0) }
                pinnedRooms = []
            }
            // UX study #254: hidden rooms sit under Hidden, after the hidden bots (left out under Show › Group Chats,
            // as Hidden is).
            if kind == .all, !plan.hidden.isEmpty {
                if let index = sections.firstIndex(where: { $0.id == .hidden }) { sections[index].rooms = plan.hidden }
                else { sections.append(BotListSection(id: .hidden, title: "Hidden", bots: [], rooms: plan.hidden)) }
            }
        }
        if groupBy == .none {
            // [bots-groupby] Group By › None: one block, rooms among bots by activity.
            sections = BotListLayout.flat(sections, loose: loose + filed.flatMap(\.rooms))
        } else if kind != .groups || !filed.isEmpty,
                  let withRooms = BotListLayout.file(sections, loose: loose.filter { room in !pinnedRooms.contains { $0.id == room.id } },
                                                     filed: filed.map { ($0.id, $0.rooms) }, pinned: pinnedRooms) {
            // [bots-groupby] With user sections, each room is filed with the bots (its section, or Unassigned); pins past
            // the tiles are in Pinned. Show › Group Chats with no room filed anywhere keeps the one Group Chats block.
            sections = withRooms
        } else if !loose.isEmpty || !filed.isEmpty {
            var blocks = [BotListSection(id: .groups, title: "Group Chats", bots: [], rooms: loose)]
            blocks += filed.map { BotListSection(id: .groupSection($0.id), title: $0.name, bots: [], rooms: $0.rooms) }
            sections.insert(contentsOf: blocks, at: sections.firstIndex { $0.id == .hidden } ?? sections.count)
        }
        // Show › Group Chats: a section with no group chat in it is left out (it shows while a room is dragged, to drop on).
        if kind == .groups, !(organizer?.draggingRoom ?? false) {
            sections.removeAll { if case .user = $0.id { $0.rooms.isEmpty } else { false } }
        }
        return (sections, groupCount)
    }

    /// [bots-groupby] A block's bots and group chats as list items, in drawing order.
    private func items(_ section: BotListSection) -> [Item] {
        section.rows().map { row in
            switch row {
            case .bot(let id): .row(id)
            case .room(let id): .room(id)
            }
        }
    }

    /// [chats-under] `items` with each bot's chats under its row, as Filter › Chats Under Bots (or the bot's own choice)
    /// asks: pinned chats, then its newest, then "N more" for the rest. Hidden bots list none (they have no chip in
    /// Sessions), and a bot with nothing to show gets no "N more" either.
    private func withChats(_ items: [Item], shortcutsOnly: Bool = false) -> [Item] {
        var out: [Item] = []
        out.reserveCapacity(items.count)
        for item in items {
            out.append(item)
            guard case .row(let id) = item, let bot = botsByID[id], !bot.hidden else { continue }
            let picked: (shown: [SessionSummary], more: Int) = shortcutsOnly ? (chatLists.shortcuts[id] ?? [], 0) : chatLists.pick(id)
            guard !picked.shown.isEmpty else { continue }
            for (index, session) in picked.shown.enumerated() {
                let key = id + "\u{1F}" + session.id
                guard chatRows[key] == nil else { continue }
                let last = index == picked.shown.count - 1 && (picked.more == 0 || !canOpenChats)
                chatRows[key] = (session, index == 0, last, BotChatsUnder.showsPin(for: session, among: picked.shown))
                out.append(.chat(key))
            }
            if picked.more > 0, canOpenChats {
                moreCounts[id] = picked.more
                out.append(.more(id))
            }
        }
        return out
    }

    /// [chats-under] The bot a chat row or "N more" belongs to.
    private static func chatOwner(_ item: Item) -> String? {
        switch item {
        case .chat(let key): key.split(separator: "\u{1F}", maxSplits: 1).first.map(String.init)
        case .more(let id): id
        default: nil
        }
    }

    #if targetEnvironment(macCatalyst)
    /// [bots-rail] The blocks the folded rail draws: the list's own, under Show › All and with no search or Activity
    /// filter (the rail has neither), so its heads follow the list's order (manual or recent, pins, sections, rooms).
    func railSections() -> [BotListSection] {
        var seen = Set<String>()
        let bots = services.bots.filter { seen.insert($0.id).inserted }
        return composeSections(bots: bots, rooms: groups?.groupStore?.rows() ?? [], kind: .all).sections
    }

    /// [bots-rail] The gateway switcher the Bots title carries, for the rail (which hides that title).
    var gatewaySwitcher: GatewayTitleSwitcher? { titleSwitcher }

    /// [chats-under] [mac] The chats the open sidebar lists under each of `bots` (ids), as `withChats` picks them for the
    /// list: Filter › Chats Under Bots or the bot's own choice. Bots with nothing to show are left out.
    func railChats(for bots: [String]) -> [String: (shown: [SessionSummary], more: Int)] {
        guard listsChatsUnderBots else { return [:] }
        let lists = currentChatLists()
        let hidden = Set(services.bots.filter(\.hidden).map(\.id))
        var out: [String: (shown: [SessionSummary], more: Int)] = [:]
        for id in bots where !hidden.contains(id) {
            var picked = lists.pick(id)
            if !Self.sessionsListed { picked.more = 0 }   // [Mac UI check 2026-11-13] no Sessions for "N more" to open
            if !picked.shown.isEmpty { out[id] = picked }
        }
        return out
    }

    var listsChatsUnderBots: Bool {
        BotChatsPrefs.inUse || (services as? SessionsServices)?.sessionStore?.hasBotShortcuts == true
    }

    /// [chats-under] [mac] A chat under a bot in the sidebar: it opens beside the sidebar, as its row in the list opens it.
    func openRailChat(_ session: SessionSummary) {
        push(services.chat(for: session))
    }
    #endif

    // MARK: - Slow, stale and failed states [offline] (docs/spec/3x-offline.md §4)

    private var rosterStates: (any RosterStateServices)? { services as? any RosterStateServices }

    /// §4.1: the skeleton gets a short grace period, then the list says the gateway is slow. The old 10 s recheck is gone: the
    /// connection now calls back (`onConnectionChange`), and a failed load ends on "Couldn’t Load Bots" by itself.
    private func armSlowTimer(skeleton: Bool) {
        slowDelay.update(waiting: skeleton)
    }

    private func noticeText(_ kind: String) -> String {
        if kind == "slow" { return RosterStateCopy.slowLoad }
        return RosterStateCopy.stale(waiting: services.connection != .ready, updated: rosterStates?.rosterUpdated)
    }

    /// Try Again on either card, and under "Couldn’t Load Bots": read again; dial now when the gateway is not connected.
    /// A read already out on an open socket is joined, never cancelled and asked again (an abandoned read keeps a
    /// gateway worker busy).
    private func retryFromNotice(_ kind: String) {
        if kind == "slow" {
            slowDelay.reset()          // the card leaves and the 15 s start over
        } else {
            noticeRetryAt = Date()
        }
        if let rosterStates { rosterStates.retryRoster() } else { services.refreshBots() }
        reload(animated: true)
    }

    /// Skeleton rows while the first roster is on its way: connecting, or connected with no answer yet. "No Bots Yet"
    /// waits for the roster to say so.
    private var showsSkeleton: Bool {
        switch services.connection {
        case .connecting, .reconnecting: return true
        case .ready: return !services.botsLoaded
        default: return false
        }
    }

    private func signature(_ item: Item, pinnedIndex: [String: Int]? = nil, sectionsByID: [BotListSectionID: BotListSection]? = nil) -> Int {
        var hasher = Hasher()
        switch item {
        case .row(let id), .tile(let id):
            hasher.combine(botsByID[id])
            hasher.combine(ListTime.string(botsByID[id]?.lastActive))
            hasher.combine(BotMuteCenter.shared.isMuted(id))
            hasher.combine(BotMuteCenter.shared.mute(of: id)?.until)   // a timed mute's end is in the VoiceOver label
            if let pinnedIndex {
                hasher.combine(pinnedIndex[id])
                hasher.combine(pinnedIndex.count)
            } else {
                let ids = pinnedTileIDs
                hasher.combine(ids.firstIndex(of: id))   // [a11y] its Move Earlier / Move Later follow its place
                hasher.combine(ids.count)
            }
            if let bot = botsByID[id] { hasher.combine(organizer?.rowMoves(for: bot).map(\.delta)) }   // [manualorder] its Move Up / Down
        case .room(let id), .roomTile(let id):   // [groups]
            hasher.combine(roomsByID[id])
            hasher.combine(ListTime.string(roomsByID[id]?.time))
        case .header(let id):
            let section = sectionsByID?[id] ?? sections.first { $0.id == id }
            hasher.combine(section?.title)
            hasher.combine(section?.bots.count)
            hasher.combine(section?.rooms.count)                                    // [groups]
            if id == .groups { hasher.combine(groupBlockCount) }
            if id == .pinned { hasher.combine(foldedTileCount) }
            hasher.combine(collapsed.contains(id))
            hasher.combine(organizer?.dropTarget == id)                             // settings stream
            if case .user(let sectionId) = id, let moves = organizer?.sectionMenu(sectionId) { hasher.combine(moves.canUp); hasher.combine(moves.canDown) }   // VoiceOver's actions
        case .hint(let id), .token(let id):
            hasher.combine(id)
        case .skeleton(let n):
            hasher.combine(n)
        case .notice(let kind):
            hasher.combine(noticeText(kind))
            hasher.combine(noticeRetrying)
        case .chat(let key):   // [chats-under]
            let row = chatRows[key]
            hasher.combine(BotChatsStyle.saved)
            hasher.combine(row?.session)
            hasher.combine(row?.first)
            hasher.combine(row?.last)
            hasher.combine(row?.showsPin)
            hasher.combine(ListTime.string(row?.session.lastActive))
        case .more(let id):
            hasher.combine(moreCounts[id])
            hasher.combine(BotChatsStyle.saved)
            hasher.combine(botsByID[id]?.name)
        case .scopedRow(let key), .scopedTile(let key):
            let item = unifiedRoster?.botsByWireKey[key]
            hasher.combine(item?.bot)
            hasher.combine(item?.gatewayTitle)
            hasher.combine(item?.disambiguate)
            hasher.combine(ListTime.string(item?.bot.lastActive))
            if let item, item.accountId == services.account?.id {
                hasher.combine(BotMuteCenter.shared.isMuted(item.bot.id))
            }
        case .scopedRoom(let key), .scopedRoomTile(let key):
            let item = unifiedRoster?.roomsByWireKey[key]
            hasher.combine(item?.room)
            hasher.combine(item?.gatewayTitle)
            hasher.combine(item?.disambiguate)
            hasher.combine(ListTime.string(item?.room.time))
        case .gatewayStatus(let accountId):
            let meta = unifiedRoster?.metaByAccountId[accountId]
            hasher.combine(meta?.statusLabel)
            hasher.combine(meta?.isHydrating)
        }
        if case .header(.gateway(let accountId)) = item, let meta = unifiedRoster?.metaByAccountId[accountId] {
            hasher.combine(meta)
            hasher.combine(GatewayGroupPrefs.isCollapsed(accountId))
        }
        return hasher.finalize()
    }

    /// [all-gateways] Populates the diffable snapshot with global Pinned, collapsible gateway sections, and Hidden.
    private func populateUnifiedSnapshot(_ snapshot: inout NSDiffableDataSourceSnapshot<Section, Item>,
                                         roster: UnifiedGatewayRoster,
                                         large: Bool) {
        if roster.isFiltered {
            sections = [BotListSection(id: .results, title: nil, bots: roster.searchBots.map(\.bot), rooms: roster.searchRooms.map(\.room))]
            snapshot.appendSections([.list(.results)])
            snapshot.appendItems(roster.searchBots.map { .scopedRow($0.wireKey) } + roster.searchRooms.map { .scopedRoom($0.wireKey) })
            return
        }

        sections = []
        let pinsAsRows = BotPinnedLook.saved == .rows || large
        if !roster.pinnedBots.isEmpty || !roster.pinnedRooms.isEmpty {
            if pinsAsRows {
                sections.append(BotListSection(id: .pinned, title: BotList.pinnedSectionName, bots: roster.pinnedBots.map(\.bot), rooms: roster.pinnedRooms.map(\.room)))
                snapshot.appendSections([.list(.pinned)])
                snapshot.appendItems([.header(.pinned)])
                if !collapsed.contains(.pinned) {
                    snapshot.appendItems(roster.pinnedBots.map { .scopedRow($0.wireKey) } + roster.pinnedRooms.map { .scopedRoom($0.wireKey) })
                }
            } else {
                let botTiles = Array(roster.pinnedBots.prefix(BotList.maxTiles))
                let remainingSlots = max(0, BotList.maxTiles - botTiles.count)
                let roomTiles = Array(roster.pinnedRooms.prefix(remainingSlots))
                let overflowBots = Array(roster.pinnedBots.dropFirst(botTiles.count))
                let overflowRooms = Array(roster.pinnedRooms.dropFirst(roomTiles.count))
                if !botTiles.isEmpty || !roomTiles.isEmpty {
                    sections.append(BotListSection(id: .tiles, title: nil, bots: botTiles.map(\.bot), rooms: roomTiles.map(\.room)))
                    snapshot.appendSections([.list(.tiles)])
                    snapshot.appendItems(botTiles.map { .scopedTile($0.wireKey) } + roomTiles.map { .scopedRoomTile($0.wireKey) })
                }
                if !overflowBots.isEmpty || !overflowRooms.isEmpty {
                    sections.append(BotListSection(id: .pinned, title: BotList.pinnedSectionName, bots: overflowBots.map(\.bot), rooms: overflowRooms.map(\.room)))
                    snapshot.appendSections([.list(.pinned)])
                    snapshot.appendItems([.header(.pinned)])
                    if !collapsed.contains(.pinned) {
                        snapshot.appendItems(overflowBots.map { .scopedRow($0.wireKey) } + overflowRooms.map { .scopedRoom($0.wireKey) })
                    }
                }
            }
        }

        let primaryId = services.account?.id
        for group in roster.gateways {
            let sectionId = BotListSectionID.gateway(group.meta.accountId)
            sections.append(BotListSection(id: sectionId, title: group.meta.title, bots: group.bots.map(\.bot), rooms: group.rooms.map(\.room)))
            snapshot.appendSections([.list(sectionId)])
            snapshot.appendItems([.header(sectionId)])
            guard !GatewayGroupPrefs.isCollapsed(group.meta.accountId) else { continue }
            let rows = group.mergedRows()
            if rows.isEmpty {
                if group.meta.isHydrating || group.meta.statusLabel != nil {
                    snapshot.appendItems([.gatewayStatus(group.meta.accountId)])
                }
            } else {
                var items: [Item] = []
                for row in rows {
                    switch row {
                    case .bot(let wireKey):
                        items.append(.scopedRow(wireKey))
                        if group.meta.accountId == primaryId, let scoped = roster.botsByWireKey[wireKey], !scoped.bot.hidden {
                            let picked = chatLists.pick(scoped.bot.id)
                            for (index, session) in picked.shown.enumerated() {
                                let key = scoped.bot.id + "\u{1F}" + session.id
                                guard chatRows[key] == nil else { continue }
                                let last = index == picked.shown.count - 1 && (picked.more == 0 || !canOpenChats)
                                chatRows[key] = (session, index == 0, last, BotChatsUnder.showsPin(for: session, among: picked.shown))
                                items.append(.chat(key))
                            }
                            if picked.more > 0, canOpenChats {
                                moreCounts[scoped.bot.id] = picked.more
                                items.append(.more(scoped.bot.id))
                            }
                        }
                    case .room(let wireKey):
                        items.append(.scopedRoom(wireKey))
                    }
                }
                snapshot.appendItems(items)
            }
        }

        if !roster.hiddenBots.isEmpty || !roster.hiddenRooms.isEmpty {
            sections.append(BotListSection(id: .hidden, title: "Hidden", bots: roster.hiddenBots.map(\.bot), rooms: roster.hiddenRooms.map(\.room)))
            snapshot.appendSections([.list(.hidden)])
            snapshot.appendItems([.header(.hidden)])
            if !collapsed.contains(.hidden) {
                snapshot.appendItems(roster.hiddenBots.map { .scopedRow($0.wireKey) } + roster.hiddenRooms.map { .scopedRoom($0.wireKey) })
            }
        }
    }

    /// [morepages] §6: every bot is hidden, nothing else is listed and the Hidden section is folded.
    private func showsAllHidden(bots: [Bot]) -> Bool {
        guard kind != .groups, !showsSkeleton || !bots.isEmpty else { return false }
        // Only the group chats listed: a hidden one is folded under Hidden with the bots (audit 05-18).
        let listedRooms = kind == .bots ? 0 : roomsByID.values.filter { !$0.hidden }.count
        return BotList.emptyState(bots: bots.count, hidden: bots.filter(\.hidden).count, rooms: listedRooms,
                                  query: query, filtered: activity != .all, hiddenShown: !collapsed.contains(.hidden)) == .allHidden
    }

    private func updateEmptyState(bots: [Bot]) {
        var config: UIContentUnavailableConfiguration?
        let noResults = sections.first.map { $0.bots.isEmpty && $0.rooms.isEmpty } ?? true   // [groups] rooms count too
        if !query.isEmpty, noResults {
            config = UIContentUnavailableConfiguration.search().hqScaled()   // [rest-hands 2026-11-17] as every other state
        } else if kind == .groups, activity == .all, roomsByID.isEmpty {
            // [groups] Show › Group Chats with none (docs/spec/3x-groups.md §7.10).
            var empty = UIContentUnavailableConfiguration.empty().hqScaled()
            // At the largest text sizes the picture goes: the words and the button need the room (it ran under the token).
            empty.image = traitCollection.preferredContentSizeCategory.isAccessibilityCategory ? nil : UIImage(systemName: "person.2")
            empty.text = "No Group Chats"
            empty.secondaryText = "A group chat lets 2 to 6 bots talk together."
            if services.account?.isOpenClaw != true,
               let make = BotMenuHooks.newGroupChat, BotMenuHooks.newGroupChatDisabledReason?() == nil {
                var button = UIButton.Configuration.hqPush()
                button.title = "New Group Chat"
                empty.button = button
                empty.buttonProperties.primaryAction = UIAction { [weak self] _ in if let self { make(self) } }
            }
            config = empty
        } else if activity != .all, noResults {
            var empty = HQEmptyState.configuration(symbol: "line.3.horizontal.decrease.circle", title: kind == .groups ? "No Group Chats" : "No Bots",   // [groups]
                                                   text: kind == .groups ? "No group chat matches \(activity.title)." : "No bot matches \(activity.title).")
            var clear = UIButton.Configuration.hqPush()
            clear.title = "Clear Filters"
            empty.button = clear
            empty.buttonProperties.primaryAction = UIAction { [weak self] _ in self?.clearFilters() }
            config = empty
        } else if showsAllHidden(bots: bots) {
            // [morepages] 3x-morepages §6 (`S/ui-bots/roster-empty.tsx:18-19`).
            var empty = HQEmptyState.configuration(symbol: BotListEmpty.allHiddenSymbol, title: BotListEmpty.allHiddenTitle, text: BotListEmpty.allHiddenText)
            var show = UIButton.Configuration.hqPush()   // [desktoplook3] outlined in the look
            show.title = BotListEmpty.allHiddenButton
            empty.button = show
            empty.buttonProperties.primaryAction = UIAction { [weak self] _ in
                Haptics.play(.selection)
                self?.setSection(.hidden, collapsed: false)
            }
            config = empty
        } else if query.isEmpty, bots.isEmpty, !showsSkeleton, roomsByID.isEmpty || kind == .bots {
            var empty = UIContentUnavailableConfiguration.empty().hqScaled()
            // [offline] §4.3: "Couldn’t Load Bots" with a reason in words and Try Again; a raw code is never shown.
            let failure = rosterStates?.rosterFailure
            var offline = false
            if case .offline = services.connection { offline = true }
            if failure != nil || offline {
                empty.image = UIImage(systemName: "exclamationmark.circle")
                empty.text = RosterStateCopy.cantLoadTitle
                empty.secondaryText = RosterStateCopy.cantLoadReason(connected: services.connection == .ready, busy: failure?.busy ?? false,
                                                                     words: rosterStates?.rosterFailureWords)
                var retry = UIButton.Configuration.hqPush()
                retry.title = RosterStateCopy.tryAgain
                empty.button = retry
                empty.buttonProperties.primaryAction = UIAction { [weak self] _ in self?.retryFromNotice("failed") }
            } else {
                empty.image = UIImage(systemName: "person.2")
                empty.text = "No Bots Yet"
                if services.account?.isOpenClaw == true {
                    empty.secondaryText = "Create an agent here or on your OpenClaw gateway, and it shows up here."
                    if let organizer, organizer.editing != nil {
                        var make = UIButton.Configuration.hqPush()
                        make.title = "New Agent"
                        empty.button = make
                        empty.buttonProperties.primaryAction = UIAction { [weak organizer] _ in organizer?.newBot() }
                    }
                } else if let organizer, organizer.editing != nil {
                    // A bot can be made right here (the bar's + › New Bot); the button is that same flow.
                    empty.secondaryText = "Make a bot here or in Hermes, and it shows up here."
                    var make = UIButton.Configuration.hqPush()
                    make.title = "New Bot"
                    empty.button = make
                    empty.buttonProperties.primaryAction = UIAction { [weak organizer] _ in organizer?.newBot() }
                } else {
                    empty.secondaryText = "Bots you make in Hermes show up here."
                }
            }
            config = empty
        }
        emptyConfiguration = config
        #if targetEnvironment(macCatalyst)
        // [Mac AAA 2026-11-16] The pane's offline state follows the connection (`macOfflineState`).
        let offlineWords = macOfflineState?.text
        if offlineWords != macOfflineShown {
            macOfflineShown = offlineWords
            NotificationCenter.default.post(name: DetailPlaceholderViewController.listStateChanged, object: self)
        }
        #endif
    }

    #if targetEnvironment(macCatalyst)
    private var macOfflineShown: String?
    /// [Mac AAA 2026-11-16] Launched with a saved gateway that doesn't answer, the Mac showed the saved bots and
    /// "No Chat Open" with nothing but a red dot at the sidebar's foot: the list's stale card (§4.2) and the iPhone's
    /// "Offline" header stand on the Bots list, which the Mac folds into its sidebar. The pane beside it says what is
    /// wrong and what the app is doing, in the offline screen's words, with Try Again (the stale card's own retry), as
    /// it shows the folded list's other states (Mac polish #4). Nil while connected, connecting or with no bots.
    var macOfflineState: UIContentUnavailableConfiguration? {
        var offline: String?
        if case .offline(let reason) = services.connection { offline = reason }
        #if DEBUG
        if Self.debugOffline { offline = offline ?? "" }   // [Mac AAA 2026-11-17] tours: the state without a dead gateway
        #endif
        guard let reason = offline, !services.bots.isEmpty, query.isEmpty,
              contentUnavailableConfiguration == nil else { return nil }
        let screen = OfflineCopy.screen(reason: reason, hasAddress: true)
        var state = HQEmptyState.configuration(symbol: ReconnectNotice.symbol(for: ""), title: screen.title, text: screen.recovery)
        var retry = UIButton.Configuration.hqPush()
        retry.title = RosterStateCopy.tryAgain
        state.button = retry
        state.buttonProperties.primaryAction = UIAction { [weak self] _ in self?.retryFromNotice("stale") }
        return state
    }
    #if DEBUG
    static var debugOffline = false
    #endif
    #endif

    /// A link problem shows under the title only once it has lasted this long: the line changes the bar's height, and
    /// a blip (a gateway restart now reconnects in about a second) must not bounce the whole list.
    static let subtitleDelay: TimeInterval = 2
    private var subtitleTimer: Timer?

    /// The gateway link's state, under the title ("Offline" / "Reconnecting…", status ranking #1, spec 02 §6.5).
    private func updateSubtitle() {
        // Settings stream: with two or more gateways the switcher's subtitle is always there ("Offline · Studio").
        if let titleSwitcher, titleSwitcher.isActive { subtitleTimer?.invalidate(); subtitleTimer = nil; titleSwitcher.apply(); return }
        // [offline] §5.1, §5.2: one reading for every header and the reconnect notice ("Offline" after 120 s of
        // reconnecting, "Signed Out" once the gateway ended the session).
        let subtitle = OutageClock.shared.words(services.connection)
        guard navigationItem.subtitle != subtitle else { subtitleTimer?.invalidate(); subtitleTimer = nil; return }
        if subtitle != nil && navigationItem.subtitle == nil {
            // Appearing: wait out a blip first.
            guard subtitleTimer == nil else { return }
            let timer = Timer(timeInterval: Self.subtitleDelay, repeats: false) { [weak self] _ in
                MainActor.assumeIsolated {
                    self?.subtitleTimer = nil
                    self?.applySubtitle()
                }
            }
            RunLoop.main.add(timer, forMode: .common)
            subtitleTimer = timer
            return
        }
        subtitleTimer?.invalidate()
        subtitleTimer = nil
        applySubtitle()
    }

    /// Sets the line for the current state; the bar and the list move together, in one short animation, not a jump.
    private func applySubtitle() {
        if let titleSwitcher, titleSwitcher.isActive { titleSwitcher.apply(); return }      // settings stream
        // [offline] §5.1, §5.2: one reading for every header and the reconnect notice ("Offline" after 120 s of
        // reconnecting, "Signed Out" once the gateway ended the session).
        let subtitle = OutageClock.shared.words(services.connection)
        guard navigationItem.subtitle != subtitle else { return }
        let heightChanges = (subtitle == nil) != (navigationItem.subtitle == nil)
        guard heightChanges, view.window != nil, !HQMotion.reduced, let navigation = navigationController else {
            navigationItem.subtitle = subtitle
            navigationController?.navigationBar.setNeedsLayout()
            navigationController?.view.setNeedsLayout()
            return
        }
        navigation.view.layoutIfNeeded()
        UIView.animate(withDuration: HQMotion.move, delay: 0, options: [.beginFromCurrentState, .allowUserInteraction]) {   // motion-ok: Reduce Motion returned in the guard above
            self.navigationItem.subtitle = subtitle
            navigation.navigationBar.setNeedsLayout()
            navigation.view.setNeedsLayout()
            navigation.view.layoutIfNeeded()
        }
    }

    /// [groups] The room of a row or tile, and of a row only (what a swipe or a drag takes).
    private func room(at indexPath: IndexPath) -> GroupRowModel? {
        switch dataSource.itemIdentifier(for: indexPath) {
        case .room(let id), .roomTile(let id): return roomsByID[id]
        default: return nil
        }
    }

    func rowRoom(at indexPath: IndexPath) -> GroupRowModel? {
        if case .room(let id) = dataSource.itemIdentifier(for: indexPath) { return roomsByID[id] }
        return nil
    }

    /// The row at `indexPath` wears the working ring.
    private func ringed(_ indexPath: IndexPath) -> Bool {
        guard let item = dataSource.itemIdentifier(for: indexPath) else { return false }
        return ringedRows.contains(item)
    }

    private func bot(at indexPath: IndexPath) -> Bot? {
        switch dataSource.itemIdentifier(for: indexPath) {
        case .row(let id), .tile(let id): return botsByID[id]
        default: return nil
        }
    }

    // MARK: - Actions

    private func actions(for bot: Bot) -> BotRowActions {
        BotRowActions(open: { [weak self] in self?.open(bot.id) },
                      markRead: { [weak self] in self?.markRead(bot.id) })
    }

    /// Push immediately. In-memory rows paint at once while disk and gateway reads run in parallel.
    func open(_ id: String) {
        // [botslist] The pick may come while this list has never been on screen (a launch that lands on Sessions or in a
        // chat; Bot Info › Bot Chat from there): its own rows are then stale or empty, so the bot is looked up in the
        // roster itself, and a pick made before the first roster arrives waits for it (parity §3 L227).
        // A gateway promotion can precede the list reload. Its old row may have the same profile and a different chat.
        guard let bot = services.bots.first(where: { $0.id == id }) else {
            if !services.botsLoaded { pendingOpen = (id, Date().addingTimeInterval(Self.pendingOpenWait)) }
            return
        }
        pendingOpen = nil
        ChatViewController.dropHeldPush()   // [mac-feel] the Mac opens the newest pick; a chat still held gives way
        guard let navigation = navigationController, !opening else { return }
        if paneKeepsSelection, onShowKey == ScopedBotKey(accountId: services.account?.id ?? "", profile: id) { return }
        // [botslist] Asked while another tab shows (and this page was perhaps never built): the chat opens where it can
        // be seen, on the Bots tab (L227).
        if !isViewLoaded || view.window == nil, let tabs = navigation.tabBarController, tabs.selectedViewController !== navigation,
           navigation.splitViewController == nil {
            tabs.selectedViewController = navigation
        }
        Haptics.play(.soft)
        let chat = makeChat(services.chat(for: bot))
        chat.hidesBottomBarWhenPushed = true
        chat.navigationItem.largeTitleDisplayMode = .never
        opening = true
        ChatViewController.push(chat, on: navigation) { [weak self] in
            self?.opening = false
            // [botslist] A pick made from a search ends the search: Back shows the whole list (L174).
            if let self, self.isViewLoaded, self.searchController.isActive || !self.query.isEmpty { self.endSearchForPick() }
        }
        // No read here: the dot clears once this open applied fresh history (spec 02 §6.7, `AppModel.chatOpened`).
    }

    /// A chat push is waiting for its first rows: further taps wait too.
    private var opening = false

    /// [botslist] A pick made before the roster knew the bot: opened when the roster brings it, dropped after 10 s
    /// (the chat cannot open without its bot). The newest pick replaces an older one.
    private var pendingOpen: (id: String, until: Date)?
    static let pendingOpenWait: TimeInterval = 10

    private func openPendingIfReady() {
        guard let pending = pendingOpen else { return }
        guard Date() < pending.until else { pendingOpen = nil; return }
        if services.bots.contains(where: { $0.id == pending.id }) { open(pending.id) }
    }

    /// [botslist] A pick from elsewhere is about to open a chat over this list: a search in progress ends first, so
    /// coming Back shows the whole list (parity §3 L174, `S/ui-bots/list-close.ts`).
    func endSearchForPick() {
        guard isViewLoaded else { return }
        if searchController.isActive { searchController.isActive = false }
        if !query.isEmpty {
            searchController.searchBar.text = ""
            query = ""
            reload(animated: false)
        }
        bar?.updateSearchState()
    }

    // MARK: [m9/ipad] Two panes (App/Root/PaneRouter.swift)

    /// Two panes: the row of the chat on show stays marked while the list shows.
    private var paneKeepsSelection = false
    /// The bot whose chat the right pane shows (kept so the mark comes back after the list reloads).
    private var onShowKey: ScopedBotKey?
    /// [groups] The group chat the right pane shows (its room key), marked like a bot's row.
    private var onShowRoom: String?

    /// After the list's rows changed: the mark is put back (a relaunch reopens the chat before the list has rows).
    private func remarkOnShow() {
        if paneKeepsSelection, onShowKey != nil || onShowRoom != nil {
            markOnShow(onShowKey, room: onShowRoom, keepsSelection: true)
        }
    }

    /// Marks the row (and tile) of the bot whose chat the right pane shows, or of the group chat (`room`); nil clears it.
    func markOnShow(_ id: ScopedBotKey?, room: String? = nil, keepsSelection: Bool) {
        // [more-bots] The copies beside the pane (the Mac's Tools › Bots, the iPad's More › Bots) mark the row too.
        if !inMore { for copy in Self.moreCopies.allObjects { copy.markOnShow(id, room: room, keepsSelection: keepsSelection) } }
        paneKeepsSelection = keepsSelection
        onShowKey = keepsSelection ? id : nil
        onShowRoom = keepsSelection ? room : nil
        guard isViewLoaded, dataSource != nil else { return }
        let items = (id.map { key in
            [Item.row(key.profile), Item.tile(key.profile), Item.scopedRow(key.wireKey), Item.scopedTile(key.wireKey)]
        } ?? []) + (room.map { [Item.room($0), Item.roomTile($0)] } ?? [])
        let paths = items.compactMap { dataSource.indexPath(for: $0) }
        for path in collectionView.indexPathsForSelectedItems ?? [] where !paths.contains(path) {
            collectionView.deselectItem(at: path, animated: false)
        }
        paths.forEach { collectionView.selectItem(at: $0, animated: false, scrollPosition: []) }
    }

    /// The bots and group chats as the list shows them now, top to bottom (Next / Previous Chat walk this order). A
    /// group chat's key is `walkKey(room:)`; `walkOpen` opens either.
    var paneOrder: [String] {
        guard isViewLoaded, dataSource != nil else { return [] }
        var seen = Set<String>()
        return dataSource.snapshot().itemIdentifiers.compactMap { item -> String? in
            switch item {
            case .row(let id), .tile(let id): return seen.insert(id).inserted ? id : nil
            case .room(let key), .roomTile(let key):   // [groups]
                let walk = Self.walkKey(room: key)
                return seen.insert(walk).inserted ? walk : nil
            default: return nil
            }
        }
    }

    /// [groups] A group chat in `paneOrder`: its key behind a mark no bot id carries.
    private static let roomWalkMark = "room\u{1F}"
    static func walkKey(room key: String) -> String { roomWalkMark + key }

    /// Next / Previous Chat's pick: a bot's chat, or a group chat (`walkKey(room:)`).
    func walkOpen(_ key: String) {
        if key.hasPrefix(Self.roomWalkMark) { openRoom(String(key.dropFirst(Self.roomWalkMark.count))) } else { open(key) }
    }

    /// A new chat with the bot (row menu › New Chat, Bot Info › New Chat), pushed over the list like its Bot Chat.
    func openNewChat(_ bot: Bot) {
        guard let starter = services as? BotChatStarting else { return }
        push(starter.newChat(for: bot, folder: nil))
    }

    /// Pushes a chat for `model` over the list (Bot Info's recent chats and New Chat).
    func push(_ model: any ChatSessionModel) {
        ChatViewController.dropHeldPush()   // [mac-feel]
        guard let navigation = navigationController, !opening else { return }
        Haptics.play(.soft)
        let chat = makeChat(model)
        chat.hidesBottomBarWhenPushed = true
        chat.navigationItem.largeTitleDisplayMode = .never
        opening = true
        ChatViewController.push(chat, on: navigation) { [weak self] in self?.opening = false }
    }

    /// The cell showing a bot (its row or tile), for anchoring a sheet or a tip.
    func cellView(for id: String) -> UICollectionViewCell? {
        for item in [Item.row(id), .tile(id), .room(id), .roomTile(id)] {   // [groups] a room's cell by its key
            if let indexPath = dataSource.indexPath(for: item), let cell = collectionView.cellForItem(at: indexPath) { return cell }
        }
        return nil
    }

    #if targetEnvironment(macCatalyst)
    /// [mac] Mac polish #32: a bot's (or group chat's, by its key) row in the Mac's sidebar (`MainTabController` sets
    /// it). The Mac's bots are there, the list folded out of sight, so a question or tip points at that row.
    var sidebarRow: ((String) -> UIView?)?
    #endif

    /// What a bot's (or group chat's, by its key) question or tip points at: its cell, or [mac] its sidebar row while
    /// the list is out of sight (Mac polish #32: Delete Bot…'s question came out near the window's left edge, from a
    /// cell off it).
    func anchorView(for id: String) -> UIView? {
        #if targetEnvironment(macCatalyst)
        if listOutOfSight, let row = sidebarRow?(id) { return row }
        #endif
        return cellView(for: id)
    }

    #if targetEnvironment(macCatalyst)
    /// Out of the window, or under a hidden pane (the Bots list folded into the sidebar).
    private var listOutOfSight: Bool {
        guard let shown = viewIfLoaded, shown.window != nil else { return true }
        var view: UIView? = shown
        while let next = view {
            if next.isHidden { return true }
            view = next.superview
        }
        return false
    }
    #endif

    /// The first mute's one-time tip, on the bell it put on the row (once its row has redrawn). [mac] Beside the bot's
    /// sidebar row while the list is out of sight (Mac polish #32).
    func showMuteTip(for id: String) {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.45) { [weak self] in
            guard let self, !UserDefaults.standard.bool(forKey: BotMuteCenter.tipSeenKey), let anchor = self.anchorView(for: id) else { return }
            let tip = MuteTipController()
            guard let popover = tip.popoverPresentationController else { return }
            popover.sourceView = anchor
            let presenter: UIViewController
            if let cell = anchor as? UICollectionViewCell {
                guard self.view.window != nil, self.presentedViewController == nil else { return }
                presenter = self
                // The bell sits on the row's second line, before its pin and unread marks; on a tile, beside the name.
                popover.sourceRect = cell.bounds.height > 100 && cell.bounds.width < 200
                    ? CGRect(x: cell.bounds.midX - dp(10), y: cell.bounds.maxY - dp(24), width: dp(20), height: dp(20))
                    : CGRect(x: cell.bounds.maxX - dp(76), y: cell.bounds.midY + dp(4), width: dp(24), height: dp(20))
                popover.permittedArrowDirections = [.up, .down]
            } else {
                // [mac] Beside the sidebar row, from its window (the list may be out of it).
                guard let root = anchor.window?.rootViewController, root.presentedViewController == nil else { return }
                presenter = root
                popover.sourceRect = anchor.bounds
                popover.permittedArrowDirections = [.left, .right]
            }
            BotMuteCenter.shared.markTipSeen()
            presenter.present(tip, animated: true)
        }
    }

    private func markRead(_ id: String) {
        guard let bot = botsByID[id], bot.unread else { return }
        services.markRead(bot)
    }

    /// Whether a block's rows are folded away. A block drawn without a header (the unassigned rows once the last user
    /// section is gone) never is, whatever was folded while it had one: nothing would be left to unfold it.
    private func isFolded(_ id: BotListSectionID) -> Bool {
        collapsed.contains(id) && sections.first { $0.id == id }.map { $0.title != nil } ?? true
    }

    /// Collapses or expands a section (session-only state).
    func setSection(_ section: BotListSectionID, collapsed isCollapsed: Bool) {
        if isCollapsed { collapsed.insert(section) } else { collapsed.remove(section) }
        reload(animated: true)
    }

    /// Fills the search field and filters the list, as typing would.
    func search(_ text: String) {
        bar.openSearch()
        searchController.searchBar.text = text
        updateSearchResults(for: searchController)
    }

    // MARK: - Bar (`S/ui-bots/roster-bar.tsx`)

    /// [filters-only] Filter is always on the bar, as Sessions' is (owner 2026-11-03: it waited for 8 bots, a second
    /// gateway or a hidden bot, so a short list never reached Sort By › Manual). The bar only says whether a filter is
    /// on; [groups] its token names both filters.
    private func updateBar() {
        bar.setFilterActive(BotsBar.filtersActive(kind: kind, activity: activity), token: BotsBar.token(kind: kind, activity: activity))
    }

    /// Activity ›, Sort By ›, then Show N Hidden Bots and Clear Filters (`S/ui-bots/roster-filters.ts`).
    /// [filters-only] Filters only (owner 2026-11-03): no Switch Gateway here, the title's switcher holds the gateways
    /// (the same items, with Add Gateway… and Manage Gateways…).
    private func filterMenu() -> [UIMenuElement] {
        let isOpenClaw = services.account?.isOpenClaw == true
        let choices = BotActivityFilter.allCases.map { choice in
            UIAction(title: choice.title, state: choice == activity ? .on : .off) { [weak self] _ in self?.setActivity(choice) }
        }
        let activityMenu = UIMenu(title: "Activity", image: UIImage(systemName: "clock.arrow.circlepath"),
                                  options: .singleSelection, children: choices)
        activityMenu.accessibilityValue = activity.title
        var items: [UIMenuElement] = [activityMenu]
        if !isOpenClaw {
            items += arrangeMenus()
            items.append(chatsUnderMenu())   // [chats-under]
            if groups != nil {   // [groups] Show › (All, Bots, Group Chats) leads the menu
                let kinds = BotKindFilter.allCases.map { choice in
                    let action = UIAction(title: choice.title, state: choice == kind ? .on : .off) { [weak self] _ in self?.setKind(choice) }
                    action.accessibilityIdentifier = "filter.show.\(choice.rawValue)"
                    return action
                }
                let showMenu = UIMenu(title: "Show", image: UIImage(systemName: "person.2"), options: .singleSelection, children: kinds)
                showMenu.accessibilityValue = kind.title
                items.insert(showMenu, at: 0)
            }
        }
        var tail: [UIMenuElement] = []
        if !isOpenClaw, let hidden = showHiddenAction() { tail.append(hidden) }
        if activity != .all || (!isOpenClaw && kind != .all) {   // [groups]
            tail.append(UIAction(title: "Clear Filters", image: UIImage(systemName: "xmark")) { [weak self] _ in self?.clearFilters() })
        }
        if !tail.isEmpty { items.append(UIMenu(options: .displayInline, children: tail)) }
        return items
    }

    /// Filter › Show N Hidden Bots, nil with nothing hidden. Hidden rooms count too (UX study #254): the item opens the
    /// one Hidden section. Only what the Show filter puts there: rooms under Show › All, bots unless it is Show › Groups.
    /// [mac] The Mac's sidebar offers it on its right click (`changed` redraws it), read from the roster: the list it
    /// fills is never on show there.
    func showHiddenAction(changed: @escaping () -> Void = {}) -> UIAction? {
        var seen = Set<String>()
        let hiddenBots = services.bots.filter { $0.hidden && seen.insert($0.id).inserted }.count
        let hiddenRooms = (groups?.groupStore?.rows() ?? []).filter(\.hidden).count
        let hiddenCount = (kind == .groups ? 0 : hiddenBots) + (kind == .all ? hiddenRooms : 0)
        guard hiddenCount > 0 else { return nil }
        let showing = railShowsHidden
        // Owner 2026-11-17 (Mac calls Q12): the count in the words ("Show 3 Hidden Bots"), not in brackets after them.
        return UIAction(title: "Show \(hiddenCount) Hidden \(hiddenCount == 1 ? "Bot" : "Bots")", image: UIImage(systemName: "eye"),
                        state: showing ? .on : .off) { [weak self] _ in
            Haptics.play(.selection)
            self?.setSection(.hidden, collapsed: showing)
            changed()
        }
    }

    /// The Hidden section is open (Show Hidden Bots).
    var railShowsHidden: Bool { !collapsed.contains(.hidden) }

    /// The Filter menu's Sort By › and Group By ›. `changed` runs after a pick. [mac] Mac polish #30: the Mac's sidebar
    /// offers them on its right click: its bots follow both, and the Filter button is never on show there.
    func arrangeMenus(changed: @escaping () -> Void = {}) -> [UIMenuElement] {
        guard services.account?.isOpenClaw != true else { return [] }
        var items: [UIMenuElement] = []
        if organizer?.editing != nil {   // [manualorder] Sort By › Recent Activity, Manual
            let sorts = BotSortOrder.allCases.map { choice in
                let action = UIAction(title: choice.title, state: choice == sortOrder ? .on : .off) { [weak self] _ in
                    self?.setSort(choice)
                    changed()
                }
                action.accessibilityIdentifier = "filter.sort.\(choice.rawValue)"
                return action
            }
            let sortMenu = UIMenu(title: "Sort By", image: UIImage(systemName: "arrow.up.arrow.down"),
                                  options: .singleSelection, children: sorts)
            sortMenu.accessibilityValue = sortOrder.title
            items.append(sortMenu)
        }
        // [bots-groupby] Group By › Sections, None (tester 2026-11-05).
        let groupings = BotGroupBy.allCases.map { choice in
            let action = UIAction(title: choice.title, state: choice == groupBy ? .on : .off) { [weak self] _ in
                self?.setGroupBy(choice)
                changed()
            }
            action.accessibilityIdentifier = "filter.groupby.\(choice.rawValue)"
            return action
        }
        let groupMenu = UIMenu(title: "Group By", image: UIImage(systemName: "square.stack.3d.up"),
                               options: .singleSelection, children: groupings)
        groupMenu.accessibilityValue = groupBy.title
        items.append(groupMenu)
        // [pinned-rows] Pinned Bots › Faces, Rows (owner 2026-11-08).
        let looks = BotPinnedLook.allCases.map { choice in
            let action = UIAction(title: choice.title, state: choice == BotPinnedLook.saved ? .on : .off) { [weak self] _ in
                self?.setPinnedLook(choice)
                changed()
            }
            action.accessibilityHint = choice.subtitle
            action.accessibilityIdentifier = "filter.pinned.\(choice.rawValue)"
            return action
        }
        let pinnedMenu = UIMenu(title: "Pinned Bots", image: UIImage(systemName: "pin"),
                                options: .singleSelection, children: looks)
        pinnedMenu.accessibilityValue = BotPinnedLook.saved.title
        items.append(pinnedMenu)
        return items
    }

    /// [pinned-rows] Filter › Pinned Bots: the pins drawn again as faces or as rows, kept on this device.
    func setPinnedLook(_ next: BotPinnedLook) {
        guard next != BotPinnedLook.saved else { return }
        Haptics.play(.selection)
        BotPinnedLook.saved = next
        AppLog.note("bots", "pinned bots as \(next.rawValue)")
        reload(animated: true)
    }

    /// [chats-under] Filter › Chats Under Bots: Off, Pinned Only, Pinned + Recent, and how many recent chats. [mac] The
    /// Mac's sidebar offers it on its right click too (the Filter button is never on show there).
    func chatsUnderMenu() -> UIMenu {
        let all = BotChatsPrefs.all
        let nodes = BotChatsChoice.menuNodes(current: all, own: nil, all: all) { [weak self] picked in
            self?.setChatsUnder(picked ?? .standard)
        }
        let menu = UIMenu(title: "Chats Under Bots", image: UIImage(systemName: "bubble.left.and.bubble.right"),
                          children: UIMenuBuilderResult.elements(nodes))
        menu.accessibilityValue = all.summary
        return menu
    }

    func setChatsUnder(_ next: BotChatsChoice) {
        guard next != BotChatsPrefs.all else { return }
        Haptics.play(.selection)
        BotChatsPrefs.all = next
        AppLog.trace("bots", "chats under bots: \(next.stored)")
        reload(animated: true)
    }

    /// [chats-under] A bot's own choice from its hold menu (nil: same as all bots).
    func setChatsUnder(_ next: BotChatsChoice?, for bot: String) {
        guard next != BotChatsPrefs.own(bot) else { return }
        Haptics.play(.selection)
        BotChatsPrefs.setOwn(next, for: bot)
        AppLog.trace("bots", "chats under bot \(AppLog.tag(bot)): \(next?.stored ?? "same as all")")
        reload(animated: true)
    }

    /// The phone and tablet drawer belongs to the current Hermes gateway. Other clients keep the Sessions route.
    static func drawerApp(_ services: any AppServices) -> AppModel? {
        guard !DeviceWord.isMac, services.account?.isOpenClaw == false else { return nil }
        return services as? AppModel
    }

    /// Chats that can appear in the main drawer list, excluding its separate runs and outside chats views.
    static func drawerChats(_ app: AppModel) -> [SessionSummary] {
        let hidden = SessionStrip.phoneHiddenChats(app: app)
        let store = app.sessionStore
        let archived = store?.archivedProjects ?? []
        return app.sessionsOutsideKeptProjects.filter { chat in
            guard SessionStripRules.isPhoneChat(chat, hidden: hidden), !ChatSource.isMessaging(chat.source) else { return false }
            // Some background probes use a regular source. The raw row distinguishes these from user chats.
            if let store, store.showBackgroundRuns, let row = store.row(for: chat.id), row.profile == chat.profile,
               SessionRules.isBackgroundRun(row) || SessionStore.isScheduledRun(row) { return false }
            if !archived.isEmpty, let store, archived.contains(store.projectKeyFor(chat)) { return false }
            return true
        }
    }

    var usesChatDrawer: Bool { Self.drawerApp(services) != nil }
    var canOpenChats: Bool { usesChatDrawer || Self.sessionsListed }
    static var sessionsListed: Bool { MainTabController.current.map { $0.controller(for: .sessions) != nil } ?? true }

    /// A nil profile is the bar's All Chats button. “N more” and the row menu stay scoped to their bot.
    func openAllChats(of id: String?) {
        #if !targetEnvironment(macCatalyst)
        if let app = Self.drawerApp(services), let account = app.account?.id {
            let show: @MainActor () -> Void = { [weak self, weak app] in
                guard let self, let app, app.account?.id == account, self.viewIfLoaded?.window != nil else { return }
                self.endSearchForPick()
                PhoneBotChats.present(from: self, app: app, profile: id)
            }
            if searchController.isActive, searchController.presentingViewController != nil {
                searchController.dismiss(animated: false) { show() }
            } else {
                show()
            }
            return
        }
        #endif
        guard let root = MainTabController.current, Self.sessionsListed else { return }
        Haptics.play(.soft)
        root.select(.sessions)
        let list = root.sessionsViewController
        list.navigationController?.popToRootViewController(animated: false)
        list.pickBot(id)
    }

    func setActivity(_ next: BotActivityFilter) {
        guard next != activity else { return }
        Haptics.play(.selection)
        activity = next
        reload(animated: true)
    }

    /// [bots-groupby] Filter › Group By: the list drawn again, sections or one list.
    func setGroupBy(_ next: BotGroupBy) {
        guard next != groupBy else { return }
        Haptics.play(.selection)
        groupBy = next
        AppLog.note("bots", "group by \(next.rawValue)")
        reload(animated: true)
    }

    /// [manualorder] Filter › Sort By, kept on this device for the gateway account (`BotStore.rowsManual`).
    var sortOrder: BotSortOrder { organizer?.editing?.rowsManual == true ? .manual : .recent }

    /// Sort By › Manual keeps every row where it is now; Recent Activity drops the saved order.
    func setSort(_ next: BotSortOrder) {
        guard next != sortOrder, let editing = organizer?.editing else { return }
        Haptics.play(.selection)
        editing.setRowsManual(next == .manual)
        reload(animated: true)
    }

    func clearFilters() {
        if kind != .all {   // [groups]
            kind = .all
            // Only Show was set: `setActivity` has nothing to change, so the tick is played here.
            if activity == .all { Haptics.play(.selection); reload(animated: true) }
        }
        setActivity(.all)
    }

    /// [groups] Filter › Show.
    func setKind(_ next: BotKindFilter) {
        guard next != kind else { return }
        Haptics.play(.selection)
        kind = next
        reload(animated: true)
    }

    /// [groups] Opens a room over the list (its unread mark clears as it shows).
    func openRoom(_ key: String) {
        guard !opening else { return }
        groups?.openRoom(key, from: self)
    }

    private func toggle(_ section: BotListSectionID) {
        Haptics.play(.selection)
        if case .gateway(let accountId) = section {
            GatewayGroupPrefs.toggleCollapsed(accountId)
            return
        }
        if collapsed.contains(section) { collapsed.remove(section) } else { collapsed.insert(section) }
        reload(animated: true)
    }

    private func pulledToRefresh() {
        if isAllGatewaysActive { appModel?.gatewayPool.refreshAll() }
        let generation = pull.begin(collectionView)
        if let store = (services as? AppModel)?.botStore {
            Task { [weak self] in
                await store.refresh()
                self?.pull.finish(generation)
            }
        } else {
            services.refreshBots()
            pull.finish(generation)
        }
        BotFaces.shared.refreshAll()
    }

    func showAccount() {
        let account = AccountViewController(services: services)
        present(account, animated: true)
    }

    // MARK: - UICollectionViewDelegate

    func collectionView(_ collectionView: UICollectionView, shouldSelectItemAt indexPath: IndexPath) -> Bool {
        if case .skeleton = dataSource.itemIdentifier(for: indexPath) { return false }
        return true
    }

    func collectionView(_ collectionView: UICollectionView, shouldHighlightItemAt indexPath: IndexPath) -> Bool {
        switch dataSource.itemIdentifier(for: indexPath) {
        case .row, .tile, .room, .roomTile, .chat, .more, .scopedRow, .scopedTile, .scopedRoom, .scopedRoomTile, .gatewayStatus: return true
        // Settings stream fix: a collection view selects only what it may highlight, so a header tap never toggled its
        // section (Hidden stayed shut). Its background is clear: nothing shows.
        case .header: return true
        default: return false
        }
    }

    /// A finger rests on a bot: read its chat now, so the open that may follow paints at once (spec 03 §4.1).
    func collectionView(_ collectionView: UICollectionView, didHighlightItemAt indexPath: IndexPath) {
        swipePeek.cancel()   // [botslist] a tap during the peek opens the chat as usual
        guard let bot = bot(at: indexPath) else { return }
        services.prefetchChat(for: bot)
    }

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath) {
        switch dataSource.itemIdentifier(for: indexPath) {
        case .row(let id), .tile(let id): open(id)
        case .room(let key), .roomTile(let key): openRoom(key)   // [groups]
        case .scopedRow(let wireKey), .scopedTile(let wireKey):
            if let item = unifiedRoster?.botsByWireKey[wireKey], let appModel {
                appModel.focusGatewayForUnifiedOpen(accountId: item.accountId, from: self) { [weak self] in
                    self?.open(item.bot.id)
                }
            }
        case .scopedRoom(let wireKey), .scopedRoomTile(let wireKey):
            if let item = unifiedRoster?.roomsByWireKey[wireKey], let appModel {
                appModel.focusGatewayForUnifiedOpen(accountId: item.accountId, from: self) { [weak self] in
                    self?.openRoom(item.room.id)
                }
            }
        case .gatewayStatus(let accountId):
            collectionView.deselectItem(at: indexPath, animated: true)
            if let meta = unifiedRoster?.metaByAccountId[accountId], let appModel {
                if meta.statusLabel == "Signed Out", let acc = appModel.signIn.store.accounts.first(where: { $0.id == accountId }) {
                    AddGatewayFlow.present(from: self, services: appModel, prefill: acc)
                } else if meta.statusLabel == "Sleeping" || meta.statusLabel == "Offline" {
                    if meta.isPrimary {
                        appModel.client?.reconnectNow()
                        appModel.refreshBots()
                    } else {
                        appModel.gatewayPool.wakeAndConnect(accountId: accountId)
                    }
                }
            }
        case .chat(let key):   // [chats-under]
            if let session = chatRows[key]?.session { push(services.chat(for: session)) }
        case .more(let id):
            collectionView.deselectItem(at: indexPath, animated: true)
            openAllChats(of: id)
        case .header(let section):
            collectionView.deselectItem(at: indexPath, animated: false)
            toggle(section)
        default:
            collectionView.deselectItem(at: indexPath, animated: false)
        }
    }

    func collectionView(_ collectionView: UICollectionView, contextMenuConfigurationForItemsAt indexPaths: [IndexPath],
                        point: CGPoint) -> UIContextMenuConfiguration? {
        if let at = indexPaths.first, case .chat(let key) = dataSource.itemIdentifier(for: at), let session = chatRows[key]?.session {
            return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
                guard let self, let node = BotChatsUnder.shortcutNode(session, services: self.services) else { return nil }
                return BotMenuNode.uiMenu([node], title: SessionRowView.title(session)).menu
            }
        }
        // [groups] A room's menu: Group Info, Pin, Mute, Mark as Unread, Move to Section (with sections), Delete Group Chat.
        if let indexPath = indexPaths.first, let room = room(at: indexPath), let groups {
            let source = collectionView.cellForItem(at: indexPath)
            return UIContextMenuConfiguration(identifier: room.id as NSString, previewProvider: nil) { [weak self, weak source] _ in
                guard let self else { return nil }
                return BotMenuNode.uiMenu(self.roomMenuNodes(room, services: groups, source: { source }), title: room.name).menu
            }
        }
        // [all-gateways] Gateway section header menu: Reconnect/Wake/Sign In, Focus Only, Move Up/Down, Manage Gateways.
        if let indexPath = indexPaths.first, case .header(.gateway(let accountId)) = dataSource.itemIdentifier(for: indexPath),
           let meta = unifiedRoster?.metaByAccountId[accountId], let appModel {
            let ordered = unifiedRoster?.orderedAccountIds ?? []
            return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self, weak appModel] _ in
                appModel?.gatewayHeaderMenu(for: meta, orderedIds: ordered, from: self)
            }
        }
        // [all-gateways] Scoped bot row menu: primary uses full organizer menu; secondary opens/switches to that bot.
        if let indexPath = indexPaths.first, let item = dataSource.itemIdentifier(for: indexPath) {
            let wireKey: String? = switch item {
            case .scopedRow(let k), .scopedTile(let k): k
            default: nil
            }
            if let wireKey, let scoped = unifiedRoster?.botsByWireKey[wireKey] {
                if scoped.accountId == services.account?.id, let organizer {
                    return organizer.contextMenu(for: scoped.bot)
                }
                return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
                    let open = UIAction(title: "Open Chat", image: UIImage(systemName: "bubble.left")) { [weak self] _ in
                        guard let self, let appModel = self.appModel else { return }
                        appModel.focusGatewayForUnifiedOpen(accountId: scoped.accountId, from: self) { [weak self] in
                            self?.open(scoped.bot.id)
                        }
                    }
                    var actions = [open]
                    if self?.usesChatDrawer == true, !scoped.bot.hidden {
                        actions.append(UIAction(title: "View Chats", image: UIImage(systemName: "bubble.left.and.bubble.right")) { [weak self] _ in
                            guard let self, let appModel = self.appModel else { return }
                            appModel.focusGatewayForUnifiedOpen(accountId: scoped.accountId, from: self) { [weak self] in
                                guard self?.services.account?.id == scoped.accountId else { return }
                                self?.openAllChats(of: scoped.bot.id)
                            }
                        })
                    }
                    return UIMenu(title: scoped.actionName, children: actions)
                }
            }
        }
        // [botsminimal] A user section's name: Rename…, Move Up, Move Down, Delete Section.
        if let indexPath = indexPaths.first, case .header(.user(let sectionId)) = dataSource.itemIdentifier(for: indexPath), let organizer {
            return organizer.sectionContextMenu(sectionId)
        }
        guard let indexPath = indexPaths.first, let bot = bot(at: indexPath) else { return nil }
        if let organizer { return organizer.contextMenu(for: bot) }                 // settings stream: the full row menu
        return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
            let open = UIAction(title: "Open Chat", image: UIImage(systemName: "bubble.left")) { _ in self?.open(bot.id) }
            let read = UIAction(title: "Mark as Read", image: UIImage(systemName: "checkmark.message"),
                                attributes: bot.unread ? [] : .disabled) { _ in self?.markRead(bot.id) }
            return UIMenu(children: [open, read])
        }
    }

    /// [groups] A room's row menu, held or from its More swipe: Group Info, Pin, Mute, Mark as Unread, Hide, Move to
    /// Section (with sections), Delete Group Chat.
    func roomMenuNodes(_ room: GroupRowModel, services groups: any GroupServices, source: @escaping () -> UIView?) -> [BotMenuNode] {
        var nodes = GroupActions.menuNodes(for: room, services: groups, host: self, source: source)
        // [bots-groupby] Filed among the bots' sections from its menu too, not only by a drag (audit 05-3: the More
        // swipe's menu left it out, though the empty section's hint names it).
        if let move = organizer?.roomMoveNode(for: room) { nodes.insert(move, at: max(0, nodes.count - 1)) }
        return nodes
    }

    /// The lifted row or tile on an opaque card of its own. Left to UIKit, a cell with a clear background gets a
    /// captured backdrop instead (a portal of what is behind the cell); when a tall menu moves the preview up, that
    /// capture shows whatever is behind the new spot, so the pinned tiles and the title drew through the lifted row,
    /// undimmed (owner, build 245).
    func collectionView(_ collectionView: UICollectionView, contextMenuConfiguration configuration: UIContextMenuConfiguration,
                        highlightPreviewForItemAt indexPath: IndexPath) -> UITargetedPreview? {
        liftedPreview(at: indexPath)
    }

    func collectionView(_ collectionView: UICollectionView, contextMenuConfiguration configuration: UIContextMenuConfiguration,
                        dismissalPreviewForItemAt indexPath: IndexPath) -> UITargetedPreview? {
        liftedPreview(at: indexPath)
    }

    /// [botslist] A tap on the lifted row or tile of the hold menu opens its chat (or its room), and the menu goes
    /// (parity §3 L173, `S/ui-bots/bot-row.tsx:354-362`). The preview stays the row itself: no transcript is opened
    /// just to peek.
    func collectionView(_ collectionView: UICollectionView, willPerformPreviewActionForMenuWith configuration: UIContextMenuConfiguration,
                        animator: any UIContextMenuInteractionCommitAnimating) {
        guard let key = configuration.identifier as? String else { return }
        animator.preferredCommitStyle = .dismiss
        animator.addCompletion { [weak self] in
            guard let self else { return }
            if self.botsByID[key] != nil, self.dataSource.indexPath(for: .row(key)) != nil || self.dataSource.indexPath(for: .tile(key)) != nil {
                self.open(key)
            } else if self.roomsByID[key] != nil {
                self.openRoom(key)
            }
        }
    }

    /// [botslist] A user section's header cell (the Delete Section question is anchored on its ⋯).
    func headerCell(forSection id: String) -> UICollectionViewCell? {
        dataSource.indexPath(for: .header(.user(id))).flatMap { collectionView.cellForItem(at: $0) }
    }

    private func liftedPreview(at indexPath: IndexPath) -> UITargetedPreview? {
        guard let cell = collectionView.cellForItem(at: indexPath), cell.window != nil else { return nil }
        if Theme.isDesktop {   // [desktoplook2] flat and outlined, no drop shadow
            switch dataSource.itemIdentifier(for: indexPath) {
            case .tile, .roomTile: return UITargetedPreview(view: cell, parameters: DesktopLayout.liftParameters(for: cell.bounds, inset: 0))
            case .row, .room: return UITargetedPreview(view: cell, parameters: DesktopLayout.liftParameters(for: cell.bounds))
            case .header(.user): return UITargetedPreview(view: cell, parameters: DesktopLayout.liftParameters(for: Self.headerLift(cell), inset: 0))
            default: return nil
            }
        }
        let parameters = UIPreviewParameters()
        parameters.backgroundColor = HQPalette.lifted
        switch dataSource.itemIdentifier(for: indexPath) {
        case .tile, .roomTile:
            parameters.visiblePath = UIBezierPath(roundedRect: cell.bounds, cornerRadius: dp(22))
        case .row, .room:
            parameters.visiblePath = UIBezierPath(roundedRect: cell.bounds.insetBy(dx: dp(16), dy: dp(0)), cornerRadius: dp(18))
        case .header(.user):   // [botsminimal] the name lifts as a pill, clear of the space above it
            parameters.visiblePath = UIBezierPath(roundedRect: Self.headerLift(cell), cornerRadius: dp(14))
        default:
            return nil
        }
        return UITargetedPreview(view: cell, parameters: parameters)
    }

    /// [botsminimal] What of a section header lifts for its menu: below the header's top padding
    /// (`BotSectionHeaderView`), a little in from the sides.
    private static func headerLift(_ cell: UICollectionViewCell) -> CGRect {
        let top: CGFloat = Theme.isDesktop ? 10 : 8
        var box = cell.bounds.insetBy(dx: Theme.isDesktop ? dp(8) : dp(12), dy: 0)
        box.origin.y += top
        box.size.height -= top
        return box
    }

    // MARK: - Settings stream hooks (1x-settings §4.4, §5.5)

    /// The bot of a list row (not a tile): what a drag lifts.
    func rowBot(at indexPath: IndexPath) -> Bot? {
        if case .row(let id) = dataSource.itemIdentifier(for: indexPath) { return botsByID[id] }
        return nil
    }

    /// The bot of a pinned tile (what a tile drag lifts).
    func tileBot(at indexPath: IndexPath) -> Bot? {
        if case .tile(let id) = dataSource.itemIdentifier(for: indexPath) { return botsByID[id] }
        return nil
    }

    /// The tiles as shown, first first (bot ids).
    var tileIDs: [String] {
        let snapshot = dataSource.snapshot()
        guard snapshot.sectionIdentifiers.contains(.list(.tiles)) else { return [] }
        return snapshot.itemIdentifiers(inSection: .list(.tiles)).compactMap { if case .tile(let id) = $0 { id } else { nil } }
    }

    /// The pinned bots in the tiles' block, first first: tiles, or the rows that stand in for them at accessibility sizes.
    var pinnedTileIDs: [String] { sections.first { $0.id == .tiles }?.bots.map(\.id) ?? [] }

    /// The Pinned section's hint item (not a section id: those are never this).
    static let pinnedOverflowHint = "pins:overflow"

    /// [a11y] Move Earlier / Move Later as named actions on a pinned bot's tile (or its row at accessibility sizes).
    private func pinMoveActions(for bot: Bot) -> [BotAccessibilityAction] {
        guard let organizer else { return [] }
        return organizer.pinMoves(for: bot).map { move in
            BotAccessibilityAction(name: move.title) { [weak organizer] in organizer?.movePin(bot, by: move.delta) }
        }
    }

    /// [manualorder] Move Up / Move Down as named actions on a row (VoiceOver, Switch Control): what a drag does.
    private func rowMoveActions(for bot: Bot) -> [BotAccessibilityAction] {
        guard let organizer else { return [] }
        return organizer.rowMoves(for: bot).map { move in
            BotAccessibilityAction(name: move.title) { [weak organizer] in organizer?.moveRow(bot, by: move.delta) }
        }
    }

    /// [manualorder] The block a bot's row is drawn in, when Sort By › Manual orders that block (Pinned, a section, the
    /// unassigned rows, Hidden); nil for a tile, a search or filter result, or a folded tile at accessibility sizes.
    func rowBlock(of id: String) -> BotListSection? {
        sections.first { BotsOrganizer.isOrderedBlock($0.id) && $0.bots.contains { $0.id == id } }
    }

    /// [manualorder] Where a row dropped at `destination` (an insertion point, the dragged row left out) lands: its
    /// block and its place among that block's rows. Just above a header is the end of the open block before it. nil:
    /// not among a block's rows.
    func rowPlace(at destination: IndexPath, dragging id: String) -> (block: BotListSectionID, index: Int)? {
        let snapshot = dataSource.snapshot()
        let ids = snapshot.sectionIdentifiers
        guard ids.indices.contains(destination.section) else { return nil }
        var index = destination.section
        var items = snapshot.itemIdentifiers(inSection: ids[index]).filter { $0 != .row(id) }
        var at = min(max(0, destination.item), items.count)
        if at == 0, case .header? = items.first, index > 0, case .list(let previous) = ids[index - 1],
           BotsOrganizer.isOrderedBlock(previous), !isFolded(previous) {
            index -= 1
            items = snapshot.itemIdentifiers(inSection: ids[index]).filter { $0 != .row(id) }
            at = items.count
        }
        guard case .list(let block) = ids[index], BotsOrganizer.isOrderedBlock(block),
              let rows = sections.first(where: { $0.id == block })?.bots.map(\.id) else { return nil }
        let members = Set(rows)
        let place = items.prefix(at).filter { if case .row(let row) = $0 { members.contains(row) } else { false } }.count
        return (block, place)
    }

    /// [manualorder] Whether the point is over a section's header (a drop there files the bot, as before: no place).
    func isHeader(at point: CGPoint) -> Bool {
        guard let path = collectionView.indexPathForItem(at: point), case .header? = dataSource.itemIdentifier(for: path) else { return false }
        return true
    }

    /// [manualorder] A block's rows show in the order `ids` now, before the roster's rebuild lands (same order, no
    /// motion then). Other items (the header, a hint, rooms) keep their places.
    func showRows(_ ids: [String], in block: BotListSectionID, animated: Bool) {
        var snapshot = dataSource.snapshot()
        guard snapshot.sectionIdentifiers.contains(.list(block)) else { return }
        let moving = Set(ids)
        let listed = snapshot.itemIdentifiers(inSection: .list(block))
        // [chats-under] A bot's chats move with it.
        let attached = Dictionary(grouping: listed.filter { Self.chatOwner($0) != nil }, by: { Self.chatOwner($0) ?? "" })
        let items = listed.filter { Self.chatOwner($0) == nil }
        let current = items.compactMap { item -> String? in if case .row(let id) = item, moving.contains(id) { id } else { nil } }
        guard current.count == ids.count, Set(current) == moving, current != ids else { return }
        var queue = ids[...]
        let next = items.map { item -> Item in
            if case .row(let id) = item, moving.contains(id), let placed = queue.popFirst() { return .row(placed) }
            return item
        }.flatMap { item -> [Item] in
            if case .row(let id) = item { return [item] + (attached[id] ?? []) }
            return [item]
        }
        snapshot.deleteItems(listed)
        snapshot.appendItems(next, toSection: .list(block))
        if let index = sections.firstIndex(where: { $0.id == block }) { sections[index].bots = BotRowOrder.ordered(sections[index].bots, by: ids) }
        dataSource.apply(snapshot, animatingDifferences: animated && !HQMotion.reduced)
        remarkOnShow()   // [m9/ipad]
    }

    /// [manualorder] A block's rows as shown, top first (bot ids).
    func sectionRows(_ block: BotListSectionID) -> [String] { sections.first { $0.id == block }?.bots.map(\.id) ?? [] }

    /// [manualorder] A row's place in the list now (a drop's landing spot).
    func indexPath(forRow id: String) -> IndexPath? { dataSource.indexPath(for: .row(id)) }

    /// Brings a bot's row (or tile) into view and lights it briefly: Show in Bots, a Duplicate. Its row may land a moment
    /// later (or, with `leaving`, may still stand in that block), so it looks again for up to about 2 s.
    func reveal(_ id: String, leaving: BotListSectionID? = nil, attempts: Int = 12) {
        guard isViewLoaded, dataSource != nil else { return }
        let found = [Item.row(id), .tile(id)].lazy.compactMap { self.dataSource.indexPath(for: $0) }.first
        guard let indexPath = found, leaving == nil || listSectionID(at: indexPath) != leaving else {
            guard attempts > 0 else { return }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self] in self?.reveal(id, leaving: leaving, attempts: attempts - 1) }
            return
        }
        guard view.window != nil, let frame = collectionView.layoutAttributesForItem(at: indexPath)?.frame else { return }
        let visible = collectionView.bounds.inset(by: collectionView.adjustedContentInset)
        let scrolls = !visible.contains(frame)
        if scrolls { collectionView.scrollToItem(at: indexPath, at: .centeredVertically, animated: !HQMotion.reduced) }
        DispatchQueue.main.asyncAfter(deadline: .now() + (scrolls ? 0.35 : 0)) { [weak self] in
            guard let self, let cell = self.cellView(for: id) else { return }
            cell.isHighlighted = true
            if self.presentedViewController == nil { UIAccessibility.post(notification: .layoutChanged, argument: cell) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.8) { [weak cell] in cell?.isHighlighted = false }
        }
    }

    /// Whether `indexPath` is a slot in the tile grid.
    func isTileSlot(_ indexPath: IndexPath) -> Bool { dataSource.sectionIdentifier(for: indexPath.section) == .list(.tiles) }

    /// A tile drop: the grid shows `ids` in this order now, before the roster's rebuild lands (same order, no motion).
    func showTiles(_ ids: [String]) {
        var snapshot = dataSource.snapshot()
        let current = tileIDs
        guard Set(ids) == Set(current), ids != current else { return }
        // [groups] Room tiles keep their place after the bots' tiles.
        let roomTiles = snapshot.itemIdentifiers(inSection: .list(.tiles)).filter { if case .roomTile = $0 { true } else { false } }
        snapshot.deleteItems(current.map { .tile($0) } + roomTiles)
        snapshot.appendItems(ids.map { .tile($0) } + roomTiles, toSection: .list(.tiles))
        dataSource.apply(snapshot, animatingDifferences: false)
        remarkOnShow()   // [m9/ipad]
    }

    /// The block an index path belongs to (a drop target).
    func listSectionID(at indexPath: IndexPath) -> BotListSectionID? {
        guard let section = dataSource.sectionIdentifier(for: indexPath.section), case .list(let id) = section else { return nil }
        return id
    }

    /// The block under a point (between rows, or below the last one in a block).
    func listSectionID(near point: CGPoint) -> BotListSectionID? {
        if let indexPath = collectionView.indexPathForItem(at: point) { return listSectionID(at: indexPath) }
        let visible = collectionView.indexPathsForVisibleItems.sorted()
        var best: (BotListSectionID, CGFloat)?
        for indexPath in visible {
            guard let frame = collectionView.layoutAttributesForItem(at: indexPath)?.frame, let id = listSectionID(at: indexPath) else { continue }
            let distance = frame.contains(point) ? 0 : min(abs(frame.minY - point.y), abs(frame.maxY - point.y))
            if best == nil || distance < best!.1 { best = (id, distance) }
        }
        return best?.0
    }

    /// The drop target changed: its header redraws highlighted.
    func dropTargetChanged() {
        var snapshot = dataSource.snapshot()
        let headers = snapshot.itemIdentifiers.filter { if case .header = $0 { return true } else { return false } }
        guard !headers.isEmpty else { return }
        for item in headers { signatures[item] = signature(item) }
        snapshot.reconfigureItems(headers)
        dataSource.apply(snapshot, animatingDifferences: false)
        remarkOnShow()   // [m9/ipad]
    }

    // MARK: - Search

    func updateSearchResults(for searchController: UISearchController) {
        bar?.updateSearchState()
        let text = (bar?.query ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard text != query else { return }
        query = text
        reload(animated: false)
    }
}
