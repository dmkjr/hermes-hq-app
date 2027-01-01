// One page makes a Bot on the person's Mac and edits one: its face, name, model, thinking, what it may do and, for a
// new one, its instructions. Everything goes in one save.

import SwiftUI
import UIKit

@MainActor @Observable
final class HQMacBotEditorModel {
    enum State: Equatable { case loading, failed(String), ready }

    let mac: HQMacBots
    /// nil: a new Bot.
    let botId: String?
    var state: State = .loading
    /// What the Mac holds.
    private(set) var loaded: HQMacBot?
    private(set) var models: [HQMacModel] = []

    var name = ""
    var avatar = ""
    var model = ""
    /// nil: the model's own.
    var thinking: String?
    var access: HQMacAccess = .ask
    var instructions = ""

    var saving = false
    var problem: String?
    /// Someone changed the Bot meanwhile: the words stay, Save waits for a fresh read.
    var stale = false
    private(set) var hasFull: Bool
    @ObservationIgnored let unlock: HQMacUnlock

    init(mac: HQMacBots, botId: String?, unlock: HQMacUnlock = .shared) {
        (self.mac, self.botId, self.unlock) = (mac, botId, unlock)
        hasFull = mac.hasFull
    }

    var isNew: Bool { botId == nil }
    /// This device may only make such a Bot do less, until the person lets it in.
    var barred: Bool { loaded?.barred == true }
    var cleanName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    var pickedModel: HQMacModel? { models.first { $0.id == model } }
    var levels: [String] { pickedModel?.levels ?? [] }

    /// The choices it can be given from here.
    var choices: [HQMacAccess] {
        let now = loaded?.access ?? .ask
        return HQMacAccess.allCases.filter { choice in
            if barred { return choice <= now }
            return choice != .full || now == .full || mac.canGiveFull
        }
    }

    func load() async {
        // Someone changed the Bot while it was edited: what the person chose stays, everything else is as it is now.
        let kept = stale ? change : HQMacBotChange()
        state = .loading
        problem = nil
        stale = false
        do {
            if let botId {
                let bot = try await mac.bot(botId)
                show(bot, keeping: kept)
            }
            // The rest of the page works without the list.
            models = (try? await mac.models()) ?? []
            if isNew, model.isEmpty {
                // As on the Mac: the first Bot's model, when it can be used.
                let first = mac.client.desk.firstModel
                model = (models.first { $0.id == first } ?? models.first)?.id ?? ""
            }
            if let picked = pickedModel, let level = thinking, kept.model != nil, !picked.levels.contains(level) { thinking = nil }
            hasFull = mac.hasFull
            state = .ready
        } catch {
            state = .failed(HQMacWords.reason(error))
        }
    }

    /// A provider was added or removed: its models come and go while the page is open.
    func readModels() async {
        guard state == .ready, let now = try? await mac.models() else { return }
        models = now
        if isNew, model.isEmpty, let first = now.first { model = first.id }
    }

    private func show(_ bot: HQMacBot, keeping mine: HQMacBotChange) {
        loaded = bot
        name = mine.name ?? bot.name
        avatar = switch mine.avatar { case .clear: ""; case .to(let picture): picture; case nil: bot.avatar }
        model = mine.model ?? bot.model
        thinking = switch mine.thinking { case .clear: nil; case .to(let level): level; case nil: bot.thinking }
        access = mine.access ?? bot.access
        // Full access was taken from this device meanwhile: such a Bot can only do less from here.
        if bot.barred { (name, avatar, model, thinking, access) = (bot.name, bot.avatar, bot.model, bot.thinking, min(access, bot.access)) }
    }

    func pick(_ next: HQMacModel) {
        model = next.id
        // A level the new model does not know goes back to its own.
        if let level = thinking, !next.levels.contains(level) { thinking = nil }
    }

    var change: HQMacBotChange {
        var out = HQMacBotChange()
        guard let loaded else {
            out.name = cleanName
            if !avatar.isEmpty { out.avatar = .to(avatar) }
            if !model.isEmpty { out.model = model }
            if let thinking { out.thinking = .to(thinking) }
            let words = instructions.trimmingCharacters(in: .whitespacesAndNewlines)
            if !words.isEmpty { out.instructions = instructions }
            out.access = access
            return out
        }
        if access != loaded.access { out.access = access }
        if barred { return out }
        if cleanName != loaded.name { out.name = cleanName }
        if avatar != loaded.avatar { out.avatar = avatar.isEmpty ? .clear : .to(avatar) }
        if model != loaded.model { out.model = model }
        if thinking != loaded.thinking { out.thinking = thinking.map { .to($0) } ?? .clear }
        return out
    }

    var hasChanges: Bool {
        guard isNew else { return loaded != nil && !change.isEmpty }
        return !name.isEmpty || !avatar.isEmpty || !instructions.isEmpty || access != .ask
    }
    static let instructionsLimit = 100_000
    var canSave: Bool {
        state == .ready && !saving && !stale && !cleanName.isEmpty && instructions.utf16.count <= Self.instructionsLimit
            && (isNew ? !mac.client.desk.macReadOnly : !change.isEmpty)
    }
    private var raises: Bool { access == .full && loaded?.access != .full }

    /// What the drawn face follows: the id, or the one this name will most likely get.
    var faceSeed: String {
        if let botId { return botId }
        let slug = BotIdentity.slugifyProfileName(cleanName)
        return slug.isEmpty ? "new-bot" : slug
    }

    /// The Bot's id once it is saved; nil when it was not, with `problem` saying why (none: Face ID was cancelled).
    func save() async -> String? {
        guard canSave else { return nil }
        saving = true
        defer { saving = false }
        problem = nil
        let change = change
        do {
            var proof: HQMacFullProof?
            if raises {
                switch await unlock.proveFull([.phone, botId.map { .bot($0) } ?? .newBot]) {
                case .allowed(let passed): proof = passed
                case .refused: return nil
                case .cannot(let words): problem = words; return nil
                }
            }
            defer { hasFull = mac.hasFull }
            guard let loaded else { return try await mac.create(change, proof: proof) }
            try await mac.update(loaded, change, proof: proof)
            return loaded.id
        } catch {
            stale = HQMacBots.isStale(error)
            problem = HQMacWords.reason(error)
            return nil
        }
    }

    /// "Allow on this iPhone" on a Bot it may only read.
    func letIn() async {
        guard !saving else { return }
        saving = true
        problem = await HQMacFull.set(true, mac: mac, unlock: unlock)
        saving = false
        if mac.hasFull { await load() }
    }
}

/// Turning "This iPhone may use Bots with full access" on and off.
@MainActor enum HQMacFull {
    /// Why it did not work; nil when it did, or when the person said no.
    static func set(_ on: Bool, mac: HQMacBots, unlock: HQMacUnlock = .shared) async -> String? {
        do {
            var proof: HQMacFullProof?
            if on {
                switch await unlock.proveFull([.phone]) {
                case .allowed(let passed): proof = passed
                case .refused: return nil
                case .cannot(let words): return words
                }
            }
            try await mac.setPhoneFull(on, proof: proof)
            return nil
        } catch {
            return HQMacWords.reason(error)
        }
    }

    static var title: String { HQMacWords.fill("This %@ may use Bots with full access", DeviceWord.name) }
}

final class HQMacBotEditorController: UIHostingController<HQScaledRoot<HQMacBotEditorView>>, EditingPage {
    let model: HQMacBotEditorModel
    private let done: (String) -> Void
    private var saveItem: UIBarButtonItem!

    /// `done`: the Bot's id, after its save, with this page still up.
    init(mac: HQMacBots, botId: String?, done: @escaping (String) -> Void) {
        let model = HQMacBotEditorModel(mac: mac, botId: botId)
        self.model = model
        self.done = done
        super.init(rootView: HQScaledRoot(HQMacBotEditorView(model: model)))
        rootView = HQScaledRoot(HQMacBotEditorView(model: model, picture: { [weak self] in self?.photo($0) }, draw: { [weak self] in self?.draw() },
                                                   chooseModel: { [weak self] in self?.chooseModel() }, pickAccess: { [weak self] in self?.pick($0) }))
        title = hqText(botId == nil ? "New Bot" : "Edit Bot")
        navigationItem.largeTitleDisplayMode = .never
        navigationItem.hidesBackButton = true
        navigationItem.leftBarButtonItem = UIBarButtonItem.hqClose(.cancel, action: UIAction { [weak self] _ in
            guard let self else { return }
            view.endEditing(true)
            confirmLeaving { [weak self] in self?.leave() }
        })
        saveItem = UIBarButtonItem(title: hqText(word), style: .prominent, target: self, action: #selector(save))
        saveItem.accessibilityIdentifier = "hq-bot.save"
        navigationItem.rightBarButtonItem = saveItem
        observe()
        Task { await model.load() }
    }

    @MainActor required dynamic init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    var hasChanges: Bool { model.hasChanges }
    var isSaving: Bool { model.saving }
    private var word: String { model.isNew ? "Create" : "Save" }

    func leave() {
        if let navigationController, navigationController.viewControllers.first !== self { navigationController.popViewController(animated: true) }
        else { dismiss(animated: true) }
    }

    private func observe() {
        withObservationTracking {
            _ = model.canSave
            _ = model.saving
            _ = model.hasChanges
        } onChange: { [weak self] in
            Task { @MainActor in
                self?.refreshBar()
                self?.observe()
            }
        }
        refreshBar()
    }

    private func refreshBar() {
        saveItem.title = hqText(model.saving ? "Saving…" : word)
        saveItem.setProminentEnabled(model.canSave)
        navigationItem.leftBarButtonItem?.isEnabled = !model.saving
        updateModalLock()
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        navigationItem.hidesBackButton = true
        refreshBar()
    }

    override var keyCommands: [UIKeyCommand]? { (super.keyCommands ?? []) + (saveItem?.isEnabled == true ? [.save(hqText(word), #selector(save))] : []) }

    @objc private func save() {
        view.endEditing(true)
        Task {
            guard let id = await model.save() else {
                if model.problem != nil { Haptics.play(.error) }
                return
            }
            Haptics.play(.success)
            done(id)
        }
    }

    private func pick(_ access: HQMacAccess) {
        guard access != model.access else { return }
        guard access == .full, model.loaded?.access != .full else {
            Haptics.play(.selection)
            model.access = access
            return
        }
        let name = model.cleanName.isEmpty ? hqText("this Bot") : model.cleanName
        let means = HQMacWords.fullMeans + (model.hasFull ? "" : " " + HQMacWords.fill("This %@ will be allowed to use such Bots.", DeviceWord.name))
        TextPrompt.confirm(title: HQMacWords.fill("Give %@ full access?", name), message: means, action: hqText("Give Full Access"), from: self) { [weak self] in
            self?.model.access = .full
        }
    }

    func photo(_ source: BotPhotoPicker.Source) {
        BotPhotoPicker.pickAndFrame(from: self, source: source) { [weak self] photo in
            if let photo { self?.model.avatar = photo.dataURL }
        }
    }

    func draw() {
        let id = model.faceSeed
        let bot = Bot(id: id, name: model.cleanName.isEmpty ? hqText("New Bot") : model.cleanName, role: nil, preview: nil, lastActive: nil, isWorking: false,
                      unread: false, pinned: false, pinOrder: nil, sectionName: nil, hidden: false, canonicalSessionId: nil, head: nil)
        let head = EditHeadModel(bot: bot, description: model.loaded?.about, opened: StoredHeadState(record: nil, revision: 0, saved: false)) { [weak model] record, _ in
            // The Mac keeps a picture, so the drawn face goes as one.
            let head = record?.head
            let png = await Task.detached(priority: .userInitiated) { head.flatMap { EditHeadModel.mirrorPNG($0) } }.value
            model?.avatar = png ?? ""
            return 0
        }
        let page = EditHeadController(model: head, phone: PhoneDock.enabled) { _ in }
        navigationController?.pushViewController(page, animated: true)
    }

    private func chooseModel() {
        let page = UIHostingController(rootView: HQScaledRoot(HQMacModelList(model: model, done: { [weak self] in
            guard let self else { return }
            self.navigationController?.popToViewController(self, animated: true)
        }, addProvider: { [weak self] in
            guard let self else { return }
            self.navigationController?.pushViewController(HQMacProviderPages.list(model.mac, startAdding: true), animated: true)
        })))
        page.title = hqText("Model")
        page.navigationItem.largeTitleDisplayMode = .never
        navigationController?.pushViewController(page, animated: true)
    }
}

struct HQMacBotEditorView: View {
    @Bindable var model: HQMacBotEditorModel
    var picture: (BotPhotoPicker.Source) -> Void = { _ in }
    var draw: () -> Void = {}
    var chooseModel: () -> Void = {}
    var pickAccess: (HQMacAccess) -> Void = { _ in }

    var body: some View {
        switch model.state {
        case .loading:
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.hqGroupedPage.ignoresSafeArea())
        case .failed(let words):
            HQMacFailed(title: hqText("Couldn’t open this Bot"), words: words) { Task { await model.load() } }
        case .ready:
            form
        }
    }

    private var form: some View {
        Form {
            Section { face.frame(maxWidth: .infinity).listRowBackground(Color.clear) }.listSectionSpacing(.compact)
            if let problem = model.problem {
                Section {
                    Label(problem, systemImage: "exclamationmark.triangle.fill")
                        .font(Font.hq(.subheadline)).foregroundStyle(Color.hqRed)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("hq-bot.problem")
                    if model.stale {
                        Button(hqText("Show the newest version")) { Task { await model.load() } }.accessibilityIdentifier("hq-bot.reload")
                    }
                }
            }
            if model.barred {
                Section {
                    if model.mac.changes("hq.phone.full") {
                        Button(HQMacWords.fill("Let this %@ use it", DeviceWord.name)) { Task { await model.letIn() } }
                            .accessibilityIdentifier("hq-bot.let-in")
                    }
                } footer: { HQSectionFooter {
                    Text(HQMacWords.fill("This Bot has full access, so this %@ can only read it, stop it and take full access away.", DeviceWord.name) + " " + HQMacWords.fullMeans)
                } }
            }
            Section {
                TextField(hqText("Name"), text: $model.name)
                    .textInputAutocapitalization(.words)
                    .foregroundStyle(Color.hqLabel)
                    .disabled(model.barred)
                    .accessibilityIdentifier("hq-bot.name")
            } header: { HQSectionLabel { Text(hqText("Name")) } }
            Section {
                Button(action: chooseModel) {
                    HStack {
                        Text(hqText("Model")).foregroundStyle(Color.hqLabel)
                        Spacer(minLength: dp(12))
                        Text(model.pickedModel?.name ?? (model.model.isEmpty ? hqText("None") : model.model)).foregroundStyle(Color.hqLabel2)
                            .multilineTextAlignment(.trailing)
                        SettingsChevron()
                    }.contentShape(Rectangle())
                }
                .disabled(model.models.isEmpty && !model.mac.canAddProviders)
                .accessibilityIdentifier("hq-bot.model")
                if !model.levels.isEmpty {
                    Picker(hqText("Thinking level"), selection: $model.thinking) {
                        Text(hqText("The model’s own")).tag(String?.none)
                        ForEach(model.levels, id: \.self) { Text(HQMacThinking.name($0)).tag(Optional($0)) }
                    }
                    .accessibilityIdentifier("hq-bot.thinking")
                }
            } footer: { HQSectionFooter {
                Text(hqText("For its new chats and any chat without a model of its own."))
            } }
            .disabled(model.barred)
            Section {
                ForEach(model.choices) { choice in
                    Button { pickAccess(choice) } label: {
                        HStack(alignment: .top, spacing: dp(12)) {
                            VStack(alignment: .leading, spacing: dp(2)) {
                                Text(choice.name).foregroundStyle(Color.hqLabel)
                                Text(choice.detail).font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            Spacer(minLength: 0)
                            Image(systemName: "checkmark").font(Font.hq(.body, weight: .semibold)).foregroundStyle(Color.hqTintText)
                                .opacity(model.access == choice ? 1 : 0)
                        }
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(model.access == choice ? .isSelected : [])
                    .accessibilityIdentifier("hq-bot.access.\(choice.rawValue)")
                }
            } header: { HQSectionLabel { Text(hqText("What it may do")) } } footer: { HQSectionFooter {
                if model.choices.last != .full, !model.barred { Text(hqText("Full access is given on your Mac.")) }
            } }
            if model.isNew {
                Section {
                    TextField(hqText("What should this Bot help with?"), text: $model.instructions, axis: .vertical)
                        .lineLimit(4...12)
                        .foregroundStyle(Color.hqLabel)
                        .accessibilityIdentifier("hq-bot.instructions")
                } header: { HQSectionLabel { Text(hqText("Instructions")) } } footer: { HQSectionFooter {
                    Text(hqText("What it is for and how it should work. You can change this at any time."))
                } }
            }
        }
        .hqGroupedPage()
        .contentMargins(.top, 0, for: .scrollContent)
        .scrollDismissesKeyboard(.interactively)
        .disabled(model.saving)
        .navigationBarBackButtonHidden(true)   // Cancel is the way back; SwiftUI puts its own wish over the item's
        .accessibilityIdentifier("hq-bot.editor")
    }

    @ViewBuilder private var face: some View {
        let shown = HQMacFace(avatar: model.avatar, seed: model.faceSeed, size: dp(88))
        if model.barred { shown } else {
            Menu {
                Button { draw() } label: { Label(hqText("Draw a Face"), systemImage: "face.smiling") }
                Button { picture(.library) } label: { Label(hqText("Photo Library"), systemImage: "photo.on.rectangle") }
                Button { picture(.file) } label: { Label(hqText("Choose File"), systemImage: "folder") }
                if !model.avatar.isEmpty {
                    Button(role: .destructive) { model.avatar = "" } label: { Label(hqText("Remove Picture"), systemImage: "trash") }
                }
            } label: {
                shown.overlay(alignment: .bottomTrailing) { EditFaceBadge(height: dp(28)).offset(x: dp(4), y: dp(4)) }
            }
            .buttonStyle(.plain)
            .accessibilityLabel(hqText("Change the face"))
            .accessibilityIdentifier("hq-bot.face")
        }
    }
}

/// The picture as it will be saved; without one, the face HQ draws from the Bot's id.
struct HQMacFace: View {
    var avatar: String
    var seed: String
    var size: CGFloat

    var body: some View {
        if let data = BotPicture.bytes(of: avatar), let image = UIImage(data: data) {
            Image(uiImage: image).resizable().scaledToFill().frame(width: size, height: size)
                .clipShape(RoundedRectangle(cornerRadius: size * 0.28, style: .continuous))
                .accessibilityHidden(true)
        } else {
            HeadImage(head: Head.defaultHead(profile: seed), size: size).accessibilityHidden(true)
        }
    }
}

enum HQMacThinking {
    static func name(_ level: String) -> String {
        switch level.lowercased() {
        case "none", "off": hqText("Off")
        case "minimal": hqText("Minimal")
        case "low": hqText("Low")
        case "medium": hqText("Medium")
        case "high": hqText("High")
        case "xhigh", "extra-high": hqText("Extra High")
        case "max": hqText("Max")
        default: level.prefix(1).uppercased() + level.dropFirst()
        }
    }
}

struct HQMacModelList: View {
    @Bindable var model: HQMacBotEditorModel
    var done: () -> Void
    var addProvider: () -> Void = {}
    @State private var query = ""

    private var groups: [(id: String, name: String, models: [HQMacModel])] {
        var order: [String] = []
        let words = query.trimmingCharacters(in: .whitespaces)
        let shown = model.models.filter { words.isEmpty || ($0.name + " " + $0.providerName).localizedCaseInsensitiveContains(words) }
        for row in shown where !order.contains(row.provider) { order.append(row.provider) }
        return order.map { id in
            let rows = shown.filter { $0.provider == id }
            return (id, rows[0].providerName, rows)
        }
    }

    var body: some View {
        List {
            ForEach(groups, id: \.id) { group in
                Section {
                    ForEach(group.models) { row in
                        Button {
                            Haptics.play(.selection)
                            model.pick(row)
                            done()
                        } label: {
                            HStack(spacing: dp(12)) {
                                ProviderLogoView(provider: row.provider, modelId: row.model, size: dp(20)).frame(width: dp(24))
                                Text(row.name).foregroundStyle(Color.hqLabel)
                                Spacer(minLength: 0)
                                if model.model == row.id { Image(systemName: "checkmark").font(Font.hq(.body, weight: .semibold)).foregroundStyle(Color.hqTintText) }
                            }.contentShape(Rectangle())
                        }
                        .accessibilityAddTraits(model.model == row.id ? .isSelected : [])
                        .accessibilityIdentifier("hq-bot.model.\(row.id)")
                    }
                } header: { HQSectionLabel { Text(group.name) } }
            }
            if query.isEmpty, model.mac.canAddProviders {
                Section {
                    Button(action: addProvider) { Label(hqText("Add Provider…"), systemImage: "plus") }.accessibilityIdentifier("hq-bot.add-provider")
                }
            }
        }
        .task {
            let news = model.mac.client.events(matching: [OpenClawGatewayClient.providersChanged])
            await model.readModels()
            for await _ in news { await model.readModels() }
        }
        .listStyle(.insetGrouped)
        .hqGroupedPage()
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .automatic), prompt: Text(hqText("Search models")))
        .overlay { if groups.isEmpty, !query.isEmpty { ContentUnavailableView.search(text: query) } }
    }
}

/// Nothing to show, with the reason and another try.
struct HQMacFailed: View {
    var title: String
    var words: String
    var retry: () -> Void

    var body: some View {
        ContentUnavailableView {
            Label(title, systemImage: "exclamationmark.circle")
        } description: { Text(words) } actions: {
            Button(hqText("Try Again"), action: retry).buttonStyle(.bordered).accessibilityIdentifier("hq-mac.try-again")
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color.hqGroupedPage.ignoresSafeArea())
    }
}
