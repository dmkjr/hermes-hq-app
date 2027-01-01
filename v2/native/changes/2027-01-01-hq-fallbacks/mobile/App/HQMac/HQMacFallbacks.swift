import SwiftUI

/// The Mac keeps the order. A device only holds its draft and the proof for this particular save.
nonisolated struct HQMacFallbacks {
    struct Model: Identifiable {
        let id: String
        let stamp: String
        let recipient: String
        let local: Bool

        init?(_ json: JSONValue) {
            guard let id = json["id"]?.nonEmptyString, let stamp = json["stamp"]?.nonEmptyString,
                  let recipient = json["recipient"]?.nonEmptyString, let local = json["local"]?.bool else { return nil }
            (self.id, self.stamp, self.recipient, self.local) = (id, stamp, recipient, local)
        }

        var label: String { recipient + (local ? "" : " · " + hqText("Remote")) }
    }

    let botName: String
    let revision: String
    let primary: String
    let supported: Bool
    let requireLocal: Bool
    let stale: Bool
    let models: [Model]
    let order: [String]
    let localOnly: Bool

    init?(_ json: JSONValue) {
        guard let botName = json["botName"]?.nonEmptyString, let revision = json["revision"]?.nonEmptyString,
              let primary = json["primary"]?.string,
              let supported = json["supported"]?.bool, let requireLocal = json["requireLocal"]?.bool,
              let localOnly = json["localOnly"]?.bool, let stale = json["stale"]?.bool,
              let choices = json["order"]?.array, let rows = json["models"]?.array else { return nil }
        self.botName = botName
        self.revision = revision
        self.primary = primary
        self.supported = supported
        self.requireLocal = requireLocal
        self.localOnly = localOnly
        self.stale = stale
        order = choices.compactMap { $0.nonEmptyString }
        models = rows.compactMap(Model.init)
        guard order.count == choices.count, models.count == rows.count,
              Set(models.map(\.id)).count == models.count, Set(order).count == order.count else { return nil }
    }

    func selection(_ ids: [String], local: Bool) -> [Model]? {
        guard !ids.isEmpty else { return [] }
        guard supported, ids.count <= 3, Set(ids).count == ids.count, local || !requireLocal else { return nil }
        let result = ids.compactMap { id in models.first { $0.id == id && id != primary && (!local || $0.local) } }
        return result.count == ids.count ? result : nil
    }
}

extension HQMacBots {
    nonisolated func fallbackSettings(_ bot: String) async throws -> HQMacFallbacks {
        let reply = try await ask("hq.fallbacks.get", ["agentId": .string(bot)])
        guard let settings = HQMacFallbacks(reply) else { throw unread }
        return settings
    }

    nonisolated func saveFallbacks(_ bot: String, settings: HQMacFallbacks, order: [String], local: Bool, proof: HQMacFullProof) async throws {
        guard changes("hq.fallbacks.save"), !isBarred(bot), let rows = settings.selection(order, local: local),
              proof.covers(.fallbacks(bot, settings.revision, local, rows.map(\.stamp))) else { throw Self.unproven }
        let reply = try await ask("hq.fallbacks.save", [
            "agentId": .string(bot), "confirm": true, "revision": .string(settings.revision), "localOnly": .bool(local),
            "choices": .array(rows.map { ["id": .string($0.id), "stamp": .string($0.stamp)] }),
        ])
        guard reply["saved"]?.bool == true else { throw unread }
    }
}

struct HQMacFallbackRow: View {
    let model: HQMacBotEditorModel
    @State private var open = false

    var body: some View {
        if let bot = model.botId, model.mac.offers("hq.fallbacks.get"), model.mac.changes("hq.fallbacks.save") {
            Button { open = true } label: {
                HStack {
                    VStack(alignment: .leading) {
                        Text(hqText("Fallback models")).foregroundStyle(Color.hqLabel)
                        if model.hasChanges {
                            Text(hqText("Save your changes first.")).font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2)
                        }
                    }
                    Spacer()
                    SettingsChevron()
                }.contentShape(Rectangle())
            }
            .disabled(model.hasChanges || model.saving || model.stale || model.barred)
            .accessibilityIdentifier("hq-bot.fallbacks")
            .sheet(isPresented: $open) {
                HQScaledRoot(HQMacFallbackEditor(mac: model.mac, bot: bot, unlock: model.unlock))
            }
        }
    }
}

private struct HQMacFallbackEditor: View {
    let mac: HQMacBots
    let bot: String
    let unlock: HQMacUnlock
    @Environment(\.dismiss) private var dismiss
    @State private var settings: HQMacFallbacks?
    @State private var order: [String] = []
    @State private var local = false
    @State private var query = ""
    @State private var problem: String?
    @State private var saving = false
    @State private var reviewing = false

    private var selected: [HQMacFallbacks.Model]? { settings?.selection(order, local: local) }
    private var ready: Bool {
        guard let settings else { return false }
        return !saving && selected != nil && (settings.stale || order != settings.order || local != settings.localOnly)
    }

    var body: some View {
        NavigationStack {
            Form {
                if let problem {
                    Section { Text(problem).foregroundStyle(Color.hqRed) }
                }
                if let settings { controls(settings) }
                else if problem == nil { ProgressView() }
                if settings != nil || problem != nil {
                    Button(hqText("Reload")) { Task { await load() } }
                }
            }
            .hqGroupedPage()   // [desktoplook] the page follows the skin
            .disabled(saving)
            .navigationTitle(hqText("Fallback models"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(hqText("Cancel")) { dismiss() }.disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(hqText("Save")) {
                        if order.isEmpty { Task { await save() } } else { reviewing = true }
                    }.disabled(!ready).accessibilityIdentifier("hq-fallbacks.save")
                }
            }
            .alert(HQMacWords.fill("Allow automatic fallback for “%@”?", settings?.botName ?? bot), isPresented: $reviewing) {
                Button(hqText("Agree and Save")) { Task { await save() } }
                Button(hqText("Cancel"), role: .cancel) {}
            } message: {
                Text(hqText("For chats and schedules using the Bot’s default, each listed account may receive messages, history, instructions, notes, files and connected app data. Servers may forward data. Charges and spending limits apply.")
                     + "\n\n" + (selected ?? []).map { $0.id + "\n" + $0.label }.joined(separator: "\n\n"))
            }
        }
        .interactiveDismissDisabled(saving || ready)
        .task { await load() }
    }

    @ViewBuilder private func controls(_ value: HQMacFallbacks) -> some View {
        if value.supported {
            Section {
                LabeledContent(hqText("Default model"), value: value.primary)
                Toggle(hqText("Local fallbacks only"), isOn: Binding(get: { local }, set: { on in
                    local = on
                    if on { order.removeAll { id in !value.models.contains { $0.id == id && $0.local } } }
                })).disabled(value.requireLocal)
            } header: { HQSectionLabel { Text(value.botName) } } footer: { HQSectionFooter {
                Text(hqText("HQ tries these models in order if the default is rate limited or unavailable before a reply starts. Each new reply starts with the default."))
            } }
        } else {
            Text(hqText("Choose an API or model server as the default to use fallback models."))
        }
        if value.stale {
            Text(hqText("Some choices changed or are unavailable. Review the list before saving.")).foregroundStyle(Color.hqRed)
        }
        Section {
            if order.isEmpty { Text(hqText("Off")).foregroundStyle(Color.hqLabel2) }
            ForEach(order, id: \.self) { id in
                if let index = order.firstIndex(of: id) {
                    VStack(alignment: .leading) {
                        Text("\(index + 1). " + id)
                        Text(value.models.first { $0.id == id }?.label ?? hqText("Unavailable"))
                            .font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2)
                        HStack {
                            Button { order.swapAt(index, index - 1) } label: { Image(systemName: "arrow.up").frame(width: 44, height: 44) }
                                .accessibilityLabel(hqText("Move up") + " · " + id).disabled(index == 0)
                            Button { order.swapAt(index, index + 1) } label: { Image(systemName: "arrow.down").frame(width: 44, height: 44) }
                                .accessibilityLabel(hqText("Move down") + " · " + id).disabled(index == order.count - 1)
                            Button { order.removeAll { $0 == id } } label: { Image(systemName: "minus.circle").frame(width: 44, height: 44) }
                                .accessibilityLabel(hqText("Remove") + " · " + id)
                        }.buttonStyle(.borderless)
                    }
                }
            }
            if !order.isEmpty { Button(hqText("Turn off and clear list")) { order = [] } }
        } header: { HQSectionLabel { Text(hqText("Try in order")) } }
        if value.supported && order.count < 3 {
            let remaining = value.models.filter { !order.contains($0.id) && (!local || $0.local) }
            Section {
                if remaining.isEmpty { Text(hqText("No other models are available. Check Models & keys.")) }
                else {
                    TextField(hqText("Find a model"), text: $query).textInputAutocapitalization(.never).autocorrectionDisabled()
                    ForEach(remaining.filter { query.isEmpty || ($0.id + " " + $0.recipient).localizedCaseInsensitiveContains(query) }) { row in
                        Button { order.append(row.id); query = "" } label: {
                            VStack(alignment: .leading) {
                                Text(row.id)
                                Text(row.label).font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2)
                            }
                        }
                    }
                }
            } header: { HQSectionLabel { Text(hqText("Add model")) } }
        }
    }

    private func load() async {
        settings = nil
        problem = nil
        query = ""
        do {
            let value = try await mac.fallbackSettings(bot)
            settings = value
            order = value.order
            local = value.localOnly
        } catch { problem = HQMacWords.reason(error) }
    }

    private func save() async {
        guard ready, let settings, let selected else { return }
        saving = true
        defer { saving = false }
        let action = HQMacFullProof.Action.fallbacks(bot, settings.revision, local, selected.map(\.stamp))
        switch await unlock.proveFull([action], reason: hqText("Fallback models")) {
        case .allowed(let proof):
            do {
                try await mac.saveFallbacks(bot, settings: settings, order: order, local: local, proof: proof)
                dismiss()
            } catch { problem = HQMacWords.reason(error) }
        case .refused: break
        case .cannot(let words): problem = words
        }
    }
}
