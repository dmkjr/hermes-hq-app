// The Sessions tab (spec 02 §9, spec 06 §6.4): sessions in the web's date groups, newest first (pinned chats first,
// in their own group), background runs left out unless Filter › Show › Background Runs. Tap → the chat. Row
// actions (swipes, the long-press menu, Archive with Undo, Delete) live in `SessionsOrganizer`; the search
// field filters the loaded rows as you type, then adds the gateway's full-text hits (SessionSearch.swift); Filter ›
// Show › Archived adds the archived chats to the list (marked) so they can be found and unarchived.

import SwiftUI
import UIKit

/// A pull owns its reads and any delayed gesture release. No minimum display time.
nonisolated struct SessionsPull {
    private(set) var generation = 0
    private var reads = 0
    private var waitingForRelease = false

    mutating func start(includingArchived: Bool) -> Int {
        generation += 1
        reads = includingArchived ? 2 : 1
        waitingForRelease = false
        return generation
    }

    mutating func finish(_ id: Int, dragging: Bool, timedOut: Bool = false) -> Bool {
        guard id == generation, reads > 0 else { return false }
        reads = timedOut ? 0 : reads - 1
        guard reads == 0 else { return false }
        waitingForRelease = dragging
        return !dragging
    }

    mutating func release() -> Bool {
        defer { waitingForRelease = false }
        return waitingForRelease
    }
}

final class SessionsViewController: UIViewController, UICollectionViewDelegate, UISearchResultsUpdating {
    /// [portal] The row's words follow the chosen state (`RowSelectedTrait`). Read through the cell's traits: asking
    /// `traitOverrides` for a trait it has no override for raises.
    static func markChosen(_ cell: UICollectionViewCell, _ selected: Bool) {
        let chosen = selected && ThemeTable.portalDesktop
        if cell.traitCollection[RowSelectedTrait.self] != chosen { cell.traitOverrides[RowSelectedTrait.self] = chosen }
    }

    private let services: any AppServices
    private let makeChat: (any ChatSessionModel) -> UIViewController
    var onDataChange: (() -> Void)?

    private(set) var collectionView: UICollectionView!
    private(set) var dataSource: UICollectionViewDiffableDataSource<String, String>!
    private var sessionsByID: [String: SessionSummary] = [:]
    /// What the Other Apps row last drew (a change reconfigures it).
    private var otherAppsSign = ""
    private var groupBeforeProjects: SessionGroupBy = .date   // [projects-switch] what Bots goes back to
    /// [project-page-return] A project's page opened from the Bots side: the bot that was picked there and where the
    /// list was scrolled, for the switch's Bots side to bring back. Spent on the way back; dropped when the switch is
    /// turned to Projects by hand.
    private var projectPageReturn: (bot: String?, offset: CGFloat)?
    /// [bot-home] Home's page opened from a bot's list: the bot it is kept to (Home is no project, so its page there
    /// is that bot's chats in no project, not every bot's). Leaving for a project's page or every project drops it.
    private var homePageBot: String?
    private var pageSign = ""            // [project-pills] the project page's header, as last drawn
    /// [three-piles] A project's page lists its archived chats as Done: they are read the first time a page shows.
    private var doneRequested = false
    /// [project-edge-swipe] A swipe in from the leading edge on a project's page goes back, as a pushed page's does.
    private lazy var pageEdgeSwipe: UIScreenEdgePanGestureRecognizer = {
        let swipe = UIScreenEdgePanGestureRecognizer(target: self, action: #selector(pageEdgeSwiped(_:)))
        swipe.edges = view.effectiveUserInterfaceLayoutDirection == .rightToLeft ? .right : .left
        swipe.delegate = self
        return swipe
    }()
    /// The swipe has gone back already (once per swipe).
    private var pageEdgeSwipeSpent = false
    /// [sessions-motion] Settles a `slide` still running at once (nil when none is).
    private var finishSlide: (() -> Void)?
    /// The Other Apps page while it is in the stack (its rows' actions and reloads go through this list).
    private weak var otherAppsPage: OtherAppsViewController?
    /// The roster by profile, rebuilt once per reload: rows draw their owner's name and head from it.
    private(set) var owners: [String: Bot] = [:]
    private(set) var groups: [SessionGroup] = []
    private(set) var isProjectDirectory = false
    private var lastProjectPage: String?
    /// [drag-to-project] The project group a dragged chat is held over: its header lights up as the place it would go.
    var dropTargetGroup: String? {
        didSet { if dropTargetGroup != oldValue { refreshVisibleHeaders() } }
    }
    private var signatures: [String: Int] = [:]
    /// The rows wearing the working ring, whose hairlines the list hides.
    private var ringedKeys: Set<String> = []
    private var didRequestFirstLoad = false
    private var pull = SessionsPull()
    /// Try Again under "Couldn’t Load Chats" is waiting on its read: the list says Loading meanwhile.
    private var retryingLoad = false
    /// A pull that failed while chats are shown says so for a moment (the Jobs page's line).
    private lazy var notices = PageNoticeHost(in: view)
    private var reloadPending = false
    /// Data changed while the list was off screen; reloaded when it comes back.
    private(set) var needsReload = false
    /// [perf] A reload is waiting for the navigation transition in flight to end (one per transition).
    private var reloadAfterTransition = false
    private var timeObserver: NSObjectProtocol?
    private var lookObserver: NSObjectProtocol?
    private var ringObserver: NSObjectProtocol?   // [working-ring]
    /// UX study #248: a bot muted or unmuted redraws its chats' bells.
    private var muteObserver: UUID?
    /// UX study #206: a first read still loading after 15 s says the gateway is slow, with Try Again.
    private let slowClock = SlowLoadClock()
    private var rolloverTimer: Timer?
    /// Settings stream (1x-settings §4.6): the gateway switcher on the title.
    private var titleSwitcher: GatewayTitleSwitcher?
    /// Row actions (nil without a sessions store: the M1 Open Chat menu).
    private(set) var organizer: SessionsOrganizer?
    /// The search field's text (trimmed) and the gateway's hits for it.
    private(set) var query = ""
    private var searchHits: [SessionSearchHit] = []
    private var pendingSearch: (() -> Void)?
    private var rawSnippets: [String: String] = [:]
    // Cleared on every query or scope change. Only cells UIKit requests pay for formatting.
    private var snippetCache: [String: String] = [:]
    private var fallbackTitles: [String: String] = [:]
    private static let projectMatchPrefix = "\u{1F}project-result\u{1F}"
    private var matchingProjects: [String: SessionProjectEntry] = [:]
    private var directoryOffset: CGFloat?
    private var searchReturn: (text: String, global: Bool, state: SessionFilterState, chip: SessionStatusChip?, offset: CGFloat)?
    private var previousSearchScope: SessionSearchScope?
    private var searchDetails: [String: SessionSummary] = [:]
    private var searchesAllChats = true
    private var searchTask: Task<Void, Never>?
    /// The last gateway search had a profile whose request failed (UX study 2026-10-19 #28).
    private var searchFailed = false
    /// Filter › Show › Archived: the archived chats join the list, marked. [sessions-m9] Kept with the account's
    /// other Filter & Sort choices (`SessionStore.view`).
    var showArchived: Bool { store?.view.showArchived ?? false }
    // [sessions-m9] The fixed header (chips, strip), and the Filter menu's end row as it was when the menu opened.
    private let headerModel = SessionsHeaderModel()
    private var headerHost: UIHostingController<SessionsHeaderView>?
    private var pageBackdrop: PageBackdrop?   // [backdrop]
    private var headerTop: NSLayoutConstraint?
    private var headerHeight: NSLayoutConstraint?
    /// Suppresses implicit `layoutHeader()` height animations while `slide(_:_:)` drives a transition synchronously.
    private var suppressHeaderAnimation = false
    /// [sessions-m9] Filter › Project's entries as the open menu last drew them.
    fileprivate var menuProjects: [SessionProjectEntry] = []
    /// Cached project display names by key for quiet inline attribution on mixed-project Chats rows.
    private var projectLabelsByKey: [String: String] = [:]
    private var menuEnd: SessionFilterMenuModel.End?
    /// Which sections draw a header (a change re-reads the layout).
    private var headerFlags: [Bool] = []
    /// [project-cards] Which sections are an open project's card, set in to the card's edges (a change re-reads the layout).
    private var openCardFlags: [Bool] = []
    /// [project-unfold] The group a header tap just opened or closed: the next reload draws the change as a motion.
    private var unfoldGroup: String?
    /// [project-unfold] The moving rows (and the pieces of card under them), each masked at the header's foot.
    private var unfoldMasks: [(view: UIView, mask: UIView, leaving: Bool, item: String?)] = []
    /// [project-unfold] Rows hidden until UIKit is done with them: one a closing group was still sliding away when its
    /// chat came back (the new row took over from it), a piece of card under a closing chat, a row another fold left
    /// (faded out). Their own mask came off with them, and they stood over the header above.
    private var unfoldDying: [(view: UIView, mask: UIView)] = []
    private var unfoldRun = 0
    /// [project-unfold] When the fold's springs began: nil until the change reaches the screen (they start with UIKit's
    /// own, as the change is committed), then read back from one, so a row that comes on screen late joins them mid-way.
    private var unfoldBegan: CFTimeInterval?
    /// [project-unfold] A spring of the fold's (the header's, or a mask's fade), read back for when they all began.
    private var unfoldClock: (layer: CALayer, key: String)?
    /// [project-unfold] Each frame until the spring settles: masks a row that came on screen late, and counts any frame a
    /// row showed above its header (the fold's log line).
    private var unfoldLink: CADisplayLink?
    private var unfoldWatch: (() -> Void)?
    private var unfoldReport: (() -> Void)?
    /// [perf] Cached target date for `rolloverTimer` so repeated reloads don't recreate the midnight timer.
    private var rolloverFireDate: Date?
    /// [perf] Cached signature for `updateMacBarScope` so repeated reloads don't rebuild bar buttons and images.
    private var lastMacBarScopeKey: MacBarScopeKey?

    private struct MacBarScopeKey: Equatable {
        struct ChipState: Equatable {
            var chip: SessionStatusChip
            var count: Int
            var picked: Bool
        }
        var shown: Bool
        var title: String
        var chips: [ChipState]
        var dark: Bool
        var scale: CGFloat
        var themeGen: Int
        var fontSize: CGFloat
    }

    private struct HeaderSignature: Hashable {
        var section: Int
        var id: String
        var title: String
        var dropTarget: Bool
        var badge: Int?
        var mark: SessionProjectState?
        var tally: Int?
        var caption: String?
        var firstProject: Bool
        var firstOwnGroup: Bool
        var quietTime: String?
        var projectsCount: Int?
        var hasNewChat: Bool
        var hasLook: Bool
        var hasSettings: Bool
        var hasRename: Bool
        var hasDelete: Bool
        var hasEditCaption: Bool
        var hasCreateProject: Bool
        var hasFoldCaption: Bool
        var seeAllTotal: Int?
        var seeAllExpanded: Bool
        var foldCollapsed: Bool?
        var foldTotal: Int?
        var foldUnread: Int?
        var foldOpensPage: Bool?
        var orderFavorite: Bool?
        var orderArchived: Bool?
        var orderHasMoveUp: Bool
        var orderHasMoveDown: Bool
        var orderHasArchive: Bool
        var orderTitle: String?
        var hasSummary: Bool
        var summaryBots: [ProjectBot]
        var summaryTotal: Int
        var summaryUnread: Int
        var summaryLatestTitle: String?
        var summaryTime: String
        var summaryCollapsed: Bool
        var summaryWorking: Bool
        var summaryWhole: Int?
        var summaryHome: Bool
        var summaryAfterCard: Bool
        var summaryHasNested: Bool
        var summaryAfterNested: Bool
        var summaryLook: ProjectLook
        var summaryNeeds: Int
        var summaryBusy: Int
        var summaryReady: Int
        var summaryPreview: String?
        var summarySuffix: String?
        var summaryDigestSubtitle: String?
        var summaryDigestBotName: String?
        var summaryDigestKey: String?
        var summaryDigestState: SessionProjectState
        var hasQuickNewChat: Bool
        var hasPickBotNewChat: Bool
        var hasMotion: Bool
        var themeGen: Int
    }
    /// [project-unfold] While a group opens or closes: what changes across the headers on screen moves on the rows'
    /// spring. Which group each header view last drew, so a header given another group's (reused) never animates.
    private var headerMotion: Animation?
    private var headerShows: [ObjectIdentifier: String] = [:]
    /// [project-unfold] How far down each header view's project row last stood (`SessionDateHeaderView.rowShift`).
    private var headerRowTops: [ObjectIdentifier: CGFloat] = [:]
    /// [project-unfold] How far the folder stood below its card's top (`ProjectCardHeader.topPad`).
    private var headerCardPads: [ObjectIdentifier: CGFloat] = [:]
    /// [project-unfold] Until a group's spring settles, other changes wait (a reload mid-motion redrew every header on
    /// screen and kept the main thread from the frames of anything moved by SwiftUI), then come as one reload.
    private var folding = false
    private var reloadAfterFold = false
    private var foldMeter: Int?
    /// Reloads done: a reload asked for before one ran is already in it.
    private var reloads = 0
    /// [sessions-layout] Pinned's rows: one line each (title and time, a small face).
    private var compactKeys: Set<String> = []
    /// [sessions-layout] New for You's rows: one line of preview.
    private var shortKeys: Set<String> = []
    /// [project-cards] Rows inside a project's card (item ids, a chat's second row included), with the project's name.
    private var cardKeys: [String: String] = [:]
    /// [sessions-fresh] Fresh's one-line rows: Group By Recent's Recent and a status chip's run (a second line while
    /// the bot works or waits on you), and Group By Recent's Pinned (`freshPinnedKeys`: never a second line).
    private var freshKeys: Set<String> = []
    private var freshPinnedKeys: Set<String> = []
    /// [projects-tidy] A closed project's live chats under its row, nested beneath its folder/name.
    private var nestedKeys: Set<String> = []
    /// Final nested live chat in each collapsed project section (closes the curved tree branch and rounds card bottom).
    private var nestedLastKeys: Set<String> = []
    /// Collapsed project section IDs that currently have nested live chat rows beneath them.
    private var nestedProjectIDs: Set<String> = []
    /// [page-pinned-no-pin] A project page's Pinned pile: its rows draw no pin (the heading says it).
    private var pagePinnedKeys: Set<String> = []
    #if DEBUG
    private var lastPinGlyphs: String?
    #endif
    /// Rows whose section already supplies the day display their time of day.
    private var yesterdayKeys: Set<String> = []
    private var backgroundObserver: NSObjectProtocol?
    private var headerLaidOut = false
    // [/sessions-m9]
    /// Rows whose Delete is on its way (dimmed, a spinner).
    private var busy: Set<String> = []
    /// [spring-drop] Files dragged in from outside the app: a chat's row held under them opens it.
    private(set) lazy var fileDrop: SessionFileDrop = {
        let drop = SessionFileDrop(list: collectionView)
        drop.target = { [weak self] point in self?.fileDropTarget(at: point) }
        return drop
    }()
    private var barCapsule: PageBarCapsule?
    /// Compact `All Bots ⌄` scope picker and 1-click `New`/`Working` status toggles folded into the Mac navigation bar
    /// when no Projects switch is shown.
    private var macScopeItem: UIBarButtonItem?
    private var macScopeButton: UIButton?
    private var macStatusItems: [UIBarButtonItem] = []
    /// Minimal `Chats | Projects` underline-tab switcher mounted in the Mac navigation bar off a project page.
    private var macUnderlineTabsView: MacChatsProjectsTabsView?
    private var macUnderlineTabsItem: UIBarButtonItem?
    /// [Mac full pass 2026-11-14] The Mac's "All Bots ⌄", in the bar where Jobs, Artifacts and Tasks have theirs (it
    /// stood in a row of its own under the bar, the one list that put it there).
    /// [ipad-polish] The bar's compose button while this list is the page on show: New Chat hangs off it in two panes.
    /// The bar and the compose button's place in it (the trailing-most item): a pop-over given the bar's item itself
    /// grows out of the button and covers the page's title.
    var composeAnchor: (bar: UIView, rect: CGRect)? {
        guard viewIfLoaded?.window != nil, navigationController?.topViewController === self,
              tabBarController?.selectedViewController === navigationController, barCapsule?.composeItem?.isHidden == false,
              let bar = navigationController?.navigationBar, !bar.isHidden else { return nil }
        return (bar, bar.hqTrailingButtonRect)
    }
    func openSearchFromKeyboard() { barCapsule?.openSearch() }   // [m9/ipad] Command-F, Command-Shift-F
    private let swipePeek = SwipePeek(key: SwipePeek.sessionsKey, markerId: "sessions.peek", revealColor: .systemGray, symbol: "ellipsis.circle.fill")
    static let peekKey = SwipePeek.sessionsKey

    var store: SessionStore? { (services as? SessionsServices)?.sessionStore }
    var searching: Bool { !query.isEmpty }

    init(services: any AppServices, makeChat: @escaping (any ChatSessionModel) -> UIViewController) {
        self.services = services
        self.makeChat = makeChat
        super.init(nibName: nil, bundle: nil)
        services.onSessionsChange = { [weak self] in
            if let self, self.isViewLoaded, self.store == nil { self.finishPull(self.pull.generation) }
            self?.onDataChange?()
            self?.setNeedsReload()
        }
        title = services.account?.isOpenClaw == true ? "Chats" : "Sessions"
        // Inline: the large title sits on the bar row beside its buttons (owner: the separate title row put the list too low).
        navigationItem.largeTitleDisplayMode = .inline
        // [openclaw-look] On an OpenClaw gateway the look draws this bar as chats.png's (`OCLookBar.markTab`).
        if services.account?.isOpenClaw == true && !DeviceWord.isMac { OCLookBar.markTab(navigationItem) }   // never the Mac's bar
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = HQPalette.listPanel   // [portal] the desktop's panel on the Mac; `panePage` elsewhere
        if DeviceWord.isMac { PortalGrainView.install(.panel, in: view) }
        collectionView = UICollectionView(frame: view.bounds, collectionViewLayout: makeLayout())
        collectionView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        collectionView.backgroundColor = HQPalette.listPanelRows
        collectionView.delegate = self
        collectionView.alwaysBounceVertical = true
        collectionView.accessibilityIdentifier = "sessions.list"
        // Owner 2026-11-21: room under the last row (the Done link sat right on the tab bar), scrolled to the end.
        collectionView.contentInset.bottom = Self.bottomRoom
        ListBarAppearance.apply(to: navigationItem)        // the same bar as the Bots tab
        if !DeviceWord.isMac, let settings = services as? SettingsServices {   // settings stream: the gateway switcher (1x-settings §4.6)
            titleSwitcher = GatewayTitleSwitcher(host: self, services: services, settings: settings,
                                                 baseTitle: services.account?.isOpenClaw == true ? "Chats" : "Sessions")
        }
        if let sessionsServices = services as? SessionsServices {
            organizer = SessionsOrganizer(host: self, services: services, sessionsServices: sessionsServices)
            // The bar's one trailing capsule: [Filter] [Search] [Compose] (the web's roster bar). The search field
            // stays folded away until the magnifier opens it.
            let search = UISearchController(searchResultsController: nil)
            search.searchResultsUpdater = self
            search.searchBar.searchTextField.addAction(UIAction { [weak self, weak search] _ in
                guard let self, let search else { return }
                self.updateSearchResults(for: search)
                self.pendingSearch?()
            }, for: .primaryActionTriggered)
            search.scopeBarActivation = .onSearchActivation
            search.obscuresBackgroundDuringPresentation = false
            search.searchBar.placeholder = SessionsSearchWords.placeholder(botName: nil)
            search.searchBar.searchTextField.accessibilityIdentifier = "sessions.search.field"
            collectionView.keyboardDismissMode = .onDrag
            let capsule = PageBarCapsule(host: self, configuration: .init(
                page: "sessions",
                filterMenu: { [weak self] in self?.filterMenu() ?? [] },
                search: search,
                // [sessions-m9] The New Chat sheet, a picked chip's bot lit (§7.3).
                compose: .action({ [weak self] in
                    guard let self else { return }
                    self.organizer?.compose(profile: self.pickedBot, asksProject: self.services.account?.isOpenClaw != true)
                }),
                filterLabel: "Filter and Sort"))
            capsule.onSearchScopeChange = { [weak self] index in
                // Scope index 0 = "All chats" (global default), index 1 = current scoped filter.
                guard let self, self.searchesAllChats != (index == 0) else { return }
                self.searchesAllChats = index == 0
                self.refreshChrome()
                self.rerunSearch()
            }
            capsule.install()
            barCapsule = capsule
            // [manual-order] Hold a row and drag it to a new place in its group: Sort By becomes Manual. UI tests that
            // only long-press turn drag off (`-HQDebugNoDrag YES`), as on Bots.
            collectionView.dragDelegate = self
            collectionView.dropDelegate = self
            #if DEBUG
            collectionView.dragInteractionEnabled = !UserDefaults.standard.bool(forKey: "HQDebugNoDrag")
            #else
            collectionView.dragInteractionEnabled = true
            #endif
        }
        view.addSubview(collectionView)
        #if !targetEnvironment(macCatalyst)
        view.addGestureRecognizer(pageEdgeSwipe)   // [project-edge-swipe]
        #endif
        ListBarAppearance.pinTitle(in: self, softEdgeAround: collectionView)   // owner 2026-11-01: every tab's top
        pageBackdrop = PageBackdrop.install(in: self, clearing: [collectionView])   // [backdrop] Theme › App Background
        // [soft-cards] A project's rows draw their piece of card, or none on a soft card: drawn again as that flips.
        pageBackdrop?.onCardsChange = { [weak self] in
            guard let self else { return }
            // The first card one gap under the chips, as the cards are from each other (it stood 8.7 pt under them).
            BackdropCards.setTopRoom(BackdropCards.on(self) ? 1.3 + BackdropCards.grown(17.7) : 0, of: self.collectionView)
            guard let dataSource = self.dataSource else { return }
            var snapshot = dataSource.snapshot()
            snapshot.reloadSections(snapshot.sectionIdentifiers)
            dataSource.apply(snapshot, animatingDifferences: false)
        }
        // [sessions-ux] A project's row opens its page. [mac-switch] Owner 2026-11-17: on the Mac too (its project's
        // page, from its row or "All Projects ⌄"), where projects had opened in place.
        store?.projectRowsOpenPages = true
        #if DEBUG
        // UI tests of a project opening in place under Group By Project (the Mac's way) run it on the simulator.
        if UserDefaults.standard.bool(forKey: "HQDebugProjectRowsUnfold") { store?.projectRowsOpenPages = false }
        #endif
        installHeader()          // [sessions-m9]
        let refresh = UIRefreshControl()
        refresh.addAction(UIAction { [weak self] _ in self?.pulledToRefresh() }, for: .valueChanged)
        collectionView.hqInstallRefresh(refresh)
        configureDataSource()
        // Midnight (and clock or zone changes): row times and groups move on. Posted on main; a block observer anyway.
        timeObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.significantTimeChangeNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.setNeedsReload(animated: false) }
        }
        // A theme change: the hairlines are asked again (a ring change in the Desktop Look skips that), and the header,
        // which is measured again only when its chips or strip change, is measured in the new look.
        lookObserver = NotificationCenter.default.addObserver(forName: Theme.didChange, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.isViewLoaded else { return }
                self.collectionView.collectionViewLayout.invalidateLayout()
                self.view.setNeedsLayout()
            }
        }
        // [sessions-layout] The app going away is leaving the page: chats read in New for You go back to their groups.
        backgroundObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.releaseNew() }
        }
        muteObserver = BotMuteCenter.shared.observe { [weak self] in self?.setNeedsReload(animated: false) }   // UX study #248
        // [working-ring] Working Ring on or off: the hairlines beside a working row are asked again (the ring itself
        // follows the switch on its own, `WorkingRingGate`).
        ringObserver = NotificationCenter.default.addObserver(forName: WorkingRing.didChange, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.setNeedsReload(animated: false) }
        }
        slowClock.onSlow = { [weak self] in self?.setNeedsReload(animated: false) }                         // UX study #206
        reload(animated: false)
    }

    isolated deinit {
        if let muteObserver { BotMuteCenter.shared.stopObserving(muteObserver) }
        if let timeObserver { NotificationCenter.default.removeObserver(timeObserver) }
        if let lookObserver { NotificationCenter.default.removeObserver(lookObserver) }
        if let ringObserver { NotificationCenter.default.removeObserver(ringObserver) }
        if let backgroundObserver { NotificationCenter.default.removeObserver(backgroundObserver) }
        rolloverTimer?.invalidate()
        unfoldLink?.invalidate()
        searchTask?.cancel()
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        if needsReload {
            // [perf] As on Bots: a pop back to rows reloads once the slide has landed; anything else in place.
            if animated, let coordinator = transitionCoordinator, dataSource.snapshot().numberOfItems > 0 {
                reloadWhenTransitionEnds(coordinator)
            } else {
                reload(animated: false)
            }
        }
        if !didRequestFirstLoad {
            didRequestFirstLoad = true
            services.refreshSessions()
            // [sessions-m9] Show › Archived is kept across launches: its chats are read with the first load.
            if showArchived, let store { Task { await store.loadArchived() } }
        }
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

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        // [sessions-layout] Another tab (the list itself still on top of its stack): the page was left. A chat pushed
        // over it is not leaving: the chat read there is in New for You on the way back.
        if navigationController?.topViewController === self { releaseNew() }
    }

    /// [sessions-layout] Chats read in New for You since the page was last left go back to their own groups.
    private func releaseNew() {
        if store?.releaseNew() == true { setNeedsReload(animated: false) }
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        installBarItemTips()   // [Mac UI check 2026-11-13] the bar's icon buttons name themselves under the pointer
        otherAppsOnTop = false           // Back inside a chat pushed from here says the unread count again
        schedulePeek()
        #if DEBUG
        if UserDefaults.standard.bool(forKey: "HQDebugOtherApps"), !debugOpenedOtherApps,
           dataSource.snapshot().itemIdentifiers.contains(Self.otherAppsKey) {
            debugOpenedOtherApps = true
            openOtherApps()
        }
        #endif
    }
    #if DEBUG
    private var debugOpenedOtherApps = false
    /// [project-cards] `-HQDebugSessionsScroll <project folder>`: the list scrolls that project's card to the top once
    /// it is drawn (pictures of a project lower down).
    private var debugScrolled = false
    private func debugScrollToProject() {
        // [Mac AAA 2026-11-17] `-HQDebugSessionsScrollBy <pt>`: the list scrolled that far once drawn (rows under the
        // header, on the simulator where no tour drives it).
        let by = UserDefaults.standard.double(forKey: "HQDebugSessionsScrollBy")
        if !debugScrolled, by > 0 {
            debugScrolled = true
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
                guard let self else { return }
                self.collectionView.setContentOffset(CGPoint(x: 0, y: -self.collectionView.adjustedContentInset.top + by), animated: false)
            }
            return
        }
        guard !debugScrolled, let key = UserDefaults.standard.string(forKey: "HQDebugSessionsScroll"), !key.isEmpty,
              groups.contains(where: { $0.id == SessionListPipeline.projectPrefix + key }) else { return }
        debugScrolled = true
        // Twice: rows below the screen are measured as they come in, so the first offset can fall short.
        for delay in [1.5, 3.0] { DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
            guard let self, let index = self.groups.firstIndex(where: { $0.id == SessionListPipeline.projectPrefix + key }) else { return }
            self.collectionView.layoutIfNeeded()
            guard let top = self.collectionView.layoutAttributesForSupplementaryElement(
                ofKind: UICollectionView.elementKindSectionHeader, at: IndexPath(item: 0, section: index))?.frame.minY else { return }
            let inset = self.collectionView.adjustedContentInset
            let most = max(-inset.top, self.collectionView.contentSize.height + inset.bottom - self.collectionView.bounds.height)
            self.collectionView.setContentOffset(CGPoint(x: 0, y: min(most, top - inset.top - dp(8))), animated: false)
        } }
    }
    /// [project-unfold] `-HQDebugSessionsToggle <project folder or group id>`: once the list is drawn, that group opens
    /// and closes by itself every 2.5 s (`-HQDebugSessionsToggleEvery` seconds: quick taps), eight times (films of the
    /// fold's motion). `-HQDebugSessionsToggleWait` seconds before the first (default 6).
    private var debugToggling = false
    private func debugToggleLoop() {
        if !debugToggling, UserDefaults.standard.bool(forKey: "HQDebugSessionsSlideTour"), !groups.isEmpty {
            debugToggling = true
            markAllRead()
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in self?.pickPills(.projects) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.6) { [weak self] in self?.openProjectPage("/home/hermes/app") }
            DispatchQueue.main.asyncAfter(deadline: .now() + 4.0) { [weak self] in self?.pickProject(nil) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 5.4) { [weak self] in self?.pickPills(.bots) }
            return
        }
        guard !debugToggling, let key = UserDefaults.standard.string(forKey: "HQDebugSessionsToggle"), !key.isEmpty else { return }
        // "projects": the Projects caption's own fold (not a group of the list).
        let id = groups.contains { $0.id == key } || key == SessionListPipeline.projectsId ? key : SessionListPipeline.projectPrefix + key
        guard key == SessionListPipeline.projectsId || groups.contains(where: { $0.id == id }) else { return }
        debugToggling = true
        let wait = Double(UserDefaults.standard.string(forKey: "HQDebugSessionsToggleWait") ?? "") ?? 6
        let every = Double(UserDefaults.standard.string(forKey: "HQDebugSessionsToggleEvery") ?? "") ?? 2.5
        for step in 0..<8 {
            DispatchQueue.main.asyncAfter(deadline: .now() + wait + Double(step) * every) { [weak self] in self?.toggleGroup(id) }
        }
    }
    #endif

    // [sessions-m9]
    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        layoutHeader()
    }

    private func makeLayout() -> UICollectionViewLayout {
        let layout = SessionsListLayout { [weak self] section, environment in
            var config = UICollectionLayoutListConfiguration(appearance: .plain)
            config.backgroundColor = .clear
            // Search results are one list without date headers. [sessions-m9] So is a run without a title (Archived,
            // Sort By Tokens or Cost).
            config.headerMode = self?.drawsHeader(section) == true ? .supplementary : .none
            config.leadingSwipeActionsConfigurationProvider = { [weak self] indexPath in
                guard let self, let organizer = self.organizer, let item = self.dataSource.itemIdentifier(for: indexPath),
                      !self.busy.contains(Self.realKey(item)), let session = self.sessionsByID[item] else { return nil }
                return organizer.leadingActions(for: session, quickPR: self.codingQuickSwipeAction(for: session))
            }
            config.trailingSwipeActionsConfigurationProvider = { [weak self] indexPath in
                guard let self, let organizer = self.organizer, let item = self.dataSource.itemIdentifier(for: indexPath),
                      !self.busy.contains(Self.realKey(item)), let session = self.sessionsByID[item] else { return nil }
                return organizer.trailingActions(for: session, key: Self.realKey(item))
            }
            config.headerTopPadding = 0
            config.separatorConfiguration.color = HQPalette.separator
            config.itemSeparatorHandler = { [weak self] indexPath, separator in
                var separator = separator
                separator.topSeparatorVisibility = .hidden
                separator.bottomSeparatorVisibility = .hidden   // [sessionsminimal] no rules in either look, as on Bots
                // OpenClaw: draw a subtle rule below the untitled Main Chat top slot when sections follow it.
                if let self, !self.searching,
                   indexPath.section < self.groups.count,
                   self.groups[indexPath.section].id == SessionListPipeline.openClawMainId,
                   indexPath.section + 1 < self.groups.count,
                   indexPath.item == self.groups[indexPath.section].sessions.count - 1 {
                    separator.bottomSeparatorVisibility = .visible
                    separator.bottomSeparatorInsets = NSDirectionalEdgeInsets(top: 0, leading: ProjectCard.gutter, bottom: 0, trailing: ProjectCard.gutter)
                    return separator
                }
                // A working row's ring stands clear of the hairlines.
                if WorkingArc.ringHidesSeparator(indexPath, ringed: { self?.ringed($0) == true }) {
                    separator.bottomSeparatorVisibility = .hidden
                }
                // The hairline starts at the text (the gutter, the 40 pt face, 12) and stops a gutter from the trailing edge, as on Bots.
                separator.bottomSeparatorInsets = NSDirectionalEdgeInsets(top: 0, leading: ListGutter.side + dp(40) + dp(12), bottom: 0, trailing: ListGutter.side)
                return separator
            }
            let list = NSCollectionLayoutSection.list(using: config, layoutEnvironment: environment)
            // The web's date dividers scroll with the rows; pinned, the clear header sat over the rows beneath it.
            list.boundarySupplementaryItems.forEach { $0.pinToVisibleBounds = false }
            // [project-cards] An open card's rows are as wide as the card, so a swipe moves a chat inside it and its
            // buttons sit inside it. The header (the card's top, "Projects" over the first) keeps the list's width.
            let open = self?.isOpenCard(section) == true
            if open {
                list.contentInsets.leading = ProjectCard.inset
                list.contentInsets.trailing = ProjectCard.inset
                list.supplementaryContentInsetsReference = .none
            }
            // [mac] The scroller runs in a lane of its own, beside the project's card and the cards under it, not over
            // them. (Not the collection view's own right inset: the list then scrolled sideways by that much.) On Soft
            // Cards the soft card keeps the lane (`BackdropCards.card`), as on every list.
            let lane = BackdropCards.on(self) ? 0 : ScrollBarLane.listTrailing
            list.contentInsets.trailing += lane
            // A header (its Edit, See All; an open card's top) lays itself out across the list: it narrows with its rows.
            list.boundarySupplementaryItems.forEach { $0.contentInsets.trailing += lane }
            // On wide Mac windows, constrain the list to a comfortable centered reading column so session titles and
            // right-aligned timestamps don't float ~1000 px apart across blank space.
            if DeviceWord.isMac, !BackdropCards.on(self) {
                let width = environment.container.effectiveContentSize.width
                let maxReading: CGFloat = dp(860)
                if width > maxReading + dp(60) {
                    let sidePad = min(dp(140), ((width - maxReading) / 2).rounded(.down))
                    list.contentInsets.leading += sidePad
                    list.contentInsets.trailing += sidePad
                    list.boundarySupplementaryItems.forEach {
                        $0.contentInsets.leading += sidePad
                        $0.contentInsets.trailing += sidePad
                    }
                }
            }
            if let self {
                // [backdrop-cards] On Soft Cards a section is a soft card. The projects, which stand one under the other
                // with "Projects" over the first, share one card, open or closed (an open one draws no card of its own
                // on it: `ProjectCard.soft`).
                var join: BackdropCards.Join = []
                if self.isProjectSection(section) {
                    if self.isProjectSection(section - 1) { join.insert(.above) }
                    if self.isProjectSection(section + 1) { join.insert(.below) }
                }
                // A project's row ends closer to its foot than a chat's: 3 pt more under the last, so the card's ends are even.
                // Owner 2026-11-13 (a screenshot of Sessions, "Recent > 23" folded): "The padding is off on the bottom
                // one." A folded group is its name alone, which stood 16 pt under the card's top and 12 pt over its foot.
                let folded = config.headerMode == .supplementary && !self.isProjectSection(section)
                    && (self.collectionView as UICollectionView?)?.numberOfItems(inSection: section) == 0
                BackdropCards.card(list, on: BackdropCards.on(self), header: config.headerMode == .supplementary, keepWidth: open, join: join,
                                   extraBottom: folded ? 5 : self.isProjectSection(section) && !join.contains(.below) ? 3 : 0)
            }
            return list
        }
        layout.register(ProjectCardUnderRow.self, forDecorationViewOfKind: SessionsListLayout.cardUnderRow)
        BackdropCards.register(in: layout)   // [backdrop-cards]
        layout.cardRow = { [weak self] path in
            guard let self, let id = self.dataSource?.itemIdentifier(for: path) else { return false }
            return self.cardKeys[id] != nil
        }
        return layout
    }

    /// Room under the list's last row when scrolled to its end, clear of the tab bar (owner 2026-11-21).
    static let bottomRoom: CGFloat = MacIdiom.pt(28)

    /// [project-cards] An open project's card (its rows are set in to the card's edges).
    private func isOpenCard(_ section: Int) -> Bool {
        !searching && section >= 0 && section < groups.count && SessionListPipeline.isCard(groups[section].id) && !groups[section].collapsed
    }

    private var codingProjectPage: Bool {
        guard !searching, let key = groups.first(where: { $0.id == SessionListPipeline.pageId })?.pageKey else { return false }
        return store?.isCodingProject(key) == true
    }

    /// [project-branch-rows] A coding project's page with Show Branch on Rows on: its rows start with their branch.
    private var branchRowsPage: Bool {
        guard codingProjectPage, let key = groups.first(where: { $0.id == SessionListPipeline.pageId })?.pageKey else { return false }
        return store?.isProjectBranchRows(key) == true
    }

    /// The branch such a row starts with; nil when the chat has none.
    func branchLead(for session: SessionSummary) -> String? {
        guard branchRowsPage else { return nil }
        let branch = session.branch?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return branch.isEmpty ? nil : branch
    }

    private func configureDataSource() {
        let rowRegistration = UICollectionView.CellRegistration<SessionListCell, String> { [weak self] cell, _, id in
            guard let self, let source = self.sessionsByID[id] else { return }
            let session = self.withSearchSnippet(source)
            let owner = self.owner(of: session)
            let busy = self.busy.contains(Self.realKey(id))
            let coding = self.codingProjectPage
            let branchLead = self.branchLead(for: session)   // [project-branch-rows]
            let isOpenClaw = self.services.account?.isOpenClaw == true
            let baseDetail = coding ? self.rowDetail.subtracting([.time, .tokens, .cost]) : self.rowDetail
            // [openclaw-from] OpenClaw's rows always carry their last message (the mockup), not the bot's faint name.
            let detail = session.isMainChat || isOpenClaw ? baseDetail.union([.preview]) : baseDetail
            let muted = BotMuteCenter.shared.isMuted(session.profile)   // UX study #248
            let origin = session.origin          // where it came from: the platform's mark before the title
            let compact = self.compactKeys.contains(id)   // [sessions-layout] Pinned: one line
            let short = self.shortKeys.contains(id)       // [sessions-layout] New for You: one line of preview
            let card = self.cardKeys[id]                  // [project-cards] inside a project's card
            // [sessions-fresh] Pinned's and Recent's one line, with or without the face (Show › Bot Faces, which only
            // Group By Recent offers; the cards follow it there too).
            let fresh: SessionRowView.Fresh? = self.freshPinnedKeys.contains(id) ? .pinned : self.freshKeys.contains(id) ? .recent : nil
            let pinnedPile = self.pagePinnedKeys.contains(id)   // [page-pinned-no-pin]
            // [coding-pr-review] A coding project's page: the row's PR mark opens the PR card (unmatched chats stay plain chats).
            let prHasRowMark = session.pullRequest.map { $0.drawsMark && !($0.state == .unknown && $0.unknownReason == .unmatched) } ?? false
            let onPR: (() -> Void)? = coding && prHasRowMark
                ? { [weak self] in self?.presentPRCard(session) } : nil
            let faces: Bool
            if isOpenClaw, fresh != nil, self.chipBots.count <= 1 {
                faces = false
            } else {
                faces = !(self.freshLayout || self.projectLayout) || (self.store?.view.botFaces ?? true)   // [projects-switch]
            }
            let time: String
            if self.yesterdayKeys.contains(id), let date = session.lastActive {
                time = ListTime.formatter("h:mm a", calendar: .current).string(from: date)
            } else {
                time = ListTime.string(session.lastActive)
            }
            var onMore: (() -> Void)?
            if DeviceWord.isMac, let organizer = self.organizer {
                onMore = { [weak organizer] in organizer?.openMenu(key: id) }
            }
            let nested = self.nestedKeys.contains(id)
            let nestedLast = self.nestedLastKeys.contains(id)
            let showOwnerInline = self.store?.botFilter == nil && (!isOpenClaw || self.chipBots.count > 1)
            let projectLabel: String? = {
                guard !self.isProjectPage, !nested, let store = self.store else { return nil }
                let key = SessionProjects.key(for: session, projectsByProfile: store.displayProjectsByProfile)
                guard key != SessionProjects.homeKey else { return nil }
                return self.projectLabelsByKey[key]
            }()
            let onProjectPage = self.isProjectPage
            let row = UIHostingConfiguration {
                SessionRowView(session: session, ownerName: owner.name, ownerHead: owner.head,
                               time: time, busy: busy, detail: detail, muted: muted,
                               origin: origin, compact: compact, shortPreview: short, card: card, fresh: fresh, faces: faces,
                               recentLayout: self.freshLayout || self.projectLayout, codingProject: coding, onProjectPage: onProjectPage,
                               branchLead: branchLead,
                               nested: nested, nestedLast: nestedLast, pinnedPile: pinnedPile,
                               showOwnerInline: showOwnerInline, projectLabel: projectLabel, onPR: onPR, onMore: onMore)
            }.hqMargins()
            .margins(.all, 0)
            // [sessions-layout] A one-line row is as tall as it draws itself (44 pt), not the list's taller least row.
            cell.contentConfiguration = compact || card != nil || fresh != nil ? row.minSize(height: 0) : row
            // [project-cards] A chat's second row (in its project, while New for You has it too) is told apart.
            cell.accessibilityIdentifier = Self.isCopy(id) ? "session-row-also-\(session.id)" : "session-row-\(session.id)"
            cell.clipsToCard = card != nil
            #if targetEnvironment(macCatalyst)
            if card != nil {
                MacHover.ownsHover(cell) { [weak cell] on in
                    (cell?.backgroundConfiguration?.customView as? ProjectCardSliceView)?.hovered = on
                }
            } else {
                MacHover.clearOwnsHover(cell)
            }
            #endif
            cell.configurationUpdateHandler = { cell, state in
                Self.markChosen(cell, state.isSelected)
                if card != nil {
                    let wasHovered = (cell.backgroundConfiguration?.customView as? ProjectCardSliceView)?.hovered == true
                    let bg = ProjectCard.background(
                        .middle, state, edged: false, line: .node(x: ProjectCard.cellLineX, y: ProjectCard.nodeY, clear: SessionRowView.cardLineClear(faces: faces)))
                    (bg.customView as? ProjectCardSliceView)?.hovered = wasHovered
                    cell.backgroundConfiguration = bg
                    return
                }
                if nested && !Theme.isDesktop && !ProjectCard.soft {
                    if DeviceWord.isMac {
                        cell.backgroundConfiguration = .clear()
                    } else {
                        cell.backgroundConfiguration = ProjectCard.nestedBackground(last: nestedLast, state)
                    }
                    return
                }
                #if targetEnvironment(macCatalyst)
                if DeviceWord.isMac { cell.backgroundConfiguration = MacListFocus.background(cell, state); return }   // [mac] Stress test 2026-10-28 #54
                #endif
                if Theme.isDesktop { cell.backgroundConfiguration = DesktopLayout.rowBackground(state); return }   // [desktoplook2]
                var background = UIBackgroundConfiguration.clear()
                background.backgroundColor = state.isHighlighted || state.isSelected ? HQPalette.cellPressed : .clear
                cell.backgroundConfiguration = background
            }
        }
        let appsRegistration = UICollectionView.CellRegistration<UICollectionViewListCell, String> { [weak self] cell, _, _ in
            guard let self, let group = self.groups.first(where: { $0.id == SessionListPipeline.otherAppsId }) else { return }
            let platforms = group.platforms, total = group.total, time = ListTime.string(group.newest), waiting = group.waiting
            cell.contentConfiguration = UIHostingConfiguration {
                OtherAppsRowView(platforms: platforms, total: total, time: time, waiting: waiting)
            }.hqMargins().margins(.all, 0)
            cell.accessibilityIdentifier = "sessions.otherApps"
            cell.configurationUpdateHandler = { cell, state in
                #if targetEnvironment(macCatalyst)
                if DeviceWord.isMac { cell.backgroundConfiguration = MacListFocus.background(cell, state); return }   // [mac] Stress test 2026-10-28 #54
                #endif
                if Theme.isDesktop { cell.backgroundConfiguration = DesktopLayout.rowBackground(state); return }
                var background = UIBackgroundConfiguration.clear()
                background.backgroundColor = state.isHighlighted || state.isSelected ? HQPalette.cellPressed : .clear
                cell.backgroundConfiguration = background
            }
        }
        // [project-pills] The project page's header: name, folder, branch, bots, the three counts and New Chat.
        let pageRegistration = UICollectionView.CellRegistration<UICollectionViewListCell, String> { [weak self] cell, _, _ in
            guard let self, let group = self.groups.first(where: { $0.id == SessionListPipeline.pageId }), let key = group.pageKey else { return }
            let bots = group.profiles.map { self.owners[$0]?.name ?? Self.readableProfileName($0) }
            guard let store = self.store else { return }
            let choices = self.organizer?.projectBotChoices(key: key) ?? []
            let usual = self.organizer?.projectDefaultBot(key: key)
            let active = self.pickedBot ?? usual ?? (choices.count == 1 ? choices.first?.id : nil)
            let home = key == SessionProjects.homeKey
            let archived = store.archivedProjects.contains(key)
            let favorite = store.favoriteProjects.contains(key)
            let online = store.client.connectionState == .ready && !store.client.isShutDown
            let menu = ProjectPageHeader.BotMenu(
                bots: choices, usual: usual,
                canStart: self.canStartProjectChat(key, hasBots: !choices.isEmpty),
                onPick: { [weak self] choice in
                    Haptics.play(.selection)
                    self?.store?.setProjectBotChoice(key, choice)
                    self?.reload(animated: false)
                },
                onChooseBot: { [weak self] in self?.chooseBotForProjectChat(key) })
            let prCounts = self.projectPRCounts(key)
            let pipelineCounts = self.projectPipelineCounts(key)
            let codingHealth = self.projectCodingHealth(key)
            let place = ProjectPageHeader.place(key: key, linked: store.prRepo(forProject: key)?.path, branch: group.branch)
            let linked = place.folder == key ? nil : place.folder
            let filesProfile = self.projectFilesProfile(key: key, preferred: active, choices: choices.map(\.id))
            let canEdit = !home && online && !store.readOnlyGateway && self.organizer != nil
            let projectName = group.latestTitle ?? key
            let actions = ProjectPageHeader.Actions(
                favorite: favorite,
                onFavorite: home || archived ? nil : { [weak self] in self?.setFavoriteProject(key, !favorite) },
                onRestore: archived ? { [weak self] in
                    self?.store?.setArchivedProject(key, false)
                    self?.reload(animated: true)
                } : nil,
                onArchive: home || archived ? nil : { [weak self] in
                    guard let self, let store = self.store else { return }
                    self.leaveProjectPage()
                    store.setArchivedProject(key, true)
                    self.reload(animated: false)
                },
                onRename: canEdit ? { [weak self] in self?.organizer?.renameProject(key: key, title: projectName) } : nil,
                onRemove: canEdit && store.canDeleteProject(key: key) ? { [weak self] in
                    self?.organizer?.deleteProject(key: key, title: projectName)
                } : nil,
                scope: self.pickedBot.map { self.projectBotName($0) },
                onClearScope: { [weak self] in
                    self?.homePageBot = nil
                    self?.pickBot(nil)
                },
                onFolder: { [weak self] in
                    self?.presentProjectDetails(key, name: group.latestTitle ?? key, linked: linked, usual: usual, bots: bots)
                },
                onFiles: filesProfile.map { profile in
                    { [weak self] in self?.presentProjectFiles(key, profile: profile) }
                },
                online: online)
            let homeEntry = SessionProjectEntry(key: SessionProjects.homeKey, label: SessionProjects.homeLabel)
            let header = ProjectPageHeader(
                name: group.latestTitle ?? key, folder: key, branch: place.branch, bots: bots,
                needs: group.needs, ready: group.ready, working: group.busy, total: group.total,
                onJump: { [weak self] count in self?.pickPageCount(count) },
                lit: self.store?.statusChip.map { chip -> Set<String> in
                    switch chip {
                    case .needsYou: ["needs"]
                    case .new: ["ready"]
                    case .working: ["working"]
                    case .done: []
                    }
                } ?? [],
                onSoftCard: BackdropCards.on(self), menu: menu,
                coding: self.store?.isCodingProject(key) ?? false, prCounts: prCounts,
                selectedPR: self.store?.projectPRFilter.flatMap { $0.key == key ? $0.state : nil },
                onPRPick: { [weak self] state in
                    guard let self, let store = self.store else { return }
                    Haptics.play(.selection)
                    let picking = !(store.projectPRFilter?.key == key && store.projectPRFilter?.state == state)
                    if picking, store.statusChip != nil { store.setStatusChip(nil) }
                    if picking { store.projectPipelineFilter = nil }
                    store.projectPRFilter = picking ? (key, state) : nil
                    self.reload(animated: false)
                },
                pipelineCounts: pipelineCounts,
                selectedBucket: self.store?.projectPipelineFilter.flatMap { $0.key == key ? $0.bucket : nil },
                onBucketPick: { [weak self] bucket in
                    guard let self, let store = self.store else { return }
                    Haptics.play(.selection)
                    let picking = !(store.projectPipelineFilter?.key == key && store.projectPipelineFilter?.bucket == bucket)
                    if picking, store.statusChip != nil { store.setStatusChip(nil) }
                    if picking { store.projectPRFilter = nil }
                    store.projectPipelineFilter = picking ? (key, bucket) : nil
                    self.reload(animated: false)
                },
                onCodingChange: { [weak self] enabled in
                    self?.store?.setCodingProject(key, enabled)
                    self?.reload(animated: false)
                },
                sort: self.store?.projectSort(key) ?? .needsMeFirst,
                onSortChange: { [weak self] sort in
                    Haptics.play(.selection)
                    self?.store?.setProjectSort(key, sort)
                    self?.reload(animated: true)
                },
                onSettings: { [weak self] in self?.presentProjectSettings(key, name: group.latestTitle ?? key) },
                look: self.store?.projectLook(key) ?? ProjectLook(),
                onLook: key == SessionProjects.homeKey ? nil : { [weak self] in
                    self?.presentProjectLook(key, name: group.latestTitle ?? key)
                },
                onRepository: self.store?.prManageAvailable == true ? { [weak self] in
                    self?.presentProjectRepository(key)
                } : nil,
                codingHealth: codingHealth,
                onHealthAction: { [weak self] in
                    guard let self, let health = codingHealth else { return }
                    switch health.kind {
                    case .needsRepo, .unmatched:
                        self.presentProjectRepository(key)
                    case .unavailable:
                        Task { [weak self] in await self?.store?.refreshCodingProjectPRs(projectKey: key) }
                    case .unsupported:
                        break
                    }
                },
                switcherProjects: self.headerModel.projects + [SessionProjectPill(entry: homeEntry)],
                onSwitchProject: { [weak self] nextKey in self?.pickProject(nextKey) },
                linkedRepository: linked, verifiedEmpty: group.verifiedEmpty, actions: actions)
            cell.contentConfiguration = UIHostingConfiguration { header }.hqMargins().margins(.all, 0).minSize(height: 0)
            cell.accessibilityIdentifier = "sessions.projectPage"
            cell.backgroundConfiguration = .clear()
        }
        let moreRegistration = UICollectionView.CellRegistration<UICollectionViewListCell, String> { [weak self] cell, _, id in
            guard let self, let group = self.groups.first(where: { $0.id == Self.groupId(moreKey: id) }) else { return }
            let more = group.more
            let inCard = !self.searching && SessionListPipeline.isCard(group.id)    // [project-cards] a node on the line
            if inCard {
                cell.contentConfiguration = UIHostingConfiguration { ProjectShowMoreRow(more: more) }.hqMargins().margins(.all, 0).minSize(height: 0)
            } else {
                cell.contentConfiguration = UIHostingConfiguration { SessionShowMoreRow(more: more) }.hqMargins().margins(.all, 0)
            }
            cell.accessibilityIdentifier = group.id == "pinned" ? "sessions.pinned.more" : "sessions.showMore"
            #if targetEnvironment(macCatalyst)
            if inCard {
                MacHover.ownsHover(cell) { [weak cell] on in
                    (cell?.backgroundConfiguration?.customView as? ProjectCardSliceView)?.hovered = on
                }
            } else {
                MacHover.clearOwnsHover(cell)
            }
            #endif
            cell.configurationUpdateHandler = { cell, state in
                if inCard {
                    let wasHovered = (cell.backgroundConfiguration?.customView as? ProjectCardSliceView)?.hovered == true
                    let bg = ProjectCard.background(.middle, state)
                    (bg.customView as? ProjectCardSliceView)?.hovered = wasHovered
                    cell.backgroundConfiguration = bg
                    return
                }
                #if targetEnvironment(macCatalyst)
                if DeviceWord.isMac {
                    var s = state
                    s.isSelected = false
                    cell.backgroundConfiguration = MacListFocus.background(cell, s)
                    return
                }
                #endif
                if Theme.isDesktop { cell.backgroundConfiguration = DesktopLayout.rowBackground(state); return }
                var background = UIBackgroundConfiguration.clear()
                background.backgroundColor = state.isHighlighted ? HQPalette.cellPressed : .clear
                cell.backgroundConfiguration = background
            }
        }
        // [project-cards] The foot of an open project's card: New Chat, which asks which bot.
        let newRegistration = UICollectionView.CellRegistration<UICollectionViewListCell, String> { [weak self] cell, _, id in
            guard let self, let groupId = Self.groupId(newKey: id), let group = self.groups.first(where: { $0.id == groupId }) else { return }
            let row = self.newChatRow(group)
            cell.contentConfiguration = UIHostingConfiguration { row }.hqMargins().margins(.all, 0).minSize(height: 0)
            cell.accessibilityIdentifier = "sessions.project.newChatRow"
            cell.backgroundConfiguration = .clear()
        }
        // [openclaw-chats] The Mac list's foot on an OpenClaw gateway: "Manage sessions" opens the sessions table.
        let manageRegistration = UICollectionView.CellRegistration<UICollectionViewListCell, String> { cell, _, _ in
            cell.contentConfiguration = UIHostingConfiguration { SessionsManageRow() }.hqMargins().margins(.all, 0).minSize(height: 0)
            cell.accessibilityIdentifier = "sessions.manage"
            cell.configurationUpdateHandler = { cell, state in
                #if targetEnvironment(macCatalyst)
                if DeviceWord.isMac {
                    var s = state
                    s.isSelected = false
                    cell.backgroundConfiguration = MacListFocus.background(cell, s)
                    return
                }
                #endif
                if Theme.isDesktop { cell.backgroundConfiguration = DesktopLayout.rowBackground(state); return }
                var background = UIBackgroundConfiguration.clear()
                background.backgroundColor = state.isHighlighted ? HQPalette.cellPressed : .clear
                cell.backgroundConfiguration = background
            }
        }
        let matchRegistration = UICollectionView.CellRegistration<UICollectionViewListCell, String> { [weak self] cell, _, id in
            guard let entry = self?.matchingProjects[id] else { return }
            let look = self?.store?.projectLook(entry.key) ?? ProjectLook()
            let path = entry.pathSuffix ?? (entry.key.hasPrefix("/") ? entry.key : nil)
            let kind = self?.store?.archivedProjects.contains(entry.key) == true ? "Archived project" : "Project"
            let subtitle = path.map { "\(kind) · \($0)" } ?? kind
            cell.contentConfiguration = UIHostingConfiguration {
                HStack(spacing: dp(12)) {
                    ProjectFolderTile(key: entry.key, look: look, projectName: entry.label)
                    VStack(alignment: .leading, spacing: dp(4)) {
                        Text(entry.label).font(Font.hq(.body, weight: .semibold)).foregroundStyle(Color.hqLabel)
                        Text(subtitle).font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2)
                    }.lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.right").font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel3)
                }.padding(.vertical, dp(6))
            }.hqMargins()
            cell.backgroundConfiguration = .clear()
            cell.accessibilityIdentifier = "sessions.search.project.\(entry.key)"
            cell.isAccessibilityElement = true
            cell.accessibilityLabel = "\(entry.label), \(subtitle)"
            cell.accessibilityTraits = .button
        }
        let headerRegistration = UICollectionView.SupplementaryRegistration<SessionHeaderCell>(
            elementKind: UICollectionView.elementKindSectionHeader) { [weak self] header, _, indexPath in
            self?.configureHeader(header, section: indexPath.section)
        }
        dataSource = UICollectionViewDiffableDataSource<String, String>(collectionView: collectionView) { [weak self] collectionView, indexPath, id in
            let cell: UICollectionViewCell
            if id.hasPrefix(Self.projectMatchPrefix) {
                cell = collectionView.dequeueConfiguredReusableCell(using: matchRegistration, for: indexPath, item: id)
            } else if id == Self.otherAppsKey {
                cell = collectionView.dequeueConfiguredReusableCell(using: appsRegistration, for: indexPath, item: id)
            } else if id == Self.pageKey {
                cell = collectionView.dequeueConfiguredReusableCell(using: pageRegistration, for: indexPath, item: id)
            } else if id == Self.manageKey {
                cell = collectionView.dequeueConfiguredReusableCell(using: manageRegistration, for: indexPath, item: id)
            } else if Self.groupId(moreKey: id) != nil {
                cell = collectionView.dequeueConfiguredReusableCell(using: moreRegistration, for: indexPath, item: id)
            } else if Self.groupId(newKey: id) != nil {
                cell = collectionView.dequeueConfiguredReusableCell(using: newRegistration, for: indexPath, item: id)
            } else {
                cell = collectionView.dequeueConfiguredReusableCell(using: rowRegistration, for: indexPath, item: id)
            }
            self?.wholeAgain(cell)
            return cell
        }
        dataSource.supplementaryViewProvider = { collectionView, kind, indexPath in
            collectionView.dequeueConfiguredReusableSupplementary(using: headerRegistration, for: indexPath)
        }
    }

    /// [project-unfold] A cell back from the reuse pool that left mid-fold: whole again.
    private func wholeAgain(_ cell: UICollectionViewCell) {
        if let i = unfoldDying.firstIndex(where: { $0.view === cell }) {
            if cell.layer.mask === unfoldDying[i].mask.layer { cell.layer.mask = nil }
            unfoldDying.remove(at: i)
        }
        if let i = unfoldMasks.firstIndex(where: { $0.view === cell }) {
            if cell.layer.mask === unfoldMasks[i].mask.layer { cell.layer.mask = nil }
            unfoldMasks.remove(at: i)
        }
        for key in cell.layer.animationKeys() ?? [] where key.hasPrefix("unfold") { cell.layer.removeAnimation(forKey: key) }
    }

    /// A group's header: its title; a project's (not Home's) + starts a new chat in it and a hold on it renames or deletes it; a titled group on the list
    /// opens and closes with a tap (not while searching, whose one run has no header).
    private func configureHeader(_ header: SessionHeaderCell, section: Int) {
        guard section < groups.count else { return }
        let group = groups[section]
        let title = group.title
        let prefix = SessionListPipeline.projectPrefix
        let key = group.id.hasPrefix(prefix) ? String(group.id.dropFirst(prefix.count)) : nil
        let onNewChat: (() -> Void)? = key.flatMap { key in
            key == SessionProjects.homeKey ? nil : { [weak self] in self?.organizer?.newChat(inProject: key, profile: self?.pickedBot) }
        }
        let onLook: (() -> Void)? = key.flatMap { key in
            key == SessionProjects.homeKey ? nil : { [weak self] in self?.presentProjectLook(key, name: title) }
        }
        let onSettings: (() -> Void)? = key.flatMap { key in
            key == SessionProjects.homeKey && freshLayout ? nil : { [weak self] in self?.presentProjectSettings(key, name: title) }
        }
        let onRename: (() -> Void)? = key.flatMap { key in
            key == SessionProjects.homeKey ? nil : { [weak self] in self?.organizer?.renameProject(key: key, title: title) }
        }
        let onDelete: (() -> Void)? = key.flatMap { key in
            key == SessionProjects.homeKey || store?.canDeleteProject(key: key) != true
                ? nil : { [weak self] in self?.organizer?.deleteProject(key: key, title: title) }
        }
        let id = group.id
        let order = store != nil && !searching ? headerOrder(for: group, section: section) : nil
        let fold: SessionHeaderFold? = store != nil && !searching && SessionListPipeline.folds(group)
            ? SessionHeaderFold(collapsed: group.collapsed, total: group.total, unread: group.unread,
                                unit: id == SessionListPipeline.projectsId ? "project"
                                    : id == SessionListPipeline.openClawYourGroupsId ? "group" : "chat",
                                opensPage: store?.projectRowsOpenPages == true && SessionListPipeline.isProject(id)) { [weak self] in self?.toggleGroup(id) }
            : nil
        let dropTarget = id == dropTargetGroup
        let digestBotName: String? = group.digestProfile.map { owners[$0]?.name ?? Self.readableProfileName($0) }
        let onQuickNewChat: (() -> Void)? = key.flatMap { key in
            guard organizer != nil, order?.archived != true, store?.readOnlyGateway != true else { return nil }
            if key == SessionProjects.homeKey {
                return { [weak self] in self?.organizer?.compose(profile: self?.pickedBot) }
            }
            return { [weak self] in
                guard let self else { return }
                let profile = self.pickedBot ?? self.organizer?.projectDefaultBot(key: key)
                self.organizer?.newChat(inProject: key, profile: profile)
            }
        }
        let onPickBotNewChat: (() -> Void)? = key.flatMap { key in
            guard organizer != nil else { return nil }
            if key == SessionProjects.homeKey {
                return { [weak self] in self?.organizer?.compose(profile: nil) }
            }
            return { [weak self] in self?.organizer?.newChat(inProject: key, profile: nil, asks: true) }
        }
        // [sessions-layout] A project's header is its compact 2-line live-digest row (`2A`).
        // [openclaw-chats] One of an OpenClaw gateway's own groups is the same row and card (no look, page or + of its own).
        let ownGroup = !searching && SessionListPipeline.isOpenClawGroup(id)
        let directory = projectLayout && store?.projectRowsOpenPages == true && !ownGroup
        let showsTime = !directory || store?.view.rowDetail.contains(.time) != false
        let summary: SessionProjectSummary? = !searching && SessionListPipeline.isCard(id)
            ? SessionProjectSummary(bots: projectBots(group), total: group.total, unread: group.unread,
                                    latestTitle: group.latestTitle,
                                    time: showsTime ? ListTime.string(group.digestDate ?? group.newest) : "",
                                    collapsed: group.collapsed,
                                    working: group.working, whole: group.whole, home: key == SessionProjects.homeKey,
                                    afterCard: section > 0 && SessionListPipeline.isCard(groups[section - 1].id)
                                        && !groups[section - 1].collapsed,
                                    hasNested: nestedProjectIDs.contains(id),
                                    afterNested: section > 0 && nestedProjectIDs.contains(groups[section - 1].id),
                                    look: key.map { store?.projectLook($0) ?? ProjectLook() } ?? ProjectLook(),
                                    key: key ?? "", ownGroup: ownGroup,
                                    needs: group.needs, busy: group.busy, ready: group.ready,
                                    digestSubtitle: directory ? group.digestTitle ?? group.digestSubtitle : group.digestSubtitle,
                                    digestBotName: digestBotName,
                                    digestState: group.digestState,
                                    onQuickNewChat: onQuickNewChat, onPickBotNewChat: onPickBotNewChat,
                                    pathSuffix: group.pathSuffix, inFavoritesSection: directory && group.favorite,
                                    showPreview: store?.view.rowDetail.contains(.preview) ?? true,
                                    verifiedEmpty: group.verifiedEmpty)
            : nil
        // [sessions-layout] New for You says how many it holds.
        let badge = !searching && id == SessionListPipeline.newId ? group.total : nil
        // [sessions-layout] "Projects" over the first project, with Edit (Reorder Projects…).
        // [openclaw-chats] "Your groups" over the first of the gateway's own groups, with Edit (the Session Groups sheet).
        let firstOwnGroup = ownGroup && (section == 0 || !SessionListPipeline.isOpenClawGroup(groups[section - 1].id))
        let firstProject = summary != nil && !ownGroup && (section == 0 || !SessionListPipeline.isProject(groups[section - 1].id))
        let afterFavorites = directory && summary != nil && !group.favorite && section > 0 && groups[section - 1].favorite
        let favorites = firstProject && directory && group.favorite
        let caption: String? = firstOwnGroup ? SessionListPipeline.openClawYourGroupsTitle
            : favorites ? "Favorites" : afterFavorites ? "Other Projects" : firstProject ? SessionListPipeline.projectsTitle : nil
        let captioned = caption != nil
        let onCreate: (() -> Void)? = firstProject && directory && organizer != nil && store?.readOnlyGateway != true ? { [weak self] in
            self?.organizer?.createAndOpenProject(profile: self?.pickedBot)
        } : nil
        // [sessions-fresh] Group By Recent's "Projects" says See All (its rows' hold menu keeps Reorder Projects…).
        let onEdit: (() -> Void)? = firstOwnGroup
            ? (organizer == nil ? nil : { [weak self] in self?.organizer?.openOpenClawGroupsManager() })
            : firstProject && !freshLayout ? order?.onReorder : nil
        // [sessions-collapse] "Projects" closes every project to one closed header (a status or project filter shows
        // them all, as it opens every group). "Your groups" closes the gateway's groups the same way.
        let foldsProjects = captioned && !favorites && !afterFavorites && store != nil && !searching && !listFiltered
        let captionFoldId = firstOwnGroup ? SessionListPipeline.openClawYourGroupsId : SessionListPipeline.projectsId
        let onFoldCaption: (() -> Void)? = foldsProjects ? { [weak self] in self?.toggleGroup(captionFoldId) } : nil
        let seeAll: SessionSeeAll?
        if firstProject, !searching, let total = group.projectsTotal {
            seeAll = SessionSeeAll(total: total, expanded: group.projectsAll, kind: "Projects") { [weak self] in
                self?.toggleAllProjects()
            }
        } else {
            seeAll = nil
        }
        // [project-unfold] The same group's header again (not a reused view given another): it moves with the rows.
        let motion = headerShows.updateValue(id, forKey: ObjectIdentifier(header)) == id ? headerMotion : nil
        headerRowTops[ObjectIdentifier(header)] = summary.map {
            SessionDateHeaderView.rowShift(collapsed: $0.collapsed, afterCard: $0.afterCard, caption: captioned)
        }
        headerCardPads[ObjectIdentifier(header)] = summary.map { ProjectCardHeader.topPad(open: !$0.collapsed) }
        // [project-sections] A project page's section: its state's mark and its count.
        let pageSection = !searching && SessionListPipeline.isPageSection(id)
        let projectsCount: Int? = favorites || afterFavorites ? nil : firstProject
            ? (group.projectsTotal ?? groups.filter { SessionListPipeline.isProject($0.id) }.count)
            : firstOwnGroup ? groups.filter { SessionListPipeline.isOpenClawGroup($0.id) }.count
            : nil
        let mark = pageSection ? SessionListPipeline.pageSectionState(id) : nil
        // [openclaw-chats] The job runs' one quiet line: a clock, "3 automation sessions", the newest run's time.
        let quiet: SessionQuietLine? = !searching && id == SessionListPipeline.openClawAutomationsId
            ? SessionQuietLine(symbol: "clock", time: ListTime.string(group.newest)) : nil
        let tally = (summary == nil && quiet == nil && badge == nil && !searching && group.total > 0) ? group.total : nil
        let signature = HeaderSignature(
            section: section,
            id: id,
            title: title,
            dropTarget: dropTarget,
            badge: badge,
            mark: mark,
            tally: tally,
            caption: caption,
            firstProject: firstProject,
            firstOwnGroup: firstOwnGroup,
            quietTime: quiet?.time,
            projectsCount: projectsCount,
            hasNewChat: onNewChat != nil,
            hasLook: onLook != nil,
            hasSettings: onSettings != nil,
            hasRename: onRename != nil,
            hasDelete: onDelete != nil,
            hasEditCaption: onEdit != nil,
            hasCreateProject: onCreate != nil,
            hasFoldCaption: onFoldCaption != nil,
            seeAllTotal: seeAll?.total,
            seeAllExpanded: seeAll?.expanded ?? false,
            foldCollapsed: fold?.collapsed,
            foldTotal: fold?.total,
            foldUnread: fold?.unread,
            foldOpensPage: fold?.opensPage,
            orderFavorite: order?.favorite,
            orderArchived: order?.archived,
            orderHasMoveUp: order?.onMoveUp != nil,
            orderHasMoveDown: order?.onMoveDown != nil,
            orderHasArchive: order?.onArchive != nil,
            orderTitle: order?.reorderTitle,
            hasSummary: summary != nil,
            summaryBots: summary?.bots ?? [],
            summaryTotal: summary?.total ?? 0,
            summaryUnread: summary?.unread ?? 0,
            summaryLatestTitle: summary?.latestTitle,
            summaryTime: summary?.time ?? "",
            summaryCollapsed: summary?.collapsed ?? false,
            summaryWorking: summary?.working ?? false,
            summaryWhole: summary?.whole,
            summaryHome: summary?.home ?? false,
            summaryAfterCard: summary?.afterCard ?? false,
            summaryHasNested: summary?.hasNested ?? false,
            summaryAfterNested: summary?.afterNested ?? false,
            summaryLook: summary?.look ?? ProjectLook(),
            summaryNeeds: summary?.needs ?? 0,
            summaryBusy: summary?.busy ?? 0,
            summaryReady: summary?.ready ?? 0,
            summaryPreview: summary?.preview,
            summarySuffix: summary?.pathSuffix,
            summaryDigestSubtitle: summary?.digestSubtitle,
            summaryDigestBotName: summary?.digestBotName,
            summaryDigestKey: group.digestKey,
            summaryDigestState: summary?.digestState ?? .quiet,
            hasQuickNewChat: summary?.onQuickNewChat != nil,
            hasPickBotNewChat: summary?.onPickBotNewChat != nil,
            hasMotion: motion != nil,
            themeGen: Theme.shared.generation
        )
        if header.renderedHeaderSignature == AnyHashable(signature) {
            return
        }
        header.renderedHeaderSignature = AnyHashable(signature)
        let view = SessionDateHeaderView(title: title, onNewChat: onNewChat, onLook: onLook, onSettings: onSettings,
                                         onRename: onRename, onDelete: onDelete, fold: fold,
                                         order: order, dropTarget: dropTarget, summary: summary, badge: badge,
                                         // [three-piles] the piles have no state of their own (each row says its own);
                                         // [project-by-status] By Status's sections do.
                                         mark: mark,
                                         tally: tally,
                                         caption: caption, captionCount: projectsCount, onEditCaption: onEdit,
                                         onCreateProject: onCreate,
                                         onFoldCaption: onFoldCaption, seeAll: seeAll,
                                         captionKind: firstOwnGroup ? .groups : .projects, quiet: quiet,
                                         first: section == 0, motion: motion)
        header.contentConfiguration = UIHostingConfiguration {
            view.with(part: captioned ? .belowCaption : .whole)
                // [project-unfold] From the top, as the list grows or shrinks it (see unfold).
                .frame(minHeight: 0, maxHeight: .infinity, alignment: .top)
        }.hqMargins().margins(.all, 0)
        // [project-unfold] "Projects" apart from the content, which the list moves as the row opens: it stays.
        header.caption = captioned ? UIHostingConfiguration { view.with(part: .caption) }.hqMargins().margins(.all, 0) : nil
        header.backgroundConfiguration = .clear()
    }

    /// [sessions-collapse] A status or project filter narrows the list: every group shows open (`SessionListPipeline.folded`).
    private var listFiltered: Bool {
        guard let prefs = store?.view else { return false }
        return !prefs.statusFilter.isEmpty || !prefs.projectFilter.isEmpty
    }

    /// The headers on screen say their group's state again (a fold or a count changed under the same section).
    private func refreshVisibleHeaders() {
        let kind = UICollectionView.elementKindSectionHeader
        for path in collectionView.indexPathsForVisibleSupplementaryElements(ofKind: kind) {
            guard let header = collectionView.supplementaryView(forElementKind: kind, at: path) as? SessionHeaderCell else { continue }
            configureHeader(header, section: path.section)
        }
    }

    /// A header tapped: its group closes to the header (kept across launches for the chip's bot), or opens again.
    func toggleGroup(_ id: String) {
        guard let store else { return }
        // [sessions-ux] Owner 2026-11-16 (things "where you would expect"): with the projects as the pills, a project's
        // row opens its page, as its pill does. It opened in place, so the same project opened two ways on one screen.
        // [project-opens-page] Owner 2026-11-17 (asked whether an opened project's card was good UI, he agreed to
        // drop it): on the Bots side too a project's row opens its page, on the Projects side (the switch says where
        // you are; its Bots side goes back). No project unfolds in place on an iPhone or iPad, so there is one way to
        // open a project and one New Chat (the bar's).
        if store.projectRowsOpenPages, !searching, let key = SessionListPipeline.projectKey(id) {
            if projectLayout { pickProject(key) } else { openProjectPage(key) }
            return
        }
        // [sessions-collapse] "Projects" open has no group of its own: its caption sits over the first project.
        let collapsed: Bool
        if let group = groups.first(where: { $0.id == id }) {
            collapsed = group.collapsed
        } else if id == SessionListPipeline.projectsId || id == SessionListPipeline.openClawYourGroupsId {
            collapsed = false
        } else {
            return
        }
        Haptics.play(.selection)
        unfoldOffscreen = offscreenPlaces(below: id)
        store.setGroupCollapsed(id, !collapsed)
        unfoldGroup = id
        FrameMeter.shared.end(foldMeter)
        foldMeter = FrameMeter.shared.begin(.fold, atMost: 3)
        reload(animated: true)
        if !folding { FrameMeter.shared.end(foldMeter, after: 0.1); foldMeter = nil }   // no motion (Reduce Motion)
    }

    // MARK: [project-unfold] A group opening or closing

    /// Below the screen, the groups under one: where each header and chat stands, read as it's tapped (by the time the
    /// list draws the change, its layout has the group's new state). See `comeFromOffscreen`.
    private var unfoldOffscreen: [String: CGFloat] = [:]

    private func offscreenPlaces(below id: String) -> [String: CGFloat] {
        guard let section = dataSource.snapshot().sectionIdentifiers.firstIndex(where: { $0.hasPrefix(id + "|") }) else { return [:] }
        let screen = collectionView.bounds
        let below = CGRect(x: screen.minX, y: screen.maxY, width: screen.width, height: screen.height * 2)
        var places: [String: CGFloat] = [:]
        for item in collectionView.collectionViewLayout.layoutAttributesForElements(in: below) ?? []
        where item.indexPath.section > section && item.frame.minY >= screen.maxY {
            switch item.representedElementCategory {
            case .cell: places[Self.offscreenKey(header: false, item.indexPath)] = item.frame.minY
            case .supplementaryView where item.representedElementKind == UICollectionView.elementKindSectionHeader:
                places[Self.offscreenKey(header: true, item.indexPath)] = item.frame.minY
            default: break
            }
        }
        return places
    }

    private static func offscreenKey(header: Bool, _ path: IndexPath) -> String {
        "\(header ? "h" : "c").\(path.section).\(path.item)"
    }

    /// [project-unfold] What stood below the screen before a change and comes on in it starts from there. The list
    /// starts it from where it stood once the headers on screen took their new heights (see unfold): closing, 28 pt
    /// short, so the groups coming up bunched against the one below the closing project, and that header's way up and
    /// the closing one's shrinking looked cut short (the review of round 7's films). Moving already, from a tap before,
    /// it goes on from where it stands.
    private func comeFromOffscreen(_ places: [String: CGFloat], below section: Int, since tapped: CFTimeInterval, run: Int) {
        let header = UICollectionView.elementKindSectionHeader
        var views: [(view: UIView, key: String)] = collectionView.indexPathsForVisibleSupplementaryElements(ofKind: header)
            .filter { $0.section > section }
            .compactMap { path in collectionView.supplementaryView(forElementKind: header, at: path).map { ($0, Self.offscreenKey(header: true, path)) } }
        views += collectionView.indexPathsForVisibleItems.filter { $0.section > section }
            .compactMap { path in collectionView.cellForItem(at: path).map { ($0, Self.offscreenKey(header: false, path)) } }
        // A chat's piece of card under it, with it.
        views += collectionView.subviews.compactMap { view in
            guard let path = (view as? ProjectCardUnderRow)?.indexPath, path.section > section else { return nil }
            return (view, Self.offscreenKey(header: false, path))
        }
        for (view, key) in views {
            guard let was = places[key] else { continue }
            let older = (view.layer.animationKeys() ?? []).contains { key in
                view.layer.animation(forKey: key).map { $0.beginTime > 0 && $0.beginTime < tapped } == true
            }
            guard !older else { continue }
            // Where the list starts it: where it stands, less what its moves in this change hold it off that.
            let start = view.frame.minY + Self.edgeMoves(of: view.layer).reduce(0) { sum, move in
                sum + ((move.fromValue as? NSNumber).map { CGFloat($0.doubleValue) } ?? 0)
            }
            guard abs(was - start) > 0.5 else { continue }
            view.layer.add(Self.unfoldSpring(from: was - start), forKey: "unfold-\(run).off")
        }
    }

    /// The rows' spring: no bounce, long enough to see them come out from under the header.
    static let unfoldDuration: TimeInterval = 0.45

    /// A group its header opened or closed (owner, 2026-11-02: "smoothly roll out so that there's not a jarring jump").
    /// Its rows slide out from under the header as one piece (closing, back under it) while the header settles into its
    /// new shape (a project's row becomes the top of its card, 16 pt lower) and the groups below move, all on one spring.
    /// Each moving row is masked at the header's foot, so none shows above it or over the header. Anything else in the
    /// same change (a count, another group) rides the same spring.
    private func unfold(_ group: SessionGroup, to snapshot: NSDiffableDataSourceSnapshot<String, String>) {
        let tapped = CACurrentMediaTime()
        let offscreen = unfoldOffscreen
        unfoldOffscreen = [:]
        // How far faded in each moving row is now, with the header's card: a tap mid-motion turns the fade round from
        // there. And a group closing that opens again: its chats come back as new rows, each taking over from the row
        // still leaving for it, where it stands and as it moves.
        var faded: [ObjectIdentifier: CGFloat] = [:]
        var twins: [String: UIView] = [:]
        for entry in unfoldMasks where entry.view.layer.mask === entry.mask.layer {
            faded[ObjectIdentifier(entry.view)] = entry.mask.layer.presentation().map { CGFloat($0.opacity) }
            if entry.leaving, let item = entry.item { twins[item] = entry.view }
        }
        endUnfold(interrupted: true)
        let old = dataSource.snapshot()
        let sectionId = Self.sectionId(group)
        let header = UICollectionView.elementKindSectionHeader
        // Read from the screen, not the layout: the layout already has the group's new insets waiting. The headers on
        // screen are drawn from the new groups, by section, before the change: the sections must stay the same.
        guard let layout = collectionView.collectionViewLayout as? SessionsListLayout,
              old.sectionIdentifiers == snapshot.sectionIdentifiers,
              let section = snapshot.indexOfSection(sectionId),
              let lip = collectionView.supplementaryView(forElementKind: header, at: IndexPath(item: 0, section: section))?.frame.maxY
        else {
            endUnfold()
            dataSource.apply(snapshot, animatingDifferences: true)
            refreshVisibleHeaders()
            return
        }
        let opening = !group.collapsed
        var before: [IndexPath: CGRect] = [:]
        var leaving: [UIView] = []
        var items: [ObjectIdentifier: String] = [:]
        if !opening {
            let ids = old.itemIdentifiers(inSection: sectionId)
            for path in collectionView.indexPathsForVisibleItems where path.section == section {
                guard let cell = collectionView.cellForItem(at: path), !isDying(cell) else { continue }
                before[path] = cell.frame
                leaving.append(cell)
                if path.item < ids.count { items[ObjectIdentifier(cell)] = ids[path.item] }
            }
            leaving += collectionView.subviews.filter { ($0 as? ProjectCardUnderRow)?.indexPath?.section == section && !isDying($0) }
        }
        layout.unfold = .init(section: section, oldSection: section, opening: opening,
                              count: snapshot.numberOfItems(inSection: sectionId), lip: lip, before: before)
        unfoldRun += 1
        let run = unfoldRun
        folding = true
        // Until the spring settles (endUnfold): a header drawn again meanwhile keeps it.
        headerMotion = .spring(duration: Self.unfoldDuration, bounce: 0)
        let visibleHeaders = { self.collectionView.indexPathsForVisibleSupplementaryElements(ofKind: header)
            .compactMap { self.collectionView.supplementaryView(forElementKind: header, at: $0) as? SessionHeaderCell } }
        let rowTops = headerRowTops, cardPads = headerCardPads, shows = headerShows
        // Every spring of the change starts as UIKit's do, when the change is committed: begun from the moment of the
        // tap, a mask ran 2-3 frames ahead of a chat UIKit moves (8 pt off the card's foot as a project closed, a piece
        // of card standing over the header as one opened).
        unfoldBegan = nil
        unfoldClock = nil
        UIView.animate(springDuration: Self.unfoldDuration, bounce: 0, options: [.allowUserInteraction]) {   // motion-ok: reload calls unfold only without Reduce Motion
            // The headers take their new shape at once, out of UIKit's animation (UIKit moving what's inside them piece
            // by piece dropped what was narrowing away below the name), from the top of the frame the list moves. A
            // project's row then glides from where it stood to its new place on the rows' spring, Core Animation's
            // alone: SwiftUI moves only what changes across, so a busy main thread can't make the row stall and jump.
            UIView.performWithoutAnimation {
                self.refreshVisibleHeaders()
                visibleHeaders().forEach { $0.layoutIfNeeded() }
            }
            // ...and their new heights in the list before the change, on the spring: sized after it (at the next
            // layout pass, out of the animation), an opening header's 8 pt more came late. The list then had its chats
            // slide from 8 pt below the card's foot to 8 pt short of their places and jump the rest, everything under
            // it jumped down as the slide began, and the masks stood 8 pt off the card: a gap between the folder's row
            // and the chats coming out (owner on 686, frame by frame), a band of page as a project closed.
            self.collectionView.layoutIfNeeded()
            self.dataSource.apply(snapshot, animatingDifferences: true)
            for view in visibleHeaders() {
                // UIKit's moves of the content itself too, every one: it slid a grown header's content from its old
                // middle, half the growth above where it starts, and sizing each header twice, it moved the content of
                // every header on screen there and back (one of the two left, the first project's name rose into
                // "Projects" and the others' 8 pt, at every tap).
                Self.dropUIKitMoves(in: view.contentView.layer)
                view.captionView.map { Self.dropUIKitMoves(in: $0.layer) }
                let key = ObjectIdentifier(view)
                guard shows[key] == self.headerShows[key], let was = rowTops[key], let now = self.headerRowTops[key], was != now
                else { continue }
                // On top of what's left of a tap before, as UIKit's own moves go: from where it stands, as it moves.
                view.contentView.layer.add(Self.unfoldSpring(from: was - now), forKey: "unfold-\(run)")
                if self.unfoldClock == nil { self.unfoldClock = (view.contentView.layer, "unfold-\(run)") }
                // The card's top stays with the row's own top as that moves, not carried with the folder: the folder
                // stands its pad lower in an open card, so closing, the card's top dropped that much (3-4 pt) at the
                // tap and rose from there (the review of round 7's films). Its foot stays with the folder's row.
                if let wasPad = cardPads[key], let nowPad = self.headerCardPads[key], wasPad != nowPad,
                   let card = Self.cardPiece(in: view.contentView) {
                    let pad = wasPad - nowPad
                    card.layer.add(Self.unfoldSpring(from: -pad / 2), forKey: "unfold-\(run)")
                    let taller = Self.unfoldSpring(from: pad)
                    taller.keyPath = "bounds.size.height"
                    card.layer.add(taller, forKey: "unfold-\(run).height")
                }
            }
            guard let shift = layout.unfoldShift(), shift > 0,
                  let foot = self.collectionView.supplementaryView(forElementKind: header, at: IndexPath(item: 0, section: section)) as? SessionHeaderCell
            else { return }
            let after = foot.frame.maxY
            let inSection = {
                (self.collectionView.indexPathsForVisibleItems.filter { $0.section == section }.compactMap(self.collectionView.cellForItem)
                    + self.collectionView.subviews.filter { ($0 as? ProjectCardUnderRow)?.indexPath?.section == section })
                    .filter { !self.isDying($0) }
            }
            let cover = { (view: UIView) in
                let key = ObjectIdentifier(view)
                var from = faded[key]
                var item = items[key]
                if let card = view as? ProjectCardUnderRow {
                    // Closing, a chat's own piece of card goes with it, as it does from a project at rest (UIKit
                    // hides the one under it at once).
                    guard opening else { return self.hideAtOnce(card) }
                    // Opening, it moves with its chat, exactly, and fades from where its chat does: back before
                    // its row had gone, the chat starts at its leaving row's fade and hides its own piece, so a card
                    // starting from nothing let the page show through the chats (a pale band for a few frames).
                    if let path = card.indexPath, let cell = self.collectionView.cellForItem(at: path) {
                        // The chat hides its own piece (and the line in it) till the spring settles: the line here meanwhile.
                        card.line = (cell.backgroundConfiguration?.customView as? ProjectCardSliceView)?.line ?? .none
                        Self.dropMoves(in: card.layer)
                        for (i, move) in Self.edgeMoves(of: cell.layer).enumerated() { card.layer.add(move, forKey: "unfold-\(run).\(i)") }
                        if let item = self.dataSource.itemIdentifier(for: path), let twin = twins[item], twin !== cell {
                            from = faded[ObjectIdentifier(twin)]
                        }
                    }
                } else if opening {
                    item = (view as? UICollectionViewCell).flatMap(self.collectionView.indexPath).flatMap(self.dataSource.itemIdentifier)
                    if let item, let twin = twins[item], twin !== view {
                        // Back before it had gone: from where its row leaving stands, as that one moves, on to its place.
                        Self.dropMoves(in: view.layer)
                        for (i, move) in Self.edgeMoves(of: twin.layer).enumerated() { view.layer.add(move, forKey: "unfold-\(run).\(i)") }
                        view.layer.add(Self.unfoldSpring(from: twin.frame.minY - view.frame.minY, begin: self.unfoldBegan), forKey: "unfold-\(run)")
                        from = faded[ObjectIdentifier(twin)]
                        self.hideAtOnce(twin)
                    } else if !Self.movedNow(view.layer, began: self.unfoldBegan) {
                        // UIKit sets an opening chat (a self-sizing cell) straight at its place: moved here, on the
                        // same spring, from the header's foot.
                        view.layer.add(Self.unfoldSpring(from: -shift, begin: self.unfoldBegan), forKey: "unfold-\(run)")
                    }
                } else if !Self.movedNow(view.layer, began: self.unfoldBegan) {
                    // A closing row UIKit leaves where it was: moved here, on the same spring, up under the header.
                    UIView.performWithoutAnimation { view.frame.origin.y -= shift }
                    view.layer.add(Self.unfoldSpring(from: shift, begin: self.unfoldBegan), forKey: "unfold-\(run)")
                }
                // The mask's top is the header's foot, as the row sees it, every moment: where the foot stands less where
                // the row stands, each moving as it does (UIKit's moves and the fold's, a tap before's still running).
                let mask = UIView()
                let alpha: CGFloat = opening ? 1 : 0
                UIView.performWithoutAnimation {
                    mask.backgroundColor = .black
                    mask.frame = CGRect(x: -dp(400), y: after - view.frame.minY, width: view.bounds.width + dp(800), height: 20_000)
                    // Out of the block's animation: UIKit faded it too, on top of the spring below.
                    mask.alpha = alpha
                }
                let moves = Self.edgeMoves(of: foot.layer) + Self.edgeMoves(of: foot.contentView.layer, foot: true)
                    + Self.edgeMoves(of: view.layer, sign: -1)
                for (i, move) in moves.enumerated() { mask.layer.add(move, forKey: "unfold-\(i)") }
                // In and out with the header's card (`ProjectCardPiece`), on its spring from the same moment: one card
                // growing and shrinking. Closing, the leaving card's last sliver lingered under the header on the
                // spring's slow end (owner on 679, "not perfect").
                mask.layer.add(Self.unfoldFade(from: (from ?? 1 - alpha) - alpha, begin: self.unfoldBegan), forKey: "fade")
                // A chat in a card draws its piece of card over the one under it (the list's, for its swipes): faded,
                // the two pieces read lighter than the card around them. The one under it, with the card's edges, alone.
                if let cell = view as? SessionListCell {
                    cell.cardPieceHidden = opening && cell.clipsToCard && self.collectionView.indexPath(for: cell).map { path in
                        self.collectionView.subviews.contains { ($0 as? ProjectCardUnderRow)?.indexPath == path && !$0.isHidden }
                    } == true
                    // Closing, the piece under it (with the card's edges) is gone at once: its own draws them, or the
                    // Desktop Look's card lost its sides beside the chats going up (the review of round 7's films).
                    cell.cardPieceEdged = !opening
                }
                view.layer.mask = mask.layer
                self.unfoldMasks.removeAll { $0.view === view }
                self.unfoldMasks.append((view, mask, !opening, item))
                if self.unfoldClock == nil { self.unfoldClock = (mask.layer, "fade") }
            }
            let moving = opening ? inSection() : leaving
            moving.forEach(cover)
            // Rows a tap before left that this one didn't bring back (another group's, or gone off screen): faded away.
            let now = Set(moving.map(ObjectIdentifier.init))
            for entry in self.unfoldMasks where entry.leaving && !now.contains(ObjectIdentifier(entry.view)) {
                self.fadeAway(entry.view, entry.mask)
            }
            self.watchUnfold(section: section, opening: opening, inSection: inSection, cover: cover)
        }
        // A header view given another group in the change (back from the reuse pool, as a closing project brings the
        // groups below it on screen) stands drawn as it ends, moved only with the list: drawn inside the block, what's in
        // it moved on its own (Home's house shaped out of the folder its view drew a moment before, a card's fill
        // sliding and stretching over the rows).
        for view in visibleHeaders() where shows[ObjectIdentifier(view)] != headerShows[ObjectIdentifier(view)] {
            Self.dropAllMoves(in: view.contentView.layer)
            view.captionView.map { Self.dropAllMoves(in: $0.layer) }
        }
        comeFromOffscreen(offscreen, below: section, since: tapped, run: run)
        // Not the animation's completion: UIKit calls that at once, the list's own moves not being the block's.
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.unfoldSpring(from: 0).settlingDuration) { [weak self] in
            guard let self, self.unfoldRun == run else { return }
            self.endUnfold()
            self.endFold()
        }
        layout.unfold = nil
    }

    /// The same spring fading a layer in or out: `from` its opacity's way off where it ends.
    static func unfoldFade(from offset: CGFloat, begin: CFTimeInterval? = nil) -> CASpringAnimation {
        let fade = unfoldSpring(from: offset, begin: begin)
        fade.keyPath = "opacity"
        return fade
    }

    /// The same spring as `UIView.animate(springDuration: unfoldDuration, bounce: 0)`'s, moving a layer down by `from`
    /// to where it stands.
    private static func unfoldSpring(from offset: CGFloat, begin: CFTimeInterval? = nil) -> CASpringAnimation {
        let spring = CASpringAnimation(perceptualDuration: unfoldDuration, bounce: 0)   // motion-ok: unfold's alone, see above
        spring.keyPath = "position.y"
        spring.isAdditive = true
        spring.fromValue = offset
        spring.toValue = 0
        spring.duration = spring.settlingDuration
        if let begin {
            spring.beginTime = begin
            spring.fillMode = .backwards
        }
        return spring
    }

    /// [project-unfold] A layer's moves up and down still running (UIKit's and the fold's, each as timed), as moves of a
    /// `position.y` by how far they hold its top (or `foot`) off where it stands, times `sign`.
    private static func edgeMoves(of layer: CALayer, foot: Bool = false, sign: CGFloat = 1) -> [CABasicAnimation] {
        var moves: [(height: Bool, move: CABasicAnimation)] = []
        for key in layer.animationKeys() ?? [] {
            guard let move = layer.animation(forKey: key) as? CABasicAnimation, let path = move.keyPath else { continue }
            let height: Bool
            let value: (Any?) -> CGFloat?
            switch path {
            case "position": height = false; value = { ($0 as? NSValue)?.cgPointValue.y }
            case "position.y": height = false; value = { ($0 as? NSNumber).map { CGFloat($0.doubleValue) } }
            case "bounds": height = true; value = { ($0 as? NSValue)?.cgRectValue.height }
            case "bounds.size": height = true; value = { ($0 as? NSValue)?.cgSizeValue.height }
            case "bounds.size.height": height = true; value = { ($0 as? NSNumber).map { CGFloat($0.doubleValue) } }
            default: continue
            }
            var from = value(move.fromValue) ?? 0, to = value(move.toValue) ?? 0
            if !move.isAdditive {
                // It stands for all before it: from and to as ways off where the layer ends.
                let model = height ? layer.bounds.height : layer.position.y
                from = (value(move.fromValue) ?? model) - model
                to = (value(move.toValue) ?? model) - model
                moves.removeAll { $0.height == height }
            }
            guard from != 0 || to != 0 else { continue }
            // The top moves with the middle, less the height above the anchor; the foot, plus the height below it.
            let k = sign * (height ? (foot ? 1 - layer.anchorPoint.y : -layer.anchorPoint.y) : 1)
            guard let copy = move.copy() as? CABasicAnimation else { continue }
            copy.keyPath = "position.y"
            copy.isAdditive = true
            copy.fromValue = k * from
            copy.toValue = k * to
            copy.byValue = nil
            copy.delegate = nil
            moves.append((height, copy))
        }
        return moves.map(\.move)
    }

    /// [project-unfold] UIKit moved the layer in this change (not only in a change before, still running).
    private static func movedNow(_ layer: CALayer, began: CFTimeInterval?) -> Bool {
        (layer.animationKeys() ?? []).contains { key in
            guard key == "position" || key.hasPrefix("position-"), let move = layer.animation(forKey: key) else { return false }
            return move.beginTime == 0 || began.map { abs(move.beginTime - $0) < 0.004 } == true
        }
    }

    /// [project-unfold] A moving row hidden at once (its twin took its place, or a closing chat's piece of card), until
    /// UIKit is done with it.
    private func hideAtOnce(_ view: UIView) {
        let mask = UIView()
        UIView.performWithoutAnimation {
            mask.backgroundColor = .black
            mask.alpha = 0
        }
        view.layer.mask = mask.layer
        unfoldMasks.removeAll { $0.view === view }
        unfoldDying.append((view, mask))
    }

    /// [project-unfold] A row on its way out keeps its mask, faded to nothing: unmasked it stood over the header until
    /// UIKit took it away.
    private func fadeAway(_ view: UIView, _ mask: UIView) {
        let fade = CABasicAnimation(keyPath: "opacity")   // motion-ok: hides a row mid-fold, see above
        fade.fromValue = mask.layer.presentation()?.opacity ?? mask.layer.opacity
        fade.toValue = 0
        fade.duration = 0.12
        UIView.performWithoutAnimation { mask.alpha = 0 }
        mask.layer.add(fade, forKey: "fade")
        unfoldMasks.removeAll { $0.view === view }
        unfoldDying.append((view, mask))
    }

    /// [project-unfold] Hidden or fading away until UIKit is done with it (its mask still the one it was given).
    private func isDying(_ view: UIView) -> Bool {
        unfoldDying.contains { $0.view === view && view.layer.mask === $0.mask.layer }
    }

    /// [project-unfold] Each frame until the spring settles: a row of the opening group that came on screen after the
    /// change (a cell made on the next layout pass) gets its mask and spring then, mid-way like the rest, and a frame
    /// where a masked row still shows above its header's foot is counted. One log line per fold says how it went.
    private func watchUnfold(section: Int, opening: Bool,
                             inSection: @escaping () -> [UIView], cover: @escaping (UIView) -> Void) {
        let traceLeaks = AppLog.detailed
        // [perf] Closing folds need no per-frame late-cell covering; skip CADisplayLink altogether unless detailed logging is enabled.
        guard opening || traceLeaks else { return }
        let header = UICollectionView.elementKindSectionHeader
        var frames = 0, late = 0, leaks = 0, firstLeak: Int?, worst: CGFloat = 0
        unfoldWatch = { [weak self] in
            guard let self else { return }
            // When the springs began, once the change is on screen (a row that comes late joins them mid-way). Until
            // then (the first tick can come before it), a row that comes starts with them.
            if self.unfoldBegan == nil, let clock = self.unfoldClock,
               let began = clock.layer.animation(forKey: clock.key)?.beginTime, began > 0 {
                self.unfoldBegan = began
            }
            if opening {
                let covered = Set(self.unfoldMasks.map { ObjectIdentifier($0.view) })
                for view in inSection() where !covered.contains(ObjectIdentifier(view)) {
                    late += 1
                    cover(view)
                }
            }
            guard traceLeaks, self.unfoldBegan != nil,
                  let foot = self.collectionView.supplementaryView(forElementKind: header, at: IndexPath(item: 0, section: section)) as? SessionHeaderCell
            else { return }
            frames += 1
            // The card's foot: the header's top and its content's foot (the header's own frame runs on, sized twice).
            let card = (foot.layer.presentation() ?? foot.layer).frame.minY + (foot.contentView.layer.presentation() ?? foot.contentView.layer).frame.maxY
            let above = self.unfoldMasks.map { view, mask, _, _ in
                let row = (view.layer.presentation() ?? view.layer).frame
                let top = row.minY + (mask.layer.presentation() ?? mask.layer).frame.minY
                return top < row.maxY ? card - top : 0
            }.max() ?? 0
            worst = max(worst, above)
            if above > 2 { leaks += 1; firstLeak = firstLeak ?? frames }
        }
        let link = CADisplayLink(target: UnfoldTick { [weak self] in self?.unfoldWatch?() }, selector: #selector(UnfoldTick.tick))   // motion-ok: only watches unfold's springs
        link.preferredFrameRateRange = HQMotion.interactiveFrameRate
        link.add(to: .main, forMode: .common)
        unfoldLink = link
        let rows = unfoldMasks.count
        if traceLeaks {
            // The line, as the watch stops (endUnfold).
            unfoldReport = { [weak self] in
                let began = self?.unfoldBegan ?? CACurrentMediaTime()
                AppLog.trace("sessions", "fold \(opening ? "open" : "close"): \(rows) rows masked, \(late) late, "
                    + "\(leaks) of \(frames) frames showed a row above its header"
                    + (firstLeak.map { " (from frame \($0), up to \(Int(worst.rounded())) pt)" } ?? "")
                    + String(format: ", %.0f ms", (CACurrentMediaTime() - began) * 1000))
            }
        }
    }

    /// UIKit's moves (an enclosing animation block's, of position and size, each of them) taken off a layer and all
    /// within it.
    private static func dropUIKitMoves(in layer: CALayer) {
        dropMoves(in: layer)
        layer.sublayers?.forEach(dropUIKitMoves)
    }

    /// [project-unfold] A header's piece of card (`ProjectCardPiece`), within its content.
    private static func cardPiece(in view: UIView) -> ProjectCardSliceView? {
        for sub in view.subviews {
            if let card = sub as? ProjectCardSliceView ?? cardPiece(in: sub) { return card }
        }
        return nil
    }

    /// Every animation a layer and all within it has, taken off.
    private static func dropAllMoves(in layer: CALayer) {
        layer.removeAllAnimations()
        layer.sublayers?.forEach(dropAllMoves)
    }

    /// UIKit's moves taken off a layer alone: a second move of a layer already moving is "position-2", and so on.
    private static func dropMoves(in layer: CALayer) {
        for key in layer.animationKeys() ?? [] where key == "position" || key.hasPrefix("position-") || key.hasPrefix("bounds") {
            layer.removeAnimation(forKey: key)
        }
    }

    /// [project-unfold] The spring settled: what waited comes as one reload.
    private func endFold() {
        folding = false
        FrameMeter.shared.end(foldMeter, after: 0.05)
        foldMeter = nil
        guard reloadAfterFold else { return }
        reloadAfterFold = false
        setNeedsReload()
    }

    /// The watch stops (a tap mid-motion leaves the rows moving, for the next fold to take on from where they are);
    /// settled, the moving rows are whole again.
    private func endUnfold(interrupted: Bool = false) {
        unfoldLink?.invalidate()
        unfoldLink = nil
        unfoldWatch = nil
        unfoldReport?()
        unfoldReport = nil
        guard !interrupted else { return }
        // UIKit is done with them by now (their removal ran on an earlier, shorter spring).
        for (view, mask) in unfoldDying where view.layer.mask === mask.layer { view.layer.mask = nil }
        unfoldDying = []
        for (view, mask, _, _) in unfoldMasks {
            if view.layer.mask === mask.layer { view.layer.mask = nil }
            (view as? SessionListCell)?.cardPieceHidden = false
            (view as? SessionListCell)?.cardPieceEdged = false
            (view as? ProjectCardUnderRow)?.line = .none   // the chat's own piece draws it again, in the same frame
        }
        unfoldMasks = []
        unfoldClock = nil
        headerMotion = nil
    }

    private func toggleAllProjects() {
        guard let store else { return }
        Haptics.play(.selection)
        store.setGroupExpanded(SessionListPipeline.projectsId, !groups.contains { $0.projectsAll })
        reload(animated: true)
    }

    /// Show More under a project draws all its chats; Show Less goes back to the newest few, keeping the row in view.
    private func toggleShowMore(_ id: String) {
        guard let store, let group = groups.first(where: { $0.id == id }) else { return }
        Haptics.play(.selection)
        let opening = group.more > 0
        store.setGroupExpanded(id, opening)
        reload(animated: true)
        guard !opening, let path = dataSource.indexPath(for: Self.moreKey(id)),
              !collectionView.indexPathsForVisibleItems.contains(path) else { return }
        collectionView.scrollToItem(at: path, at: .centeredVertically, animated: !HQMotion.reduced)
    }

    /// The Show More row's item under a group (never a session key, which is profile + "\u{1F}" + id).
    static func moreKey(_ groupId: String) -> String { "\u{1F}more\u{1F}" + groupId }

    /// [project-cards] The New Chat row at the foot of a project's card.
    static func newKey(_ groupId: String) -> String { "\u{1F}new\u{1F}" + groupId }

    /// The project a New Chat item belongs to; nil for any other item.
    static func groupId(newKey key: String) -> String? {
        let prefix = "\u{1F}new\u{1F}"
        return key.hasPrefix(prefix) ? String(key.dropFirst(prefix.count)) : nil
    }

    /// [project-cards] A chat's second row: in its project while New for You lists it too (an item id is listed once).
    static func copyKey(_ key: String) -> String { copyPrefix + key }
    private static let copyPrefix = "\u{1F}also\u{1F}"
    static func isCopy(_ item: String) -> Bool { item.hasPrefix(copyPrefix) }
    /// The chat's own key for an item: a second row's chat, or the item itself.
    static func realKey(_ item: String) -> String { isCopy(item) ? String(item.dropFirst(copyPrefix.count)) : item }

    /// [project-cards] The bots a project's chats belong to, newest first, with their names and faces.
    private func projectBots(_ group: SessionGroup) -> [ProjectBot] {
        group.profiles.map { profile in
            ProjectBot(profile: profile, head: owners[profile]?.head, name: owners[profile]?.name ?? Self.readableProfileName(profile))
        }
    }

    /// [project-cards] New Chat at the foot of a project's card: the project's bots (the picked chip's, else the one
    /// with its newest chat, ticked); Other Bots… opens Choose a Bot. Home's chats start in no project.
    private func newChatRow(_ group: SessionGroup) -> ProjectNewChatRow {
        // [openclaw-chats] "New Chat in {group}": the chat starts in the group's default folder.
        if SessionListPipeline.isOpenClawGroup(group.id) {
            // The list's group id ("oc-group-…"): the organizer takes the prefix off once.
            let groupId = group.id
            let bots = projectBots(group)
            let others = Set(services.bots.map(\.id)).subtracting(bots.map(\.profile))
            return ProjectNewChatRow(
                title: group.title, bots: bots, pick: pickedBot ?? bots.first?.profile, otherBots: !others.isEmpty,
                onPick: { [weak self] profile in self?.organizer?.newChat(inOpenClawGroup: groupId, profile: profile) },
                onOther: { [weak self] in self?.organizer?.newChat(inOpenClawGroup: groupId, profile: nil) },
                named: true)
        }
        let key = SessionListPipeline.projectKey(group.id) ?? SessionProjects.homeKey
        let home = key == SessionProjects.homeKey
        let bots = projectBots(group)
        let others = Set(services.bots.map(\.id)).subtracting(bots.map(\.profile))
        return ProjectNewChatRow(
            title: group.title, bots: bots, pick: pickedBot ?? bots.first?.profile, otherBots: !others.isEmpty,
            onPick: { [weak self] profile in
                if home { self?.organizer?.compose(profile: profile) } else { self?.organizer?.newChat(inProject: key, profile: profile) }
            },
            onOther: { [weak self] in
                if home { self?.organizer?.compose(profile: nil) } else { self?.organizer?.newChat(inProject: key, profile: nil, asks: true) }
            })
    }

    /// What a New Chat row draws (a change redraws it).
    private func newChatSign(_ group: SessionGroup) -> Int {
        var hasher = Hasher()
        hasher.combine(projectBots(group).map { [$0.profile, $0.name] })
        hasher.combine(pickedBot)
        hasher.combine(services.bots.count)
        hasher.combine(group.title)
        return hasher.finalize()
    }

    /// The group a Show More item belongs to; nil for any other item.
    static func groupId(moreKey key: String) -> String? {
        let prefix = "\u{1F}more\u{1F}"
        return key.hasPrefix(prefix) ? String(key.dropFirst(prefix.count)) : nil
    }

    /// The row at `indexPath` wears the working ring.
    private func ringed(_ indexPath: IndexPath) -> Bool {
        guard let key = dataSource.itemIdentifier(for: indexPath) else { return false }
        return ringedKeys.contains(key)
    }

    /// The bot a session belongs to: its display name ("Hermes" for default) and head.
    func ownerName(of session: SessionSummary) -> String { owner(of: session).name }

    func owner(of session: SessionSummary) -> (name: String, head: JSONValue?) {
        if let bot = owners[session.profile] { return (bot.name, bot.head) }
        return (Self.readableProfileName(session.profile), nil)
    }

    /// `default` → "Hermes"; else the profile name in Title Case with `-`/`_` as spaces (spec 02 §6.1).
    /// The Other Apps row's item (never a session key, which is profile + "\u{1F}" + id).
    static let otherAppsKey = "\u{1F}other-apps"
    /// [project-pills] The project page's header item.
    static let pageKey = "\u{1F}project-page"
    /// A group's section in the list: its id and its title ("Today" becomes "Yesterday" for the same day). [openclaw-chats]
    /// The job runs' line keeps one section while its count ("3 automation sessions") changes.
    static func sectionId(_ group: SessionGroup) -> String {
        group.id == SessionListPipeline.openClawAutomationsId ? group.id + "|" : group.id + "|" + group.title
    }

    /// [openclaw-chats] The Mac list's last row on an OpenClaw gateway ("Manage sessions"), and its section's group id.
    static let manageKey = "\u{1F}manage-sessions"
    static let manageGroupId = "oc-manage"

    /// Other Apps: a page with a section per platform; its rows open and act as the list's rows do.
    func openOtherApps() {
        guard let store else { return }
        let page = OtherAppsViewController(list: self, store: store)
        otherAppsWillShow(page)         // before the push, so the slide already shows its Back
        navigationController?.pushViewController(page, animated: true)
    }

    /// The unread count the tab controller gives Back ("3", Messages' count; nil with none), for a chat over the list.
    var backCount: String? {
        didSet { if backCount != oldValue { applyBackTitle() } }
    }

    /// The Other Apps page is the page above the list: its Back names the list (a plain chevron in the Desktop Look, as
    /// the look's other pushed pages draw it), not the count. A chat opened from the page shows the count, as one
    /// opened from the list does.
    private var otherAppsOnTop = false {
        didSet { if otherAppsOnTop != oldValue { applyBackTitle() } }
    }

    func otherAppsWillShow(_ page: OtherAppsViewController) {
        otherAppsPage = page
        otherAppsOnTop = true
        applyBackTitle()
    }

    private func applyBackTitle() {
        let title = otherAppsOnTop ? (Theme.isDesktop ? nil : rootTitle) : backCount
        if navigationItem.backButtonTitle != title { navigationItem.backButtonTitle = title }
        if let page = otherAppsPage, page.navigationItem.backButtonTitle != backCount { page.navigationItem.backButtonTitle = backCount }
        DesktopBack.backTitleChanged()                    // the fitted Back of the page on top shows the new count
    }

    func isBusy(_ key: String) -> Bool { busy.contains(key) }

    nonisolated static func readableProfileName(_ profile: String) -> String {
        let name = profile.trimmingCharacters(in: .whitespacesAndNewlines)
        if name.isEmpty || name == "default" { return "Hermes" }
        return name.replacingOccurrences(of: "-", with: " ").replacingOccurrences(of: "_", with: " ")
            .split(separator: " ").map { $0.prefix(1).uppercased() + $0.dropFirst() }.joined(separator: " ")
    }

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

    /// Asks for a reload on the next turn of the run loop: a burst of changes (stream events, a roster refresh)
    /// becomes one reload. Off screen (another tab, a folded Mac pane, or a chat pushed over the list) the reload
    /// waits until revealed. The tab controller calls this when the roster changes, since rows show their owner's
    /// name and head.
    func setNeedsReload(animated: Bool = true) {
        otherAppsPage?.setNeedsReload()
        guard isViewLoaded else { return }
        guard isVisiblyOnScreen else { needsReload = true; return }
        // [perf] Mid-slide the change folds into one reload at its end (as on Bots).
        if let coordinator = transitionCoordinator ?? navigationController?.transitionCoordinator {
            needsReload = true
            reloadWhenTransitionEnds(coordinator)
            return
        }
        // [project-unfold] Mid-fold the change waits for the spring to settle (endFold).
        if folding { reloadAfterFold = true; return }
        guard !reloadPending else { return }
        reloadPending = true
        let asked = reloads
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.reloadPending = false
            // [project-unfold] A reload since (a header tap's, whose own store change asked for this one) has it all.
            guard self.reloads == asked else { return }
            guard self.isVisiblyOnScreen else { self.needsReload = true; return }
            self.reload(animated: animated)
        }
    }

    /// [perf] Reloads when `coordinator`'s transition ends, if the list is still on screen and still needs it (as on
    /// Bots: a cancelled swipe back leaves the flag for the next `viewWillAppear`).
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

    /// Rebuilds the list from `services.sessions` and `services.bots` now. Same ids keep their cells; changed rows
    /// are reconfigured in place.
    func reload(animated: Bool) {
        guard isViewLoaded else { return }
        needsReload = false
        var seen = Set<String>()
        let base: [SessionSummary]
        if let store {
            // The store has already applied Filter › Show (background runs, pinned runs kept, outside chats). Archived
            // chats join the rest.
            base = showArchived ? store.liveRows + store.archivedSessions : store.liveRows
            // [three-piles] A project's page: its Done pile is the archived chats, read once (Show › Archived reads
            // them on its own).
            if !doneRequested, !showArchived, store.view.pills == .projects, store.view.projectFilter.count == 1 {
                doneRequested = true
                Task { await store.loadArchived() }
            }
            // A chat's menu offers New Chat in its project: the listed bots' projects are read (once a minute at most).
            if !base.isEmpty { store.loadProjects() }
        } else {
            base = SessionList.visible(services.sessions)
        }
        owners = Dictionary(services.bots.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        refreshChrome()                         // [sessions-m9] chips, strip, the button
        // [sessions-m9] Projects that arrive while the Filter menu is open appear in it without reopening it.
        if let store {
            let projects = store.projectEntries(order: chipBots.map(\.id), bot: store.botFilter)
            projectLabelsByKey = Dictionary(projects.map { ($0.key, $0.label) }, uniquingKeysWith: { first, _ in first })
            if projects != menuProjects {
                menuProjects = projects
                redrawOpenMenu()
            }
        }
        let isOpenClaw = services.account?.isOpenClaw == true
        let sessions: [SessionSummary]
        var projectHits: [String] = []
        matchingProjects.removeAll(keepingCapacity: true)
        if searching {
            let scope = searchScope()
            let includeArchived = searchesAllChats || scope.showsArchived
            let pool = includeArchived && !showArchived ? base + (store?.archivedSessions ?? []) : base
            sessions = searchResults(in: pool.filter { seen.insert(Self.key($0)).inserted }, scope: scope)
            groups = sessions.isEmpty ? [] : [SessionGroup(id: "results", title: "", sessions: sessions)]
            // Match the project itself independently of chat titles, including saved, empty folders.
            if !isOpenClaw, let store, store.effectiveProjects.isEmpty, scope.projects.isEmpty,
               scope.chip == nil, scope.statuses.isEmpty {
                for entry in store.projectEntries(order: chipBots.map(\.id), bot: scope.bot)
                    where entry.key != SessionProjects.homeKey && entry.matches(query) {
                    let id = Self.projectMatchPrefix + entry.key
                    projectHits.append(id)
                    matchingProjects[id] = entry
                }
                if !projectHits.isEmpty { groups.insert(SessionGroup(id: "project-matches", title: "", sessions: []), at: 0) }
            }
        } else if let store {
            // [sessions-m9] One pipeline: pool, filter, pinned, sort, group (`SessionListPipeline`).
            // [manual-order] Group By Bot's headers name each bot as its rows do.
            let names = Dictionary(Set(base.map(\.profile)).map { ($0, owners[$0]?.name ?? Self.readableProfileName($0)) },
                                   uniquingKeysWith: { first, _ in first })
            // [sessions-layout] New for You keeps what it lifted until the page is left. Two panes keep the list on
            // screen beside the chat, so only the chat on show stays there once read.
            if paneKeepsSelection { store.keepNew.formIntersection(onShowKey.map { [$0] } ?? []) }
            store.holdNew()
            groups = store.listGroups(order: chipBots.map(\.id), botNames: names)
            sessions = groups.flatMap(\.sessions)
            // [openclaw-chats] The Mac's way into the sessions table: the list's last row (the iPhone's is in Filter).
            if isOpenClaw, DeviceWord.isMac, store.statusChip == nil, !sessions.isEmpty || groups.contains(where: \.collapsed),
               organizer != nil {
                groups.append(SessionGroup(id: Self.manageGroupId, title: "", sessions: []))
            }
        } else if isOpenClaw {
            let deduped = base.filter { seen.insert(Self.key($0)).inserted }
            let names = Dictionary(Set(deduped.map(\.profile)).map { ($0, owners[$0]?.name ?? Self.readableProfileName($0)) },
                                   uniquingKeysWith: { first, _ in first })
            groups = SessionListPipeline.groups(SessionListInput(live: deduped, botNames: names, openClaw: true))
            sessions = groups.flatMap(\.sessions)
        } else {
            sessions = base.filter { seen.insert(Self.key($0)).inserted }
            // Pinned first, in the store's order; then the date groups.
            let pinned = sessions.filter(\.pinned)
            groups = (pinned.isEmpty ? [] : [SessionGroup(id: "pinned", title: "Pinned", sessions: pinned)])
                + SessionGrouping.groups(sessions.filter { !$0.pinned })
        }
        // A split view needs to know when the list changes roles, even if both lists have rows.
        let directory = !searching && !isOpenClaw && projectLayout && !isProjectPage
            && (DeviceWord.isMac || store?.projectRowsOpenPages == true)
        let page = projectPageKey
        if isProjectDirectory != directory || lastProjectPage != page {
            isProjectDirectory = directory
            lastProjectPage = page
            NotificationCenter.default.post(name: DetailPlaceholderViewController.listStateChanged, object: self)
        }
        if DeviceWord.isMac { syncMacRightBarItems() }
        syncProjectPageNavigationChrome()
        if headerModel.onPage != isProjectPage { headerModel.onPage = isProjectPage; view.setNeedsLayout() }
        // [sessions-m9] A section gains or loses its header: the layout is read again.
        let flags = groups.map { !searching && !$0.title.isEmpty }
        let openCards = groups.indices.map(isOpenCard)
        let structureChanged = flags != headerFlags || openCards != openCardFlags
        if structureChanged {
            headerFlags = flags
            openCardFlags = openCards
            collectionView.collectionViewLayout.invalidateLayout()
        }
        sessionsByID = Dictionary(sessions.map { (Self.key($0), $0) }, uniquingKeysWith: { first, _ in first })
        let fresh = !searching && (freshLayout || isOpenClaw)
        // [card-gutters] Group By Recent's narrower face column: every row is drawn again as the grouping flips.
        // [slim-rail] And Bot Faces off's slimmer one.
        let columnWas = ProjectCard.column
        ProjectCard.fresh = freshLayout || projectLayout || isOpenClaw      // [projects-switch] Group By Project's rows are Recent's
        ProjectCard.facesOff = isOpenClaw && chipBots.count <= 1 ? true : !(store?.view.botFaces ?? true)
        let columnFlipped = ProjectCard.column != columnWas
        let pinnedKeys = searching ? [] : Set(groups.first { $0.id == "pinned" }?.sessions.map(Self.key) ?? [])
        compactKeys = fresh ? [] : pinnedKeys
        freshPinnedKeys = fresh ? pinnedKeys : []
        freshKeys = []
        nestedKeys = []
        nestedLastKeys = []
        nestedProjectIDs = []
        pagePinnedKeys = []
        yesterdayKeys = []
        shortKeys = searching ? [] : Set(groups.first { $0.id == SessionListPipeline.newId }?.sessions.map(Self.key) ?? [])
        cardKeys = [:]
        var snapshot = NSDiffableDataSourceSnapshot<String, String>()
        var listed = Set<String>()
        // [sessions-fresh] Recent keeps its chats' own ids: a project's card draws its copies, so opening one leaves
        // Recent's rows as they are.
        let recentKeys = fresh ? Set(groups.filter { SessionListPipeline.isRecent($0.id) }.flatMap { $0.sessions.map(Self.key) }) : []
        // The title is part of the section's identity: at midnight "Today" becomes "Yesterday" for the same day.
        for group in groups {
            let section = Self.sectionId(group)
            snapshot.appendSections([section])
            // [project-cards] A project draws its chats in New for You as well: that second row has an id of its own.
            // [sessions-shape] A closed project's live chats are plain one-line rows under its row, not a card's.
            let card = !searching && SessionListPipeline.isCard(group.id) && !group.collapsed
            let recent = SessionListPipeline.isRecent(group.id) || SessionListPipeline.isTriage(group.id)
            let items = group.sessions.map { session -> String in
                let key = Self.key(session)
                guard recent || !recentKeys.contains(key), listed.insert(key).inserted else {
                    sessionsByID[Self.copyKey(key)] = session
                    return Self.copyKey(key)
                }
                return key
            }
            if card { for item in items { cardKeys[item] = group.title } }
            if !searching, group.id == SessionListPipeline.statePrefix + "pinned" { pagePinnedKeys.formUnion(items) }   // [page-pinned-no-pin]
            // [openclaw-chats] A group's open card draws its chats as a project's card does, not as Recent's rows.
            let openClawSide = isOpenClaw && !card && (SessionListPipeline.isOpenClawSideSection(group.id) || group.id.hasPrefix(SessionListPipeline.botPrefix))
            if !searching && ((fresh && recent) || openClawSide || group.id == SessionListPipeline.chipId || (projectLayout && !card)) { freshKeys.formUnion(items) }
            if !searching, group.id == "yesterday" || group.id == SessionListPipeline.recentId + "-yesterday" {
                yesterdayKeys.formUnion(items)
            }
            // [projects-tidy] A closed project's live chats nest directly under its row (curved tree branch on iOS, indented on Mac).
            if !searching, projectLayout, !card, SessionListPipeline.isProject(group.id), !items.isEmpty {
                nestedKeys.formUnion(items)
                if let last = items.last { nestedLastKeys.insert(last) }
                nestedProjectIDs.insert(group.id)
            }
            snapshot.appendItems(items, toSection: section)
            if group.id == "project-matches" { snapshot.appendItems(projectHits, toSection: section) }
            if group.id == SessionListPipeline.otherAppsId { snapshot.appendItems([Self.otherAppsKey], toSection: section) }
            if group.id == SessionListPipeline.pageId { snapshot.appendItems([Self.pageKey], toSection: section) }
            if group.id == Self.manageGroupId { snapshot.appendItems([Self.manageKey], toSection: section) }
            if !group.collapsed, group.more > 0 || group.expanded {
                snapshot.appendItems([Self.moreKey(group.id)], toSection: section)
            }
            if card, !group.collapsed, organizer != nil { snapshot.appendItems([Self.newKey(group.id)], toSection: section) }
        }
        // [project-pills] The project page's header redraws when what it says changes.
        if let page = groups.first(where: { $0.id == SessionListPipeline.pageId }) {
            let usual = page.pageKey.map { key in
                (organizer?.projectDefaultBot(key: key) ?? "?") + (organizer?.projectBotChoices(key: key).map(\.name).joined(separator: ",") ?? "")
            } ?? ""
            let prSign = page.pageKey.map { key in
                let counts = projectPRCounts(key)
                let pipe = projectPipelineCounts(key)
                let health = projectCodingHealth(key).map { "\($0.message)|\($0.actionTitle ?? "")" } ?? ""
                return "\(store?.isCodingProject(key) ?? false):\(store?.prManageAvailable ?? false):\(store?.projectPRFilter?.key == key ? store?.projectPRFilter?.state.rawValue ?? "" : ""):\(store?.projectPipelineFilter?.key == key ? store?.projectPipelineFilter?.bucket.rawValue ?? "" : ""):" +
                    [SessionPRStatus.State.none, .draft, .open, .merged, .closed, .unknown].map { "\(counts[$0, default: 0])" }.joined(separator: ",") + ":" +
                    CodingPipelineBucket.allCases.map { "\(pipe[$0, default: 0])" }.joined(separator: ",") + ":\(health)"
            } ?? ""
            let favorite = page.pageKey.map { store?.favoriteProjects.contains($0) == true } ?? false
            let sign = [String(headerModel.projects.hashValue), String(favorite), String(page.verifiedEmpty), pickedBot ?? "", page.pageKey ?? "", page.latestTitle ?? "", page.branch ?? "", page.profiles.joined(separator: ","), usual,
                        "\(page.needs)|\(page.ready)|\(page.busy)|\(page.total)|\(Theme.isDesktop)|\(store?.statusChip?.rawValue ?? "")", prSign,
                        "\(page.pageKey.map { store?.isProjectPinsLocal($0) ?? false } ?? false)",
                        page.pageKey.map { store?.projectSort($0).rawValue ?? "" } ?? "",                          // [project-pins]
                        page.pageKey.map { projectSettingsSign($0) } ?? "",                                         // [project-settings]
                        page.pageKey.flatMap { store?.prRepo(forProject: $0)?.path } ?? ""].joined(separator: "|") // [project-header-repo]
            if sign != pageSign, snapshot.itemIdentifiers.contains(Self.pageKey) { snapshot.reconfigureItems([Self.pageKey]) }
            pageSign = sign
        }
        // The Other Apps row redraws when its platforms, count or time change.
        if let apps = groups.first(where: { $0.id == SessionListPipeline.otherAppsId }) {
            let sign = apps.platforms.joined(separator: ",") + "|\(apps.total)|" + ListTime.string(apps.newest) + "|\(apps.waiting)|\(Theme.isDesktop)"
            if sign != otherAppsSign, snapshot.itemIdentifiers.contains(Self.otherAppsKey) { snapshot.reconfigureItems([Self.otherAppsKey]) }
            otherAppsSign = sign
        }
        let coding = codingProjectPage
        let branchRows = branchRowsPage   // [project-branch-rows]
        let showOwnerInline = store?.botFilter == nil && (!isOpenClaw || chipBots.count > 1)
        var next: [String: Int] = [:]
        for (id, match) in matchingProjects {
            var hasher = Hasher()
            hasher.combine(match)
            hasher.combine(store?.projectLook(match.key))
            hasher.combine(store?.archivedProjects.contains(match.key))
            hasher.combine(Theme.shared.generation)
            next[id] = hasher.finalize()
        }
        for id in snapshot.itemIdentifiers {
            guard let session = sessionsByID[id] else { continue }
            var hasher = Hasher()
            hasher.combine(session)
            if searching { hasher.combine(query); hasher.combine(rawSnippets[SessionStore.writeKey(id: session.id, profile: session.profile)]) }
            hasher.combine(ListTime.string(session.lastActive))
            let owner = owner(of: session)
            hasher.combine(owner.name)
            hasher.combine(owner.head)
            hasher.combine(busy.contains(Self.realKey(id)))
            hasher.combine(cardKeys[id])                                    // [project-cards] in a card, and whose
            hasher.combine(rowDetail)             // [sessions-m9]
            hasher.combine(coding)
            hasher.combine(branchRows)
            hasher.combine(BotMuteCenter.shared.isMuted(session.profile))   // UX study #248
            hasher.combine(compactKeys.contains(id))                        // [sessions-layout] Pinned's one line
            hasher.combine(shortKeys.contains(id))                          // [sessions-layout] New for You's one line
            hasher.combine(freshKeys.contains(id))                          // [sessions-fresh] Fresh's rows
            hasher.combine(freshPinnedKeys.contains(id))
            hasher.combine(nestedKeys.contains(id))                         // [projects-tidy]
            hasher.combine(nestedLastKeys.contains(id))
            hasher.combine(pagePinnedKeys.contains(id))                     // [page-pinned-no-pin]
            hasher.combine(yesterdayKeys.contains(id))                      // [mac-pane] the hour under Yesterday
            hasher.combine(store?.view.botFaces)                            // [sessions-fresh] Show › Bot Faces
            hasher.combine(showOwnerInline)
            hasher.combine(isProjectPage)
            if !isProjectPage, let store {
                let pKey = SessionProjects.key(for: session, projectsByProfile: store.displayProjectsByProfile)
                hasher.combine(projectLabelsByKey[pKey])
            }
            next[id] = hasher.finalize()
        }
        // A Show More row turns into Show Less (or its count moves) under the same item.
        for group in groups where !group.collapsed && (group.more > 0 || group.expanded) {
            next[Self.moreKey(group.id)] = group.more
        }
        // [project-cards] New Chat redraws when the project's bots or the chip change.
        for group in groups where !group.collapsed && SessionListPipeline.isCard(group.id) {
            next[Self.newKey(group.id)] = newChatSign(group)
        }
        #if DEBUG
        recordPinGlyphs(snapshot.itemIdentifiers)
        #endif
        let changed = columnFlipped ? snapshot.itemIdentifiers
            : snapshot.itemIdentifiers.filter { id in signatures[id].map { $0 != next[id] } ?? false }
        if !changed.isEmpty { snapshot.reconfigureItems(changed) }
        if !searching {
            AppLog.trace("sessions", "list drawn: \(groups.count) sections, \(sessions.count) rows, \(changed.count) reconfigured")
        }
        signatures = next
        reloads += 1
        let motion = animated && view.window != nil && !HQMotion.reduced
        if motion, let id = unfoldGroup, let group = groups.first(where: { $0.id == id }) {
            unfold(group, to: snapshot)
        } else {
            // Avoid UIKit's compositional-layout overlap glitch when section headers/structure change alongside a diffable move.
            dataSource.apply(snapshot, animatingDifferences: motion && !structureChanged)
            refreshVisibleHeaders()
        }
        unfoldGroup = nil
        // A row starts or stops working: its neighbours' hairlines are asked again.
        let rings = Set(snapshot.itemIdentifiers.filter { id in
            sessionsByID[id].map { SessionRowView.showsArc($0, busy: busy.contains(Self.realKey(id))) } ?? false
        })
        if rings != ringedKeys {
            ringedKeys = rings
            // [perf] The Desktop Look hides every hairline anyway: nothing to ask again (a look change invalidates).
            if !Theme.isDesktop { collectionView.collectionViewLayout.invalidateLayout() }
        }
        if paneKeepsSelection, onShowKey != nil { markOnShow(onShowKey, keepsSelection: true) }   // [m9/ipad]
        #if DEBUG
        debugScrollToProject()
        debugToggleLoop()
        #endif
        // The Other Apps row holds no sessions of its own, but it is a row: nothing empty is drawn behind it. A closed
        // group draws no rows but its header is there: every group closed is not "No Chats Yet" (owner, 2026-10-29).
        let listEmpty = sessions.isEmpty && matchingProjects.isEmpty && !groups.contains {
            $0.id == SessionListPipeline.otherAppsId || ($0.id == SessionListPipeline.pageId && store?.statusChip != .working) || $0.collapsed
                || $0.id == Self.manageGroupId
        }
        if listEmpty {
            if searching {
                // A spinner while the gateway search runs; the magnifier only once it has answered.
                var empty = (searchTask != nil ? UIContentUnavailableConfiguration.loading() : .search()).hqScaled()   // [rest-hands 2026-11-17] it kept the system's small fonts at every UI Scale
                let words = SessionsSearchWords.empty(query: query, searching: searchTask != nil, failed: searchFailed)
                empty.text = words.text
                empty.secondaryText = words.secondary
                showEmptyState(empty)
            } else if loadEmptyState == .loading {
                // Nothing has been read yet (the archived chats, or a first launch with no cache): nothing is known to
                // be missing yet.
                var empty = UIContentUnavailableConfiguration.loading().hqScaled()
                empty.text = SessionsLoadWords.loading
                if slowClock.slow {
                    // UX study #206: the More pages' slow line and Try Again (MoreSkeleton).
                    empty.secondaryText = RosterStateCopy.slowPage
                    var button = UIButton.Configuration.hqPush()
                    button.title = RosterStateCopy.tryAgain
                    empty.button = button
                    empty.buttonProperties.primaryAction = UIAction { [weak self] _ in
                        self?.slowClock.restart()
                        self?.retryLoad()
                    }
                }
                showEmptyState(empty)
            } else if case .failed(let title, let reason) = loadEmptyState {
                // UX study 2026-10-19 #27: a failed read with nothing on hand says so, with Try Again, never "No Chats Yet".
                showEmptyState(PageStates.error(title: title, reason: reason) { [weak self] in self?.retryLoad() })
            } else if store?.statusChip == .done, headerModel.archiveSwitch {
                // [openclaw-chats] The iPhone's Archived side, empty: it says so, and how a chat gets there. The switch
                // is the way back, so no button.
                var empty = UIContentUnavailableConfiguration.empty().hqScaled()
                empty.image = UIImage(systemName: "archivebox")
                empty.text = "No Archived Chats"
                empty.secondaryText = "Chats you archive are kept here. Swipe a chat to the left to archive it."
                showEmptyState(empty)
            } else if let chip = store?.statusChip {
                var empty = UIContentUnavailableConfiguration.empty().hqScaled()
                switch chip {
                case .needsYou:
                    empty.image = UIImage(systemName: "checkmark.circle")
                    empty.text = "Nothing needs your input"
                case .working:
                    empty.image = UIImage(systemName: "checkmark.circle")
                    empty.text = "No chats are working"
                case .new:
                    empty.image = UIImage(systemName: "checkmark.circle")
                    empty.text = "All caught up"
                case .done:
                    empty.image = UIImage(systemName: "archivebox")
                    empty.text = "No completed chats"
                }
                var button = UIButton.Configuration.hqPush()
                button.title = "Show All Chats"
                empty.button = button
                empty.buttonProperties.primaryAction = UIAction { [weak self] _ in self?.pickStatus(nil) }
                showEmptyState(empty)
            } else if projectLayout, !isProjectPage, !isOpenClaw, !listFiltered, pickedBot == nil, let store, organizer != nil {
                var empty = UIContentUnavailableConfiguration.empty().hqScaled()
                empty.image = UIImage(systemName: "folder")
                empty.text = store.archivedProjects.isEmpty ? "No Projects Yet" : "No Active Projects"
                empty.secondaryText = store.archivedProjects.isEmpty
                    ? "Create a project to keep related chats and files together."
                    : "Search for an archived project by name or folder to restore it."
                if !store.readOnlyGateway {
                    var button = UIButton.Configuration.hqPush()
                    button.title = "New Project"
                    empty.button = button
                    empty.buttonProperties.primaryAction = UIAction { [weak self] _ in
                        self?.organizer?.createAndOpenProject(profile: self?.pickedBot)
                    }
                }
                showEmptyState(empty)
            } else if let state = filterStateNow(), SessionFilterWords.filtersActive(state) {
                // [sessions-m9] The filters (or a chip) leave nothing (§6.3). A chip alone names its bot and offers New
                // Chat with it (no filter was set).
                let chipOnly = SessionFilterWords.filterCount(state) == 0 ? state.botFilter : nil
                let botName = chipOnly.map { owners[$0]?.name ?? Self.readableProfileName($0) }
                let compose: (() -> Void)? = organizer == nil ? nil : { [weak self] in
                    self?.organizer?.compose(profile: self?.pickedBot, asksProject: true)
                }
                showEmptyState(UIHostingConfiguration {
                    SessionsNoMatchView(bot: botName, compose: compose) { [weak self] in self?.perform(.clear, nil) }
                }.hqMargins())
            } else {
                // UX study 2026-10-19 #30, #31: plain words, and the compose button's own action right here.
                var empty = UIContentUnavailableConfiguration.empty().hqScaled()
                empty.image = UIImage(systemName: "bubble.left.and.bubble.right")
                empty.text = "No Chats Yet"
                // [mac] Mac polish #129: the Mac has a sidebar, not a Bots tab.
                empty.secondaryText = "New chats you start with the compose button appear here. "
                    + (DeviceWord.isMac ? "Each bot’s main chat is in the sidebar under Bots." : "Each bot’s main chat stays on the Bots tab.")
                if organizer != nil {
                    var button = UIButton.Configuration.hqPush()
                    button.title = "New Chat"
                    empty.button = button
                    empty.buttonProperties.primaryAction = UIAction { [weak self] _ in
                        self?.organizer?.compose(profile: self?.pickedBot, asksProject: true)
                    }
                }
                showEmptyState(empty)
            }
        } else {
            showEmptyState(nil)
            schedulePeek()
        }
        slowClock.update(loading: listEmpty && !searching && loadEmptyState == .loading)   // UX study #206
        scheduleRollover()
    }

    /// What an empty list shows: Loading or "Couldn’t Load Chats" while nothing is on hand, else its usual words. With
    /// Show › Archived on, the archived read speaks once the main one has nothing to say.
    private var loadEmptyState: SessionsEmptyState {
        guard let store else { return .usual }
        let main = SessionsEmptyState.choose(store.loadState, holdsRows: store.holdsRows, archived: false, retrying: retryingLoad)
        // [openclaw-chats] The archived side reads the archived chats too: Loading until that read answers.
        let archivedSide = services.account?.isOpenClaw == true && store.statusChip == .done
        guard showArchived || archivedSide, main == .usual else { return main }
        return .choose(store.archivedLoadState, holdsRows: !store.archivedRows.isEmpty, archived: true, retrying: retryingLoad)
    }

    /// Try Again under "Couldn’t Load Chats": Loading until the read answers, then whatever it brought.
    private func retryLoad() {
        guard let store, !retryingLoad else { return }
        retryingLoad = true
        reload(animated: false)
        let archived = showArchived
        Task { [weak self] in
            await store.refresh()
            if archived { await store.loadArchived() }
            guard let self else { return }
            self.retryingLoad = false
            self.setNeedsReload(animated: false)
        }
    }

    /// The groups change at 4 AM: reload then (a timer that fired late after a suspension still fires on resume).
    private func scheduleRollover() {
        guard !groups.isEmpty, let next = SessionGrouping.nextRollover(after: Date()) else {
            rolloverTimer?.invalidate()
            rolloverTimer = nil
            rolloverFireDate = nil
            return
        }
        let target = next.addingTimeInterval(1)
        if rolloverTimer != nil, rolloverFireDate == target { return }
        rolloverTimer?.invalidate()
        let timer = Timer(fire: target, interval: 0, repeats: false) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.rolloverFireDate = nil
                self?.setNeedsReload(animated: false)
            }
        }
        timer.tolerance = 60
        RunLoop.main.add(timer, forMode: .common)
        rolloverTimer = timer
        rolloverFireDate = target
    }

    private func pulledToRefresh() {
        let archived = (showArchived || isProjectPage) && store != nil
        let generation = pull.start(includingArchived: archived)
        if archived, let store {
            Task { [weak self] in
                let failed = await store.loadArchived()
                self?.finishPull(generation)
                // UX study #205: a failed read that kept the archived rows says so, as the main list's pull does.
                guard let self, failed, self.pull.generation == generation, self.showArchived else { return }
                self.notices.show("Couldn’t refresh. Showing what was saved.")
            }
        }
        if let store {
            Task { [weak self] in
                await store.refresh()
                self?.finishPull(generation)
                // The list stays as saved; without a word the pull looked like it worked.
                guard let self, self.pull.generation == generation,
                      case .failed = store.loadState, store.holdsRows else { return }
                self.notices.show("Couldn’t refresh. Showing what was saved.")
            }
        } else {
            services.refreshSessions()
        }
        // Never spin forever if the list doesn't answer.
        DispatchQueue.main.asyncAfter(deadline: .now() + 8) { [weak self] in
            guard let self, self.pull.generation == generation else { return }
            self.finishPull(generation, timedOut: true)
        }
    }

    private func finishPull(_ generation: Int, timedOut: Bool = false) {
        if pull.finish(generation, dragging: collectionView.isDragging, timedOut: timedOut) { endRefreshing() }
    }

    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate decelerate: Bool) {
        if scrollView === collectionView, pull.release() { endRefreshing() }
    }

    private func endRefreshing() {
        if collectionView.refreshControl?.isRefreshing == true { collectionView.refreshControl?.endRefreshing() }
    }

    // MARK: [m9/ipad] Two panes (App/Root/PaneRouter.swift)

    /// Two panes: the row of the chat on show stays marked while the list shows.
    private var paneKeepsSelection = false
    /// The chat the right pane shows (kept so the mark comes back after the list reloads).
    private var onShowKey: String?

    /// Marks the row of the chat the right pane shows (`key`: profile + stored id); nil clears it.
    func markOnShow(_ key: String?, keepsSelection: Bool) {
        paneKeepsSelection = keepsSelection
        onShowKey = keepsSelection ? key : nil
        guard isViewLoaded, dataSource != nil else { return }
        // [project-cards] The chat's own row, else its second row in its project (New for You closed).
        let path = key.flatMap { dataSource.indexPath(for: $0) ?? dataSource.indexPath(for: Self.copyKey($0)) }
        for selected in collectionView.indexPathsForSelectedItems ?? [] where selected != path {
            collectionView.deselectItem(at: selected, animated: false)
        }
        if let path { collectionView.selectItem(at: path, animated: false, scrollPosition: []) }
    }

    /// The rows as the list shows them now, top to bottom (Next / Previous Chat walk this order).
    var paneOrder: [String] {
        guard isViewLoaded, dataSource != nil else { return [] }
        return dataSource.snapshot().itemIdentifiers.filter { sessionsByID[$0] != nil && !Self.isCopy($0) && !busy.contains($0) }
    }

    /// [spring-drop] The chat's row under a file drag (`point` in the list), with what opening it does.
    private func fileDropTarget(at point: CGPoint) -> SessionFileDrop.Target? {
        guard let path = collectionView.indexPathForItem(at: point), let item = dataSource.itemIdentifier(for: path),
              let cell = collectionView.cellForItem(at: path) else { return nil }
        let key = Self.realKey(item)
        guard let session = sessionsByID[key], !busy.contains(key) else { return nil }
        return SessionFileDrop.Target(key: item, view: cell, rect: cell.bounds.insetBy(dx: dp(6), dy: dp(2)), cornerRadius: dp(14),
                                      chat: .session(profile: session.profile, id: session.id),
                                      open: { [weak self] in self?.open(key) })
    }

    /// `key`: the row's item key (`Self.key(_:)`, profile + stored id).
    func open(_ key: String) {
        guard let session = sessionsByID[key], !busy.contains(key) else { return }
        if paneKeepsSelection, onShowKey == key { return }   // [m9/ipad] already on show beside the list
        openChat(session)
    }

    /// Pushes a session's chat (a row, or the chat a branch made).
    /// `fresh`: a chat just started with Compose or Command-N. In the phone layout it always sits directly on the
    /// list, whatever was open when the key was pressed.
    func openChat(_ session: SessionSummary, fresh: Bool = false) {
        openChat(model: services.chat(for: session), fresh: fresh)
    }

    /// Pushes the chat screen for `model` (a listed chat's, or a new chat's that makes its session as it opens).
    func openChat(model: any ChatSessionModel, fresh: Bool = false) {
        ChatViewController.dropHeldPush()   // [mac-feel] the Mac opens the newest pick; a chat still held gives way
        guard let navigation = navigationController, !opening else { return }
        Haptics.play(.soft)
        bringListToFront(navigation, always: fresh)
        let chat = makeChat(model)
        chat.hidesBottomBarWhenPushed = true
        chat.navigationItem.largeTitleDisplayMode = .never
        (chat as? ChatViewController)?.focusesOnAppear = fresh
        opening = true
        // A push whose completion never fires must not leave every later open ignored.
        let token = UUID()
        openingToken = token
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
            if self?.openingToken == token { self?.opening = false }
        }
        ChatViewController.push(chat, on: navigation) { [weak self] in
            if self?.openingToken == token { self?.opening = false }
        }
    }

    private var openingToken = UUID()

    /// [m9/ipad] Phone layout: a chat opened while another tab is on screen (Command-N from Bots, Jobs, …) would be
    /// pushed on this hidden stack and never seen. Sessions comes to the front first, at its list, so the chat
    /// arrives where the Compose button would have put it and one Back returns to Sessions. Two panes: the chat goes
    /// to the right pane whatever tab the left shows, so nothing moves.
    ///
    /// `always`: a chat just started (Compose, Command-N) goes over the list even when Sessions is already the tab
    /// on show with a chat open: each Command-N used to stack one more chat, and Back landed on the previous new
    /// chat instead of on Sessions (stress round 2).
    private func bringListToFront(_ navigation: UINavigationController, always: Bool = false) {
        guard let tabs = navigation.tabBarController, always || tabs.selectedViewController !== navigation,
              (tabs as? MainTabController)?.split?.isDouble != true else { return }
        if navigation.viewControllers.count > 1 { navigation.popToRootViewController(animated: false) }
        if tabs.selectedViewController !== navigation { tabs.selectedViewController = navigation }
    }

    /// A chat push is waiting for its first rows: further taps wait too.
    private var opening = false

    #if DEBUG
    /// [page-pinned-no-pin] UI tests read which listed rows draw a pin glyph (`-HQDebugTextOut`, pin-glyphs.txt: one
    /// chat id per line, "none" when no row does), by the rule the row draws by.
    private func recordPinGlyphs(_ items: [String]) {
        let ids = items.compactMap { id -> String? in
            guard let session = sessionsByID[id] else { return nil }
            let fresh: SessionRowView.Fresh? = freshPinnedKeys.contains(id) ? .pinned : freshKeys.contains(id) ? .recent : nil
            let draws = SessionRowView.drawsPin(pinned: session.pinned || session.projectPinned, compact: compactKeys.contains(id),
                                                fresh: fresh, pinnedPile: pagePinnedKeys.contains(id))
            return draws ? session.id : nil
        }
        let text = ids.isEmpty ? "none" : Set(ids).sorted().joined(separator: "\n")
        guard text != lastPinGlyphs else { return }
        lastPinGlyphs = text
        DebugHooks.recordText(text, as: "pin-glyphs.txt")
    }
    #endif

    /// A row's identity: its profile and stored id. A cloned profile's chat keeps the stored id of the original
    /// (profile twins, fix161 D18/D22), so the id alone would drop the second row.
    static func key(_ session: SessionSummary) -> String { session.profile + "\u{1F}" + session.id }

    func collectionView(_ collectionView: UICollectionView, willDisplay cell: UICollectionViewCell, forItemAt indexPath: IndexPath) {
        guard let store, !searching else { return }
        let keys = (collectionView.indexPathsForVisibleItems + [indexPath]).compactMap { path -> String? in
            guard let key = dataSource.itemIdentifier(for: path), let row = sessionsByID[key] else { return nil }
            return SessionStore.writeKey(id: row.id, profile: row.profile)
        }
        store.prioritizeLatest(Set(keys))
    }

    func collectionView(_ collectionView: UICollectionView, didSelectItemAt indexPath: IndexPath) {
        guard let id = dataSource.itemIdentifier(for: indexPath) else { return }
        if let entry = matchingProjects[id], let state = filterStateNow() {
            collectionView.deselectItem(at: indexPath, animated: false)
            searchReturn = (query, searchesAllChats, state, store?.statusChip, collectionView.contentOffset.y)
            let controller = barCapsule?.searchController
            barCapsule?.clearSearch()
            if let controller { updateSearchResults(for: controller) }
            var page = state
            page.prefs.groupBy = .project
            if SessionListPipeline.isFlat(page.prefs) { page.prefs.sortBy = .updated }
            page.prefs.projectFilter = [entry.key]
            if searchReturn?.global == true {
                page.botFilter = nil
                page.prefs.statusFilter = []
                page.prefs.showArchived = false
                store?.statusChip = nil
            }
            projectPageReturn = nil
            directoryOffset = nil
            slide(.intoProject, resetTop: true) { self.apply(page, animated: false) }
            return
        }
        if id == Self.otherAppsKey {
            openOtherApps()
            return
        }
        if id == Self.pageKey { collectionView.deselectItem(at: indexPath, animated: false); return }   // [project-pills]
        if id == Self.manageKey {
            collectionView.deselectItem(at: indexPath, animated: false)
            organizer?.openOpenClawManageSessions()
            return
        }
        if let group = Self.groupId(moreKey: id) {
            collectionView.deselectItem(at: indexPath, animated: false)
            toggleShowMore(group)
            return
        }
        guard Self.groupId(newKey: id) == nil else { return }    // [project-cards] its own menu answers the tap
        open(Self.realKey(id))
    }

    /// [project-cards] New Chat is not a row to select: its menu takes the tap.
    func collectionView(_ collectionView: UICollectionView, shouldHighlightItemAt indexPath: IndexPath) -> Bool {
        dataSource.itemIdentifier(for: indexPath).map { Self.groupId(newKey: $0) == nil && $0 != Self.pageKey } ?? true
    }

    func collectionView(_ collectionView: UICollectionView, shouldSelectItemAt indexPath: IndexPath) -> Bool {
        dataSource.itemIdentifier(for: indexPath).map { Self.groupId(newKey: $0) == nil && $0 != Self.pageKey } ?? true
    }

    /// [page-count-chips] Each count chip on a project's page filters strictly and independently (`Needs You`, `New`, `Working`).
    func pickPageCount(_ count: String) {
        let chip: SessionStatusChip = switch count {
        case "needs": .needsYou
        case "working": .working
        default: .new
        }
        if store?.statusChip != chip {
            if store?.projectPRFilter != nil { store?.projectPRFilter = nil }
            if store?.projectPipelineFilter != nil { store?.projectPipelineFilter = nil }
        }
        pickStatus(store?.statusChip == chip ? nil : chip)
    }

    /// Jumps directly into a session by its `profile + "\u{1F}" + id` key (used by Option 2A live digest taps even when collapsed).
    func openSessionByKey(_ key: String) {
        if let loaded = sessionsByID[key] {
            openChat(loaded)
            return
        }
        if let found = store?.sessions.first(where: { Self.key($0) == key }) ?? store?.archivedSessions.first(where: { Self.key($0) == key }) {
            openChat(found)
        }
    }

    /// Option 1A Mac Sidebar 1-click navigation: switches directly to `All Chats` (`key == nil`) or a specific project page.
    func openProjectFromSidebar(_ key: String?) {
        guard var state = filterStateNow() else { return }
        directoryOffset = nil
        projectPageReturn = nil
        searchReturn = nil
        Haptics.play(.selection)
        store?.projectPRFilter = nil
        store?.projectPipelineFilter = nil
        store?.statusChip = nil
        if let key {
            if state.prefs.pills != .projects {
                groupBeforeProjects = state.prefs.groupBy
                SessionFilterApply.apply(.group(.project), to: &state, homeBot: homeBot)
            }
            state.prefs.projectFilter = [key]
        } else {
            state.prefs.projectFilter = []
            if state.prefs.pills == .projects {
                let group: SessionGroupBy = groupBeforeProjects == .project ? .date : groupBeforeProjects
                SessionFilterApply.apply(.group(group), to: &state, homeBot: homeBot)
            }
        }
        apply(state, animated: false)
        collectionView?.setContentOffset(CGPoint(x: 0, y: -(collectionView?.adjustedContentInset.top ?? 0)), animated: false)
        onDataChange?()
    }

    // MARK: Keyboard queue stepping (⌥↓ / ⌥↑)

    override var keyCommands: [UIKeyCommand]? {
        let next = UIKeyCommand(title: "Next Chat in Queue", action: #selector(stepQueueNext), input: UIKeyCommand.inputDownArrow, modifierFlags: [.alternate])
        next.wantsPriorityOverSystemBehavior = true
        let prev = UIKeyCommand(title: "Previous Chat in Queue", action: #selector(stepQueuePrevious), input: UIKeyCommand.inputUpArrow, modifierFlags: [.alternate])
        prev.wantsPriorityOverSystemBehavior = true
        return [next, prev]
    }

    @objc private func stepQueueNext() { stepQueue(delta: 1) }
    @objc private func stepQueuePrevious() { stepQueue(delta: -1) }

    private func stepQueue(delta: Int) {
        let order = paneOrder
        guard !order.isEmpty else { return }
        if let current = onShowKey, let idx = order.firstIndex(of: current) {
            let nextIdx = max(0, min(order.count - 1, idx + delta))
            if nextIdx != idx { open(order[nextIdx]) }
        } else {
            open(delta > 0 ? order[0] : order[order.count - 1])
        }
    }

    func collectionView(_ collectionView: UICollectionView, contextMenuConfigurationForItemsAt indexPaths: [IndexPath],
                        point: CGPoint) -> UIContextMenuConfiguration? {
        guard let indexPath = indexPaths.first, let item = dataSource.itemIdentifier(for: indexPath),
              Self.groupId(moreKey: item) == nil, Self.groupId(newKey: item) == nil else { return nil }
        let id = Self.realKey(item)
        if let organizer, let session = sessionsByID[item] {
            return busy.contains(id) ? nil : organizer.contextMenu(for: session, key: id, row: item)
        }
        return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
            UIMenu(children: [UIAction(title: "Open Chat", image: UIImage(systemName: "bubble.left")) { _ in self?.open(id) }])
        }
    }
}

// MARK: - Row actions, search, filter, peek

extension SessionsViewController {
    /// A row's chat, on the list or on the Other Apps page (whose rows the list folds into one).
    func session(forKey key: String) -> SessionSummary? { sessionsByID[key] ?? otherAppsPage?.session(forKey: key) }

    func cell(forKey key: String) -> UIView? {
        if let page = otherAppsPage, page.view.window != nil, let cell = page.cell(forKey: key) { return cell }
        guard let indexPath = dataSource.indexPath(for: key) ?? dataSource.indexPath(for: Self.copyKey(key)) else { return nil }
        return collectionView.cellForItem(at: indexPath)
    }

    /// Delete on its way: the row dims with a spinner (and takes no taps or swipes) until the gateway answers.
    func setBusy(_ key: String, _ on: Bool) {
        if on { busy.insert(key) } else { busy.remove(key) }
        reload(animated: true)
        otherAppsPage?.setNeedsReload()
    }

    // MARK: Search

    private func searchScope(respectingChoice: Bool = true) -> SessionSearchScope {
        guard !(respectingChoice && searchesAllChats), let store else { return SessionSearchScope() }
        let projects = store.effectiveProjects
        let projectPage = store.view.pills == .projects && projects.count == 1 && !SessionListPipeline.isFlat(store.view)
        let pr = store.projectPRFilter.flatMap { projects == [$0.key] && store.isCodingProject($0.key) ? $0.state : nil }
        let bucket = store.projectPipelineFilter.flatMap { filter in
            projects == [filter.key] && store.isCodingProject(filter.key) ? filter : nil
        }
        return SessionSearchScope(bot: pickedBot, projects: projects, statuses: store.view.statusFilter,
                                  chip: store.statusChip, onProjectPage: projectPage, keepNew: store.keepNew, pullRequest: pr,
                                  pipelineBucket: bucket?.bucket, autoDone: projectPage ? projects.first.flatMap { store.projectAutoDoneRules[$0] } : nil,
                                  projectPins: projectPage ? projects.first.flatMap { store.projectPinKeys[$0] } ?? [] : [],
                                  showsArchived: projectPage || (showArchived && store.statusChip == nil),
                                  archivedProjects: showArchived ? [] : store.archivedProjects, keptProjects: store.keptProjects)
    }

    func updateSearchResults(for searchController: UISearchController) {
        let text = searchController.searchBar.text?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        barCapsule?.updateSearchState()
        guard text != query else { return }
        let wasSearching = searching
        query = text
        pendingSearch = nil
        searchHits = []
        rawSnippets = [:]
        snippetCache = [:]
        fallbackTitles = [:]
        searchDetails = [:]
        searchFailed = false
        searchTask?.cancel()
        searchTask = nil
        if !text.isEmpty, let store {
            // Global search covers archived (Done) chats too — ensure archived sessions are loaded on first search.
            if searchesAllChats, store.archivedLoadState == .idle {
                Task { [weak self] in
                    _ = await store.loadArchived()
                    self?.reload(animated: false)
                }
            }
            // Return consumes the same pending request as the typing timer, never a second read.
            pendingSearch = { [weak self] in self?.startFullTextSearch() }
            searchTask = Task { [weak self] in
                do { try await Task.sleep(for: .milliseconds(180)) } catch { return }
                self?.pendingSearch?()
            }
        }
        if wasSearching != searching { collectionView.collectionViewLayout.invalidateLayout() }
        reload(animated: false)
    }

    private func startFullTextSearch() {
        guard pendingSearch != nil, searching, let store else { return }
        pendingSearch = nil
        searchTask?.cancel()
        let text = query
        let scope = searchScope()
        let profiles = scope.bot.map { [$0] } ?? Array(Set(services.bots.map(\.id) + store.sessions.map(\.profile)))
        let known: Set<String>? = scope.isScoped ? Set((store.liveRows + store.archivedSessions).map {
            SessionStore.writeKey(id: $0.id, profile: $0.profile)
        }) : nil
        let accountID = services.account?.id
        searchTask = Task { [weak self] in
            let receive: @MainActor (SessionStore.SearchBatch) -> Void = { [weak self] batch in
                guard !Task.isCancelled, let self, self.query == text, self.store === store,
                      self.services.account?.id == accountID else { return }
                self.searchHits = batch.hits
                self.searchDetails = batch.details
                self.searchFailed = batch.failed
                self.reload(animated: false)
            }
            let final = await store.progressiveSearch(text, profiles: profiles, known: known, publish: receive)
            guard !Task.isCancelled else { return }
            self?.searchTask = nil
            receive(final)
        }
    }

    /// [sessions-m9] The chip changed under a typed query: the gateway is asked again, for that bot.
    private func rerunSearch() {
        guard let controller = navigationItem.searchController, searching else { return }
        query = ""
        updateSearchResults(for: controller)
    }

    /// Fills the search field and searches, as typing would (tests, the debug hooks).
    func search(_ text: String) {
        barCapsule?.openSearch()
        guard let controller = navigationItem.searchController else { return }
        controller.isActive = true
        controller.searchBar.text = text
        updateSearchResults(for: controller)
    }

    /// The loaded rows that match (with the gateway's snippet when it found them too), then its other hits.
    private func searchResults(in listed: [SessionSummary], scope: SessionSearchScope) -> [SessionSummary] {
        rawSnippets = Dictionary(searchHits.map { (SessionStore.writeKey(id: $0.sessionId, profile: $0.profile), $0.snippet) },
                                 uniquingKeysWith: { first, _ in first })
        var known = Dictionary(((store?.sessions ?? []) + (store?.archivedSessions ?? []) + listed).map { (SessionStore.writeKey(id: $0.id, profile: $0.profile), $0) },
                               uniquingKeysWith: { first, _ in first })
        known.merge(searchDetails) { current, _ in current }
        let projects = store?.displayProjectsByProfile ?? [:]
        func included(_ session: SessionSummary) -> Bool {
            !scope.isScoped || scope.matches(session, projectsByProfile: projects)
        }
        let local = listed.filter { session in
            guard included(session) else { return false }
            let row = store?.storedRow(session)
            return SessionSearch.matches(session, query: query, cwd: row?.cwd, lineageRoot: row?.lineageRootId)
        }
        let server = searchHits.compactMap { hit -> SessionSummary? in
            if let loaded = known[SessionStore.writeKey(id: hit.sessionId, profile: hit.profile)] {
                return included(loaded) ? loaded : nil
            }
            guard !scope.isScoped else { return nil }
            let name = SessionSearch.resultName(title: hit.title, firstMessage: hit.firstMessage, source: hit.source) ?? {
                if let cached = fallbackTitles[hit.snippet] { return cached }
                let cleaned = SessionSearch.cleanSnippet(hit.snippet.replacingOccurrences(of: ">>>", with: "").replacingOccurrences(of: "<<<", with: ""))
                let title = cleaned.isEmpty ? "Untitled Chat" : cleaned
                fallbackTitles[hit.snippet] = title
                return title
            }()
            let when = (hit.lastActive ?? hit.started).map { Date(timeIntervalSince1970: $0) }
            let made = SessionSummary(id: hit.sessionId, profile: hit.profile, title: name,
                                      preview: nil, lastActive: when, source: hit.source, unread: false, isRunning: false)
            return made
        }
        return SessionSearch.order(local: local, server: server, id: Self.key)
    }

    private func withSearchSnippet(_ session: SessionSummary) -> SessionSummary {
        guard searching, let raw = rawSnippets[SessionStore.writeKey(id: session.id, profile: session.profile)] else { return session }
        let snippet = snippetCache[raw] ?? SessionSearch.matchSnippet(raw, query: query)
        snippetCache[raw] = snippet
        let shown = SessionSearch.plain(snippet)
        let line = SessionRowWords.detailText(session, detail: rowDetail)?.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !shown.isEmpty, shown != session.title, shown != line else { return session }
        var copy = session
        copy.searchSnippet = snippet
        return copy
    }

    // MARK: Filter and Sort [sessions-m9] (docs/spec/3x-sessions.md §5, §6, §7)

    /// The chips' bots: Hermes first, then the Bots list's order; hidden bots left out. Fewer than two: no chips.
    var chipBots: [Bot] {
        let bots = services.bots.filter { !$0.hidden }
        return bots.filter { $0.id == "default" } + bots.filter { $0.id != "default" }
    }

    /// The chip's bot (nil: All).
    var pickedBot: String? { store?.botFilter }

    var rowDetail: Set<SessionRowDetail> { store?.view.shownDetail ?? [.preview, .time] }

    /// Group By Recent uses compact rows and caps Pinned until its footer is tapped.
    var freshLayout: Bool { store.map { SessionListPipeline.isFresh($0.view) } ?? false }

    /// [project-pills] Group By Project (the project pills and pages): every row is Recent's size (owner 2026-11-15, "I
    /// need all sessions sized like the way we have them sized in the Recent group by view").
    var projectLayout: Bool { store.map { $0.view.groupBy == .project && !SessionListPipeline.isFlat($0.view) } ?? false }

    /// [backdrop-cards] A project's section: its rows are cards of their own.
    func isProjectSection(_ section: Int) -> Bool {
        !searching && section >= 0 && section < groups.count && SessionListPipeline.isCard(groups[section].id)
    }

    func drawsHeader(_ section: Int) -> Bool {
        !searching && section < groups.count && !groups[section].title.isEmpty
    }

    /// Everything the menu, the button and the strip read, now.
    private func filterStateNow() -> SessionFilterState? {
        let bots = chipBots
        guard var state = store?.filterState(order: bots.map(\.id), botCount: bots.count) else { return nil }
        if services.account?.isOpenClaw == true {
            state.openClaw = true
            state.projects = []
            if state.prefs.groupBy == .project { state.prefs.groupBy = .date }
            // [openclaw-chats] The iPhone's way into the sessions table (the Mac has the list's last row).
            state.manageSessions = !DeviceWord.isMac && organizer != nil
        }
        return state
    }

    /// The bot All Bots ✓ picks when it is turned off: the account's own ("Hermes"), else the first.
    private var homeBot: String {
        let bots = chipBots
        return bots.first { $0.id == "default" }?.id ?? bots.first?.id ?? "default"
    }

    /// The three groups of §5.1, read when the menu opens. The end row (Clear Filters or Mark All as Read) is chosen
    /// here and is not swapped while the menu stays open.
    private func filterMenu() -> [UIMenuElement] {
        guard let store, let state = filterStateNow() else { return [] }
        menuEnd = SessionFilterMenuModel.end(state)
        if !state.openClaw { store.loadProjects() }
        return filterElements(state)
    }

    private func filterElements(_ state: SessionFilterState) -> [UIMenuElement] {
        let elements = SessionFilterMenu.elements(SessionFilterMenuModel.nodes(state, end: menuEnd)) { [weak self] action, item in
            self?.perform(action, item)
        }
        // In Projects the filter menu owns bot selection. Replace the two-way All Bots
        // toggle in place, keeping both the individual choices and All Bots in the same menu.
        guard DeviceWord.isMac || headerModel.mobileProjects, !state.openClaw,
              state.prefs.pills == .projects, headerModel.bots.count > 1 else { return elements }
        return elements.map { section in
            guard let menu = section as? UIMenu, menu.identifier.rawValue == "sessions.filter.filters" else { return section }
            return menu.replacingChildren(menu.children.map { child in
                guard (child as? UIAction)?.identifier.rawValue == "sessions.filter.allbots" else { return child }
                let choices = headerModel.botMenuElements(dark: traitCollection.userInterfaceStyle == .dark,
                                                          scale: max(traitCollection.displayScale, 2))
                let bots = UIMenu(title: "Bot", image: UIImage(systemName: "person.2"),
                                  identifier: UIMenu.Identifier("sessions.filter.bot"), children: choices)
                bots.accessibilityIdentifier = "sessions.filter.bot"
                return bots
            })
        }
    }

    /// A pick in the menu, the strip's tap, a chip, or the empty state's button.
    func perform(_ action: SessionFilterAction, _ item: UIAction?) {
        guard var state = filterStateNow() else { return }
        switch action {
        case .newProject:
            Haptics.play(.selection)
            organizer?.newProjectFromFilter(profile: pickedBot)
            return
        case .reorderGroups:
            Haptics.play(.selection)
            openGroupOrder(bots: state.prefs.groupBy == .bot)
            return
        case .manageSessions:
            Haptics.play(.selection)
            organizer?.openOpenClawManageSessions()
            return
        case .readAll:
            // Ignored if a filter came on after the menu opened (`filter-apply.ts:77-78`): no tap, no buzz.
            guard !SessionFilterWords.filtersActive(state) else { return }
            Haptics.play(.selection)
            markAllRead()
            return
        default:
            Haptics.play(.selection)
        }
        SessionFilterApply.apply(action, to: &state, homeBot: homeBot)
        apply(state)
        // The tapped row's own check, at once (the redraw below says the rest).
        if let item, item.attributes.contains(.keepsMenuPresented) {
            switch action {
            case .detail(let value): item.state = state.prefs.shownDetail.contains(value) ? .on : .off
            case .status(let value): item.state = state.prefs.statusFilter.contains(value) ? .on : .off
            case .project(let key): item.state = state.prefs.projectFilter.contains(key) ? .on : .off
            case .allBots: item.state = state.botFilter == nil ? .on : .off
            case .runs: item.state = state.showBackgroundRuns ? .on : .off
            case .outside: item.state = state.showOutsideChats ? .on : .off
            case .snoozed: item.state = state.prefs.showSnoozed ? .on : .off
            case .archived: item.state = state.prefs.showArchived ? .on : .off
            case .botFaces: item.state = state.prefs.botFaces ? .on : .off
            case .projectChatsInRecent: item.state = state.prefs.projectChatsInRecent ? .on : .off
            case .showProjects: item.state = state.prefs.showProjects ? .on : .off
            default: break
            }
        }
    }

    /// New choices: kept by the store, the list redrawn, the button, strip and chips following, and the open menu
    /// (if any) re-said in place.
    private func apply(_ state: SessionFilterState, animated: Bool = true) {
        guard let store else { return }
        let previousSearchScope = searchScope()
        let regroup = store.view.groupBy != state.prefs.groupBy || store.view.openClawGrouping != state.prefs.openClawGrouping
        store.apply(state)
        if searching, searchScope() != previousSearchScope { rerunSearch() }
        if regroup, animated, view.window != nil, !HQMotion.reduced {
            // [macpass-lists] A new Group By puts every row in other sections: the list's own move animation slid the
            // old headers over the new rows for a moment (Pinned on Projects, App on a pinned chat). The list
            // cross-fades to its new grouping instead.
            UIView.transition(with: collectionView, duration: HQMotion.fade, options: [.transitionCrossDissolve, .allowUserInteraction]) {
                self.reload(animated: false)
            }
        } else {
            reload(animated: animated)
        }
        redrawOpenMenu()
        onDataChange?()
    }

    /// The menu on screen (the root, or the submenu the user is in) with its checks, subtitles and end row as they are
    /// now. Nothing while it is closed.
    private func redrawOpenMenu() {
        barCapsule?.updateFilterMenu { [weak self] current in
            guard let self, let state = self.filterStateNow() else { return current }
            let rebuilt = self.filterElements(state)
            if current.identifier == PageBarCapsule.filterMenuIdentifier { return current.replacingChildren(rebuilt) }
            return SessionFilterMenu.find(current.identifier, in: rebuilt) ?? current
        }
    }

    /// A chip: one bot's chats; the lit chip or All: every bot.
    func pickBot(_ profile: String?) {
        guard var state = filterStateNow(), state.botFilter != profile else { return }
        Haptics.play(.selection)
        state.botFilter = profile
        apply(state)
    }

    /// [sessions-fresh] The New or Working chip; nil turns it off. The bot chip stays.
    func pickStatus(_ chip: SessionStatusChip?) {
        guard let store, store.statusChip != chip else { return }
        Haptics.play(.selection)
        crossfade {
            store.setStatusChip(chip)
            if self.searching { self.rerunSearch() } else { self.reload(animated: false) }
        }
    }

    /// [openclaw-chats] The iPhone's Active | Archived switch on an OpenClaw gateway (where Chats | Projects sits on a
    /// Hermes one). Archived is the Done pill's list: the archived chats alone. The side already shown goes to its top.
    func pickArchivedSide(_ archived: Bool) {
        guard let store else { return }
        guard (store.statusChip == .done) != archived else {
            collectionView.setContentOffset(CGPoint(x: 0, y: -collectionView.adjustedContentInset.top), animated: !HQMotion.reduced)
            return
        }
        pickStatus(archived ? .done : nil)
    }

    /// [projects-switch] The rail's Bots | Projects switch: Projects is Group By Project; Bots goes back to the grouping
    /// the list had before (Recent the first time).
    /// [switch-sides] Owner 2026-11-22 (reverses [switch-toggles]): each side goes to its own view, and the side already
    /// shown is that view's home (`goHome`), as a tab bar's tab tapped again.
    func pickPills(_ pills: SessionPills) {
        guard var state = filterStateNow() else { return }
        guard state.prefs.pills != pills else { goHome(state); return }
        Haptics.play(.selection)
        if pills == .bots {
            store?.projectPRFilter = nil
            store?.projectPipelineFilter = nil
        }
        homePageBot = nil   // [bot-home] the bot is the Bots side's own again (`projectPageReturn`)
        if pills == .projects { groupBeforeProjects = state.prefs.groupBy }
        let group: SessionGroupBy = pills == .projects ? .project : (groupBeforeProjects == .project ? .date : groupBeforeProjects)
        SessionFilterApply.apply(.group(group), to: &state, homeBot: homeBot)
        // [project-page-return] Back from a project's page opened on the Bots side: the bot picked there again (while it
        // is still on the rail), and the list where it was.
        directoryOffset = nil
        searchReturn = nil
        let back = pills == .bots ? projectPageReturn : nil
        projectPageReturn = nil
        // [sessions-motion] Owner 2026-11-17 ("when you change the toggle … everything on the screen just abruptly
        // changes"): the list slides the way the switch goes (Bots is its left side, Projects its right); from a
        // project's page back to the Bots side it slides back out of the project.
        let fromPage = isProjectPage
        let motion: SessionsSlide = pills == .projects ? .toProjects : fromPage ? .outOfProject : .toBots
        guard let back else { slide(motion) { self.apply(state, animated: false) }; return }
        if let bot = back.bot, chipBots.contains(where: { $0.id == bot }) { state.botFilter = bot }
        func restore() { restoreListOffset(back.offset) }
        slide(motion) {
            self.apply(state, animated: false)
            restore()
        }
        // The rail's swap from the project pills to the bots' changes the header's height a pass later, which moves the
        // list's insets (and with them the place): the place is set again once that has settled.
        DispatchQueue.main.async { [weak self] in
            guard let self, self.filterStateNow()?.prefs.pills == .bots else { return }
            restore()
            AppLog.trace("sessions", "project page: back to \(back.offset), list at \(self.collectionView.contentOffset.y)")
        }
    }

    /// [project-pills] A project pill: that project's chats alone (Filter › Project with it alone); nil: every project.
    /// [project-opens-page] From the Bots side: the Projects side, with that project's page (as its pill opens it). The
    /// grouping the Bots side had is kept for the switch to go back to.
    func openProjectPage(_ key: String) {
        guard var state = filterStateNow() else { return }
        Haptics.play(.selection)
        if state.prefs.pills == .projects && !isProjectPage { directoryOffset = collectionView.contentOffset.y }
        if state.prefs.pills != .projects {
            groupBeforeProjects = state.prefs.groupBy
            // [project-page-return] What the switch's Bots side brings back. The page shows the whole project, every
            // bot's chats in it (owner: the project's own page is where to see all of it); the bot returns on the way back.
            let bot = state.botFilter
            projectPageReturn = (bot, collectionView.contentOffset.y)
            SessionFilterApply.apply(.group(.project), to: &state, homeBot: homeBot)
            // [bot-home] A tester 2026-11-19: Home under a bot's pill is that bot's own. A project is a folder every
            // bot can work in, so its page is the whole of it; Home is the chats in no project, so its page from a
            // bot's list keeps the bot (the page's line names it).
            if key == SessionProjects.homeKey, let bot {
                state.botFilter = bot
                homePageBot = bot
            }
        }
        store?.projectPRFilter = nil
        store?.projectPipelineFilter = nil
        state.prefs.projectFilter = [key]
        // [sessions-motion] Owner 2026-11-17: a project tapped in the list "should like transition to the project": its
        // page slides in from the right, one step deeper.
        slide(.intoProject, resetTop: true) {
            self.apply(state, animated: false)
        }
    }

    func pickProject(_ key: String?) {
        guard var state = filterStateNow() else { return }
        let picked: Set<String> = key.map { [$0] } ?? []
        guard state.prefs.projectFilter != picked else { return }
        Haptics.play(.selection)
        // [project-edge-swipe] Owner 2026-11-19 (voice memo: the swipe went "all the way back to the bots page"): the
        // way back to the Bots side belongs to the page it was opened with. Moved on within the Projects side (every
        // project, another project's pill) the swipe goes back there, not to the Bots side.
        projectPageReturn = nil
        store?.projectPRFilter = nil
        store?.projectPipelineFilter = nil
        state.prefs.projectFilter = picked
        // [bot-home] From a bot's Home to a project's page (or every project): the bot goes, or it would narrow them
        // with nothing on screen saying so.
        if let bot = homePageBot {
            homePageBot = nil
            if state.botFilter == bot { state.botFilter = nil }
        }
        // [sessions-ux] Into a project's page or back out the whole list changes, from its top, not rows flying
        // between sections under a list left scrolled where the tapped row was. [sessions-motion] Into a page it slides
        // in from the right, back out to the list it slides away to the right; one page to another slides the way the
        // pills go (owner 2026-11-22: the smooth move everywhere it is needed; it faded before).
        let wasPage = isProjectPage
        if !wasPage, key != nil { directoryOffset = collectionView.contentOffset.y }
        let restoreOffset = key == nil ? directoryOffset : nil
        if key == nil { directoryOffset = nil; searchReturn = nil }
        let motion: SessionsSlide?
        if let key {
            motion = wasPage ? Self.pageToPage(from: projectPageKey, to: key, pills: headerModel.shownProjects.map(\.key)) : .intoProject
        } else {
            motion = wasPage ? .outOfProject : nil
        }
        if let motion {
            slide(motion, resetTop: restoreOffset == nil) {
                self.apply(state, animated: false)
                if let restoreOffset { self.restoreListOffset(restoreOffset) }
            }
            if let restoreOffset {
                DispatchQueue.main.async { [weak self] in
                    guard let self, !self.isProjectPage && !self.searching else { return }
                    self.restoreListOffset(restoreOffset)
                }
            }
        } else {
            crossfade {
                self.apply(state, animated: false)
                self.collectionView.setContentOffset(CGPoint(x: 0, y: -self.collectionView.adjustedContentInset.top), animated: false)
            }
        }
    }

    #if DEBUG
    /// The project's pull request counts as the header has them, for a tour's log.
    func debugProjectPRWords(_ key: String) -> String {
        projectPRCounts(key).map { "\($0.key.rawValue)=\($0.value)" }.sorted().joined(separator: " ")
    }

    /// [mac-switch] Tours: the projects the list shows, by key, in its order.
    var debugProjectKeys: [String] {
        let pills = headerModel.projects.map(\.key).filter { $0 != SessionProjects.homeKey }
        return pills.isEmpty ? groups.compactMap { SessionListPipeline.projectKey($0.id) }.filter { $0 != SessionProjects.homeKey } : pills
    }
    #endif

    /// [sessions-motion] One project's page to another: on along the pills or back along them; nil (a fade) when
    /// either is not a pill.
    nonisolated static func pageToPage(from: String?, to: String, pills: [String]) -> SessionsSlide? {
        guard let from, from != to, let old = pills.firstIndex(of: from), let new = pills.firstIndex(of: to) else { return nil }
        return new > old ? .toNextProject : .toPreviousProject
    }

    /// A project's page is on show (the Projects side, one project picked).
    var isProjectPage: Bool { groups.contains { $0.id == SessionListPipeline.pageId } }
    /// [project-pins] The open project page's key (nil off a page).
    var projectPageKey: String? { groups.first { $0.id == SessionListPipeline.pageId }?.pageKey }
    #if DEBUG
    /// [mac-scope-menu] The Mac's bot / project menu as it would open now (the tour draws it).
    func debugScopeMenu(dark: Bool) -> [UIMenuElement] { headerModel.scopeMenuElements(dark: dark, scale: 2) }
    #endif

    private func restoreListOffset(_ y: CGFloat) {
        collectionView.layoutIfNeeded()
        let inset = collectionView.adjustedContentInset
        let most = max(-inset.top, collectionView.contentSize.height + inset.bottom - collectionView.bounds.height)
        collectionView.setContentOffset(CGPoint(x: 0, y: min(max(y, -inset.top), most)), animated: false)
    }

    private var projectBackTitle: String { searchReturn != nil ? "Results" : projectPageReturn != nil ? "Chats" : "Projects" }

    /// [project-edge-swipe] Back from a project's page, the way it was come into: opened from the Bots side, the Bots
    /// side again (its bot and place, `projectPageReturn`); opened on the Projects side, every project.
    func leaveProjectPage() {
        guard isProjectPage else { return }
        AppLog.note("sessions", "project page: back by swipe")
        if let back = searchReturn {
            searchReturn = nil
            store?.statusChip = back.chip
            var state = back.state
            // Preserve view choices made in the project, such as showing previews.
            if let prefs = store?.view { state.prefs.rowDetail = prefs.rowDetail }
            apply(state, animated: false)
            searchesAllChats = back.global
            refreshChrome()
            search(back.text)
            DispatchQueue.main.async { [weak self] in
                guard let self, self.query == back.text else { return }
                self.restoreListOffset(back.offset)
            }
        } else if projectPageReturn != nil { pickPills(.bots) } else { pickProject(nil) }
    }

    /// [project-edge-swipe] Owner 2026-11-17: "Swiping from the left edge when in a project should go back a page when
    /// there is a page to go back to." It goes back once the finger has come in a little way, or on a flick.
    @objc private func pageEdgeSwiped(_ swipe: UIScreenEdgePanGestureRecognizer) {
        let sign: CGFloat = swipe.edges == .right ? -1 : 1
        let travel = swipe.translation(in: view).x * sign
        switch swipe.state {
        case .began: pageEdgeSwipeSpent = false
        case .changed where !pageEdgeSwipeSpent && travel > 44,
             .ended where !pageEdgeSwipeSpent && travel > 16 && swipe.velocity(in: view).x * sign > 300:
            pageEdgeSwipeSpent = true
            leaveProjectPage()
        default: break
        }
    }

    /// VoiceOver's two-finger scrub leaves a project's page too.
    override func accessibilityPerformEscape() -> Bool {
        guard isProjectPage else { return super.accessibilityPerformEscape() }
        leaveProjectPage()
        return true
    }

    /// [sessions-motion] The list moving to another view, in one continuous move with nothing fading out first.
    /// Owner 2026-11-22 (screen recording of opening a project: "It feels jerky"): the old list faded away before the new one
    /// faded up, so for a few frames neither was there and the move read as two jumps with a dark gap between. Now both
    /// views stay fully drawn the whole way:
    /// - into a project's page, the page slides in over the list from the right while the list drifts a third of the
    ///   way left beneath it, cut off at the page's leading edge (a page pushed); out of it, the reverse (a page
    ///   popped). The cut keeps the two from ever standing over each other, picture backgrounds included.
    /// - the Chats | Projects switch and one project's page to another: the two views side by side, moving together
    ///   (a pager), so they never overlap either.
    /// The pills dissolve from their old look under the new one rather than blinking out. Under Reduce Motion, the
    /// cross-fade alone.
    private func slide(_ motion: SessionsSlide, resetTop: Bool = false, _ change: () -> Void) {
        finishSlide?()   // a slide still running settles first: a picture of a half-moved list would be taken
        guard view.window != nil, !HQMotion.reduced, let list = collectionView, let superview = list.superview,
              let oldList = list.snapshotView(afterScreenUpdates: false) else {
            crossfade {
                change()
                if resetTop {
                    self.collectionView.setContentOffset(CGPoint(x: 0, y: -self.collectionView.adjustedContentInset.top), animated: false)
                }
            }
            return
        }
        let rail = headerHost?.view
        let oldRailFrame = rail.map { superview.convert($0.frame, from: $0.superview) } ?? .zero
        let oldRailHeight = oldRailFrame.height
        let oldRail = rail.flatMap { $0.bounds.height > 0 ? $0.snapshotView(afterScreenUpdates: false) : nil }
        oldList.frame = list.frame
        oldList.isUserInteractionEnabled = false
        superview.insertSubview(oldList, aboveSubview: list)

        let isPager = motion == .toProjects || motion == .toBots
        let oldPills = headerModel.pills
        var pendingPills: SessionPills?

        // Apply state + header height synchronously without a competing height animation so Row 1 (`[Chats | Projects]`)
        // never shifts vertically, never doubles, and never clips behind the navigation bar. Keep the switch's active
        // side at `oldPills` until after this non-animated layout pass (and any Row 2 snapshot) finishes so the blue
        // selection pill animates smoothly across the toggle in sync with the pager slide instead of snapping.
        suppressHeaderAnimation = true
        UIView.performWithoutAnimation {
            change()
            if isPager, headerModel.pills != oldPills {
                pendingPills = headerModel.pills
                headerModel.pills = oldPills
            }
            headerHost?.view.setNeedsLayout()
            headerHost?.view.layoutIfNeeded()
            layoutHeader()
            view.layoutIfNeeded()
            if resetTop {
                list.setContentOffset(CGPoint(x: 0, y: -list.adjustedContentInset.top), animated: false)
            }
            list.layoutIfNeeded()
        }
        suppressHeaderAnimation = false

        let newRailFrame = rail.map { superview.convert($0.frame, from: $0.superview) } ?? .zero
        let newRailHeight = newRailFrame.height
        let width = list.bounds.width
        let path = motion.path(width: width)

        // Optional auxiliary header slices so Row 2 moves with its list in a pager switch and `oldRail` pushes cleanly
        // beneath an incoming Project Page instead of floating ghosted on top.
        var oldRow2: UIView?
        var newRow2: UIView?
        var pushingOldRail: UIView?
        var railRevealCut: UIView?

        if isPager {
            if let oldRail, oldRailHeight > newRailHeight + 0.5 {
                // Shrinking (e.g. Chats -> Projects): Row 1 stays locked in place; slide only the outgoing Row 2
                // attached to `oldList` so it never overlaps the incoming `Projects` header/rows.
                let sliceH = oldRailHeight - newRailHeight
                let box = UIView(frame: CGRect(x: oldRailFrame.minX, y: oldRailFrame.minY + newRailHeight, width: oldRailFrame.width, height: sliceH))
                box.clipsToBounds = true
                box.isUserInteractionEnabled = false
                oldRail.frame = CGRect(x: 0, y: -newRailHeight, width: oldRailFrame.width, height: oldRailHeight)
                box.addSubview(oldRail)
                superview.insertSubview(box, aboveSubview: oldList)
                oldRow2 = box
            } else if let rail, newRailHeight > oldRailHeight + 0.5, let newSnap = rail.snapshotView(afterScreenUpdates: true) {
                // Growing (e.g. Projects -> Chats): keep live Row 1 locked in place and slide the incoming Row 2 in
                // side-by-side with `list` while masking `rail` below Row 1 until the slide finishes.
                let sliceH = newRailHeight - oldRailHeight
                let box = UIView(frame: CGRect(x: newRailFrame.minX, y: newRailFrame.minY + oldRailHeight, width: newRailFrame.width, height: sliceH))
                box.clipsToBounds = true
                box.isUserInteractionEnabled = false
                newSnap.frame = CGRect(x: 0, y: -oldRailHeight, width: newRailFrame.width, height: newRailHeight)
                box.addSubview(newSnap)
                box.transform = CGAffineTransform(translationX: path.newFrom, y: 0)
                superview.insertSubview(box, aboveSubview: list)
                newRow2 = box
                let mask = UIView(frame: CGRect(x: 0, y: 0, width: newRailFrame.width, height: oldRailHeight))
                mask.backgroundColor = .black
                rail.mask = mask
            }
        } else if path.layering == .newOnTop {
            // Pushing into a Project Page: keep `oldRail` underneath the incoming page so it drifts away cleanly.
            if let oldRail, oldRailHeight > 0.5, newRailHeight < 0.5 {
                oldRail.frame = oldRailFrame
                oldRail.isUserInteractionEnabled = false
                superview.insertSubview(oldRail, belowSubview: list)
                pushingOldRail = oldRail
            }
        } else if path.layering == .oldOnTop {
            // Popping out of a Project Page: `rail` lives in `self.view` above `list.superview` and does not shift left,
            // so reveal `rail` from 0 -> width in screen coordinates right behind the popping page's leading edge.
            if let rail, newRailHeight > 0.5 {
                let mask = UIView(frame: CGRect(x: 0, y: 0, width: 0, height: rail.bounds.height))
                mask.backgroundColor = .black
                rail.mask = mask
                railRevealCut = mask
            }
        }

        // The view going deeper is on top; the one beneath is cut at its leading edge as it moves.
        if path.layering == .newOnTop { superview.insertSubview(oldList, belowSubview: list) }
        if let pushingOldRail {
            // Keep `oldRail` above `oldList`'s opaque top inset while still underneath the incoming Project Page (`list`).
            superview.insertSubview(pushingOldRail, aboveSubview: oldList)
        }
        let under: UIView? = switch path.layering {
        case .sideBySide: nil
        case .newOnTop: oldList
        case .oldOnTop: list
        }
        let cut = under.map { under -> UIView in
            let cut = UIView()
            cut.backgroundColor = .black
            // Tall enough for any scroll of the list beneath (a list's mask sits in its scrolled bounds).
            let reach = max(under.bounds.height, (under as? UIScrollView)?.contentSize.height ?? 0) + under.bounds.height
            cut.frame = CGRect(x: under.bounds.minX, y: under.bounds.minY - reach,
                               width: path.underShown(atStart: true), height: reach * 3)
            under.mask = cut
            return cut
        }
        let railCut = pushingOldRail.map { pushed -> UIView in
            let mask = UIView(frame: CGRect(x: 0, y: 0, width: path.underShown(atStart: true), height: pushed.bounds.height))
            mask.backgroundColor = .black
            pushed.mask = mask
            return mask
        }
        list.transform = CGAffineTransform(translationX: path.newFrom, y: 0)
        var settled = false
        let finish = { [weak self] in
            guard !settled else { return }
            settled = true
            oldList.removeFromSuperview()
            oldRow2?.removeFromSuperview()
            newRow2?.removeFromSuperview()
            pushingOldRail?.removeFromSuperview()
            list.mask = nil
            rail?.mask = nil
            list.transform = .identity
            list.alpha = 1
            rail?.alpha = 1
            if self?.finishSlide != nil { self?.finishSlide = nil }
        }
        finishSlide = {
            list.layer.removeAllAnimations()
            oldList.layer.removeAllAnimations()
            oldRow2?.layer.removeAllAnimations()
            newRow2?.layer.removeAllAnimations()
            pushingOldRail?.layer.removeAllAnimations()
            cut?.layer.removeAllAnimations()
            railCut?.layer.removeAllAnimations()
            railRevealCut?.layer.removeAllAnimations()
            finish()
        }
        // Commit the switch's new side outside `performWithoutAnimation` (and after any Row 2 snapshot) so SwiftUI
        // slides the selection pill fluidly across `[Chats | Projects]` in sync with the list pager spring.
        if let pendingPills {
            headerModel.pills = pendingPills
        }
        // One spring moves every piece, so the page's edge, Row 2, and the cut beneath stay together to the pixel.
        UIView.animate(withDuration: motion.duration, delay: 0, usingSpringWithDamping: 1, initialSpringVelocity: 0,   // motion-ok: guarded above (Reduce Motion: crossfade)
                       options: [.allowUserInteraction, .beginFromCurrentState]) {
            list.transform = .identity
            oldList.transform = CGAffineTransform(translationX: path.oldTo, y: 0)
            oldRow2?.transform = CGAffineTransform(translationX: path.oldTo, y: 0)
            newRow2?.transform = .identity
            pushingOldRail?.transform = CGAffineTransform(translationX: path.oldTo, y: 0)
            if let cut { cut.frame.size.width = path.underShown(atStart: false) }
            if let railCut { railCut.frame.size.width = path.underShown(atStart: false) }
            if let railRevealCut { railRevealCut.frame.size.width = width }
        } completion: { _ in finish() }
    }

    /// [switch-sides] The side already shown, tapped: that view's main page. Chats: every bot, no New or Working, from the
    /// top. Projects: every project (out of a project's page, whichever side it was opened from), every bot, no New or
    /// Working, from the top. Already there: the list scrolls to its top.
    private func goHome(_ current: SessionFilterState) {
        guard let store else { return }
        var state = current
        let projects = state.prefs.pills == .projects
        state.botFilter = nil
        if projects { state.prefs.projectFilter = [] }
        projectPageReturn = nil
        searchReturn = nil
        directoryOffset = nil
        homePageBot = nil
        let changes = store.statusChip != nil || current.botFilter != nil || (projects && !current.prefs.projectFilter.isEmpty)
        let top = { self.collectionView.setContentOffset(CGPoint(x: 0, y: -self.collectionView.adjustedContentInset.top), animated: false) }
        guard changes else {
            AppLog.trace("sessions", "switch: \(projects ? "projects" : "chats") home, to the top")
            collectionView.setContentOffset(CGPoint(x: 0, y: -collectionView.adjustedContentInset.top), animated: !HQMotion.reduced)
            return
        }
        Haptics.play(.selection)
        AppLog.trace("sessions", "switch: \(projects ? "projects" : "chats") home")
        if isProjectPage {
            slide(.outOfProject, resetTop: true) {
                store.statusChip = nil
                self.apply(state, animated: false)
            }
        } else {
            crossfade {
                store.statusChip = nil
                self.apply(state, animated: false)
                top()
            }
        }
    }

    /// [sessions-fresh] All: every bot, and no status chip. [project-pills] With project pills, every project too.
    func pickAll() {
        guard let store else { return }
        let projectPills = store.view.pills == .projects
        let clearsProjects = projectPills && !store.view.projectFilter.isEmpty
        guard store.statusChip != nil || store.botFilter != nil || clearsProjects else { return }
        Haptics.play(.selection)
        homePageBot = nil   // [bot-home] All clears the bot with the rest
        func cleared(_ state: SessionFilterState) -> SessionFilterState {
            var state = state
            state.botFilter = nil
            if projectPills { state.prefs.projectFilter = [] }
            return state
        }
        guard store.statusChip != nil else {
            if let state = filterStateNow() { apply(cleared(state)) }
            return
        }
        crossfade {
            store.statusChip = nil
            if let state = self.filterStateNow(), state.botFilter != nil || clearsProjects {
                self.apply(cleared(state), animated: false)
            } else {
                self.reload(animated: false)
            }
        }
    }

    /// [sessions-fresh] A status chip swaps the sections for one flat run (and back): a quick fade, not rows flying
    /// between sections. A picture of the old list fades over the new one (a transition on the list itself was cut short
    /// by the redraw New's full read brings). None with Reduce Motion.
    private func crossfade(_ change: () -> Void) {
        guard view.window != nil, !HQMotion.reduced, let old = collectionView.snapshotView(afterScreenUpdates: false) else {
            change(); return
        }
        old.frame = collectionView.frame
        old.isUserInteractionEnabled = false
        collectionView.superview?.insertSubview(old, aboveSubview: collectionView)
        change()
        UIView.animate(withDuration: HQMotion.fade, delay: 0, options: [.curveEaseOut, .allowUserInteraction]) {   // motion-ok: a fade
            old.alpha = 0
        } completion: { _ in
            old.removeFromSuperview()
        }
    }

    func setShowArchived(_ on: Bool) {
        guard on != showArchived, var state = filterStateNow() else { return }
        state.prefs.showArchived = on
        apply(state)
    }

    /// The button fills and counts the Filter menu's filters; the strip names them; the chips show the roster and the
    /// pick. A chip whose bot left the roster (or was hidden) is no longer picked.
    private func refreshChrome() {
        guard let store else { return }
        let bots = chipBots
        if let picked = store.botFilter, !bots.contains(where: { $0.id == picked }) { store.setBotFilter(nil) }
        let state = store.filterState(order: bots.map(\.id), botCount: bots.count)
        barCapsule?.setFilterActive(SessionFilterWords.filterCount(state) > 0, token: SessionFilterWords.token(state),
                                    label: SessionFilterWords.buttonLabel(state))
        // [perf] The header is measured again only when what it draws changed, not on every roster tick.
        var headerChanged = false
        // [mac-switch] The same pills on the Mac (owner 2026-11-17, "B"; it had an "All Bots ⌄" pop-up since 2026-11-02 #20).
        let chips = SessionChipBot.chips(from: bots)
        if headerModel.bots != chips { headerModel.bots = chips; headerChanged = true }
        if headerModel.picked != state.botFilter { headerModel.picked = state.botFilter; headerChanged = true }
        // [mac-switch] Owner 2026-11-17 (picked from three drawings, "B"): the Mac has the iPhone's own pill row under its
        // bar (the switch, New and Working, the bots' or projects' pills), so its bar has no "All Bots ⌄" of its own.
        // [sessions-fresh] New and Working after All, with their counts under the bot chip.
        let counts = store.chipCounts
        if headerModel.statusChips != counts { headerModel.statusChips = counts; headerChanged = true }
        let unreadCount = SessionList.unreadCount(services.sessions)
        if headerModel.macUnreadCount != unreadCount { headerModel.macUnreadCount = unreadCount }
        let perBot = store.botChipCounts
        if headerModel.botCounts != perBot { headerModel.botCounts = perBot; headerChanged = true }
        let pills = state.prefs.pills
        if headerModel.pills != pills { headerModel.pills = pills; headerChanged = true }
        let mobileProjects = !DeviceWord.isMac && !state.openClaw && store.projectRowsOpenPages && projectLayout
        let projectSearch = mobileProjects && searching
        if headerModel.mobileProjects != mobileProjects { headerModel.mobileProjects = mobileProjects; headerChanged = true }
        if headerModel.projectSearch != projectSearch { headerModel.projectSearch = projectSearch; headerChanged = true }
        // Broadening the search suspends the project's filters without clearing the saved selection.
        let allChats = projectSearch && searchesAllChats
        let status = allChats ? nil : store.statusChip
        if headerModel.status != status { headerModel.status = status; headerChanged = true }
        let pillProjects = pills == .projects ? store.pillProjects(order: bots.map(\.id)) : []
        if headerModel.projects != pillProjects { headerModel.projects = pillProjects; headerChanged = true }
        let looks = pills == .projects ? store.projectLooks : [:]   // [project-look] the pills' own emoji and colour
        if headerModel.projectLooks != looks { headerModel.projectLooks = looks; headerChanged = true }
        let pickedProjects = SessionFilterWords.effectiveProjects(state)
        if headerModel.pickedProjects != pickedProjects { headerModel.pickedProjects = pickedProjects; headerChanged = true }
        let botPicked = !allChats && state.botFilter != nil
        if headerModel.botPicked != botPicked { headerModel.botPicked = botPicked; headerChanged = true }
        // [projects-switch] The Bots | Projects switch, once there are projects to show (or while they are shown).
        // [openclaw-chats] On an OpenClaw gateway the iPhone's switch is Active | Archived instead (the Mac has its Done
        // pill for the archived chats).
        let archiveSwitch = services.account?.isOpenClaw == true && !DeviceWord.isMac
        let showsSwitch = archiveSwitch
            || (!state.openClaw && (pills == .projects || state.projects.contains { $0.key != SessionProjects.homeKey }))   // [mac-switch] the Mac's row too
        if headerModel.archiveSwitch != archiveSwitch { headerModel.archiveSwitch = archiveSwitch; headerChanged = true }
        if headerModel.showsSwitch != showsSwitch { headerModel.showsSwitch = showsSwitch; headerChanged = true }
        let scope = searchScope(respectingChoice: false)
        if !searching, previousSearchScope != scope {
            previousSearchScope = scope
            searchesAllChats = !scope.isScoped
        }
        barCapsule?.defaultSearchScope = scope.isScoped ? 1 : 0
        let botName = scope.bot.map { owners[$0]?.name ?? Self.readableProfileName($0) }
        let words = scope.fieldWords(botName: botName)
        if let bar = barCapsule?.searchController?.searchBar {
            let titles = scope.isScoped ? ["All chats", words.scope] : nil
            if (bar.scopeButtonTitles ?? []) != (titles ?? []) { bar.scopeButtonTitles = titles }
            let index = searchesAllChats ? 0 : 1
            if scope.isScoped && bar.selectedScopeButtonIndex != index { bar.selectedScopeButtonIndex = index }
            let placeholder = !state.openClaw && projectLayout && !scope.isScoped ? "Search projects and chats" :
                scope.isScoped && !searchesAllChats ? words.placeholder :
                (searchesAllChats ? "Search all chats" : SessionsSearchWords.placeholder(botName: nil))
            if bar.placeholder != placeholder {
                bar.placeholder = placeholder
                DesktopSearch.fitPlaceholder(bar)
            }
            if DeviceWord.isMac || scope.onProjectPage { barCapsule?.searchItem?.accessibilityLabel = placeholder }
            else { barCapsule?.searchItem?.accessibilityLabel = "Search" }
        }
        let strip = searching && searchesAllChats ? nil : SessionFilterWords.stripText(state)
        if headerModel.strip != strip { headerModel.strip = strip; headerChanged = true }
        // [sessions-ux] Compose says where its chat starts while one project is picked (it is that page's New Chat).
        let composeKey = pickedProjects.count == 1 ? pickedProjects.first : nil
        if !state.openClaw, let key = composeKey {
            let hasBots = organizer?.projectBotChoices(key: key).isEmpty == false
            barCapsule?.composeItem?.isEnabled = canStartProjectChat(key, hasBots: hasBots)
        } else {
            barCapsule?.composeItem?.isEnabled = true
        }
        let composeIn = composeKey.flatMap { key in state.projects.first { $0.key == key && key != SessionProjects.homeKey }?.label }
        // [project-default-bot] And with which bot, when the project has a default one (no bot's pill picked).
        let composeBot = composeIn == nil || state.botFilter != nil ? nil
            : composeKey.flatMap { organizer?.projectDefaultBot(key: $0) }.flatMap { id in bots.first { $0.id == id }?.name }
        if DeviceWord.isMac { syncMacRightBarItems() }
        if headerModel.onPage != isProjectPage { headerModel.onPage = isProjectPage; headerChanged = true }
        if DeviceWord.isMac {
            // Option 1A: always show the dedicated 1-row triage bar below the Sessions title bar off a Project Page.
            if headerModel.macBarHoldsScope {
                headerModel.macBarHoldsScope = false
                headerChanged = true
            }
            updateMacBarScope(shown: false)
        }
        barCapsule?.composeItem?.accessibilityLabel = composeIn.map { "New Chat in \($0)" + (composeBot.map { " with \($0)" } ?? "") } ?? "New Chat"
        if DeviceWord.isMac { syncMacUnderlineTabs(animated: viewIfLoaded?.window != nil) }
        if headerChanged { view.setNeedsLayout() }
    }

    private func syncMacUnderlineTabs(animated: Bool) {
        let showProjects = !headerModel.archiveSwitch && (headerModel.showsSwitch || headerModel.pills == .projects)
        macUnderlineTabsView?.update(
            pills: headerModel.pills,
            showProjects: showProjects,
            unreadCount: headerModel.macUnreadCount,
            animated: animated
        )
    }

    /// The page's own title off a project page: "Chats" on an OpenClaw gateway (its tab's name), "Sessions" on Hermes.
    private var rootTitle: String { services.account?.isOpenClaw == true ? "Chats" : "Sessions" }

    /// Option 3B iPhone pushed `< Projects` back bar button & Option 1A Mac project title bar.
    private func syncProjectPageNavigationChrome() {
        let onPage = isProjectPage
        if DeviceWord.isMac {
            if navigationItem.title != "" { navigationItem.title = "" }
            if onPage {
                if navigationItem.leftBarButtonItem?.accessibilityIdentifier != "sessions.projectPage.back" {
                    let button = UIButton(type: .system).hqPad()
                    var config = UIButton.Configuration.plain()
                    config.title = projectBackTitle
                    config.image = UIImage(systemName: "chevron.left",
                                           withConfiguration: UIImage.SymbolConfiguration(pointSize: dp(13), weight: .semibold))
                    config.imagePadding = dp(4)
                    config.contentInsets = NSDirectionalEdgeInsets(top: dp(4), leading: 0, bottom: dp(4), trailing: dp(8))
                    button.configuration = config
                    button.addAction(UIAction { [weak self] _ in self?.leaveProjectPage() }, for: .touchUpInside)
                    let item = UIBarButtonItem(customView: button)
                    item.accessibilityLabel = "Back to \(projectBackTitle)"
                    item.accessibilityIdentifier = "sessions.projectPage.back"
                    navigationItem.leftBarButtonItem = item
                }
            } else {
                if macUnderlineTabsItem == nil {
                    let tabs = MacChatsProjectsTabsView()
                    tabs.onSwitch = { [weak self] side in self?.headerModel.onSwitch(side) }
                    macUnderlineTabsView = tabs
                    let item = UIBarButtonItem(customView: tabs)
                    item.accessibilityIdentifier = "sessions.mac.underline-tabs"
                    macUnderlineTabsItem = item
                }
                syncMacUnderlineTabs(animated: false)
                if navigationItem.leftBarButtonItem !== macUnderlineTabsItem {
                    navigationItem.leftBarButtonItem = macUnderlineTabsItem
                }
            }
            return
        }
        // iPhone Option 3B: `< Projects` back bar button on Project Page, clean `"Sessions"` root title off a page.
        if onPage {
            if navigationItem.title != "" { navigationItem.title = "" }
            if navigationItem.leftBarButtonItem?.accessibilityIdentifier != "sessions.projectPage.back" {
                let button = UIButton(type: .system)
                var config = UIButton.Configuration.plain()
                config.title = projectBackTitle
                config.image = UIImage(systemName: "chevron.left",
                                       withConfiguration: UIImage.SymbolConfiguration(pointSize: dp(15), weight: .semibold))
                config.imagePadding = dp(4)
                config.contentInsets = NSDirectionalEdgeInsets(top: dp(4), leading: 0, bottom: dp(4), trailing: dp(8))
                button.configuration = config
                button.addAction(UIAction { [weak self] _ in self?.leaveProjectPage() }, for: .touchUpInside)
                let item = UIBarButtonItem(customView: button)
                item.accessibilityLabel = "Back to \(projectBackTitle)"
                item.accessibilityIdentifier = "sessions.projectPage.back"
                navigationItem.leftBarButtonItem = item
            }
        } else {
            if navigationItem.title != rootTitle { navigationItem.title = rootTitle }
            if navigationItem.leftBarButtonItem?.accessibilityIdentifier == "sessions.projectPage.back" {
                navigationItem.leftBarButtonItem = nil
            }
        }
    }

    /// Keep New Chat at the trailing edge of the Mac list, including inside a project.
    private func syncMacRightBarItems() {
        guard DeviceWord.isMac, let barCapsule else { return }
        let base: [UIBarButtonItem] = [barCapsule.composeItem, barCapsule.searchItem, barCapsule.filterItem].compactMap { $0 }
        let baseIDs = Set(base.map(ObjectIdentifier.init))
        let extras = (navigationItem.rightBarButtonItems ?? []).filter { !baseIDs.contains(ObjectIdentifier($0)) }
        let desired = base + extras
        if navigationItem.rightBarButtonItems ?? [] != desired {
            navigationItem.rightBarButtonItems = desired
        }
    }

    /// Mounts or updates the inline Mac `All Bots ⌄` scope button and 1-click `New`/`Working` status filter pills in
    /// the navigation bar beside Filter and Search so Sessions doesn't waste a mostly-empty sub-row when there is no
    /// Bots/Projects switch while preserving 1-click unread/working filtering.
    private func updateMacBarScope(shown: Bool) {
        guard DeviceWord.isMac else { return }
        let title = shown ? SessionsHeaderModel.scopeTitle(
            projects: headerModel.pills == .projects,
            pickedProjects: headerModel.pickedProjects,
            labels: headerModel.projects.map { ($0.key, $0.label) },
            bot: headerModel.picked.flatMap { id in headerModel.bots.first { $0.id == id }?.name }
        ) : ""
        let chipStates: [MacBarScopeKey.ChipState] = shown ? headerModel.shownStatus.map { chip in
            .init(chip: chip, count: headerModel.statusChips[chip] ?? 0, picked: headerModel.status == chip)
        } : []
        let scopeKey = MacBarScopeKey(
            shown: shown,
            title: title,
            chips: chipStates,
            dark: traitCollection.userInterfaceStyle == .dark,
            scale: max(traitCollection.displayScale, 2),
            themeGen: Theme.shared.generation,
            fontSize: HQFont.preferred(.footnote).pointSize
        )
        if lastMacBarScopeKey == scopeKey { return }
        lastMacBarScopeKey = scopeKey
        var items = navigationItem.rightBarButtonItems ?? []
        let managed = Set(([macScopeItem].compactMap { $0 } + macStatusItems).map(ObjectIdentifier.init))
        items.removeAll { managed.contains(ObjectIdentifier($0)) }
        macStatusItems = []
        guard shown else {
            if (navigationItem.rightBarButtonItems ?? []) != items {
                navigationItem.rightBarButtonItems = items
            }
            return
        }
        let button: UIButton
        if let existing = macScopeButton {
            button = existing
        } else {
            let made = UIButton(type: .system).hqPad()
            made.showsMenuAsPrimaryAction = true
            made.isPointerInteractionEnabled = true
            made.accessibilityIdentifier = "sessions.mac.scope"
            made.menu = UIMenu(children: [UIDeferredMenuElement.uncached { [weak self] done in
                guard let self else { done([]); return }
                let dark = self.traitCollection.userInterfaceStyle == .dark
                let scale = max(self.traitCollection.displayScale, 2)
                done(self.headerModel.scopeMenuElements(dark: dark, scale: scale))
            }])
            PointerEffects.outline(made) { [weak made] in
                guard let made, made.bounds.width > 0, made.bounds.height > 0 else { return nil }
                return PointerEffects.Outline(rect: made.bounds, radius: SessionsMacControl.radius, strong: false)
            }
            macScopeButton = made
            let item = UIBarButtonItem(customView: made)
            macScopeItem = item
            button = made
        }
        var config = UIButton.Configuration.plain()
        config.attributedTitle = AttributedString(title, attributes: AttributeContainer([
            .font: HQFont.face(ofSize: HQFont.preferred(.footnote).pointSize, weight: .medium),
        ]))
        config.image = UIImage(systemName: "chevron.down",
                               withConfiguration: UIImage.SymbolConfiguration(pointSize: dp(9.5), weight: .semibold))
        config.imagePlacement = .trailing
        config.imagePadding = dp(5)
        config.baseForegroundColor = HQPalette.label
        config.contentInsets = NSDirectionalEdgeInsets(top: dp(4), leading: dp(10), bottom: dp(4), trailing: dp(8))
        config.background.backgroundColor = HQPalette.fill3
        config.background.cornerRadius = SessionsMacControl.radius
        config.background.strokeColor = HQPalette.stroke
        config.background.strokeWidth = HQShape.hairline
        button.configuration = config
        button.sizeToFit()
        if let item = macScopeItem { items.append(item) }
        for chip in headerModel.shownStatus {
            let count = headerModel.statusChips[chip] ?? 0
            let picked = headerModel.status == chip
            let word = chip == .new ? "new" : "working"
            let dotColor: UIColor = HQPalette.tint
            let statusBtn = UIButton(type: .custom).hqPad()
            statusBtn.isPointerInteractionEnabled = true
            statusBtn.accessibilityIdentifier = "sessions.chip.status.\(chip.rawValue)"
            statusBtn.accessibilityLabel = "\(chip == .new ? "New" : "Working"), \(count) \(count == 1 ? "chat" : "chats")"
            statusBtn.toolTip = chip == .new ? "Chats with a reply you haven’t read" : "Chats a bot is working in"
            var sc = UIButton.Configuration.plain()
            sc.attributedTitle = AttributedString("\(count) \(word)", attributes: AttributeContainer([
                .font: HQFont.face(ofSize: HQFont.preferred(.footnote).pointSize, weight: picked ? .semibold : .medium),
            ]))
            let resolvedTint = dotColor.resolvedColor(with: traitCollection)
            if chip == .new {
                sc.image = UIImage(systemName: "circle.fill",
                                   withConfiguration: UIImage.SymbolConfiguration(pointSize: dp(6), weight: .regular))?
                    .withTintColor(resolvedTint, renderingMode: .alwaysOriginal)
            } else {
                let side = dp(11)
                let lw = dp(1.6)
                let format = UIGraphicsImageRendererFormat()
                format.scale = max(traitCollection.displayScale, 2)
                sc.image = UIGraphicsImageRenderer(size: CGSize(width: side, height: side), format: format).image { ctx in
                    let center = CGPoint(x: side / 2, y: side / 2)
                    let radius = (side - lw) / 2
                    ctx.cgContext.setLineWidth(lw)
                    ctx.cgContext.setStrokeColor(resolvedTint.withAlphaComponent(0.24).cgColor)
                    ctx.cgContext.addArc(center: center, radius: radius, startAngle: 0, endAngle: .pi * 2, clockwise: false)
                    ctx.cgContext.strokePath()
                    ctx.cgContext.setLineCap(.round)
                    ctx.cgContext.setStrokeColor(resolvedTint.cgColor)
                    ctx.cgContext.addArc(center: center, radius: radius, startAngle: -.pi / 2, endAngle: -.pi / 2 + .pi * 2 * 0.30, clockwise: false)
                    ctx.cgContext.strokePath()
                }.withRenderingMode(.alwaysOriginal)
            }
            sc.imagePadding = dp(5)
            sc.baseForegroundColor = picked ? HQPalette.tintText : HQPalette.label2
            sc.contentInsets = NSDirectionalEdgeInsets(top: dp(4), leading: dp(8), bottom: dp(4), trailing: dp(8))
            sc.cornerStyle = .capsule
            sc.background.backgroundColor = picked ? dotColor.withAlphaComponent(0.18) : HQPalette.fill3
            statusBtn.configuration = sc
            statusBtn.addAction(UIAction { [weak self] _ in
                self?.pickStatus(picked ? nil : chip)
            }, for: .touchUpInside)
            PointerEffects.outline(statusBtn) { [weak statusBtn] in
                guard let statusBtn, statusBtn.bounds.width > 0, statusBtn.bounds.height > 0 else { return nil }
                return PointerEffects.Outline(rect: statusBtn.bounds, radius: statusBtn.bounds.height / 2, strong: false)
            }
            statusBtn.sizeToFit()
            let barItem = UIBarButtonItem(customView: statusBtn)
            macStatusItems.append(barItem)
            items.append(barItem)
        }
        navigationItem.rightBarButtonItems = items
    }

    /// Mark All as Read (§5.6): both unread sources of every listed chat, and (as the web does) every bot's own chat.
    /// `failed`: Try Again, for just the chats whose write failed.
    private func markAllRead(only failed: [SessionWriteFailure]? = nil) {
        guard let store else { return }
        if failed == nil { (services as? SessionsBotReads)?.markAllBotChatsRead() }
        Task { [weak self] in
            let failures = await store.markAllRead(only: failed)
            guard let self else { return }
            self.reload(animated: true)
            guard !failures.isEmpty else { return }
            FailureAlert.present(title: "Couldn’t Mark All as Read", reason: SessionWriteFailure.alertReason(failures), from: self) { [weak self] in
                self?.markAllRead(only: failures)
            }
        }
    }

    /// [sessions-m9] The empty state ("No Matching Chats", "No Chats Yet", Loading…, "Couldn’t Load Chats", a search
    /// miss) is the list's own background, not the page's `contentUnavailableConfiguration`: UIKit
    /// lays that one over the whole page in a wrapper it keeps in front of every subview, where it took every touch (and VoiceOver's
    /// finger) meant for the chips and the strip (stress round 1). As the list's background it sits behind the fixed
    /// header, centred in the safe area the header leaves, and the list can still be pulled to refresh.
    private func showEmptyState(_ emptyState: (any UIContentConfiguration)?) {
        let emptyState = BackdropState.wrap(emptyState)   // [backdrop-cards] a soft card behind it on Soft Cards
        let wasEmpty = paneListIsEmpty
        // UX study #89: the iPad placeholder beside the list drops "Choose an item" while the list is empty.
        defer { if paneListIsEmpty != wasEmpty { NotificationCenter.default.post(name: DetailPlaceholderViewController.listStateChanged, object: self) } }
        guard let emptyState else {
            if collectionView.backgroundView != nil { collectionView.backgroundView = nil }
            return
        }
        // The same kind of state again keeps its view (a button in it is not swapped out under a finger).
        if let shown = collectionView.backgroundView as? (any UIView & UIContentView), shown.supports(emptyState) {
            shown.configuration = emptyState
        } else {
            collectionView.backgroundView = emptyState.makeContentView()
        }
    }

    // MARK: The fixed header [sessions-m9] (§7.2)

    private func installHeader() {
        guard store != nil else { return }
        headerModel.onPick = { [weak self] profile in self?.pickBot(profile) }
        // [mac-scope-menu] A bot's face for the Mac's bot menu and its button: its photo as a circle, or its head.
        headerModel.face = { [weak self] id, side, dark, scale in
            guard let bot = self?.chipBots.first(where: { $0.id == id }) else { return nil }
            if let face = BotFaces.shared.readyFace(profile: bot.id, raw: bot.head, side: side, scale: scale, dark: dark, shape: .square) {
                return face.isPhoto ? SessionsHeaderModel.circled(face.image, side: side, scale: scale) : face.image
            }
            return BotFaces.shared.headImage(profile: bot.id, raw: bot.head, side: side, scale: scale, dark: dark)
        }
        headerModel.onPickStatus = { [weak self] chip in self?.pickStatus(chip) }
        headerModel.onPickAll = { [weak self] in self?.pickAll() }
        headerModel.onPickProject = { [weak self] key in self?.pickProject(key) }
        headerModel.onSwitch = { [weak self] pills in
            guard let self else { return }
            // [openclaw-chats] Active | Archived: the switch's second side is Archived.
            if self.headerModel.archiveSwitch { self.pickArchivedSide(pills == .projects) } else { self.pickPills(pills) }
        }
        headerModel.onArchiveProject = { [weak self] key, on in
            Haptics.play(.selection)
            self?.store?.setArchivedProject(key, on)
            self?.reload(animated: true)
        }
        headerModel.onLookProject = { [weak self] key, label in
            self?.presentProjectLook(key, name: label)
        }
        headerModel.onSettingsProject = { [weak self] key, label in
            self?.presentProjectSettings(key, name: label)
        }
        headerModel.onMoveProject = { [weak self] source, target, shown in
            guard let self, let store = self.store,
                  shown == self.headerModel.shownProjects.map(\.key),
                  let order = SessionManualOrder.movedProject(source, onto: target, shown: shown,
                                                               saved: store.device.projectPillOrder) else { return }
            Haptics.play(.selection)
            store.setProjectPillOrder(order)
            self.reload(animated: true)
        }
        headerModel.onOrderProjects = { [weak self] order in
            guard let self, let store = self.store,
                  Set(order) == Set(self.headerModel.shownProjects.map(\.key)), Set(order).count == order.count else { return }
            store.setProjectPillOrder(SessionManualOrder.merged(store.device.projectPillOrder, with: order))
            self.reload(animated: true)
        }
        headerModel.onClearStrip = { [weak self] in
            guard let self, var state = self.filterStateNow() else { return }
            Haptics.play(.selection)
            SessionFilterApply.clearStrip(&state)
            self.apply(state)
        }
        let host = UIHostingController(rootView: SessionsHeaderView(model: headerModel))
        host.safeAreaRegions = []                // it sits above the safe area it makes room in
        // Clear over the top edge (`DesktopPillBand`: the Mac's Desktop Look keeps the page colour).
        host.view.backgroundColor = DesktopPillBand.color
        pageBackdrop?.clear(host.view)                   // [backdrop] the picture's band is behind it then
        host.view.translatesAutoresizingMaskIntoConstraints = false
        addChild(host)
        view.addSubview(host.view)
        // [top-edge] The chips are part of the top edge: the hard band (Theme › Themes › Top Edge) stopped at the bar
        // and left rows sharp between it and the chips.
        if let edgeHost = collectionView.superview as? UIScrollView {
            let edge = UIScrollEdgeElementContainerInteraction()
            edge.scrollView = edgeHost
            edge.edge = .top
            host.view.addInteraction(edge)
        }
        let top = host.view.topAnchor.constraint(equalTo: view.topAnchor, constant: max(0, view.safeAreaInsets.top - additionalSafeAreaInsets.top))
        let height = host.view.heightAnchor.constraint(equalToConstant: 0)
        NSLayoutConstraint.activate([
            host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            top,
            height,
        ])
        host.didMove(toParent: self)
        // Leave unclipped so iOS 26 Liquid Glass pill shadows fade naturally above Row 1 and below Row 2 without a hard
        // horizontal cut-off line (`hitTest` still stays strictly within `headerHost.view.bounds`).
        host.view.clipsToBounds = false
        headerHost = host
        headerTop = top
        headerHeight = height
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        let navBottom = max(0, view.safeAreaInsets.top - additionalSafeAreaInsets.top)
        if let headerTop, abs(headerTop.constant - navBottom) > 0.5 {
            headerTop.constant = navBottom
        }
    }

    /// The list starts under the header: the page's safe area grows by the header's height (re-applied only when it
    /// changes by more than half a point). While the header shows, the hairline is the header's, not the bar's.
    private func layoutHeader() {
        guard let headerHost, let headerHeight, view.bounds.width > 0 else { return }
        if DeviceWord.isMac {
            let softCards = BackdropCards.on(self)
            let lane = softCards ? 0 : ScrollBarLane.listTrailing
            let maxReading: CGFloat = dp(860)
            let width = view.bounds.width
            let sidePad: CGFloat = (!softCards && width > maxReading + dp(60))
                ? min(dp(140), ((width - maxReading) / 2).rounded(.down))
                : 0
            // Match UIHostingConfiguration's Mac list horizontal margin so header controls lock onto the exact
            // leading/trailing rail of section headers, rows, and project cards at every window width.
            let cellMargin: CGFloat = MacIdiom.on ? (20 * MacIdiom.design * 2).rounded() / 2 : 16
            let leading = sidePad + cellMargin
            let trailing = sidePad + lane + cellMargin
            if headerModel.macLeadingPad != leading { headerModel.macLeadingPad = leading }
            if headerModel.macTrailingPad != trailing { headerModel.macTrailingPad = trailing }
        }
        let fitted = headerModel.isEmpty ? 0 : headerHost.sizeThatFits(in: CGSize(width: view.bounds.width, height: .greatestFiniteMagnitude)).height
        // To the pixel, not the point: a band a fraction taller than its content left a one-pixel line of the list
        // showing above the chips.
        let scale = max(view.window?.screen.scale ?? traitCollection.displayScale, 1)
        let height = fitted.isFinite ? max(0, (fitted * scale).rounded(.up) / scale) : 0
        // Owner 2026-11-01: in the iOS look the chips sit over the list's soft edge as the title does (the edge reaches
        // under them), and in the Desktop Look the hard band does (owner 2026-11-15; the Mac keeps the page colour).
        let band = DesktopPillBand.color
        if headerHost.view.backgroundColor != band { headerHost.view.backgroundColor = band }
        guard abs(additionalSafeAreaInsets.top - height) > 0.5 else { return }
        let animated = !suppressHeaderAnimation && view.window != nil && !HQMotion.reduced && headerLaidOut
        headerLaidOut = true
        let change = {
            headerHeight.constant = height
            self.additionalSafeAreaInsets.top = height
        }
        if animated {
            UIView.animate(withDuration: HQMotion.fade) {   // motion-ok: `animated` above is false under Reduce Motion
                change()
                self.view.layoutIfNeeded()
            }
        } else {
            change()
        }
        guard Theme.isDesktop else { return }   // the iOS look's bar is clear in every state (`pinTitle(softEdgeAround:)`)
        guard !ListBarAppearance.showsPictureBand(navigationItem) else { return }   // [backdrop] the bar is clear over the picture
        let scrolled = UINavigationBarAppearance()
        scrolled.configureWithOpaqueBackground()
        scrolled.backgroundColor = HQPalette.page
        scrolled.shadowColor = height > 0 || Theme.isDesktop ? .clear : HQPalette.separator   // [desktoplook2] no rule
        navigationItem.standardAppearance = scrolled
        navigationItem.compactAppearance = scrolled
    }

    // MARK: Swipe peek

    /// A moment after the first list with rows shows, its first row slides 60 pt to show there are actions behind it,
    /// and back, once per install (not under Reduce Motion or VoiceOver). The Bots list peeks with the same code
    /// (`App/Kit/SwipePeek.swift`).
    private func schedulePeek() {
        guard organizer != nil else { return }
        swipePeek.schedule(in: self, collectionView: collectionView, ready: { [weak self] in
            guard let self else { return false }
            return !self.searching
        }, rows: { [weak self] in
            guard let self else { return [] }
            let paths = self.collectionView.indexPathsForVisibleItems.sorted()
            let eligible = paths.filter { path in
                guard path.section < self.groups.count else { return true }
                return self.groups[path.section].id != SessionListPipeline.openClawMainId
            }
            return (eligible.isEmpty ? paths : eligible).compactMap { self.collectionView.cellForItem(at: $0) as? UICollectionViewListCell }
        })
    }
}

// UX study #89: the empty state is the list's background, not `contentUnavailableConfiguration`.
/// [project-edge-swipe] The leading-edge swipe only on a project's page, and there ahead of the list's own pans (a
/// row's swipe actions, the scroll), as a pushed page's Back swipe is.
extension SessionsViewController: UIGestureRecognizerDelegate {
    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        guard gestureRecognizer === pageEdgeSwipe else { return true }
        return isProjectPage && !searching && navigationController?.topViewController === self
    }

    func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer,
                           shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
        gestureRecognizer === pageEdgeSwipe && isProjectPage && (other.view?.isDescendant(of: collectionView) ?? false)
    }
}

extension SessionsViewController: PaneListEmptiness {
    var paneListIsEmpty: Bool { isViewLoaded && collectionView?.backgroundView != nil }
}

/// [project-unfold] A display link's target that doesn't keep the list alive (CADisplayLink holds its target).
private final class UnfoldTick: NSObject {
    let action: () -> Void
    init(_ action: @escaping () -> Void) { self.action = action }
    @objc func tick() { action() }
}

/// [sessions-motion] How the Sessions list moves to another view (`SessionsViewController.slide`).
enum SessionsSlide: Equatable {
    case toProjects, toBots, intoProject, outOfProject
    /// One project's page to the next or the previous one along the pills.
    case toNextProject, toPreviousProject

    enum Layering: Equatable {
        /// Side by side, a width apart: they never overlap.
        case sideBySide
        /// The new view comes over the old (a page pushed), the old cut at the new one's leading edge.
        case newOnTop
        /// The old view leaves over the new (a page popped), the new cut at the old one's leading edge.
        case oldOnTop
    }

    /// Where the new view starts and the old one ends (points, + is right), and which is on top.
    struct Path: Equatable {
        let width: CGFloat
        let newFrom: CGFloat
        let oldTo: CGFloat
        let layering: Layering

        /// How much of the view beneath shows, from its own leading edge to the edge of the one on top.
        func underShown(atStart: Bool) -> CGFloat {
            let new = atStart ? newFrom : 0, old = atStart ? 0 : oldTo
            let shown: CGFloat = switch layering {
            case .sideBySide: width
            case .newOnTop: new - old
            case .oldOnTop: old - new
            }
            return min(max(shown, 0), width)
        }
    }

    func path(width: CGFloat) -> Path {
        let back = (width * 0.3).rounded()   // how far the page beneath drifts, as a pushed page's does
        return switch self {
        case .toProjects, .toNextProject: Path(width: width, newFrom: width, oldTo: -width, layering: .sideBySide)
        case .toBots, .toPreviousProject: Path(width: width, newFrom: -width, oldTo: width, layering: .sideBySide)
        case .intoProject: Path(width: width, newFrom: width, oldTo: -back, layering: .newOnTop)
        case .outOfProject: Path(width: width, newFrom: -back, oldTo: width, layering: .oldOnTop)
        }
    }

    var duration: TimeInterval {
        switch self {
        case .toProjects, .toBots, .toNextProject, .toPreviousProject: 0.36
        case .intoProject, .outOfProject: 0.42
        }
    }
}
