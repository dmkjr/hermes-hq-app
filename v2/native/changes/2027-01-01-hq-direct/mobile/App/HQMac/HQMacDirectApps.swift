import SwiftUI

/// Uses the existing Connectors route both before and after a project is configured.
struct HQMacDirectApps: View {
    @Bindable var model: ComposioModel
    let query: String
    @State private var selected = ""

    private var matching: [String] {
        let term = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return ["notion", "linear"].filter { term.isEmpty || $0.localizedCaseInsensitiveContains(term) }
    }

    var body: some View {
        if let mac = model.mac, mac.mac.offers("hq.direct.status"), mac.mac.offers("hq.direct.change"),
           !matching.isEmpty, let bot = model.bots.first(where: { $0.id == selected }) ?? model.bots.first {
            Section {
                if model.bots.count > 1 {
                    Picker(hqText("Bot"), selection: Binding(get: { bot.id }, set: { selected = $0 })) {
                        ForEach(model.bots) { item in Text(item.name).tag(item.id) }
                    }
                }
                DirectBotConnections(mac: mac, botID: bot.id, matching: matching, locked: model.readOnly)
                    .id(model.accountId + ":" + bot.id)
            } header: { HQSectionLabel { Text(hqText("Sign in directly")) } }
              footer: { HQSectionFooter {
                Text(HQMacWords.fill("Only %@ can use these connections. Results go to its model.", bot.name))
            } }
        }
    }
}

private struct DirectBotConnections: View {
    let mac: HQMacApps
    let botID: String
    let matching: [String]
    let locked: Bool
    @State private var value: JSONValue?
    @State private var busy = false
    @State private var problem: String?
    @State private var refresh = 0
    @State private var removing = ""

    private var pending: Bool {
        value?["accounts"]?.array?.contains(where: { $0["pending"]?.bool == true }) == true
    }

    var body: some View {
        Group {
            if let problem {
                Text(problem).foregroundStyle(Color.hqRed)
                Button(hqText("Try Again")) { refresh += 1 }
            }
            if value == nil && problem == nil { ProgressView() }
            ForEach(matching, id: \.self) { slug in
                if let row = value?["accounts"]?.array?.first(where: { $0["slug"]?.string == slug }),
                   let revision = row["revision"]?.nonEmptyString, let mode = row["mode"]?.string {
                    controls(slug, row, revision, mode)
                }
            }
        }
        .task(id: refresh) {
            repeat {
                do {
                    let reply = try await mac.mac.call("hq.direct.status", ["agentId": .string(botID)])
                    guard !Task.isCancelled, !busy else { return }
                    value = reply
                    problem = nil
                    if pending { try await Task.sleep(for: .seconds(2)) }
                } catch {
                    if !Task.isCancelled { problem = HQMacWords.reason(error) }
                    return
                }
            } while pending && !Task.isCancelled
        }
    }

    @ViewBuilder
    private func controls(_ slug: String, _ row: JSONValue, _ revision: String, _ mode: String) -> some View {
        let name = slug == "linear" ? "Linear" : "Notion"
        let working = row["pending"]?.bool == true
        let caption = working ? "Finish signing in on your computer." :
            row["failed"]?.bool == true ? "Sign-in did not finish. Try connecting again." :
            mode == "off" ? "No project key needed. Starts with read-only access." :
            mode == "read" ? "Read only" :
            value?["autoApprove"]?.bool == true ? "Changes are auto-approved." : "Ask before changes"
        VStack(alignment: .leading, spacing: dp(6)) {
            Text(name).font(Font.hq(.body, weight: .semibold))
            Text(hqText(caption)).font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2)
            if working {
                Button(hqText("Cancel")) { change(slug, revision, "cancel") }
            } else if mode == "off" {
                Button(HQMacWords.fill("Sign in to %@", name)) { change(slug, revision, "connect") }
            } else {
                Toggle(HQMacWords.fill("Allow changes in %@", name), isOn: Binding(
                    get: { mode == "write" }, set: { change(slug, revision, $0 ? "write" : "read") }))
                Button(HQMacWords.fill("Disconnect %@", name), role: .destructive) { removing = slug }
                    .confirmationDialog(hqText("Remove access for this Bot?"), isPresented: Binding(
                        get: { removing == slug }, set: { if !$0 { removing = "" } })) {
                        Button(hqText("Remove access"), role: .destructive) { change(slug, revision, "off") }
                    }
            }
        }
        .buttonStyle(.borderless)
        .disabled(locked || busy)
        .accessibilityIdentifier("hq.direct." + slug + "." + botID)
    }

    private func change(_ slug: String, _ revision: String, _ mode: String) {
        guard !busy, !locked else { return }
        busy = true
        problem = nil
        Task {
            defer { busy = false; if problem == nil { refresh += 1 } }
            do {
                value = try await mac.changeDirect([
                    "agentId": .string(botID), "slug": .string(slug), "mode": .string(mode), "revision": .string(revision),
                ])
            } catch where HQMacApps.isStopped(error) {
            } catch { problem = HQMacWords.reason(error) }
        }
    }
}
