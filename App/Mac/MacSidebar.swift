// [mac] The Mac's tabs as a sidebar down the window's leading edge, the way Mail, Music and System Settings list
// their places (owner 2026-10-25: the bottom capsule was "a crowded row of overlapping touch-style pills"; after build
// 195 they turned down a bar floating over the list, so nothing here covers content). One row per tab of the tab
// controller: its symbol, its name and its count, the selected one marked, a faint fill under the pointer. ⌘1…⌘9 pick
// the same tabs (View menu). The iPhone and iPad keep the system tab bar.
// [mac-sidebar] Owner 2026-10-31: "you should be able to add more options to the sidebar". It holds every main tab and
// every More page the person adds, no cap of four (`TabOrder.sidebarLimit`), and scrolls when they outgrow the window.
// Edited where it is, the Mac way (`SidebarEditing`): a right click on a row moves it up or down or removes it, a
// right click anywhere (or the + at its foot) adds a page, a row drags to a new place, and More's rows add themselves.
// Owner 2026-10-28: "make the left bar collapsable". It folds to its icons (each names itself under the pointer) with
// the button at its foot or View › Hide Sidebar (⌃⌘S, as in Mail), and stays folded across launches. Not hidden
// outright: the window's close, minimise and zoom buttons sit over its top corner and would land on the list's title.

import UIKit

/// Hold the *selection*, not the pressed appearance. Keyboard/accessibility activations
/// have no tap count and must never pay the double-click delay.
nonisolated enum TasksClick {
    enum Action { case activate, waitForSecondClick, handledByDoubleClick }
    static func action(count: Int, changesPlace: Bool) -> Action {
        if count >= 2 { return .handledByDoubleClick }
        return count == 1 && changesPlace ? .waitForSecondClick : .activate
    }
}

#if targetEnvironment(macCatalyst)
final class MacSidebar: UIView {
    /// In the iPad points the Mac draws at 77 %: 228 at 100 % is about 176 pt on the screen, Mail's sidebar. It grows
    /// with UI Scale (the Mac's text size), less than the text does: the names are short.
    static var width: CGFloat { isCollapsed ? (railDragWidth ?? railWidth) : openWidth }
    /// [sidebar-width] Owner 2026-11-09: "some way to expand that left side menu … give it more room to breathe" (a
    /// chat under a bot showed two words). The open sidebar's edge drags between `narrowestOpen` and `widestOpen`; the
    /// width is kept across launches (in points at 100 %, so UI Scale still grows it), and a window too narrow for it
    /// squeezes it back toward `narrowestOpen` before anything folds.
    static var openWidth: CGFloat {
        fittedOpenWidth(openDragWidth ?? (savedOpenWidth * uiScale).rounded())
    }
    private static func fittedOpenWidth(_ wanted: CGFloat) -> CGFloat {
        let room = windowWidth > 0 ? windowWidth - PaneLayout.minWidth : .greatestFiniteMagnitude
        return max(narrowestOpen, min(wanted, widestOpen, room))
    }
    static var narrowestOpen: CGFloat { (dp(160) + 88 * chrome).rounded() }   // [mac-layout] room for a bot's name and its step
    static var widestOpen: CGFloat { (520 * chrome).rounded() }
    static let openWidthKey = MacSavedWidth.key("HQMacSidebarOpenWidth")
    /// At 100 %: about 220 pt on the screen, matching the airy frosted sidebar proportion. Kept in window points at
    /// UI Scale 100 % (`MacSavedWidth`).
    static let defaultOpenWidth: CGFloat = MacIdiom.pt(286)
    /// The UI Scale percent alone, which a saved width at 100 % is multiplied by.
    static var uiScale: CGFloat { MacGlyph.uiScale }
    static var savedOpenWidth: CGFloat {
        get { storedOpenWidth > 0 ? storedOpenWidth : defaultOpenWidth }
        set { storedOpenWidth = newValue; UserDefaults.standard.set(Double(newValue), forKey: openWidthKey) }
    }
    /// [macpass-sidebar] The sidebar's kept state (open width, folded, named rail) is read from the defaults once a
    /// launch and held here, not read on every layout pass. Another copy of the app on the same Mac (every Debug build
    /// shares one defaults file) folding its sidebar wrote the key under this one, and the next layout pass here (a
    /// sheet opening) gave the strip the rail's width while its rows were still the open sidebar's: names cut to "I"
    /// and "…" behind Bot Info. The strip's width and the rows it holds now always come from the same state.
    /// [slim-rail] One-time default migration to the slim Places rail (Chats + Bots on rail, list column open inside macCanvas).
    private static let slimRailDefaultsKey = "HQMacSlimRailLayoutV2"
    private static let didMigrateSlimRailDefaults: Bool = {
        let defaults = UserDefaults.standard
        if !defaults.bool(forKey: slimRailDefaultsKey) {
            defaults.set(true, forKey: collapsedKey)
            defaults.set(false, forKey: botsInSidebarKey)
            defaults.set(false, forKey: railNamedKey)
            defaults.set(false, forKey: RootSplitController.listHiddenKey)
            defaults.set(true, forKey: slimRailDefaultsKey)
        }
        return true
    }()
    static func ensureSlimRailDefaults() { _ = didMigrateSlimRailDefaults }
    private static var storedOpenWidth = CGFloat(UserDefaults.standard.double(forKey: openWidthKey))
    private static var storedCollapsed: Bool = { _ = didMigrateSlimRailDefaults; return UserDefaults.standard.object(forKey: collapsedKey) == nil ? true : UserDefaults.standard.bool(forKey: collapsedKey) }()
    private static var storedRailNamed: Bool = { _ = didMigrateSlimRailDefaults; return UserDefaults.standard.bool(forKey: railNamedKey) }()
    /// The open sidebar's width while its edge is dragged (nil otherwise).
    private(set) static var openDragWidth: CGFloat?
    /// The window's width at the last layout pass (0 before the first).
    private(set) static var windowWidth: CGFloat = 0
    /// [mac] Stress test 2026-10-28 #64: the sidebar's own scale, the UI Scale percent alone. Through `HQFont.scale` it
    /// took each look's Mac base too (× 1.3 / × 1.15), so it was 248 pt wide in one look and 238 in the other, with
    /// 59 pt rows and ~20 pt names where a Mac sidebar has 28–32 pt rows and 13 pt names. Now both looks match.
    /// [mac-idiom] In design points (`MacIdiom.design`): the sidebar's sizes were tuned on the iPad idiom's 77 %.
    static var chrome: CGFloat { uiScale * MacIdiom.design }
    /// The sidebar's sizes in its own scale (`HQFont.system` multiplies by the look's scale, divided back out here),
    /// never under the Mac's smallest text (Mac polish #54: at 90 % the group headings, a bot's step, the gateway's
    /// name and the ⌘K hint came out at 9 to 9.4 pt on the screen). `legible` false: a mark drawn as text (a news dot).
    static func font(_ size: CGFloat, weight: UIFont.Weight = .regular, legible: Bool = true) -> UIFont {
        let points = legible ? HQFont.legible(size * chrome) : size * chrome
        return HQFont.system(ofSize: points / max(HQFont.scale, 0.01), weight: weight)
    }
    /// [portal] A row's name in Portal: the desktop's rail ink, 72 % at rest and 90 % chosen (`PortalChrome.navInk`);
    /// the label in every other look, and under High Contrast or iOS Increase Contrast.
    static func nameInk(marked: Bool) -> UIColor {
        UIColor { @Sendable traits in
            let label = HQPalette.label.resolvedColor(with: traits)
            let (portal, strong) = ThemeTable.withSet(generation: traits[ThemeGenerationTrait.self]) { ($0.isPortalDesktop, $0.state.contrastApplies) }
            guard portal else { return label }
            let contrast = strong || traits.accessibilityContrast == .high || HQAccessibility.overrides.contrast
            return label.withAlphaComponent(PortalChrome.navInk(active: marked, contrast: contrast))
        }
    }
    /// [portal] `points` on the screen as one of the sidebar's design points: `font` takes sizes tuned on the 77 %
    /// window (`chrome`), in either idiom, so 14 on the screen is 18.2 of them.
    static func onScreen(_ points: CGFloat) -> CGFloat { points / 0.77 }
    /// A group's heading (Pinned, Work, Tools): the scheme's, medium, so section labels stay clearly smaller than the
    /// 15 pt sidebar names in every look, Portal included.
    static var headingFont: UIFont {
        font(sized(13.5, scheme.heading), weight: .medium)
    }
    /// The heading's ink at rest: label 2. [portal] In Portal ink 60 % in dark and 64 % in light (`PortalChrome.groupInk`).
    static let headingInk = UIColor { @Sendable traits in
        let (portal, strong) = ThemeTable.withSet(generation: traits[ThemeGenerationTrait.self]) { ($0.isPortalDesktop, $0.state.contrastApplies) }
        guard portal, !strong, traits.accessibilityContrast != .high, !HQAccessibility.overrides.contrast else {
            return HQPalette.label2.resolvedColor(with: traits)
        }
        return HQPalette.label.resolvedColor(with: traits).withAlphaComponent(PortalChrome.groupInk(dark: traits.userInterfaceStyle == .dark))
    }

    /// How far a name in `font` may shrink to fit (`minimumScaleFactor`): `least`, but never under the Mac's smallest
    /// text (Mac polish #54: the named rail's longer names came to about 9.5 pt on the screen).
    static func shrink(_ font: UIFont, least: CGFloat) -> CGFloat {
        SidebarRules.shrink(pointSize: font.pointSize, least: least, smallest: HQFont.macSmallest)
    }
    static var railWidth: CGFloat { railNamed ? namedRailWidth : compactRailWidth }
    /// [rail-names] Owner 2026-11-02: "some more room on the side ... to fit in the name of each bot underneath", the
    /// rail's edge dragged with the pointer: pushed in, the faces alone (`compactRailWidth`); pulled out a little, it
    /// locks at a width with each name under its face and the places at its foot two across with their names
    /// (`namedRailWidth`). No third width: the sidebar's button still opens the whole sidebar and list.
    static var compactRailWidth: CGFloat {
        // The native buttons span x = 9…69 in Mac window points. Mirror the red button's 9 pt
        // leading margin after the green button; only the selection tile grows with UI Scale.
        let centeredWidth = (69 + 9) / MacTypeSteps.catalyst
        return max(centeredWidth, 2 * contentInset + MacBotsRail.tileSide)
    }
    static var namedRailWidth: CGFloat { max(dp(136), (2 * contentInset + 116 * chrome).rounded()) }
    static let railNamedKey = "HQMacRailNamed"
    static var railNamed: Bool {
        get { storedRailNamed }
        set { storedRailNamed = newValue; UserDefaults.standard.set(newValue, forKey: railNamedKey) }
    }
    /// [rail-names] The rail's width while its edge is dragged (nil otherwise): it follows the pointer, then settles.
    private(set) static var railDragWidth: CGFloat?
    static let collapsedKey = "HQMacSidebarCollapsed"
    /// [bots-place] The slim rail defaults to a Bots button that opens the list beside the sidebar.
    /// Turning on Bots in Sidebar puts the list in the sidebar itself. This choice survives updates.
    static let botsInSidebarKey = "HQMacBotsInSidebar"
    static let botsInSidebarChanged = Notification.Name("HQMacBotsInSidebarChanged")
    private static var storedBotsInSidebar: Bool = { _ = didMigrateSlimRailDefaults; return UserDefaults.standard.bool(forKey: botsInSidebarKey) }()
    static var botsInSidebar: Bool {
        get { storedBotsInSidebar }
        set {
            guard newValue != storedBotsInSidebar else { return }
            storedBotsInSidebar = newValue
            UserDefaults.standard.set(newValue, forKey: botsInSidebarKey)
            NotificationCenter.default.post(name: botsInSidebarChanged, object: nil)
        }
    }
    /// [pinned-only] Owner 2026-11-22: "I'd like to have the ability to pin only certain bots to the sidebar on Mac".
    /// On: the sidebar (open or folded) lists the pinned bots and group chats, and any other only while it wants the
    /// person or is the chat on show (`BotList.pinnedOnly`). Off, as it was: every bot. This Mac only; the pins
    /// themselves are the list's, as on the iPhone.
    static let pinnedOnlyKey = "HQMacSidebarPinnedOnly"
    static let pinnedOnlyChanged = Notification.Name("HQMacSidebarPinnedOnlyChanged")
    private static var storedPinnedOnly = UserDefaults.standard.bool(forKey: pinnedOnlyKey)
    static var pinnedOnly: Bool {
        get { storedPinnedOnly }
        set {
            guard newValue != storedPinnedOnly else { return }
            storedPinnedOnly = newValue
            UserDefaults.standard.set(newValue, forKey: pinnedOnlyKey)
            NotificationCenter.default.post(name: pinnedOnlyChanged, object: nil)
        }
    }
    /// Folded by the person (kept across launches), or by a narrow window (below).
    static var isCollapsed: Bool { savedCollapsed || (narrowWindow && !openedWhileNarrow) }
    private static var savedCollapsed: Bool {
        get { storedCollapsed }
        set { storedCollapsed = newValue; UserDefaults.standard.set(newValue, forKey: collapsedKey) }
    }
    /// [mac] Stress test 2026-10-28 #13: a window too narrow for the open sidebar and two panes folds it to its icons by
    /// itself, as Mail and Finder do, and opens it again once wider; nothing is saved. The button or ⌃⌘S still opens it
    /// meanwhile (`openedWhileNarrow`, until the window is wide again).
    private(set) static var narrowWindow = false
    private static var openedWhileNarrow = false

    /// The window's width changed (RootSplitController's layout pass); true when that folds or opens the sidebar.
    static func windowWidthChanged(_ width: CGFloat) -> Bool {
        let was = isCollapsed
        windowWidth = width
        let narrow = width > 0 && width < narrowestOpen + PaneLayout.minWidth
        if narrow != narrowWindow {
            narrowWindow = narrow
            if !narrow { openedWhileNarrow = false }
        }
        return was != isCollapsed
    }
    /// 36 pt rows at 100 % (28 on the screen, Finder's and Notes'), names 17 pt (13 on the screen). [mac] Stress test #64.
    /// [sidebar-tidy] Owner 2026-11-10 liked the tidied sidebar (shorter rows): 40 → 36, and Theme › Density › Compact
    /// reaches the places and Tools too (32, the bots' compact rows): it had stopped at the bots, so in Compact the
    /// bots' rows were 32 and every row under them 40.
    /// [sidebar-feel] 37, not 36: with the 2 pt between rows a row takes 39 pt, a whole 30 px on the screen (the Mac
    /// draws this app at 77 %). At 38 pt the rows fell 29.26 px apart, so each row's icon and name landed on a
    /// different part of a pixel: names 12 px tall in one row and 13 in the next, gaps of 29, 30 and 30.5.
    static var openRowHeight: CGFloat { ((Density.compact ? scheme.placeRowCompact : tidy ? scheme.placeRow : 40) * chrome).rounded() }
    /// [sidebar-size] Owner 2026-11-10 ("just get it all sized properly"): one of the sidebar's sizes, `was` before
    /// and `now`. The pages beside it and the Settings window's own sidebar draw their text at 15 pt on the screen;
    /// here the places' names were 13, the group headings 10.4 and Search 12. Now the places' and New Bot's names are
    /// 15 (as the bots'), the headings 11 (macOS's own sidebar headings), Search 13, and no word is under 11.
    static func sized(_ was: CGFloat, _ now: CGFloat) -> CGFloat { tidy ? now : was }
    /// The places' names: 19.5 here is 15 pt on the screen (Compact a step under, as the bots'), honored in Portal too
    /// so sidebar names never drop below the owner's 15 pt minimum (`SidebarType.shipping`).
    static var placeSize: CGFloat {
        sized(17, Density.compact ? scheme.rowCompact : scheme.row)
    }
    /// [sidebar-type] The sidebar's sizes and weights, today's or the native scheme (`SidebarType`).
    static var scheme: SidebarType { SidebarType.active }
    /// For before-and-after pictures: `-HQDebugSidebarTidy NO` draws the rows as they were (Debug builds only).
    static var tidy: Bool {
        #if DEBUG
        if UserDefaults.standard.object(forKey: "HQDebugSidebarTidy") != nil { return UserDefaults.standard.bool(forKey: "HQDebugSidebarTidy") }
        #endif
        return true
    }
    static var rowHeight: CGFloat { isCollapsed ? (48 * chrome).rounded() : openRowHeight }
    /// [rail-names] A place at the named rail's foot: its icon with its name under it.
    static var namedRowHeight: CGFloat { (62 * chrome).rounded() }
    /// The tab icons: 16 pt beside their names (Mail's). [mac] Owner 2026-10-29 on 452: "when the sidebar is minimized,
    /// the icons are too small": folded, the icon is all the row has, so it is drawn at the size of the bars' own
    /// buttons (22 pt) in a taller row.
    /// [mac-polish-1209] On a whole point: 18 × 0.77 drew the icons at 13.86 pt, their strokes split over two pixels.
    static func iconSize(folded: Bool) -> CGFloat { glyphPoints((folded ? 22 : sized(16, scheme.icon)) * chrome) }   // [sidebar-size] beside 15 pt names
    /// [mac] Mac polish #53: the open sidebar's icon column and where its names start after it, which the bots' rows
    /// share (`MacRailHead`): the bots' names started about 4 pt further in than the places' below them.
    /// [breathing-room] 12 inside the row (was 10): a face sat 6 pt inside the selected row's pill on the screen.
    static let iconLeading: CGFloat = MacCanvas.selectionInset
    /// [mac-polish-1209] An even width, so the column's centre (where the faces and icons centre) is a whole point: at
    /// 21 a 26 pt face started half a pixel in and every face had a soft rim on a 1x screen.
    static var iconColumn: CGFloat { (iconSize(folded: false) * 1.5 / 2).rounded() * 2 }
    static var labelLeading: CGFloat { iconLeading + iconColumn + 10 }
    /// [sidebar-feel] Owner 2026-11-13: the sidebar "feels off … I can't put my finger on it". Measured on the screen,
    /// its left edges nearly lined up and didn't: faces at 13 px, group headings at 15, the places' icons at 16 to 19,
    /// New Bot's + at 20; names at 47 (bots) and 44 (places, New Bot). Now there are four lines and everything sits on
    /// one: the rows' own edge (Search, a row's mark), `contentLeading` (the faces' left edge: headings, the foot's
    /// line, an empty section's hint), the icon column's centre (faces, icons, New Bot's +) and the name column
    /// (`MacBotsRail.nameLeading`). At the trailing end, chevrons, counts and "Working…" end `edgeInset` in.
    static var contentLeading: CGFloat { iconLeading + iconColumn / 2 - MacBotsRail.rowFace / 2 }
    /// Leading inset of project rows nested under Sessions: aligned with the parent icon's centre (one nested step
    /// past `iconLeading`, rather than `MacBotsRail.nameLeading`) so folder and project names keep generous room.
    static var projectRowIndent: CGFloat { (iconLeading + iconColumn / 2).rounded() }
    static let edgeInset: CGFloat = MacCanvas.selectionInset   // [breathing-room] as the leading side
    /// The nearest whole device pixel. [mac-polish-1209] It was the nearest half point, which is half a pixel on a 1x
    /// screen: an edge there is smeared over two rows. Half points still on a Retina screen.
    static func half(_ value: CGFloat) -> CGFloat { (value * pixelScale).rounded() / pixelScale }
    /// [mac-polish-1209] The screen's pixels per point (1 on a non-Retina screen, 2 on Retina): the same cached
    /// value `dp()` steps on, so the sidebar and everything else agree.
    static var pixelScale: CGFloat { MacIdiom.backing }
    /// [mac-polish-1209] A symbol's point size on a whole point (× 0.77 left them at 11.55 and 13.86, strokes split
    /// over two pixels).
    static func glyphPoints(_ value: CGFloat) -> CGFloat { max(1, value.rounded()) }
    /// [mac-polish-1209] The gap between two rows: 2 whole points on every screen. It was dp(2), 1.5 pt before dp()
    /// followed the screen (a half point at 1x, so rows stepped 37, 38, 37 px down the sidebar); dp(2) is now 2 at 1x
    /// but still 1.5 on Retina, so this fixes it at 2 for both (Retina rows sit 0.5 pt further apart than before).
    nonisolated static var rowGap: CGFloat { max(1, (2 * MacIdiom.design).rounded()) }
    /// [Mac AAA 2026-11-16] The sidebar's quietest words and marks (the ⌘K hint, a heading's chevron at rest, an empty
    /// section's hint). Label 3 measured 2.1:1 on the iOS look's light panel (2.6:1 dark), short of the owner's "well
    /// above 2:1" for the sidebar's dim text; half the label's ink is about 3.3:1 light and 3.9:1 dark, still a clear
    /// step under label 2 (5.7:1), which "Search" and the headings keep.
    nonisolated static let quietInk = UIColor { @Sendable traits in HQPalette.label.resolvedColor(with: traits).withAlphaComponent(0.56) }
    /// The faint fill under the pointer, on every row of the sidebar.
    /// [Mac AAA 2026-11-16] The app's shared row hover (`MacHover.rowFill`: the same 5 %, twice as deep under Increase
    /// Contrast), not a copy of its own.
    static var rowHover: UIColor { MacHover.rowFill }
    /// [sidebar-feel] How long the sidebar's own moves take: a group's rows closing up, Tools folding, the list
    /// scrolling to the open row. They all snapped.
    static let glide: TimeInterval = HQMotion.pane   // [Mac AAA 2026-11-16] the app's one timing for a travelling edge
    static var headingHeight: CGFloat { (30 * chrome).rounded() }
    /// 5 px on the screen (the Mac draws this app at 77 %): rows whose tops are a whole number of these apart are
    /// drawn exactly alike. A place row and its gap take six (39 pt, 30 px), a bot row seven (45.5 pt, 35 px).
    static let gridStep: CGFloat = MacIdiom.half(6.5)
    /// [sidebar-feel] The gap over a group's heading: the least that puts the heading and the gap under it on whole
    /// steps (2.5 pt), so the rows after a heading are drawn as the rows before it. It was 2 over a group of bots
    /// and 10 over Tools, so from a group's last row to the next heading measured 31, 32 or 35 px down the one
    /// sidebar; now every heading sits the same way, and the room Tools gives up pays for the place rows' extra
    /// point each (`openRowHeight`): the sidebar is no taller than it was.
    /// [sidebar-intent] And one step more (5 px): a heading sat as far from the group above it as two rows sit from
    /// each other, so "Tools" read as one more row of the places, not as the name of what follows.
    /// [mac-polish-1209] And about 12 pt more (`headingRoom`): 17 px over a heading against 14 under it, the groups ran
    /// together (Finder's sidebar keeps about 28 over, 13 under).
    static var aboveHeading: CGFloat { ((headingHeight + rowGap) / gridStep).rounded(.up) * gridStep - headingHeight + sectionBreak + headingRoom }
    /// [mac-polish-1209] The room over a group's heading beyond `sectionBreak`, a whole number of points.
    static var headingRoom: CGFloat { (12 / MacIdiom.design * chrome).rounded() }
    /// [sidebar-intent] Owner 2026-11-13: "make it all feel more intentional". What a break between two parts of the
    /// sidebar adds over the gap between two rows, the same everywhere: over a group's heading, and over the bar at
    /// the foot (the gateway's name sat a row's pitch under the last Tool, as if it were one).
    static let sectionBreak: CGFloat = gridStep

    /// [icon-study] Owner 2026-11-03: "between the sessions icon, the jobs icon, and the Kanban, they don't feel like they're
    /// sized properly". Measured drawn alone (`-HQDebugIconInk`), folded at 22 pt: Sessions' two bubbles filled 31 × 25 of
    /// the 33 pt box (the most of any place), the drawn Kanban 25.6 × 25.6 at a 1.9 pt line (SF Symbols' regular line is
    /// about 1.5 there) and Bots the same line. So Sessions is drawn at 88 %, Kanban and Tiles (31 pt wide) at 90 %, and both drawn glyphs at
    /// SF's line, which puts every place's ink box within about 6 % of Jobs' and Artifacts' (`docs/mac.md`).
    static func rowIcon(_ image: UIImage?, folded: Bool) -> (image: UIImage?, pointSize: CGFloat) {
        let size = iconSize(folded: folded)
        if image === TabIcons.kanban { return (TabIcons.kanban(pointSize: size * 0.9, line: 0.07), size) }
        if image === TabIcons.bot { return (TabIcons.bot(pointSize: size, line: 0.07), size) }
        let drawn = TabIcons.redrawn(image, pointSize: size) ?? image
        let scale = TabIcons.symbolName(of: drawn).flatMap { opticalScale[$0] } ?? 1
        return (drawn, glyphPoints(size * scale))   // [mac-polish-1209] whole point (× 0.88 left 12.32)
    }
    private static let opticalScale: [String: CGFloat] = ["bubble.left.and.bubble.right": 0.88, "rectangle.3.group": 0.9]
    /// [mac-ui-audit 2026-12-04] The weight a row's symbol is drawn at. Jobs' calendar (its grid of dots) and Artifacts'
    /// two framed pictures carry far more ink than the outlines beside them at the same size, so at 77 % they read as
    /// bold; a step lighter evens them with Sessions, Favorites and Files.
    static func rowIconWeight(_ image: UIImage?) -> UIImage.SymbolWeight {
        TabIcons.symbolName(of: image).map { lighterIcons.contains($0) } == true ? .light : .regular
    }
    private static let lighterIcons: Set<String> = ["calendar.badge.clock", "photo.on.rectangle"]
    /// The rows' own edge from the strip's (where a selected row's pill starts). [breathing-room] 12 (`MacCanvas
    /// .selectionInset`), was 10: the pill stood 8 pt from the window's edge on the screen.
    static let inset: CGFloat = MacCanvas.selectionInset
    /// Clear of the window's close, minimise and zoom buttons, which sit over the top-left corner.
    static let topRoom: CGFloat = MacIdiom.pt(60)
    /// [rail-top] Search and New Chat start `topRoom` down from the sidebar's own top, not its safe area: the Mac's safe
    /// area starts 41 pt down (the window's title strip), which left an empty dark band above the top head (owner
    /// 2026-11-03: "there is black bar that prevents it"). [Mac UI check 2026-11-13] They no longer scroll: the rows'
    /// list starts under them (`toolsTop`).

    private weak var tabs: MainTabController?
    /// [mac-sidebar] The rows scroll once there are more than the window's height holds.
    private let scroll = UIScrollView()
    private let stack = UIStackView()
    private var rows: [Row] = []
    /// [bots-rail] The bots' heads fill the scrolling part (`stack`); the places and Tools sit at the foot (owner 2026-11-04).
    private let foot = UIStackView()
    /// Mac polish #5: the foot in a list of its own, whole while the window has room for it and the bots' least
    /// (`botsMinHeight`), scrolling in a short window: there the bots and Search shrank to nothing and the foot's last
    /// rows were drawn over each other.
    private let footScroll = UIScrollView()
    private var botsRoom: NSLayoutConstraint!
    /// The foot's list drawn whole (Mac polish #5); in the folded rail it outranks the bots' room (`rebuild`).
    private var footWhole: NSLayoutConstraint!
    /// The foot's line, fixed between the two lists: the foot's rows scroll under it, not the line with them (a
    /// sliver of Sessions showed under New Bot with no line once the foot had scrolled).
    private let footEdge = UIView()
    private var footEdgeHeight: NSLayoutConstraint!
    private var footBottom: NSLayoutConstraint!
    /// [sidebar-usage] What is left on each plan, between the foot's rows and its buttons (`MacSidebarUsage`): bars
    /// open, rings folded. No height at all with nothing to show.
    private let usage = MacSidebarUsage()
    private var usageGap: NSLayoutConstraint!
    private var usageEmpty: NSLayoutConstraint!
    /// The window is tall enough for the block beside everything else at the foot.
    private var usageFits = true
    private var heads: [String: MacRailHead] = [:]
    /// [spring-drop] Files dragged in from the Finder: a bot's row (its own chat) or a chat under it, held under them,
    /// opens beside the sidebar.
    private lazy var fileDrop: SessionFileDrop = {
        let drop = SessionFileDrop(list: scroll)
        drop.target = { [weak self] point in self?.fileDropTarget(at: point) }
        return drop
    }()

    private func fileDropTarget(at point: CGPoint) -> SessionFileDrop.Target? {
        let hit: (UIView) -> Bool = { [scroll] view in
            !view.isHidden && view.window != nil && view.convert(view.bounds, to: scroll).contains(point)
        }
        if let row = chatRows.values.first(where: hit), let session = row.session {
            return SessionFileDrop.Target(key: "chat:" + row.bot + "\u{1F}" + session.id, view: row, cornerRadius: dp(8),
                                          chat: .session(profile: session.profile, id: session.id),
                                          open: { [weak self, weak row] in
                                              guard let self, let row, let tabs = self.tabs else { return }
                                              self.showBots(marking: row.bot + "\u{1F}" + session.id)
                                              tabs.botsViewController.openRailChat(session)
                                          })
        }
        if let head = heads.values.first(where: hit), let bot = head.item.bot {
            return SessionFileDrop.Target(key: "bot:" + bot.id, view: head, cornerRadius: dp(8), chat: .botChat(profile: bot.id),
                                          open: { [weak self] in self?.openBotChat(bot.id) })
        }
        return nil
    }
    /// [chats-under] The chats under the bot rows (and their "N more"), by bot id + U+001F + session id (or "more").
    private var chatRows: [String: MacSidebarChat] = [:]
    /// [1A] Foldable Projects nested directly under the Sessions row in the open Mac sidebar.
    static let sessionsProjectsFoldKey = "hq.macSidebar.sessionsProjectsFolded"
    private let sessionsProjectsStack: UIStackView = {
        let stack = UIStackView()
        stack.axis = .vertical
        stack.spacing = MacSidebar.rowGap   // [mac-polish-1209] a whole pixel, as the other rows
        return stack
    }()
    private var sessionsProjectRows: [MacSidebarProjectRow] = []
    private var browsingProjects = false
    private var lastSessionsProjectsSignature = ""
    private var sessionsProjectsFolded: Bool {
        get { UserDefaults.standard.bool(forKey: Self.sessionsProjectsFoldKey) }
        set { UserDefaults.standard.set(newValue, forKey: Self.sessionsProjectsFoldKey) }
    }
    /// The last shortcut being removed must clear the rail even with all automatic modes off.
    var hasChatRows: Bool { !chatRows.isEmpty }
    private var chatsToken: [NSObjectProtocol] = []
    private var railAdd: MacRailAdd?
    /// [mac-layout] The bots, under the places in both widths (owner 2026-11-03 "I like the bots in the sidebar"): heads
    /// on the rail, rows with names and group headings open. Its own stack, so a roster change redraws only it.
    private let botsStack = UIStackView()
    private var botsSignature = ""
    /// [sidebar-feel] The groups' headings by their fold key, kept between roster changes as the heads are: a click
    /// turns the heading's own chevron, and the rows under it glide from where they were.
    private var headings: [String: MacSidebarHeading] = [:]
    private weak var toolsHeading: MacSidebarHeading?
    private weak var moreToolsButton: UIButton?
    private static let toolsExpandedKey = "HQMacSidebarToolsExpanded"
    private static let pinnedToolsCount = 4
    private static var toolsExpanded: Bool {
        get { UserDefaults.standard.bool(forKey: toolsExpandedKey) }
        set { UserDefaults.standard.set(newValue, forKey: toolsExpandedKey) }
    }
    /// When the sidebar came on show: its lists glide to a row only once it has been up a moment (`glidesScroll`).
    private var shownAt: CFTimeInterval = .greatestFiniteMagnitude
    /// HeroSpace-inspired open sidebar header: traffic-light-aligned Search/Compose icons + Workspace/Gateway Switcher pill.
    private var openHeader: MacSidebarHeader?
    /// Scroll top constraint anchored to `openHeader` (open) or `topAnchor` (collapsed rail).
    private var scrollTop: NSLayoutConstraint?
    /// The head whose chat is on show beside the rail, by `MacBotsRail.Item.key` (`MainTabController.paneSelectionChanged`).
    private var openHead: String?
    /// Watch on the saved gateways for the foot's gateway line and switcher.
    private var gatewayWatch: (token: UUID, gateways: any GatewayAccounts)?
    private var badgeWatch: [NSKeyValueObservation] = []
    private var sceneTokens: [NSObjectProtocol] = []
    private var themeToken: NSObjectProtocol?
    // [refine 2026-12-08] The floating glass panel, its tint, the strip's colour read from the page beside it and
    // the hidden line at the strip's edge are deleted: none drew since the owner's 2026-11-09 choice of one plain
    // strip ("let's just do it where it's a solid color for that entire section … keep it simple"). The sidebar is
    // clear over the window's own shell (`MacGlassShell`) and that is its only surface.
    private var stackLeading: NSLayoutConstraint!
    private var stackTrailing: NSLayoutConstraint!
    private var toggleBottom: NSLayoutConstraint!
    /// Where the bots' list began before Search and New Chat moved above it: under the window's close, minimise
    /// and zoom buttons (`layoutSubviews` measures the list's room from here).
    static let rowsTop: CGFloat = MacIdiom.pt(40)
    /// The rows' and the toggle's gap from the strip's edges.
    static var contentInset: CGFloat { inset }
    private let toggle = UIButton(type: .system).hqPad()
    /// The + button at the foot opens the list of destinations to add.
    private let addButton = UIButton(type: .system).hqPad()
    private var addTrailing: NSLayoutConstraint!
    private var addSize: [NSLayoutConstraint] = []
    /// The foot's gear: Settings in its window (⌘,). Owner 2026-11-07: "I don't see where I can access More or Settings":
    /// with More dissolved on the Mac (its setup pages are in the Settings window), only the menu bar opened it. Beside
    /// the + open; above the toggle folded.
    private let settingsButton = UIButton(type: .system).hqPad()
    /// [sidebar-tidy] Owner 2026-11-10 (the tidied mockup): the foot says where the app is connected, a state dot and
    /// the gateway's name between the sidebar button and the gear (open only; the rail has no room for words).
    private let gatewayDot = UIView()
    private let gatewayName = UILabel()
    private let gatewayTip = UIToolTipInteraction()
    private var gatewayLeading: NSLayoutConstraint!
    /// [gateway-foot] Owner 2026-11-16: the gateway switcher at the open sidebar's top showed the gateway a second time
    /// (the foot already named it with its dot), "move that to the bottom … so we can move the rest of the contents of
    /// the sidebar up". With more than one gateway the foot's line is the switcher now: the up-down chevrons of a pop-up
    /// after the name, a news dot when another gateway has news, and a click opens the same Gateways menu. The open
    /// sidebar's rows start at `topRoom` again; the folded rail (no room for words at its foot) keeps its switcher on top.
    private let gatewayLine = UIStackView()
    private let gatewayArrows = UIImageView()
    private let gatewayNews = UIView()
    private let gatewayButton = UIButton(type: .custom).hqPad()
    /// Compact centered gateway status dot shown in the slim folded rail above Settings.
    private let railGatewayButton = UIButton(type: .custom).hqPad()
    private let railGatewayDot = UIView()
    private let railGatewayTip = UIToolTipInteraction()
    private var railGatewayActive: [NSLayoutConstraint] = []
    /// Crisp 1 px hairline separating the scrolled places/Tools list from the bottom status & action bar.
    private let footerBarRule = UIView()
    private var footerBarRuleHeight: NSLayoutConstraint!
    static let connectionChanged = Notification.Name("HQMacSidebarConnectionChanged")
    private var connectionToken: NSObjectProtocol?
    private var allGatewaysToken: NSObjectProtocol?
    private var gatewayGroupsToken: NSObjectProtocol?
    /// [all-gateways] Latest multi-gateway roster snapshot rendered in the sidebar (nil when All Gateways mode is off).
    private var unifiedRoster: UnifiedGatewayRoster?
    private var settingsSize: [NSLayoutConstraint] = []
    private var settingsBesideAdd: [NSLayoutConstraint] = []
    private var settingsAboveToggle: [NSLayoutConstraint] = []
    private var footAboveToggle: NSLayoutConstraint!
    private var footAboveSettings: NSLayoutConstraint!
    /// [mac-sidebar] Where a dragged row would land.
    private let dropLine = UIView()
    private var toggleLeading: NSLayoutConstraint!
    private var toggleCentre: NSLayoutConstraint!
    private var toggleSize: [NSLayoutConstraint] = []
    /// [rail-names] The folded rail's edge: dragged, it widens to show the names or narrows to the faces alone.
    private let railGrip = UIView()
    private var railDragStart: CGFloat = 0
    private var railGripHovered = false
    private var botsChangedPending = false
    private var lastSettingsDot: (shown: Bool, spoken: String?)?
    private struct FadeKey: Equatable {
        var bounds: CGRect
        var top: CGFloat
        var bottom: CGFloat
        var gone: CGFloat
        var active: Bool
    }
    private var lastBotsFadeKey: FadeKey?
    private var lastFootFadeKey: FadeKey?
    /// Owner 2026-11-04 (the folded sidebar): the rows ran into the sidebar button, the last bot cut off on its edge. A
    /// gap above the button, and while more rows lie below, the list fades out into it instead of stopping on a hard line.
    private let fade = CAGradientLayer()
    private let footFade = CAGradientLayer()   // Mac polish #5: the foot's list, when it scrolls
    private static let fadeHeight = SidebarRules.fadeHeight
    private var scrollWatch: [NSKeyValueObservation] = []

    init(tabs: MainTabController) {
        self.tabs = tabs
        super.init(frame: .zero)
        accessibilityIdentifier = "mac-sidebar"
        accessibilityTraits = .tabBar
        accessibilityContainerType = .semanticGroup
        stack.axis = .vertical
        stack.spacing = Self.rowGap   // [mac-polish-1209] 2 whole points on every screen (see `rowGap`)
        stack.translatesAutoresizingMaskIntoConstraints = false
        scroll.translatesAutoresizingMaskIntoConstraints = false
        scroll.showsHorizontalScrollIndicator = false
        // Owner 2026-11-03: the scroll bar ran through the open bot's selection box ("We cannot have UI elements
        // overlap like that"). The rows still scroll with the wheel or trackpad, and the open one scrolls into view.
        scroll.showsVerticalScrollIndicator = false
        scroll.alwaysBounceVertical = false
        scroll.contentInsetAdjustmentBehavior = .never
        // [rail-top] No scroll edge effect: on the Mac's dark glass its fade read as a black band over the top row.
        scroll.topEdgeEffect.isHidden = true
        scroll.bottomEdgeEffect.isHidden = true
        scroll.delaysContentTouches = false   // a click marks its row at once, as before the rows could scroll
        scroll.backgroundColor = .clear
        scroll.accessibilityIdentifier = "mac-sidebar.rows"
        scroll.addSubview(stack)
        scroll.contentInset.bottom = 6
        scrollWatch = [scroll, footScroll].flatMap { list in [
            list.observe(\.contentOffset, options: []) { [weak self] _, _ in MainActor.assumeIsolated { self?.placeFade(); MacRailPeek.shared.follow() } },
            list.observe(\.contentSize, options: []) { [weak self] _, _ in MainActor.assumeIsolated { self?.placeFade() } },
        ] }
        botsStack.axis = .vertical
        botsStack.spacing = Self.rowGap   // [mac-polish-1209]
        botsStack.accessibilityIdentifier = "mac-sidebar.bots"
        foot.axis = .vertical
        foot.spacing = Self.rowGap   // [mac-polish-1209]
        foot.translatesAutoresizingMaskIntoConstraints = false
        foot.accessibilityIdentifier = "mac-sidebar.foot"
        footScroll.translatesAutoresizingMaskIntoConstraints = false
        footScroll.showsVerticalScrollIndicator = false   // as the bots' list: no bar through the rows' marks
        footScroll.showsHorizontalScrollIndicator = false
        footScroll.alwaysBounceVertical = false
        footScroll.contentInsetAdjustmentBehavior = .never
        footScroll.topEdgeEffect.isHidden = true
        footScroll.bottomEdgeEffect.isHidden = true
        footScroll.delaysContentTouches = false
        footScroll.backgroundColor = .clear
        footScroll.accessibilityIdentifier = "mac-sidebar.foot-rows"
        footScroll.addSubview(foot)
        dropLine.isHidden = true
        dropLine.isUserInteractionEnabled = false
        scroll.addSubview(dropLine)
        addSubview(scroll)
        addSubview(footScroll)
        footEdge.translatesAutoresizingMaskIntoConstraints = false
        footEdge.isUserInteractionEnabled = false
        footEdge.clipsToBounds = true
        addSubview(footEdge)
        usage.translatesAutoresizingMaskIntoConstraints = false
        usage.onOpen = { [weak self] source in self?.openUsage(from: source) }
        addSubview(usage)
        toggle.translatesAutoresizingMaskIntoConstraints = false
        toggle.isPointerInteractionEnabled = true
        // [sidebar-feel] Foot icon buttons match the sidebar chrome's rounded-square hover (never jumping circle ↔ square).
        let footOutline: (UIButton) -> Void = { button in
            PointerEffects.outline(button) { [weak button] in
                guard let button else { return nil }
                let box = button.bounds
                guard box.width > 0, box.height > 0 else { return nil }
                let radius = Self.isCollapsed ? MacBotsRail.tileRadius : HQShape.radius(MacRadius.control, .control)
                return PointerEffects.Outline(rect: box, radius: radius)
            }
        }
        footOutline(toggle)
        toggle.accessibilityIdentifier = "mac-sidebar.toggle"
        toggle.addAction(UIAction { [weak self] _ in self?.toggleCollapsed() }, for: .touchUpInside)
        addSubview(toggle)
        addButton.translatesAutoresizingMaskIntoConstraints = false
        addButton.isPointerInteractionEnabled = true
        footOutline(addButton)
        addButton.accessibilityIdentifier = "mac-sidebar.add"
        addButton.accessibilityLabel = "New Bot or Add to Sidebar"
        addButton.toolTip = "New Bot or Add to Sidebar"
        addButton.showsMenuAsPrimaryAction = true
        addButton.menu = UIMenu(children: [UIDeferredMenuElement.uncached { [weak self] done in
            var groups: [UIMenuElement] = []
            if let compose = self?.tabs?.botsViewController.organizer?.composeMenu(), !compose.isEmpty {
                groups.append(UIMenu(options: .displayInline, children: compose))
            }
            groups.append(UIMenu(title: "Add to Sidebar", options: .displayInline, children: SidebarEditing.addMenuItems()))
            done(groups)
        }])
        addSubview(addButton)
        settingsButton.translatesAutoresizingMaskIntoConstraints = false
        settingsButton.isPointerInteractionEnabled = true
        footOutline(settingsButton)
        settingsButton.accessibilityIdentifier = "mac-sidebar.settings"
        settingsButton.accessibilityLabel = "Settings"
        settingsButton.toolTip = KeyCommands.tooltip("Settings", for: KeyCommands.settings)
        settingsButton.addAction(UIAction { _ in MacSettingsWindow.toggle() }, for: .touchUpInside)
        addSubview(settingsButton)
        gatewayDot.translatesAutoresizingMaskIntoConstraints = false
        gatewayDot.isUserInteractionEnabled = false
        gatewayDot.layer.cornerRadius = dp(4)
        gatewayName.translatesAutoresizingMaskIntoConstraints = false
        gatewayName.lineBreakMode = .byTruncatingTail
        gatewayName.accessibilityIdentifier = "mac-sidebar.gateway"
        gatewayName.isUserInteractionEnabled = true   // its tooltip
        gatewayName.addInteraction(gatewayTip)
        // [gateway-foot] The name, then (more than one gateway) the pop-up's chevrons and the news dot, as one line.
        gatewayArrows.contentMode = .center
        gatewayArrows.isUserInteractionEnabled = false
        gatewayArrows.setContentHuggingPriority(.required, for: .horizontal)
        gatewayArrows.setContentCompressionResistancePriority(.required, for: .horizontal)
        gatewayNews.isUserInteractionEnabled = false
        gatewayNews.layer.cornerRadius = dp(4)
        gatewayNews.widthAnchor.constraint(equalToConstant: dp(6)).isActive = true
        gatewayNews.heightAnchor.constraint(equalToConstant: dp(6)).isActive = true
        gatewayLine.axis = .horizontal
        gatewayLine.alignment = .center
        gatewayLine.spacing = dp(4)
        gatewayLine.translatesAutoresizingMaskIntoConstraints = false
        [gatewayName, gatewayArrows, gatewayNews].forEach(gatewayLine.addArrangedSubview)
        gatewayButton.translatesAutoresizingMaskIntoConstraints = false
        gatewayButton.isPointerInteractionEnabled = true
        gatewayButton.showsMenuAsPrimaryAction = true
        gatewayButton.accessibilityIdentifier = "mac-sidebar.gateway-switcher"
        gatewayButton.accessibilityHint = "Shows your gateways."
        gatewayButton.menu = UIMenu(title: "Gateways", children: [UIDeferredMenuElement.uncached { [weak self] done in
            done(self?.tabs?.botsViewController.gatewaySwitcher?.menu([]).children ?? [])
        }])
        gatewayButton.isHidden = true
        PointerEffects.outline(gatewayButton) { [weak gatewayButton] in
            guard let gatewayButton else { return nil }
            let box = gatewayButton.bounds
            guard box.width > 0, box.height > 0 else { return nil }
            return PointerEffects.Outline(rect: box, radius: HQShape.radius(MacRadius.control, .control), strong: false)
        }
        addSubview(gatewayDot)
        addSubview(gatewayLine)
        addSubview(gatewayButton)
        railGatewayButton.translatesAutoresizingMaskIntoConstraints = false
        railGatewayButton.isPointerInteractionEnabled = true
        railGatewayButton.showsMenuAsPrimaryAction = true
        railGatewayButton.accessibilityIdentifier = "mac-sidebar.rail-gateway"
        railGatewayButton.addInteraction(railGatewayTip)
        railGatewayButton.menu = UIMenu(title: "Gateways", children: [UIDeferredMenuElement.uncached { [weak self] done in
            done(self?.tabs?.botsViewController.gatewaySwitcher?.menu([]).children ?? [])
        }])
        PointerEffects.outline(railGatewayButton) { [weak railGatewayButton] in
            guard let railGatewayButton, railGatewayButton.bounds.width > 0, railGatewayButton.bounds.height > 0 else { return nil }
            return PointerEffects.Outline(rect: railGatewayButton.bounds, radius: MacBotsRail.tileRadius, strong: false)
        }
        railGatewayDot.translatesAutoresizingMaskIntoConstraints = false
        railGatewayDot.isUserInteractionEnabled = false
        railGatewayDot.layer.cornerRadius = dp(4)
        railGatewayButton.addSubview(railGatewayDot)
        NSLayoutConstraint.activate([
            railGatewayDot.widthAnchor.constraint(equalToConstant: dp(8)),
            railGatewayDot.heightAnchor.constraint(equalToConstant: dp(8)),
            railGatewayDot.centerXAnchor.constraint(equalTo: railGatewayButton.centerXAnchor),
            railGatewayDot.centerYAnchor.constraint(equalTo: railGatewayButton.centerYAnchor),
        ])
        railGatewayButton.isHidden = true
        addSubview(railGatewayButton)
        footerBarRule.translatesAutoresizingMaskIntoConstraints = false
        footerBarRule.isUserInteractionEnabled = false
        addSubview(footerBarRule)
        footerBarRuleHeight = footerBarRule.heightAnchor.constraint(equalToConstant: HQShape.pixel(traitCollection.displayScale))
        // [sidebar-feel] The gateway's name in the name column, under the bots' and places' names (it started 2 pt
        // right of them), its dot before it. Short of required: folded, the name is hidden and has no room.
        gatewayLeading = gatewayLine.leadingAnchor.constraint(equalTo: leadingAnchor, constant: Self.contentInset + MacBotsRail.nameLeading)
        gatewayLeading.priority = .required - 1
        NSLayoutConstraint.activate([
            // [mac-polish-1209] The same inset both sides as the line over the foot's places (`MacRailLine`, wide):
            // the two rules ran 12 to 219 and 18 to 211 px in the Desktop Look.
            footerBarRule.leadingAnchor.constraint(equalTo: leadingAnchor, constant: Self.contentInset + MacRailLine.wideInset),
            footerBarRule.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -(Self.contentInset + MacRailLine.wideInset)),
            footerBarRule.bottomAnchor.constraint(equalTo: toggle.topAnchor, constant: -dp(6)),
            footerBarRuleHeight,
            gatewayDot.widthAnchor.constraint(equalToConstant: dp(7)), gatewayDot.heightAnchor.constraint(equalToConstant: dp(7)),
            gatewayDot.trailingAnchor.constraint(equalTo: gatewayLine.leadingAnchor, constant: -dp(6)),
            gatewayDot.centerYAnchor.constraint(equalTo: toggle.centerYAnchor),
            gatewayLeading,
            gatewayLine.centerYAnchor.constraint(equalTo: toggle.centerYAnchor),
            gatewayLine.trailingAnchor.constraint(lessThanOrEqualTo: settingsButton.leadingAnchor, constant: -dp(6)),
            // The switcher's click and hover: from just before the dot to just past the line, the foot's buttons' height.
            gatewayButton.leadingAnchor.constraint(equalTo: gatewayDot.leadingAnchor, constant: -dp(6)),
            gatewayButton.trailingAnchor.constraint(equalTo: gatewayLine.trailingAnchor, constant: dp(6)),
            gatewayButton.centerYAnchor.constraint(equalTo: toggle.centerYAnchor),
            gatewayButton.heightAnchor.constraint(equalTo: toggle.heightAnchor),
        ])
        connectionToken = NotificationCenter.default.addObserver(forName: Self.connectionChanged, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.showGateway()
                SidebarUsageStore.shared.refresh(reason: .initial)   // signed in, or another gateway: its own plans
            }
        }
        allGatewaysToken = NotificationCenter.default.addObserver(forName: AllGatewaysMode.didChange, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.showGateway()
                self?.botsChanged()
            }
        }
        gatewayGroupsToken = NotificationCenter.default.addObserver(forName: GatewayGroupPrefs.didChange, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.botsChanged() }
        }
        railGrip.accessibilityIdentifier = "mac-sidebar.rail-edge"
        railGrip.addGestureRecognizer(MacGripPan(target: self, action: #selector(railDragged(_:))))
        railGrip.addGestureRecognizer(UIHoverGestureRecognizer(target: self, action: #selector(railHovered(_:))))
        let reset = UITapGestureRecognizer(target: self, action: #selector(openWidthReset))
        reset.numberOfTapsRequired = 2
        railGrip.addGestureRecognizer(reset)
        addSubview(railGrip)
        toggleLeading = toggle.leadingAnchor.constraint(equalTo: leadingAnchor, constant: Self.contentInset)
        addTrailing = addButton.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -Self.contentInset)
        stackLeading = scroll.leadingAnchor.constraint(equalTo: leadingAnchor, constant: Self.contentInset)
        stackTrailing = scroll.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -Self.contentInset)
        toggleBottom = toggle.bottomAnchor.constraint(equalTo: safeAreaLayoutGuide.bottomAnchor, constant: -Self.contentInset)
        toggleCentre = toggle.centerXAnchor.constraint(equalTo: centerXAnchor)
        // [sidebar-usage] The usage block ends above the footer hairline so scrolled rows never ghost behind footer icons.
        footBottom = usage.bottomAnchor.constraint(equalTo: toggle.topAnchor, constant: -dp(12))
        usageGap = footScroll.bottomAnchor.constraint(equalTo: usage.topAnchor)
        usageEmpty = usage.heightAnchor.constraint(equalToConstant: 0)
        // The gear: beside the + open, centred above the toggle folded (the foot's rows then end above the gear).
        settingsBesideAdd = [settingsButton.trailingAnchor.constraint(equalTo: addButton.leadingAnchor, constant: -dp(4)),
                             settingsButton.centerYAnchor.constraint(equalTo: toggle.centerYAnchor)]
        settingsAboveToggle = [settingsButton.centerXAnchor.constraint(equalTo: toggle.centerXAnchor),
                               settingsButton.bottomAnchor.constraint(equalTo: toggle.topAnchor, constant: -dp(2))]
        railGatewayActive = [
            railGatewayButton.centerXAnchor.constraint(equalTo: toggle.centerXAnchor),
            railGatewayButton.bottomAnchor.constraint(equalTo: settingsButton.topAnchor, constant: -dp(2)),
            railGatewayButton.widthAnchor.constraint(equalToConstant: dp(30)),
            railGatewayButton.heightAnchor.constraint(equalToConstant: dp(26)),
        ]
        footAboveSettings = usage.bottomAnchor.constraint(equalTo: railGatewayButton.topAnchor, constant: -dp(4))
        // Mac polish #5: the foot is drawn whole when it fits (its own height, short of required), and the bots keep
        // their least (all but required, so a window shorter than every minimum breaks nothing).
        footWhole = footScroll.heightAnchor.constraint(equalTo: foot.heightAnchor)
        footWhole.priority = .defaultHigh
        botsRoom = scroll.heightAnchor.constraint(greaterThanOrEqualToConstant: 0)
        botsRoom.priority = .required - 1
        footEdgeHeight = footEdge.heightAnchor.constraint(equalToConstant: 0)
        NSLayoutConstraint.activate([
            footBottom, footEdgeHeight, usageGap, usageEmpty,
            usage.leadingAnchor.constraint(equalTo: scroll.leadingAnchor),
            usage.trailingAnchor.constraint(equalTo: scroll.trailingAnchor),
            toggleBottom, stackLeading, stackTrailing, addTrailing,
            addButton.centerYAnchor.constraint(equalTo: toggle.centerYAnchor),
            scroll.bottomAnchor.constraint(equalTo: footEdge.topAnchor),
            footEdge.bottomAnchor.constraint(equalTo: footScroll.topAnchor),
            footEdge.leadingAnchor.constraint(equalTo: scroll.leadingAnchor),
            footEdge.trailingAnchor.constraint(equalTo: scroll.trailingAnchor),
            footScroll.leadingAnchor.constraint(equalTo: scroll.leadingAnchor),
            footScroll.trailingAnchor.constraint(equalTo: scroll.trailingAnchor),
            footScroll.heightAnchor.constraint(greaterThanOrEqualToConstant: 0),
            footWhole, botsRoom,
            foot.topAnchor.constraint(equalTo: footScroll.contentLayoutGuide.topAnchor),
            foot.bottomAnchor.constraint(equalTo: footScroll.contentLayoutGuide.bottomAnchor),
            foot.leadingAnchor.constraint(equalTo: footScroll.contentLayoutGuide.leadingAnchor),
            foot.trailingAnchor.constraint(equalTo: footScroll.contentLayoutGuide.trailingAnchor),
            foot.widthAnchor.constraint(equalTo: footScroll.frameLayoutGuide.widthAnchor),
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor),
            stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor),
            stack.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor),
            stack.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
        ])
        // [mac-sidebar] A right click: a row's own menu over a row, Add to Sidebar ▸ anywhere else; a row drags to a new
        // place (`SidebarEditing`).
        addInteraction(UIContextMenuInteraction(delegate: self))
        scroll.addInteraction(UIDropInteraction(delegate: self))
        foot.addInteraction(UIDropInteraction(delegate: self))   // the places' rows sit there beside the bots
        themeToken = NotificationCenter.default.addObserver(forName: Theme.didChange, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.recolor() }
        }
        NotificationCenter.default.addObserver(self, selector: #selector(syncProjectShortcuts),
                                               name: Self.neighbourMayChange, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(sessionsListChanged(_:)),
                                               name: DetailPlaceholderViewController.listStateChanged, object: nil)
        // [chats-under] Chats Under Bots or its line style changed (the right click, a bot's menu, Settings).
        chatsToken = [BotChatsPrefs.changed, BotChatsStyle.changed].map { name in
            NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.botsChanged() }
            }
        }
        // Rebuild both columns when Bots in Sidebar changes in Settings › Appearance › Sidebar.
        sceneTokens.append(NotificationCenter.default.addObserver(forName: Self.botsInSidebarChanged, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                self.rebuild()
                self.selectionChanged()
                self.tabs?.split?.listFoldMayHaveChanged()
            }
        })
        // [pinned-only] Pinned Bots Only flipped (Settings › Sidebar, the sidebar's own menu): the bots again.
        sceneTokens.append(NotificationCenter.default.addObserver(forName: Self.pinnedOnlyChanged, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.botsChanged() }
        })
        // [cmd-hold] ⌘ held alone: each place ⌘1…⌘9 picks shows its number (in the window that has the keyboard).
        sceneTokens.append(NotificationCenter.default.addObserver(forName: MacCommandHold.changed, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self else { return }
                let on = MacCommandHold.showing && self.window?.isKeyWindow == true
                self.rows.forEach { $0.showNumber(on) }
            }
        })
        // [sidebar-usage] The plans' numbers changed, or Settings › Tabs turned the block on or off.
        for name in [SidebarUsageStore.changed, SidebarUsageStore.shownChanged] {
            sceneTokens.append(NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.showUsage(animated: true) }
            })
        }
        // The window came forward: refresh only when stale (>= 5 min) so quick app switches make zero network traffic.
        sceneTokens.append(NotificationCenter.default.addObserver(forName: UIScene.didActivateNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { SidebarUsageStore.shared.refresh(reason: .foreground) }
        })
        SidebarUsageStore.shared.attach(tabs.services)
        #if DEBUG
        // `-HQDebugBotsInSidebarFlip <s>` simulates changing the Settings switch after the sidebar is made.
        let flip = UserDefaults.standard.double(forKey: "HQDebugBotsInSidebarFlip")
        if flip > 0 { DispatchQueue.main.asyncAfter(deadline: .now() + flip) { Self.botsInSidebar.toggle() } }
        #endif
        registerForTraitChanges([UITraitUserInterfaceStyle.self, ThemeGenerationTrait.self, UITraitPreferredContentSizeCategory.self]) {
            (bar: MacSidebar, _) in bar.rebuild()
        }
        // [sidebar-intent] The window went behind another (or another app came in front), or came back: its accent
        // mark goes grey and comes back (`MacSelection.windowActive`).
        registerForTraitChanges([UITraitActiveAppearance.self]) { (bar: MacSidebar, _) in bar.windowActiveChanged() }
        rebuild()
    }

    private func windowActiveChanged() {
        guard window != nil else { return }
        MacSelection.windowActive(traitCollection.activeAppearance != .inactive)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        shownAt = window == nil ? .greatestFiniteMagnitude : CACurrentMediaTime()
        SidebarUsageStore.shared.setVisible(usageFits && window != nil)
        windowActiveChanged()
        #if DEBUG
        // `-HQDebugSlowMotion 0.1`: the window's animations at a tenth of their speed, to photograph one part-way.
        let slow = UserDefaults.standard.double(forKey: "HQDebugSlowMotion")
        if slow > 0, let window { window.layer.speed = Float(slow) }
        #endif
    }

    /// Lays the sidebar out now, in two passes. The sidebar's own pass reads the bots' rows' height to give their list
    /// its least height (`layoutSubviews`), and it runs before the lists lay their rows out: the first pass places the
    /// rows, the second reads their new height and moves the lists. One pass left the lists to a later one, outside
    /// the animation, so the places jumped while the bots' rows glided.
    private func settleLayout() {
        setNeedsLayout()
        layoutIfNeeded()
        setNeedsLayout()
        layoutIfNeeded()
    }

    isolated deinit {
        if let themeToken { NotificationCenter.default.removeObserver(themeToken) }
        if let connectionToken { NotificationCenter.default.removeObserver(connectionToken) }
        if let allGatewaysToken { NotificationCenter.default.removeObserver(allGatewaysToken) }
        if let gatewayGroupsToken { NotificationCenter.default.removeObserver(gatewayGroupsToken) }
        chatsToken.forEach { NotificationCenter.default.removeObserver($0) }
        sceneTokens.forEach { NotificationCenter.default.removeObserver($0) }
        if let gatewayWatch { gatewayWatch.gateways.stopObserving(gatewayWatch.token) }
    }

    /// The tabs changed (Kanban or Artifacts, a gateway switch): the rows are made again.
    /// [macpass-sidebar] A Tool row is a Tools page that is not one of the places: Move to Sidebar adds it to Settings ›
    /// Tabs, and the tab controller then puts it among them (`MainTabController.setViewControllers`), but asked only
    /// `PagesTabs.isTool` the sidebar still drew it in Tools, now first under the heading, with Move to Sidebar again.
    func isTool(_ controller: UIViewController) -> Bool {
        guard tabs?.pages?.isTool(controller) == true else { return false }
        return TabChoice(tag: controller.tabBarItem.tag).map { !TabOrder.tabs(for: tabs?.services.account?.id).contains($0) } ?? true
    }

    func rebuild() {
        guard let tabs else { return }
        badgeWatch = []
        rows.forEach { $0.cancelPendingTap(); $0.removeFromSuperview() }
        foot.arrangedSubviews.forEach { $0.removeFromSuperview() }
        stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        let folded = Self.isCollapsed
        let named = folded && Self.railNamed   // [rail-names] each place with its name under it
        clearHeads()   // made again below: UI Scale, a theme or the fold may have changed their sizes
        // [mac-layout] Owner 2026-11-03 (the layout study): Search and New Chat first, then the places, then the bots, in
        // both widths: nothing that matters at the bottom corner (Apple: "avoid putting critical information or actions
        // at the bottom of a sidebar").
        // [Mac UI check 2026-11-13] Search and New Chat stay put over the bots' list, not as its first row: revealing a
        // low bot or group chat scrolled them half off the top (Mac polish #27 only kept the foot's offset off this list).
        self.openHeader?.removeFromSuperview()
        self.openHeader = nil
        scrollTop?.isActive = false
        if folded {
            // [rail-top-bar] Owner 2026-11-28: Search and New Chat no longer stand side by side at the rail's top ("now
            // we have more room on the top that maybe something could go to"): Search leads the bar over the page
            // (`MacWorkspaceBar`), where New Chat already is (its +). The rail starts with its places or bots.
            let top = scroll.topAnchor.constraint(equalTo: topAnchor, constant: Self.topRoom)
            scrollTop = top
            top.isActive = true
        } else {
            let header = MacSidebarHeader()
            header.translatesAutoresizingMaskIntoConstraints = false
            self.openHeader = header
            addSubview(header)
            let top = scroll.topAnchor.constraint(equalTo: header.bottomAnchor, constant: dp(2))
            scrollTop = top
            NSLayoutConstraint.activate([
                header.topAnchor.constraint(equalTo: topAnchor),
                header.leadingAnchor.constraint(equalTo: leadingAnchor),
                header.trailingAnchor.constraint(equalTo: trailingAnchor),
                header.heightAnchor.constraint(equalToConstant: MacSidebarHeader.totalHeight),
                top,
            ])
        }
        tabs.split?.macWorkspaceBar.setNeedsLayout()   // [rail-top-bar] Search is in the bar only while this is the rail
        var placeRows: [Row] = []
        var toolRows: [Row] = []
        let places = tabs.placedTabs   // [mac-sidebar] every place, the ones the tab controller doesn't hold now too
        rows = places.enumerated().map { index, controller in
            let item = controller.tabBarItem ?? UITabBarItem()
            // View's ⌘1…⌘9 items (KeyCommands.viewItems): the first eight places, and the ninth or, past nine, the last,
            // with More skipped (it has no row here; Mac polish #18, `TabShortcut`).
            let row = Row(item: item, shortcut: KeyCommands.shortcut(forTab: index, among: places.map { $0.tabBarItem.tag }), folded: Self.isCollapsed, named: named)
            row.controller = controller
            row.isTool = isTool(controller)   // [sidebar-tidy] quieter than the bots and places
            let activate: () -> Void = { [weak self, weak row, weak controller] in
                guard let self, let tabs = self.tabs, let controller else { return }
                self.cancelPendingRowTaps()
                // [preview-tab] Clicking the already-active Sessions/Bots rail icon while at its root toggles the
                // middle list column (so you can unfold the list on demand while In-App Browser is open, or tuck it away).
                // Skip this toggle when Settings is currently covering `macCanvas` so clicking the place exits Settings.
                if tabs.selectedViewController === controller,
                   let split = tabs.split, !split.isShowingMacSettings, split.canToggleList,
                   ((controller as? UINavigationController)?.viewControllers.count ?? 1) <= 1 {
                    split.toggleList()
                    MacSelection.focus(on: .sidebar)
                    self.selectionChanged()
                    row?.playMotion()
                    return
                }
                // [mac] stress test #62: the right pane follows the tab; a chat left over its list goes straight there
                // (`switchPlace`, tester 2026-11-14: one laid out in the hidden list column froze the app)
                if let split = tabs.split { split.switchPlace(to: controller) { tabs.pick(controller) } } else { tabs.pick(controller) }
                MacSelection.focus(on: .sidebar)   // [mac] Stress test 2026-10-28 #54
                self.selectionChanged()
                row?.playMotion()             // [tabmotion] after the select, in the colour it turns
            }
            if TabChoice(tag: item.tag) == .page("tasks") {
                // [mac-tasks-window] Double-clicking the Tasks icon opens Tasks in its own window without flashing the main window away from an active chat.
                row.configureDoubleClick(
                    onActivate: activate,
                    shouldDeferSingleClick: { [weak self, weak controller] in
                        guard let self, let tabs = self.tabs, let controller else { return false }
                        return tabs.selectedViewController !== controller || tabs.split?.isShowingMacSettings == true
                    },
                    onDoubleClick: { [weak self] in
                        self?.cancelPendingRowTaps()
                        MacTasksWindow.open()
                    }
                )
                if let tip = row.toolTip, !tip.isEmpty {
                    row.toolTip = "\(tip) — Double-click for new window"
                }
            } else {
                row.addAction(UIAction { _ in activate() }, for: .touchUpInside)
            }
            // [mac-sidebar] Its own Control-click menu, and a row with a place in Settings › Tabs (not More) drags to a
            // new one.
            row.addInteraction(UIContextMenuInteraction(delegate: self))
            let tool = row.isTool
            if TabChoice(tag: item.tag) != nil, !folded, !tool {
                let drag = UIDragInteraction(delegate: self)
                drag.isEnabled = true
                row.addInteraction(drag)
            }
            // [bots-rail] [mac-layout] Bots is the bots themselves, open or folded: its row is left out.
            // [mac-layout] More dissolved: its pages are Tools and the Settings window's; it stays a place out of
            // sight (⌘K's results open from its stack), with no row.
            // [bots-place] With the bots out of the sidebar (`botsInSidebar` off), Bots is a row, where Settings › Tabs has it.
            let botsRow = item.tag == HQTab.bots.rawValue && !Self.botsInSidebar
            if tool { toolRows.append(row) } else if item.tag != HQTab.bots.rawValue || botsRow, item.tag != HQTab.more.rawValue { placeRows.append(row) }
            let height = row.heightAnchor.constraint(equalToConstant: named ? Self.namedRowHeight : Self.rowHeight)
            height.priority = .required - 1   // [sidebar-feel] a hidden Tools row has no height in its stack (`foldTools`)
            height.isActive = true
            badgeWatch.append(item.observe(\.badgeValue, options: [.new]) { [weak row] item, _ in
                MainActor.assumeIsolated { row?.badge = item.badgeValue }
            })
            badgeWatch.append(item.observe(\.badgeColor, options: [.new]) { [weak row] item, _ in
                MainActor.assumeIsolated { row?.badgeColor = item.badgeColor }
            })
            // The Jobs tab's icon turns while jobs run (`TabIcons.jobsRunning`).
            badgeWatch.append(item.observe(\.image, options: [.new]) { [weak row] _, _ in
                MainActor.assumeIsolated { row?.imageChanged() }
            })
            row.badgeColor = item.badgeColor
            return row
        }
        // [rail-names] One place to a line, its name under it, as the bots' heads below: two across crowded the names
        // ("Sessions" ran into "Jobs") and left an odd one at half width (owner 2026-11-04, the folded sidebar).
        // Owner 2026-11-04: "I want the nav options in the left sidebar to be at the bottom with the bots on top." The bots
        // scroll under Search and New; the places and Tools stay at the foot, above the sidebar button, in both widths.
        // Without the bots in the sidebar the places stay at the top, under Search and New.
        // [sidebar-tidy] 2026-11-10: tried with the places following the bots in the one list (no empty panel under New
        // Bot). Owner: "Won't that kind of feel chaotic?" It did: the places moved with every bot added, group folded
        // or chat listed, and scrolled out of sight under a long roster. They stay pinned at the foot.
        let nav = showsBots ? foot : stack
        footEdge.subviews.forEach { $0.removeFromSuperview() }
        footEdgeHeight.constant = 0
        if showsBots {
            let gap = UIView()
            gap.heightAnchor.constraint(equalToConstant: folded ? 4 : 6).isActive = true
            stack.addArrangedSubview(gap)
            stack.addArrangedSubview(botsStack)
            // A faint line, so the fixed foot reads apart from the list that scrolls above it. [Mac UI check
            // 2026-11-13] Fixed between the lists (`footEdge`), so the foot's rows scroll under it.
            let line = MacRailLine(wide: !folded)
            line.translatesAutoresizingMaskIntoConstraints = false
            // [sidebar-foot-line] Owner 2026-12-01 ("the line over Sessions on the left bar is kinda odd when you are
            // showing bots in the sidebar"): in the iOS look the sidebar is one sheet of glass and the bots already fade
            // out at their foot, so the rule read as a stray mark. Its room stays; the Desktop Look keeps the line.
            line.isHidden = !Theme.isDesktop
            footEdge.addSubview(line)
            NSLayoutConstraint.activate([
                line.topAnchor.constraint(equalTo: footEdge.topAnchor),
                line.leadingAnchor.constraint(equalTo: footEdge.leadingAnchor),
                line.trailingAnchor.constraint(equalTo: footEdge.trailingAnchor),
            ])
            // MacRailLine's own height and the gap it had in the foot. [sidebar-feel] Open, the line had 10 pt over
            // it and 6 under (8 px and 4.5 on the screen): 5 and 5 now.
            footEdgeHeight.constant = folded ? 9 + foot.spacing : 10
        }
        scroll.contentInset.bottom = showsBots && !folded ? 1 : 6
        // [sidebar-one-list] The places are one list in Settings › Tabs' order: no line between the main places and the
        // pages added later (the 2026-11-22 divider read as a second list, "Places", with rules of its own).
        // [sidebar-separators] With the separators the user put between them.
        var unplaced = placeRows
        // The folded rail keeps upstream's Chats/Bots pair and its chrome hairline. This is not the retired
        // main-place/page divider: the open sidebar and its editable separators still follow the saved order.
        if folded && !showsBots {
            var messaging: [Row] = []
            for tag in [HQTab.sessions.rawValue, HQTab.bots.rawValue] {
                if let index = unplaced.firstIndex(where: { $0.item.tag == tag }) {
                    messaging.append(unplaced.remove(at: index))
                }
            }
            for row in messaging { addPlaceRow(row, folded: folded, into: nav) }
            if !messaging.isEmpty && !unplaced.isEmpty {
                let line = MacRailLine(wide: false)
                line.accessibilityIdentifier = "mac-sidebar.messaging-line"
                nav.addArrangedSubview(line)
            }
        }
        separators = []
        for entry in SidebarLayout.entries(for: tabs.services.account?.id, openClaw: tabs.services.account?.isOpenClaw == true) {
            if entry.isSeparator {
                let separator = SeparatorRow(entry: entry, folded: folded)
                separator.addInteraction(UIContextMenuInteraction(delegate: self))
                if !folded {
                    let drag = UIDragInteraction(delegate: self)
                    drag.isEnabled = true
                    separator.addInteraction(drag)
                }
                separators.append(separator)
                nav.addArrangedSubview(separator)
                continue
            }
            guard let index = unplaced.firstIndex(where: { TabChoice(tag: $0.item.tag) == entry.place }) else { continue }
            addPlaceRow(unplaced.remove(at: index), folded: folded, into: nav)
        }
        for row in unplaced { addPlaceRow(row, folded: folded, into: nav) }   // a row Settings › Tabs doesn't order
        addTools(toolRows, folded: folded, into: nav)
        if showsBots { botsChangedNow() }
        sessionsProjectsChanged(force: true)
        placeTopTools()
        showGateway()
        showUsage()
        // A gap above the button, rows at the foot or not. [sidebar-intent] Open, a section's break more: the bar is
        // not one of the rows above it.
        footBottom.constant = -6 - (folded ? 0 : Self.sectionBreak)
        botsRoom.constant = showsBots ? Self.botsMinHeight : 0   // Mac polish #5
        // [Mac AAA 2026-11-16] Folded, the foot is four buttons (Sessions, Jobs, Artifacts, Tools), pinned there by the
        // owner's rule: at the smallest window the bots' least room pushed Tools out of sight under Artifacts (the
        // foot scrolled) and left half a face at the bots' foot. Folded, the foot is whole first and the bots scroll
        // in what is left; open, the bots keep their least as before (the Tools list is long and scrolls).
        let footFirst = folded && showsBots
        footWhole.priority = footFirst ? .required - 1 : .defaultHigh
        botsRoom.priority = footFirst ? .required - 2 : .required - 1
        placeToggle()
        recolor()
        window?.windowScene?.sizeRestrictions?.minimumSize = MacWindow.minimumSize
        superview?.setNeedsLayout()   // the width follows UI Scale (RootSplitController places it)
    }

    private func addPlaceRow(_ row: Row, folded: Bool, into nav: UIStackView) {
        if !folded, row.item.tag == HQTab.sessions.rawValue {
            row.setDisclosure(open: !sessionsProjectsFolded) { [weak self] in
                self?.toggleSessionsProjectsFold()
            }
        }
        nav.addArrangedSubview(row)
        if !folded, row.item.tag == HQTab.sessions.rawValue {
            nav.addArrangedSubview(sessionsProjectsStack)
        }
    }

    /// [sidebar-separators] The separators drawn now, top to bottom.
    private var separators: [SeparatorRow] = []

    /// [sidebar-separators] A separator the user put among the places: the faint line between the bots' groups, in a
    /// row tall enough to take a right click or a drag.
    final class SeparatorRow: UIView {
        let entry: SidebarEntry
        let line: MacRailLine
        init(entry: SidebarEntry, folded: Bool) {
            self.entry = entry
            line = MacRailLine(wide: !folded)
            super.init(frame: .zero)
            line.translatesAutoresizingMaskIntoConstraints = false
            addSubview(line)
            NSLayoutConstraint.activate([
                line.centerYAnchor.constraint(equalTo: centerYAnchor),
                line.leadingAnchor.constraint(equalTo: leadingAnchor),
                line.trailingAnchor.constraint(equalTo: trailingAnchor),
                heightAnchor.constraint(equalToConstant: dp(9)),   // the old divider's room (MacRailLine)
            ])
            isAccessibilityElement = true
            accessibilityLabel = SidebarLayout.separatorTitle
            accessibilityIdentifier = "mac-sidebar.separator"
        }
        @available(*, unavailable) required init?(coder: NSCoder) { fatalError() }
    }

    /// [mac-layout] Owner 2026-11-03 (the layout study): More's working pages (Workspace, Insights) as the sidebar's Tools.
    /// The heading and collapsed rail open the same panel. Right-click still offers the short menu.
    private weak var foldedTools: Row?

    private func showTools() {
        guard let tabs, let pages = tabs.pages, let host = window?.rootViewController else { return }
        let tools = rows.filter(\.isTool)
        let tags = Set(tools.map { $0.item.tag })
        let ids = pages.toolIDs.filter { tags.contains(PagesTabs.placeTag($0)) }
        let movable = MainTabController.current === tabs
            ? SidebarEditing.addable().filter(\.fromTools).compactMap { SidebarEditing.toolID($0.choice) } : []
        let items = MacTool.tools(ids: ids, sections: pages.moreSections(), details: MoreTileDetails.snapshot(pages: pages),
                                  movable: Set(movable), current: tools.first(where: \.isMarked)?.item.tag,
                                  openClaw: pages.account?.isOpenClaw == true)
        MacToolsPanel.present(tools: items, from: host) { [weak self, weak pages] action in
            // The gateway, its available tools and the user's Places can change while filtering.
            guard let self, let pages, let tabs = self.tabs, tabs.pages === pages,
                  tabs.services.account?.id == pages.account?.id else { return }
            switch action {
            case .close: break
            case .open(let id):
                guard pages.toolIDs.contains(id) else { return }
                self.rows.first { $0.isTool && $0.item.tag == PagesTabs.placeTag(id) }?.sendActions(for: .touchUpInside)
            case .move(let id):
                guard MainTabController.current === tabs, pages.toolIDs.contains(id),
                      let choice = SidebarEditing.choice(forMoreRow: id) else { return }
                SidebarEditing.add(choice)
            }
        }
    }

    private func toolsButton() -> UIButton {
        let button = UIButton(type: .custom).hqPad()
        button.accessibilityIdentifier = "mac-sidebar.tools-menu"
        button.accessibilityLabel = "All Tools"
        button.toolTip = "All Tools"
        button.addAction(UIAction { [weak self] _ in self?.showTools() }, for: .primaryActionTriggered)
        return button
    }

    private func addTools(_ toolRows: [Row], folded: Bool, into stack: UIStackView) {
        foldedTools = nil
        guard !toolRows.isEmpty else { return }
        if folded {
            // A row of its own (marked while a tool is on show), with a menu button over it that lists the tools.
            let item = UITabBarItem(title: "All Tools", image: UIImage(systemName: "square.grid.2x2"), tag: -1)
            // Named as the places above it are, in the rail that shows names.
            let named = Self.railNamed
            let row = Row(item: item, shortcut: nil, folded: true, named: named)
            row.heightAnchor.constraint(equalToConstant: named ? Self.namedRowHeight : Self.rowHeight).isActive = true
            // [Mac AAA 2026-11-16] The menu button over it is the control: the row itself spoke for it (so VoiceOver
            // and Full Keyboard Access pressed a row with no action and the Tools menu never opened), and both named
            // themselves under the pointer.
            row.isAccessibilityElement = false
            row.toolTip = nil
            let button = toolsButton()
            MacHover.drawsOwnHover(button)   // [Mac AAA 2026-11-16] the row under it draws the hover (as every rail row)
            button.menu = UIMenu(title: "Tools", children: [UIDeferredMenuElement.uncached { done in
                done(toolRows.map { tool in
                    UIAction(title: tool.item.title ?? "", image: SidebarEditing.menuImage(tool.item),
                             state: tool.isMarked ? .on : .off) { [weak tool] _ in tool?.sendActions(for: .touchUpInside) }
                })
            }])
            button.translatesAutoresizingMaskIntoConstraints = false
            row.addSubview(button)
            NSLayoutConstraint.activate([
                button.topAnchor.constraint(equalTo: row.topAnchor), button.bottomAnchor.constraint(equalTo: row.bottomAnchor),
                button.leadingAnchor.constraint(equalTo: row.leadingAnchor), button.trailingAnchor.constraint(equalTo: row.trailingAnchor),
            ])
            // The rows stay made (selection marks, ⌘ shortcuts) but off screen; the menu clicks them.
            toolRows.forEach { $0.isHidden = true; stack.addArrangedSubview($0) }
            stack.addArrangedSubview(row)
            foldedTools = row
            return
        }
        // [Mac AAA 2026-11-16] The places' rows are 6.5 pt shorter than the bots', so "Tools" sat 3 pt nearer the
        // place above it and the Tool under it than every bots' heading sits to its rows (their names measured 46
        // and 32 apart where the bots' are 49 and 35). Half the difference over the heading and half under it, so
        // every heading's words keep one distance to the names round them; the rows under it stay on the grid.
        let toolsTitle: String
        if let appModel = tabs?.services as? AppModel, appModel.isAllGatewaysActive,
           let activeTitle = tabs?.botsViewController.gatewaySwitcher?.gateways.accounts.first(where: \.isCurrent)?.title,
           !activeTitle.isEmpty {
            toolsTitle = "Tools · \(activeTitle)"
        } else {
            toolsTitle = "Tools"
        }
        let lift = ((MacBotsRail.sidebarRowHeight - Self.openRowHeight) / 2).rounded(.down)
        let even = max(0, Self.half(MacBotsRail.sidebarRowHeight - Self.openRowHeight) - lift)
        if let last = stack.arrangedSubviews.last { stack.setCustomSpacing(Self.aboveHeading + lift, after: last) }   // as over the bots' headings
        let heading = MacSidebarHeading(title: toolsTitle, key: "tools", below: even) { [weak self] in self?.foldTools() }
        toolsHeading = heading
        moreToolsButton = nil
        let grid = toolsButton()
        grid.setImage(UIImage(systemName: "square.grid.2x2", withConfiguration: MacGlyph.close(weight: .medium)), for: .normal)
        grid.tintColor = HQPalette.label2
        grid.widthAnchor.constraint(equalToConstant: dp(38)).isActive = true
        stack.addArrangedSubview(UIStackView(arrangedSubviews: [heading, grid]))
        let expanded = Self.toolsExpanded
        let overflowCount = max(0, toolRows.count - Self.pinnedToolsCount)
        for (idx, row) in toolRows.enumerated() {
            let overflowHidden = idx >= Self.pinnedToolsCount && !expanded && !row.isMarked
            row.isHidden = heading.isFolded || overflowHidden
            stack.addArrangedSubview(row)
        }
        if overflowCount > 0 {
            let more = makeMoreToolsButton(overflowCount: overflowCount, expanded: expanded)
            more.isHidden = heading.isFolded
            moreToolsButton = more
            stack.addArrangedSubview(more)
        }
    }

    private func makeMoreToolsButton(overflowCount: Int, expanded: Bool) -> UIButton {
        var config = UIButton.Configuration.plain()
        config.title = expanded ? "Show Less" : "\(overflowCount) more"
        config.attributedTitle = AttributedString(expanded ? "Show Less" : "\(overflowCount) more",
                                                  attributes: AttributeContainer([.font: Self.font(Self.sized(13.5, Self.scheme.heading), weight: .medium)]))
        config.image = UIImage(systemName: expanded ? "chevron.up" : "chevron.down",
                               withConfiguration: MacGlyph.close(weight: .semibold))
        config.imagePlacement = .trailing
        config.imagePadding = dp(4)
        config.baseForegroundColor = HQPalette.label2
        config.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: Self.contentLeading, bottom: 0, trailing: Self.edgeInset)
        let button = UIButton(configuration: config, primaryAction: UIAction { [weak self] _ in
            Self.toolsExpanded.toggle()
            self?.foldTools()
        }).hqPad()
        button.contentHorizontalAlignment = .leading
        button.isPointerInteractionEnabled = true
        button.accessibilityIdentifier = "mac-sidebar.tools-more"
        button.heightAnchor.constraint(equalToConstant: Self.openRowHeight).isActive = true
        PointerEffects.outline(button) { [weak button] in
            guard let button, button.bounds.width > 0, button.bounds.height > 0 else { return nil }
            return PointerEffects.Outline(rect: button.bounds, radius: MacSelection.radius, strong: false)
        }
        return button
    }

    /// [sidebar-feel] Tools' heading clicked: the places' list slides down over its rows like a drawer closing (or up
    /// off them), and the bots' list takes or gives the room in the same glide. The whole sidebar used to be made
    /// again, so every row snapped. The rows keep their height on the way: closing them up row by row ran their names
    /// into each other.
    private func foldTools() {
        guard let heading = toolsHeading else { return rebuild() }
        let hide = heading.isFolded
        let tools = rows.filter { $0.isTool && $0.superview != nil }
        let expanded = Self.toolsExpanded
        heading.showFold(animated: true)
        let glides = window != nil && !HQMotion.reduced
        let boxes = glides ? glideBoxes.map(\.frame) : []
        var leaving: [UIView] = []
        if glides, hide {
            // A picture of each row stays where the row was until the list has slid over it.
            for row in tools where !row.isHidden {
                guard let ghost = row.snapshotView(afterScreenUpdates: false) else { continue }
                ghost.frame = row.frame
                ghost.isUserInteractionEnabled = false
                leaving.append(ghost)
            }
        }
        for (idx, row) in tools.enumerated() {
            let overflowHidden = idx >= Self.pinnedToolsCount && !expanded && !row.isMarked
            let wantHidden = hide || overflowHidden
            if row.isHidden != wantHidden { row.isHidden = wantHidden }
        }
        if let more = moreToolsButton {
            more.isHidden = hide
            let overflowCount = max(0, tools.count - Self.pinnedToolsCount)
            var config = more.configuration ?? .plain()
            let label = expanded ? "Show Less" : "\(overflowCount) more"
            config.attributedTitle = AttributedString(label,
                                                      attributes: AttributeContainer([.font: Self.font(Self.sized(13.5, Self.scheme.heading), weight: .medium)]))
            config.image = UIImage(systemName: expanded ? "chevron.up" : "chevron.down",
                                   withConfiguration: MacGlyph.close(weight: .semibold))
            config.baseForegroundColor = HQPalette.label2
            more.configuration = config
        }
        if glides {
            glideRows([], from: [:], leaving: leaving, boxes: boxes, in: tools.first?.superview, fades: false)
        } else {
            UIView.performWithoutAnimation { settleLayout() }
        }
        selectionChanged()   // the open Tool, if one of them, scrolls into view
    }

    /// [mac-layout] The bots are in the sidebar while Bots is one of the places (Settings › Tabs keeps Bots or Sessions).
    /// [bots-place] And while Bots in Sidebar is on: off, Bots is a row among the places and its list is beside the sidebar.
    private var showsBots: Bool { Self.botsInSidebar && tabs?.controller(for: .bots) != nil }

    // MARK: The bots' heads ([bots-rail])

    /// The roster changed (or the sidebar folded, or a room changed): coalesced to one pass per run-loop turn.
    func botsChanged() {
        guard showsBots else { return }
        guard !botsChangedPending else { return }
        botsChangedPending = true
        DispatchQueue.main.async { [weak self] in
            MainActor.assumeIsolated {
                guard let self, self.botsChangedPending else { return }
                self.botsChangedNow()
            }
        }
    }

    /// Runs the sidebar bots sync immediately (coalesces any pending async trigger).
    private func botsChangedNow() {
        botsChangedPending = false
        guard let tabs, showsBots else { return }
        let open = !Self.isCollapsed
        let bots = tabs.botsViewController
        let appModel = tabs.services as? AppModel
        let groups: [(title: String, block: BotListSectionID, items: [(block: BotListSectionID, item: MacBotsRail.Item)])]
        if let appModel, appModel.isAllGatewaysActive {
            let roster = appModel.unifiedRoster()
            unifiedRoster = roster
            var built: [(title: String, block: BotListSectionID, items: [(block: BotListSectionID, item: MacBotsRail.Item)])] = []
            if !roster.pinnedBots.isEmpty || !roster.pinnedRooms.isEmpty {
                let pinItems: [(block: BotListSectionID, item: MacBotsRail.Item)] =
                    roster.pinnedBots.map { (.pinned, .scopedBot($0)) } + roster.pinnedRooms.map { (.pinned, .scopedRoom($0)) }
                built.append((BotList.pinnedSectionName, .pinned, pinItems))
            }
            for gw in roster.gateways {
                let block = BotListSectionID.gateway(gw.meta.accountId)
                let rowItems: [(block: BotListSectionID, item: MacBotsRail.Item)] = gw.mergedRows().compactMap { row in
                    switch row {
                    case .bot(let wireKey): roster.botsByWireKey[wireKey].map { (block, .scopedBot($0)) }
                    case .room(let wireKey): roster.roomsByWireKey[wireKey].map { (block, .scopedRoom($0)) }
                    }
                }
                if open || !rowItems.isEmpty {
                    built.append((gw.meta.title, block, rowItems))
                }
            }
            if bots.railShowsHidden, !roster.hiddenBots.isEmpty || !roster.hiddenRooms.isEmpty {
                let hiddenItems: [(block: BotListSectionID, item: MacBotsRail.Item)] =
                    roster.hiddenBots.map { (.hidden, .scopedBot($0)) } + roster.hiddenRooms.map { (.hidden, .scopedRoom($0)) }
                built.append(("Hidden", .hidden, hiddenItems))
            }
            groups = built
        } else {
            unifiedRoster = nil
            // [mac] Show Hidden Bots (the right click): a Hidden group last, open sidebar or rail.
            // [pinned-only] Pinned Bots Only: the pins, and any other bot only while it wants the person or is on show.
            let sections = Self.pinnedOnly ? BotList.pinnedOnly(bots.railSections(), open: openOwners) : bots.railSections()
            groups = MacBotsRail.titledGroups(sections, showHidden: bots.railShowsHidden)
                .filter { open || !$0.items.isEmpty }   // the rail draws no empty section (no heading to carry it)
        }
        // [chats-under] Open, each bot's chats under its row, as Filter › Chats Under Bots lists them in the Bots list
        // (the rail's heads have no room for them). In All Gateways mode, attach chats under the active gateway's bots.
        let primaryAccountId = tabs.services.account?.id
        let primaryBotIds = groups.flatMap { $0.items.compactMap { entry -> String? in
            if let accId = entry.item.accountId, accId != primaryAccountId { return nil }
            return entry.item.bot?.id
        } }
        let chats = open ? bots.railChats(for: primaryBotIds) : [:]
        let style = BotChatsStyle.saved
        var nextChats: [String: MacSidebarChat] = [:]
        var nextHeadings: [String: MacSidebarHeading] = [:]
        var next: [String: MacRailHead] = [:]
        var arranged: [UIView] = []
        var signature: [String] = []
        var anyItemChanged = false
        for (index, group) in groups.enumerated() {
            if open, group.title.isEmpty {
                // Mac polish #130: Group By › None's one block (bots and group chats together) has no heading; under
                // the pins it is set apart by the rail's faint line.
                if index > 0 { arranged.append(MacRailLine(wide: true)); signature.append("|") }
            } else if open {
                // [mac-layout] Open: each group under its heading (Pinned, a section, Bots), which folds it away.
                let key = MacSidebarHeading.key(for: group.block)
                let heading: MacSidebarHeading
                if let kept = headings[key], kept.title == group.title, nextHeadings[key] == nil {
                    heading = kept
                    heading.showFold(animated: true)
                } else {
                    heading = MacSidebarHeading(title: group.title, key: key) { [weak self] in
                        self?.botsSignature = ""; self?.botsChangedNow()
                    }
                    if case .user(let id) = group.block {
                        // [mac] A section's heading has the list's section menu on its right click (Rename…, Move, Delete).
                        heading.sectionId = id
                        heading.addInteraction(UIContextMenuInteraction(delegate: self))
                    } else if case .gateway(let accountId) = group.block {
                        // [all-gateways] Gateway heading: live 3-tone status dot, collapsed count, and right-click gateway menu.
                        heading.gatewayAccountId = accountId
                        heading.addInteraction(UIContextMenuInteraction(delegate: self))
                    }
                }
                if case .gateway(let accountId) = group.block, let meta = unifiedRoster?.metaByAccountId[accountId] {
                    heading.setGatewayIndicator(tone: meta.tone, status: meta.statusLabel, count: meta.itemCount)
                } else {
                    heading.setGatewayIndicator(tone: nil, status: nil, count: nil)
                }
                if nextHeadings[key] == nil { nextHeadings[key] = heading }
                arranged.append(heading)
                let gwSig: String = if case .gateway(let accountId) = group.block, let meta = unifiedRoster?.metaByAccountId[accountId] {
                    "|\(meta.tone)|\(meta.statusLabel ?? "")|\(meta.itemCount)"
                } else { "" }
                signature.append("#\(heading.key)\(group.title)\(heading.isFolded ? "-" : "+")\(gwSig)")
                if heading.isFolded { continue }
                if group.items.isEmpty, case .user(let id) = group.block {
                    // [mac] An empty section stays, with the list's hint, and takes a dragged bot (`railLanding`).
                    arranged.append(MacSidebarEmptyHint(sectionId: id))
                    signature.append("_" + id)
                }
            } else if index > 0 {
                arranged.append(MacRailLine())
                signature.append("|")
            }
            for (block, item) in group.items {
                let existing = heads[item.key]
                let head = existing ?? makeHead(item)
                if existing == nil || head.update(item) { anyItemChanged = true }
                head.block = block
                next[item.key] = head
                arranged.append(head)
                signature.append(item.key)
                guard let bot = item.bot,
                      (item.accountId == nil || item.accountId == primaryAccountId),
                      let picked = chats[bot.id] else { continue }
                var looks: [(key: String, look: MacSidebarChat.Look)] = picked.shown.enumerated().map { index, session in
                    (bot.id + "\u{1F}" + session.id,
                     MacSidebarChat.Look(kind: .chat(session), botName: bot.name, tint: bot.chatsTint,
                                         first: index == 0, last: index == picked.shown.count - 1 && picked.more == 0, style: style,
                                         showsPin: BotChatsUnder.showsPin(for: session, among: picked.shown)))
                }
                if picked.more > 0 {
                    looks.append((bot.id + "\u{1F}more", MacSidebarChat.Look(kind: .more(picked.more), botName: bot.name,
                                                                              tint: bot.chatsTint, first: picked.shown.isEmpty, last: true, style: style)))
                }
                for (key, look) in looks {
                    let existingRow = chatRows[key]
                    let row = existingRow ?? makeChatRow(bot: bot.id, look: look)
                    if existingRow == nil || row.update(look) { anyItemChanged = true }
                    nextChats[key] = row
                    arranged.append(row)
                    signature.append("c" + key)
                }
            }
        }
        let botHeadings = arranged.compactMap { $0 as? MacSidebarHeading }
        for heading in botHeadings { heading.setInlineAdd(label: nil, menu: nil) }
        // In the collapsed icon rail, keep the centered + tile below the avatars; when open, creation lives in the
        // single unified footer + button (avoiding both a faceless + New Bot row and an ambiguous + inside Pinned).
        if !open {
            if railAdd == nil, let organizer = bots.organizer {
                railAdd = MacRailAdd(titled: false, label: tabs.botsViewController.createLabel) { [weak organizer] in organizer?.composeMenu() ?? [] }
            }
            if let railAdd { arranged.append(railAdd); signature.append("+") }
        }
        let joined = signature.joined(separator: " ")
        let structureChanged = joined != botsSignature
        if structureChanged {
            botsSignature = joined
            // [sidebar-feel] A group folded or opened, a chat listed under its bot, a bot added or moved: the rows that
            // stay glide to their new places, new ones fade in and the ones that go fade out. They all jumped.
            let was = botsStack.arrangedSubviews
            let glides = window != nil && !was.isEmpty && !HQMotion.reduced
            var from: [ObjectIdentifier: CGFloat] = [:]
            var leaving: [UIView] = []
            let boxes = glides ? glideBoxes.map(\.frame) : []
            if glides {
                let staying = Set(arranged.map { ObjectIdentifier($0) })
                for view in was where !view.isHidden {
                    let top = (view.layer.presentation() ?? view.layer).frame.minY
                    if staying.contains(ObjectIdentifier(view)) {
                        from[ObjectIdentifier(view)] = top
                    } else if let ghost = view.snapshotView(afterScreenUpdates: false) {
                        ghost.frame = CGRect(x: view.frame.minX, y: top, width: view.bounds.width, height: view.bounds.height)
                        ghost.isUserInteractionEnabled = false
                        leaving.append(ghost)
                    }
                }
            }
            was.forEach { $0.removeFromSuperview() }
            arranged.forEach { botsStack.addArrangedSubview($0) }
            // [chats-under] No gap above a chat row: the line down a bot's chats is drawn a row at a time, and the
            // stack's 2 pt between rows broke it at every chat (owner 2026-11-09: "it's not a continuous line").
            for (view, below) in zip(arranged, arranged.dropFirst()) {
                botsStack.setCustomSpacing(below is MacSidebarChat ? 0 : below is MacSidebarHeading ? Self.aboveHeading : botsStack.spacing,
                                           after: view)
            }
            if glides { glideRows(arranged, from: from, leaving: leaving, boxes: boxes) }
        }
        headings = nextHeadings
        var removedAny = false
        for (key, head) in heads where next[key] == nil { head.removeFromSuperview(); removedAny = true }
        heads = next
        for (key, row) in chatRows where nextChats[key] == nil { row.removeFromSuperview(); removedAny = true }
        chatRows = nextChats
        if structureChanged || anyItemChanged || removedAny {
            markHeads()
            setNeedsLayout()   // `placeFade` measures the rows again (a heading left last)
        }
    }

    /// [sidebar-feel] The bots' rows after a change: each row that stayed starts where it was drawn (`from`, its old
    /// top in the bots' stack) and glides to its new place; a new row fades in once there is room for it; a picture of
    /// each row that went (`leaving`) fades out where it was. The bots' list, the line under it and the places' list
    /// (`boxes`, their frames before the change) take or give the room in the same glide: the places jumped while the
    /// bots' rows were still on their way.
    private func glideRows(_ arranged: [UIView], from: [ObjectIdentifier: CGFloat], leaving: [UIView], boxes: [CGRect],
                           in list: UIView? = nil, fades: Bool = true) {
        UIView.performWithoutAnimation { settleLayout() }
        var moved: [UIView] = []
        var fresh: [(view: UIView, alpha: CGFloat)] = []
        for view in arranged where !view.isHidden {
            if let top = from[ObjectIdentifier(view)] {
                let offset = top - view.frame.minY
                guard abs(offset) > 0.5 else { continue }
                view.transform = CGAffineTransform(translationX: 0, y: offset)
                moved.append(view)
            } else if fades {
                fresh.append((view, view.alpha))
                view.alpha = 0
            }
        }
        leaving.forEach { (list ?? botsStack).insertSubview($0, at: 0) }
        let resized = zip(glideBoxes, boxes).map { (box: $0, start: $1, end: $0.frame) }.filter { $0.start != $0.end }
        guard !moved.isEmpty || !fresh.isEmpty || !leaving.isEmpty || !resized.isEmpty else { return }
        resized.forEach { Self.shrinkFade(of: $0.box, from: $0.start) }
        UIView.performWithoutAnimation { resized.forEach { $0.box.frame = $0.start } }
        let options: UIView.AnimationOptions = [.curveEaseOut, .beginFromCurrentState, .allowUserInteraction]
        HQMotion.animate(Self.glide, options: options, changes: {
            moved.forEach { $0.transform = .identity }
            resized.forEach { $0.box.frame = $0.end }   // where the layout has them: the next pass changes nothing
        }, completion: { _ in
            if !fades { leaving.forEach { $0.removeFromSuperview() } }   // Tools' rows: the list has slid over them
        })
        guard fades else { return }
        HQMotion.animate(Self.glide * 0.35, options: options, changes: { leaving.forEach { $0.alpha = 0 } },
                         completion: { _ in leaving.forEach { $0.removeFromSuperview() } })
        // Key frames, not a delay: the new rows wait for the rows below to be most of the way out of their place.
        UIView.animateKeyframes(withDuration: Self.glide, delay: 0, options: [.beginFromCurrentState, .allowUserInteraction]) {   // motion-ok: opacity only
            UIView.addKeyframe(withRelativeStartTime: 0.45, relativeDuration: 0.55) { fresh.forEach { $0.view.alpha = $0.alpha } }
        }
    }

    /// A list that gives up room in a glide (`box`, laid out at its new size, `start` its frame before): its foot fade
    /// is already the size the list ends at, which cut the rows under it off at once and left a gap that closed as the
    /// list slid. The fade starts at the list's old foot and shrinks with it.
    private static func shrinkFade(of box: UIView, from start: CGRect) {
        let extra = start.height - box.frame.height
        guard let mask = box.layer.mask, extra > 0.5 else { return }
        let height = CABasicAnimation(keyPath: "bounds.size.height")   // motion-ok: `glideRows` runs with Reduce Motion off only
        height.fromValue = mask.bounds.height + extra
        height.toValue = mask.bounds.height
        let place = CABasicAnimation(keyPath: "position.y")   // motion-ok: as the line above
        place.fromValue = mask.position.y + extra * mask.anchorPoint.y
        place.toValue = mask.position.y
        for animation in [height, place] {
            animation.duration = glide
            animation.timingFunction = CAMediaTimingFunction(name: .easeOut)
            mask.add(animation, forKey: animation.keyPath)
        }
    }

    /// The three boxes that share the sidebar's height: the bots' list, the line under it, the places and Tools.
    private var glideBoxes: [UIView] { [scroll, footEdge, footScroll] }

    private func makeHead(_ item: MacBotsRail.Item) -> MacRailHead {
        let head = MacRailHead(item: item, named: Self.railNamed, inRow: !Self.isCollapsed)
        head.addAction(UIAction { [weak self, weak head] _ in
            guard let self, let head else { return }
            self.cancelPendingRowTaps()
            switch head.item {
            case .bot(let bot): self.openBotChat(bot.id)
            case .room(let room): self.openRoom(room.id)
            case .scopedBot(let scoped): self.openScopedBotChat(scoped)
            case .scopedRoom(let scoped): self.openScopedRoom(scoped)
            }
        }, for: .touchUpInside)
        head.addInteraction(UIContextMenuInteraction(delegate: self))
        // [rail-more] A bot's head drags to a new place (`railDrop`). Mac polish #31: a group chat's into a section
        // (`roomDrop`); among its group it stays where the list puts it.
        let drag = UIDragInteraction(delegate: self)
        drag.isEnabled = true
        head.addInteraction(drag)
        return head
    }

    /// [chats-under] A chat under a bot: it opens beside the sidebar; "N more" opens Sessions with the bot picked.
    private func makeChatRow(bot: String, look: MacSidebarChat.Look) -> MacSidebarChat {
        let row = MacSidebarChat(bot: bot, look: look)
        row.addAction(UIAction { [weak self, weak row] _ in
            guard let self, let row, let tabs = self.tabs else { return }
            self.cancelPendingRowTaps()
            if let session = row.session {
                self.showBots(marking: row.bot + "\u{1F}" + session.id)
                tabs.botsViewController.openRailChat(session)
            } else {
                tabs.botsViewController.openAllChats(of: row.bot)
            }
        }, for: .touchUpInside)
        // [Mac UI check 2026-11-13] Its own right click: the chat's menu as Sessions has it (`contextMenuInteraction`).
        row.addInteraction(UIContextMenuInteraction(delegate: self))
        return row
    }

    private func clearHeads() {
        botsStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        botsSignature = ""
        heads = [:]
        chatRows = [:]
        headings = [:]
        railAdd = nil
    }

    /// Mac polish #32: the row of a bot (by its id) or a group chat (by its key), for a question or tip to point at.
    func row(forBot id: String) -> UIView? {
        (heads[id] ?? heads[MacBotsRail.Item.roomKey(id)]).flatMap { $0.window == nil ? nil : $0 }
    }

    /// [mac-layout] The heads on show, top to bottom (a folded group's are left out).
    private var shownHeads: [MacRailHead] { botsStack.arrangedSubviews.compactMap { $0 as? MacRailHead } }
    /// A head's frame in the rows' stack, where drops and drop lines are measured.
    private func frameOf(_ view: UIView) -> CGRect { view.convert(view.bounds, to: stack) }

    /// A head's click: Bots becomes the tab on show (its list stays folded) and the bot's chat opens beside the rail,
    /// exactly as its row in the list opens it.
    private func openBotChat(_ id: String) {
        guard let tabs else { return }
        showBots(marking: id)
        tabs.botsViewController.open(id)
    }

    /// [rail-more] A group chat's head: its room opens beside the rail, as its row in the list opens it.
    private func openRoom(_ key: String) {
        guard let tabs else { return }
        showBots(marking: MacBotsRail.Item.roomKey(key))
        tabs.botsViewController.openRoom(key)
    }

    /// [all-gateways] Opens a bot belonging to any saved gateway, focusing that gateway smoothly if needed.
    private func openScopedBotChat(_ scoped: ScopedBotItem) {
        guard let tabs, let appModel = tabs.services as? AppModel else { return }
        let markKey = scoped.wireKey
        appModel.focusGatewayForUnifiedOpen(accountId: scoped.accountId, from: tabs.botsViewController) { [weak self, weak tabs] in
            guard let self, let tabs else { return }
            self.showBots(marking: markKey)
            tabs.botsViewController.open(scoped.bot.id)
        }
    }

    /// [all-gateways] Opens a group chat belonging to any saved gateway, focusing that gateway smoothly if needed.
    private func openScopedRoom(_ scoped: ScopedRoomItem) {
        guard let tabs, let appModel = tabs.services as? AppModel else { return }
        let markKey = scoped.wireKey
        appModel.focusGatewayForUnifiedOpen(accountId: scoped.accountId, from: tabs.botsViewController) { [weak self, weak tabs] in
            guard let self, let tabs else { return }
            self.showBots(marking: markKey)
            tabs.botsViewController.openRoom(scoped.room.id)
        }
    }

    private func showBots(marking key: String) {
        guard let tabs, let bots = tabs.controller(for: .bots) else { return }
        if tabs.selectedViewController !== bots {
            if let split = tabs.split { split.switchPlace(to: bots) { tabs.pick(bots) } } else { tabs.pick(bots) }
        } else if let split = tabs.split, split.isShowingMacSettings {
            split.closeMacSettings(animated: false)
        }
        MacSelection.focus(on: .sidebar)
        setOpenHead(key)
        markHeads()
    }

    /// The bot (or group chat, by room key) whose own chat is on show beside the list (nil: none, or another screen).
    /// [chats-under] `chat`: a bot's other chat on show (bot id + U+001F + session id), marked under its bot if listed there.
    func markOpen(bot: String?, room: String? = nil, chat: String? = nil) {
        let key: String?
        if let activeAccountId = tabs?.services.account?.id, unifiedRoster != nil {
            if let bot { key = ScopedBotKey(accountId: activeAccountId, profile: bot).wireKey }
            else if let room { key = ScopedRoomKey(accountId: activeAccountId, roomId: room).wireKey }
            else { key = chat }
        } else {
            key = bot ?? room.map(MacBotsRail.Item.roomKey) ?? chat
        }
        setOpenHead(key)
        markHeads()
        syncUsageProfile()
    }

    /// [pinned-only] The chat on show changed: under Pinned Bots Only its bot is listed while it is (and no longer).
    private func setOpenHead(_ key: String?) {
        guard key != openHead else { return }
        openHead = key
        if Self.pinnedOnly { botsChanged() }
    }

    /// [pinned-only] The bot or room of the chat on show, as `BotList.pinnedOnly` names them: a bot's id (its own chat,
    /// or another of its chats: bot id + U+001F + session id), a room's id (the head's key without its prefix).
    private var openOwners: Set<String> {
        guard let openHead, tabs?.shownTab == .bots else { return [] }
        let room = MacBotsRail.Item.roomKey("")
        if openHead.hasPrefix(room) { return [String(openHead.dropFirst(room.count))] }
        return [openHead.split(separator: "\u{1F}", maxSplits: 1).first.map(String.init) ?? openHead]
    }

    private func markHeads() {
        let onBots = tabs?.shownTab == .bots && tabs?.split?.isShowingMacSettings != true
        let chatMarked = onBots && openHead.flatMap { chatRows[$0] } != nil
        // [mac-session-tabs] When browsing a bot's session without a dedicated child row under it in the sidebar, keep
        // the parent bot highlighted so the workspace context stays clear across tab switches.
        let markedHead: String? = if !onBots || chatMarked {
            nil
        } else if let openHead, openHead.contains("\u{1F}") {
            openHead.split(separator: "\u{1F}", maxSplits: 1).first.map(String.init)
        } else {
            openHead
        }
        for (key, head) in heads { head.isMarked = onBots && key == markedHead }
        for (key, row) in chatRows { row.isMarked = onBots && key == openHead }
        let marked: UIView? = heads.values.first(where: \.isMarked) ?? chatRows.values.first(where: \.isMarked)
        if let marked, marked.superview != nil { reveal(marked) }
    }

    /// Scrolls the list that holds `view` (the bots' or the foot's) so it shows clear of the list's fading edges.
    /// Mac polish #27: a place in the foot was measured in the foot and scrolled the bots' list by its offset there,
    /// pushing Search half off the top.
    /// [Mac UI check 2026-11-13] It stops on whole rows: the row past `view` shows whole (faded, as more to scroll to),
    /// not cut in half on the list's edge ("+ New Bot" struck through by the foot's line, a sliver of Jobs under it).
    private func reveal(_ view: UIView) {
        let lists: [UIScrollView] = [scroll, footScroll]
        guard !view.isHidden, let list = lists.first(where: { view.isDescendant(of: $0) }),
              list.contentSize.height > list.bounds.height + 1 else { return }
        list.layoutIfNeeded()
        let frame = view.convert(view.bounds, to: list)
        let top = list.contentOffset.y, height = list.bounds.height
        let least = -list.contentInset.top
        let most = max(least, list.contentSize.height + list.contentInset.bottom - height)
        let rows = rowFrames(in: list)
        var target: CGFloat
        if frame.minY - Self.fadeHeight < top {
            // Above: the row before it shows whole at the top (the list's own top when that is the first row).
            let before = rows.last { $0.maxY <= frame.minY + 0.5 }
            target = before.map { before in before.minY <= rows.first!.minY + 0.5 ? least : before.minY } ?? least
        } else if frame.maxY + Self.fadeHeight > top + height {
            // Below: the row after it ends on the list's foot (the list's own end when that is the last row).
            let after = rows.first { $0.minY >= frame.maxY - 0.5 }
            target = after.map { after in after.maxY >= rows.last!.maxY - 0.5 ? most : after.maxY - height } ?? most
            // [macpass-sidebar] And its top on a whole row: Usage revealed in a short window left Files (or Jobs) cut in
            // half under the line, against the bots' last row on its other side, and the two read as one row drawn over
            // the other (tools picture 47). The row cut there scrolls off; the foot then ends a little past `after`,
            // under its fade.
            if let whole = rows.first(where: { $0.minY >= target - 0.5 }), whole.minY <= frame.minY - Self.fadeHeight {
                target = whole.minY
            }
        } else {
            return
        }
        target = min(max(target, least), most)
        if abs(target - top) > 0.5 { glide(list, to: target) }
    }

    /// [sidebar-feel] A list moved to show a row (a place picked with ⌘9, a chat opened from a link): it glides there.
    /// It jumped, so the rows changed under the eye with nothing to say which way. At launch (the first moments on
    /// show) and under Reduce Motion it is simply there.
    private func glide(_ list: UIScrollView, to y: CGFloat) {
        let place = { list.contentOffset = CGPoint(x: 0, y: y) }
        guard window != nil, CACurrentMediaTime() - shownAt > 2 else { return place() }
        HQMotion.animate(Self.glide, options: [.curveEaseOut, .beginFromCurrentState, .allowUserInteraction], changes: place)
    }

    /// The rows on show in `list` (its content's points, top to bottom): a bot's or group's rows, the places and Tools;
    /// not the thin gaps between them.
    private func rowFrames(in list: UIScrollView) -> [CGRect] {
        let container: UIStackView = list === footScroll ? foot : stack
        let views = container.arrangedSubviews.flatMap { $0 === botsStack ? botsStack.arrangedSubviews : [$0] }
        return views.filter { !$0.isHidden && $0.bounds.height >= 12 }.map { $0.convert($0.bounds, to: list) }
    }

    /// [Mac UI check 2026-11-13] The foot back at its top (Sessions and Jobs in view) once what is on show isn't one
    /// of its lower rows: a low Tool picked once left the places scrolled away under New Bot from then on.
    private func footBackToTop() {
        guard footScroll.contentOffset.y > -footScroll.contentInset.top + 0.5 else { return }
        glide(footScroll, to: -footScroll.contentInset.top)
    }

    /// Mac polish #5: the least the bots' list keeps in a short window (Search and New Chat, a heading and two bots;
    /// on the rail the two buttons and two heads), the places and Tools scrolling below it.
    static var botsMinHeight: CGFloat { ((isCollapsed ? 220 : 180) * chrome).rounded() }

    // MARK: Top tools & gateway watch

    /// Syncs the gateway watch for the foot's gateway line and switcher.
    private func placeTopTools() {
        watchGateways()
        gatewaysChanged()
    }

    /// The gateways' own listener (as the titles have): a switch starting or landing, news, a gateway added or removed.
    private func watchGateways() {
        guard gatewayWatch == nil, let gateways = tabs?.botsViewController.gatewaySwitcher?.gateways else { return }
        let token = gateways.observe { [weak self] in
            guard let self else { return }
            DispatchQueue.main.async { self.gatewaysChanged() }
        }
        gatewayWatch = (token, gateways)
    }

    /// More than one gateway saved: the Bots title's switcher (and so the foot's) is on.
    private var switcherActive: Bool { tabs?.botsViewController.gatewaySwitcher?.isActive ?? false }

    // MARK: Plan usage ([sidebar-usage])

    /// The sidebar's height under which the usage block is left out (in the sidebar's own points, 77 % of them on the
    /// screen; the smallest window is 600 tall there, about 780 here). Open, the bars take a bot or two's room, so
    /// they go under about 640 pt of window; the rail's rings are small and stay to the smallest window.
    static var usageLeastHeight: CGFloat { ((isCollapsed ? 700 : 830) * max(MacIdiom.design, chrome)).rounded() }
    /// The folded rail has room for fewer plans than the open sidebar.
    static let usageRings = 2

    /// The plans' block at the foot: bars open, rings folded; gone when turned off, when no plan reports an
    /// allowance, and in a short window.
    private func showUsage(animated: Bool = false) {
        let folded = Self.isCollapsed
        let store = SidebarUsageStore.shared
        store.setVisible(usageFits && window != nil)
        var listed = SidebarUsageStore.shown && usageFits ? store.rows : (rows: [], more: 0)
        if folded, listed.rows.count > Self.usageRings {
            listed = (Array(listed.rows.prefix(Self.usageRings)), listed.more + listed.rows.count - Self.usageRings)
        }
        let was = usage.isEmpty
        usage.show(listed.rows, more: listed.more, folded: folded)
        usageEmpty.isActive = usage.isEmpty
        // A section's break above the block open (it is not one of the rows); the rail's own step folded.
        usageGap.constant = usage.isEmpty ? 0 : -(folded ? 6 : Self.sectionBreak + 2)
        guard animated, was != usage.isEmpty, window != nil, !HQMotion.reduced else { return }
        UIView.animate(withDuration: 0.2) { self.layoutIfNeeded() }
    }

    /// Keeps `SidebarUsageStore` aligned with the active bot's profile so bots signed in to different accounts show
    /// their own plan usage.
    private func syncUsageProfile() {
        if let chat = tabs?.split?.detail.viewControllers.last as? ChatViewController {
            SidebarUsageStore.shared.setProfile(chat.session.profile)
        } else if let openHead, !openHead.hasPrefix(MacBotsRail.Item.roomKey("")) {
            let botId = openHead.split(separator: "\u{1F}", maxSplits: 1).first.map(String.init) ?? openHead
            SidebarUsageStore.shared.setProfile(botId)
        }
    }

    /// A click on a plan: every plan in full, hung from it, with the way on to the open chat's Usage & Limits.
    private func openUsage(from source: UIView) {
        guard let tabs else { return }
        let host = tabs.split ?? tabs as UIViewController
        let chat = tabs.split?.detail.viewControllers.last as? ChatViewController
        SidebarUsagePanel.present(from: source, in: host, openPage: chat?.menus.map { menus in { menus.presentUsage() } })
    }

    /// [sidebar-tidy] The foot's gateway line: the current gateway's name and a dot for the connection (green
    /// connected, orange while it connects, red offline or signed out), and the gateway switcher dropdown when multiple gateways exist.
    private func showGateway() {
        let folded = Self.isCollapsed
        let shown = Self.tidy && !folded
        gatewayDot.isHidden = !shown
        gatewayLine.isHidden = !shown
        gatewayButton.isHidden = true
        railGatewayButton.isHidden = !folded
        guard let tabs else { return }
        let gateways = tabs.botsViewController.gatewaySwitcher?.gateways
        let rows = gateways?.accounts ?? []
        let current = rows.first(where: \.isCurrent)?.title ?? tabs.services.account?.label ?? tabs.services.account?.baseURL.host() ?? ""
        let switcher = switcherActive
        let switching = switcher ? gateways?.switchingTo.flatMap { id in rows.first { $0.id == id }?.title } : nil
        let allMode = switcher && AllGatewaysMode.effective(accounts: rows.map(\.account), activeAccount: tabs.services.account)
        let allLabel = rows.contains(where: { $0.account.isOpenClaw }) ? "All Hermes" : "All Gateways"
        let news = switcher && switching == nil && (gateways?.otherNews ?? 0) > 0
        let title = switching.map { "Switching to \($0)…" } ?? (allMode ? allLabel : current)
        let state = tabs.services.connection
        let shapes = HQAccessibility.differentiateWithoutColour
        let (dotColour, ring, square): (UIColor, Bool, Bool) = switch state {
        case .ready: (.systemGreen, false, false)
        case .connecting, .reconnecting: (.systemOrange, shapes, false)
        case .offline, .signedOut: (.systemRed, false, shapes)
        }
        let currentRow = rows.first(where: \.isCurrent)
        let twin = currentRow.map { row in rows.contains { $0.id != row.id && $0.title == row.title } } ?? false
        let address = twin && switching == nil ? currentRow.map { " (" + GatewayNaming.host($0.account.baseURL, port: true) + ")" } ?? "" : ""
        let tip = "\(AccountView.status(state)): \(title)\(address)"
        if folded {
            railGatewayDot.backgroundColor = ring ? .clear : dotColour
            railGatewayDot.layer.borderColor = dotColour.cgColor
            railGatewayDot.layer.borderWidth = ring ? HQShape.line(1.5) : 0
            railGatewayDot.layer.cornerRadius = square ? 1.5 : dp(4)
            railGatewayTip.defaultToolTip = tip
            railGatewayButton.toolTip = tip
            railGatewayButton.accessibilityLabel = "Gateway \(title), \(AccountView.status(state))"
            railGatewayButton.showsMenuAsPrimaryAction = switcher
            railGatewayButton.isEnabled = switching == nil
            return
        }
        guard shown else { return }
        let displayTitle = switching == nil ? Self.compactGatewayTitle(title) : title
        let toggleWidth = (32 * Self.chrome).rounded()
        gatewayLeading.constant = Self.contentInset + toggleWidth + dp(18)
        gatewayName.text = displayTitle
        footerBarRule.isHidden = Self.isCollapsed
        gatewayName.font = Self.font(Self.sized(14, Self.scheme.gatewayName))
        gatewayName.textColor = Self.scheme.gatewaySecondary ? HQPalette.label2 : HQPalette.label.withAlphaComponent(0.68)
        gatewayDot.backgroundColor = ring ? .clear : dotColour
        gatewayDot.layer.borderColor = dotColour.cgColor
        gatewayDot.layer.borderWidth = ring ? HQShape.line(1.5) : 0
        gatewayDot.layer.cornerRadius = square ? 1.5 : 3.5
        gatewayTip.defaultToolTip = tip
        gatewayName.accessibilityLabel = "Gateway \(title), \(AccountView.status(state))"
        gatewayName.alpha = switching == nil ? 1 : 0.6
        gatewayArrows.isHidden = !switcher
        gatewayNews.isHidden = !news
        gatewayButton.isHidden = !switcher
        gatewayName.isAccessibilityElement = !switcher
        guard switcher else { return }
        gatewayArrows.image = UIImage(systemName: "chevron.up.chevron.down",
                                      withConfiguration: UIImage.SymbolConfiguration(pointSize: Self.glyphPoints(Self.sized(14, Self.scheme.gatewayName) * 0.72 * Self.chrome), weight: .semibold))   // [mac-polish-1209] whole point
        gatewayArrows.tintColor = gatewayName.textColor
        gatewayNews.backgroundColor = HQPalette.tint
        gatewayButton.isEnabled = switching == nil
        gatewayButton.toolTip = gatewayTip.defaultToolTip
        gatewayButton.accessibilityLabel = "Gateway \(title), \(AccountView.status(state))" + (news ? ", news on another gateway" : "")
    }

    private func gatewaysChanged() {
        showGateway()
    }

    /// Strips a long possessive owner prefix (`alex's Mac Studio` -> `Mac Studio`) so the narrow sidebar footer
    /// stays crisp and readable without middle-truncating into garbled words; the full name stays in the tooltip.
    private static func compactGatewayTitle(_ raw: String) -> String {
        guard raw.count > 14 else { return raw }
        for sep in ["'s ", "\u{2019}s "] {
            if let range = raw.range(of: sep) {
                let tail = raw[range.upperBound...].trimmingCharacters(in: .whitespaces)
                if tail.count >= 4 { return tail }
            }
        }
        return raw
    }


    /// [mac-sidebar] The row under `point` (in this view), with its place in Settings › Tabs (nil for More).
    func row(at point: CGPoint) -> (index: Int, choice: TabChoice?)? {
        for (index, row) in rows.enumerated() where row.bounds.contains(row.convert(point, from: self)) && Self.unclipped(row, at: point, in: self) {
            return (index, row.controller.flatMap { TabChoice(tag: $0.tabBarItem.tag) })
        }
        return nil
    }

    /// The point is on `row` as drawn: inside every clipping view between it and the sidebar. In a short window the places
    /// scroll, and a row scrolled out of sight still lay under blank space above them, so a right click there opened its menu.
    private static func unclipped(_ row: UIView, at point: CGPoint, in sidebar: UIView) -> Bool {
        var view = row.superview
        while let next = view, next !== sidebar {
            if next.clipsToBounds, !next.bounds.contains(next.convert(point, from: sidebar)) { return false }
            view = next.superview
        }
        return true
    }

    #if DEBUG
    /// [mac-sidebar] MacShots: what a right click on row `index` (nil: the empty space) would offer, and a click.
    func debugMenu(forRow index: Int?) -> UIMenu {
        guard let index, rows.indices.contains(index) else { return SidebarEditing.spaceMenu() }
        return SidebarEditing.rowMenu(for: rows[index].controller.flatMap { TabChoice(tag: $0.tabBarItem.tag) })
    }
    func debugClick(_ index: Int) { if rows.indices.contains(index) { rows[index].sendActions(for: .touchUpInside) } }
    var debugScroll: UIScrollView { scroll }
    /// [sidebar-divider] The places' list top to bottom: each row's name, `|` for a line, `Tools` for its heading.
    var debugDivider: String {
        let nav = showsBots ? foot : stack
        return nav.arrangedSubviews.filter { !$0.isHidden }.map { view in
            if let row = view as? Row { return row.title ?? "?" }
            if view is MacRailLine || view is SeparatorRow { return "|" }
            if view is MacSidebarHeading { return "Tools▾" }
            return ""
        }.filter { !$0.isEmpty }.joined(separator: " ")
    }
    /// [Mac AAA 2026-11-16] The frame tour: place row `index` and the second bot's row drawn as under the pointer.
    func debugHover(place index: Int) {
        if rows.indices.contains(index) { rows[index].debugHover() }
        heads.values.sorted { $0.frame.minY < $1.frame.minY }.dropFirst().first?.debugHover()
    }
    /// [Mac AAA 2026-11-16] Each list's frame, offset, rows past its edges and fades, and the foot bar's top, for the frame tour.
    var debugLists: String {
        [("bots", scroll, fade), ("foot", footScroll, footFade)].map { label, list, mask in
            let frame = list.convert(list.bounds, to: self)
            let below = list.contentSize.height + list.contentInset.bottom - (list.contentOffset.y + list.bounds.height)
            let stops = (mask.locations ?? []).map { String(format: "%.2f", $0.doubleValue) }.joined(separator: ",")
            let cut = rowFrames(in: list).filter { $0.minY < list.contentOffset.y - 0.5 && $0.maxY > list.contentOffset.y + 0.5
                || $0.minY < list.contentOffset.y + list.bounds.height - 0.5 && $0.maxY > list.contentOffset.y + list.bounds.height + 0.5 }
                .map { String(format: "%.0f-%.0f", $0.minY - list.contentOffset.y, $0.maxY - list.contentOffset.y) }
            return "  \(label) y \(Int(frame.minY))-\(Int(frame.maxY)) offset \(Int(list.contentOffset.y)) below \(Int(below)) mask \(list.layer.mask != nil ? stops : "none") cut \(cut)"
        }.joined(separator: "\n") + "\n  foot bar top \(Int(toggle.convert(toggle.bounds, to: self).minY))"
    }
    /// [sidebar-light] The page and ink the sidebar sits beside (`MacShots` writes it beside a picture). It has no
    /// glass panel of its own to report since [refine 2026-12-08].
    var debugGlass: String {
        "glass none page \(HQPalette.page.resolvedColor(with: traitCollection)) ink \(HQPalette.label.resolvedColor(with: traitCollection)) style \(traitCollection.userInterfaceStyle.rawValue) desktop \(Theme.isDesktop)"
    }
    /// [icon-study] Each row's name and its icon's view (`MacShots` measures the drawn ink).
    var debugIcons: [(String, UIView)] { rows.map { ($0.title ?? "?", $0.debugIcon) } }
    /// [bots-rail] The heads in order, the marked one in brackets.
    var debugHeads: String {
        botsStack.arrangedSubviews.map { view in
            if let head = view as? MacRailHead { return head.isMarked ? "[\(head.item.key)]" : head.item.key }
            return view is MacRailLine ? "|" : view is MacRailAdd ? "+" : ""
        }.joined(separator: " ")
    }
    /// [rail-peek] The rail tour: head `index` as under the pointer, its peek card up (nil: the pointer gone).
    func debugPeek(_ index: Int?) {
        let shown = shownHeads
        shown.forEach { $0.debugHover(false) }
        guard let index, shown.indices.contains(index) else { MacRailPeek.shared.hide(); return }
        shown[index].debugHover()   // its tile, as under the pointer
        MacRailPeek.shared.show(for: shown[index])
    }
    func debugClickHead(_ index: Int) {
        let shown = shownHeads
        if shown.indices.contains(index) { shown[index].sendActions(for: .touchUpInside) }
    }
    func debugHeadMenu(_ index: Int) -> UIMenu? {
        let shown = shownHeads
        guard shown.indices.contains(index), let organizer = tabs?.botsViewController.organizer, let bot = shown[index].bot else { return nil }
        return BotMenuNode.uiMenu(organizer.menuNodes(for: bot), title: bot.name).menu
    }
    func debugDropLine(_ gap: Int?) { if let gap { showDropLine(at: gap) } else { dropLine.isHidden = true } }
    /// [rail-more] A drag of head `from` held over head `over`'s top (or bottom) half: the drop line it shows, and (with
    /// `drop`) the drop itself. The heads' indices count bots and group chats alike.
    func debugRailDrag(from: Int, over: Int, below: Bool, drop: Bool) -> String {
        let shown = shownHeads
        guard shown.indices.contains(from), shown.indices.contains(over), let bot = shown[from].bot else { return "no such heads" }
        let target = frameOf(shown[over])
        let y = below ? target.maxY - dp(3) : target.minY + dp(3)
        guard let landing = railLanding(bot, at: y) else { dropLine.isHidden = true; return "\(bot.id): no drop there" }
        showRailDropLine(landing)
        if drop { railDrop(bot, landing); dropLine.isHidden = true }
        return "\(bot.id) → \(landing.block) at \(landing.index) of \(landing.rows)"
    }
    /// [rail-more] Kept for debug tour log compatibility (top-of-rail gateway switcher was removed).
    var debugRailGateway: String { "no switcher" }
    /// [gateway-foot] The foot's gateway line and its switcher (hidden or not, frame, the menu's items),
    /// and where Search and New Chat start.
    var debugFootGateway: String {
        let items = gatewayButton.isHidden ? [] : (tabs?.botsViewController.gatewaySwitcher?.menu([]).children.flatMap { ($0 as? UIMenu)?.children ?? [$0] } ?? [])
        return "collapsed \(Self.isCollapsed) top-switcher none"
            + " header-top \(openHeader.map { "\($0.frame.minY)" } ?? "-")\n"
            + "foot line hidden \(gatewayLine.isHidden) text \"\(gatewayName.text ?? "")\" arrows \(!gatewayArrows.isHidden) news \(!gatewayNews.isHidden)\n"
            + "foot switcher hidden \(gatewayButton.isHidden) enabled \(gatewayButton.isEnabled) frame \(gatewayButton.frame.integral) label \"\(gatewayButton.accessibilityLabel ?? "")\": "
            + items.compactMap { ($0 as? UIAction).map { $0.title + ($0.state == .on ? " ✓" : "") } }.joined(separator: ", ")
    }
    #endif

    /// [rail-names] The rail's edge follows the pointer between a little narrower than the faces alone and a little
    /// wider than the names; past halfway the names come (or go) at once, and let go it settles on the nearer width.
    @objc private func railDragged(_ pan: UIPanGestureRecognizer) {
        // Open, every state of the drag is the open sidebar's (Mac 915 sent all but the first to the rail's code
        // below, which rebuilt the sidebar on each move: the drag all but froze, owner 2026-11-09).
        let travel = (pan as? MacGripPan)?.travel(in: self) ?? pan.translation(in: self)
        let moved = effectiveUserInterfaceLayoutDirection == .rightToLeft ? -travel.x : travel.x
        guard Self.isCollapsed else { return openDragged(pan.state, moved: moved) }
        let compact = Self.compactRailWidth, named = Self.namedRailWidth
        switch pan.state {
        case .began:
            railDragStart = Self.railWidth
        case .changed:
            let width = min(max(railDragStart + moved, compact - 12), named + 16)
            Self.railDragWidth = width
            MacWindow.cursor("resizeLeftRightCursor")
            let wantNamed = width > (compact + named) / 2
            if wantNamed != Self.railNamed {
                Self.railNamed = wantNamed
                AppLog.note("mac", wantNamed ? "rail widened: bot names on" : "rail narrowed: faces alone")
                rebuild()
            }
            superview?.setNeedsLayout()
            superview?.layoutIfNeeded()
        default:
            Self.railDragWidth = nil
            MacWindow.cursor("arrowCursor")
            window?.windowScene?.sizeRestrictions?.minimumSize = MacWindow.minimumSize
            guard let host = superview else { return }
            host.setNeedsLayout()
            HQMotion.animate(Self.glide, options: [.curveEaseOut, .beginFromCurrentState], changes: { host.layoutIfNeeded() })   // [Mac AAA 2026-11-16] was 0.18
        }
    }

    /// [sidebar-width] The open sidebar's edge follows the pointer between its narrowest and widest; let go, the width
    /// is kept. A double click puts the usual width back.
    func openDragged(_ state: UIGestureRecognizer.State, moved: CGFloat) {
        switch state {
        case .began:
            railDragStart = Self.openWidth
        case .changed:
            Self.openDragWidth = railDragStart + moved
            MacWindow.cursor("resizeLeftRightCursor")
            superview?.setNeedsLayout()
            superview?.layoutIfNeeded()
        default:
            let asked = railDragStart + moved
            Self.openDragWidth = nil
            MacWindow.cursor("arrowCursor")
            if state == .ended, asked <= Self.narrowestOpen - MacPaneDivider.collapseOvershoot {
                toggleCollapsed()
                return
            }
            if state == .ended {
                // After clearing the live drag, openWidth reads the previous preference.
                Self.savedOpenWidth = Self.fittedOpenWidth(asked) / max(Self.uiScale, 0.01)
                AppLog.note("mac", "sidebar width \(Int(Self.openWidth))")
            }
            superview?.setNeedsLayout()
        }
    }

    @objc private func openWidthReset() {
        guard !Self.isCollapsed else { return }
        Self.savedOpenWidth = Self.defaultOpenWidth
        guard let host = superview else { return }
        host.setNeedsLayout()
        HQMotion.animate(Self.glide, options: [.curveEaseOut, .beginFromCurrentState], changes: { host.layoutIfNeeded() })
    }

    #if DEBUG
    /// MacShots: the open sidebar at `width` (in points at 100 %), as a drag would leave it; nil puts the usual one back.
    func debugOpenWidth(_ width: CGFloat?) {
        Self.savedOpenWidth = width ?? Self.defaultOpenWidth
        superview?.setNeedsLayout()
        superview?.layoutIfNeeded()
    }
    #endif

    /// The Mac's left-right arrows over the rail's edge, so it reads as something to drag.
    @objc private func railHovered(_ hover: UIHoverGestureRecognizer) {
        let over = hover.state == .began || hover.state == .changed
        guard over != railGripHovered else { return }
        railGripHovered = over
        MacWindow.cursor(over || Self.railDragWidth != nil || Self.openDragWidth != nil ? "resizeLeftRightCursor" : "arrowCursor")
    }

    #if DEBUG
    /// MacShots: the rail held at `width` as a drag would, or let go (nil) to settle.
    func debugDragRail(to width: CGFloat?) {
        if let width {
            Self.railDragWidth = width
            let wantNamed = width > (Self.compactRailWidth + Self.namedRailWidth) / 2
            if wantNamed != Self.railNamed { Self.railNamed = wantNamed; rebuild() }
        } else {
            Self.railDragWidth = nil
        }
        superview?.setNeedsLayout()
        superview?.layoutIfNeeded()
    }
    #endif

    /// Folds the sidebar to its icons or opens it out again; the panes slide over to fill the room.
    func toggleCollapsed() {
        if Self.isCollapsed {
            Self.savedCollapsed = false
            if Self.narrowWindow { Self.openedWhileNarrow = true }
        } else if Self.narrowWindow {
            Self.openedWhileNarrow = false   // folded for this narrow spell only: it opens again with a wider window
        } else {
            Self.savedCollapsed = true
        }
        AppLog.note("mac", Self.isCollapsed ? "sidebar folded" : "sidebar opened")
        // [sidebar-feel] The rows turned into icons (or back) at once and then the strip glided. Now a picture of the
        // sidebar as it was fades out over the new rows while the strip glides: one move.
        let ghost = window != nil && !HQMotion.reduced ? snapshotView(afterScreenUpdates: false) : nil
        rebuild()
        window?.windowScene?.sizeRestrictions?.minimumSize = MacWindow.minimumSize
        guard let host = superview else { return }
        if let ghost {
            let clip = UIView(frame: bounds)   // cut to the strip as it narrows
            clip.clipsToBounds = true
            clip.isUserInteractionEnabled = false
            clip.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            ghost.frame = clip.bounds
            ghost.autoresizingMask = effectiveUserInterfaceLayoutDirection == .rightToLeft ? .flexibleLeftMargin : .flexibleRightMargin
            clip.addSubview(ghost)
            addSubview(clip)
            UIView.performWithoutAnimation { settleLayout() }   // the new rows start in place, not from nowhere
            // [Mac AAA 2026-11-16] The app's timings (`HQMotion`): the old rows fade in its quick step while the strip
            // travels in its pane step (0.15 and a literal 0.22 before).
            HQMotion.animate(HQMotion.quick, options: [.curveEaseOut], changes: { ghost.alpha = 0 }, completion: { _ in clip.removeFromSuperview() })
        }
        HQMotion.animate(Self.glide, options: [.curveEaseInOut, .beginFromCurrentState], changes: { host.layoutIfNeeded() })
    }

    /// [mac] Stress test #13: the window's width folded or opened the sidebar; the rows follow and the window may shrink
    /// to the rail's minimum.
    func widthStateChanged() {
        AppLog.note("mac", Self.isCollapsed ? "sidebar folded for a narrow window" : "sidebar opened for a wider window")
        rebuild()
        window?.windowScene?.sizeRestrictions?.minimumSize = MacWindow.minimumSize
    }

    private func placeToggle() {
        let folded = Self.isCollapsed
        let size = ((folded ? 38 : 32) * Self.chrome).rounded()
        toggle.setImage(UIImage(systemName: "sidebar.left"), for: .normal)
        // [mac-polish-1209] Symbol sizes on whole points (15 × 0.77 was 11.55 pt: soft strokes).
        toggle.setPreferredSymbolConfiguration(UIImage.SymbolConfiguration(pointSize: Self.glyphPoints((folded ? 19 : 15) * Self.chrome), weight: .regular), forImageIn: .normal)
        toggle.accessibilityLabel = folded ? "Show Sidebar" : "Hide Sidebar"
        toggle.toolTip = KeyCommands.tooltip(folded ? "Show Sidebar" : "Hide Sidebar", for: KeyCommands.toggleSidebar)
        NSLayoutConstraint.deactivate(toggleSize + [toggleLeading, toggleCentre])
        toggleSize = [toggle.widthAnchor.constraint(equalToConstant: size), toggle.heightAnchor.constraint(equalToConstant: size)]
        NSLayoutConstraint.activate(toggleSize + [folded ? toggleCentre : toggleLeading])
        // [mac-sidebar] The + across the foot from the toggle, at its size; folded, the rail keeps the toggle alone (a
        // right click on it still offers Add to Sidebar ▸).
        addButton.setImage(UIImage(systemName: "plus"), for: .normal)
        addButton.setPreferredSymbolConfiguration(UIImage.SymbolConfiguration(pointSize: Self.glyphPoints(15 * Self.chrome), weight: .regular), forImageIn: .normal)
        addButton.isHidden = folded
        NSLayoutConstraint.deactivate(addSize)
        addSize = [addButton.widthAnchor.constraint(equalToConstant: size), addButton.heightAnchor.constraint(equalToConstant: size)]
        NSLayoutConstraint.activate(addSize)
        // The gear at the toggle's size and weight: beside the + open, above the toggle on the folded rail.
        settingsButton.setImage(UIImage(systemName: "gearshape"), for: .normal)
        settingsButton.setPreferredSymbolConfiguration(UIImage.SymbolConfiguration(pointSize: Self.glyphPoints((folded ? 19 : 15) * Self.chrome), weight: .regular), forImageIn: .normal)
        NSLayoutConstraint.deactivate(settingsSize)
        NSLayoutConstraint.deactivate(settingsBesideAdd)
        NSLayoutConstraint.deactivate(settingsAboveToggle)
        NSLayoutConstraint.deactivate(railGatewayActive)
        NSLayoutConstraint.deactivate([footBottom, footAboveSettings])
        settingsSize = [settingsButton.widthAnchor.constraint(equalToConstant: size), settingsButton.heightAnchor.constraint(equalToConstant: size)]
        NSLayoutConstraint.activate(settingsSize)
        if folded {
            NSLayoutConstraint.activate(settingsAboveToggle)
            NSLayoutConstraint.activate(railGatewayActive)
            NSLayoutConstraint.activate([footAboveSettings])
        } else {
            NSLayoutConstraint.activate(settingsBesideAdd)
            NSLayoutConstraint.activate([footBottom])
        }
        layoutSettingsDot()
    }

    private func layoutSettingsDot() {
        guard settingsDot.superview != nil else { return }
        let side = (8 * Self.chrome).rounded()
        settingsDot.layer.cornerRadius = side / 2
        NSLayoutConstraint.deactivate(settingsDotConstraints)
        let dx = ((Self.isCollapsed ? 10 : 9) * Self.chrome).rounded()
        let dy = -((Self.isCollapsed ? 9 : 8) * Self.chrome).rounded()
        settingsDotConstraints = [
            settingsDot.widthAnchor.constraint(equalToConstant: side),
            settingsDot.heightAnchor.constraint(equalToConstant: side),
            settingsDot.centerXAnchor.constraint(equalTo: settingsButton.centerXAnchor, constant: dx),
            settingsDot.centerYAnchor.constraint(equalTo: settingsButton.centerYAnchor, constant: dy),
        ]
        NSLayoutConstraint.activate(settingsDotConstraints)
    }

    /// [mac-ui-issues] The add-on reminder's red dot on the gear (it was the count on More's Settings row, which the
    /// Mac no longer lists). VoiceOver and the tooltip say what it is for.
    func showSettingsDot(_ shown: Bool, spoken: String?) {
        if let last = lastSettingsDot, last.shown == shown, last.spoken == spoken { return }
        lastSettingsDot = (shown, spoken)
        let added = shown && settingsDot.superview == nil
        if added {
            settingsDot.backgroundColor = .systemRed
            settingsDot.isUserInteractionEnabled = false
            settingsDot.translatesAutoresizingMaskIntoConstraints = false
            settingsButton.addSubview(settingsDot)
        }
        if added || (shown && settingsDotConstraints.isEmpty) {
            layoutSettingsDot()
        }
        settingsDot.isHidden = !shown
        settingsButton.accessibilityValue = shown ? spoken : nil
        let settingsTip = KeyCommands.tooltip("Settings", for: KeyCommands.settings)
        settingsButton.toolTip = shown ? (spoken.map { "\(settingsTip): \($0)" } ?? settingsTip) : settingsTip
    }
    private let settingsDot = UIView()
    private var settingsDotConstraints: [NSLayoutConstraint] = []

    private func cancelPendingRowTaps() {
        rows.forEach { $0.cancelPendingTap() }
    }

    /// Keep the sidebar steady from the directory through its project pages. Coming from a
    /// sidebar shortcut instead keeps the shortcuts in place. A saved disclosure choice wins.
    @objc private func syncProjectShortcuts() {
        guard let tabs, !Self.isCollapsed, !sessionsProjectRows.isEmpty,
              tabs.services.account?.isOpenClaw != true else { return }
        let list = tabs.sessionsViewController
        let selected = tabs.selectedViewController === tabs.controller(for: .sessions)
        if !selected || (!list.isProjectDirectory && !list.isProjectPage) {
            browsingProjects = false
        } else if list.isProjectDirectory {
            browsingProjects = true
        }
        let fold = browsingProjects && tabs.split?.listFolded == false && tabs.split?.isShowingMacSettings != true
            && UserDefaults.standard.object(forKey: Self.sessionsProjectsFoldKey) == nil
        guard sessionsProjectsStack.isHidden != fold else { return }
        sessionsProjectsStack.isHidden = fold
        rows.first { $0.item.tag == HQTab.sessions.rawValue }?.setDisclosure(open: !fold) { [weak self] in
            self?.toggleSessionsProjectsFold()
        }
    }

    // A project can change through the middle column, search or Back without changing tabs.
    @objc private func sessionsListChanged(_ note: Notification) {
        guard let tabs, note.object as? SessionsViewController === tabs.sessionsViewController,
              tabs.selectedViewController === tabs.controller(for: .sessions) else { return }
        selectionChanged()
    }

    /// The selected tab changed (a click here, ⌘1…⌘5, a link that opened a chat, or opening/closing Settings).
    func selectionChanged() {
        cancelPendingRowTaps()
        guard let tabs else { return }
        let inSettings = tabs.split?.isShowingMacSettings == true
        let shown = inSettings ? nil : tabs.selectedViewController
        let sessionsSelected = !inSettings && shown === tabs.controller(for: .sessions)
        let activeProjectKey = sessionsSelected ? tabs.sessionsViewController.projectPageKey : nil
        syncProjectShortcuts()
        let allChats = sessionsSelected && activeProjectKey == nil && !tabs.sessionsViewController.isProjectDirectory
        let hasChildHighlight = !sessionsProjectsStack.isHidden && !sessionsProjectRows.isEmpty
            && (allChats || sessionsProjectRows.contains { $0.kind == activeProjectKey.map(MacSidebarProjectRow.Kind.project) })
        for row in rows {
            if hasChildHighlight, row.item.tag == HQTab.sessions.rawValue {
                row.isMarked = false
            } else {
                row.isMarked = row.controller != nil && row.controller === shown
            }
        }
        for projRow in sessionsProjectRows {
            switch projRow.kind {
            case .allChats: projRow.isMarked = allChats
            case .project(let key): projRow.isMarked = sessionsSelected && activeProjectKey == key
            case .newProject: projRow.isMarked = false
            }
        }
        foldedTools?.isMarked = shown.map { isTool($0) } ?? false   // [mac-layout]
        updateSettingsButtonHighlight(active: inSettings)
        // [bots-rail] a head is marked only while Bots is on show. [pinned-only] And the chat on show keeps its bot
        // listed only while Bots is: the bots again (which marks them).
        if Self.pinnedOnly, showsBots { botsChanged() } else { markHeads() }
        syncUsageProfile()
        // [mac-sidebar] A place picked by ⌘9 or a link, below the fold of a long list, scrolls into view (in its own list:
        // Mac polish #27). A Tool on the folded rail is its Tools button.
        let marked = rows.first(where: { $0.isMarked && !$0.isHidden }) ?? foldedTools.flatMap({ $0.isMarked ? $0 : nil })
        if let marked, marked.isDescendant(of: footScroll) { reveal(marked) } else {
            footBackToTop()   // [Mac UI check 2026-11-13] V27
            if let marked { reveal(marked) }
        }
    }

    private func updateSettingsButtonHighlight(active: Bool) {
        let iconInk = HQPalette.label.withAlphaComponent(traitCollection.userInterfaceStyle == .dark ? 0.68 : 0.62)
        settingsButton.layer.cornerCurve = .continuous
        settingsButton.layer.cornerRadius = Self.isCollapsed ? MacBotsRail.tileRadius : HQShape.radius(MacRadius.control, .control)
        settingsButton.backgroundColor = active ? (Self.isCollapsed ? MacBotsRail.tileFill : MacSelection.sidebarSelected) : .clear
        settingsButton.tintColor = active ? HQPalette.label : iconInk
        settingsButton.accessibilityTraits = active ? [.button, .selected] : .button
        PointerEffects.outlineDidLayout(settingsButton)
    }

    /// [mac] Stress test 2026-10-28 #54: the open tab's mark is the accent while the sidebar has the focus.
    /// Only marked (selected) rows change appearance on pane focus changes; unmarked rows are untouched.
    func focusChanged() {
        for row in rows where row.isMarked { row.recolor() }
        for row in sessionsProjectRows where row.isMarked { row.recolor() }
        if foldedTools?.isMarked == true { foldedTools?.recolor() }
        for head in heads.values where head.isMarked { head.recolor() }   // [bots-rail]
        for chat in chatRows.values where chat.isMarked { chat.recolor() }   // [chats-under]
        updateSettingsButtonHighlight(active: tabs?.split?.isShowingMacSettings == true)
    }

    /// [Mac AAA 2026-11-16] The rows and buttons alone, in order: as a tab bar every view under the sidebar was a "tab",
    /// so the scroll views and stacks that hold the rows (and the gateway line's frame) reached VoiceOver as four
    /// tabs with no name (read in the running app through the accessibility tree).
    override var accessibilityElements: [Any]? {
        get {
            var found: [Any] = []
            func walk(_ view: UIView) {
                guard !view.isHidden, view.alpha > 0.01 else { return }
                if view.isAccessibilityElement { found.append(view); return }
                if let own = view.accessibilityElements, view !== self { found.append(contentsOf: own); return }
                view.subviews.forEach(walk)
            }
            subviews.forEach(walk)
            // In reading order (top to bottom, then left to right), not the order the views were added in.
            func place(_ element: Any) -> CGRect {
                (element as? UIView).map { $0.convert($0.bounds, to: self) } ?? .zero
            }
            return found.sorted { a, b in
                let fa = place(a), fb = place(b)
                return abs(fa.midY - fb.midY) > 4 ? fa.midY < fb.midY : fa.minX < fb.minX
            }
        }
        set { _ = newValue }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        // [sidebar-usage] A short window keeps its rows: the block goes first.
        let fits = bounds.height >= Self.usageLeastHeight
        if fits != usageFits {
            usageFits = fits
            showUsage()
        }
        // [rail-names] The rail's outer edge.
        let rightToLeft = effectiveUserInterfaceLayoutDirection == .rightToLeft
        let gripWidth: CGFloat = 8
        railGrip.frame = CGRect(x: rightToLeft ? 0 : bounds.maxX - gripWidth, y: 0, width: gripWidth, height: bounds.height)
        railGrip.isHidden = false   // [sidebar-width] open, the same edge drags the sidebar's width
        bringSubviewToFront(railGrip)
        // [sidebar-width] Owner 2026-11-09 ("more room to breathe"): with Tools open the foot took its whole height and
        // left the bots their least, one bot and its chats in a tall window. The bots now keep what they need up to
        // half the sidebar; the places and Tools scroll in what is left.
        if showsBots {
            let content = stack.bounds.height + scroll.contentInset.top + scroll.contentInset.bottom
            // [Mac UI check 2026-11-13] The least and the half were measured with Search and New Chat inside the list,
            // which started just under the panel's top (or the gateway switcher). Now that they sit above it, the
            // list takes that much less, so the foot keeps the room it had (the folded rail in a short window lost
            // its Tools button to the bots' list, and "+" showed where it hadn't).
            let startedAt = Self.rowsTop + dp(8)
            let headerEnd = openHeader?.frame.maxY ?? startedAt
            let lead = max(0, headerEnd + stack.spacing - startedAt)
            var room = max(Self.botsMinHeight - lead, min(content, (bounds.height * 0.5).rounded() - lead))
            // [Mac AAA 2026-11-16] Open, a list too long for its room ends on a whole bot's row, not part way into the
            // next: a group's heading left alone at the foot faded out over a blank band (70 pt under "Unassigned" at
            // 640 pt tall) that the foot's Tools could have had. The room the bots don't use goes to the foot.
            if !Self.isCollapsed, content > room + 0.5, let end = botsRowEnd(within: room), end >= Self.botsMinHeight - lead {
                room = end
            }
            if abs(botsRoom.constant - room) > 0.5 { botsRoom.constant = room }
        }
        placeFade()
    }

    /// [Mac AAA 2026-11-16] The foot of the last bot's row (or chat) that ends within `room` points of the bots' list,
    /// never a group's heading (its group would read empty): where an open list too long for its room should end.
    private func botsRowEnd(within room: CGFloat) -> CGFloat? {
        let top = -scroll.contentInset.top
        let views = stack.arrangedSubviews.flatMap { $0 === botsStack ? botsStack.arrangedSubviews : [$0] }
            .filter { !$0.isHidden && $0.bounds.height >= 12 }
        let rows = views.map { (frame: $0.convert($0.bounds, to: scroll), heading: $0 is MacSidebarHeading) }
        guard let last = rows.lastIndex(where: { $0.frame.maxY - top <= room + 0.5 }) else { return nil }
        // A heading, or a group's first row under its heading (the two would fade out together at the foot, the
        // heading-fade rule): the list ends on the row before the heading.
        let pick = rows[last].heading ? last - 1 : last > 0 && rows[last - 1].heading ? last - 2 : last
        return pick >= 0 ? (rows[pick].frame.maxY - top).rounded(.up) : nil
    }

    /// Each list's foot fades while rows lie below it, and its top while rows lie above it (Mac polish #51: a row
    /// scrolled under the top was cut through on a hard line); scrolled to that end (or all in view) it is drawn whole.
    private func placeFade() {
        // Owner 2026-11-09 on Mac 915: the Tools list "can scroll left to right a little - not just up and down".
        // The sidebar's lists only ever move up and down: a sideways nudge from the trackpad is put straight back.
        for list in [scroll, footScroll] where list.contentOffset.x != 0 { list.contentOffset.x = 0 }
        let scrollOverflows = scroll.contentOffset.y + scroll.contentInset.top > 1
            || scroll.contentSize.height + scroll.contentInset.bottom - (scroll.contentOffset.y + scroll.bounds.height) > 1
        if scrollOverflows || scroll.layer.mask != nil {
            let scrollRows = rowFrames(in: scroll)
            let scrollFoot = peekFade(of: scroll, frames: scrollRows)
            let scrollHead = peekHeadFade(of: scroll, frames: scrollRows)
            let scrollHeading = loneHeading() ?? railCutFace(frames: scrollRows, footFade: scrollFoot)
            Self.fadeEdges(of: scroll, with: fade, lastKey: &lastBotsFadeKey, heading: scrollHeading, foot: scrollFoot, head: scrollHead)
        }
        let footOverflows = footScroll.contentOffset.y + footScroll.contentInset.top > 1
            || footScroll.contentSize.height + footScroll.contentInset.bottom - (footScroll.contentOffset.y + footScroll.bounds.height) > 1
        if footOverflows || footScroll.layer.mask != nil {
            let footRows = rowFrames(in: footScroll)
            Self.fadeEdges(of: footScroll, with: footFade, lastKey: &lastFootFadeKey,
                           foot: peekFade(of: footScroll, frames: footRows),
                           head: peekHeadFade(of: footScroll, frames: footRows))
        }
    }

    /// [Mac AAA 2026-11-16] The folded rail: a face cut by the line under the faces is drawn not at all (a dim smudge
    /// of two thirds of a face was left under the fade), the face above it fading out as the list's "more below".
    private func railCutFace(frames: [CGRect], footFade: CGFloat) -> (start: CGFloat, end: CGFloat)? {
        guard Self.isCollapsed, showsBots else { return nil }
        let top = scroll.contentOffset.y, height = scroll.bounds.height
        let below = scroll.contentSize.height + scroll.contentInset.bottom - (top + height)
        guard below > 1, let cut = frames.first(where: { $0.maxY - top > height + 0.5 && $0.minY - top < height - 0.5 }),
              height - (cut.minY - top) < SidebarRules.headPeek * cut.height else { return nil }
        let start = height - footFade
        return (start, max(start, cut.minY - top))
    }

    /// [Mac AAA 2026-11-16] sidebar S3: the list's top fade, tall enough that a sliver of a row cut by the top never
    /// reads as a whole row cut in half (`SidebarRules.peekHeadFade`).
    private func peekHeadFade(of list: UIScrollView, frames: [CGRect]) -> CGFloat {
        let top = list.contentOffset.y
        let rows = frames.map { SidebarRules.ListRow(top: $0.minY - top, bottom: $0.maxY - top, heading: false) }
        return SidebarRules.peekHeadFade(rows: rows, height: list.bounds.height, above: top + list.contentInset.top,
                                         strict: list === footScroll)
    }

    /// [Mac AAA 2026-11-16] The list's foot fade, tall enough that a row always reads faded where more lies below
    /// (`SidebarRules.peekFade`).
    private func peekFade(of list: UIScrollView, frames: [CGRect]) -> CGFloat {
        let top = list.contentOffset.y
        let rows = frames.map { SidebarRules.ListRow(top: $0.minY - top, bottom: $0.maxY - top, heading: false) }
        // [Mac AAA 2026-11-16] The folded rail's faces: a face cut by the line under them read as half a face (two
        // thirds of Ivy's at the smallest window) and is let go into the fade as the foot list's top rows are.
        let strict = list === scroll && Self.isCollapsed
        return SidebarRules.peekFade(rows: rows, height: list.bounds.height,
                                     below: list.contentSize.height + list.contentInset.bottom - (top + list.bounds.height),
                                     peek: strict ? SidebarRules.headPeek : SidebarRules.peek)
    }

    /// After Mac polish #33 (Marketplace made the Tools one row longer): in a standard window the bots' list stopped on
    /// a group's heading (Unassigned) with its one bot a ghost under the fade, or out of sight, so the group read as
    /// empty. The foot fade starts above such a heading instead, so the list ends on the bot above it and the heading
    /// fades out as more to scroll to (`SidebarRules.headingFade`). The places and Tools stay whole.
    private func loneHeading() -> (start: CGFloat, end: CGFloat)? {
        guard showsBots, !Self.isCollapsed else { return nil }
        let rows = botsStack.arrangedSubviews.filter { !$0.isHidden }.map { view in
            let frame = view.convert(view.bounds, to: stack)
            return SidebarRules.ListRow(top: frame.minY, bottom: frame.maxY, heading: view is MacSidebarHeading)
        }
        return SidebarRules.headingFade(rows: rows, top: scroll.contentOffset.y, height: scroll.bounds.height,
                                        below: scroll.contentSize.height - (scroll.contentOffset.y + scroll.bounds.height))
    }

    private static func fadeEdges(of list: UIScrollView, with mask: CAGradientLayer, lastKey: inout FadeKey?,
                                  heading: (start: CGFloat, end: CGFloat)? = nil,
                                  foot: CGFloat? = nil, head: CGFloat? = nil) {
        let height = list.bounds.height
        guard height > 0 else { return }
        let fades = SidebarRules.fadeStops(above: list.contentOffset.y + list.contentInset.top,
                                           below: list.contentSize.height + list.contentInset.bottom - (list.contentOffset.y + height),
                                           height: height, footFade: foot, headFade: head)
        let key: FadeKey
        if let fades {
            let bottom = heading.map { max(fades.top, $0.start / height) } ?? fades.bottom
            let gone = heading.map { min(1, max(bottom, $0.end / height)) } ?? 1
            key = FadeKey(bounds: list.bounds, top: fades.top, bottom: bottom, gone: gone, active: true)
        } else {
            key = FadeKey(bounds: .zero, top: 0, bottom: 1, gone: 1, active: false)
        }
        if key == lastKey { return }
        lastKey = key
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        if key.active {
            mask.frame = key.bounds   // the scroll view's bounds move as it scrolls; the mask moves with them
            // A lone heading at the foot: clear from its foot down, faded across it (`loneHeading`).
            mask.colors = [key.top > 0 ? UIColor.clear.cgColor : UIColor.black.cgColor, UIColor.black.cgColor,
                           UIColor.black.cgColor, key.bottom < 1 ? UIColor.clear.cgColor : UIColor.black.cgColor,
                           key.bottom < 1 ? UIColor.clear.cgColor : UIColor.black.cgColor]
            mask.locations = [0, NSNumber(value: Double(key.top)), NSNumber(value: Double(key.bottom)), NSNumber(value: Double(key.gone)), 1]
            if list.layer.mask !== mask { list.layer.mask = mask }
        } else if list.layer.mask != nil {
            list.layer.mask = nil
        }
        CATransaction.commit()
    }

    private func recolor() {
        // Transparent over the unified behind-window frosted glass shell (`MacGlassShell`); no hard divider wall
        // because the floating rounded content canvas card beside the sidebar provides clean spatial separation.
        backgroundColor = .clear
        isOpaque = false
        let iconInk = HQPalette.label.withAlphaComponent(traitCollection.userInterfaceStyle == .dark ? 0.68 : 0.62)
        toggle.tintColor = iconInk
        addButton.tintColor = iconInk
        settingsButton.tintColor = iconInk
        dropLine.backgroundColor = tintColor
        footerBarRule.backgroundColor = HQPalette.paneLine
        footerBarRule.isHidden = Self.isCollapsed
        footerBarRuleHeight.constant = HQShape.pixel(traitCollection.displayScale)
        selectionChanged()
        rows.forEach { $0.recolor() }
        sessionsProjectRows.forEach { $0.recolor() }
        foldedTools?.recolor()
        toolsHeading?.recolor()
        heads.values.forEach { $0.recolor() }   // [bots-rail]
        chatRows.values.forEach { $0.recolor() }   // [chats-under]
        railAdd?.recolor()
        (stack.arrangedSubviews + botsStack.arrangedSubviews + foot.arrangedSubviews + footEdge.subviews)
            .compactMap { $0 as? MacRailLine ?? ($0 as? SeparatorRow)?.line }.forEach { $0.recolor() }
        footEdge.subviews.forEach { $0.isHidden = !Theme.isDesktop }   // [sidebar-foot-line]
        botsStack.arrangedSubviews.compactMap { $0 as? MacSidebarHeading }.forEach { $0.recolor() }
        botsStack.arrangedSubviews.compactMap { $0 as? MacSidebarEmptyHint }.forEach { $0.recolor() }
        openHeader?.recolor()
    }

    /// [sidebar-light] A pane beside the strip laid out (a page pushed or popped, the list folded or opened). The
    /// sidebar no longer listens ([refine 2026-12-08]); the empty right pane still does (`DetailPlaceholderViewController`).
    static let neighbourMayChange = Notification.Name("hq.macSidebar.neighbourMayChange")

    /// [1A] Rebuilds the foldable Projects list nested under `Sessions` in the open Mac sidebar (`All Chats`,
    /// each active project with its status-safe tinted folder icon + live amber/working/blue count, and `+ New Project`).
    func sessionsProjectsChanged(force: Bool = false) {
        let folded = Self.isCollapsed
        guard !folded, let tabs, let store = tabs.sessionsViewController.store, tabs.services.account?.isOpenClaw != true else {
            sessionsProjectsStack.isHidden = true
            return
        }
        let pills = store.pillProjects(order: tabs.sessionsViewController.chipBots.map(\.id)).filter { !$0.archived }
        let projects = store.displayProjectsByProfile
        let bot = store.botFilter
        var totalChats = 0
        var countsByProject: [String: (total: Int, needs: Int, busy: Int, ready: Int)] = [:]
        for session in store.sessions where bot == nil || session.profile == bot {
            totalChats += 1
            let pKey = SessionProjects.key(for: session, projectsByProfile: projects)
            var entry = countsByProject[pKey] ?? (0, 0, 0, 0)
            entry.total += 1
            switch SessionProjectState.primary(session) {
            case .needsYou: entry.needs += 1
            case .ready: entry.ready += 1
            case .working: entry.busy += 1
            case .quiet: break
            }
            countsByProject[pKey] = entry
        }
        let hasProjects = !pills.isEmpty
        let hidden = !hasProjects || sessionsProjectsFolded
        let sig = "\(hidden)|\(totalChats)|" + pills.map { pill in
            let c = countsByProject[pill.key] ?? (0, 0, 0, 0)
            let look = store.projectLook(pill.key)
            return "\(pill.key):\(pill.entry.displayName):\(c.total):\(c.needs):\(c.busy):\(c.ready):\(look.emoji ?? ""):\(look.symbol ?? ""):\(look.color.map(String.init) ?? "")"
        }.joined(separator: ";")
        if !force, sig == lastSessionsProjectsSignature {
            return
        }
        lastSessionsProjectsSignature = sig
        sessionsProjectsStack.isHidden = hidden
        if let sessionsRow = rows.first(where: { $0.item.tag == HQTab.sessions.rawValue }) {
            sessionsRow.setDisclosure(open: !sessionsProjectsFolded, hidden: !hasProjects) { [weak self] in
                self?.toggleSessionsProjectsFold()
            }
        }
        guard !hidden else {
            if !sessionsProjectRows.isEmpty {
                sessionsProjectsStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
                sessionsProjectRows = []
            }
            return
        }

        // Fast path: when the ordered list of project keys is unchanged (e.g. a busy/ready count flip on Send or
        // every 250 ms step tick), update existing rows in place instead of destroying and recreating every view.
        let expectedKinds: [MacSidebarProjectRow.Kind] = [.allChats] + pills.map { .project($0.key) } + [.newProject]
        if !force, sessionsProjectRows.count == expectedKinds.count,
           zip(sessionsProjectRows, expectedKinds).allSatisfy({ $0.kind == $1 }) {
            syncProjectShortcuts()
            sessionsProjectRows[0].update(title: "All Chats", look: ProjectLook(), total: totalChats, needs: 0, busy: 0, ready: 0)
            for (idx, pill) in pills.enumerated() {
                let c = countsByProject[pill.key] ?? (0, 0, 0, 0)
                sessionsProjectRows[idx + 1].update(title: pill.label, pathSuffix: pill.pathSuffix, look: store.projectLook(pill.key),
                                                    total: c.total, needs: c.needs, busy: c.busy, ready: c.ready)
            }
            return
        }

        sessionsProjectsStack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        sessionsProjectRows = []

        let allRow = MacSidebarProjectRow(kind: .allChats, title: "All Chats", projectKey: nil, look: ProjectLook(),
                                          total: totalChats, needs: 0, busy: 0, ready: 0)
        allRow.addAction(UIAction { [weak self] _ in self?.openSidebarProject(nil) }, for: .touchUpInside)
        sessionsProjectsStack.addArrangedSubview(allRow)
        sessionsProjectRows.append(allRow)

        for pill in pills {
            let c = countsByProject[pill.key] ?? (0, 0, 0, 0)
            let row = MacSidebarProjectRow(kind: .project(pill.key), title: pill.label, pathSuffix: pill.pathSuffix, projectKey: pill.key,
                                           look: store.projectLook(pill.key), total: c.total,
                                           needs: c.needs, busy: c.busy, ready: c.ready)
            row.addAction(UIAction { [weak self] _ in self?.openSidebarProject(pill.key) }, for: .touchUpInside)
            sessionsProjectsStack.addArrangedSubview(row)
            sessionsProjectRows.append(row)
        }

        let newRow = MacSidebarProjectRow(kind: .newProject, title: "New Project", projectKey: nil, look: ProjectLook(),
                                          total: 0, needs: 0, busy: 0, ready: 0)
        newRow.addAction(UIAction { [weak self] _ in
            guard let self, let tabs = self.tabs else { return }
            self.activateSessionsTab()
            tabs.sessionsViewController.organizer?.newProjectFromFilter(profile: nil)
        }, for: .touchUpInside)
        sessionsProjectsStack.addArrangedSubview(newRow)
        sessionsProjectRows.append(newRow)

        selectionChanged()
    }

    private func toggleSessionsProjectsFold() {
        sessionsProjectsFolded = !sessionsProjectsStack.isHidden
        sessionsProjectsChanged(force: true)
    }

    private func activateSessionsTab() {
        guard let tabs, let controller = tabs.controller(for: .sessions) else { return }
        if let split = tabs.split {
            split.switchPlace(to: controller) { tabs.pick(controller) }
        } else {
            tabs.pick(controller)
        }
    }

    private func openSidebarProject(_ key: String?) {
        guard let tabs else { return }
        activateSessionsTab()
        tabs.sessionsViewController.openProjectFromSidebar(key)
        MacSelection.focus(on: .sidebar)
        selectionChanged()
    }

    /// What the rows sit on: the frosted glass shell fallback tint (what a face's badges are ringed in here).
    static var panelColor: UIColor {
        MacGlassShell.fallbackShellColor
    }
}

// MARK: Editing in place ([mac-sidebar])

extension MacSidebar: UIContextMenuInteractionDelegate, UIDragInteractionDelegate, UIDropInteractionDelegate {
    func contextMenuInteraction(_ interaction: UIContextMenuInteraction,
                                configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
        // [bots-rail] A head's menu is its row's in the Bots list. [rail-more] A group chat's too (Group Info, Pin…).
        if let heading = interaction.view as? MacSidebarHeading {
            if let id = heading.sectionId {
                return tabs?.botsViewController.organizer?.sectionContextMenu(id)
            }
            if let accountId = heading.gatewayAccountId,
               let meta = unifiedRoster?.metaByAccountId[accountId],
               let appModel = tabs?.services as? AppModel {
                let ordered = unifiedRoster?.orderedAccountIds ?? []
                let host = tabs?.botsViewController
                return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak appModel, weak host] _ in
                    appModel?.gatewayHeaderMenu(for: meta, orderedIds: ordered, from: host)
                }
            }
        }
        // [Mac UI check 2026-11-13] A chat under its bot: that chat's own actions (Pin, Rename…, Move to Project,
        // Archive, Delete…), the same menu its row in Sessions has. "N more" keeps the sidebar's menu.
        if let chat = interaction.view as? MacSidebarChat, let session = chat.session {
            guard let organizer = tabs?.sessionsViewController.organizer else { return nil }
            return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak organizer, weak chat] _ in
                guard let organizer, let chat else { return nil }
                return organizer.uiMenu(for: session, anchor: chat)
            }
        }
        if let head = interaction.view as? MacRailHead {
            switch head.item {
            case .bot(let bot): return tabs?.botsViewController.organizer?.contextMenu(for: bot)
            case .scopedBot(let scoped):
                if scoped.accountId == tabs?.services.account?.id {
                    return tabs?.botsViewController.organizer?.contextMenu(for: scoped.bot)
                }
                return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
                    let open = UIAction(title: "Open Chat", image: UIImage(systemName: "bubble.left")) { [weak self] _ in
                        self?.openScopedBotChat(scoped)
                    }
                    return UIMenu(title: "\(scoped.bot.name) · \(scoped.gatewayTitle)", children: [open])
                }
            case .room(let room):
                guard let host = tabs?.botsViewController, let groups = tabs?.services as? GroupServices else { return nil }
                return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak host, weak head] _ in
                    guard let host else { return nil }
                    // Mac polish #31: the list's own room menu, with its Move to Section.
                    return BotMenuNode.uiMenu(host.roomMenuNodes(room, services: groups, source: { head }), title: room.name).menu
                }
            case .scopedRoom(let scoped):
                if scoped.accountId == tabs?.services.account?.id,
                   let host = tabs?.botsViewController, let groups = tabs?.services as? GroupServices {
                    return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak host, weak head] _ in
                        guard let host else { return nil }
                        return BotMenuNode.uiMenu(host.roomMenuNodes(scoped.room, services: groups, source: { head }), title: scoped.room.name).menu
                    }
                }
                return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self] _ in
                    let open = UIAction(title: "Open Group Chat", image: UIImage(systemName: "bubble.left.and.bubble.right")) { [weak self] _ in
                        self?.openScopedRoom(scoped)
                    }
                    return UIMenu(title: "\(scoped.room.name) · \(scoped.gatewayTitle)", children: [open])
                }
            }
        }
        if let separator = interaction.view as? SeparatorRow {   // [sidebar-separators]
            let entry = separator.entry
            return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { _ in SidebarEditing.separatorMenu(entry) }
        }
        let hit = row(at: interaction.view.map { $0.convert(location, to: self) } ?? location)
        // [mac-layout] A tool's menu: make it one of the places (it leaves Tools for Settings › Tabs' list).
        if let hit, let controller = rows[hit.index].controller, isTool(controller), let choice = hit.choice {
            return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { _ in
                var items: [UIMenuElement] = []
                if choice == .page("tasks") {
                    items.append(UIAction(title: "Open in New Window", image: UIImage(systemName: "macwindow.badge.plus")) { _ in
                        MacTasksWindow.open()
                    })
                }
                items.append(UIAction(title: "Move to Sidebar", image: UIImage(systemName: "arrow.up.to.line")) { _ in
                    SidebarEditing.add(choice)
                })
                return UIMenu(children: items)
            }
        }
        // [rail-more] Folded, a right click on the rail's empty space offers the gateways too (with more than one).
        let gateways = Self.isCollapsed && hit == nil ? tabs?.botsViewController.gatewaySwitcher.flatMap { $0.isActive ? $0 : nil } : nil
        // Mac polish #30: and the bots' Sort By and Group By, which the sidebar's bots follow (the Bots list's Filter
        // button, where they live, is never on show on the Mac).
        let bots = hit == nil && showsBots ? tabs?.botsViewController : nil
        return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { [weak self, weak bots] _ in
            if let hit { return SidebarEditing.rowMenu(for: hit.choice) }
            var lead: [UIMenuElement] = []
            if let gateways { lead.append(UIMenu(title: "Gateways", image: UIImage(systemName: "network"), children: gateways.menu([]).children)) }
            if let bots, case let arrange = bots.arrangeMenus(changed: { self?.botsChanged() }), !arrange.isEmpty {
                // [chats-under] And Chats Under Bots, from the same Filter menu.
                lead.append(UIMenu(options: .displayInline, children: arrange + [bots.chatsUnderMenu()]))
            }
            // [mac] Filter › Show Hidden Bots: the hidden bots under a Hidden heading.
            if let bots, let hidden = bots.showHiddenAction(changed: { self?.botsChanged() }) {
                lead.append(UIMenu(options: .displayInline, children: [hidden]))
            }
            return UIMenu(children: lead + SidebarEditing.spaceMenu().children)
        }
    }

    // A row's drag carries its place (`TabChoice`); only within this app, only onto this sidebar.
    func dragInteraction(_ interaction: UIDragInteraction, itemsForBeginning session: UIDragSession) -> [UIDragItem] {
        // [rail-more] A bot's head: moved among the heads (`railDrop`), as its row is in the list. Mac polish #31: a group
        // chat's: filed into a section (`roomDrop`), as its row is.
        if let head = interaction.view as? MacRailHead {
            guard tabs?.botsViewController.organizer?.editing != nil else { return [] }
            let item = UIDragItem(itemProvider: NSItemProvider())
            item.localObject = MacBotsRail.DragBox(key: head.item.key)
            return [item]
        }
        if let separator = interaction.view as? SeparatorRow {   // [sidebar-separators]
            let item = UIDragItem(itemProvider: NSItemProvider())
            item.localObject = SidebarEditing.DragBox(entry: separator.entry, sourceAccountID: tabs?.services.account?.id)
            return [item]
        }
        guard let row = interaction.view as? Row, let tag = row.controller?.tabBarItem.tag, let choice = TabChoice(tag: tag) else { return [] }
        let item = UIDragItem(itemProvider: NSItemProvider())
        item.localObject = SidebarEditing.DragBox(entry: .place(choice), sourceAccountID: tabs?.services.account?.id)
        return [item]
    }

    func dragInteraction(_ interaction: UIDragInteraction, sessionIsRestrictedToDraggingApplication session: UIDragSession) -> Bool { true }

    func dropInteraction(_ interaction: UIDropInteraction, canHandle session: UIDropSession) -> Bool {
        let box = session.localDragSession?.items.first?.localObject
        return box is SidebarEditing.DragBox || box is MacBotsRail.DragBox || SessionFileDrop.carriesFiles(session)   // [spring-drop]
    }

    func dropInteraction(_ interaction: UIDropInteraction, sessionDidUpdate session: UIDropSession) -> UIDropProposal {
        if session.localDragSession == nil {   // [spring-drop] files from the Finder: a chat's row held under them opens
            return UIDropProposal(operation: interaction.view === foot ? .cancel : fileDrop.update(session))
        }
        if let bot = railDragBot(session) {   // [rail-more]
            guard interaction.view !== foot, let landing = railLanding(bot, at: session.location(in: stack).y) else {
                dropLine.isHidden = true
                return UIDropProposal(operation: .forbidden)
            }
            showRailDropLine(landing)
            return UIDropProposal(operation: .move)
        }
        if let room = railDragRoom(session) {   // Mac polish #31
            guard interaction.view !== foot, let landing = roomLanding(room, at: session.location(in: stack).y) else {
                dropLine.isHidden = true
                return UIDropProposal(operation: .forbidden)
            }
            showRoomDropLine(landing.block)
            return UIDropProposal(operation: .move)
        }
        if showsBots, interaction.view !== foot {
            dropLine.isHidden = true
            return UIDropProposal(operation: .forbidden)
        }
        guard let gap = dropGap(session) else { dropLine.isHidden = true; return UIDropProposal(operation: .cancel) }
        showDropLine(at: gap)
        return UIDropProposal(operation: .move)
    }

    func dropInteraction(_ interaction: UIDropInteraction, sessionDidExit session: UIDropSession) {
        dropLine.isHidden = true
        if interaction.view !== foot { fileDrop.exit() }
    }

    func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnd session: UIDropSession) {
        dropLine.isHidden = true
        fileDrop.exit()
    }

    func dropInteraction(_ interaction: UIDropInteraction, performDrop session: UIDropSession) {
        dropLine.isHidden = true
        if session.localDragSession == nil {   // [spring-drop]
            if interaction.view !== foot { fileDrop.perform(session) }
            return
        }
        if let bot = railDragBot(session) {   // [rail-more]
            if interaction.view !== foot, let landing = railLanding(bot, at: session.location(in: stack).y) { railDrop(bot, landing) }
            return
        }
        if let room = railDragRoom(session) {   // Mac polish #31
            if interaction.view !== foot, let landing = roomLanding(room, at: session.location(in: stack).y) { roomDrop(room, landing) }
            return
        }
        if showsBots, interaction.view !== foot { return }
        guard let box = session.localDragSession?.items.first?.localObject as? SidebarEditing.DragBox,
              box.sourceAccountID == tabs?.services.account?.id,
              box.sourceAccountID == MainTabController.current?.services.account?.id,
              let gap = dropGap(session) else { return }
        let placed = dropRows
        SidebarEditing.move(box.entry, before: gap < placed.count ? placed[gap].entry : nil)
    }

    /// The rows a dragged place or separator can land between, top to bottom: the places on show that Settings › Tabs
    /// orders, and the separators. Bots' row is built but never shown here and the Tools keep their own order, so
    /// neither counts (with Bots first in the list, its missing superview cancelled every drop).
    private var dropRows: [(view: UIView, entry: SidebarEntry)] {
        let order = TabOrder.displayed(TabOrder.tabs(for: tabs?.services.account?.id), openClaw: tabs?.services.account?.isOpenClaw == true)
        let places: [(view: UIView, entry: SidebarEntry)] = rows.compactMap { row in
            guard row.superview != nil, !row.isTool, let choice = row.controller.flatMap({ TabChoice(tag: $0.tabBarItem.tag) }),
                  order.contains(choice) else { return nil }
            return (row, .place(choice))
        }
        let lines: [(view: UIView, entry: SidebarEntry)] = separators.filter { $0.superview != nil }.map { ($0, $0.entry) }
        return (places + lines).sorted { $0.view.frame.minY < $1.view.frame.minY }
    }

    /// The gap between Settings › Tabs places (More stays last) nearest the pointer: 0 above the first, n below the last.
    private func dropGap(_ session: UIDropSession) -> Int? {
        let placed = dropRows.map(\.view)
        guard !placed.isEmpty else { return nil }
        guard let host = placed[0].superview else { return nil }
        let y = session.location(in: host).y   // the foot's stack, or the scrolling one
        return placed.firstIndex { y < $0.frame.midY } ?? placed.count
    }

    private func showDropLine(at gap: Int) {
        let placed = dropRows.map(\.view)
        guard !placed.isEmpty else { return }
        guard let host = placed[0].superview as? UIStackView else { return }
        let y = gap < placed.count ? placed[gap].frame.minY - host.spacing / 2 : placed[placed.count - 1].frame.maxY + host.spacing / 2
        // The places sit in the foot's scroll view while the bots are in the sidebar: draw inside `footScroll` so it clips cleanly on scroll.
        let canvas: UIView = host === foot ? footScroll : scroll
        if dropLine.superview !== canvas { canvas.addSubview(dropLine) }
        dropLine.frame = host.convert(CGRect(x: dp(6), y: y - 1, width: host.bounds.width - dp(12), height: dp(2)), to: canvas)
        dropLine.layer.cornerRadius = dp(2)
        dropLine.backgroundColor = tintColor
        dropLine.isHidden = false
        canvas.bringSubviewToFront(dropLine)
    }

    // MARK: Moving a head ([rail-more])

    /// The bot a head's drag carries, as the roster has it now.
    private func railDragBot(_ session: UIDropSession) -> Bot? {
        guard let box = session.localDragSession?.items.first?.localObject as? MacBotsRail.DragBox else { return nil }
        return heads[box.key]?.bot
    }

    /// The group chat a head's drag carries (Mac polish #31).
    private func railDragRoom(_ session: UIDropSession) -> GroupRowModel? {
        guard let box = session.localDragSession?.items.first?.localObject as? MacBotsRail.DragBox else { return nil }
        return heads[box.key]?.item.room
    }

    /// Mac polish #31: where a dragged group chat would be filed: the group of heads under the pointer, by the list's
    /// rule for a room's drop (`GroupList.drop`): a section files it there, the bots' own group or Group Chats takes it
    /// out of its section. nil: no drop there (the pins), or it is filed there already. Its place in the group is the
    /// list's (by activity), so the line goes under the group.
    func roomLanding(_ room: GroupRowModel, at y: CGFloat) -> (block: BotListSectionID, section: String?)? {
        let shown = shownHeads
        guard let under = shown.first(where: { y < frameOf($0).maxY }) ?? shown.last,
              case .section(let section)? = GroupList.drop(room: true, over: under.block), section != room.sectionId else { return nil }
        return (under.block, section)
    }

    func roomDrop(_ room: GroupRowModel, _ landing: (block: BotListSectionID, section: String?)) {
        guard let store = (tabs?.services as? GroupServices)?.groupStore else { return }
        Haptics.play(.light)
        store.setSection(room.id, landing.section)   // on this device, as the list's drop
        AppLog.note("mac", "rail: group chat moved to \(landing.block)")
        HQAnnounce.say("\(room.name), moved")
    }

    /// The drop line under the last head of `block`, where a dragged group chat would go.
    private func showRoomDropLine(_ block: BotListSectionID) {
        guard let last = shownHeads.last(where: { $0.block == block }) else { dropLine.isHidden = true; return }
        drawRailDropLine(at: frameOf(last).maxY + stack.spacing / 2)
    }

    /// Where a dragged head would land, `y` down the heads' stack: before the head whose middle is below it, in that
    /// head's list block, or after the last head of the block above when the pointer is in the gap between groups.
    /// `rows`: that block's bots in their new order (`block` .tiles: the tiles'). nil: no drop there, by the list's own
    /// rules (`BotsOrganizer.rowLanding`): group chats, a pin filed into a section, a hidden bot, a read-only gateway.
    struct RailLanding: Equatable {
        var block: BotListSectionID
        var index: Int
        var rows: [String]
        /// The head the line sits above (nil: below the block's last head).
        var before: String?
        var after: String?
    }

    func railLanding(_ bot: Bot, at y: CGFloat) -> RailLanding? {
        guard let organizer = tabs?.botsViewController.organizer, let editing = organizer.editing else { return nil }
        let shown = shownHeads
        guard let source = heads[bot.id]?.block, !shown.isEmpty else { return nil }
        // [mac] Over an empty section (its heading or hint): filed there, as a drop on the list's empty section.
        if let empty = emptySection(at: y) {
            let block = BotListSectionID.user(empty)
            guard block != source, !bot.pinned, !bot.hidden, !editing.isReadOnly, organizer.target(for: block) != nil else { return nil }
            return RailLanding(block: block, index: 0, rows: [bot.id], before: nil, after: nil)
        }
        // The head the drop goes before, and the block it lands in.
        var block: BotListSectionID
        var beforeKey: String?
        if let next = shown.firstIndex(where: { y < self.frameOf($0).midY }) {
            let head = shown[next]
            // Above a group's first head, in the gap (the line between groups) or the head above's lower half: the end
            // of the block above.
            if next > 0, shown[next - 1].block != head.block, y < frameOf(head).minY {
                block = shown[next - 1].block
            } else {
                block = head.block
                beforeKey = head.item.key
            }
        } else {
            block = shown[shown.count - 1].block
        }
        // The Pinned section's rows follow the tiles in one group: past the tiles they are their own block.
        let members = shown.filter { $0.block == block }.compactMap(\.bot).map(\.id)
        guard !members.isEmpty || block == source else { return nil }
        if block != source {
            switch block {
            case .tiles: guard !bot.hidden else { return nil }   // a bot dropped among the tiles is pinned
            case .pinned, .user, .unassigned: guard !bot.pinned, !bot.hidden, !editing.isReadOnly, organizer.target(for: block) != nil else { return nil }
            default: return nil
            }
        } else if !(BotsOrganizer.isOrderedBlock(block) || block == .tiles) {
            return nil
        }
        // Its place among the block's bots (a group chat's tile after them counts as the end).
        var index = beforeKey.flatMap { members.firstIndex(of: $0) } ?? members.count
        if let from = members.firstIndex(of: bot.id), from < index { index -= 1 }
        var rows = members.filter { $0 != bot.id }
        index = min(index, rows.count)
        rows.insert(bot.id, at: index)
        // Where it is now: no drop line, nothing to do.
        if block == source, rows == members { return nil }
        return RailLanding(block: block, index: index, rows: rows,
                           before: index + 1 < rows.count ? rows[index + 1] : nil, after: index > 0 ? rows[index - 1] : nil)
    }

    /// [mac] The empty section whose heading or hint is at `y` in the rows' stack.
    private func emptySection(at y: CGFloat) -> String? {
        let views = botsStack.arrangedSubviews
        for (index, view) in views.enumerated() {
            guard let hint = view as? MacSidebarEmptyHint else { continue }
            var area = frameOf(hint)
            if index > 0, let heading = views[index - 1] as? MacSidebarHeading, heading.sectionId == hint.sectionId {
                area = area.union(frameOf(heading))
            }
            if y >= area.minY, y < area.maxY { return hint.sectionId }
        }
        return nil
    }

    /// The drop: within its block the head takes its new place (the tiles' order, or the rows' and Sort By › Manual,
    /// both kept on this device); into another block it is filed there first (Pin, or Move to Section), as a row
    /// dropped on another block of the list is (`BotsOrganizer.dropRow`).
    func railDrop(_ bot: Bot, _ landing: RailLanding) {
        guard let tabs, let organizer = tabs.botsViewController.organizer, let editing = organizer.editing else { return }
        let source = heads[bot.id]?.block
        if landing.block == .tiles {
            if source == .tiles {
                let before = shownHeads.filter { $0.block == .tiles }.compactMap(\.bot).map(\.id)
                Haptics.play(.light)
                editing.placeTiles(before: before, after: landing.rows)
            } else if bot.pinned {
                // A pin past the six takes the place of the tile it was dropped before (the last one at the end).
                organizer.drop(bot, on: .tiles, slot: min(landing.index, max(landing.rows.count - 2, 0)))
            } else {
                organizer.drop(bot, on: .tiles)
            }
        } else {
            if landing.block != source, let target = organizer.target(for: landing.block) { organizer.drop(bot, on: target) }
            else { Haptics.play(.light) }
            organizer.placeRows(landing.rows, in: landing.block)   // [pinned-rows] the pins' rows keep the pins' order
        }
        AppLog.note("mac", "rail: \(bot.id) moved to \(landing.block) place \(landing.index + 1)")
        HQAnnounce.say("\(bot.name), \(landing.index + 1) of \(landing.rows.count)")
        tabs.botsViewController.setNeedsReload()
    }

    /// The open sidebar's drop line, between the heads where the drag would land.
    private func showRailDropLine(_ landing: RailLanding) {
        let shown = shownHeads
        let y: CGFloat
        if let before = landing.before, let head = shown.first(where: { $0.item.key == before }) {
            y = frameOf(head).minY - stack.spacing / 2
        } else if let after = landing.after, let head = shown.first(where: { $0.item.key == after }) {
            y = frameOf(head).maxY + stack.spacing / 2
        } else if let head = shown.first(where: { $0.block == landing.block }) {
            y = frameOf(head).minY - stack.spacing / 2
        } else if case .user(let id) = landing.block,
                  let hint = botsStack.arrangedSubviews.first(where: { ($0 as? MacSidebarEmptyHint)?.sectionId == id }) {
            y = frameOf(hint).minY   // [mac] an empty section: the line where its first bot will be
        } else {
            dropLine.isHidden = true
            return
        }
        drawRailDropLine(at: y)
    }

    private func drawRailDropLine(at y: CGFloat) {
        if dropLine.superview !== scroll { scroll.addSubview(dropLine) }
        // Above the first head it would sit on the scroll view's clipped edge: just inside it.
        dropLine.frame = stack.convert(CGRect(x: dp(6), y: max(y - 1, 0), width: stack.bounds.width - dp(12), height: dp(2)), to: scroll)
        dropLine.layer.cornerRadius = dp(2)
        dropLine.backgroundColor = tintColor
        dropLine.isHidden = false
        scroll.bringSubviewToFront(dropLine)
    }
}

/// One tab: symbol, name, count. A button, so Full Keyboard Access and VoiceOver reach it as the tab bar's were.
/// Folded, the symbol alone, centred, with a dot for a count.
private final class Row: UIControl {
    private let icon = TabIconView()
    #if DEBUG
    var debugIcon: UIView { icon }
    var title: String? { item.title }
    #endif
    private let label = UILabel()
    private let count = UILabel()
    private let dot = UIView()
    private let folded: Bool
    /// [rail-names] In the named rail: the icon with its name under it.
    private let named: Bool
    /// [rail-tile] Owner 2026-11-28 (the sidebar "closer to" a slim icon rail's): on the folded rail a place's mark is
    /// the bots' heads' own, a soft rounded square fitted to the icon, not a box the rail's whole width. One kind of
    /// mark down the rail.
    private let tile = UIView()
    private var tiled: Bool { folded && !named }
    let item: UITabBarItem
    private var hovered = false
    #if DEBUG
    /// [Mac AAA 2026-11-16] The frame tour: drawn as under the pointer.
    func debugHover() { hovered = true; recolor() }
    #endif
    private var labelBeforeCount: NSLayoutConstraint?
    private var labelBeforeEdge: NSLayoutConstraint?
    private var pendingSingleTap: DispatchWorkItem? {
        didSet { if (oldValue == nil) != (pendingSingleTap == nil) { recolor() } }
    }
    private var doubleClickActivate: (() -> Void)?
    private var doubleClickAction: (() -> Void)?
    private var deferSingleClick: (() -> Bool)?

    private let shortcut: Int?
    /// [cmd-hold] Its ⌘ number while ⌘ is held (`MacCommandHold`), made the first time.
    private var numberBadge: MacCommandNumberBadge?
    var badge: String? { didSet { if badge != oldValue { showBadge() } } }
    var badgeColor: UIColor? { didSet { if badgeColor != oldValue { recolor() } } }
    private var disclosureButton: UIButton?
    private var disclosureAction: (() -> Void)?
    /// [mac-sidebar] The place this row shows (one of `MainTabController.placedTabs`).
    weak var controller: UIViewController?
    var isMarked = false { didSet { if isMarked != oldValue { recolor() } } }
    /// [sidebar-tidy] One of Tools' pages: its name a step quieter than a bot's or a place's (owner 2026-11-10 liked
    /// "tools dimmer than bots so the bots lead"), still far above the label-2 grey that read at about 2:1 here.
    var isTool = false { didSet { if isTool != oldValue { recolor() } } }
    static let toolInk: CGFloat = 0.74

    init(item: UITabBarItem, shortcut: Int?, folded: Bool, named: Bool = false) {
        self.item = item
        self.shortcut = shortcut
        self.folded = folded
        self.named = named
        super.init(frame: .zero)
        isAccessibilityElement = true
        accessibilityIdentifier = item.accessibilityIdentifier
        accessibilityLabel = item.title
        // Mac polish #50: every row names itself under the pointer, a name cut short too.
        layer.cornerCurve = .continuous
        icon.contentMode = .center
        // The tab bar's drawn glyphs (Bots, Kanban) are sized for its 23.5 pt symbols; here they match the row's.
        let drawn = MacSidebar.rowIcon(item.image, folded: folded)
        icon.icon = drawn.image
        let iconSize = MacSidebar.iconSize(folded: folded)
        // Always, as the Desktop Look bar does: the idle Jobs icon is a drawn image whose stand-in here is the plain
        // `calendar.badge.clock` symbol, so a test on the tab's own image left it at the default size, a size jump
        // from the running icon's still (stress test 2026-10-31). Drawn glyphs ignore the configuration.
        icon.preferredSymbolConfiguration = UIImage.SymbolConfiguration(pointSize: drawn.pointSize, weight: MacSidebar.rowIconWeight(drawn.image))
        label.font = MacSidebar.font(MacSidebar.placeSize)   // the rows are made again when UI Scale changes (`rebuild`)
        label.text = item.title
        count.font = MacSidebar.font(MacSidebar.sized(15, MacSidebar.scheme.count))
        count.textAlignment = .right
        let dotSize = (7 * MacSidebar.chrome).rounded()
        dot.layer.cornerRadius = dotSize / 2
        if tiled {
            let side = min(MacSidebar.rowHeight - dp(2), MacBotsRail.tileSide)
            tile.translatesAutoresizingMaskIntoConstraints = false
            tile.isUserInteractionEnabled = false
            tile.layer.cornerRadius = MacBotsRail.tileRadius
            tile.layer.cornerCurve = .continuous
            addSubview(tile)
            NSLayoutConstraint.activate([
                tile.centerXAnchor.constraint(equalTo: centerXAnchor), tile.centerYAnchor.constraint(equalTo: centerYAnchor),
                tile.widthAnchor.constraint(equalToConstant: side), tile.heightAnchor.constraint(equalToConstant: side),
            ])
        }
        // Folded, the name and count stay out (their constraints don't fit a 72 pt row); the tip names the tab.
        for view in (named ? [icon, label, dot] : folded ? [icon, dot] : [icon, label, count, dot]) as [UIView] {
            view.translatesAutoresizingMaskIntoConstraints = false
            view.isUserInteractionEnabled = false
            addSubview(view)
        }
        count.setContentCompressionResistancePriority(.required, for: .horizontal)
        NSLayoutConstraint.activate([
            folded ? icon.centerXAnchor.constraint(equalTo: centerXAnchor)
                : icon.leadingAnchor.constraint(equalTo: leadingAnchor, constant: MacSidebar.iconLeading),
            icon.widthAnchor.constraint(equalToConstant: (iconSize * 1.5).rounded()),
            icon.centerYAnchor.constraint(equalTo: centerYAnchor, constant: named ? -(9 * MacSidebar.chrome).rounded() : 0),
            dot.widthAnchor.constraint(equalToConstant: dotSize), dot.heightAnchor.constraint(equalToConstant: dotSize),
            dot.centerXAnchor.constraint(equalTo: icon.trailingAnchor, constant: -dp(2)),
            dot.centerYAnchor.constraint(equalTo: icon.centerYAnchor, constant: -(iconSize / 2).rounded()),
        ])
        // Mac polish #50: a longer name shrinks a little before it is cut short ("Status & Maintenance" in the iOS look's
        // narrower rows), as the named rail's do (`recolor` sets how far).
        label.adjustsFontSizeToFitWidth = !folded || named
        if named {
            label.textAlignment = .center
            label.lineBreakMode = .byTruncatingTail
            NSLayoutConstraint.activate([
                label.topAnchor.constraint(equalTo: icon.centerYAnchor, constant: (iconSize / 2 + 5).rounded()),
                label.leadingAnchor.constraint(equalTo: leadingAnchor, constant: dp(2)),
                label.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -dp(2)),
            ])
        }
        // [sidebar-feel] One name column down the sidebar: a place's name starts where the bots' names do
        // (`MacBotsRail.nameLeading`), not 4 pt short of them (the bots' faces are wider than these icons, so their
        // names had moved over and the places' had not). The count ends on the edge the headings' chevrons and a
        // bot's "Working…" end on.
        if !folded { NSLayoutConstraint.activate([
            label.leadingAnchor.constraint(equalTo: leadingAnchor, constant: MacBotsRail.nameLeading), label.centerYAnchor.constraint(equalTo: centerYAnchor),
            count.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -MacSidebar.edgeInset), count.centerYAnchor.constraint(equalTo: centerYAnchor),
        ]) }
        // [mac-sidebar] Without a count the name may run to the row's end: a page's longer name ("Status & Maintenance")
        // fit the glass panel's narrower rows only cut short.
        labelBeforeCount = count.leadingAnchor.constraint(greaterThanOrEqualTo: label.trailingAnchor, constant: dp(8))
        labelBeforeEdge = label.trailingAnchor.constraint(lessThanOrEqualTo: trailingAnchor, constant: -dp(6))
        addGestureRecognizer(UIHoverGestureRecognizer(target: self, action: #selector(hover(_:))))
        // [Mac AAA 2026-11-16] It draws its own hover and press. Folded, a row is 72 pt wide, small enough that the
        // window's hover scout took it for an icon button and laid its capsule over the row's own rounded fill: two
        // shapes under the pointer on the rail.
        MacHover.drawsOwnHover(self)
        badge = item.badgeValue
        showBadge()   // [mac] stress test #65: `didSet` doesn't run in init, so every row kept a dot and no count
        recolor()
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    /// [macpass-sidebar] A row scrolled out of its list (Usage under a long Tools group) did nothing when pressed through
    /// accessibility (VoiceOver, Full Keyboard Access, a test driver): the default press is a touch at the row's centre,
    /// which lands outside the list's visible part. It runs the row's own action, which then scrolls it into view.
    override func accessibilityActivate() -> Bool { sendActions(for: .touchUpInside); return true }

    /// [mac-tasks-window] Wires single-click (deferred briefly when switching away from another place so a double-click
    /// never flashes the main window) and double-click (opens in its own window).
    func configureDoubleClick(
        onActivate: @escaping () -> Void,
        shouldDeferSingleClick: @escaping () -> Bool,
        onDoubleClick: @escaping () -> Void
    ) {
        doubleClickActivate = onActivate
        deferSingleClick = shouldDeferSingleClick
        doubleClickAction = onDoubleClick
        addTarget(self, action: #selector(rowTouchDown(_:forEvent:)), for: .touchDown)
        addTarget(self, action: #selector(rowTouchUpInside(_:forEvent:)), for: .touchUpInside)
        let doubleTap = UITapGestureRecognizer(target: self, action: #selector(rowDoubleTapped(_:)))
        doubleTap.numberOfTapsRequired = 2
        doubleTap.delaysTouchesBegan = false
        doubleTap.delaysTouchesEnded = false
        addGestureRecognizer(doubleTap)
    }

    func cancelPendingTap() {
        pendingSingleTap?.cancel()
        pendingSingleTap = nil
    }

    @objc private func rowTouchDown(_ sender: Row, forEvent event: UIEvent?) {
        if (event?.allTouches?.first?.tapCount ?? 1) >= 2 {
            cancelPendingTap()
            return
        }
        // Press now, keep the fill through click arbitration, and warm only the detached destination.
        isHighlighted = true
        DispatchQueue.main.async { [weak self] in
            guard let self, self.isHighlighted || self.pendingSingleTap != nil,
                  let controller = self.controller, self.deferSingleClick?() == true else { return }
            controller.loadViewIfNeeded()
            (controller as? UINavigationController)?.topViewController?.loadViewIfNeeded()
        }
    }

    @objc private func rowTouchUpInside(_ sender: Row, forEvent event: UIEvent?) {
        let tapCount = event?.allTouches?.first?.tapCount ?? 0
        cancelPendingTap()
        switch TasksClick.action(count: tapCount, changesPlace: deferSingleClick?() == true) {
        case .handledByDoubleClick: return
        case .activate: doubleClickActivate?(); return
        case .waitForSecondClick: break
        }
        let work = DispatchWorkItem { [weak self] in
            guard let self else { return }
            self.pendingSingleTap = nil
            self.doubleClickActivate?()
        }
        pendingSingleTap = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.24, execute: work)
    }

    @objc private func rowDoubleTapped(_ recognizer: UITapGestureRecognizer) {
        guard recognizer.state == .ended else { return }
        cancelPendingTap()
        playMotion()
        doubleClickAction?()
    }

    private static func image(_ item: UITabBarItem, folded: Bool) -> UIImage? { MacSidebar.rowIcon(item.image, folded: folded).image }

    func imageChanged() { icon.icon = Self.image(item, folded: folded); showBadge() }   // "N running" comes with it

    /// [cmd-hold] Shows or hides the ⌘ number: at the row's end where the count is (the count steps aside), or on the
    /// folded rail at the icon's corner where its dot is.
    func showNumber(_ on: Bool) {
        guard let shortcut, !isHidden || !on else { return }
        let badge = numberBadge ?? {
            let made = MacCommandNumberBadge(number: shortcut)
            made.translatesAutoresizingMaskIntoConstraints = false
            addSubview(made)
            if folded {
                NSLayoutConstraint.activate([
                    made.centerXAnchor.constraint(equalTo: icon.trailingAnchor, constant: -dp(2)),
                    made.centerYAnchor.constraint(equalTo: icon.centerYAnchor, constant: -dp(8)),
                ])
            } else {
                NSLayoutConstraint.activate([
                    made.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -MacSidebar.edgeInset),
                    made.centerYAnchor.constraint(equalTo: centerYAnchor),
                ])
            }
            numberBadge = made
            return made
        }()
        badge.show(on)
        if folded { dot.alpha = on ? 0 : 1 } else { count.alpha = on ? 0 : 1 }
    }

    /// [tabmotion] The icon's tap motion (`TabMotion`).
    func playMotion() { TabMotion.play(in: icon, source: icon.icon) }

    /// [1A] Adds or updates a compact disclosure chevron beside the row label (used on Sessions to fold/unfold projects).
    func setDisclosure(open: Bool, hidden: Bool = false, toggle: @escaping () -> Void) {
        guard !folded else { return }
        disclosureAction = toggle
        let button: UIButton = disclosureButton ?? {
            let b = UIButton(type: .system)
            b.translatesAutoresizingMaskIntoConstraints = false
            b.accessibilityLabel = "Toggle Projects"
            b.accessibilityIdentifier = "mac-sidebar.sessions.disclosure"
            b.addAction(UIAction { [weak self] _ in self?.disclosureAction?() }, for: .touchUpInside)
            addSubview(b)
            NSLayoutConstraint.activate([
                b.leadingAnchor.constraint(equalTo: label.trailingAnchor, constant: dp(4)),
                b.centerYAnchor.constraint(equalTo: centerYAnchor),
                b.widthAnchor.constraint(equalToConstant: dp(20)),
                b.heightAnchor.constraint(equalToConstant: dp(24)),
            ])
            disclosureButton = b
            return b
        }()
        let cfg = UIImage.SymbolConfiguration(pointSize: MacSidebar.glyphPoints(dp(10)), weight: .semibold)   // [mac-polish-1209] 7.5 → whole
        button.setImage(UIImage(systemName: open ? "chevron.down" : "chevron.right", withConfiguration: cfg), for: .normal)
        button.tintColor = MacSidebar.quietInk
        button.isHidden = hidden
    }

    private func showBadge() {
        let name = [item.title, folded ? badge.flatMap { $0.isEmpty ? nil : $0 } : nil].compactMap { $0 }.joined(separator: " · ")
        // [one-table] The key as View's ⌘1…⌘9 item has it (its propertyList is the number less one).
        toolTip = shortcut.map { KeyCommands.tooltip(name, for: KeyCommands.selectTab, propertyList: $0 - 1) } ?? name
        count.text = badge
        count.isHidden = folded || (badge ?? "").isEmpty
        if !folded {
            labelBeforeCount?.isActive = !count.isHidden
            labelBeforeEdge?.isActive = count.isHidden
        }
        dot.isHidden = !folded || (badge ?? "").isEmpty
        accessibilityValue = (badge ?? "").isEmpty ? item.accessibilityValue : "\(badge ?? "") new"
    }

    @objc private func hover(_ recognizer: UIHoverGestureRecognizer) {
        let next = recognizer.state == .began || recognizer.state == .changed
        guard next != hovered else { return }
        hovered = next
        recolor()
    }

    override var isHighlighted: Bool { didSet { recolor() } }

    func recolor() {
        let dark = traitCollection.userInterfaceStyle == .dark
        icon.tintColor = isMarked ? HQPalette.label : HQPalette.label.withAlphaComponent(dark ? 0.62 : 0.58)
        label.textColor = isTool && !isMarked && !folded && MacSidebar.tidy ? HQPalette.label.withAlphaComponent(Self.toolInk)
            : MacSidebar.nameInk(marked: isMarked)   // [portal] the rail's ink in Portal, the label elsewhere
        let type = MacSidebar.scheme
        label.font = MacSidebar.font(named ? type.railPlace : MacSidebar.placeSize, weight: isMarked ? .medium : .regular)
        label.minimumScaleFactor = MacSidebar.shrink(label.font, least: named ? type.railPlaceLeast / type.railPlace : 0.85)
        let isUrgent = badgeColor != nil
        count.font = MacSidebar.font(MacSidebar.sized(15, MacSidebar.scheme.count), weight: isUrgent ? .medium : .regular)
        count.textColor = isUrgent ? HQPalette.orange : HQPalette.label.withAlphaComponent(dark ? 0.56 : 0.52)
        dot.backgroundColor = badgeColor ?? tintColor
        disclosureButton?.tintColor = MacSidebar.quietInk
        // [mac] Stress test 2026-10-28 #54: the window's one source-list mark (`MacSelection`), its corners too.
        if tiled {
            // [rail-tile] The heads' tile and its three states (`MacRailHead.recolor`).
            tile.backgroundColor = isMarked ? MacBotsRail.tileFill : (isHighlighted || pendingSingleTap != nil) ? MacSelection.grey : hovered ? MacSidebar.rowHover : .clear
            backgroundColor = .clear
        } else {
            backgroundColor = MacSelection.fill(selected: isMarked, pressed: isHighlighted || pendingSingleTap != nil, in: .sidebar) ?? (hovered ? MacSidebar.rowHover : .clear)
        }
        layer.cornerRadius = MacSelection.radius
        accessibilityTraits = isMarked ? [.button, .selected] : .button
    }

    override func tintColorDidChange() {
        super.tintColorDidChange()
        recolor()
    }

}

/// [1A] Indented project navigation row nested under `Sessions` in the Mac sidebar:
/// status-safe tinted folder glyph (shared with iOS `2A` and `3B`), project name, and live amber/working/blue count.
private final class MacSidebarProjectRow: UIControl {
    enum Kind: Equatable { case allChats, project(String), newProject }

    let kind: Kind
    private let projectKey: String?
    private var look: ProjectLook
    private var total: Int
    private var needs: Int
    private var busy: Int
    private var ready: Int
    private var currentTitle: String
    private var pathSuffix: String?
    private let pathLabel = UILabel()
    private lazy var rowHeight = heightAnchor.constraint(equalToConstant: 0)
    private let glyphView = UIImageView()
    private let emojiLabel = UILabel()
    private let titleLabel = UILabel()
    private let badgeLabel = UILabel()
    private var hovered = false
    var isMarked = false { didSet { if isMarked != oldValue { recolor() } } }

    init(kind: Kind, title: String, pathSuffix: String? = nil, projectKey: String?, look: ProjectLook, total: Int, needs: Int, busy: Int, ready: Int) {
        self.kind = kind
        self.projectKey = projectKey
        self.pathSuffix = pathSuffix
        self.look = look
        self.total = total
        self.needs = needs
        self.busy = busy
        self.ready = ready
        self.currentTitle = title
        super.init(frame: .zero)
        isAccessibilityElement = true
        switch kind {
        case .allChats: accessibilityIdentifier = "mac-sidebar.sessions.allChats"
        case .project(let key): accessibilityIdentifier = "mac-sidebar.sessions.project.\(key)"
        case .newProject: accessibilityIdentifier = "mac-sidebar.sessions.newProject"
        }
        layer.cornerCurve = .continuous
        rowHeight.isActive = true

        glyphView.contentMode = .scaleAspectFit
        glyphView.translatesAutoresizingMaskIntoConstraints = false
        glyphView.isUserInteractionEnabled = false

        emojiLabel.adjustsFontSizeToFitWidth = true
        emojiLabel.minimumScaleFactor = 0.72
        emojiLabel.textAlignment = .center
        emojiLabel.translatesAutoresizingMaskIntoConstraints = false
        emojiLabel.isUserInteractionEnabled = false

        updateLabels()
        let labels = UIStackView(arrangedSubviews: [titleLabel, pathLabel])
        labels.axis = .vertical
        labels.isUserInteractionEnabled = false
        labels.translatesAutoresizingMaskIntoConstraints = false
        pathLabel.lineBreakMode = .byTruncatingMiddle

        badgeLabel.textAlignment = .right
        badgeLabel.translatesAutoresizingMaskIntoConstraints = false
        badgeLabel.isUserInteractionEnabled = false
        badgeLabel.setContentCompressionResistancePriority(.required, for: .horizontal)
        badgeLabel.setContentHuggingPriority(.required, for: .horizontal)

        addSubview(glyphView)
        addSubview(emojiLabel)
        addSubview(labels)
        addSubview(badgeLabel)

        let indent = MacSidebar.projectRowIndent
        let iconSide = dp(15)
        NSLayoutConstraint.activate([
            glyphView.leadingAnchor.constraint(equalTo: leadingAnchor, constant: indent),
            glyphView.centerYAnchor.constraint(equalTo: centerYAnchor),
            glyphView.widthAnchor.constraint(equalToConstant: iconSide),
            glyphView.heightAnchor.constraint(equalToConstant: iconSide),

            emojiLabel.centerXAnchor.constraint(equalTo: glyphView.centerXAnchor),
            emojiLabel.centerYAnchor.constraint(equalTo: glyphView.centerYAnchor),
            emojiLabel.widthAnchor.constraint(equalToConstant: iconSide),

            labels.leadingAnchor.constraint(equalTo: glyphView.trailingAnchor, constant: dp(6)),
            labels.centerYAnchor.constraint(equalTo: centerYAnchor),
            labels.trailingAnchor.constraint(lessThanOrEqualTo: badgeLabel.leadingAnchor, constant: -dp(6)),

            badgeLabel.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -MacSidebar.edgeInset),
            badgeLabel.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])

        addGestureRecognizer(UIHoverGestureRecognizer(target: self, action: #selector(hover(_:))))
        MacHover.drawsOwnHover(self)
        recolor()
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func update(title: String, pathSuffix: String? = nil, look: ProjectLook, total: Int, needs: Int, busy: Int, ready: Int) {
        guard currentTitle != title || self.pathSuffix != pathSuffix || self.look != look || self.total != total
                || self.needs != needs || self.busy != busy || self.ready != ready else { return }
        currentTitle = title
        self.pathSuffix = pathSuffix
        self.look = look
        self.total = total
        self.needs = needs
        self.busy = busy
        self.ready = ready
        updateLabels()
        recolor()
    }

    private func updateLabels() {
        titleLabel.text = currentTitle
        // The path is what distinguishes duplicate names. Keep it out of the title's truncation.
        pathLabel.text = pathSuffix
        pathLabel.isHidden = pathSuffix == nil
        rowHeight.constant = ((pathSuffix == nil ? 30 : 46) * MacSidebar.chrome).rounded()
        accessibilityLabel = pathSuffix.map { "\(currentTitle) · \($0)" } ?? currentTitle
        if let path = projectKey, path.hasPrefix("/") || path.hasPrefix("~/") {
            toolTip = "\(currentTitle)\n\(path)"
        } else {
            toolTip = currentTitle
        }
        guard kind != .newProject else { return }
        var details: [String] = []
        if needs > 0 { details.append(needs == 1 ? "1 needs you" : "\(needs) need you") }
        if ready > 0 { details.append("\(ready) new") }
        if busy > 0 { details.append("\(busy) working") }
        if total > 0 { details.append(total == 1 ? "1 chat" : "\(total) chats") }
        accessibilityValue = details.isEmpty ? nil : details.joined(separator: ", ")
        if let accessibilityValue { toolTip = [toolTip, accessibilityValue].compactMap { $0 }.joined(separator: "\n") }
    }

    override var isHighlighted: Bool { didSet { recolor() } }

    @objc private func hover(_ recognizer: UIHoverGestureRecognizer) {
        let next = recognizer.state == .began || recognizer.state == .changed
        guard next != hovered else { return }
        hovered = next
        recolor()
    }

    func recolor() {
        let dark = traitCollection.userInterfaceStyle == .dark
        let cfg = UIImage.SymbolConfiguration(pointSize: dp(12), weight: .medium)
        pathLabel.font = MacSidebar.font(dp(11), weight: .regular)
        pathLabel.textColor = isMarked ? MacSidebar.nameInk(marked: true) : HQPalette.label2
        switch kind {
        case .allChats:
            emojiLabel.isHidden = true
            glyphView.isHidden = false
            glyphView.image = UIImage(systemName: "tray.full", withConfiguration: cfg)
            glyphView.tintColor = isMarked ? HQPalette.label : HQPalette.label.withAlphaComponent(dark ? 0.68 : 0.56)
            titleLabel.font = MacSidebar.font(MacSidebar.placeSize - dp(1), weight: isMarked ? .medium : .regular)
            titleLabel.textColor = MacSidebar.nameInk(marked: isMarked)   // [portal] the rail's ink in Portal
        case .project(let key):
            let explicit = look.color.map { SessionsOrganizer.uiColor($0) }
            let folderColor = isMarked || hovered ? explicit ?? ProjectTileTint.uiColor(for: key, dark: dark) : HQPalette.label2
            if let emoji = look.emoji {
                glyphView.isHidden = true
                emojiLabel.isHidden = false
                emojiLabel.text = emoji
                emojiLabel.font = .systemFont(ofSize: dp(13))   // a11y-font-ok: sized to sidebar icon slot
            } else if key != SessionProjects.homeKey, look.symbol == nil,
                      let mark = SessionProjects.initials(currentTitle) {
                glyphView.isHidden = true
                emojiLabel.isHidden = false
                emojiLabel.text = mark
                emojiLabel.font = MacSidebar.font(dp(10), weight: .bold)
                emojiLabel.textColor = folderColor
            } else {
                emojiLabel.isHidden = true
                glyphView.isHidden = false
                let symbol = look.symbol ?? (key == SessionProjects.homeKey ? "house" : "folder.fill")
                glyphView.image = UIImage(systemName: symbol, withConfiguration: cfg)
                glyphView.tintColor = key == SessionProjects.homeKey ? HQPalette.label2 : folderColor
            }
            titleLabel.font = MacSidebar.font(MacSidebar.placeSize - dp(1), weight: isMarked || needs > 0 ? .medium : .regular)
            titleLabel.textColor = MacSidebar.nameInk(marked: isMarked)
        case .newProject:
            emojiLabel.isHidden = true
            glyphView.isHidden = false
            glyphView.image = UIImage(systemName: "plus", withConfiguration: cfg)
            glyphView.tintColor = MacSidebar.quietInk
            titleLabel.font = MacSidebar.font(MacSidebar.placeSize - dp(1), weight: .regular)
            titleLabel.textColor = MacSidebar.quietInk
        }

        // The selected project shows its own activity. Keep the sidebar focused on unread
        // work elsewhere, with the full breakdown in the tooltip and VoiceOver value.
        let signal: String? = if isMarked || kind == .allChats { nil }
        else if needs > 0 { needs == 1 ? "Needs you" : "\(needs) need you" }
        else if ready > 0 { "\(ready) new" }
        else if busy > 0 && hovered { "Working" }
        else { nil }
        badgeLabel.text = signal
        badgeLabel.isHidden = signal == nil
        badgeLabel.font = MacSidebar.font(dp(11), weight: .regular)
        badgeLabel.textColor = needs > 0 ? HQPalette.orange : HQPalette.label2

        backgroundColor = MacSelection.fill(selected: isMarked, pressed: isHighlighted, in: .sidebar) ?? (hovered ? MacSidebar.rowHover : .clear)
        layer.cornerRadius = MacSelection.radius
        accessibilityTraits = isMarked ? [.button, .selected] : .button
    }
}

#endif
