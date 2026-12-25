// The first row of a project's chat list. The working folder is the stable identity used by the
// directory, switcher, Files and New Chat. A separately linked repository is a review destination.

import SwiftUI
import UIKit

struct ProjectPageHeader: View {
    var name: String
    /// The project's key: its folder (as the gateway's computer has it).
    var folder: String
    var branch: String?
    /// The bots that work in it, the one with the newest chat first.
    var bots: [String]
    var needs: Int
    var ready: Int
    var working: Int
    var total: Int
    /// A count tapped ("needs", "ready", "working"): the page narrows to those chats, or back to all of them.
    var onJump: (String) -> Void
    /// Keep the selected filter available even after its last chat changes status.
    var lit: Set<String> = []
    /// [project-header-card] The section stands on a soft card already (Soft Cards, the page's picture showing): no card
    /// of its own.
    var onSoftCard = false
    /// [project-default-bot] Optional bot actions in the header's ⋯; coding settings are always available.
    var menu: BotMenu? = nil
    var coding = false
    var prCounts: [SessionPRStatus.State: Int] = [:]
    var selectedPR: SessionPRStatus.State? = nil
    var onPRPick: (SessionPRStatus.State) -> Void = { _ in }
    var pipelineCounts: [CodingPipelineBucket: Int] = [:]
    var selectedBucket: CodingPipelineBucket? = nil
    var onBucketPick: (CodingPipelineBucket) -> Void = { _ in }
    var onCodingChange: (Bool) -> Void = { _ in }
    /// [project-sort] ⋯ › Sort.
    var sort: ProjectPageSort = .needsMeFirst
    var onSortChange: (ProjectPageSort) -> Void = { _ in }
    /// [project-settings] ⋯ › Project Settings…: the project's own settings, on one page (Pins Stay in Project moved
    /// there from this menu).
    var onSettings: () -> Void = {}
    /// [project-look] The project's emoji or symbol and colour, before its name.
    var look = ProjectLook()
    /// [project-look] Tapping the project's icon before its name opens the Icon & Color picker directly (nil for Home).
    var onLook: (() -> Void)? = nil
    /// [pr-manage] The ⋯'s Repository… (the project's repository on the computer running Hermes); nil on a gateway
    /// that takes no links, and it shows only while Coding Project is on.
    var onRepository: (() -> Void)? = nil
    /// Quiet, actionable setup/error notice shown inside the header card only when something needs attention.
    var codingHealth: CodingHealth? = nil
    var onHealthAction: (() -> Void)? = nil
    var switcherProjects: [SessionProjectPill] = []
    var onSwitchProject: ((String) -> Void)? = nil
    var linkedRepository: String?
    var verifiedEmpty = false
    var actions: Actions?
    @Environment(\.dynamicTypeSize) private var typeSize

    struct Actions {
        var favorite: Bool
        var onFavorite: (() -> Void)?
        var onRestore: (() -> Void)?
        var onArchive: (() -> Void)?
        var onRename: (() -> Void)?
        var onRemove: (() -> Void)?
        var scope: String?
        var onClearScope: () -> Void
        var onFolder: () -> Void
        var onFiles: (() -> Void)?
        var online: Bool
    }

    struct CodingHealth: Hashable {
        enum Kind: Hashable {
            case unsupported
            case needsRepo
            case unmatched(Int)
            case unavailable
        }
        var kind: Kind
        var message: String
        var actionTitle: String?
    }

    /// Choosing a bot for one chat must never change the saved default.
    struct BotMenu {
        var bots: [(id: String, name: String)]
        var usual: String?
        var canStart: Bool
        var onPick: (String) -> Void
        var onChooseBot: () -> Void
    }

    /// Only a gateway path can be used as a working folder. Home and synthetic id: keys have no path.
    nonisolated static func workingFolder(_ key: String) -> String? {
        let path = SessionProjects.folderKey(key)
        return path.hasPrefix("/") || path.hasPrefix("~/") ? path : nil
    }

    /// The folder as people write it: a home folder as "~".
    static func shortFolder(_ path: String) -> String {
        guard !path.hasPrefix("id:") else { return "" }
        let parts = path.split(separator: "/", omittingEmptySubsequences: true)
        if (path.hasPrefix("/Users/") || path.hasPrefix("/home/")), parts.count >= 2 {
            return (["~"] + parts.dropFirst(2)).joined(separator: "/")
        }
        return path
    }

    /// "~/site · main · Hermes, Otto": each part only when there is one; past three bots, "and N more".
    static func meta(folder: String, branch: String?, bots: [String]) -> String {
        let who = bots.count > 3 ? bots.prefix(2).joined(separator: ", ") + " and \(bots.count - 2) more" : bots.joined(separator: ", ")
        // [bot-home] Home has no folder: its key ("home") read as one, beside the branch of whichever folder its newest
        // chat ran in. It says what Home is, then whose chats.
        if folder == SessionProjects.homeKey { return ["No project", who].filter { !$0.isEmpty }.joined(separator: " · ") }
        return [shortFolder(folder), branch ?? "", who].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// A different review location gets a separate label. Its branch cannot be inferred from the latest chat.
    static func place(key: String, linked: String?, branch: String?) -> (folder: String, branch: String?) {
        guard let linked = linked.map(SessionStore.tidyFolder), linked.hasPrefix("/"),
              linked != SessionStore.tidyFolder(key) else { return (key, branch) }
        return (linked, nil)
    }

    /// Count verified answers once per project chat, including archived chats. [pr-multi] A chat counts under each
    /// state one of its pull requests or branches is in (a merged one and an open one: under both), so two waiting
    /// in one chat never hide behind one mark; the counts stay counts of chats, as the filter they pick shows chats.
    static func pullRequestCounts(_ rows: [SessionSummary], project: String,
                                  projects: [String: [SessionProject]]) -> [SessionPRStatus.State: Int] {
        var seen = Set<String>()
        var counts: [SessionPRStatus.State: Int] = [:]
        for row in rows {
            guard SessionProjects.key(for: row, projectsByProfile: projects) == project,
                  let states = row.pullRequest?.countedStates, !states.isEmpty,
                  seen.insert(SessionListPipeline.key(row)).inserted else { continue }
            for state in states { counts[state, default: 0] += 1 }
        }
        return counts
    }

    private var lead: CGFloat { ProjectCard.gutter }   // [projects-tidy] the list's margin (14 pt on the Mac)

    // MARK: [project-header-card] The card

    /// Only the iPad coding pipeline needs a separate grouping around the controls.
    private var carded: Bool { coding && !phone && !DeviceWord.isMac && !onSoftCard }
    /// From the card's edge to the words: the words stay on the rows' edge (`lead`), so the card stands this much
    /// outside it.
    static var cardPad: CGFloat { Theme.isDesktop ? 10 : 12 }
    /// Room inside the card over the name and under the counts.
    static var cardPadV: CGFloat { Theme.isDesktop ? 8 : 10 }
    static var cardRadius: CGFloat { EditorialCard.Tier.card.radius }
    /// The least contrast (WCAG ratio) between the card and its page: about what iOS's own grouped card has on a white
    /// page (#F2F2F7, 1.11), a little under it.
    nonisolated static let cardLeast = 1.08

    /// [project-header-card] The card's colour: the theme's card (as a project's card), or, where that card is too close
    /// to the page to read as one (14 of the 70 looks in the test, the Desktop Look's and Paper's among them), the card
    /// stepped toward the theme's own ink, a percent at a time, until it stands apart. It keeps the theme's hue.
    nonisolated static func cardColour(page: RGBA, card: RGBA, ink: RGBA) -> RGBA {
        let page = page.over(.white), card = card.over(page), ink = ink.over(page)
        var colour = card
        var step = 0.0
        while ratio(page, colour) < cardLeast, step < 40 {
            step += 1
            colour = ink.mix(step, card)
        }
        return colour
    }

    /// The same, as a colour that follows the look (light, dark, the skin, Increase Contrast). Every project card's too
    /// (`ProjectCard.fill`).
    static let fill: UIColor = {
        let page = HQPalette.page, card = HQPalette.groupedCard, ink = HQPalette.label   // read here: resolved off the main thread
        return UIColor { @Sendable traits in
            cardColour(page: rgba(page.resolvedColor(with: traits)), card: rgba(card.resolvedColor(with: traits)),
                       ink: rgba(ink.resolvedColor(with: traits))).uiColor
        }
    }()

    nonisolated private static func rgba(_ colour: UIColor) -> RGBA {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        colour.getRed(&r, green: &g, blue: &b, alpha: &a)
        return RGBA(unit: Double(r), Double(g), Double(b), Double(a))
    }

    /// WCAG contrast ratio of two opaque colours.
    nonisolated static func ratio(_ a: RGBA, _ b: RGBA) -> Double {
        func luminance(_ c: RGBA) -> Double {
            func channel(_ v: Double) -> Double { v <= 0.03928 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4) }
            return 0.2126 * channel(c.r) + 0.7152 * channel(c.g) + 0.0722 * channel(c.b)
        }
        let la = luminance(a), lb = luminance(b)
        return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)
    }

    @ViewBuilder private var card: some View {
        if carded {
            Color.clear
                .hqEditorialCard(.card)
                .accessibilityHidden(true)
        }
    }

    /// A count's capsule: on the card, a recessed editorial well; off it, the list's grey.
    private var chipFill: Color { Color(uiColor: carded ? EditorialCard.wellFill : HQPalette.fill3) }

    private var phone: Bool { UIDevice.current.userInterfaceIdiom == .phone }

    private var controlHeight: CGFloat { DeviceWord.isMac ? dp(30) : 44 }
    private var projectTitle: some View {
        Text(name)
            .font(Font.hq(.title3, weight: .bold))
            .foregroundStyle(Color.hqLabel)
            .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
            .truncationMode(.middle)
            .multilineTextAlignment(.leading)
            .accessibilityAddTraits(.isHeader)
    }

    private var tile: some View {
        ProjectFolderTile(key: folder, look: look, home: folder == SessionProjects.homeKey,
                          size: HQFont.scaled(DeviceWord.isMac ? 34 : 40), cornerRadius: dp(10), projectName: name)
            .frame(minWidth: controlHeight, minHeight: controlHeight)
            .contentShape(Rectangle())
    }

    @ViewBuilder private var identity: some View {
        HStack(spacing: dp(8)) {
            if let onLook {
                Button(action: onLook) { tile }
                    .buttonStyle(.plain)
                    .help("Change Icon & Color")
                    .accessibilityLabel("Change Icon and Color")
                    .accessibilityValue(look.summaryLabel)
                    .accessibilityIdentifier("sessions.projectPage.look")
            } else {
                tile.accessibilityIdentifier("sessions.projectPage.look")
            }
            if let onSwitchProject, switcherProjects.contains(where: { !$0.archived && $0.key != folder }) {
                projectSwitcherMenu(onPick: onSwitchProject)
            } else {
                projectTitle
            }
            Spacer(minLength: 0)
            HStack(spacing: 0) {
                if let actions, let onFavorite = actions.onFavorite {
                    Button(action: onFavorite) {
                        Image(systemName: actions.favorite ? "star.fill" : "star")
                            .font(Font.hq(.body, weight: .medium))
                            .foregroundStyle(Color.hqLabel2)
                            .frame(minWidth: controlHeight, minHeight: controlHeight)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help(actions.favorite ? "Remove from Favorites" : "Add to Favorites")
                    .accessibilityLabel(actions.favorite ? "Remove from Favorites" : "Add to Favorites")
                    .accessibilityIdentifier("sessions.projectPage.favorite")
                }
                moreButton(menu)
            }
        }
    }

    private func location(_ actions: Actions) -> some View {
        let home = folder == SessionProjects.homeKey
        let short = Self.workingFolder(folder).map { Self.shortFolder($0) } ?? ""
        let suffix = switcherProjects.first { $0.key == folder }?.pathSuffix
        let path = suffix.map { short.hasSuffix($0) ? short : $0 } ?? short
        let working = path.isEmpty ? "Working folder unavailable" : path
        let title = home ? Self.meta(folder: folder, branch: nil, bots: bots) : working
        // Done stays available below, but the header counts only the open chats.
        let chatTotal = "\(total) open \(total == 1 ? "chat" : "chats")"
        let stacked = typeSize.isAccessibilitySize
        let layout = stacked ? AnyLayout(VStackLayout(alignment: .leading, spacing: 0)) : AnyLayout(HStackLayout(spacing: dp(8)))
        return layout {
            Button(action: actions.onFolder) {
                HStack(spacing: dp(6)) {
                    Text(title)
                        .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
                        .truncationMode(.middle)
                        .multilineTextAlignment(.leading)
                    if !DeviceWord.isMac { Image(systemName: "info.circle") }
                }
                .frame(minHeight: controlHeight)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(home ? title : "Working folder, \(path.isEmpty ? working : folder)")
            .accessibilityHint("Show folder details")
            .accessibilityIdentifier("sessions.projectPage.workingFolder")
            if !stacked { Spacer(minLength: 0) }
            if !coding && (!lit.isEmpty || needs + ready + self.working > 0) {
                statusMenu(chatTotal)
            } else if total > 0 {
                Text(chatTotal)
                    .fixedSize(horizontal: !stacked, vertical: true)
                    .accessibilityIdentifier("sessions.projectPage.place")
            }
        }
        .font(Font.hq(.footnote))
        .foregroundStyle(Color.hqLabel2)
    }

    /// The count doubles as a filter. Only a selected filter needs a label in the header.
    private func statusMenu(_ chatTotal: String) -> some View {
        let choices = [("needs", "Needs You", needs), ("ready", "New", ready), ("working", "Working", working)]
        let selected = choices.first { lit.contains($0.0) }
        let title = selected.map { "\($0.1) (\($0.2))" } ?? chatTotal
        return Menu {
            if let selected {
                Button("Show All Chats") { onJump(selected.0) }
                Divider()
            }
            ForEach(choices, id: \.0) { id, label, count in
                Button { onJump(id) } label: {
                    if lit.contains(id) { Label("\(label) (\(count))", systemImage: "checkmark") }
                    else { Text("\(label) (\(count))") }
                }
                .disabled(count == 0 && !lit.contains(id))
                .accessibilityIdentifier("sessions.projectPage.\(id)")
            }
        } label: {
            HStack(spacing: dp(4)) {
                Text(title)
                Image(systemName: "chevron.down").font(Font.hq(.caption2))
            }
            .foregroundStyle(selected == nil ? Color.hqLabel2 : Color.hqTintText)
            .frame(minHeight: controlHeight)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .fixedSize(horizontal: !typeSize.isAccessibilitySize, vertical: true)
        .help("Filter chats by status")
        .accessibilityLabel("Filter chats by status")
        .accessibilityValue(title)
        .accessibilityIdentifier("sessions.projectPage.place")
    }

    @ViewBuilder private func commands(_ actions: Actions) -> some View {
        if let onRestore = actions.onRestore {
            Button(action: onRestore) {
                Label("Restore Project", systemImage: "archivebox")
                    .frame(minHeight: controlHeight)
            }
            .accessibilityIdentifier("sessions.projectPage.restore")
        }
        if let linkedRepository {
            Button(action: actions.onFolder) {
                Label("Linked repo · \(Self.shortFolder(linkedRepository))", systemImage: "arrow.triangle.branch")
                    .font(Font.hq(.footnote))
                    .foregroundStyle(Color.hqLabel2)
                    .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                    .truncationMode(.middle)
                    .frame(minHeight: controlHeight)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Linked repository, \(linkedRepository)")
            .accessibilityIdentifier("sessions.projectPage.linkedRepository")
        }
        if let scope = actions.scope {
            Button(action: actions.onClearScope) {
                Label("\(scope) only", systemImage: "xmark.circle.fill")
                    .font(Font.hq(.footnote, weight: .semibold))
                    .foregroundStyle(Color.hqTintText)
                    .frame(minHeight: controlHeight)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint("Show chats from all bots")
            .accessibilityIdentifier("sessions.projectPage.clearScope")
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: dp(4)) {
            identity
            if let actions {
                location(actions)
                commands(actions)
                    .padding(.top, DeviceWord.isMac ? dp(4) : 0)
            }
            if coding, let branch, !branch.isEmpty {
                Label(branch, systemImage: "arrow.triangle.branch")
                    .font(Font.hq(.footnote))
                    .foregroundStyle(Color.hqLabel2)
                    .lineLimit(1)
                    .truncationMode(.middle)
                    .accessibilityLabel("Latest chat branch, \(branch)")
            }
            if phone, coding, let selectedBucket {
                Button { onBucketPick(selectedBucket) } label: {
                    Label(selectedBucket.label, systemImage: "xmark.circle.fill")
                        .font(Font.hq(.footnote))
                        .frame(minHeight: controlHeight)
                }
                .buttonStyle(.plain)
                .accessibilityHint("Show all chats")
            }
            if !phone && coding {
                codingPipelineBar
                    .padding(.top, carded ? dp(4) : dp(6))
            }
            if coding, let health = codingHealth {
                codingHealthBanner(health)
            }
            if total == 0, actions?.onRestore == nil {
                VStack(alignment: .leading, spacing: dp(4)) {
                    Text(verifiedEmpty ? "No chats yet" : "No recent chats")
                        .font(Font.hq(.subheadline, weight: .semibold))
                        .foregroundStyle(Color.hqLabel)
                    if verifiedEmpty, menu?.canStart == true {
                        if DeviceWord.isMac {
                            Text("Click \(Image(systemName: "square.and.pencil")) at the top right to start a chat.")
                                .accessibilityLabel("Click New Chat at the top right to start a chat.")
                        } else {
                            Text("Tap \(Image(systemName: "square.and.pencil")) at the top right to start a chat.")
                                .accessibilityLabel("Tap New Chat at the top right to start a chat.")
                        }
                    } else if !verifiedEmpty {
                        Text("Search this project or check Done for older chats.")
                    }
                }
                .font(Font.hq(.footnote))
                .foregroundStyle(Color.hqLabel2)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.vertical, dp(8))
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("sessions.projectPage.empty")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        // [project-header-card] On the card the words keep their column and the header its height (measured: the first
        // heading under it stands where it stood): the card's room inside is the room that stood round the words.
        .padding(.leading, carded ? Self.cardPad : lead)
        .padding(.trailing, phone ? lead : (carded ? Self.cardPad : lead - dp(4)))
        .padding(.top, carded ? Self.cardPadV : 0)
        .padding(.bottom, carded ? Self.cardPadV - 1 : 0)
        .background { card }
        .padding(.horizontal, carded ? lead - Self.cardPad : 0)
        .padding(.top, phone ? dp(4) : (carded ? dp(2) : dp(8)))
        .padding(.bottom, phone || carded ? 0 : dp(6))
    }

    /// Keep the menu short for distinct names. Add the shortest distinguishing path when names collide.
    private func projectSwitcherMenu(onPick: @escaping (String) -> Void) -> some View {
        Menu {
            ForEach(switcherProjects.filter { !$0.archived }) { project in
                let label = project.pathSuffix.map { "\(project.label) · \($0)" } ?? project.label
                Button { onPick(project.key) } label: {
                    if project.key == folder { Label(label, systemImage: "checkmark") }
                    else { Text(label) }
                }
            }
        } label: {
            HStack(spacing: dp(6)) {
                projectTitle
                Image(systemName: "chevron.down")
                    .font(Font.hq(.caption2, weight: .semibold))
                    .foregroundStyle(Color.hqLabel2)
            }
            .frame(minHeight: controlHeight)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(name), Switch Project")
        .accessibilityIdentifier("sessions.projectPage.switch")
    }

    /// [project-default-bot] The ⋯ at the name's end. [coding-pr-review] Owner 2026-11-21 (option B): the ⓘ left the
    /// header (its icon guide is Project Settings' last row), so the ⋯ is the header's last control and stands where
    /// the ⓘ stood: its glyph on the card's inner edge, its touch 44 pt on the iPhone (the Mac's smaller frame, as the
    /// ⓘ had). This replaces the 2026-11-19 placement ("information icon on the right, three dots to the left").
    private func moreButton(_ menu: BotMenu?) -> some View {
        HeaderMoreButton(label: "Actions for \(name)", identifier: "sessions.projectPage.more", glyph: Theme.isDesktop ? 14 : 17,
                         cap: 22, width: DeviceWord.isMac ? dp(28) : 44, height: DeviceWord.isMac ? dp(24) : 44) {
            if let actions, actions.onRestore == nil, let onFiles = actions.onFiles {
                Button(action: onFiles) { Label("Files", systemImage: "folder") }
                    .disabled(!actions.online)
                    .accessibilityIdentifier("sessions.projectPage.files")
                Divider()
            }
            Button(action: onSettings) { Label("Project Settings…", systemImage: "gearshape") }
                .accessibilityIdentifier("sessions.projectPage.settings")
            if phone && coding {
                Menu("Filter by Stage") {
                    ForEach(CodingPipelineBucket.allCases, id: \.self) { bucket in
                        let count = pipelineCounts[bucket, default: 0]
                        Button { onBucketPick(bucket) } label: {
                            if selectedBucket == bucket {
                                Label("\(bucket.label) (\(count))", systemImage: "checkmark")
                            } else {
                                Text("\(bucket.label) (\(count))")
                            }
                        }
                        .disabled(count == 0 && selectedBucket != bucket)
                        .accessibilityIdentifier("sessions.projectPage.pipeline.\(bucket.rawValue)")
                    }
                }
            }
            Toggle(isOn: Binding(get: { coding }, set: onCodingChange)) {
                Label("Coding Project", systemImage: "chevron.left.forwardslash.chevron.right")
            }
            .accessibilityHint("Shows pull request status instead of timestamps in this project")
            .accessibilityIdentifier("sessions.projectPage.coding")
            Picker(selection: Binding(get: { sort }, set: onSortChange)) {
                ForEach(ProjectPageSort.allCases, id: \.self) { Text($0.title).tag($0) }
            } label: {
                Label("Sort", systemImage: "arrow.up.arrow.down")
            }
            .pickerStyle(.menu)
            .accessibilityIdentifier("sessions.projectPage.sort")
            if coding, let onRepository {
                Button(action: onRepository) { Label("Repository…", systemImage: "arrow.triangle.branch") }
                    .accessibilityIdentifier("sessions.projectPage.repository")
            }
            if let menu, menu.bots.count > 1 {
                Button(action: menu.onChooseBot) { Label("New Chat With…", systemImage: "square.and.pencil") }
                    .disabled(!menu.canStart)
                Picker(selection: Binding(get: { menu.usual ?? ProjectDefaultBot.ask }, set: { menu.onPick($0) })) {
                    ForEach(menu.bots, id: \.id) { bot in Text(bot.name).tag(bot.id) }
                    Divider()
                    Text("Ask Every Time").tag(ProjectDefaultBot.ask)
                } label: {
                    Label("Default Bot", systemImage: "person.crop.circle.badge.checkmark")
                }
                .pickerStyle(.menu)
                .accessibilityIdentifier("sessions.projectPage.defaultBot")
            }
            if let actions, actions.onArchive != nil || actions.onRename != nil || actions.onRemove != nil {
                Divider()
                if let rename = actions.onRename {
                    Button(action: rename) { Label("Rename Project…", systemImage: "pencil") }
                }
                if let archive = actions.onArchive {
                    Button(action: archive) { Label("Archive Project", systemImage: "archivebox") }
                        .accessibilityIdentifier("sessions.projectPage.archive")
                }
                if let remove = actions.onRemove {
                    Button(role: .destructive, action: remove) { Label("Remove Saved Project…", systemImage: "folder.badge.minus") }
                }
            }
        }
        .padding(.trailing, DeviceWord.isMac ? dp(-6) : dp(-12))
    }

    static func prWord(_ state: SessionPRStatus.State) -> String {
        ["none": "No PR", "draft": "Draft", "open": "Open", "merged": "Merged", "closed": "Closed", "unknown": "Unknown"][state.rawValue] ?? ""
    }

    /// The count line's states, in order: [coding-pr-review] owner 2026-11-21 (option B), a state at zero is not drawn,
    /// unless it is the picked one (lit at zero, so the filter can be cleared). Empty: the line is absent.
    nonisolated static func shownPRStates(_ counts: [SessionPRStatus.State: Int], selected: SessionPRStatus.State?) -> [SessionPRStatus.State] {
        [SessionPRStatus.State.none, .draft, .open, .merged, .closed, .unknown].filter { counts[$0, default: 0] > 0 || $0 == selected }
    }

    /// Owner 2026-11-19: the picked state says its name inside its ring ("58 Merged"), so the filter on screen reads
    /// without a guide; where the line runs out, the flow puts the last marks on a second line.
    private var pullRequestCounts: some View {
        // A narrow sidebar or larger counts can push the last mark onto a second line.
        PagesFlowLayout(spacing: dp(12), lineSpacing: 0) {
            ForEach(Self.shownPRStates(prCounts, selected: selectedPR), id: \.self) { state in
                let count = prCounts[state, default: 0]
                let status: String = switch state {
                case .none: "No PR yet"
                case .unknown: "PR status unknown"
                default: "\(SessionPRStatus(state: state).label) PR"
                }
                let label = "\(status), \(count) loaded \(count == 1 ? "chat" : "chats")"
                let picked = selectedPR == state
                Button { onPRPick(state) } label: {
                HStack(spacing: dp(4)) {
                    Image(uiImage: SessionPRGlyph.image(state))
                        .renderingMode(.template)
                        .resizable().frame(width: dp(14), height: dp(14))
                        .foregroundStyle(Color(uiColor: SessionPRGlyph.color(state)))
                    Text(picked ? "\(count) \(Self.prWord(state))" : "\(count)")
                        .font(Font.hq(.caption, weight: .medium)).monospacedDigit()
                        .lineLimit(1).fixedSize()
                }
                .padding(.horizontal, picked ? dp(8) : dp(4)).frame(minHeight: dp(32))
                .overlay { if picked { Capsule().strokeBorder(Color.hqTint, lineWidth: dp(1.5)) } }
                .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(label)
                .accessibilityHint(selectedPR == state ? "Clear pull request filter" : "Filter chats by pull request state")
                .accessibilityAddTraits(selectedPR == state ? .isSelected : [])
                .accessibilityIdentifier("sessions.projectPage.pr.\(state.rawValue)")
                .help(label)
            }
        }
        .animation(HQMotion.swiftUI(.snappy(duration: 0.2)), value: selectedPR)
    }

    /// The four coding stages share filters with the list below.
    private var codingPipelineBar: some View {
        HStack(spacing: dp(4)) {
            pipelineSegment(.ready, dot: Color.hqGreen)
            pipelineSegment(.needsYou, dot: Color.hqOrange)
            pipelineSegment(.inFlight, dot: nil)
            pipelineSegment(.shipped, dot: nil)
        }
    }

    private func pipelineSegment(_ bucket: CodingPipelineBucket, dot: Color?) -> some View {
        let count = pipelineCounts[bucket, default: 0]
        let picked = selectedBucket == bucket
        let dim = count == 0 && !picked
        let shape = RoundedRectangle(cornerRadius: HQShape.radius(9, .control), style: .continuous)
        let spoken = "\(bucket.sectionTitle), \(count) \(count == 1 ? "chat" : "chats")"

        return Button { onBucketPick(bucket) } label: {
            VStack(spacing: dp(2)) {
                HStack(spacing: dp(4)) {
                    if let dot, count > 0 {
                        Circle()
                            .fill(dot)
                            .frame(width: dp(6), height: dp(6))
                            .accessibilityHidden(true)
                    }
                    Text("\(count)")
                        .font(Font.hq(.subheadline, weight: .semibold))
                        .monospacedDigit()
                        .foregroundStyle(dim ? Color.hqLabel3 : (bucket == .shipped && !picked ? Color.hqLabel2 : Color.hqLabel))
                }
                Text(bucket.label)
                    .font(Font.hq(.caption2, weight: picked ? .semibold : .regular))
                    .foregroundStyle(picked ? Color.hqLabel : Color.hqLabel2)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, dp(6))
            .background(shape.fill(picked ? chipFill : Color.clear))
            .overlay(shape.strokeBorder(picked ? Color.hqLabel.opacity(0.24) : Color.clear, lineWidth: HQShape.hairline))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(dim)
        .accessibilityLabel(spoken)
        .accessibilityHint(picked ? "Show all chats" : "Filter chats to \(bucket.sectionTitle)")
        .accessibilityAddTraits(picked ? .isSelected : [])
        .accessibilityIdentifier("sessions.projectPage.pipeline.\(bucket.rawValue)")
        .help(spoken)
    }

    /// Quiet inline status strip shown only when PR tracking needs setup or failed (zero chrome when healthy).
    private func codingHealthBanner(_ health: CodingHealth) -> some View {
        let icon: String
        let tint: Color
        switch health.kind {
        case .needsRepo:
            icon = "arrow.triangle.branch"; tint = Color.hqOrange
        case .unmatched:
            icon = "questionmark.circle"; tint = Color.hqLabel2
        case .unavailable:
            icon = "exclamationmark.triangle"; tint = Color.hqOrange
        case .unsupported:
            icon = "info.circle"; tint = Color.hqLabel2
        }
        return HStack(spacing: dp(6)) {
            Image(systemName: icon)
                .font(Font.hq(.caption))
                .foregroundStyle(tint)
                .accessibilityHidden(true)
            Text(health.message)
                .font(Font.hq(.caption))
                .foregroundStyle(Color.hqLabel2)
                .lineLimit(2)
            Spacer(minLength: 4)
            if let title = health.actionTitle, let onHealthAction {
                Button(title, action: onHealthAction)
                    .font(Font.hq(.caption, weight: .semibold))
                    .foregroundStyle(Color.hqTintText)
                    .buttonStyle(.plain)
                    .fixedSize()
                    .accessibilityIdentifier("sessions.projectPage.codingHealth.action")
            }
        }
        .padding(.horizontal, dp(10))
        .padding(.vertical, dp(6))
        .background(RoundedRectangle(cornerRadius: HQShape.radius(10, .control), style: .continuous).fill(chipFill))
        .padding(.top, dp(2))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("sessions.projectPage.codingHealth")
    }
}

/// The compact header can shorten long paths. This sheet keeps the exact gateway values selectable.
private struct ProjectFolderDetails: View {
    var folder: String
    var gateway: String
    var linked: String?
    var defaultBot: String
    var bots: [String]

    private func field(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: dp(4)) {
            Text(label).font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2)
            Text(value).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        }
        .accessibilityElement(children: .combine)
    }

    var body: some View {
        List {
            field("Gateway", gateway)
            if folder == SessionProjects.homeKey {
                field("Home", "Chats with no project")
            } else {
                field("Working folder", ProjectPageHeader.workingFolder(folder) ?? "Unavailable")
            }
            if let linked { field("Linked repository", linked) }
            field("Default bot", defaultBot)
            if !bots.isEmpty { field("Bots in this project", bots.joined(separator: ", ")) }
        }
        .settingsList()
        .hqMacSettingsRows()
        .accessibilityIdentifier("sessions.projectPage.folderDetails")
    }
}

/// Both a project page and a chat drawer can open these sheets. Neither needs the other's list or filters.
@MainActor enum ProjectSheets {
    static func review(_ session: SessionSummary, store: SessionStore?, owner: String,
                       projectKey: String?, repository: @escaping (String) -> Void,
                       open: @escaping () -> Void) -> UINavigationController? {
        let chat = PullRequestCardSheet.Chat(profile: session.profile, id: session.id, title: SessionRowView.title(session),
                                             botName: owner, isWorking: session.isRunning || session.status == .working)
        let profile = session.profile, id = session.id
        let status = store?.pullRequest(profile: profile, id: id) ?? session.pullRequest
        let onMarkClosed: ((Bool) async throws -> SessionPRStatus?)? = store?.prManage == true ? { [weak store] closed in
            guard let store else { return nil }
            try await store.setPRClosed(session, closed)
            return store.pullRequest(profile: profile, id: id)
        } : nil
        let onRepository: (() -> Void)? = (store?.prManageAvailable == true && projectKey != nil) ? {
            guard let projectKey else { return }
            repository(projectKey)
        } : nil
        return PullRequestCardSheet.make(status: status, chat: chat, refreshResult: { [weak store] manual in
            guard let store else { return nil }
            return try await store.pullRequestDetailResult(profile: profile, id: id, manualRetry: manual)
        }, onOpenChat: open, onMarkClosed: onMarkClosed, onRepository: onRepository, send: { words in
            PullRequestCardSheet.deliver(words, to: chat, open: open)
        })
    }

    static func canStartChat(store: SessionStore, key: String, hasBots: Bool) -> Bool {
        guard hasBots, !store.readOnlyGateway, !store.archivedProjects.contains(key),
              store.client.connectionState == .ready, !store.client.isShutDown else { return false }
        return key == SessionProjects.homeKey || ProjectPageHeader.workingFolder(key) != nil
    }

    /// The same per-account route check as More → Files. Resolve the profile only among visible choices
    /// that hold this folder, keeping the selected bot when possible. Never use a global last-visited folder.
    static func filesProfile(store: SessionStore, key: String, preferred: String?, choices: [String]) -> String? {
        guard !store.account.isOpenClaw, store.client.capabilities.contains(.workspaceFiles),
              !MoreAvailability.unavailable(store.account).contains("files"),
              ProjectPageHeader.workingFolder(key) != nil else { return nil }
        let holders = Set(store.projectHolders(key: key).map(\.profile))
        if let preferred, holders.contains(preferred), choices.contains(preferred) { return preferred }
        return choices.first { holders.contains($0) }
    }

    static func files(store: SessionStore, key: String, profile: String) -> UINavigationController? {
        guard let folder = ProjectPageHeader.workingFolder(key),
              filesProfile(store: store, key: key, preferred: profile, choices: [profile]) == profile else { return nil }
        let workspace = ChatWorkspace(client: store.client, profile: profile == "default" ? nil : profile)
        let media = MediaContext(accountId: store.account.id, profile: profile)
        return WorkspacePage.make(.files, workspace: workspace, directory: folder, media: media)
    }

    static func settings(store: SessionStore, key: String, name: String, usual: String, botName: String,
                         onChange: @escaping () -> Void = {}) -> UINavigationController {
        let refresh = ProjectSettingsRefresh()
        // [coding-pr-review] The icon guide is the page's last row (it left the header's ⓘ): pushed in this sheet.
        weak var sheet: UINavigationController?
        let openLook: (() -> Void)? = key == SessionProjects.homeKey ? nil : { [weak store] in
            guard let store else { return }
            let picker = UIHostingController(rootView: StoreProjectLookPickerView(project: key, projectName: name, store: store) {
                refresh.tick += 1
                onChange()
            })
            picker.title = "Icon & Color"
            picker.navigationItem.largeTitleDisplayMode = .never
            sheet?.pushViewController(picker, animated: true)
        }
        let openRepository: (() -> Void)? = store.prManageAvailable ? { [weak store] in
            guard let store else { return }
            let repo = UIHostingController(rootView: ProjectRepositoryPage(project: key, store: store))
            repo.title = "Repository"
            repo.navigationItem.largeTitleDisplayMode = .never
            sheet?.pushViewController(repo, animated: true)
        } : nil
        let page = ProjectSettingsPage(project: key, projectName: name, store: store, bot: (usual, botName), onChange: onChange,
                                       onLook: openLook, onRepository: openRepository, onIconGuide: { [weak store] in
            let guide = UIHostingController(rootView: ProjectIconGuide(coding: store?.isCodingProject(key) ?? false))
            guide.title = "Icon Guide"
            guide.navigationItem.largeTitleDisplayMode = .never
            sheet?.pushViewController(guide, animated: true)
        }, refresh: refresh)
        let wrapped = ChatSheet.wrap(UIHostingController(rootView: page), title: name, detents: [.large()])
        sheet = wrapped
        return wrapped
    }
}

extension SessionsViewController {
    func projectBotName(_ profile: String) -> String {
        owners[profile]?.name ?? Self.readableProfileName(profile)
    }

    /// The toolbar and the project menu must agree about when a chat can start.
    func canStartProjectChat(_ key: String, hasBots: Bool) -> Bool {
        guard let store else { return false }
        return ProjectSheets.canStartChat(store: store, key: key, hasBots: hasBots)
    }

    func chooseBotForProjectChat(_ key: String) {
        guard let organizer, canStartProjectChat(key, hasBots: !organizer.projectBotChoices(key: key).isEmpty) else { return }
        if key == SessionProjects.homeKey {
            organizer.chooseBot { [weak organizer] in organizer?.newChat(profile: $0) }
        } else {
            organizer.newChat(inProject: key, asks: true)
        }
    }

    func projectFilesProfile(key: String, preferred: String?, choices: [String]) -> String? {
        guard let store else { return nil }
        return ProjectSheets.filesProfile(store: store, key: key, preferred: preferred, choices: choices)
    }

    func presentProjectFiles(_ key: String, profile: String) {
        guard let store, let sheet = ProjectSheets.files(store: store, key: key, profile: profile) else { return }
        presentProjectSheet(sheet)
    }

    func presentProjectDetails(_ key: String, name: String, linked: String?, usual: String?, bots: [String]) {
        guard let store else { return }
        let repository = linked ?? store.prRepo(forProject: key)?.path
        let details = ProjectFolderDetails(folder: key, gateway: store.account.label, linked: repository,
                                           defaultBot: usual.map { projectBotName($0) } ?? "Ask Every Time", bots: bots)
        let host = UIHostingController(rootView: HQScaledRoot(details))
        presentProjectSheet(ChatSheet.wrap(host, title: name, detents: [.medium(), .large()]))
    }

    /// Opens the project's Repository… sheet.
    func presentProjectRepository(_ key: String) {
        guard let store else { return }
        let page = ProjectRepositoryPage(project: key, store: store)
        present(ChatSheet.wrap(UIHostingController(rootView: page), title: "Repository", detents: [.large()]), animated: true)
    }

    /// Presents a project sheet safely even when invoked from a dismissing SwiftUI popover (e.g. a project pill's hold menu).
    private func presentProjectSheet(_ sheet: UIViewController) {
        let active = presentedViewController
            ?? children.compactMap(\.presentedViewController).first
            ?? navigationController?.presentedViewController
        guard let existing = active else {
            present(sheet, animated: true)
            return
        }
        let show: @MainActor () -> Void = { [weak self] in
            guard let self, self.presentedViewController == nil else { return }
            self.present(sheet, animated: true)
        }
        if existing.isBeingDismissed {
            if let coordinator = existing.transitionCoordinator {
                coordinator.animate(alongsideTransition: nil) { _ in show() }
            } else {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { show() }
            }
        } else {
            existing.dismiss(animated: true) { show() }
        }
    }

    /// [project-look] Opens the standalone visual Icon & Color picker sheet for a project.
    func presentProjectLook(_ key: String, name: String) {
        guard let store, key != SessionProjects.homeKey else { return }
        let page = StoreProjectLookPickerView(project: key, projectName: name, store: store) { [weak self] in
            self?.reload(animated: false)
        }
        presentProjectSheet(ChatSheet.wrap(UIHostingController(rootView: page), title: "Icon & Color", detents: [.large()]))
    }

    /// [project-settings] ⋯ › Project Settings…: the project's settings as a sheet titled with its name. The page
    /// behind redraws as each setting changes.
    func presentProjectSettings(_ key: String, name: String) {
        guard let store else { return }
        let usual = organizer?.projectDefaultBot(key: key) ?? store.projectHolders(key: key).first?.profile ?? "default"
        let botName = owners[usual]?.name ?? Self.readableProfileName(usual)
        let sheet = ProjectSheets.settings(store: store, key: key, name: name, usual: usual, botName: botName) { [weak self] in
            self?.reload(animated: false)
        }
        presentProjectSheet(sheet)
    }

    /// [coding-pr-review] A coding row's PR mark: the PR card for its chat (its lead first). Ask to Merge opens the
    /// chat and sends the words there. [pr-card-detail] The card asks for this chat's checks and files as it opens.
    func presentPRCard(_ session: SessionSummary) {
        let key = Self.key(session)
        guard let sheet = ProjectSheets.review(session, store: store, owner: owner(of: session).name,
                                               projectKey: projectPageKey, repository: { [weak self] in
            self?.presentProjectRepository($0)
        }, open: { [weak self] in self?.open(key) }) else { return }
        Haptics.play(.selection)
        present(sheet, animated: true)
    }

    /// Leading swipe quick action on a coding project page: green Merge on ready PRs, orange/red Fix CI on failing PRs.
    func codingQuickSwipeAction(for session: SessionSummary) -> UIContextualAction? {
        guard let projectKey = projectPageKey, store?.isCodingProject(projectKey) == true else { return nil }
        let status = store?.pullRequest(profile: session.profile, id: session.id) ?? session.pullRequest
        let botName = owner(of: session).name
        let title = SessionRowView.title(session)
        let key = Self.key(session)
        let chat = PullRequestCardSheet.Chat(profile: session.profile, id: session.id, title: title,
                                             botName: botName, isWorking: session.isRunning || session.status == .working)
        guard let card = PullRequestCard(status: status, chatTitle: title, botName: botName) else { return nil }

        if CodingPipeline.isReadyToMerge(session),
           let mergeWords = card.actions.compactMap({ if case .askToMerge(let w) = $0 { return w }; return nil }).first {
            let action = UIContextualAction(style: .normal, title: "Merge") { [weak self] _, _, done in
                done(true)
                guard let self else { return }
                PullRequestCardSheet.confirm(mergeWords, title: card.mergeConfirmTitle(chatWorking: chat.isWorking), from: self) {
                    PullRequestCardSheet.deliver(mergeWords, to: chat) { [weak self] in self?.open(key) }
                }
            }
            action.image = UIImage(systemName: "checkmark.circle.fill")
            action.backgroundColor = .systemGreen
            action.accessibilityLabel = "Ask \(botName) to Merge"
            return action
        }

        if CodingPipeline.hasFailingChecks(session), let fixWords = card.fixChecksWords {
            let action = UIContextualAction(style: .normal, title: "Fix CI") { [weak self] _, _, done in
                done(true)
                guard let self else { return }
                PullRequestCardSheet.confirm(fixWords, title: card.fixChecksTitle, from: self) {
                    PullRequestCardSheet.deliver(fixWords, to: chat) { [weak self] in self?.open(key) }
                }
            }
            action.image = UIImage(systemName: "wrench.and.screwdriver.fill")
            action.backgroundColor = .systemRed
            action.accessibilityLabel = "Ask \(botName) to Fix Checks"
            return action
        }

        return nil
    }

    /// [project-settings] What of a project's settings its page's header and rows draw (the header redraws when it
    /// changes).
    func projectSettingsSign(_ key: String) -> String {
        guard let store else { return "" }
        let look = store.projectLook(key)
        var sign = Hasher()
        sign.combine(look.emoji)
        sign.combine(look.symbol)
        sign.combine(look.color)
        sign.combine(store.isProjectBranchRows(key))
        sign.combine(store.archivedProjects.contains(key))
        sign.combine(store.canDeleteProject(key: key))
        sign.combine(store.readOnlyGateway)
        sign.combine(store.client.capabilities.contains(.workspaceFiles))
        sign.combine(store.client.connectionState == .ready && !store.client.isShutDown)
        sign.combine(MoreAvailability.unavailable(store.account).contains("files"))
        return String(sign.finalize())
    }

    /// All loaded rows that the project page can display for `key`, matching `SessionListPipeline.projectPage` 1-to-1
    /// (live + non-outside archived, respecting bot and status filters so every pill count equals the filtered rows).
    func projectCodingRows(_ key: String) -> [SessionSummary] {
        guard let store else { return [] }
        var seen = Set<String>()
        var out: [SessionSummary] = []
        let pool = store.sessions + store.archivedSessions.filter { !ChatSource.hasFolder($0.source) }
        let projects = store.displayProjectsByProfile
        for row in pool {
            if let bot = store.botFilter, row.profile != bot { continue }
            if !store.view.statusFilter.isEmpty, !store.view.statusFilter.contains(row.status) { continue }
            guard SessionProjects.key(for: row, projectsByProfile: projects) == key,
                  seen.insert(SessionListPipeline.key(row)).inserted else { continue }
            var copy = row
            copy.pullRequest = store.pullRequest(profile: row.profile, id: row.id) ?? row.pullRequest
            out.append(copy)
        }
        return out
    }

    /// Count the entire loaded project by PR state.
    func projectPRCounts(_ key: String) -> [SessionPRStatus.State: Int] {
        guard store != nil else { return [:] }
        var counts: [SessionPRStatus.State: Int] = [:]
        for row in projectCodingRows(key) {
            guard let states = row.pullRequest?.countedStates, !states.isEmpty else { continue }
            for state in states { counts[state, default: 0] += 1 }
        }
        return counts
    }

    /// Count the coding project's rows by review stage, matching `SessionListPipeline.projectPage` 1-to-1.
    func projectPipelineCounts(_ key: String) -> [CodingPipelineBucket: Int] {
        guard let store else { return [:] }
        let rows = projectCodingRows(key)
        let rule = store.projectAutoDoneRules[key]
        let localPins = store.projectPinKeys[key] ?? []
        let now = Date()
        return CodingPipeline.counts(rows) { session in
            let rowKey = SessionListPipeline.key(session)
            let isPinned = session.pinned || localPins.contains(rowKey)
            let quiet = SessionProjectState.of(session).isEmpty
            if session.archived && quiet { return true }
            guard let rule, quiet, !session.archived, !isPinned, !store.keepNew.contains(rowKey) else { return false }
            if rule.onMerge, session.pullRequest?.state == .merged { return true }
            guard let days = rule.days, let last = session.lastActive ?? session.startedAt else { return false }
            return now.timeIntervalSince(last) > Double(days) * 86_400
        }
    }

    /// Quiet inline diagnostic for a coding project header; nil whenever everything is working cleanly.
    func projectCodingHealth(_ key: String) -> ProjectPageHeader.CodingHealth? {
        guard let store, store.isCodingProject(key) else { return nil }
        if store.isPRRouteUnsupported {
            return .init(kind: .unsupported, message: "Pull request tracking needs the HQ add-on.", actionTitle: nil)
        }
        let rows = projectCodingRows(key)
        let unavailable = rows.filter { $0.pullRequest?.state == .unknown && $0.pullRequest?.unknownReason == .unavailable }.count
        let unmatched = rows.filter { $0.pullRequest?.state == .unknown && $0.pullRequest?.unknownReason == .unmatched }.count
        let matched = rows.filter { $0.pullRequest.map { $0.state != .unknown } == true }.count
        let linked = store.prRepo(forProject: key)
        if store.prReposState == .failed && linked == nil && (matched == 0 || unmatched > 0 || unavailable > 0) {
            return .init(kind: .unavailable, message: "Couldn’t check repository link.", actionTitle: "Retry")
        }
        if store.prManage && linked == nil && matched == 0 && (store.prAutoLinkFailed.contains(key) || unmatched > 0) {
            return .init(kind: .needsRepo, message: "Link a git repository to track pull requests.", actionTitle: "Link…")
        }
        if unavailable > 0 && unavailable == rows.count {
            return .init(kind: .unavailable, message: "Couldn’t reach the gateway for pull request status.", actionTitle: "Retry")
        }
        if matched == 0 && unmatched > 0 && store.prManageAvailable && linked != nil {
            return .init(kind: .unmatched(unmatched), message: "No chats matched \(SessionStore.folderName(linked!.path)).",
                         actionTitle: "Repository…")
        }
        return nil
    }
}

/// [project-sections] A project state's mark, as the page's count chips draw it: Needs You an orange dot, Ready the
/// tint's dot, Working the still quarter ring; nothing for quiet.
struct ProjectStateMark: View {
    var state: SessionProjectState

    var body: some View {
        switch state {
        case .needsYou: StatusDiamond(size: dp(6.5), color: Color.hqOrange)
        case .ready: Circle().fill(Color.hqTint).frame(width: dp(7), height: dp(7))
        case .working: StatusWorkingRing(size: dp(10.5), lineWidth: dp(1.5), neutral: true)
        case .quiet: EmptyView()
        }
    }
}
