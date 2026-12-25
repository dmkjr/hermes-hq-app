// The Sessions tab's cells (spec 06 §6.4, spec 02 §9.3): a 40 pt face with the unread corner badge, the title and
// time, then "<Owner> · <preview>" on two lines (four at the accessibility sizes). [sessionsminimal] No ⋯: the long press
// and the More swipe hold the row's menu, as on Bots.

import SwiftUI
import UIKit

/// [portal] True on a list cell while it is the chosen row, so its SwiftUI content can draw the chosen state (the
/// cell's own state never reaches a hosting configuration).
nonisolated struct RowSelectedTrait: UITraitDefinition {
    static let defaultValue = false
    static let name = "HQRowSelected"
}

struct RowSelectedEnvironmentKey: EnvironmentKey {
    static let defaultValue = false
}

extension RowSelectedEnvironmentKey: UITraitBridgedEnvironmentKey {
    static func read(from traitCollection: UITraitCollection) -> Bool { traitCollection[RowSelectedTrait.self] }
    static func write(to mutableTraits: inout UIMutableTraits, value: Bool) { mutableTraits[RowSelectedTrait.self] = value }
}

extension EnvironmentValues {
    var hqRowSelected: Bool {
        get { self[RowSelectedEnvironmentKey.self] }
        set { self[RowSelectedEnvironmentKey.self] = newValue }
    }
}

struct SessionRowView: View {
    /// [type] A row's second line (bot name · preview or status). The Mac's was the footnote (12 pt), two sizes under the
    /// 14 pt title and small to read (owner: nothing tiny); now the subheadline, 13 pt, one step under it, as the iPhone's.
    static var secondStyle: Font.TextStyle { .subheadline }
    var session: SessionSummary
    var ownerName: String
    var ownerHead: JSONValue?
    var time: String
    /// Delete is on its way: dimmed, a spinner in place of the time.
    var busy = false
    /// [sessions-m9] Filter › Row Detail: what the trailing text and the second line may show (3x-sessions §9.2).
    var detail: Set<SessionRowDetail> = [.preview, .time]
    /// UX study #248: the chat's bot is muted on this iPhone: a bell.slash beside the pin, as on its Bots row.
    var muted = false
    /// Where the chat came from (`SessionSummary.origin`): the platform's mark before the title. nil inside its folder.
    var origin: String? = nil
    /// The title's lines below the accessibility sizes. The Other Apps page gives it two: its chats all come from one
    /// app and one bot, so the title is what tells them apart (owner call, polish 2026-10-24).
    var titleLines = 1
    /// [sessions-layout] Pinned's rows: one line, the title and the time, a smaller face in the face's column (owner,
    /// 2026-10-31). The accessibility sizes keep the full row.
    var compact = false
    /// [sessions-layout] New for You's rows: the preview on one line, so three chats and the groups under them fit.
    var shortPreview = false
    /// [project-cards] A chat inside a project's card: Pinned's one line, its face on the project's line, and a second
    /// line only while its bot works or waits on you. The project's name (VoiceOver says where the row is).
    var card: String? = nil
    /// [sessions-fresh] Group By Recent's rows: Pinned's (one line) and Recent's (a second line only while the bot works
    /// or waits on you). `faces`: Show › Bot Faces (the cards' rows follow it too).
    var fresh: Fresh? = nil
    var faces = true
    /// Group By Recent is on: a card chat follows its Preview (`previewLine`); the other groupings' cards keep one line.
    var recentLayout = false
    var codingProject = false
    var onProjectPage = false
    /// [project-branch-rows] Project Settings › Show Branch on Rows (a coding project's page): the chat's branch, which
    /// its coding line starts with. nil: off, or the chat has no branch.
    var branchLead: String? = nil
    /// [project-branch-rows] A branch as its row shows it: past 24 characters, its first and last 11 around an ellipsis.
    nonisolated static func branchShown(_ branch: String) -> String {
        branch.count > 24 ? String(branch.prefix(11)) + "…" + String(branch.suffix(11)) : branch
    }
    enum Fresh { case pinned, recent }
    /// [projects-tidy] Owner 2026-11-22 (the Mac's Projects side, Bot Faces off: "very visually messy"): a closed
    /// project's live chats started at the list's edge, left of the project's own name, so they read as its parents.
    /// Such a row's title starts exactly under its project's name: with Bot Faces off the row starts the folder's
    /// column further in; with them on its face stands in that column, under the folder.
    var nested = false
    /// True for the final nested live chat under a collapsed project (closes the curved tree branch and rounds the bottom of the card).
    var nestedLast = false
    static var nestedLead: CGFloat { ProjectCardHeader.quietColumn + ProjectCard.columnGap }
    /// [page-pinned-no-pin] A project page's Pinned pile: its heading says pinned, so the row draws no pin (owner
    /// 2026-11-21). VoiceOver still says it.
    var pinnedPile = false
    /// Whether to show muted inline `· BotName` attribution (hidden when already scoped to one bot).
    var showOwnerInline = true
    /// Optional project display name for mixed-project Chats rows (shown quietly on line 2 when non-empty).
    var projectLabel: String? = nil
    /// [coding-pr-review] A coding project's page: a tap on the row's PR mark opens the PR card (nil: the mark is drawn
    /// only). The row stays one element; VoiceOver has "Show Pull Request" among its actions.
    var onPR: (() -> Void)? = nil
    /// Whether a row draws its pin glyph: pinned (everywhere or in its project), and not in a Pinned whose heading
    /// already says so (the main list's Pinned rows, compact or fresh, and a project page's Pinned pile). An archived
    /// pinned chat listed in a page's Done keeps it: nothing else there says it is pinned.
    nonisolated static func drawsPin(pinned: Bool, compact: Bool, fresh: Fresh?, pinnedPile: Bool) -> Bool {
        pinned && !compact && fresh != .pinned && !pinnedPile
    }
    /// On Mac the action occupies the same space before and during hover, keeping the timestamp anchored.
    var onMore: (() -> Void)? = nil
    @State private var over = false
    private var showsHover: Bool {
        guard onMore != nil, !busy else { return false }
        #if DEBUG
        if UserDefaults.standard.string(forKey: "HQDebugRowHover") == session.title { return true }   // pictures (by title): no pointer there
        #endif
        return over
    }
    /// [working-ring] Theme › Working Ring: off, a working chat whose row has no "Working…" line gets the working dots.
    @AppStorage(WorkingRing.key) private var ringOn = false   // [ring-off-default]
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.colorScheme) private var colorScheme
    private var large: Bool { typeSize.isAccessibilitySize }
    /// [portal] The row is the list's chosen one (`RowSelectedTrait`, set by the cell): the desktop's session row is
    /// ink 60 % (64 % in light) at rest and full, at weight 600, when it is the open one (`PortalChrome.sessionInk`).
    @Environment(\.hqRowSelected) private var rowSelected
    @Environment(\.colorSchemeContrast) private var rowContrast
    /// The Mac's list in Portal draws its rows in the desktop's inks. The row keeps its face and its second line:
    /// they carry the chat's bot, its preview and its state, which the desktop's one-line row does not show.
    private var portalRow: Bool { DeviceWord.isMac && ThemeTable.portalDesktop }
    /// A chat with news (unread, waiting on you) keeps the full ink at rest: that is news, not the selection.
    private var rowNews: Bool { session.unread || session.status == .needsInput }
    private var isHighContrast: Bool { rowContrast == .increased || Theme.shared.state.contrastApplies }
    private func portalInk(active: Bool) -> Color {
        Color.hqLabel.opacity(PortalChrome.sessionInk(active: active, dark: colorScheme == .dark, contrast: isHighContrast))
    }
    private var portalDetailInk: Color {
        Color.hqLabel.opacity(PortalChrome.sessionDetailInk(dark: colorScheme == .dark, contrast: isHighContrast))
    }
    private var titleInk: Color { portalRow ? portalInk(active: rowSelected || rowNews) : Color.hqLabel }
    /// [desktoplook2] The desktop's session row, unified with the Bots row: 32 pt face, 14 pt semibold title, one line
    /// of 12.5 pt preview, 60 pt tall (phone-ui-desktop.css:205-213, 272-276).
    private var desk: Bool { Theme.isDesktop && !large }

    /// `title.trim() || preview.trim() || "Untitled Chat"`, hiding raw `MEDIA:` file paths (`ShortTitle.isFileLine`).
    static func title(_ session: SessionSummary) -> String {
        SessionListPipeline.displayTitle(session)
    }

    /// On OpenClaw, pair the agent's name with "Main chat" (e.g. "Otto · Main chat") so main chats
    /// identify their agent at a glance.
    private var displayTitle: String {
        let base = Self.title(session)
        if (session.isMainChat || base == "Main chat"), !ownerName.isEmpty {
            return "\(ownerName) · Main chat"
        }
        return base
    }

    /// Monospaced `repo ⎇ branch` subtitle for OpenClaw coding-zone side sessions.
    private var openClawCodingLine: String? {
        guard session.openClawZone == "coding" else { return nil }
        var parts: [String] = []
        if let repo = session.openClawRepo, !repo.isEmpty {
            if let branch = session.branch, !branch.isEmpty {
                parts.append("\(repo) ⎇ \(Self.branchShown(branch))")
            } else {
                parts.append(repo)
            }
        } else if let branch = session.branch, !branch.isEmpty {
            parts.append("⎇ \(Self.branchShown(branch))")
        }
        if let host = session.openClawNodeHost, !host.isEmpty { parts.append(host) }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// Snooze wake subtitle when an OpenClaw session is snoozed and idle.
    private var openClawSnoozedLine: String? {
        guard session.isSnoozed(), let wake = session.openClawSnoozedUntil else { return nil }
        return "Snoozed until \(ListTime.string(wake))"
    }

    /// [openclaw-from] A side chat names the chat it branched from before its preview: "↳ Main chat · …".
    private func openClawFromText(_ preview: String?) -> Text? {
        guard !session.isMainChat, let parent = session.openClawParentTitle, !parent.isEmpty else { return nil }
        let from = Text("\(Image(systemName: "arrow.turn.down.right")) \(parent)").fontWeight(.medium).foregroundStyle(Color.hqLabel2)
        guard let preview, !preview.isEmpty else { return from }
        return Text("\(from)\(Text(" · ").foregroundStyle(Color.hqLabel3))\(Text(preview).foregroundStyle(Color.hqLabel2))")
    }

    var body: some View {
        Group {
            if onMore != nil {
                rowBody
                    .onHover { over = $0 }
                    .onChange(of: session.id) { _, _ in over = false }
                    .onDisappear { over = false }
            } else {
                rowBody
            }
        }
        .accessibilityActions {
            if let onPR { Button("Show Pull Request", action: onPR) }   // [coding-pr-review]
            if let onMore, !busy { Button("More Actions", action: onMore) }
        }
    }

    /// [mac-pane] Owner 2026-11-18 ("Are we separating them properly?"): the iOS look's one-line rows on the Mac stood a
    /// finger's 44 pt apart (39 on the screen), where a pointer's list has about 32 (Mail's and Finder's sidebars). On the
    /// Mac at Standard density a row is `mac` tall (36: about 32 on the screen), Pinned's and Recent's alike; Compact
    /// and the iPhone keep `Density.ios`.
    static func macTight(_ standard: CGFloat, _ compact: CGFloat, mac: CGFloat) -> CGFloat {
        DeviceWord.isMac && !Density.compact ? HQFont.scaled(mac) : Density.ios(standard, compact)
    }

    /// [openclaw-chats] Where a Recent row's title starts from the list's edge: `freshBody`'s lead, its 12 pt rail and
    /// 2 pt after it, then the face and 10 pt (Bot Faces on). The job runs' line under the list lines its words up here.
    static var freshTitleLead: CGFloat {
        let face: CGFloat = Theme.isDesktop ? HQFont.scaled(DesktopRows.roomy ? 24 : 20) : Density.ios(26, 20)
        let lead = ProjectCard.soft ? ProjectCard.gutter : dp(4)
        return lead + dp(12) + dp(2) + (ProjectCard.facesOff ? 0 : face + dp(10))
    }

    @ViewBuilder private var rowBody: some View {
        if onProjectPage && session.status == .needsInput && !codingProject {
            projectQuestion
        } else if let card { cardBody(card) } else if let fresh { freshBody(fresh) } else if compact && !large { compactBody } else { fullBody }
    }

    /// A decision stays an ordinary selectable chat. Opening it still goes through the chat's own safeguards.
    private var projectQuestion: some View {
        let prompt = session.inputDetail?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let hasPrompt = !prompt.isEmpty && detail.contains(.preview)
        return HStack(spacing: dp(12)) {
            VStack(alignment: .leading, spacing: dp(6)) {
                Label("Needs you", systemImage: "questionmark.bubble")
                    .font(Font.hq(.footnote, weight: .semibold))
                    .foregroundStyle(Color.hqOrange)
                Text(hasPrompt ? prompt : displayTitle)
                    .font(Font.hq(.callout, weight: .semibold))
                    .foregroundStyle(Color.hqLabel)
                    .lineLimit(large ? nil : 3)
                if hasPrompt {
                    Text([ownerName, displayTitle, detail.contains(.time) ? time : ""]
                        .filter { !$0.isEmpty }.joined(separator: " · "))
                        .font(Font.hq(.footnote))
                        .foregroundStyle(Color.hqLabel2)
                        .lineLimit(large ? 3 : 1)
                }
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, dp(8))
        .padding(.horizontal, ProjectCard.gutter)
        .padding(.vertical, dp(6))
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityText)
        .accessibilityAddTraits(.isButton)
        .opacity(busy ? 0.45 : 1)
    }

    /// [card-line-swipe] How far the project's line stops short of a card chat's face (or its dot, Bot Faces off) each
    /// way. The cell's piece of card draws the line, so it can stay while the chat swipes.
    static func cardLineClear(faces: Bool) -> CGFloat { (faces ? ProjectCard.face : cardNode) / 2 + ProjectCard.lineClearance }
    static let cardNode: CGFloat = MacIdiom.pt(8)

    /// [project-cards] A chat in a project's card: the face in the face column on the project's line (the line stops
    /// short of it), the title and time on one line, and while the bot works or waits on you, what it is doing under it.
    private func cardBody(_ project: String) -> some View {
        let face = ProjectCard.face
        let node = Self.cardNode   // [sessions-fresh] Bot Faces off: a dot on the project's line in the face's place
        return HStack(alignment: .top, spacing: ProjectCard.columnGap) {
            Group {
                if faces {
                    HeadImage(raw: ownerHead, profile: session.profile, size: face, working: session.isRunning, moods: session.isRunning)
                        .overlay(alignment: .topTrailing) {
                            if session.unread || session.status == .needsInput {
                                Circle().fill(session.status == .needsInput ? Color.hqOrange : Color.hqTint)
                                    .frame(width: dp(10), height: dp(10))
                                    .background(Circle().fill(Color(uiColor: ProjectCard.fill)).padding(-dp(2)))
                                    .offset(x: dp(3), y: -3)
                            }
                        }
                } else {
                    Circle()
                        .fill(session.status == .needsInput ? Color.hqOrange : session.unread ? Color.hqTint : Color(uiColor: ProjectCard.line))
                        .frame(width: node, height: node)
                }
            }
            .frame(width: ProjectCard.column, height: face)
            VStack(alignment: .leading, spacing: 0) {
                SessionTitleLine(spacing: ProjectCard.titleGap) {
                    HStack(alignment: .firstTextBaseline, spacing: dp(6)) {
                        if let origin {
                            PlatformMark(source: origin, size: desk ? 14 : 16)
                                .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2 }
                        }
                        Text(displayTitle)
                            .font(desk ? Font.hq(DesktopRows.titleStyle, weight: session.unread ? .semibold : .regular) : titleFont)
                            .foregroundStyle(titleInk)
                            .lineLimit(large ? 3 : 1)
                        if let color = session.color {
                            Circle().fill(Color(uiColor: SessionsOrganizer.uiColor(color)))
                                .frame(width: dp(9), height: dp(9))
                                .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 0.5 }
                                .accessibilityHidden(true)
                        }
                    }
                    trailingText
                }
                .frame(minHeight: face)
                if codingProject {
                    codingSubtitle
                } else if let status = cardStatus {
                    Text(status.words)
                        .font(Font.hq(desk ? DesktopRows.previewStyle : SessionRowView.secondStyle))
                        .foregroundStyle(status.color)
                        .lineLimit(large ? 3 : 1)
                        .padding(.bottom, dp(2))
                } else if recentLayout, let previewLine {
                    previewText(previewLine)
                }
            }
        }
        .padding(.vertical, ProjectCard.rowPad)
        .padding(.leading, ProjectCard.cellLead)
        .padding(.trailing, ProjectCard.cellTrailing)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(accessibilityText). In \(project)")
        .accessibilityAddTraits(.isButton)
        .opacity(busy ? 0.45 : 1)
    }

    /// [sessions-fresh] Strict 12pt leading status rail left of the bot avatar (never pasting dots onto avatars):
    /// amber diamond + leading accent bar for Needs You, neutral hollow spinning arc for Working, solid blue dot for New,
    /// empty 12pt rail for Quiet so every avatar & title aligns along one vertical spine. Calm grey timestamps always.
    private func freshBody(_ fresh: Fresh) -> some View {
        let line: CGFloat = desk ? HQFont.scaled(DesktopRows.roomy ? 24 : 22) : Density.ios(24, 20)
        let isNeedsInput = session.status == .needsInput
        let isWorkingNow = !isNeedsInput && (session.isRunning || session.status == .working)
        let isUnread = !isNeedsInput && session.unread
        // Keep Pinned .working single-line for baseline stability; always show amber prompt on Needs You.
        let status = (fresh == .recent || isNeedsInput) ? cardStatus : nil
        let grokNested = nested && !Theme.isDesktop && !large
        let showAvatar = faces
        let showBot = showOwnerInline && !nested && !ownerName.isEmpty
        let contextMeta: String? = {
            if let projectLabel, !projectLabel.isEmpty {
                return showBot ? "\(projectLabel) · \(ownerName)" : projectLabel
            }
            return showBot ? ownerName : nil
        }()
        let resultOrPreview = outcomeLine
        let hasSubline = codingProject || status != nil || (fresh == .recent && resultOrPreview != nil)
        let metaOnLine2 = contextMeta != nil && hasSubline
        let nestedTopPad: CGFloat = dp(6)
        let nestedBottomPad: CGFloat = nestedLast ? dp(14) : dp(8)
        let emphasized = isNeedsInput || isUnread
        let dark = colorScheme == .dark
        let faceSize: CGFloat = desk ? HQFont.scaled(DesktopRows.roomy ? 24 : 20) : Density.ios(26, 20)
        return HStack(alignment: .top, spacing: 0) {
            // Dedicated 12pt status rail tucked into the leading margin (x = 4..16) so avatars align cleanly with
            // section headers when quiet while active marks sit crisply left of the avatar without overlap.
            Group {
                if isNeedsInput {
                    StatusDiamond(size: dp(6.5), color: Color.hqOrange)
                } else if isWorkingNow {
                    StatusWorkingRing(size: dp(10.5), lineWidth: dp(1.5), neutral: true)
                        .overlay {
                            if isUnread { Circle().fill(Color.hqTint).frame(width: dp(4), height: dp(4)) }
                        }
                } else if isUnread {
                    Circle().fill(Color.hqTint).frame(width: dp(7), height: dp(7))
                } else {
                    Color.clear.frame(width: dp(7), height: dp(7))
                }
            }
            .frame(width: dp(12), height: line)
            .padding(.trailing, dp(2))
            .accessibilityHidden(true)
            if showAvatar {
                HeadImage(raw: ownerHead, profile: session.profile, size: faceSize, working: session.isRunning,
                          moods: session.isRunning)
                    .saturation(onProjectPage ? 0.35 : 1)
                    .frame(width: faceSize, height: line)
                    .padding(.trailing, dp(10))
            }
            VStack(alignment: .leading, spacing: 2) {
                SessionTitleLine(spacing: ProjectCard.titleGap) {
                    HStack(alignment: .firstTextBaseline, spacing: dp(6)) {
                        if let origin {
                            PlatformMark(source: origin, size: desk ? 14 : 16)
                                .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2 }
                        }
                        Text(displayTitle)
                            .font(grokNested ? Font.hq(.subheadline, weight: emphasized ? .semibold : .medium)
                                  : nested && !large ? Font.hq(.subheadline, weight: emphasized ? .semibold : .regular)
                                  : desk ? Font.hq(DesktopRows.titleStyle, weight: emphasized ? .semibold : .regular) : titleFont)
                            .foregroundStyle(Color.hqLabel)
                            .lineLimit(large ? 3 : 1)
                            .layoutPriority(1)
                        if let color = session.color {
                            Circle().fill(Color(uiColor: SessionsOrganizer.uiColor(color)))
                                .frame(width: dp(9), height: dp(9))
                                .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 0.5 }
                                .accessibilityHidden(true)
                        }
                    }
                    trailingText
                }
                .frame(minHeight: line)
                if codingProject {
                    codingSubtitle(inlineRing: false)
                } else if onProjectPage && isUnread {
                    HStack(spacing: dp(6)) {
                        Text("New").foregroundStyle(Color.hqTintText)
                        if showBot { Text(ownerName).foregroundStyle(Color.hqLabel2) }
                        if let previewLine {
                            Text(previewLine).font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2)
                                .lineLimit(large ? 3 : 1).layoutPriority(-1)
                        }
                    }
                    .font(Font.hq(.footnote, weight: .medium))
                } else if let status {
                    Group {
                        if metaOnLine2, let contextMeta {
                            Text("\(Text(status.words).hqWeight(isNeedsInput ? .medium : .regular, in: desk ? DesktopRows.previewStyle : .footnote).foregroundStyle(status.color))\(Text(" · \(contextMeta)").foregroundStyle(Color.hqLabel3))")
                        } else {
                            Text(status.words)
                                .hqWeight(isNeedsInput ? .medium : .regular)
                                .foregroundStyle(status.color)
                        }
                    }
                    .font(Font.hq(desk ? DesktopRows.previewStyle : .footnote))
                    .lineLimit(large ? 3 : 1)
                    .truncationMode(.tail)
                    .padding(.bottom, dp(1))
                } else if fresh == .recent, let codingMeta = openClawCodingLine {
                    Text(codingMeta)
                        .font(Font.hqMono(.caption))
                        .foregroundStyle(Color.hqLabel3)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .padding(.bottom, dp(1))
                } else if fresh == .recent, let snoozedLine = openClawSnoozedLine {
                    Text(snoozedLine)
                        .font(Font.hq(desk ? DesktopRows.previewStyle : .footnote))
                        .foregroundStyle(Color.hqLabel3)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .padding(.bottom, dp(1))
                } else if fresh == .recent, session.openClawZone == "messages", let origin, ChatSource.isMessaging(origin) {
                    // [openclaw-from] A channel chat says where it lives, as the mockup's Messages rows do.
                    Text("via \(ChatSource.label(origin))")
                        .font(Font.hq(desk ? DesktopRows.previewStyle : SessionRowView.secondStyle))
                        .foregroundStyle(Color.hqLabel2)
                        .lineLimit(1)
                        .padding(.bottom, dp(2))
                } else if fresh == .recent, let fromLine = openClawFromText(resultOrPreview) {
                    fromLine
                        .font(Font.hq(desk ? DesktopRows.previewStyle : SessionRowView.secondStyle))
                        .lineLimit(large ? 3 : 1)
                        .truncationMode(.tail)
                        .padding(.bottom, dp(2))
                } else if fresh == .recent, let resultOrPreview {
                    if metaOnLine2, let contextMeta {
                        Text("\(Text(resultOrPreview).foregroundStyle(Color.hqLabel2))\(Text(" · \(contextMeta)").foregroundStyle(Color.hqLabel3))")
                            .font(Font.hq(desk ? DesktopRows.previewStyle : .footnote))
                            .lineLimit(large ? 3 : 1)
                            .truncationMode(.tail)
                            .padding(.bottom, dp(1))
                    } else {
                        previewText(resultOrPreview)
                    }
                } else if fresh == .recent, !hasSubline, let contextMeta, !DeviceWord.isMac {
                    Text(contextMeta)
                        .font(Font.hq(.footnote))
                        .foregroundStyle(Color.hqLabel3)
                        .lineLimit(1)
                }
                if DeviceWord.isMac, session.openClawHelpers > 0 {
                    HStack(spacing: dp(4)) {
                        Image(systemName: "arrow.turn.down.right")
                            .font(Font.hqSystem(size: HQFont.scaled(10), weight: .semibold))
                            .foregroundStyle(Color.hqLabel3)
                        ProgressView()
                            .controlSize(.mini)
                            .scaleEffect(0.75)
                            .frame(width: dp(10), height: dp(10))
                        Text(session.openClawHelpers == 1 ? "1 helper working" : "\(session.openClawHelpers) helpers working")
                            .font(Font.hq(.caption, weight: .medium))
                            .foregroundStyle(Color.hqTintText)
                            .lineLimit(1)
                    }
                    .padding(.top, dp(2))
                }
            }
        }
        .padding(.vertical, DeviceWord.isMac && onProjectPage && !Density.compact ? dp(4) : 0)
        .padding(.top, grokNested ? nestedTopPad : fresh == .pinned ? (desk ? dp(4) : Self.macTight(8, 4, mac: 6)) : (desk ? dp(6) : Self.macTight(10, 6, mac: 6)))
        .padding(.bottom, grokNested ? nestedBottomPad : fresh == .pinned ? (desk ? dp(4) : Self.macTight(8, 4, mac: 6)) : (desk ? dp(6) : Self.macTight(10, 6, mac: 6)))
        .padding(.leading, grokNested ? ProjectCard.grokNestedAvatarLead : (ProjectCard.soft ? ProjectCard.gutter : dp(4)))
        .padding(.trailing, grokNested ? ProjectCard.pageTrailing : ProjectCard.gutter)
        .frame(maxWidth: .infinity, minHeight: grokNested ? dp(40) : fresh == .pinned ? (desk ? HQFont.scaled(DesktopRows.roomy ? 40 : 32) : Self.macTight(40, 32, mac: 36)) : (desk ? HQFont.scaled(DesktopRows.roomy ? 48 : 40) : Self.macTight(48, 36, mac: 40)),
               alignment: grokNested ? .topLeading : .leading)
        .background {
            if isNeedsInput && !grokNested {
                HStack(spacing: 0) {
                    Rectangle()
                        .fill(Color.hqOrange)
                        .frame(width: dp(2.5))   // scale-ok: crisp 2.5pt Needs You leading accent rail
                    // [refine 2026-12-08] Mac: the rail alone. The orange wash across the whole row is not drawn
                    // there (the rail and the orange status words already say the row needs you); the iPhone
                    // and iPad keep it.
                    if DeviceWord.isMac {
                        Spacer(minLength: 0)
                    } else {
                        LinearGradient(
                            colors: [Color.hqOrange.opacity(dark ? 0.12 : 0.08), Color.hqOrange.opacity(0)],
                            startPoint: .leading,
                            endPoint: .trailing
                        )
                    }
                }
                .accessibilityHidden(true)
            }
        }
        .background(alignment: .topLeading) {
            if grokNested {
                ProjectTreeBranch(x: ProjectCard.grokTreeX, targetY: nestedTopPad + line / 2, isLast: nestedLast)
            }
        }
        .background {
            if DeviceWord.isMac && grokNested && !ProjectCard.soft {
                ProjectNestedCardSlice(slice: nestedLast ? .bottom : .middle, hovered: over)
            }
        }
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityText)
        .accessibilityAddTraits(.isButton)
        .rowArc(showsArc && !(DeviceWord.isMac && (codingProject ? codingWorking && codingLine != nil : status != nil)))
        .opacity(busy ? 0.45 : 1)
    }

    /// 1-line outcome summary (`lastResult` preferred when available, falling back to cleaned `previewLine`).
    private var outcomeLine: String? {
        if let result = session.lastResult?.trimmingCharacters(in: .whitespacesAndNewlines), !result.isEmpty {
            let clean = RosterPreview.cleanPreviewText(result.split(whereSeparator: \.isNewline).joined(separator: " "))
            if !clean.isEmpty { return clean }
        }
        return previewLine
    }

    /// Row Detail › Preview under Group By Recent (`SessionsViewPrefs.recentPreview`): the last message, one line, under
    /// a Recent or card chat's title while its bot is not working or waiting on you. nil: Preview off, or nothing to show
    /// (a chat without a title of its own already shows its preview as the title).
    private var previewLine: String? {
        guard detail.contains(.preview), session.searchSnippet == nil,
              !session.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        // [lists] Mac pass round 6: read as words, as a bot row's preview is, not raw Markdown.
        let words = RosterPreview.cleanPreviewText(session.preview?.split(whereSeparator: \.isNewline).joined(separator: " "))
        return words.isEmpty ? nil : words
    }

    private func previewText(_ words: String) -> some View {
        Text(words)
            .font(Font.hq(desk ? DesktopRows.previewStyle : SessionRowView.secondStyle))
            .foregroundStyle(Color.hqLabel2)
            .lineLimit(large ? 3 : 1)
            .truncationMode(.tail)
            .padding(.bottom, dp(2))
    }

    /// Coding project rows always use the same quiet, one-line status, independent of Preview.
    @Environment(\.colorSchemeContrast) private var subtitleContrast
    private var codingLine: String? { CodingSessionSubtitle.line(session) }
    /// The subtitle names a live step: running, not waiting on you, nothing unsent.
    private var codingWorking: Bool {
        (session.isRunning || session.status == .working) && session.status != .needsInput && session.pending == nil
    }

    /// The coding line's quiet ink (the finished summary's, and the verdict's).
    private var quietInk: Color { Color.hqLabel2.opacity(subtitleContrast == .increased ? 1 : 0.78) }

    /// [pr-verdict] What the row says about its lead pull request (draft or open): nil off a coding project's page.
    private var codingVerdict: PRVerdict? { codingProject ? PRVerdict.of(session.pullRequest) : nil }

    @ViewBuilder private var codingSubtitle: some View {
        codingSubtitle(inlineRing: true)
    }

    @ViewBuilder private func codingSubtitle(inlineRing: Bool) -> some View {
        let ready = codingProject && CodingPipeline.isReadyToMerge(session)
        let failing = codingProject && CodingPipeline.hasFailingChecks(session)
        let displayLine: String? = {
            if ready, let pr = session.pullRequest {
                var parts: [String] = []
                if let branch = pr.branch ?? session.branch, !branch.isEmpty {
                    parts.append(Self.branchShown(branch))
                }
                if let checks = pr.checks, checks.passed > 0, checks.failed == 0, checks.running == 0 {
                    let total = checks.passed + checks.failed + checks.running
                    parts.append("\(checks.passed)/\(total) checks")
                }
                if !parts.isEmpty { return parts.joined(separator: " · ") }
            }
            return codingLine
        }()
        if let displayLine {
            let needsInput = session.status == .needsInput
            HStack(spacing: dp(6)) {
                if codingWorking && inlineRing {
                    StatusWorkingRing(size: dp(10.5), lineWidth: dp(1.5))
                }
                if let branchLead, !ready {
                    // [project-branch-rows] The branch first, cut in its middle when long, then the usual line.
                    let shown = Self.branchShown(branchLead)
                    let label = Text(shown + " · ")
                        .font(Font.hq(.footnote))
                        .foregroundStyle(Color.hqLabel2)
                        .lineLimit(1)
                        .layoutPriority(1)
                        .padding(.trailing, -dp(6))
                    #if targetEnvironment(macCatalyst)
                    if shown != branchLead { label.help(branchLead) } else { label }
                    #else
                    label
                    #endif
                }
                Text(displayLine)
                    .font(Font.hq(.footnote, weight: needsInput ? .medium : .regular))
                    .foregroundStyle(needsInput ? Color.hqOrange : codingWorking ? Color.hqTintText : quietInk)
                    .lineLimit(1)
                    .truncationMode(.tail)
                if !large {
                    if ready || failing, let size = session.pullRequest?.size {
                        Spacer(minLength: 6)
                        Text(verbatim: size.diffText)
                            .font(Font.hq(.caption).monospacedDigit())
                            .foregroundStyle(Color.hqLabel3)
                            .fixedSize()
                    } else if !ready, !failing, let verdict = codingVerdict {
                        Spacer(minLength: 6)
                        PRVerdictView(verdict: verdict, ink: quietInk)
                    }
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            // The platform mark precedes the title, not the title's text.
            .padding(.leading, origin == nil ? 0 : (desk ? dp(14) : dp(16)) + dp(6))
        }
    }

    /// Strict visual encoding grammar: Working uses neutral secondary ink (`Color.hqLabel2`) so blue stays strictly
    /// reserved for New/Unread and interactive actions, while Needs You shows the real prompt in amber (`Color.hqOrange`).
    private var workingInk: Color { Color.hqLabel2 }

    /// [project-cards] The second line a chat shows while waiting on you (real prompt in amber) or working (live step).
    private var cardStatus: (words: String, color: Color)? {
        if session.status == .needsInput {
            let detail = session.inputDetail?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            return (detail.isEmpty ? "Needs Your Input" : detail, Color.hqOrange)
        }
        if session.isRunning || session.status == .working {
            return (session.step.map(LiveSteps.line) ?? "Working…", workingInk)
        }
        return nil
    }

    /// [sessions-layout] One line: a small face centred in the face's column (so the title starts where every row's
    /// does), the title, then the figures and time.
    private var compactBody: some View {
        HStack(spacing: desk ? DesktopRows.gap : ProjectCard.columnGap) {
            HeadImage(raw: ownerHead, profile: session.profile, size: desk ? HQFont.scaled(DesktopRows.roomy ? 26 : 22) : ProjectCard.face, working: session.isRunning,
                      moods: session.isRunning)
                .overlay(alignment: .topTrailing) {
                    if session.unread || session.status == .needsInput {
                        Circle().fill(session.status == .needsInput ? Color.hqOrange : Color.hqTint)
                            .frame(width: dp(10), height: dp(10))
                            .background(Circle().fill(Color.hqPage).padding(-dp(2)))
                            .offset(x: dp(3), y: -3)
                    }
                }
                .frame(width: desk ? DesktopRows.face : ProjectCard.column)
            if codingProject {
                VStack(alignment: .leading, spacing: 1) {
                    compactTitleLine
                    codingSubtitle
                }
            } else {
                compactTitleLine
            }
        }
        .padding(.vertical, desk ? 4 : Density.ios(7, 4))
        .padding(.horizontal, ProjectCard.gutter)
        .frame(maxWidth: .infinity, minHeight: desk ? HQFont.scaled(DesktopRows.roomy ? 44 : 36) : Density.ios(44, 32), alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibilityText)
        .accessibilityAddTraits(.isButton)
        .rowArc(showsArc)
        .opacity(busy ? 0.45 : 1)
    }

    private var compactTitleLine: some View {
        SessionTitleLine(spacing: dp(8)) {
            HStack(alignment: .firstTextBaseline, spacing: dp(6)) {
                if let origin {
                    PlatformMark(source: origin, size: desk ? 14 : 16)
                        .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2 }
                }
                Text(displayTitle)
                    .font(desk ? deskTitleFont : titleFont)
                    .foregroundStyle(titleInk)
                    .lineLimit(1)
                if let color = session.color {
                    Circle().fill(Color(uiColor: SessionsOrganizer.uiColor(color)))
                        .frame(width: dp(9), height: dp(9))
                        .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 0.5 }
                        .accessibilityHidden(true)
                }
            }
            trailingText
        }
    }

    private var fullBody: some View {
        HStack(alignment: large ? .top : .center, spacing: 0) {
            HStack(alignment: large ? .top : .center, spacing: desk ? DesktopRows.gap : ProjectCard.columnGap) {
                face
                VStack(alignment: .leading, spacing: 1) {
                    // [sessions-m9] The figures and time take their own width; the title keeps at least 30% of the line.
                    SessionTitleLine(spacing: dp(8)) {
                        HStack(alignment: .firstTextBaseline, spacing: dp(6)) {
                            if let origin {
                                // The desktop's platform chip before the title (`session-row.tsx:518-529`).
                                PlatformMark(source: origin, size: desk ? 14 : 16)
                                    .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 2 }
                            }
                            Text(displayTitle)
                                .font(desk ? deskTitleFont : titleFont)
                                .foregroundStyle(titleInk)
                                .lineLimit(large ? 3 : titleLines)
                            if let color = session.color {
                                // More › Color: a tag after the title (the web's `.ui-ls-color`).
                                Circle().fill(Color(uiColor: SessionsOrganizer.uiColor(color)))
                                    .frame(width: dp(9), height: dp(9))
                                    .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 0.5 }
                                    .accessibilityHidden(true)
                            }
                        }
                        if !large || codingProject { trailingText }
                    }
                    if codingProject { codingSubtitle } else { secondLine }
                    if large && !codingProject { trailingText }
                }
            }
            .padding(.vertical, desk ? (fixedDeskHeight ? 0 : 9) : Density.ios(13, 7))
            .padding(.horizontal, ProjectCard.gutter)
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(Rectangle())
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(accessibilityText)
            .accessibilityAddTraits(.isButton)

        }
        .frame(minHeight: large ? 0 : desk ? DesktopRows.height : Density.ios(72, 50))
        .frame(height: desk && fixedDeskHeight ? DesktopRows.height : nil)
        .rowArc(showsArc)
        .opacity(busy ? 0.45 : 1)
    }

    /// The look's rows are 60 pt; a title allowed a second line lets the row grow to fit it.
    private var fixedDeskHeight: Bool { titleLines <= 1 && !codingProject }

    /// The working arc (V:store/session-dot-state.ts:75): running, not waiting on the person.
    /// [working-ring] The working state only: `rowArc`'s gate reads Working Ring, so the ring follows the switch live.
    private var showsArc: Bool { Self.showsArc(session, busy: busy, ring: true) }

    /// [working-ring] Owner 2026-11-15: with the ring off, a row that had only the ring to say its chat works says it
    /// with the working dots (the Bots row's badge) beside its time: Pinned's one-line rows (both groupings) have no
    /// second line, and a search result's second line is the match, not "Working…". The face is no help there: it is
    /// still in Low Power Mode and under Reduce Motion, a photo never moves, and Show › Bot Faces can hide it.
    private var showsWorkingDots: Bool {
        Self.showsWorkingDots(ringOn: ringOn, arc: showsArc, card: card != nil, fresh: fresh, compact: compact, large: large,
                              snippet: session.searchSnippet)
    }

    /// `arc`: the chat works and the ring would show (`showsArc`). The row's own words say it works on a card's or
    /// Recent's status line and on the full row's second line, unless that line is a search match.
    static func showsWorkingDots(ringOn: Bool, arc: Bool, card: Bool, fresh: Fresh?, compact: Bool, large: Bool,
                                 snippet: String?) -> Bool {
        guard !ringOn, arc else { return false }
        let linesSayWorking: Bool
        if card { linesSayWorking = true }
        else if let fresh { linesSayWorking = fresh == .recent }
        else if compact && !large { linesSayWorking = false }
        else { linesSayWorking = snippet?.isEmpty ?? true }
        return !linesSayWorking
    }

    /// The Bots row's working dots, on the time's line: no page-coloured halo (it is not over a face).
    private var workingDots: some View {
        WorkingBadge(height: desk ? HQFont.scaled(14) : Density.ios(17, 15))
            .environment(\.hqBadgeRing, Color.clear)
            .accessibilityIdentifier("session-row.working-dots")
    }

    /// [working-ring] Never while Settings › Appearance › Working Ring is off ("Working…" still says it).
    static func showsArc(_ session: SessionSummary, busy: Bool, ring: Bool = WorkingRing.isOn) -> Bool {
        ring && (session.isRunning || session.status == .working) && session.status != .needsInput && !busy
    }

    /// Quiet, surgical PR mark on coding rows: green `✓ #N` when ready, red `✕ #N · K failed` when CI fails,
    /// clean `SessionPRPill` otherwise, and silent on unmatched non-git chats so research rows stay clutter-free.
    @ViewBuilder private var prMark: some View {
        if codingProject, let pr = session.pullRequest, pr.drawsMark,
           !(pr.state == .unknown && pr.unknownReason == .unmatched) {
            let ready = CodingPipeline.isReadyToMerge(session)
            let failing = CodingPipeline.hasFailingChecks(session)
            let tags = pr.tags(limit: 1)
            let mark = HStack(spacing: dp(4)) {
                if ready {
                    Image(systemName: "checkmark.circle.fill")
                        .hqSymbolFont(DeviceWord.isMac ? MacGlyph.accessorySize : 12, weight: .semibold, cap: DeviceWord.isMac ? 24 : 20)
                        .foregroundStyle(Color.hqGreen)
                    if let number = tags.shown.first?.number ?? pr.number {
                        Text(verbatim: "#\(number)")
                            .font(Font.hq(.footnote, weight: .medium)).monospacedDigit()
                            .foregroundStyle(Color.hqLabel2)
                    }
                } else if failing {
                    let failedCount = max(1, pr.checks?.failed ?? 1)
                    Image(systemName: "xmark.circle.fill")
                        .hqSymbolFont(DeviceWord.isMac ? MacGlyph.accessorySize : 12, weight: .semibold, cap: DeviceWord.isMac ? 24 : 20)
                        .foregroundStyle(Color.hqRed)
                    let label = (tags.shown.first?.number ?? pr.number).map { "#\($0) · \(failedCount) failed" } ?? "\(failedCount) failed"
                    Text(verbatim: label)
                        .font(Font.hq(.footnote, weight: .medium)).monospacedDigit()
                        .foregroundStyle(Color.hqLabel2)
                } else if let tag = tags.shown.first {
                    SessionPRPill(tag: tag)
                }
                if tags.more > 0 {
                    Text(verbatim: "+\(tags.more)")
                        .font(Font.hq(.caption2, weight: .semibold)).monospacedDigit()
                        .foregroundStyle(Color.hqLabel3)
                }
            }
            .lineLimit(1).fixedSize()
            if let onPR {
                Button(action: onPR) { mark.contentShape(.interaction, AtLeastHitShape(side: 44)) }
                    .buttonStyle(.plain)
                    .help(pr.summary)
                    .accessibilityIdentifier("session-row.pr")
                    .accessibilityHidden(true)
            } else {
                mark
                    .help(pr.summary)
                    .accessibilityHidden(true)
            }
        }
    }

    /// The pin, the archive box and the muted bell: the Mac's accessory size (`.caption2` drew under 9 pt on its screen).
    private static var markFont: Font { DeviceWord.isMac ? MacGlyph.accessoryFont(weight: .regular) : Font.hq(.caption2) }

    @ViewBuilder private var trailingText: some View {
        if busy {
            ProgressView().controlSize(.small).accessibilityLabel("Deleting")
        } else {
            HStack(alignment: large ? .firstTextBaseline : .center, spacing: dp(4)) {
                prMark
                if showsWorkingDots { workingDots }   // [working-ring]
                // [sessions-layout] Pinned's own rows need no pin; [page-pinned-no-pin] nor a project page's Pinned pile.
                if !session.isMainChat,
                   Self.drawsPin(pinned: session.pinned || session.projectPinned, compact: compact, fresh: fresh, pinnedPile: pinnedPile) {
                    Image(systemName: "pin.fill")
                        .font(Self.markFont)
                        .foregroundStyle(Color.hqLabel3)
                        .accessibilityHidden(true)
                }
                if session.isSnoozed() {
                    Image(systemName: "moon.zzz.fill")
                        .font(Self.markFont)
                        .foregroundStyle(Color.hqLabel3)
                        .accessibilityHidden(true)
                }
                if session.archived {
                    // Show › Archived lists these with the rest: the mark tells them apart.
                    Image(systemName: "archivebox.fill")
                        .font(Self.markFont)
                        .foregroundStyle(Color.hqLabel3)
                        .accessibilityHidden(true)
                }
                if muted {
                    Image(systemName: "bell.slash.fill")         // UX study #248
                        .font(Self.markFont)
                        .foregroundStyle(Color.hqLabel3)
                        .accessibilityHidden(true)
                }
                // [sessions-m9] Row Detail's figures, then the time when Time is on; nothing when all are off.
                if let words = SessionRowWords.trailing(session, detail: detail, time: time) { trailingWords(words) }
                if let onMore {
                    SessionRowMoreButton(action: onMore)
                        .placeOnly(!showsHover)
                }
            }
        }
    }

    private var face: some View {
        // [moods] The bot's face acts out its turn on the row of the chat it runs in (not on every chat it has).
        HeadImage(raw: ownerHead, profile: session.profile, size: desk ? DesktopRows.face : Density.ios(40, 32), working: session.isRunning,
                  moods: session.isRunning)
            .overlay(alignment: .topTrailing) {
                if session.unread || session.status == .needsInput {
                    // 10 + 0.17 × 40 ≈ 17 pt, 3 pt outside the corner, ringed 2 pt in the page colour.
                    // [sessions-m9] Orange while the chat waits for the user (the web's needs-you badge).
                    Circle().fill(session.status == .needsInput ? Color.hqOrange : Color.hqTint)
                        .frame(width: desk ? dp(10) : dp(17), height: desk ? dp(10) : dp(17))
                        .background(Circle().fill(Color.hqPage).padding(-dp(2)))
                        .offset(x: dp(3), y: -3)
                }
            }
            .padding(.top, large ? dp(2) : 0)
    }

    /// The title in the Desktop Look. [mac-polish-1209] Mac: regular at rest, medium only when unread, waiting for input
    /// or the main chat (as `titleFont`), so the list isn't all bold and read and unread rows differ; the iPhone keeps semibold.
    private var deskTitleFont: Font {
        let style = DesktopRows.titleStyle
        guard DeviceWord.isMac else { return Font.hq(style, weight: .semibold) }
        if portalRow, rowSelected { return Font.hq(style, weight: .semibold) }   // [portal] the open row is 600
        if codingProject {
            let bucket = CodingPipeline.bucket(for: session)
            return (session.unread || session.status == .needsInput || bucket == .ready || bucket == .needsYou) ? Font.hq(style, weight: .medium) : Font.hq(style)
        }
        return (session.isMainChat || session.unread || session.status == .needsInput) ? Font.hq(style, weight: .medium) : Font.hq(style)
    }

    /// The title in the iOS look. [mac] Stress test 2026-10-28 #68: the scaled body, as the Bots row's name (the plain
    /// `.body` carries no UI Scale on the Mac, so names drew smaller than Bots'); bold only while unread, as before.
    private var titleFont: Font {
        // [density] Through the font factory on the iPhone too (it was the system body there), so UI Scale reaches it.
        // [type] Mac: callout, the row title of every Mac list (Jobs, Tasks, Artifacts, Files; the Desktop Look's own).
        let style: Font.TextStyle = Density.compact || DeviceWord.isMac ? .callout : .body
        if codingProject {
            let bucket = CodingPipeline.bucket(for: session)
            return (session.unread || session.status == .needsInput || bucket == .ready || bucket == .needsYou) ? Font.hq(style, weight: .medium) : Font.hq(style)
        }
        return (session.isMainChat || session.unread || session.status == .needsInput) ? Font.hq(style, weight: .medium) : Font.hq(style)
    }

    private func trailingWords(_ words: String) -> some View {
        Text(words)
            // [mac] Stress test 2026-10-28 #68: the iOS look's time at the Bots row's size (it was a size larger).
            // [card-gutters] A card's and Recent's one-line rows: a size under the title's line, so the time reads as its
            // detail (at the subheadline it stood nearly as large as the title beside it).
            .font(Font.hq(DeviceWord.isMac ? .footnote : desk ? .caption2 : card != nil || fresh != nil ? .footnote : .subheadline))   // [type] Mac: Jobs', Tasks' and Artifacts' time
            .monospacedDigit()
            // [portal] The timestamp matches the row's quiet detail ink so the title always leads.
            .foregroundStyle(portalRow ? portalDetailInk : DeviceWord.isMac ? Color.hqLabel3 : Color.hqLabel2)
            .lineLimit(large ? 3 : 1)                 // under the second line at the largest sizes: it wraps, never "$…"
            .truncationMode(.tail)
    }

    private var secondLine: some View {
        // [type] One grey for the second line (owner 2026-12-07, lessons from Grok Bot): the bot's name in the line's own
        // grey, a weight up so it is still found at a glance; in white it stood as loud as the title above it.
        // [portal] In Portal's Mac list, keep the second line at regular weight and quiet detail ink so the bot name
        // never visually outweighs the session title above it.
        let lineStyle = desk ? DesktopRows.previewStyle : SessionRowView.secondStyle
        let detailColor = portalRow ? portalDetailInk : Color.hqLabel2
        let owner = portalRow
            ? Text(ownerName).foregroundStyle(detailColor)
            : Text(ownerName).hqWeight(.medium, in: lineStyle).foregroundStyle(Color.hqLabel2)
        let rest: Text
        if let snippet = session.searchSnippet, !snippet.isEmpty {
            // Search: why the chat matched, the match in bold.
            rest = SessionSearch.parts(snippet).reduce(Text("")) { line, part in
                Text("\(line)\(Text(part.text).foregroundStyle(part.match ? Color.hqLabel : detailColor).hqWeight(part.match ? .semibold : .regular, in: lineStyle))")
            }
        } else if session.status == .needsInput {
            // [sessions-m9] The web's order: a live status, the pending line, then the detail (3x-sessions §9.2, §9.4).
            rest = Text("Needs Your Input").foregroundStyle(Color.hqOrange)
        } else if session.isRunning || session.status == .working {
            // [toolnow] The step it is on ("Reading package.json…"), else "Working…".
            rest = Text(session.step.map(LiveSteps.line) ?? "Working…").foregroundStyle(portalRow ? detailColor : workingInk)
        } else if let pending = session.pending {
            let prefix = Text(pending.prefix).hqWeight(.semibold, in: lineStyle).foregroundStyle(pending.failed ? Color.hqRed : Color.hqLabel)
            rest = Text("\(prefix) \(Text(pending.text).foregroundStyle(detailColor))")
        } else if let words = SessionRowWords.detailText(session, detail: detail) {
            rest = Text(words).foregroundStyle(detailColor)
        } else if session.isMainChat {
            return Text("No messages yet").foregroundStyle(portalRow ? portalDetailInk : Color.hqLabel3)
                .font(Font.hq(desk ? DesktopRows.previewStyle : SessionRowView.secondStyle))
                .lineLimit(1)
                .frame(maxWidth: .infinity, alignment: .leading)
        } else {
            return Text("\(owner)").font(Font.hq(desk ? DesktopRows.previewStyle : SessionRowView.secondStyle)).lineLimit(desk || ((DeviceWord.isMac || shortPreview) && !large) ? 1 : large ? 4 : 2).frame(maxWidth: .infinity, alignment: .leading)
        }
        // [mac] Stress test 2026-10-28: one line in both looks on the Mac (the iOS look wrapped to two or three).
        // [toolnow] A step's line stays one line too, so the row keeps its height as the steps change.
        let stepLine = session.step != nil && (session.isRunning || session.status == .working) && session.searchSnippet == nil
            && session.status != .needsInput
        if session.isMainChat {
            return rest
                .font(Font.hq(desk ? DesktopRows.previewStyle : SessionRowView.secondStyle))
                .lineLimit(desk || ((DeviceWord.isMac || stepLine || shortPreview) && !large) ? 1 : large ? 4 : 2)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        return Text("\(owner)\(Text(" · ").foregroundStyle(detailColor))\(rest)")
            .font(Font.hq(desk ? DesktopRows.previewStyle : SessionRowView.secondStyle))
            .lineLimit(desk || ((DeviceWord.isMac || stepLine || shortPreview) && !large) ? 1 : large ? 4 : 2)
            .frame(maxWidth: .infinity, alignment: .leading)
    }

    /// [sessions-m9] One stop, the web's order (`SessionRowWords.accessibilityLabel`).
    private var accessibilityText: String {
        if codingProject {
            // Match the visible line rather than announcing the regular list's preview/status a second time.
            var parts = [Self.title(session)]
            if let branchLead { parts.append("Branch " + branchLead) }   // [project-branch-rows]
            if let codingLine, !codingLine.isEmpty { parts.append(codingLine) }
            parts.append(ownerName)
            if detail.contains(.tokens), let tokens = SessionRowWords.compactTokens(session.tokens) { parts.append("\(tokens) tokens") }
            if detail.contains(.cost), let cost = SessionRowWords.cost(session.cost) { parts.append(cost) }
            if detail.contains(.time), !time.isEmpty { parts.append(time) }
            if session.unread { parts.append("Unread") }
            if session.pinned { parts.append("Pinned") } else if session.projectPinned { parts.append("Pinned in project") }
            if session.archived { parts.append("Archived") }
            if let pr = session.pullRequest, !pr.isPendingCheck { parts.append("Pull request: " + pr.summary) }
            if let verdict = codingVerdict { parts.append(verdict.spoken) }   // [pr-verdict]
            if muted { parts.append("Muted") }
            if let color = SessionColors.name(session.color), !color.isEmpty { parts.append("Color: " + color) }
            if busy { parts.append("Deleting") }
            if let origin { parts.append("From \(ChatSource.label(origin))") }
            return parts.joined(separator: ". ")
        }
        let label = SessionRowWords.accessibilityLabel(title: Self.title(session), session: session, ownerName: ownerName, detail: detail, time: time,
                                           snippet: session.searchSnippet.map(SessionSearch.plain), colorName: SessionColors.name(session.color),
                                           busy: busy, muted: muted, showPR: codingProject)
        return origin.map { "\(label). From \(ChatSource.label($0))" } ?? label
    }
}

/// [sessions-m9] The row's first line: the title (and its colour tag) leading, the figures and time trailing, first
/// baselines aligned. The trailing text takes its own width (the web's `.ui-ls-when` never shrinks) and the title what
/// is left, but the title always keeps a fifth of the line: past 80% the trailing text truncates at its tail, unless a
/// short title leaves it more. (The spec's 55% cut its own example, "1.2k · $0.34 · Yesterday", on a 402 pt phone, and
/// 70% still cut a pinned row's "303.7k · $5.64 · Yesterday" by two letters; only absurd figures reach 80%.)
private struct SessionTitleLine: Layout {
    var spacing: CGFloat = dp(8)
    static let trailingShare: CGFloat = 0.8

    private struct Fit {
        var sizes: [CGSize]
        var baselines: [CGFloat]
        var top: CGFloat
        var height: CGFloat
    }

    private func fit(_ width: CGFloat?, _ subviews: Subviews) -> Fit {
        guard let lead = subviews.first else { return Fit(sizes: [], baselines: [], top: 0, height: 0) }
        var proposals: [ProposedViewSize] = []
        if subviews.count > 1, let trail = subviews.last {
            let ideal = trail.sizeThatFits(.unspecified).width
            let spare = width.map { $0 - spacing - lead.sizeThatFits(.unspecified).width } ?? 0     // what a short title leaves
            let trailWidth = width.map { min(ideal, max(($0 * Self.trailingShare).rounded(.down), spare)) } ?? ideal
            let trailSize = trail.sizeThatFits(ProposedViewSize(width: trailWidth, height: nil))
            let leadWidth = width.map { max(0, $0 - spacing - trailSize.width) }
            proposals = [ProposedViewSize(width: leadWidth, height: nil), ProposedViewSize(width: trailWidth, height: nil)]
        } else {
            proposals = [ProposedViewSize(width: width, height: nil)]
        }
        let views = subviews.count > 1 ? [lead, subviews[subviews.count - 1]] : [lead]
        let dimensions = zip(views, proposals).map { $0.dimensions(in: $1) }
        let sizes = dimensions.map { CGSize(width: $0.width, height: $0.height) }
        let baselines = dimensions.map { $0[VerticalAlignment.firstTextBaseline] }
        let top = baselines.max() ?? 0
        let height = zip(sizes, baselines).map { top - $1 + $0.height }.max() ?? 0
        return Fit(sizes: sizes, baselines: baselines, top: top, height: height)
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let fit = fit(proposal.width, subviews)
        let natural = fit.sizes.map(\.width).reduce(0, +) + (fit.sizes.count > 1 ? spacing : 0)
        return CGSize(width: proposal.width ?? natural, height: fit.height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let fit = fit(bounds.width, subviews)
        guard let lead = subviews.first, !fit.sizes.isEmpty else { return }
        lead.place(at: CGPoint(x: bounds.minX, y: bounds.minY + fit.top - fit.baselines[0]), anchor: .topLeading,
                   proposal: ProposedViewSize(fit.sizes[0]))
        guard subviews.count > 1, fit.sizes.count > 1 else { return }
        subviews[subviews.count - 1].place(at: CGPoint(x: bounds.maxX - fit.sizes[1].width, y: bounds.minY + fit.top - fit.baselines[1]),
                                           anchor: .topLeading, proposal: ProposedViewSize(fit.sizes[1]))
    }
}

/// A titled group that folds (Pinned, a date, a status, a project): tapping the header closes it to the header alone.
struct SessionHeaderFold {
    var collapsed: Bool
    /// Every chat the group holds, and how many are unread (said while closed).
    var total: Int
    var unread: Int
    /// [sessions-collapse] What `total` counts: chats, or the closed "Projects" header's projects.
    var unit = "chat"
    /// [project-opens-page] A project's row that opens its page rather than unfolding (iPhone, iPad).
    var opensPage = false
    var toggle: () -> Void

    /// "12 chats, 3 new": a closed group's count. [sessions-ux] One word on the page for a reply not read yet: "new",
    /// as New for You and the New pill say (a closed heading said "unread" and a project's page "Ready").
    static func countWords(total: Int, unread: Int, unit: String = "chat") -> String {
        let chats = total == 1 ? "1 \(unit)" : "\(total) \(unit)s"
        return unread > 0 ? "\(chats), \(unread) new" : chats
    }
}

/// [sessions-layout] A project's header as its summary row. [project-cards] The top of its card: every bot its chats
/// belong to (newest first), how many chats it holds, its unread count, whether a bot works in it, its newest chat.
/// The row draws the name, unread, working and time on one line; the rest is VoiceOver's.
struct SessionProjectSummary {
    var bots: [ProjectBot]
    var total: Int
    /// Its unread chats (they are in New for You too): a tinted count on the right.
    var unread = 0
    var latestTitle: String?
    var time: String
    var collapsed: Bool
    /// A bot is at work in one of its chats: the closed card shows the working dots.
    var working = false
    /// Under a bot chip: every chat it holds under all bots ("3 of 12 chats").
    var whole: Int? = nil
    /// Home (the chats in no project): a house rather than a folder.
    var home = false
    /// The project above is open: this one stands a card's gap below its card.
    var afterCard = false
    /// Live chats are drawn nested directly beneath this collapsed project row (curved tree card on iOS).
    var hasNested = false
    /// The project immediately above has live nested chats inside a card: give this row subtle breathing room below it.
    var afterNested = false
    /// [project-look] The project's own emoji and colour, in place of the folder.
    var look = ProjectLook()
    /// Project key used for deterministic subtle default folder tints shared with `ProjectPageHeader`.
    var key: String = ""
    /// [openclaw-chats] One of an OpenClaw gateway's own groups ("Your groups"), not a project: the bare count beside
    /// its name ("Add-on 6"), and in the Native look a folder tile with no outline.
    var ownGroup = false
    /// Strict triage counts for Option 2A compact project rows.
    var needs = 0
    var busy = 0
    var ready = 0
    /// Live digest line for Option 2A.
    var digestSubtitle: String? = nil
    var digestBotName: String? = nil
    var digestState: SessionProjectState = .quiet
    var onQuickNewChat: (() -> Void)? = nil
    var onPickBotNewChat: (() -> Void)? = nil
    var pathSuffix: String?
    var inFavoritesSection = false
    var showPreview = true
    var verifiedEmpty = false

    var statusWords: String? {
        switch digestState {
        case .needsYou: needs > 1 ? "\(needs) need you" : "Needs you"
        case .ready: "\(max(1, ready)) new"
        case .working: busy > 1 ? "\(busy) working" : "Working"
        case .quiet: nil
        }
    }

    var preview: String? {
        if let pathSuffix { return pathSuffix }
        if home { return "Chats without a project" }
        if total == 0 { return verifiedEmpty ? "No chats yet" : "No recent chats" }
        guard showPreview else { return nil }
        let text = digestSubtitle?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return text.isEmpty ? latestTitle : text
    }

    /// "Otto, Herald, Hermes · 12 chats"; past three bots "5 bots · 23 chats"; under a chip "Otto · 3 of 12 chats".
    var whoWords: String {
        let chats: String
        if let whole, whole != total {
            chats = "\(total) of \(whole) chats"
        } else {
            chats = total == 1 ? "1 chat" : "\(total) chats"
        }
        guard !bots.isEmpty else { return total == 0 ? "No chats yet" : chats }
        let names = bots.count > 3 ? "\(bots.count) bots" : bots.map(\.name).joined(separator: ", ")
        return "\(names) · \(chats)"
    }
}

/// A date group's header: Subheadline semibold label-2, 20 pt in (`phone-tabs.css:84-86`), just over its rows with a
/// 20 pt break above it. [sessions-layout] A project's header is a row of its own (`summary`): folder, name, time.
struct SessionDateHeaderView: View {
    var title: String
    /// A project's header (Group By Project): its + starts a new chat in the project.
    var onNewChat: (() -> Void)? = nil
    /// [project-look] A project's header: Icon & Color… opens the visual look picker directly.
    var onLook: (() -> Void)? = nil
    /// [project-settings] A project's header: Project Settings… opens the project's settings sheet directly.
    var onSettings: (() -> Void)? = nil
    /// A project's header: a hold (a right click on the Mac) offers Rename Project…, and VoiceOver the same action.
    var onRename: (() -> Void)? = nil
    /// A saved project's header: the hold menu's Remove Saved Project… (after a confirmation).
    var onDelete: (() -> Void)? = nil
    /// The Other Apps page's platform sections: the platform's mark before its name.
    var source: String? = nil
    /// The list's titled groups: the header opens and closes its group (the desktop's divider toggle).
    var fold: SessionHeaderFold? = nil
    /// [manual-order] A project or bot group's place: Favorite, Move Up / Move Down and Reorder… in the hold menu.
    var order: SessionHeaderOrder? = nil
    /// [drag-to-project] A dragged chat is held over this project: the header lights up in the tint as where it goes.
    var dropTarget = false
    /// [sessions-layout] A project's header (Group By Project): drawn as a summary row rather than a caption.
    var summary: SessionProjectSummary? = nil
    /// [sessions-layout] New for You: how many chats it holds, in a tinted capsule after the title.
    var badge: Int? = nil
    /// [project-sections] A project page's section: its state's mark before the name (Needs You, Ready, Working; none
    /// for a quiet one) and how many chats it holds after it, open or closed.
    var mark: SessionProjectState? = nil
    var tally: Int? = nil
    /// [sessions-layout] The first project's header: "Projects" over its summary row (with Edit, Reorder Projects…),
    /// so the folded projects read as their own section under Pinned.
    var caption: String? = nil
    /// Total count of projects in the Projects section (rendered beside "Projects" as a quiet tabular-nums count).
    var captionCount: Int? = nil
    var onEditCaption: (() -> Void)? = nil
    var onCreateProject: (() -> Void)? = nil
    /// [sessions-collapse] A tap on "Projects" closes every project to one closed "Projects" header.
    var onFoldCaption: (() -> Void)? = nil
    /// The "See All N" action on the projects caption.
    var seeAll: SessionSeeAll? = nil
    /// [openclaw-chats] What the caption stands over: the projects, or an OpenClaw gateway's own groups ("Your groups":
    /// its count and fold arrow beside the name in both looks, and Edit opens the Session Groups sheet).
    var captionKind: CaptionKind = .projects
    enum CaptionKind { case projects, groups }
    /// [openclaw-chats] A quiet one-line fold (the job runs: a clock, "3 automation sessions", the newest run's time)
    /// in place of a caption.
    var quiet: SessionQuietLine? = nil
    /// [project-unfold] Which of the header this view draws. Under "Projects" the list draws the caption apart
    /// (SessionHeaderCell) and this view only keeps its place, so the row can move down the header while it stays.
    var part: Part = .whole
    enum Part { case whole, caption, belowCaption }
    /// The list's first group: under the bar, it needs no break above its caption.
    var first = false
    /// [project-unfold] A group opening or closing: what changes across its header (a caret, a count) moves on this.
    var motion: Animation? = nil
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.colorSchemeContrast) private var contrast
    private var large: Bool { typeSize.isAccessibilitySize }
    private var desk: Bool { Theme.isDesktop && !large }
    /// [mac] Feel list B (2026-11-13): a heading that folds its group brightens under the pointer, as the sidebar's
    /// section names do (it had no answer at all). The Mac only.
    @State private var over = false
    @State private var overCaption = false
    /// [projects-tidy] The pointer is over a project's row (pictures: `-HQDebugRowHover <its name>`, no pointer there).
    private var overRow: Bool {
        #if DEBUG
        if UserDefaults.standard.string(forKey: "HQDebugRowHover") == title { return true }
        #endif
        return over
    }
    private func ink(_ lit: Bool) -> Color { lit && DeviceWord.isMac ? .hqLabel : .hqLabel2 }
    /// A group's + (never a project's: [project-cards] New Chat is the foot of its card, and stays in its hold menu).
    private var showsNewChat: Bool { onNewChat != nil && summary == nil }
    /// [header-menus] A header with a hold menu shows a ⋯ with the same menu (owner 2026-11-03).
    private var hasMenu: Bool { ProjectHeaderMenu.offered(onLook: onLook, onSettings: onSettings, onRename: onRename, order: order) }
    /// [header-menus] A caption's ⋯ beside its + (a project's row has its own place for it, `HeaderMenuSpot`).
    private var showsCaptionMenu: Bool { hasMenu && summary == nil }

    var body: some View {
        if part == .caption, let caption {
            sectionCaption(caption)
        } else {
            VStack(alignment: .leading, spacing: 0) {
                if let caption, summary != nil {
                    // Drawn by the list over this place (see part): hidden here, the same size.
                    sectionCaption(caption).placeOnly(part == .belowCaption)
                }
                header
            }
        }
    }

    /// [project-unfold] How far down its header a project's row starts: opening or closing changes it (into the card, or
    /// the gap under one above), and the list moves the header's content by the change on its own spring, not SwiftUI's,
    /// so the row and the chats under it move as one. Under "Projects" the caption is drawn apart and stays.
    func with(part: Part) -> Self {
        var view = self
        view.part = part
        return view
    }

    static func rowShift(collapsed: Bool, afterCard: Bool, caption: Bool) -> CGFloat {
        topGap(collapsed: collapsed, afterCard: afterCard, caption: caption) + ProjectCardHeader.topPad(open: !collapsed)
    }

    private var header: some View {
        Group {
            if let summary {
                ProjectCardHeader(title: title, summary: summary, favorite: order?.favorite == true, folds: fold != nil,
                                  opensPage: fold?.opensPage == true, dropTarget: dropTarget, motion: motion, menuSpot: hasMenu,
                                  over: overRow)
            } else if let quiet {
                quietRow(quiet)
            } else {
                captionRow
            }
        }
            .frame(maxWidth: .infinity, minHeight: summary == nil ? Self.captionHeight : 0, alignment: .leading)
            // A caption's tap reaches up into the break above it (the row below has its own); taps only, so VoiceOver's
            // frame stays the caption's.
            .contentShape(.interaction, RaisedHitShape(above: summary == nil ? Self.hitAbove : 0))
            .onTapGesture { fold?.toggle() }
            .accessibilityElement(children: .combine)
            .accessibilityLabel(spokenLabel)
            .accessibilityValue(spokenValue)
            .accessibilityHint(fold.map { $0.opensPage ? "Opens the project." : $0.collapsed ? "Shows the chats in this group." : "Hides the chats in this group." } ?? "")
            .accessibilityAddTraits(fold == nil ? .isHeader : [.isHeader, .isButton])
            .accessibilityAction { fold?.toggle() }
            .accessibilityActions {
                if let onLook { Button("Icon & Color…", action: onLook) }
                if let onSettings { Button("Project Settings…", action: onSettings) }
                if let onRename { Button("Rename Project…", action: onRename) }
                if let onNewChat { Button("New Chat in \(title)", action: onNewChat) }
                if let order {
                    if let onFavorite = order.onFavorite {
                        Button(order.favorite ? "Remove from Favorites" : "Add to Favorites", action: onFavorite)
                    }
                    if let onArchive = order.onArchive {
                        Button(order.archived ? "Unarchive Project" : "Archive Project", action: onArchive)
                    }
                    if let up = order.onMoveUp { Button("Move Up", action: up) }
                    if let down = order.onMoveDown { Button("Move Down", action: down) }
                    Button(order.reorderTitle, action: order.onReorder)
                }
                if let onDelete { Button("Remove Saved Project…", action: onDelete) }
            }
            .modifier(ProjectHeaderMenu(onLook: onLook, onSettings: onSettings, onRename: onRename, onNewChat: onNewChat, onDelete: onDelete, order: order))
            .accessibilityIdentifier("sessions.header")        // [sessions-m9] UI tests read the groups in order
            // The row opens its page. Give the trailing action its own hit area and VoiceOver focus.
            .overlay(alignment: .trailing) {
                if fold?.opensPage == true, let summary, let start = summary.onQuickNewChat {
                    Button(action: start) {
                        Image(systemName: "plus")
                            .font(Font.hq(.callout, weight: .medium))
                            .foregroundStyle(overRow ? Color.hqTintText : Color.hqLabel2)
                            .frame(width: DeviceWord.isMac ? dp(28) : 44, height: DeviceWord.isMac ? dp(30) : 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .contextMenu {
                        Button(action: start) { Label("New Chat in \(title)", systemImage: "square.and.pencil") }
                        if let pick = summary.onPickBotNewChat {
                            Button(action: pick) { Label("New Chat With…", systemImage: "person.2") }
                        }
                    }
                    .help("New Chat in \(title)")
                    .accessibilityLabel("New Chat in \(title)")
                    .accessibilityValue(summary.pathSuffix ?? "")
                    .accessibilityIdentifier("sessions.project.quickNew.\(title)")
                    .padding(.trailing, ProjectCard.pageTrailing)
                }
            }
            // [header-menus] A project's ⋯ where its row kept a place for it, past the time: over the row, not in it, so
            // the row's tap still opens and closes the project and VoiceOver finds the ⋯ on its own.
            .overlayPreferenceValue(HeaderMenuSpot.self) { spot in
                if let spot, summary != nil {
                    GeometryReader { geometry in
                        let place = geometry[spot]
                        menuButton(height: ProjectCard.face + 2 * ProjectCard.rowPad, above: 0)
                            .position(x: place.midX, y: place.midY)
                    }
                    .animation(motion, value: summary?.collapsed)   // motion-ok: nil unless a fold's unfold runs
                }
            }
            // [projects-tidy] After the ⋯ laid over the row, so the pointer on it is still on the row.
            .onHover { over = $0 }
            .padding(.trailing, captionButtonsWidth)
            .overlay(alignment: .trailing) {
                HStack(spacing: 0) {
                    if let onNewChat, showsNewChat {
                        Button(action: onNewChat) {
                            Image(systemName: "plus")
                                .font(Font.hq(.subheadline, weight: .semibold))
                                .foregroundStyle(Color.hqLabel2)
                                .frame(width: dp(44), height: Self.captionHeight)
                                // The touch reaches up into the break above the caption, as the caption's does.
                                .contentShape(.interaction, RaisedHitShape(above: Self.hitAbove))
                        }
                        .buttonStyle(.plain)
                        .hqIconLabel("New Chat in \(title)")
                        .accessibilityIdentifier("sessions.header.newChat")
                    }
                    if showsCaptionMenu { menuButton(height: Self.captionHeight, above: Self.hitAbove) }
                }
            }
            .background {
                if dropTarget && summary == nil {
                    // 10 pt in from the list's edges at both ends, the full height of the header's row.
                    RoundedRectangle(cornerRadius: Theme.isDesktop ? DesktopRows.radius : 12, style: .continuous)
                        .fill(Color.hqTint.opacity(0.12))
                        .strokeBorder(Color.hqTint.opacity(0.56), lineWidth: dp(1.5))
                        .padding(.leading, -dp(10))
                        .padding(.trailing, -dp(6))
                        .accessibilityHidden(true)
                }
            }
            .animation(HQMotion.reduced ? nil : .snappy(duration: 0.2), value: dropTarget)
            // [project-cards] A card spans the list (its own insets) with a gap above and below it (none under "Projects");
            // closed projects, rows on the page, stand as close as Pinned's.
            // [soft-cards] On a card a group's name starts where the rows' column does, as "Projects" does.
            .padding(.leading, summary == nil ? Self.captionLead : 0)
            .padding(.trailing, summary == nil ? (quiet == nil ? ProjectCard.gutter - 4 : ProjectCard.pageTrailing) : 0)
            .padding(.top, quiet == nil ? topGap : Self.quietBreak)
    }

    /// [openclaw-chats] The room over the job runs' line: less than a caption's break, it is the list's foot.
    static var quietBreak: CGFloat { Density.compact ? 8 : 12 }

    /// [openclaw-chats] The job runs' one line: a clock on a small tile (outlined in the OpenClaw Look, a soft grey tile
    /// in Native), its words in the second ink, the fold arrow, and the newest run's time on the far right.
    private func quietRow(_ quiet: SessionQuietLine) -> some View {
        let side = ProjectCard.face
        let radius: CGFloat = desk ? dp(6) : dp(8)
        // [openclaw-chats] Its words start where the Recent rows' titles above it do (the tile keeps the face column).
        let gap = ProjectCard.fresh ? max(dp(4), SessionRowView.freshTitleLead - Self.captionLead - ProjectCard.column) : ProjectCard.columnGap
        return HStack(spacing: gap) {
            Image(systemName: quiet.symbol)
                .font(Font.hqSystem(size: side * 0.5, weight: .medium))
                .foregroundStyle(Color.hqLabel2)
                .frame(width: side, height: side)
                .background(RoundedRectangle(cornerRadius: radius, style: .continuous).fill(Color(uiColor: ProjectCard.boxOnPage)))
                .overlay {
                    if Theme.isDesktop {
                        RoundedRectangle(cornerRadius: radius, style: .continuous).strokeBorder(Color.hqStroke, lineWidth: HQShape.hairline)
                    }
                }
                .frame(width: ProjectCard.column, alignment: .leading)
                .accessibilityHidden(true)
            Text(title)
                .font(Font.hq(desk || DeviceWord.isMac ? .footnote : .subheadline))
                .foregroundStyle(ink(over && fold != nil))
                .lineLimit(1)
                .layoutPriority(1)
            caret(fold?.collapsed ?? true)
            Spacer(minLength: dp(8))
            if !quiet.time.isEmpty {
                Text(quiet.time)
                    .font(Font.hq(desk ? .caption2 : DeviceWord.isMac ? .caption : .footnote))
                    .foregroundStyle(Color.hqLabel3)
                    .monospacedDigit()
                    .lineLimit(1)
                    .fixedSize()
            }
        }
        .padding(.vertical, ProjectCard.rowPad)
        .animation(motion, value: fold?.collapsed)   // motion-ok: nil unless a fold's unfold runs (reload skips it under Reduce Motion)
        .geometryGroup()
    }

    /// [header-menus] Room kept at a caption's end for its + and ⋯ (each 44 pt; the first reaches 8 pt over the caption).
    private var captionButtonsWidth: CGFloat {
        let buttons = (showsNewChat ? 1 : 0) + (showsCaptionMenu ? 1 : 0)
        return buttons == 0 ? 0 : CGFloat(buttons) * 44 - 8
    }

    /// [header-menus] The header's ⋯: its hold menu's items, as the hold menu lists them.
    private func menuButton(height: CGFloat, above: CGFloat) -> some View {
        HeaderMoreButton(label: "Actions for \(title)", identifier: "sessions.header.menu", glyph: desk ? 13 : 15,
                         cap: desk ? 18 : 22, height: height, above: above) {
            ProjectHeaderMenuItems(onLook: onLook, onSettings: onSettings, onRename: onRename, onNewChat: onNewChat, onDelete: onDelete, order: order)
        }
    }

    private var topGap: CGFloat {
        guard let summary else { return Self.breakAbove(first: first) }
        if !Theme.isDesktop && summary.collapsed {
            if caption != nil { return summary.hasNested ? dp(4) : dp(2) }
            if summary.afterNested || summary.hasNested { return dp(6) }
        }
        return Self.topGap(collapsed: summary.collapsed, afterCard: summary.afterCard, caption: caption != nil)
    }

    private static func topGap(collapsed: Bool, afterCard: Bool, caption: Bool) -> CGFloat {
        if caption { return collapsed ? 0 : ProjectCard.cardTop }
        return !collapsed || afterCard ? ProjectCard.gap : ProjectCard.rowGap
    }

    /// A caption's line: its text with 2 pt over and under, so it sits just above its own rows (owner, 2026-11-01:
    /// "grouped together tightly … your eyes to fall in the right place"). It was 36 pt, centred: the caption stood as
    /// far from its rows as from the group above it.
    static let captionHeight: CGFloat = MacIdiom.pt(24)
    /// [mac-pane] The Mac's captions a size under the rows' titles (footnote), as a Mac sidebar's headings are; the
    /// iPhone's stay at the subheadline.
    static var captionStyle: Font.TextStyle { DeviceWord.isMac ? .footnote : .subheadline }
    /// Where a caption's words start. [soft-cards] Owner 2026-11-13 (a screenshot of Sessions on build 974): "Projects"
    /// stood 10 pt further in than "Pinned" and "Recent". On a card all three start where the rows' column does.
    static var captionLead: CGFloat { ProjectCard.lead }
    /// The break above a caption, between one group's last row and the next group: wide, so each caption reads as its
    /// own rows' (the list's first, under the bar, needs less).
    /// [soft-cards] On a card every caption is its card's first line: the same room over each, sized so the words stand
    /// as far under the card's top as the last row's over its foot.
    static func breakAbove(first: Bool) -> CGFloat {
        if ProjectCard.soft { return (Density.compact ? 7 : 10) + BackdropCards.grownWithText(12) }
        return first ? 10 : Density.compact ? 12 : 20   // [density]
    }
    /// How far a caption's touch reaches up into that break. [ui-sizing 2026-11-09] All of it: with the caption, 44 pt in
    /// Standard (it was 36, under iOS's 44 for its +, ⋯, Edit and See All); Compact's break is 12.
    static var hitAbove: CGFloat { Density.compact ? 12 : 20 }

    /// Every other group's header: its caption, a favorite's star, the fold caret and (folded) its count.
    private var captionRow: some View {
        HStack(spacing: dp(8)) {
            if let source { PlatformMark(source: source, size: Theme.isDesktop ? 16 : 20) }
            // [sessions-ux] A project page's section mark sits on the rows' edge, ahead of its name, as a row's own
            // "Working…" spinner does. [working-header-inset 2026-11-17] It hung 15 pt into the margin, which left the
            // Working ring about 5 pt from the screen's edge on the iPhone.
            if let mark {
                ProjectStateMark(state: mark).frame(width: dp(12))
            } else if title == "Needs You" {
                StatusDiamond(size: dp(6.5), color: Color.hqOrange).frame(width: dp(12))
            } else if title == "Working" {
                StatusWorkingRing(size: dp(10.5), lineWidth: dp(1.5), neutral: true).frame(width: dp(12))
            }
            // [desktoplook2] In the look no font on the Text: one set there beats the label's (UX study #196).
            // Text.font(nil) is still a font of the Text's own (the body font), so the look's branch sets none at all.
            let titleInk: Color = dropTarget ? Color.hqTint : (title == "Needs You" ? Color.hqOrange : ink(over && fold != nil))
            Group {
                if Theme.isDesktop { Text(title) } else { Text(title).font(Font.hq(Self.captionStyle, weight: .medium)) }
            }
            .foregroundStyle(titleInk)
            .hqDesktopLabel(color: titleInk)   // [desktoplook2] EARLIER TODAY, as the desktop's group label
            .layoutPriority(1)
            if let badge, badge > 0 { countBadge(badge) }   // [sessions-layout] New for You's count
            if let tally {
                Text("\(tally)")
                    // [openclaw-chats] Beside the OpenClaw Look's small capitals (a Hermes gateway's look keeps its size).
                    .font(Font.hq(desk && Theme.shared.state.side == .openClaw ? .caption : DeviceWord.isMac ? .footnote : .subheadline))
                    .foregroundStyle(Color.hqHeadCount(contrast, phone: .hqLabel3))   // [Mac AAA 2026-11-16] one count ink (L17)
                    .monospacedDigit()
                    .accessibilityIdentifier("sessions.header.tally")
            }
            star
            // [sessions-collapse] The caret straight after the name, as "Projects ⌄", ahead of a See All.
            if let fold {
                caret(fold.collapsed)
                // [sessions-ux] New for You's badge already counts it (closed it read "New for You 5 › 5 · 5 unread").
                if fold.collapsed, tally == nil, badge == nil {
                    Text(fold.unread > 0 ? "\(fold.total) · \(fold.unread) new" : "\(fold.total)")
                        .font(Font.hq(.subheadline))
                        .foregroundStyle(Color.hqHeadCount(contrast, phone: .hqLabel3))
                        .monospacedDigit()
                        .lineLimit(1)
                }
            }
            if let seeAll {
                Spacer(minLength: 8)
                seeAllButton(seeAll)
            }
        }
        // [project-unfold] A caption's fold changes nothing up or down: its caret and closed count move on this.
        .animation(motion, value: fold?.collapsed)   // motion-ok: nil unless a fold's unfold runs (reload skips it under Reduce Motion)
        .geometryGroup()   // [project-unfold] its move down is the list's: only what changes inside it animates
    }

    /// [sessions-layout] A count in a tinted capsule: New for You's, a project's unread.
    private func countBadge(_ count: Int) -> some View {
        Text(BadgeMath.badge(count))
            .font(Font.hq(.caption, weight: .semibold))
            .monospacedDigit()
            .foregroundStyle(Color.hqOnTintFill)
            .padding(.horizontal, dp(8))
            .frame(minWidth: dp(20), minHeight: dp(20))
            .background(Capsule().fill(Color.hqTintFill))
            .accessibilityHidden(true)
    }

    /// "Projects", as the other groups' captions are drawn, and Edit on the right (Reorder Projects…).
    private func sectionCaption(_ caption: String) -> some View {
        let grokCaption = !Theme.isDesktop && captionCount != nil
        // [openclaw-chats] "Your groups 3 ⌄": the count and the fold arrow beside the name, in both looks.
        let ownGroups = captionKind == .groups
        let things = ownGroups ? "groups" : "projects"
        return HStack(spacing: dp(8)) {
            // [sessions-collapse] The name, its caret and the room after it close every project (as a group's caption
            // closes its group); See All and Edit keep their own taps.
            HStack(spacing: dp(6)) {
                Group {
                    if Theme.isDesktop { Text(caption) }
                    else { Text(caption).font(Font.hq(Self.captionStyle, weight: .medium)) }
                }
                .foregroundStyle(ink(overCaption && onFoldCaption != nil))
                .hqDesktopLabel(color: ink(overCaption && onFoldCaption != nil))
                if grokCaption || ownGroups, let captionCount, captionCount > 0 {
                    Text("\(captionCount)")
                        .font(Font.hq(desk ? .caption : .footnote))
                        .foregroundStyle(Color.hqLabel3)
                        .monospacedDigit()
                        .accessibilityHidden(true)
                }
                if onFoldCaption != nil, ownGroups || !(grokCaption && (captionCount ?? 0) > 0) {
                    Image(systemName: "chevron.down")
                        .font(Font.hq(.caption, weight: .semibold))
                        .foregroundStyle(Color.hqLabel3)
                }
                Spacer(minLength: 8)
            }
            .frame(minHeight: Self.captionHeight)
            .contentShape(.interaction, RaisedHitShape(above: onFoldCaption == nil ? 0 : Self.hitAbove))
            .onHover { overCaption = $0 }
            .onTapGesture { onFoldCaption?() }
            .accessibilityElement(children: .combine)
            .accessibilityLabel(caption)
            .accessibilityValue(onFoldCaption == nil ? "" : "Expanded")
            .accessibilityHint(onFoldCaption == nil ? "" : "Hides the \(things).")
            .accessibilityAddTraits(onFoldCaption == nil ? .isHeader : [.isHeader, .isButton])
            .accessibilityAction { onFoldCaption?() }
            .accessibilityIdentifier(caption == "Other Projects" ? "sessions.projects.other" : "sessions.\(things).caption")
            if let seeAll { seeAllButton(seeAll) }
            if let onCreateProject {
                Button(action: onCreateProject) {
                    Label("New Project", systemImage: "folder.badge.plus")
                        .labelStyle(.iconOnly)
                        .font(Font.hq(.body, weight: .medium))
                        .imageScale(large ? .small : .medium)
                        .frame(minWidth: dp(44), minHeight: Self.captionHeight)
                        .contentShape(.interaction, RaisedHitShape(above: Self.hitAbove))
                }
                .buttonStyle(.plain)
                .foregroundStyle(Color.hqTintText)
                .help("New Project")
                .accessibilityIdentifier("sessions.projects.create")
                .padding(.trailing, large && onEditCaption != nil ? dp(8) : 0)
            }
            if let onEditCaption {
                Button("Edit", action: onEditCaption)
                    .font(Font.hq(desk ? DesktopRows.previewStyle : SessionRowView.secondStyle))
                    .foregroundStyle(Color.hqTintText)
                    .buttonStyle(.plain)
                    .frame(minWidth: dp(44), minHeight: Self.captionHeight, alignment: .trailing)
                    .contentShape(.interaction, RaisedHitShape(above: Self.hitAbove))
                    .accessibilityLabel(ownGroups ? "Edit Groups" : "Reorder Projects")
                    .accessibilityIdentifier("sessions.\(things).edit")
            }
        }
        .frame(minHeight: Self.captionHeight)
        // [soft-cards] On a card the name starts where the rows' column does, as "Pinned" and "Recent" do.
        .padding(.leading, Self.captionLead)
        .padding(.trailing, ProjectCard.pageTrailing)
        .padding(.top, Self.breakAbove(first: first))
    }

    /// [sessions-fresh] "See All 24 ⌄", or "Show Less ⌃" once every one is drawn: in the tint, as iOS's own See All
    /// (owner: in the caption's grey it did not read as a button). The chevron says which way the list goes.
    private func seeAllButton(_ seeAll: SessionSeeAll) -> some View {
        Button(action: seeAll.toggle) {
            HStack(spacing: dp(4)) {
                Text(seeAll.expanded ? "Show Less" : "See All \(seeAll.total)")
                Image(systemName: seeAll.expanded ? "chevron.up" : "chevron.down")
                    .font(DeviceWord.isMac ? MacGlyph.closeFont(weight: .semibold) : Font.hq(.caption2, weight: .semibold))
                    .imageScale(DeviceWord.isMac ? .medium : .small)
            }
            .font(Font.hq(desk ? .footnote : .subheadline, weight: .medium))
            .foregroundStyle(Color.hqTint)
            .monospacedDigit()
            .frame(minWidth: dp(44), minHeight: Self.captionHeight, alignment: .trailing)
            .contentShape(.interaction, RaisedHitShape(above: Self.hitAbove))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(seeAll.expanded ? "Show Less" : "See All \(seeAll.total) \(seeAll.kind)")
        .accessibilityIdentifier("sessions.seeAll.\(seeAll.kind.lowercased())")
    }

    @ViewBuilder private var star: some View {
        if order?.favorite == true {
            // [manual-order] A favorite project, kept on top: a small star after its name.
            Image(systemName: "star.fill")
                .font(DeviceWord.isMac ? MacGlyph.closeFont(weight: .semibold) : Font.hq(.caption2, weight: .semibold))
                .foregroundStyle(Color.hqLabel3)
                .accessibilityHidden(true)
        }
    }

    /// The desktop's caret after the caption: down while open, right while closed.
    @ViewBuilder private func caret(_ collapsed: Bool) -> some View {
        if fold != nil {
            Image(systemName: "chevron.down")
                .font(Font.hq(.caption, weight: .semibold))
                .foregroundStyle(Color.hqLabel3)
                .rotationEffect(.degrees(collapsed ? -90 : 0))
        }
    }

    /// What VoiceOver says first: the name (a folded group's count after it, as before). A project's row and New for
    /// You keep their name alone here and say their figures in the value.
    private var spokenLabel: String {
        if summary != nil || badge != nil { return spokenTitle }
        return fold.map { fold in fold.collapsed ? "\(spokenTitle), \(SessionHeaderFold.countWords(total: fold.total, unread: fold.unread, unit: fold.unit))" : spokenTitle } ?? spokenTitle
    }

    /// Then: Collapsed or Expanded, and [sessions-layout] a project's count, newest chat and time, or New for You's count.
    private var spokenValue: String {
        var parts = fold.map { $0.opensPage ? [] : [$0.collapsed ? "Collapsed" : "Expanded"] } ?? []
        // [project-sections] An open section says its count here (a closed one's is in its name, as every group's).
        if let tally, fold?.collapsed != true { parts.append(tally == 1 ? "1 chat" : "\(tally) chats") }
        if let summary {
            if fold?.opensPage == true {
                if order?.favorite == true { parts.append("Favorite") }
                if let status = summary.statusWords { parts.append(status) }
                if let preview = summary.preview { parts.append(preview) }
                if !summary.time.isEmpty { parts.append(summary.time) }
                return parts.joined(separator: ", ")
            }
            // [project-cards] Who is in it and how many, then unread, a bot at work, the newest chat.
            parts.append(summary.whoWords)
            if summary.unread > 0 { parts.append("\(summary.unread) new") }
            if summary.working { parts.append("a bot is working") }
            if summary.collapsed, let latest = summary.latestTitle, !latest.isEmpty { parts.append("newest: \(latest)") }
            if !summary.time.isEmpty { parts.append(summary.time) }
        } else if let badge, badge > 0 {
            parts.append(SessionHeaderFold.countWords(total: badge, unread: 0))
        }
        return parts.joined(separator: ", ")
    }
}

/// [openclaw-chats] A quiet fold's line (the job runs): its glyph and the newest one's time.
struct SessionQuietLine {
    var symbol: String
    var time: String
}

/// [openclaw-chats] "Manage sessions": the Mac list's last row on an OpenClaw gateway, the way into the sessions table
/// (keys, kinds, status and tokens). A rule over it, the table's glyph, its name and an arrow.
struct SessionsManageRow: View {
    var column = ProjectCard.column
    @Environment(\.dynamicTypeSize) private var typeSize
    private var desk: Bool { Theme.isDesktop && !typeSize.isAccessibilitySize }

    var body: some View {
        HStack(spacing: ProjectCard.columnGap) {
            Image(systemName: "tablecells")
                .font(Font.hq(desk ? .caption : .footnote, weight: .medium))
                .foregroundStyle(Color.hqLabel2)
                .frame(width: ProjectCard.column, alignment: .leading)
                .accessibilityHidden(true)
            Text(SessionFilterMenuModel.manageSessionsRowTitle)
                .font(Font.hq(.footnote))
                .foregroundStyle(Color.hqLabel2)
                .lineLimit(1)
            Spacer(minLength: dp(8))
            Image(systemName: "chevron.right")
                .font(Font.hq(.caption2, weight: .semibold))
                .foregroundStyle(Color.hqLabel3)
                .accessibilityHidden(true)
        }
        .padding(.vertical, dp(10))
        .padding(.leading, ProjectCard.lead)
        .padding(.trailing, ProjectCard.pageTrailing)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .top) {
            Rectangle().fill(Color(uiColor: HQPalette.separator)).frame(height: HQShape.hairline)
                .padding(.horizontal, ProjectCard.gutter)
                .accessibilityHidden(true)
        }
        .padding(.top, dp(8))
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityLabel(SessionFilterMenuModel.manageSessionsRowTitle)
        .accessibilityHint(SessionFilterMenuModel.manageSessionsSubtitle)
        .accessibilityAddTraits(.isButton)
    }
}

/// [sessions-fresh] A caption's See All: how many there are, whether all are drawn, and the tap.
struct SessionSeeAll {
    var total: Int
    var expanded: Bool
    /// What it lists, for VoiceOver and the UI tests ("Pinned", "Projects").
    var kind: String
    var toggle: () -> Void
}

/// A touch area reaching `above` over the view's top and no further down: a caption's tap takes the break above it,
/// never the top of the row below (a separate cell).
/// [coding-pr-review] A touch at least `side` across each way, centred on what is drawn (a small mark's 44 pt).
nonisolated struct AtLeastHitShape: Shape {
    var side: CGFloat
    func path(in rect: CGRect) -> Path {
        let width = max(rect.width + dp(8), side), height = max(rect.height, side)
        return Path(CGRect(x: rect.midX - width / 2, y: rect.midY - height / 2, width: width, height: height))
    }
}

nonisolated struct RaisedHitShape: Shape {
    var above: CGFloat
    func path(in rect: CGRect) -> Path {
        Path(CGRect(x: rect.minX, y: rect.minY - above, width: rect.width, height: rect.height + above))
    }
}

/// [manual-order] A project or bot group's place in the list, for its header's hold menu and VoiceOver.
struct SessionHeaderOrder {
    /// A favorite project (its header shows a star). Bots have no favorites (pin a bot on the Bots tab).
    var favorite = false
    var onFavorite: (() -> Void)?
    var onMoveUp: (() -> Void)?
    var onMoveDown: (() -> Void)?
    /// [project-pills] Archive Project / Unarchive Project (project pills only).
    var archived = false
    var onArchive: (() -> Void)?
    /// "Reorder Projects…" or "Reorder Bots…".
    var reorderTitle: String
    var onReorder: () -> Void
}

extension SessionDateHeaderView {
    /// VoiceOver says a favorite's star.
    fileprivate var spokenTitle: String { order?.favorite == true ? "\(title), Favorite" : title }
}

/// A project header's hold menu: Rename Project…, New Chat; Add to Favorites, Move Up, Move Down, Reorder Projects…;
/// then Remove Saved Project… (red). Home's and a bot's (Group By Bot) hold only the order rows. Other headers get no menu
/// (not even an empty one).
private struct ProjectHeaderMenu: ViewModifier {
    var onLook: (() -> Void)?
    var onSettings: (() -> Void)?
    var onRename: (() -> Void)?
    var onNewChat: (() -> Void)?
    var onDelete: (() -> Void)?
    var order: SessionHeaderOrder?

    /// [header-menus] Which headers have the menu (and so the ⋯).
    static func offered(onLook: (() -> Void)?, onSettings: (() -> Void)?, onRename: (() -> Void)?, order: SessionHeaderOrder?) -> Bool {
        onLook != nil || onSettings != nil || onRename != nil || order != nil
    }

    func body(content: Content) -> some View {
        if Self.offered(onLook: onLook, onSettings: onSettings, onRename: onRename, order: order) {
            content.contextMenu {
                ProjectHeaderMenuItems(onLook: onLook, onSettings: onSettings, onRename: onRename, onNewChat: onNewChat, onDelete: onDelete, order: order)
            }
        } else {
            content
        }
    }
}

/// [header-menus] The hold menu's items, for the hold and for the header's ⋯ alike.
private struct ProjectHeaderMenuItems: View {
    var onLook: (() -> Void)?
    var onSettings: (() -> Void)?
    var onRename: (() -> Void)?
    var onNewChat: (() -> Void)?
    var onDelete: (() -> Void)?
    var order: SessionHeaderOrder?

    var body: some View {
        if let onLook {
            Button(action: onLook) { Label("Icon & Color…", systemImage: "paintbrush") }
                .accessibilityIdentifier("sessions.header.look")
        }
        if let onSettings {
            Button(action: onSettings) { Label("Project Settings…", systemImage: "gearshape") }
                .accessibilityIdentifier("sessions.header.settings")
        }
        if let onRename {
            Button(action: onRename) { Label("Rename Project…", systemImage: "pencil") }
                .accessibilityIdentifier("sessions.header.rename")
        }
        if let onNewChat {
            Button(action: onNewChat) { Label("New Chat", systemImage: "square.and.pencil") }
        }
        if let order {
            Section {
                if let onFavorite = order.onFavorite {
                    Button(action: onFavorite) {
                        Label(order.favorite ? "Remove from Favorites" : "Add to Favorites",
                              systemImage: order.favorite ? "star.slash" : "star")
                    }
                    .accessibilityIdentifier("sessions.header.favorite")
                }
                if let onArchive = order.onArchive {
                    Button(action: onArchive) {
                        Label(order.archived ? "Unarchive Project" : "Archive Project",
                              systemImage: order.archived ? "tray.and.arrow.up" : "archivebox")
                    }
                    .accessibilityIdentifier("sessions.header.archive")
                }
                Button(action: order.onMoveUp ?? {}) { Label("Move Up", systemImage: "arrow.up") }
                    .disabled(order.onMoveUp == nil)
                    .accessibilityIdentifier("sessions.header.moveUp")
                Button(action: order.onMoveDown ?? {}) { Label("Move Down", systemImage: "arrow.down") }
                    .disabled(order.onMoveDown == nil)
                    .accessibilityIdentifier("sessions.header.moveDown")
                Button(action: order.onReorder) { Label(order.reorderTitle, systemImage: "line.3.horizontal") }
                    .accessibilityIdentifier("sessions.header.reorder")
            }
        }
        if let onDelete {
            Divider()
            Button(role: .destructive, action: onDelete) { Label("Remove Saved Project…", systemImage: "folder.badge.minus") }
        }
    }
}

/// [header-menus] Where a project's row keeps room for its ⋯ (past the time), read by its header to set the ⋯ there.
struct HeaderMenuSpot: PreferenceKey {
    static var defaultValue: Anchor<CGRect>? { nil }
    static func reduce(value: inout Anchor<CGRect>?, nextValue: () -> Anchor<CGRect>?) { value = value ?? nextValue() }
}

/// Under a capped project: "Show 12 More" opens it in place; "Show Less" closes it to its newest chats again.
struct SessionShowMoreRow: View {
    var column = ProjectCard.column   // [card-gutters] drawn again when the column changes
    var more: Int
    var body: some View {
        HStack(spacing: ProjectCard.columnGap) {
            // In the title's column (20 + 40 + 12), as the desktop's ellipsis lead lines up with its rows.
            Image(systemName: more > 0 ? "ellipsis" : "chevron.up")
                .font(Font.hq(.subheadline, weight: .semibold))
                .foregroundStyle(Color.hqLabel3)
                .frame(width: ProjectCard.column)   // [ui-sizing] the chat rows' column, Compact's too (was 40)
            Text(more > 0 ? "Show \(more) more" : "Show less")
                .font(Font.hq(.subheadline, weight: .medium))
                .foregroundStyle(Color.hqTintText)
            Spacer(minLength: 0)
        }
        .padding(.leading, ProjectCard.gutter)
        .padding(.trailing, ProjectCard.gutter)
        .frame(minHeight: dp(44))
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityLabel(SessionRowWords.showMoreLabel(more))
        .accessibilityAddTraits(.isButton)
    }
}

private extension View {
    /// Kept in the layout but not drawn, touched or read, when `hide`.
    @ViewBuilder func placeOnly(_ hide: Bool) -> some View {
        if hide { hidden().accessibilityHidden(true) } else { self }
    }
}

#if targetEnvironment(macCatalyst)
/// [Mac full pass 2026-11-14] A list row's mark on the Mac (Sessions, Jobs, Kanban, Tasks), with the keyboard's focus
/// drawn the list's way. After ↓ (or Tab) UIKit drew its own square blue ring round the focused row, running past the
/// pane's edge, beside the rounded mark of the selected row. The ring is off; a focused row that isn't the selected one
/// gets the same rounded box inset in its row, in the grey a press and an unfocused selection use.
@MainActor enum MacListFocus {
    static func background(_ cell: UIView, _ state: UICellConfigurationState) -> UIBackgroundConfiguration {
        if cell.focusEffect != nil { cell.focusEffect = nil }
        var state = state
        if state.isFocused, !state.isSelected { state.isHighlighted = true }
        return MacSelection.listRow(state)
    }
}
#endif

private struct SessionRowMoreButton: View {
    var action: () -> Void
    @State private var over = false

    var body: some View {
        Button(action: action) {
            Image(systemName: "ellipsis")
                .font(Font.hq(.subheadline))
                .foregroundStyle(over ? Color.hqLabel : Color.hqLabel2)
                .frame(width: HQFont.scaled(24), height: HQFont.scaled(20))
                .background(over ? Color.hqFill3 : Color.clear, in: RoundedRectangle(cornerRadius: dp(6)))
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .onHover { over = $0 }
        .onDisappear { over = false }
        .help("More Actions")
        .accessibilityIdentifier("session-row.hover.more")
    }
}

/// [pr-pill] A pull request as its state's mark and "#44" in the state's colour, with no capsule (owner 2026-11-21)
/// on a soft wash of it (owner 2026-11-20, option C). Shared by the rows and the project guide.
struct SessionPRPill: View {
    let tag: SessionPRStatus.Tag
    var body: some View {
        let tint = Color(uiColor: SessionPRGlyph.color(tag.state))
        HStack(spacing: dp(4)) {
            Image(uiImage: SessionPRGlyph.image(tag.state)).renderingMode(.template)
                .resizable().scaledToFit()
                .frame(width: HQFont.scaled(12), height: HQFont.scaled(12))
            // Owner 2026-11-21: "If it can't match a number to the PR it should not write out the status" — the
            // icon alone says the state; only a real number is written.
            if let number = tag.number {
                Text(verbatim: "#\(number)")
                    .font(Font.hq(.caption2, weight: .semibold)).monospacedDigit()
            }
        }
        // Owner 2026-11-21: no capsule around it ("doesn't seem like it fits") — the mark and words in the state's color.
        .foregroundStyle(tint)
        .lineLimit(1).fixedSize()
    }
}
