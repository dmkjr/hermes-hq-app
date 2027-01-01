// Bot Info's pages for a Bot on the person's Mac: its instructions and notes, About you, its skills, and the rows that
// open them.

import SwiftUI
import UIKit

// MARK: - A long text

@MainActor @Observable
final class HQMacTextModel {
    enum Kind: Equatable { case instructions(String), notes(String), aboutYou }
    enum State: Equatable { case loading, failed(String), ready }

    let mac: HQMacBots
    let kind: Kind
    var state: State = .loading
    var text = ""
    private(set) var saved = ""
    private(set) var limit = Int.max
    private(set) var canSave = false
    var saving = false
    var problem: String?
    /// Changed elsewhere meanwhile: the words stay on screen until the person asks for the newest.
    var stale = false
    @ObservationIgnored private var revision = ""
    @ObservationIgnored private var bot: HQMacBot?

    init(mac: HQMacBots, kind: Kind) { (self.mac, self.kind) = (mac, kind) }

    var changed: Bool { state == .ready && text != saved }
    var tooLong: Bool { text.utf16.count > limit }   // as the Mac counts
    var ready: Bool { changed && canSave && !tooLong && !saving && !stale }
    /// Notes the Bot wrote can be cleared in one go.
    var canDelete: Bool { kind != .aboutYou && kind != .instructions(botId) && canSave && !saved.isEmpty && !saving && !stale }
    private var botId: String {
        switch kind {
        case .instructions(let id), .notes(let id): id
        case .aboutYou: ""
        }
    }

    var title: String {
        switch kind {
        case .instructions: hqText("Instructions")
        case .notes: hqText("Notes")
        case .aboutYou: hqText("About you")
        }
    }
    var hint: String {
        switch kind {
        case .instructions: hqText("What it is for and how it should work.")
        case .notes: hqText("What this Bot remembers from its chats. It adds to them by itself.")
        case .aboutYou: hqText("All your Bots on this Mac read this. Say who you are and how you like things done.")
        }
    }
    var locked: String? {
        guard state == .ready, !canSave else { return nil }
        if mac.client.desk.macReadOnly { return hqText("HQ on your Mac doesn’t take changes right now.") }
        if kind == .aboutYou { return HQMacWords.fill("A Bot with full access reads this too, so this %@ can’t change it.", DeviceWord.name) }
        return HQMacWords.fill("This Bot has full access, so this %@ can only read it.", DeviceWord.name)
    }

    func load() async {
        state = .loading
        problem = nil
        stale = false
        do {
            switch kind {
            case .instructions(let id):
                let read = try await mac.bot(id)
                bot = read
                take(read.instructions, limit: read.limit, canSave: !read.barred && mac.canEdit(id))
            case .notes(let id):
                let read = try await mac.notes(id)
                revision = read.revision
                take(read.text, limit: read.limit, canSave: read.canSave && mac.changes("hq.notes.save") && !mac.isBarred(id))
            case .aboutYou:
                let read = try await mac.aboutYou()
                revision = read.revision
                take(read.text, limit: read.limit, canSave: read.canSave && mac.changes("hq.about.save"))
            }
            state = .ready
        } catch {
            state = .failed(HQMacWords.reason(error))
        }
    }

    private func take(_ words: String, limit: Int, canSave: Bool) {
        (text, saved, self.limit, self.canSave) = (words, words, limit, canSave)
    }

    func save() async -> Bool { ready ? await put(text) : false }
    func delete() async -> Bool { canDelete ? await put("") : false }

    private func put(_ words: String) async -> Bool {
        saving = true
        defer { saving = false }
        problem = nil
        do {
            switch kind {
            case .instructions(let id):
                guard let bot else { return false }
                try await mac.update(bot, HQMacBotChange(instructions: words), proof: nil)
                self.bot = try? await mac.bot(id)
                saved = words
                // Saved, but its new version is unknown: the next save starts from a fresh read.
                if self.bot == nil { stale = true }
            case .notes(let id):
                let now = try await mac.saveNotes(id, words, over: revision)
                (revision, saved) = (now.revision, now.text)
            case .aboutYou:
                let now = try await mac.saveAboutYou(words, over: revision)
                (revision, saved) = (now.revision, now.text)
            }
            text = saved
            return true
        } catch {
            stale = HQMacBots.isStale(error)
            problem = HQMacWords.reason(error)
            return false
        }
    }
}

final class HQMacTextController: UIHostingController<HQScaledRoot<HQMacTextView>>, EditingPage {
    let model: HQMacTextModel
    private var saveItem: UIBarButtonItem!

    init(mac: HQMacBots, kind: HQMacTextModel.Kind) {
        let model = HQMacTextModel(mac: mac, kind: kind)
        self.model = model
        super.init(rootView: HQScaledRoot(HQMacTextView(model: model)))
        rootView = HQScaledRoot(HQMacTextView(model: model) { [weak self] in self?.askDelete() })
        title = model.title
        navigationItem.largeTitleDisplayMode = .never
        saveItem = UIBarButtonItem(title: hqText("Save"), style: .prominent, target: self, action: #selector(save))
        saveItem.accessibilityIdentifier = "hq-text.save"
        observe()
        Task { await model.load() }
    }

    @MainActor required dynamic init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    var hasChanges: Bool { model.changed && model.canSave }
    var isSaving: Bool { model.saving }

    private func observe() {
        withObservationTracking {
            _ = model.ready
            _ = model.changed
            _ = model.saving
            _ = model.canSave
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.refreshBar()
                self?.observe()
            }
        }
        refreshBar()
    }

    private func refreshBar() {
        navigationItem.rightBarButtonItem = model.canSave ? saveItem : nil
        saveItem.title = hqText(model.saving ? "Saving…" : "Save")
        saveItem.setProminentEnabled(model.ready)
        let editing = hasChanges || model.saving
        navigationItem.hidesBackButton = editing
        navigationItem.leftBarButtonItem = editing ? cancelItem : nil
        cancelItem.isEnabled = !model.saving
        updateModalLock()
    }

    private lazy var cancelItem = UIBarButtonItem.hqClose(.cancel, action: UIAction { [weak self] _ in
        guard let self else { return }
        view.endEditing(true)
        confirmLeaving { [weak self] in self?.navigationController?.popViewController(animated: true) }
    })

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        refreshBar()
    }

    @objc private func save() {
        view.endEditing(true)
        Task {
            if await model.save() {
                Haptics.play(.success)
                MenusHUD.show(hqText("Saved"), in: view, atFoot: true)
            } else if model.problem != nil { Haptics.play(.error) }
        }
    }

    private func askDelete() {
        view.endEditing(true)
        TextPrompt.confirm(title: hqText("Delete these notes?"), message: hqText("This Bot forgets everything written here. This can’t be undone."),
                           action: hqText("Delete Notes"), from: self) { [weak self] in
            Task { if await self?.model.delete() == true { Haptics.play(.success) } }
        }
    }
}

struct HQMacTextView: View {
    @Bindable var model: HQMacTextModel
    var delete: () -> Void = {}

    var body: some View {
        switch model.state {
        case .loading:
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.hqGroupedPage.ignoresSafeArea())
        case .failed(let words):
            HQMacFailed(title: hqText("Couldn’t open this"), words: words) { Task { await model.load() } }
        case .ready:
            Form {
                if let problem = model.problem {
                    Section {
                        Label(problem, systemImage: "exclamationmark.triangle.fill")
                            .font(Font.hq(.subheadline)).foregroundStyle(Color.hqRed)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("hq-text.problem")
                    }
                }
                if model.stale {
                    Section {
                        Button(hqText("Show the newest version")) { Task { await model.load() } }.accessibilityIdentifier("hq-text.reload")
                    } footer: { HQSectionFooter { Text(hqText("Copy your words first if you want to keep them.")) } }
                }
                Section {
                    if model.canSave {
                        TextField(model.hint, text: $model.text, axis: .vertical)
                            .lineLimit(8...)
                            .foregroundStyle(Color.hqLabel)
                            .disabled(model.saving)
                            .accessibilityIdentifier("hq-text.field")
                    } else {
                        Text(model.text.isEmpty ? hqText("Nothing yet.") : model.text)
                            .foregroundStyle(model.text.isEmpty ? Color.hqLabel2 : Color.hqLabel)
                            .textSelection(.enabled)
                            .accessibilityIdentifier("hq-text.words")
                    }
                } footer: { HQSectionFooter {
                    VStack(alignment: .leading, spacing: dp(6)) {
                        // An empty field already says it.
                        if let line = model.locked ?? (model.canSave && model.text.isEmpty ? nil : model.hint) { Text(line) }
                        if model.canSave, model.limit != .max {
                            Text(verbatim: "\(model.text.utf16.count.formatted()) / \(model.limit.formatted())")
                                .monospacedDigit()
                                .foregroundStyle(model.tooLong ? Color.hqRed : Color.hqLabel2)
                                .accessibilityIdentifier("hq-text.count")
                        }
                    }
                } }
                if case .notes = model.kind, model.canDelete {
                    Section { Button(hqText("Delete Notes"), role: .destructive, action: delete).accessibilityIdentifier("hq-text.delete") }
                }
            }
            .hqGroupedPage()
            .scrollDismissesKeyboard(.interactively)
            .navigationBarBackButtonHidden(model.saving || (model.changed && model.canSave))
        }
    }
}

// MARK: - Skills

@MainActor @Observable
final class HQMacSkillsModel {
    enum State: Equatable { case loading, failed(String), ready }
    let mac: HQMacBots
    let botId: String
    var state: State = .loading
    private(set) var skills: [HQMacSkill] = []
    private(set) var changing: Set<String> = []
    var problem: String?

    init(mac: HQMacBots, botId: String) { (self.mac, self.botId) = (mac, botId) }

    var locked: Bool { !mac.changes("hq.skills.set") || mac.isBarred(botId) }
    /// A skill with a problem can be turned off, not on.
    func canChange(_ skill: HQMacSkill) -> Bool { !locked && !changing.contains(skill.name) && (skill.on || skill.problem == nil) }

    func load(quiet: Bool = false) async {
        if !quiet { state = .loading }
        do {
            skills = try await mac.skills(botId)
            state = .ready
        } catch {
            if !quiet { state = .failed(HQMacWords.reason(error)) }
        }
    }

    func set(_ skill: HQMacSkill, on: Bool) async {
        guard canChange(skill), skill.on != on else { return }
        changing.insert(skill.name)
        defer { changing.remove(skill.name) }
        problem = nil
        do {
            let now = try await mac.setSkill(skill, on: on, for: botId)
            if let at = skills.firstIndex(where: { $0.name == skill.name }) { skills[at] = now }
        } catch {
            problem = HQMacWords.reason(error)
            await load(quiet: true)   // what is true now, never the change again
        }
    }
}

struct HQMacSkillsView: View {
    @Bindable var model: HQMacSkillsModel
    @State private var asking: HQMacSkill?

    var body: some View {
        switch model.state {
        case .loading:
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.hqGroupedPage.ignoresSafeArea())
                .task { await model.load() }
        case .failed(let words):
            HQMacFailed(title: hqText("Couldn’t open its skills"), words: words) { Task { await model.load() } }
        case .ready where model.skills.isEmpty:
            ContentUnavailableView(hqText("No skills yet"), systemImage: "square.grid.2x2", description: Text(hqText("Skills you add on your Mac show up here.")))
                .background(Color.hqGroupedPage.ignoresSafeArea())
        case .ready:
            List {
                if let problem = model.problem {
                    Section {
                        Label(problem, systemImage: "exclamationmark.triangle.fill").font(Font.hq(.subheadline)).foregroundStyle(Color.hqRed)
                            .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("hq-skills.problem")
                    }
                }
                Section {
                    ForEach(model.skills) { skill in
                        Toggle(isOn: Binding(get: { skill.on }, set: { flip(skill, $0) })) {
                            VStack(alignment: .leading, spacing: dp(2)) {
                                Text(skill.name).foregroundStyle(Color.hqLabel)
                                if !skill.about.isEmpty { Text(skill.about).font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2).lineLimit(3) }
                                if let problem = skill.problem {
                                    Text(hqText(problem)).font(Font.hq(.footnote)).foregroundStyle(Color.hqOrange).fixedSize(horizontal: false, vertical: true)
                                }
                            }
                        }
                        .disabled(!model.canChange(skill))
                        .accessibilityIdentifier("hq-skill.\(skill.name)")
                    }
                } footer: { HQSectionFooter {
                    Text(model.locked && model.mac.isBarred(model.botId) ? HQMacWords.fill("This Bot has full access, so this %@ can only read it.", DeviceWord.name)
                         : hqText("Add and change skills on your Mac."))
                } }
            }
            .listStyle(.insetGrouped)
            .hqGroupedPage()
            .refreshable { await model.load(quiet: true) }
            .alert(HQMacWords.fill("Turn off %@?", asking?.name ?? ""), isPresented: Binding(get: { asking != nil }, set: { if !$0 { asking = nil } }), presenting: asking) { skill in
                Button(hqText("Turn Off"), role: .destructive) { Task { await model.set(skill, on: false) } }
                Button(hqText("Cancel"), role: .cancel) {}
            } message: { _ in Text(hqText("This skill will no longer be on for new Bots.")) }
        }
    }

    private func flip(_ skill: HQMacSkill, _ on: Bool) {
        if !on, skill.everyone { asking = skill; return }
        Haptics.play(.selection)
        Task { await model.set(skill, on: on) }
    }
}

// MARK: - Bot Info

extension BotInfoModel {
    var mac: HQMacBots? { isHQ ? HQMacBots((services as? AppModel)?.gateway) : nil }
    /// The Mac's HQ can show what is in a Bot; an older one can't, and then there is no Brain tab and no Edit.
    var macShowsBot: Bool { mac?.offers("hq.bot.get") == true }
    var macEdits: Bool { mac?.canOpenEditor(botId) == true }
    var macModelName: String? { modelInfo.model.flatMap { $0.isEmpty ? nil : $0 } }

    func openMacEditor() {
        guard let host, let page = macEditor() else { return }
        host.navigationController?.pushViewController(page, animated: true)
    }
    func macEditor() -> HQMacBotEditorController? {
        guard let mac, macEdits else { return nil }
        return HQMacBotEditorController(mac: mac, botId: botId) { [weak self] _ in
            BotFaces.shared.refresh(self?.botId ?? "")
            self?.host?.navigationController?.popViewController(animated: true)
            // Bot Info, the Bots list and the open chat show what was saved, not what stood there before.
            let app = self?.services as? AppModel
            Task { await app?.botStore?.refresh() }
        }
    }
    func openMacText(_ kind: HQMacTextModel.Kind) {
        guard let mac else { return }
        host?.navigationController?.pushViewController(HQMacTextController(mac: mac, kind: kind), animated: true)
    }
    func openMacFiles() {
        guard let mac else { return }
        let id = botId
        host?.navigationController?.pushViewController(HQMacFilesPage.page(mac) { [id] }, animated: true)
    }
    func openMacApps() { host?.navigationController?.pushViewController(ConnectAppsScreens.makeRoot(services: services), animated: true) }
    func openMacSkills() {
        guard let mac else { return }
        let page = UIHostingController(rootView: HQScaledRoot(HQMacSkillsView(model: HQMacSkillsModel(mac: mac, botId: botId))))
        page.title = hqText("Skills")
        page.navigationItem.largeTitleDisplayMode = .never
        host?.navigationController?.pushViewController(page, animated: true)
    }
}

/// The Brain tab: how the Bot thinks, what it may do, and what it knows.
struct HQMacBotBrain: View {
    @Bindable var model: BotInfoModel
    @State private var changes = 0

    var body: some View {
        let _ = changes
        if let mac = model.mac {
            Section {
                Button { model.openMacEditor() } label: { PhoneBotModelLabel(model: model, title: hqText("Model")) }
                    .disabled(!model.online || !model.macEdits)
                    .accessibilityIdentifier("bot-info.default-model")
                    // What it may do can change on the Mac while this is open.
                    .task { for await chat in mac.client.desk.changes() where chat.isEmpty { changes += 1 } }
                HQMacThinkingRow(mac: mac, botId: model.botId, online: model.online, changes: changes)
                if let access = mac.access(of: model.botId) {
                    row(hqText("What it may do"), access == .full ? "lock.open" : "hand.raised", "access", access.name) { model.openMacEditor() }
                        .disabled(!model.macEdits)
                }
            } footer: { HQSectionFooter {
                if mac.isBarred(model.botId) { Text(HQMacWords.fill("This Bot has full access, so this %@ can only read it.", DeviceWord.name)) }
            } }
            Section {
                row(hqText("Instructions"), "text.alignleft", "soul") { model.openMacText(.instructions(model.botId)) }
                if mac.offers("hq.notes.get") { row(hqText("Notes"), "note.text", "notes") { model.openMacText(.notes(model.botId)) } }
                if mac.offers("hq.files.list") { row(hqText("Files"), "folder", "files") { model.openMacFiles() } }
                if mac.offers("hq.skills.list") { row(hqText("Skills"), "square.grid.2x2", "skills") { model.openMacSkills() } }
                if mac.hasApps { row(hqText("Connect Apps"), "app.connected.to.app.below.fill", "apps") { model.openMacApps() } }
            } footer: { HQSectionFooter { Text(hqText("Notes are what this Bot remembers. You can read, change and delete them.")) } }
            if mac.offers("hq.about.get") {
                Section {
                    row(hqText("About you"), "person.text.rectangle", "about-you") { model.openMacText(.aboutYou) }
                } footer: { HQSectionFooter { Text(hqText("All your Bots on this Mac read this.")) } }
            }
        }
    }

    private func row(_ title: String, _ icon: String, _ id: String, _ value: String? = nil, open: @escaping () -> Void) -> some View {
        Button(action: open) {
            HStack(spacing: dp(12)) {
                Image(systemName: icon).frame(width: dp(22)).accessibilityHidden(true)
                Text(title)
                Spacer(minLength: 0)
                if let value { Text(value).foregroundStyle(Color.hqLabel2).multilineTextAlignment(.trailing) }
                SettingsChevron()
            }
            .foregroundStyle(Color.hqLabel)
            .frame(minHeight: dp(30))
            .contentShape(Rectangle())
        }
        .disabled(!model.online)
        .accessibilityIdentifier("bot-info." + id)
    }
}

/// How long the Bot thinks before it answers. Not there for a model that has no such choice.
struct HQMacThinkingRow: View {
    let mac: HQMacBots
    let botId: String
    let online: Bool
    let changes: Int
    @State private var model: HQMacThinkingModel?

    var body: some View {
        Group {
            if let model, !model.levels.isEmpty {
                Picker(hqText("Thinking level"), selection: Binding(get: { model.level }, set: { level in Task { await model.set(level) } })) {
                    Text(hqText("The model’s own")).tag(String?.none)
                    ForEach(model.levels, id: \.self) { Text(HQMacThinking.name($0)).tag(Optional($0)) }
                }
                .disabled(!online || model.saving || !mac.canEdit(botId))
                .accessibilityIdentifier("bot-info.thinking")
            }
            if let problem = model?.problem {
                Text(problem).font(Font.hq(.footnote)).foregroundStyle(Color.hqRed).accessibilityIdentifier("bot-info.thinking.problem")
            }
        }
        .task(id: changes) {
            let model = model ?? HQMacThinkingModel(mac: mac, botId: botId)
            await model.load()
            self.model = model
        }
    }
}

@MainActor @Observable
final class HQMacThinkingModel {
    let mac: HQMacBots
    let botId: String
    private(set) var level: String?
    private(set) var levels: [String] = []
    private(set) var saving = false
    private(set) var problem: String?
    @ObservationIgnored private var bot: HQMacBot?

    init(mac: HQMacBots, botId: String) { (self.mac, self.botId) = (mac, botId) }

    func load() async {
        guard !saving, let bot = try? await mac.bot(botId), let models = try? await mac.models() else { return }
        (self.bot, level) = (bot, bot.thinking)
        levels = models.first { $0.id == bot.model }?.levels ?? []
    }

    func set(_ next: String?) async {
        guard !saving, let bot, next != level else { return }
        saving = true
        problem = nil
        let before = level
        level = next
        do {
            try await mac.update(bot, HQMacBotChange(thinking: next.map { .to($0) } ?? .clear), proof: nil)
        } catch {
            level = before
            problem = HQMacWords.reason(error)
        }
        saving = false
        await load()   // its new version, or what someone else made of it
    }
}

// MARK: - New Bot

@MainActor enum HQMacNewBot {
    static func present(from presenter: UIViewController, services: any AppServices) {
        guard let mac = HQMacBots((services as? AppModel)?.gateway), mac.canCreate else { return }
        let account = services.account?.id
        weak var sheet: UINavigationController?
        let page = HQMacBotEditorController(mac: mac, botId: nil) { id in
            Task {
                // The list knows the new Bot before its chat opens.
                await (services as? AppModel)?.botStore?.refresh()
                guard let sheet, sheet.presentingViewController != nil else { return }
                sheet.dismiss(animated: true) {
                    guard services.account?.id == account, services.bots.contains(where: { $0.id == id }), let list = BotExtras.botsList() else { return }
                    list.reload(animated: false)
                    list.open(id)
                }
            }
        }
        let navigation = UINavigationController(rootViewController: page)
        sheet = navigation
        SheetStyle.apply(navigation, from: presenter)
        SheetEditGuard.install(on: navigation)
        presenter.present(navigation, animated: true)
    }
}
