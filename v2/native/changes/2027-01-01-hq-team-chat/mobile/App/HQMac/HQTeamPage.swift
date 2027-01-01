import SwiftUI
import UIKit

/// A team is attached to the open HQ chat. Drafts and decisions stay in its normal composer and approval card.
nonisolated struct HQChatTeam: Sendable {
    static func supports(_ chat: String) -> Bool {
        !chat.isEmpty && !chat.contains(":cron:") && !chat.contains(":channel:")
    }

    struct Member: Identifiable, Sendable {
        let id: String
        let name: String
        let model: String
        let available: Bool
        var handle: String { id == "team" ? "@bot:team" : "@" + id }

        init?(_ row: JSONValue) {
            guard let id = row["id"]?.nonEmptyString, let name = row["name"]?.nonEmptyString else { return nil }
            self.id = id
            self.name = name
            model = row["model"]?.string ?? ""
            available = row["available"]?.bool == true
        }
    }

    struct Assignment: Identifiable, Sendable {
        let id: String
        let owner: String
        let goal: String
        let status: String
        let result: String?
        var live: Bool { status == "review" || status == "working" }
        var state: String {
            switch status {
            case "review": hqText("Needs approval")
            case "working": hqText("Working…")
            case "stopped": hqText("Stopped")
            case "done": hqText("Done")
            case "declined": hqText("Denied")
            default: hqText("Failed")
            }
        }

        init?(_ row: JSONValue) {
            guard let id = row["id"]?.nonEmptyString, let bot = row["bot"]?.nonEmptyString,
                  let name = row["name"]?.nonEmptyString, let goal = row["goal"]?.nonEmptyString,
                  let status = row["status"]?.nonEmptyString else { return nil }
            self.id = id
            self.goal = goal
            self.status = status
            owner = name + " · @" + (bot == "team" ? "bot:team" : bot)
            result = row["result"]?.nonEmptyString
        }
    }

    let revision: String
    let lead: String
    let editable: Bool
    let members: [String]
    let bots: [Member]
    let tasks: [Assignment]
    var recipients: [Member] { bots.filter { members.contains($0.id) && $0.available } }

    init?(_ row: JSONValue) {
        guard let revision = row["revision"]?.nonEmptyString, let lead = row["lead"]?.nonEmptyString,
              let members = row["members"]?.array, let bots = row["bots"]?.array,
              let tasks = row["tasks"]?.array else { return nil }
        self.revision = revision
        self.lead = lead
        self.members = members.compactMap(\.string)
        self.bots = bots.compactMap(Member.init)
        self.tasks = tasks.compactMap(Assignment.init)
        editable = row["editable"]?.bool == true
    }

    func change(_ id: String, on: Bool) -> [String: JSONValue] {
        let next = on ? members + [id] : members.filter { $0 != id }
        return ["revision": .string(revision), "members": .array(next.map { .string($0) })]
    }

    static func draft(_ to: String, goal: String?, current: String) -> String? {
        guard goal == nil || current.isEmpty else { return nil }
        return to + " " + (goal ?? current)
    }
}

@MainActor struct HQTeamPage: View {
    let client: OpenClawGatewayClient
    let chat: String
    let draft: (String, String?) -> Bool
    let close: () -> Void
    @State private var team: HQChatTeam?
    @State private var problem: String?
    @State private var saving = false
    @State private var stopping: HQChatTeam.Assignment?
    @State private var request = 0

    static func action(_ screen: ChatViewController?, offline: Bool) -> UIAction? {
        guard let screen, let live = screen.session as? LiveChatSession, live.account.isHQ,
              let client = live.client as? OpenClawGatewayClient, let chat = live.storedSessionId,
              HQChatTeam.supports(chat), client.hqCan("hq.team.get") else { return nil }
        return UIAction(title: hqText("Team chat"), image: UIImage(systemName: "person.3"),
                        attributes: offline ? .disabled : []) { [weak screen, weak live] _ in
            guard let screen, let live, live.storedSessionId == chat else { return }
            let navigation = UINavigationController()
            let page = HQTeamPage(client: client, chat: chat, draft: { [weak screen, weak live] to, goal in
                guard let screen, let live, live.storedSessionId == chat, (screen.session as? LiveChatSession) === live,
                      let text = HQChatTeam.draft(to, goal: goal, current: screen.composer.text) else { return false }
                screen.composer.text = text
                return true
            }, close: { [weak navigation] in navigation?.dismiss(animated: true) })
            navigation.viewControllers = [UIHostingController(rootView: HQScaledRoot(page))]
            SheetStyle.apply(navigation, from: screen, detents: [.medium(), .large()])
            navigation.sheetPresentationController?.hqGlassPage()
            (MenusSheet.top(screen) ?? screen).present(navigation, animated: true)
        }
    }

    private func prepare(_ to: String, _ goal: String? = nil) {
        if draft(to, goal) { close() }
        else { problem = hqText("Finish your draft before reassigning a task.") }
    }

    private func load(_ method: String = "hq.team.get", _ fields: [String: JSONValue] = [:]) async {
        guard !saving else { return }
        request += 1
        let current = request
        saving = method != "hq.team.get"
        defer { if request == current { saving = false } }
        var params = fields
        params["sessionKey"] = .string(chat)
        do {
            let value = try await client.openClawRequest(method, params: .object(params))
            guard request == current else { return }
            guard let next = HQChatTeam(value) else { problem = HQMacWords.didNot; return }
            team = next
            problem = nil
        } catch {
            if request == current && !Task.isCancelled { problem = HQMacWords.reason(error) }
        }
    }

    var body: some View {
        List {
            if let problem {
                Section {
                    Text(problem)
                    Button(hqText("Try again")) { Task { await load() } }
                }
            }
            if let team {
                Section {
                    ForEach(team.bots) { bot in member(bot, team) }
                } header: { Text(hqText("Team members")) } footer: {
                    Text(hqText(team.bots.count == 1 ? "Create another Bot to start a team."
                                : "Changing members stops current assignments and starts a new shared history. Past reports stay here."))
                }
                if !team.recipients.isEmpty && team.editable {
                    Section {
                        Button(hqText("Ask the team")) { prepare("@team") }
                        ForEach(team.recipients) { bot in Button(bot.handle) { prepare(bot.handle) } }
                    }
                    .disabled(saving)
                }
                if !team.tasks.isEmpty {
                    Section(hqText("Recent assignments")) {
                        ForEach(team.tasks) { task in assignment(task, team) }
                    }
                }
            } else if problem == nil { ProgressView() }
        }
        .hqGroupedPage()
        .navigationTitle(hqText("Team chat"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .confirmationAction) { Button(hqText("Done"), action: close) } }
        .refreshable { await load() }
        .task {
            await load()
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(3)) } catch { return }
                if problem == nil { await load() }
            }
        }
        .confirmationDialog(hqText("Stop assignment"), isPresented: Binding(
            get: { stopping != nil }, set: { if !$0 { stopping = nil } }), presenting: stopping) { task in
            Button(hqText("Stop assignment"), role: .destructive) {
                Task { await load("hq.team.stop", ["id": .string(task.id)]) }
            }
            Button(hqText("Cancel"), role: .cancel) {}
        } message: { task in Text(task.owner + "\n" + task.goal) }
    }

    @ViewBuilder private func member(_ bot: HQChatTeam.Member, _ team: HQChatTeam) -> some View {
        let on = team.members.contains(bot.id)
        let label = VStack(alignment: .leading) {
            Text(bot.name + " · " + bot.handle)
            Text(bot.available ? bot.model : hqText("Unavailable")).font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2)
        }
        if bot.id == team.lead {
            VStack(alignment: .leading, spacing: 6) {
                Text(hqText("Choose up to four specialists for this chat. Start a message with @team or a Bot’s handle. You review each task and any earlier reports before sharing."))
                    .font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2)
                label
                Text(hqText("Lead Bot")).font(Font.hq(.footnote))
            }
        } else {
            Toggle(isOn: Binding(get: { on }, set: { enabled in
                Task { await load("hq.team.set", team.change(bot.id, on: enabled)) }
            })) { label }
            .disabled(saving || !team.editable || !client.hqCan("hq.team.set") || (!on && (!bot.available || team.members.count >= 4)))
            .accessibilityIdentifier("hq-team.member." + bot.id)
        }
    }

    private func assignment(_ task: HQChatTeam.Assignment, _ team: HQChatTeam) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(task.owner + " · " + task.state).font(Font.hq(.headline))
            Text(task.goal)
            if let result = task.result {
                Text(task.status == "done" ? result : hqText(result)).textSelection(.enabled)
            }
            if task.live && client.hqCan("hq.team.stop") {
                Button(hqText("Stop"), role: .destructive) { stopping = task }
            } else if !task.live && team.editable && !team.recipients.isEmpty {
                Menu(hqText("Retry or reassign")) {
                    ForEach(team.recipients) { bot in
                        Button(bot.name + " · " + bot.handle) { prepare(bot.handle, task.goal) }
                    }
                }
            }
        }
        .disabled(saving)
    }
}
