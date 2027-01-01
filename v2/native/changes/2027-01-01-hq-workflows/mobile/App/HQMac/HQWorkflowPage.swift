import SwiftUI
import UIKit

private typealias Flow = HQWorkflows
private let triggers = ["manual", "schedule", "webhook", "slack", "telegram", "whatsapp", "discord"]
private let labels = [
    "manual": "Run manually", "schedule": "Schedule", "webhook": "Webhook", "slack": "Slack",
    "telegram": "Telegram", "whatsapp": "WhatsApp", "discord": "Discord", "queued": "Queued",
    "running": "Running", "approval": "Needs approval", "sending": "Sending", "failed": "Failed",
    "done": "Completed", "declined": "Declined", "skipped": "Skipped", "stopped": "Stopped", "approved": "Approved"
]
private func words(_ id: String) -> String { hqText(labels[id] ?? id) }
private func stepName(_ i: Int) -> String { HQMacWords.fill("Step %@", String(i + 1)) }
private func dateText(_ at: Double) -> String { Date(timeIntervalSince1970: at / 1000).formatted() }

@MainActor enum HQWorkflowPage {
    static func button(_ screen: JobsViewController) -> UIButton {
        var config = UIButton.Configuration.plain()
        config.title = hqText("Workflows")
        config.titleLineBreakMode = .byTruncatingTail
        config.baseForegroundColor = HQPalette.label
        let button = UIButton(configuration: config, primaryAction: UIAction { [weak screen] _ in
            guard let screen, let mac = screen.store.workflowMac else { return }
            let view = WorkflowList(mac: mac, readOnly: screen.store.readOnlyGateway) { [weak screen] session in
                guard let screen, screen.store.workflowMac?.client === mac.client else { return }
                screen.dismiss(animated: true) { [weak screen] in
                    MorePages.openChat(session, on: screen?.navigationController)
                }
            }
            let sheet = UIHostingController(rootView: HQScaledRoot(view))
            sheet.sheetPresentationController?.detents = [.large()]
            sheet.sheetPresentationController?.hqGlassPage()
            screen.present(sheet, animated: true)
        })
        button.accessibilityIdentifier = "jobs.workflows"
        button.isHidden = screen.store.workflowMac == nil
        button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
        return button
    }
}

private struct WorkflowList: View {
    let mac: HQMacBots
    let readOnly: Bool
    let open: (SessionSummary) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var index: Flow.Index?
    @State private var detail: Flow.Detail?
    @State private var editor: Flow.Edit?
    @State private var busy = false
    @State private var error = ""
    @State private var confirm: Review?
    @State private var ticket = UUID()

    private struct Review: Identifiable {
        var id = UUID()
        var title: String
        var warning: String
        var params: [String: JSONValue]
    }
    private var writable: Bool { !readOnly && mac.changes("hq.workflows.change") }
    private var bots: [Flow.Bot] { index?.bots ?? [] }
    private func bot(_ id: String) -> String { bots.first { $0.id == id }?.name ?? id }
    private func status(_ item: Flow.Item) -> String {
        [hqText(item.enabled ? "Active" : "Paused"), item.waiting > 0 ? words("approval") : item.status.map(words),
         item.next.map(dateText)].compactMap { $0 }.joined(separator: " · ")
    }

    var body: some View {
        NavigationStack {
            List {
                if !error.isEmpty {
                    Text(error).foregroundStyle(.red)
                    Button(hqText("Try again")) { Task { await load(detail?.item, run: detail?.run?.id) } }
                }
                if let detail { selected(detail) }
                else if let index {
                    if index.items.isEmpty { Text(hqText("Choose New workflow to connect steps across Bots.")) }
                    ForEach(index.items) { item in
                        Button { Task { await load(item) } } label: {
                            VStack(alignment: .leading) {
                                Text(item.name)
                                Text(bot(item.agentId) + " · " + status(item)).foregroundStyle(Color.hqLabel2).font(Font.hq(.footnote))
                            }
                        }
                    }
                    if writable, let owner = bots.first(where: { !$0.locked })?.id {
                        Button(hqText("New workflow")) {
                            editor = Flow.Edit(owner: owner, draft: Flow.Draft(steps: [Flow.Step(botId: owner)]))
                        }
                        Section(hqText("Start from a template")) {
                            Button(hqText("Slack reply with Notion")) {
                                editor = Flow.Edit(owner: owner, draft: .init(name: hqText("Slack reply with Notion"), trigger: "slack", steps: [
                                    .init(botId: owner, prompt: hqText("Look up the request in Notion. Summarize relevant facts with page links. Flag gaps."), approval: true, notion: true),
                                    .init(botId: owner, prompt: hqText("Draft a concise reply using only those facts. Include the relevant links."))
                                ], delivery: "reply"))
                            }
                            Button(hqText("Weekday briefing")) {
                                editor = Flow.Edit(owner: owner, draft: .init(name: hqText("Weekday briefing"), trigger: "schedule", steps: [
                                    .init(botId: owner, prompt: hqText("Summarize my open tasks, upcoming deadlines and decisions needed today."))
                                ]))
                            }
                        }
                    }
                } else if error.isEmpty { ProgressView() }
            }
            .hqGroupedPage()
            .navigationTitle(detail?.item.name ?? hqText("Workflows"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if detail != nil {
                    ToolbarItem(placement: .cancellationAction) {
                        Button(hqText("Back")) { ticket = UUID(); detail = nil; Task { await load() } }
                    }
                }
                ToolbarItem(placement: .confirmationAction) { Button(hqText("Done")) { dismiss() } }
            }
            .disabled(busy)
            .refreshable { await load(detail?.item, run: detail?.run?.id) }
        }
        .task {
            await load()
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(5)) } catch { return }
                if !busy, editor == nil, confirm == nil, error.isEmpty {
                    await load(detail?.item, run: detail?.run?.id)
                }
            }
        }
        .alert(item: $confirm) { review in
            Alert(title: Text(review.title), message: Text(review.warning),
                  primaryButton: .default(Text(review.title)) { submit(review.params) }, secondaryButton: .cancel())
        }
        .sheet(item: $editor) { edit in
            WorkflowForm(edit: edit, bots: bots, mac: mac) { id in
                editor = nil
                detail = nil
                Task { await load(openID: id) }
            }
        }
    }

    @ViewBuilder private func selected(_ data: Flow.Detail) -> some View {
        let item = data.item
        let draft = data.definition
        Section {
            Text(bot(item.agentId) + " · " + status(item))
            Text([words(draft.trigger), draft.cron, draft.channel, draft.sender,
                  hqText(draft.delivery == "reply" ? "Reply after approval" : "New chat with the owner")]
                .filter { !$0.isEmpty }.joined(separator: " · "))
            if let url = data.webhook {
                Text(verbatim: url).textSelection(.enabled)
                if item.enabled && data.listening != true { Text(hqText("Webhook unavailable. Check the port on this computer.")) }
            }
            if !writable || item.locked { Text(hqText("Read only")) }
            else {
                if !draft.external { action("run", "Run now", item, warning: "Start a new run with these Bots?") }
                if item.enabled { action("pause", "Pause", item) } else { action("resume", "Resume", item) }
                if !item.busy {
                    Button(hqText("Edit")) { editor = Flow.Edit(existing: item, owner: item.agentId, draft: draft) }
                    action("remove", "Delete", item, warning: "Delete this workflow and its run history? Delivered chats will stay.")
                }
            }
        }
        Section(hqText("Steps")) {
            ForEach(draft.steps.indices, id: \.self) { i in
                let step = draft.steps[i]
                VStack(alignment: .leading) {
                    Text(stepName(i) + " · " + bot(step.botId)).font(Font.hq(.headline))
                    Text(verbatim: step.prompt)
                    if !step.contains.isEmpty { Text(hqText("Only if input contains") + " · " + step.contains) }
                    if step.notion == true { Text(hqText("Read Notion after approval")) }
                    if step.approval { Text(hqText("Ask before this step")) }
                }
            }
        }
        if let run = data.run {
            Section(hqText("Run history")) {
                Picker(hqText("Run history"), selection: Binding(get: { run.id }, set: { id in Task { await load(item, run: id) } })) {
                    ForEach(data.runs) { row in
                        Text(dateText(row.started) + " · " + words(row.status)).tag(row.id)
                    }
                }
                if let route = run.route {
                    Text(hqText("Original conversation"))
                    Text(verbatim: [route.platform, route.accountId, route.channel, route.thread, route.sender].compactMap { $0 }.joined(separator: " · "))
                }
                if !run.input.isEmpty {
                    Text(hqText("Untrusted input"))
                    Text(verbatim: run.input).textSelection(.enabled)
                }
                ForEach(run.history.indices, id: \.self) { i in
                    let row = run.history[i]
                    let title = run.definition.steps.indices.contains(row.step)
                        ? stepName(row.step) + " · " + bot(run.definition.steps[row.step].botId) : hqText("Delivery")
                    VStack(alignment: .leading) {
                        Text(title + " · " + words(row.state)).font(Font.hq(.headline))
                        if !row.text.isEmpty { Text(verbatim: row.state == "failed" ? hqText(row.text) : row.text).textSelection(.enabled) }
                    }
                }
            }
            runActions(run, item: item)
        }
    }

    @ViewBuilder private func runActions(_ run: Flow.Run, item: Flow.Item) -> some View {
        let step = run.definition.steps.indices.contains(run.step) ? run.definition.steps[run.step] : nil
        if run.status == "approval" {
            if let step {
                Text(stepName(run.step) + " · " + bot(step.botId) + " · " + words("approval"))
                Text(verbatim: step.prompt)
                if step.notion == true { Text(hqText("Read Notion after approval")) }
            } else { Text(hqText("Send the last result to the original conversation?")) }
            if writable && !item.locked {
                action("decline", "Decline", item, run)
                action("approve", step == nil ? "Approve and send" : "Approve once", item, run)
            }
        }
        if writable && !item.locked {
            if detail?.retryable == true {
                action("retry", "Retry failed step", item, run, warning: "Check for partial work first. Retrying can repeat actions in this step.")
            }
            if ["queued", "running"].contains(run.status) { action("stop", "Stop", item, run) }
        }
        if let key = run.workingChat, let step {
            Button(hqText(run.waitingFor == nil ? "Open chat" : "Review in chat")) {
                open(SessionSummary(id: key, profile: step.botId, title: item.name, preview: nil, lastActive: nil,
                                    source: "cron", unread: false, isRunning: true))
            }
        }
        if let key = run.resultChat {
            Button(hqText("Open result")) {
                open(SessionSummary(id: key, profile: item.agentId, title: item.name, unread: true, isRunning: false))
            }
        }
    }

    private func action(_ op: String, _ title: String, _ item: Flow.Item, _ run: Flow.Run? = nil, warning: String? = nil) -> some View {
        Button(hqText(title), role: op == "remove" ? .destructive : nil) {
            let params = Flow.request(op, item: item, run: run)
            if let warning { confirm = Review(title: hqText(title), warning: hqText(warning), params: params) }
            else { submit(params) }
        }
    }

    private func submit(_ params: [String: JSONValue]) {
        guard !busy, writable else { return }
        busy = true
        ticket = UUID()
        Task {
            defer { busy = false }
            do {
                let result = try await mac.changeWorkflow(params)
                if params["op"]?.string == "remove" { detail = nil; await load() }
                else { await load(detail?.item, run: result.run ?? detail?.run?.id) }
            } catch { self.error = HQMacWords.reason(error) }
        }
    }

    private func load(_ item: Flow.Item? = nil, run: String? = nil, openID: String? = nil) async {
        let id = UUID()
        ticket = id
        do {
            var chosen = item
            if chosen == nil {
                let latest = try await mac.workflowList()
                guard id == ticket else { return }
                index = latest
                chosen = latest.items.first { $0.id == openID }
            }
            if let chosen {
                let latest = try await mac.workflow(chosen, run: run)
                guard id == ticket else { return }
                detail = latest
            }
            self.error = ""
        } catch { if id == ticket { self.error = HQMacWords.reason(error) } }
    }
}

private struct WorkflowForm: View {
    @State var edit: Flow.Edit
    let bots: [Flow.Bot]
    let mac: HQMacBots
    let saved: (String) -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var secret = ""
    @State private var busy = false
    @State private var discard = false
    @State private var problem = ""

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(hqText("Workflow name"), text: $edit.draft.name)
                    picker("Owner Bot", $edit.owner).disabled(edit.existing != nil)
                    Picker(hqText("Trigger"), selection: $edit.draft.trigger) {
                        ForEach(triggers, id: \.self) { id in Text(words(id)).tag(id) }
                    }
                    .onChange(of: edit.draft.trigger) { _, _ in
                        edit.draft.delivery = "chat"
                        for i in edit.draft.steps.indices { edit.draft.steps[i].notion = nil }
                    }
                }
                if edit.draft.trigger == "schedule" {
                    Section {
                        TextField(hqText("Cron schedule in computer time"), text: $edit.draft.cron)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                    } footer: {
                        Text(hqText("Schedules run while HQ is open and this Mac is awake. A missed one runs once when both are true again."))
                    }
                }
                if edit.draft.message {
                    Section {
                        TextField(hqText("Channel ID (optional)"), text: $edit.draft.channel)
                        TextField(hqText("Sender ID (optional)"), text: $edit.draft.sender)
                        Toggle(hqText("Reply after approval"), isOn: Binding(get: { edit.draft.delivery == "reply" },
                            set: { edit.draft.delivery = $0 ? "reply" : "chat" }))
                    }.textInputAutocapitalization(.never).autocorrectionDisabled()
                }
                if edit.draft.trigger == "webhook" {
                    Section {
                        SecureField(hqText(edit.existing == nil ? "Webhook token" : "Replace webhook token (optional)"), text: $secret)
                            .textInputAutocapitalization(.never).autocorrectionDisabled()
                    } footer: {
                        Text(hqText("Use a random webhook token of 32 to 128 letters and digits.") + " " +
                             hqText("POST JSON with eventId and text on this computer. Use Bearer authentication."))
                    }
                }
                if edit.draft.external { Text(hqText("Message and webhook steps use local or API models. Only reviewed message steps can read Notion.")) }
                Text(hqText("Each Bot receives the last result or the original input. Unmatched steps are skipped."))
                ForEach(edit.draft.steps.indices, id: \.self) { i in
                    stepFields(i)
                }
                Button(hqText("Add step")) { edit.draft.steps.append(Flow.Step(botId: edit.owner)) }
                    .disabled(edit.draft.steps.count >= 12)
                Text(hqText(edit.draft.delivery == "reply" ? "Reply after approval" : "New chat with the owner"))
                if !problem.isEmpty { Text(problem).foregroundStyle(.red) }
            }
            .hqGroupedPage()
            .navigationTitle(hqText(edit.existing == nil ? "New workflow" : "Edit workflow"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button(hqText("Cancel")) { discard = true } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(hqText("Save")) { save() }
                        .disabled(edit.draft.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ||
                                  edit.draft.steps.contains { $0.prompt.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty })
                }
            }
            .disabled(busy)
            .confirmationDialog(hqText("Discard workflow changes?"), isPresented: $discard, titleVisibility: .visible) {
                Button(hqText("Discard changes"), role: .destructive) { dismiss() }
            }
        }
        .interactiveDismissDisabled()
    }

    private func picker(_ title: String, _ id: Binding<String>) -> some View {
        Picker(hqText(title), selection: id) {
            ForEach(bots) { bot in Text(bot.name).tag(bot.id).disabled(bot.locked) }
        }
    }

    private func stepFields(_ i: Int) -> some View {
        Section(stepName(i)) {
            picker("Bot", $edit.draft.steps[i].botId)
            TextField(hqText("Instructions"), text: $edit.draft.steps[i].prompt, axis: .vertical).lineLimit(2...8)
            TextField(hqText("Only if input contains"), text: $edit.draft.steps[i].contains)
            if edit.draft.message {
                Toggle(hqText("Read Notion after approval"), isOn: Binding(
                    get: { edit.draft.steps[i].notion == true },
                    set: { on in
                        edit.draft.steps[i].notion = on
                        if on { edit.draft.steps[i].approval = true }
                    }))
            }
            Toggle(hqText("Ask before this step"), isOn: $edit.draft.steps[i].approval)
                .disabled(edit.draft.steps[i].notion == true)
            Menu(hqText("Edit step")) {
                if i > 0 { Button(hqText("Move up")) { edit.draft.steps.swapAt(i, i - 1) } }
                if i + 1 < edit.draft.steps.count { Button(hqText("Move down")) { edit.draft.steps.swapAt(i, i + 1) } }
                if edit.draft.steps.count > 1 {
                    Button(hqText("Remove step"), role: .destructive) { edit.draft.steps.remove(at: i) }
                }
            }.disabled(edit.draft.steps.count == 1)
        }
    }

    private func save() {
        guard !busy else { return }
        busy = true
        Task {
            defer { busy = false }
            do {
                let result = try await mac.changeWorkflow(edit.params(secret: secret))
                secret = ""
                saved(result.id)
            } catch { problem = HQMacWords.reason(error) }
        }
    }
}
