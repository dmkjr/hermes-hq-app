import SwiftUI
import UIKit

/// The mark at the start of an OpenClaw row that isn't one bot's own chat: a folded section, a channel, a next run.
struct ClawTile: View {
    var symbol: String
    var size: CGFloat = SessionListMetrics.face

    var body: some View {
        RoundedRectangle(cornerRadius: size * 0.28, style: .continuous)
            .fill(Color(uiColor: ProjectCard.boxOnPage))
            .overlay {
                Image(systemName: symbol)
                    .font(Font.hqSystem(size: size * 0.44, weight: .medium))
                    .foregroundStyle(Color.hqLabel2)
            }
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }

    /// A folded section's symbol, by its group.
    static func symbol(_ groupId: String) -> String? {
        switch groupId {
        case SessionListPipeline.openClawSessionsId: "bubble.left.and.bubble.right"
        case SessionListPipeline.openClawMessagesId: "paperplane"
        case SessionListPipeline.openClawGroupsId: "person.2"
        case SessionListPipeline.openClawCodingId: "chevron.left.forwardslash.chevron.right"
        case SessionListPipeline.openClawSnoozedId: "moon.zzz"
        case SessionListPipeline.openClawAutomationsId: "clock"
        default: groupId.hasPrefix(SessionListPipeline.openClawRepoPrefix) ? "folder" : nil
        }
    }
}

/// A gateway with one bot opens on that bot's Main chat, so it gets the room to say what was said last.
struct ClawMainCard: View {
    let session: SessionSummary
    let owner: String
    let head: JSONValue?
    let title: String
    let time: String
    let state: (String, Color)?
    let preview: String
    @Environment(\.dynamicTypeSize) private var typeSize
    private var large: Bool { typeSize.isAccessibilitySize }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: dp(20), style: .continuous)
        HStack(alignment: .top, spacing: 12) {
            if !large {
                HeadImage(raw: head, profile: session.profile, size: Density.ios(46, 38), working: session.isRunning, moods: session.isRunning)
            }
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(title).font(.hq(.body, weight: .semibold)).foregroundStyle(Color.hqLabel).lineLimit(large ? 2 : 1)
                    if session.unread {
                        Circle().fill(Color.hqTint).frame(width: 8, height: 8).alignmentGuide(.firstTextBaseline) { $0[.bottom] }
                    }
                    Spacer(minLength: 4)
                    if !large { Text(time).font(.hq(.caption)).foregroundStyle(Color.hqLabel2).fixedSize() }
                }
                if let state { Text(state.0).font(.hq(.footnote, weight: .medium)).foregroundStyle(state.1) }
                Text(preview.isEmpty ? String(format: hqText("Say hello to %@."), owner) : preview)
                    .font(.hq(.subheadline)).foregroundStyle(Color.hqLabel2)
                    .lineLimit(Density.compact ? 2 : 3).multilineTextAlignment(.leading)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, 14).padding(.vertical, 14)
        .background { shape.fill(Color(uiColor: ProjectCard.boxOnPage)) }
        .overlay { if let edge = ProjectCard.edge { shape.strokeBorder(Color(uiColor: edge), lineWidth: 1) } }
        .contentShape(shape)
        .padding(.horizontal, ProjectCard.gutter).padding(.vertical, 6)
    }
}

/// What a short OpenClaw list has under it: the next automations, and places to go from here.
@MainActor @Observable final class ClawSessionsFootModel {
    typealias Job = OpenClawOverview.Model.Job
    enum Place: String, CaseIterable, Identifiable {
        case chat, channels, automate, skills, memory
        var id: String { rawValue }
        var symbol: String {
            switch self {
            case .chat: "plus.bubble"
            case .channels: "paperplane"
            case .automate: "alarm"
            case .skills: "sparkles"
            case .memory: "brain"
            }
        }
        var title: String {
            switch self {
            case .chat: hqText("New side chat")
            case .channels: hqText("Connect messages")
            case .automate: hqText("Automate a task")
            case .skills: hqText("Skills")
            case .memory: hqText("Memory")
            }
        }
        var note: String {
            switch self {
            case .chat: hqText("Give a topic its own place")
            case .channels: hqText("Telegram, WhatsApp, Slack")
            case .automate: hqText("Run it on a schedule")
            case .skills: hqText("Teach it something new")
            case .memory: hqText("See what it remembers")
            }
        }
        /// Skills and channels are read from the gateway, so a gateway without them doesn't offer them.
        var method: String? {
            switch self {
            case .chat: "sessions.create"
            case .channels: "channels.status"
            case .automate: "cron.list"
            case .skills: "skills.status"
            case .memory: "doctor.memory.status"
            }
        }
    }

    private(set) var jobs: [Job] = []
    private(set) var loaded = false
    @ObservationIgnored private var readAt = Date.distantPast
    @ObservationIgnored private var owner: ObjectIdentifier?
    @ObservationIgnored private var task: Task<Void, Never>?
    /// The list is asked for the foot's new height.
    @ObservationIgnored var changed: () -> Void = {}

    /// One read a minute at most, however often the list is drawn.
    func refresh(_ client: any GatewayClient, now: Date = Date()) {
        let id = ObjectIdentifier(client)
        if id != owner {
            task?.cancel(); task = nil
            owner = id; readAt = .distantPast; jobs = []; loaded = false
        }
        jobs.removeAll { $0.at <= now }
        guard task == nil, now.timeIntervalSince(readAt) > 60 else { return }
        readAt = now
        task = Task { [weak self] in
            let rows = try? await client.openClawCronJobs(timeout: .seconds(20), includeDisabled: false, limit: 50, maxPages: 2)
            guard let self, !Task.isCancelled else { return }
            task = nil
            loaded = true
            guard let rows else { return }
            let next = Array(OpenClawOverview.Model.next(rows, now: Date()).prefix(3))
            guard next.map(\.id) != jobs.map(\.id) || next.map(\.at) != jobs.map(\.at) else { return }
            jobs = next
            changed()
        }
    }

    /// A list long enough to fill the page has no use for a foot of places.
    nonisolated static func isShort(rows: Int, folded: Int) -> Bool { rows + folded <= 6 }

    static func places(handshake: OpenClawHandshakeInfo, canChat: Bool, hasMessages: Bool, hasJobs: Bool) -> [Place] {
        let offered = Place.allCases.filter { place in
            switch place {
            case .chat where !canChat: return false
            case .channels where hasMessages: return false
            case .automate where hasJobs: return false
            default: return place.method.map(handshake.supportsMethod) ?? true
            }
        }
        // Pairs, so the last card never stands alone.
        return Array(offered.prefix(offered.count >= 4 ? 4 : 2))
    }
}

struct ClawSessionsFoot: View {
    let model: ClawSessionsFootModel
    let places: [ClawSessionsFootModel.Place]
    let onJobs: () -> Void
    let onPlace: (ClawSessionsFootModel.Place) -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    private func caption(_ words: String) -> some View {
        Text(words).font(.hq(.subheadline, weight: .medium)).foregroundStyle(Color.hqLabel2)
            .padding(.leading, ProjectCard.lead).accessibilityAddTraits(.isHeader)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if !model.jobs.isEmpty {
                caption(hqText("Coming up")).padding(.top, 20).padding(.bottom, 4)
                TimelineView(.everyMinute) { context in
                    VStack(spacing: 0) {
                        ForEach(model.jobs) { job in
                            Button(action: onJobs) {
                                HStack(spacing: 10) {
                                    ClawTile(symbol: "alarm")
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(job.name).font(.hq(SessionListMetrics.title, weight: .medium)).foregroundStyle(Color.hqLabel)
                                        Text(JobWords.relativeDateTime(job.at, now: context.date))
                                            .font(.hq(SessionListMetrics.detail)).foregroundStyle(Color.hqLabel2)
                                    }
                                    .lineLimit(1)
                                    Spacer(minLength: 0)
                                }
                                .frame(minHeight: max(44, Density.ios(54, 46)))
                                .padding(.horizontal, 20)
                                .contentShape(Rectangle())
                            }
                            .accessibilityElement(children: .combine)
                            .accessibilityAddTraits(.isButton)
                            .accessibilityIdentifier("sessions.next.\(job.id)")
                        }
                    }
                }
            }
            if !places.isEmpty {
                let wide = typeSize.isAccessibilitySize ? 1 : 2
                caption(hqText("Start something")).padding(.top, 20).padding(.bottom, 8)
                VStack(spacing: 10) {
                    ForEach(Array(stride(from: 0, to: places.count, by: wide)), id: \.self) { first in
                        HStack(spacing: 10) {   // one height across a row
                            ForEach(places[first..<min(first + wide, places.count)]) { place in
                                Button { onPlace(place) } label: { card(place) }
                                    .accessibilityElement(children: .combine)
                                    .accessibilityAddTraits(.isButton)
                                    .accessibilityIdentifier("sessions.place.\(place.rawValue)")
                            }
                        }
                        .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .padding(.horizontal, ProjectCard.gutter)
            }
        }
        .buttonStyle(ClawPress())
        .padding(.bottom, 16)
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func card(_ place: ClawSessionsFootModel.Place) -> some View {
        let shape = RoundedRectangle(cornerRadius: dp(16), style: .continuous)
        return VStack(alignment: .leading, spacing: 3) {
            Image(systemName: place.symbol)
                .font(.hq(.body, weight: .medium)).foregroundStyle(Color.hqTintText)
                .frame(height: 24).padding(.bottom, 5).accessibilityHidden(true)
            Text(place.title).font(.hq(.subheadline, weight: .medium)).foregroundStyle(Color.hqLabel)
            Text(place.note).font(.hq(.caption)).foregroundStyle(Color.hqLabel2)
        }
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .padding(13)
        .background { shape.fill(Color(uiColor: ProjectCard.boxOnPage)) }
        .overlay { if let edge = ProjectCard.edge { shape.strokeBorder(Color(uiColor: edge), lineWidth: 1) } }
        .contentShape(shape)
    }
}

private struct ClawPress: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label.opacity(configuration.isPressed ? 0.55 : 1) }
}
