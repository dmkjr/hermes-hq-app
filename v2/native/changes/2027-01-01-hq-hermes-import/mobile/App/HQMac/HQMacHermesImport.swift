import SwiftUI

/// The Mac chooses the folder and keeps its contents. This device sees names, counts and omissions only.
@MainActor @Observable
final class HQMacHermesImport {
    struct Profile: Identifiable {
        let id: String
        let name: String

        init?(_ json: JSONValue) {
            guard let id = json["ticket"]?.nonEmptyString, let name = json["name"]?.nonEmptyString else { return nil }
            self.id = id
            self.name = json["main"]?.bool == true ? hqText("Default") : name
        }
    }

    struct Item: Identifiable {
        let id: String
        let title: String
        let detail: String
        let available: Bool
        var included: Bool
    }

    static let methods = ["hq.hermes.choose", "hq.hermes.review", "hq.hermes.create"]
    var profiles: [Profile] = []
    var ticket = ""
    var revision = ""
    var items: [Item] = []
    var history = false
    var chats = 0
    var messages = 0
    var skipped = false
    var warnings: [String] = []
    var busy = false
    var active: Bool { !profiles.isEmpty }
    var ready: Bool { !busy && !revision.isEmpty && (items.contains { $0.included } || history && chats > 0) }

    func choose(_ editor: HQMacBotEditorModel) async {
        guard !busy, !editor.saving, editor.canImportHermes else { return }
        let mac = editor.mac
        busy = true
        editor.problem = nil
        do {
            // Leave time to choose a folder in the Mac's system dialog.
            let reply = try await mac.client.openClawRequest("hq.hermes.choose", params: .object([:]), timeout: .seconds(120))
            guard let rows = reply["profiles"]?.array else { busy = false; return }
            let choices = rows.compactMap(Profile.init)
            guard let first = choices.first else { throw mac.unread }
            profiles = choices
            skipped = reply["skipped"]?.bool == true
            ticket = ""
            busy = false
            await review(editor, id: first.id, history: false)
        } catch {
            editor.problem = HQMacWords.reason(error)
            busy = false
        }
    }

    func review(_ editor: HQMacBotEditorModel, id: String, history include: Bool) async {
        guard !busy, !editor.saving, profiles.contains(where: { $0.id == id }) else { return }
        busy = true
        defer { busy = false }
        let old = ticket == id ? items : []
        ticket = id
        revision = ""
        items = []
        warnings = []
        chats = 0
        messages = 0
        history = include
        editor.problem = nil
        do {
            let mac = editor.mac
            let reply = try await mac.ask("hq.hermes.review", ["ticket": .string(id), "history": .bool(include)])
            guard reply["ticket"]?.string == id, reply["history"]?.bool == include, let stamp = reply["revision"]?.nonEmptyString,
                  let instructions = reply["instructions"]?.int, let notes = reply["notes"]?.int,
                  let skills = reply["skills"]?.array, let schedules = reply["schedules"]?.array,
                  let count = reply["chats"]?.int, let lines = reply["messages"]?.int, let omitted = reply["warnings"]?.array else { throw mac.unread }
            func item(_ key: String, _ title: String, _ count: Int, _ names: [JSONValue]? = nil) -> Item {
                let detail = names?.compactMap { $0.string }.joined(separator: " · ") ?? HQMacWords.fill("%@ characters", String(count))
                return Item(id: key, title: hqText(title), detail: count > 0 ? detail : hqText("None"), available: count > 0,
                            included: count > 0 && (old.first { $0.id == key }?.included ?? true))
            }
            items = [item("instructions", "Instructions and personality", instructions),
                     item("notes", "Preferences and memories for this Bot", notes),
                     item("skills", "Skills · Off", skills.count, skills),
                     item("schedules", "Schedules · Paused", schedules.count, schedules)]
            chats = count
            messages = lines
            warnings = omitted.compactMap { $0.string }.map { hqText($0) }
            revision = stamp
        } catch {
            editor.problem = HQMacWords.reason(error)
        }
    }

    func create(_ editor: HQMacBotEditorModel) async throws -> String {
        let mac = editor.mac
        guard ready, editor.canImportHermes, !editor.model.isEmpty else { throw mac.unread }
        var fields: [String: JSONValue] = ["name": .string(editor.cleanName), "model": .string(editor.model),
            "ticket": .string(ticket), "revision": .string(revision), "history": .bool(history)]
        if let thinking = editor.thinking { fields["thinkingLevel"] = .string(thinking) }
        for item in items { fields[item.id] = .bool(item.included) }
        let reply = try await mac.ask("hq.hermes.create", fields)
        guard reply["ok"]?.bool == true, let id = reply["agentId"]?.nonEmptyString else { throw mac.unread }
        mac.client.hqBotsChanged()
        return id
    }
}

extension HQMacBotEditorModel {
    var canImportHermes: Bool { isNew && HQMacHermesImport.methods.allSatisfy { mac.changes($0) } }
}

struct HQMacHermesSection: View {
    let editor: HQMacBotEditorModel
    @Bindable var source: HQMacHermesImport

    var body: some View {
        Section {
            Button { Task { await source.choose(editor) } } label: {
                Label(hqText(source.active ? "Choose a Hermes folder" : "Import from Hermes"), systemImage: "folder.badge.plus")
            }
            .accessibilityIdentifier("hq-hermes.choose")
            if source.busy { ProgressView(hqText("Checking the profile…")) }
            if source.active {
                Picker(hqText("Hermes profile"), selection: Binding(get: { source.ticket }, set: { id in
                    Task { await source.review(editor, id: id, history: false) }
                })) {
                    ForEach(source.profiles) { profile in Text(verbatim: profile.name).tag(profile.id) }
                }
                Toggle(hqText("Include old chats"), isOn: Binding(get: { source.history }, set: { on in
                    Task { await source.review(editor, id: source.ticket, history: on) }
                }))
                .accessibilityIdentifier("hq-hermes.history")
                Text(hqText("HQ copies text from state.db. You and this Bot can search it. Paired devices can read it too."))
                    .font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2)
            }
        } footer: { HQSectionFooter {
            Text(hqText("Open HQ on your Mac and choose .hermes or a profile folder there."))
        } }
        .disabled(source.busy)
        if source.active {
            Section {
                ForEach($source.items) { $item in
                    Toggle(isOn: $item.included) {
                        VStack(alignment: .leading) {
                            Text(item.title)
                            Text(verbatim: item.detail).font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }.disabled(!item.available)
                }
                if source.history {
                    LabeledContent(hqText("Chats"), value: String(source.chats))
                    LabeledContent(hqText("Messages"), value: String(source.messages))
                }
                if source.skipped { Text(hqText("HQ skipped linked, unreadable or unsupported profiles.")) }
                ForEach(source.warnings, id: \.self) { warning in Label(warning, systemImage: "exclamationmark.triangle") }
                if !source.ready && !source.busy {
                    Text(hqText("No compatible content selected. Choose what to copy or try another profile."))
                }
                Button(hqText("Review again")) { Task { await source.review(editor, id: source.ticket, history: source.history) } }
                Button(hqText("Start blank")) { editor.hermes = HQMacHermesImport(); editor.problem = nil }
            } header: { HQSectionLabel { Text(hqText("Review import")) } } footer: { HQSectionFooter {
                Text(hqText("HQ leaves Hermes unchanged. Keys, accounts, permissions, scripts and attachments stay behind. Review personal text before sharing it with a model.") + " " +
                     hqText("The new Bot starts with Ask first and its own folder. Review skills and schedules before turning them on."))
            } }
            .disabled(source.busy)
        }
    }
}
