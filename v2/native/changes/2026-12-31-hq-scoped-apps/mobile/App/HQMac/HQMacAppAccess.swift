// Account-specific access stays on the Mac. A row can change only the account and revision it displayed.
import SwiftUI

nonisolated struct HQAccountChoices: Sendable {
    let revision: String
    let before: String
    let options: [Option]
    struct Option: Sendable, Identifiable {
        let id: String
        let label: String
        let modes: [String: String]
    }

    init?(_ json: JSONValue, revision: String) {
        guard let before = json["revision"]?.nonEmptyString, let permissions = json["permissions"]?.array else { return nil }
        self.revision = revision
        self.before = before
        let accounts: [(String, String)]
        if json["app"]?["noAuth"]?.bool == true {
            accounts = [("@app", json["app"]?["name"]?.string ?? "")]
        } else {
            accounts = (json["accounts"]?.array ?? []).enumerated().compactMap { i, row in
                guard let id = row["id"]?.nonEmptyString, row["status"]?.string == "ACTIVE" else { return nil }
                return (id, row["alias"]?.nonEmptyString ?? HQMacWords.fill("Account %@", String(i + 1)))
            }
        }
        options = accounts.map { id, label in
            var modes: [String: String] = [:]
            for row in permissions {
                guard let bot = row["agentId"]?.nonEmptyString else { continue }
                if row["all"]?.bool == true { modes[bot] = "all"; continue }
                let account = row["accounts"]?.array?.first { $0["id"]?.string == id }
                if let mode = account?["mode"]?.string, ["ask", "read", "off"].contains(mode) { modes[bot] = mode }
            }
            return Option(id: id, label: label, modes: modes)
        }
    }
}

struct HQMacAccountAccess: View {
    @Bindable var model: ComposioModel
    let mac: HQMacApps
    let slug: String
    @State private var choices: HQAccountChoices?
    @State private var saving = false
    @State private var issue: String?

    var body: some View {
        Section {
            if let issue {
                Text(issue).foregroundStyle(Color.hqRed)
                Button("Try Again") { Task { await load() } }
            }
            ForEach(choices?.options ?? []) { account in
                Text(account.label).font(Font.hq(.subheadline, weight: .semibold))
                ForEach(model.bots) { bot in
                    if let mode = account.modes[bot.id] {
                        if mode == "all" {
                            Text(HQMacWords.fill("%@ can use all apps. Turn this off under Bots before choosing accounts.", bot.name))
                                .foregroundStyle(Color.hqLabel2)
                        } else {
                            Picker(selection: Binding(get: { mode }, set: { save(bot.id, account.id, $0) })) {
                                Text(hqText("Off")).tag("off")
                                Text(hqText("Read only")).tag("read")
                                Text(hqText("Ask before changes")).tag("ask")
                            } label: { Text(bot.name) }
                            .disabled(saving || model.macBarred != nil)
                            .accessibilityIdentifier("hq-mac.apps.account." + bot.id)
                        }
                    }
                }
            }
            if saving { ProgressView() }
        } header: { HQSectionLabel { Text(hqText("Bot access")) } }
          footer: { HQSectionFooter { Text(HQMacAppsPages.asksFirst) } }
        .task(id: model.macStatus?.revision) { await load() }
    }
    private func load() async {
        guard let revision = model.macStatus?.revision else { return }
        do {
            let json = try await mac.mac.call("hq.apps.detail", ["revision": .string(revision), "slug": .string(slug)], within: .seconds(60))
            guard !Task.isCancelled, model.macStatus?.revision == revision else { return }
            guard let value = HQAccountChoices(json, revision: revision) else { throw mac.mac.misread }
            choices = value
            issue = nil
        } catch { if !Task.isCancelled { issue = HQMacWords.reason(error) } }
    }
    private func save(_ bot: String, _ id: String, _ mode: String) {
        guard let choices, !saving else { return }
        saving = true
        Task {
            defer { saving = false }
            do {
                _ = try await mac.changePermission("hq.apps.permission", [
                    "revision": .string(choices.revision), "slug": .string(slug), "before": .string(choices.before),
                    "id": .string(id), "agentId": .string(bot), "mode": .string(mode),
                ])
                await model.loadMacBots(mac)
            } catch where HQMacApps.isStopped(error) {
            } catch {
                await model.loadMacBots(mac)
                issue = HQMacWords.reason(error)
            }
        }
    }
}

/// Both views of Connect Apps use the same native controls, even before a project is set up.
struct HQMacLocalApps: View {
    @Bindable var model: ComposioModel
    @State private var current: JSONValue?
    @State private var saving = false
    @State private var issue: String?

    var body: some View {
        if let mac = model.mac, model.macStatus?.macApps == true {
            Section {
                DisclosureGroup(hqText("Calendar and Reminders")) {
                    if let issue {
                        Text(issue).foregroundStyle(Color.hqRed)
                        Button("Try Again") { Task { await load(mac) } }
                    }
                    ForEach(model.bots) { bot in
                        if let row = current?["grants"]?.array?.first(where: { $0["agentId"]?.string == bot.id }) {
                            Text(bot.name).font(Font.hq(.subheadline, weight: .semibold))
                            ForEach(["calendar", "reminders"], id: \.self) { kind in
                                Toggle(hqText(kind == "calendar" ? "Calendar" : "Reminders"), isOn: Binding(
                                    get: { row[kind]?.bool == true },
                                    set: { save(mac, bot.id, kind, $0) }))
                                    .disabled(saving || model.macBarred != nil)
                                    .accessibilityIdentifier("hq-mac.apps." + kind + "." + bot.id)
                            }
                        }
                    }
                    if saving { ProgressView() }
                }
            } header: { HQSectionLabel { Text(hqText("On your Mac")) } }
              footer: { HQSectionFooter {
                Text(hqText("Allow a Bot to read all calendars or reminder lists without a key. Results go to its model. Your Mac may ask for permission."))
            } }
            .task(id: model.macStatus?.macRevision) { await load(mac) }
        }
    }

    private func load(_ mac: HQMacApps) async {
        do {
            let json = try await mac.mac.call("hq.apps.mac", within: .seconds(30))
            if !Task.isCancelled { current = json; issue = nil }
        } catch { if !Task.isCancelled { issue = HQMacWords.reason(error) } }
    }
    private func save(_ mac: HQMacApps, _ bot: String, _ kind: String, _ on: Bool) {
        guard let revision = current?["revision"]?.nonEmptyString, !saving else { return }
        saving = true
        issue = nil
        Task {
            defer { saving = false }
            do {
                current = try await mac.changePermission("hq.apps.macAccess", [
                    "revision": .string(revision), "agentId": .string(bot), "kind": .string(kind), "on": .bool(on),
                ])
            } catch where HQMacApps.isStopped(error) {
            } catch { issue = HQMacWords.reason(error) }
        }
    }
}
