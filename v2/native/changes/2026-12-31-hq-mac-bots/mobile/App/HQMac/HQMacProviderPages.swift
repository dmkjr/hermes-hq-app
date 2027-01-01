// Settings › Providers for the person's own Mac: where its Bots get their models. The same three steps as with Hermes
// (the list, Add Provider, one provider's page). A typed key lives in its field, goes to the Mac on Save and is gone.

import SwiftUI
import UIKit

/// The controller a page is in, for what it pushes and asks.
@MainActor final class HQMacHere {
    weak var page: UIViewController?
    func push(_ next: UIViewController) { page?.navigationController?.pushViewController(next, animated: true) }
}

@MainActor enum HQMacProviderPages {
    static var title: String { hqText("Providers") }

    static func list(_ mac: HQMacBots, startAdding: Bool = false) -> UIViewController {
        let here = HQMacHere()
        let page = SettingsPageController(title: "Providers", HQMacProvidersPage(model: HQMacProvidersModel(mac: mac), here: here, startAdding: startAdding))
        here.page = page
        return page
    }
    /// nil for every other account.
    static func list(_ services: any AppServices, startAdding: Bool = false) -> UIViewController? {
        HQMacBots((services as? AppModel)?.client).map { list($0, startAdding: startAdding) }
    }

    static func add(_ model: HQMacProvidersModel, root: UIViewController?) -> UIViewController {
        let here = HQMacHere()
        let page = SettingsPageController(title: "Add Provider", HQMacAddProviderPage(model: model, here: here, root: root))
        here.page = page
        return page
    }

    /// `provider` nil: a server of the person's own. `root`: the page to go back to once it is saved or removed.
    static func edit(_ provider: HQMacProvider?, _ model: HQMacProvidersModel, root: UIViewController?) -> UIViewController {
        let here = HQMacHere()
        let edit = HQMacProviderEditModel(mac: model.mac, provider: provider, list: model.list)
        let page = SettingsPageController(title: provider?.name ?? "New Provider", HQMacProviderPage(model: edit, here: here) { [weak here, weak root] in
            guard let navigation = here?.page?.navigationController else { return }
            if let root, navigation.viewControllers.contains(root) { navigation.popToViewController(root, animated: true) } else { navigation.popViewController(animated: true) }
        })
        // A name the person gave is not one of the app's own words.
        if let provider { page.title = provider.name }
        page.onDisappear = { edit.key = "" }
        here.page = page
        return page
    }

    /// The model list's Add Provider…. False for every other account.
    static func openFromChat(from presenter: UIViewController, adding: Bool = true) -> Bool {
        guard let services = MainTabController.current?.services, let page = list(services, startAdding: adding) else { return false }
        var top = presenter
        while let next = top.presentedViewController, !next.isBeingDismissed { top = next }
        SettingsScreens.presentSettings(from: top, services: services) { $0.pushViewController(page, animated: false) }
        return true
    }
}

@MainActor @Observable
final class HQMacProvidersModel {
    let mac: HQMacBots
    private(set) var list: HQMacProviderList?
    var problem: String?
    private(set) var reading = false

    init(mac: HQMacBots, list: HQMacProviderList? = nil) { (self.mac, self.list) = (mac, list) }

    /// Adding is possible right now.
    var canAdd: Bool { mac.canAddProviders && list?.storage != false }

    func load(refresh: Bool = false) async {
        reading = true
        defer { reading = false }
        do {
            list = try await mac.providers(refresh: refresh)
            problem = nil
        } catch is CancellationError {
        } catch {
            guard !Task.isCancelled else { return }
            problem = HQMacWords.reason(error)
        }
    }

    /// Reads now and each time the Mac says that something changed.
    func follow() async {
        let news = mac.client.events(matching: [OpenClawGatewayClient.providersChanged, "gateway.ready"])
        await load()
        for await _ in news { await load() }
    }
}

extension HQMacProvider {
    var stateWords: String {
        switch state {
        case .ready: hqText("Ready")
        case .off: hqText(saved ? "Needs a key" : "Not set up")
        case .noModel: hqText("No models yet")
        case .missing: hqText("Not installed")
        case .signedOut: hqText("Not signed in")
        case .unsupported: hqText("Needs an update")
        case .offline: hqText("Not answering")
        }
    }
    var line: String { [stateWords, hint.map { HQMacWords.fill("Key ends in %@", $0) }].compactMap { $0 }.joined(separator: " · ") }
    fileprivate var color: Color {
        switch state {
        case .ready: Color(uiColor: .systemGreen)
        case .missing: Color.hqLabel3
        case .off where !saved: Color.hqLabel3
        default: Color.hqOrange
        }
    }
}

// MARK: - The list

struct HQMacProvidersPage: View {
    @Bindable var model: HQMacProvidersModel
    let here: HQMacHere
    var startAdding = false
    @State private var started = false

    var body: some View {
        Group {
            if let list = model.list { rows(list) }
            else if let problem = model.problem {
                HQMacFailed(title: hqText("Couldn’t Load Providers"), words: problem) { Task { await model.load() } }
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.hqGroupedPage.ignoresSafeArea())
            }
        }
        .task { await model.follow() }
        .onAppear {
            guard startAdding, !started else { return }
            started = true
            Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(350))   // after the push that showed this page has settled
                add()
            }
        }
        .toolbar {
            if model.canAdd {
                ToolbarItem(placement: .primaryAction) {
                    let _ = Theme.touch()
                    Button(action: add) { Image(systemName: "plus") }
                        .accessibilityLabel(hqText("Add Provider"))
                        .accessibilityIdentifier("providers.add")
                }
                .sharedBackgroundVisibility(Theme.isDesktop ? .hidden : .automatic)
            }
        }
    }

    private func rows(_ list: HQMacProviderList) -> some View {
        let mine = list.providers.filter { $0.listed && $0.kind != .app }, apps = list.providers.filter { $0.kind == .app }
        return List { Group {
            if let problem = model.problem {
                Section { HQMacProblemRow(words: problem) }
            }
            if !list.storage {
                Section { HQMacProblemRow(words: hqText("Your Mac can’t keep keys right now. Unlock it, then try again.")) }
            }
            Section {
                if mine.isEmpty {
                    Text(hqText("No providers yet.")).foregroundStyle(Color.hqLabel2).hqRowPadding(4).accessibilityIdentifier("providers.empty")
                }
                ForEach(mine) { row($0) }
                if model.canAdd {
                    Button(action: add) { Label(hqText("Add Provider…"), systemImage: "plus") }
                        .hqMacFormRowHeight()
                        .accessibilityIdentifier("providers.add-row")
                }
            } footer: { HQSectionFooter { Text(hqText("Keys stay on your Mac. All your Bots there can use these models.")) } }
            if !apps.isEmpty {
                Section { ForEach(apps) { row($0) } } header: { HQSectionLabel { Text(hqText("Apps on Your Mac")) } } footer: { HQSectionFooter {
                    Text(hqText("They use a plan you already have. You sign in to them on your Mac."))
                } }
            }
        }.hqMacSettingsRowInsets() }
        .settingsList().hqMacSettingsRows()
        .refreshable { await model.load(refresh: true) }
        .accessibilityIdentifier("providers.list")
    }

    private func row(_ provider: HQMacProvider) -> some View {
        Button { here.push(HQMacProviderPages.edit(provider, model, root: here.page)) } label: {
            HStack(spacing: dp(12)) {
                VStack(alignment: .leading, spacing: dp(2)) {
                    Text(provider.name).foregroundStyle(Color.hqLabel)
                    HQMacProviderState(provider: provider)
                }
                Spacer(minLength: 0)
                SettingsChevron()
            }
            .hqRowPadding(4)
            .contentShape(Rectangle())
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(provider.name), \(provider.line)")
        .accessibilityAddTraits(.isButton)
        .accessibilityIdentifier("provider.\(provider.id)")
    }

    private func add() {
        // Never two of them stacked.
        guard model.canAdd, let page = here.page, page.navigationController?.topViewController === page else { return }
        here.push(HQMacProviderPages.add(model, root: page))
    }
}

struct HQMacProviderState: View {
    let provider: HQMacProvider

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: dp(6)) {
            Circle().fill(provider.color).frame(width: dp(7), height: dp(7))
                .alignmentGuide(.firstTextBaseline) { d in d[.bottom] - 1 }
                .accessibilityHidden(true)
            Text(provider.line).font(Font.hq(.footnote)).monospacedDigit().foregroundStyle(Color.hqLabel2)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

struct HQMacProblemRow: View {
    let words: String

    var body: some View {
        Label(words, systemImage: "exclamationmark.triangle.fill")
            .font(Font.hq(.subheadline)).foregroundStyle(Color.hqRed)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("hq-mac.problem")
    }
}

// MARK: - Add Provider

struct HQMacAddProviderPage: View {
    @Bindable var model: HQMacProvidersModel
    let here: HQMacHere
    weak var root: UIViewController?

    var body: some View {
        Group {
            if let list = model.list { rows(list) }
            else if let problem = model.problem {
                HQMacFailed(title: hqText("Couldn’t Load Providers"), words: problem) { Task { await model.load() } }
            } else {
                ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity).background(Color.hqGroupedPage.ignoresSafeArea())
            }
        }
        .task { if model.list == nil { await model.load() } }
    }

    private func rows(_ list: HQMacProviderList) -> some View {
        func some(_ kind: HQMacProvider.Kind) -> [HQMacProvider] { list.providers.filter { $0.kind == kind } }
        return List { Group {
            Section { ForEach(some(.key)) { choice($0) } } header: { HQSectionLabel { Text(hqText("Popular")) } } footer: { HQSectionFooter {
                Text(hqText("Paste the key from your account with them."))
            } }
            if !some(.app).isEmpty {
                Section { ForEach(some(.app)) { choice($0) } } header: { HQSectionLabel { Text(hqText("With a Plan You Have")) } }
            }
            if !some(.local).isEmpty {
                Section { ForEach(some(.local)) { choice($0) } } header: { HQSectionLabel { Text(hqText("On Your Mac")) } } footer: { HQSectionFooter {
                    Text(hqText("Models that run on your Mac itself."))
                } }
            }
            if list.canChange {
                Section { row(hqText("Other Service…"), hqText("Any OpenAI-compatible address"), added: false, id: "other") { open(nil) } }
            } else {
                Section { Text(HQMacWords.providersBarred).font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2) }
            }
        }.hqMacSettingsRowInsets() }
        .settingsList().hqMacSettingsRows()
        .accessibilityIdentifier("add-provider.page")
    }

    private func choice(_ provider: HQMacProvider) -> some View {
        let about: String? = switch provider.id {
        case "anthropic": "Claude"
        case "openai": "GPT"
        case "openrouter": hqText("Many models with one key")
        default: provider.state == .ready ? nil : provider.stateWords
        }
        return row(provider.name, about, added: provider.saved || provider.state == .ready, id: provider.id) { open(provider) }
    }

    private func row(_ title: String, _ detail: String?, added: Bool, id: String, action: @escaping () -> Void) -> some View {
        Button {
            Haptics.play(.selection)
            action()
        } label: {
            HStack(spacing: dp(12)) {
                VStack(alignment: .leading, spacing: dp(2)) {
                    Text(title).foregroundStyle(Color.hqLabel)
                    if let detail { Text(detail).font(Font.hqDetail).foregroundStyle(Color.hqDetail) }
                }
                Spacer(minLength: 8)
                if added {
                    HStack(spacing: dp(4)) {
                        Image(systemName: "checkmark").imageScale(.small).foregroundStyle(Color.hqTintText)
                        Text(hqText("Added")).foregroundStyle(Color.hqLabel2)
                    }.font(Font.hq(.footnote)).fixedSize()
                }
                SettingsChevron()
            }
            .hqRowPadding(4)
            .contentShape(Rectangle())
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("add-provider.\(id)")
    }

    private func open(_ provider: HQMacProvider?) { here.push(HQMacProviderPages.edit(provider, model, root: root)) }
}

extension HQMacWords {
    static var providersBarred: String {
        fill("One of your Bots has full access, so this %@ can only add new providers. Change the others on your Mac.", DeviceWord.name)
    }
}

// MARK: - One provider

@MainActor @Observable
final class HQMacProviderEditModel {
    enum Work: Equatable { case none, saving, checking, removing }

    let mac: HQMacBots
    /// nil: a new server of the person's own.
    private(set) var provider: HQMacProvider?
    private(set) var canChange: Bool
    private(set) var storage: Bool
    var name: String
    var address: String
    /// Only while it is typed and sent.
    var key = ""
    private(set) var work = Work.none
    var problem: String?
    @ObservationIgnored let unlock: HQMacUnlock

    init(mac: HQMacBots, provider: HQMacProvider?, list: HQMacProviderList?, unlock: HQMacUnlock = .shared) {
        (self.mac, self.provider, self.unlock) = (mac, provider, unlock)
        (canChange, storage) = (list?.canChange ?? true, list?.storage ?? true)
        name = provider?.kind == .custom ? provider?.name ?? "" : ""
        address = provider?.address ?? ""
    }

    var kind: HQMacProvider.Kind { provider?.kind ?? .custom }
    var isSaved: Bool { provider?.saved == true }
    /// What is there stays as it is from this device.
    var locked: Bool { work != .none || !mac.canAddProviders || !storage || (isSaved && !canChange) }
    var addressLocked: Bool { locked || !canChange }
    var canRemove: Bool { isSaved && canChange && mac.changes("hq.providers.disconnect") }

    private var typedKey: String { key.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var typedName: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var typedAddress: String { address.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var newName: String? { kind == .custom && !typedName.isEmpty && typedName != provider?.name ? typedName : nil }
    var newAddress: String? { kind != .key && kind != .app && !typedAddress.isEmpty && typedAddress != provider?.address ? typedAddress : nil }

    var canSave: Bool {
        guard !locked, kind != .app else { return false }
        if provider == nil { return newAddress != nil }
        if kind == .key { return !typedKey.isEmpty }
        // One's own at its usual address needs nothing typed, only a try.
        return !typedKey.isEmpty || newAddress != nil || newName != nil || (kind == .local && !isSaved && provider?.state != .ready)
    }

    func save() async -> Bool {
        guard canSave else { return false }
        work = .saving
        problem = nil
        defer { work = .none }
        let id = provider?.id ?? HQMacProvider.own
        let change = HQMacProviderChange(provider: id, key: typedKey.isEmpty ? nil : typedKey, address: newAddress, name: newName)
        do {
            var proof: HQMacFullProof?
            if change.needsProof(saved: isSaved) {
                guard let passed = await prove(id) else { return false }
                proof = passed
            }
            if isSaved, change.key == nil, change.address == nil, let name = change.name, mac.changes("hq.providers.rename") {
                provider = try await mac.renameProvider(id, to: name, proof: proof)
            } else {
                provider = try await mac.connect(change, saved: isSaved, proof: proof)
            }
            key = ""
            return true
        } catch {
            await failed(error)
            return false
        }
    }

    func remove() async -> Bool {
        guard canRemove, work == .none, let provider else { return false }
        work = .removing
        problem = nil
        defer { work = .none }
        guard let proof = await prove(provider.id) else { return false }
        do {
            try await mac.removeProvider(provider.id, proof: proof)
            return true
        } catch {
            await failed(error)
            return false
        }
    }

    /// Asks the Mac how it is with this one now.
    func check() async {
        guard work == .none else { return }
        work = .checking
        problem = nil
        defer { work = .none }
        do { try await read(refresh: true) } catch { problem = HQMacWords.reason(error) }
    }

    /// Why the check did not count is on the page; a cancelled one says nothing.
    private func prove(_ id: String) async -> HQMacFullProof? {
        switch await unlock.proveFull([.provider(id)], reason: hqText("Change a model provider on your Mac")) {
        case .allowed(let proof): return proof
        case .refused: return nil
        case .cannot(let words): problem = words; return nil
        }
    }

    private func failed(_ error: any Error) async {
        problem = HQMacWords.named(HQMacWords.reason(error), provider?.name)
        // Changed on the Mac meanwhile: what is typed stays, over what the Mac holds now.
        if HQMacBots.isStale(error) { try? await read(refresh: false) }
    }

    private func read(refresh: Bool) async throws {
        let list = try await mac.providers(refresh: refresh)
        (canChange, storage) = (list.canChange, list.storage)
        guard let id = provider?.id, let now = list.providers.first(where: { $0.id == id }) else { return }
        if newAddress == nil { address = now.address ?? "" }
        if newName == nil, kind == .custom { name = now.name }
        provider = now
    }
}

struct HQMacProviderPage: View {
    @Bindable var model: HQMacProviderEditModel
    let here: HQMacHere
    var done: () -> Void = {}

    var body: some View {
        List { Group {
            if let problem = model.problem { Section { HQMacProblemRow(words: problem) } }
            if let provider = model.provider { state(provider) }
            if model.kind != .app {
                if model.kind == .custom || model.kind == .local { place }
                keySection
            }
            if model.isSaved, !model.canChange {
                Section { Text(HQMacWords.providersBarred).font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2) }
            }
            if model.canRemove {
                Section {
                    Button(role: .destructive, action: askRemove) { Text(hqText(model.work == .removing ? "Removing…" : "Remove Provider")).foregroundStyle(Color.hqRed) }
                        .disabled(model.work != .none)
                        .accessibilityIdentifier("hq-provider.remove")
                }
            }
        }.hqMacSettingsRowInsets() }
        .settingsList().hqMacSettingsRows()
        .scrollDismissesKeyboard(.interactively)
        .toolbar {
            if model.kind != .app {
                ToolbarItem(placement: .confirmationAction) {
                    if model.work == .saving { ProgressView().accessibilityLabel(hqText("Checking…")) } else {
                        Button(hqText(model.isSaved ? "Save" : "Add"), action: save).disabled(!model.canSave).accessibilityIdentifier("hq-provider.save")
                    }
                }
            }
        }
        .accessibilityIdentifier("hq-provider.page")
    }

    private func state(_ provider: HQMacProvider) -> some View {
        Section {
            VStack(alignment: .leading, spacing: dp(4)) {
                HQMacProviderState(provider: provider)
                if let detail = provider.detail {
                    Text(HQMacWords.named(detail, provider.name)).foregroundStyle(Color.hqLabel).fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("hq-provider.detail")
                }
                if let version = provider.version { Text(HQMacWords.fill("Version %@", version)).font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2) }
            }
            .hqRowPadding(4)
            .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
            .accessibilityElement(children: .combine)
            if provider.kind != .key || provider.saved {
                Button(hqText(model.work == .checking ? "Checking…" : "Check Again")) { Task { await model.check() } }
                    .disabled(model.work != .none)
                    .accessibilityIdentifier("hq-provider.check")
            }
        } footer: {
            if provider.kind == .app {
                HQSectionFooter { Text(HQMacWords.fill("%@ keeps its own sign-in on your Mac. Nothing of it comes to this device.", provider.name)) }
            }
        }
    }

    private var place: some View {
        Section {
            if model.kind == .custom {
                ProviderFieldRow(label: hqText("Name"), placeholder: hqText("Optional"), text: $model.name, capitalize: true, identifier: "hq-provider.name")
                    .disabled(model.locked)
            }
            ProviderFieldRow(label: hqText("Address"), placeholder: "https://", text: $model.address, keyboard: .URL, identifier: "hq-provider.address")
                .disabled(model.addressLocked)
        } footer: { HQSectionFooter {
            Text(hqText(model.kind == .local ? "Leave it as it is unless you changed it in the app."
                        : model.isSaved && model.provider?.hint != nil && model.newAddress != nil ? "A new address starts without the old key."
                        : "The address of a service that speaks the OpenAI API. It can read what your Bots send it."))
        } }
    }

    private var keySection: some View {
        Section {
            ProviderFieldRow(label: hqText("Key"), placeholder: hqText(model.provider?.hint != nil ? "Saved · type to replace" : model.kind == .key ? "Paste your key" : "Optional"),
                             text: $model.key, secure: true, identifier: "hq-provider.key")
                .privacySensitive()
                .disabled(model.locked)
        } footer: { HQSectionFooter {
            Text(HQMacWords.fill("Your Mac tries the key and keeps it there. This %@ never saves it.", DeviceWord.name))
        } }
    }

    private func save() {
        here.page?.view.endEditing(true)
        Task {
            if await model.save() {
                Haptics.play(.success)
                done()
            } else if model.problem != nil { Haptics.play(.error) }
        }
    }

    private func askRemove() {
        guard let provider = model.provider else { return }
        TextPrompt.confirm(title: HQMacWords.fill("Remove %@?", provider.name),
                           message: HQMacWords.fill("Its key is removed from your Mac. Bots that use %@ stop working until you add it again.", provider.name),
                           action: hqText("Remove"), from: here.page) {
            Task {
                if await model.remove() {
                    Haptics.play(.success)
                    done()
                } else if model.problem != nil { Haptics.play(.error) }
            }
        }
    }
}
