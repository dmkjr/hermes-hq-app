import SwiftUI
import UIKit

extension BotInfoModel {
    func openMacAssistance() {
        guard let mac, mac.offers("hq.assistance.get") else { return }
        let model = HQMacAssistanceModel(mac: mac, bot: botId)
        let page = UIHostingController(rootView: HQScaledRoot(HQMacAssistanceView(model: model)))
        page.title = hqText("Check-ins & learning")
        page.navigationItem.largeTitleDisplayMode = .never
        host?.navigationController?.pushViewController(page, animated: true)
    }
}

// The phone can name a suggestion it reviewed. It never sends a path or skill contents.
nonisolated struct HQMacAssistance {
    struct Check: Identifiable {
        let id, title: String
        let due: Date
        let watching: Bool
    }
    struct Idea: Identifiable {
        let id, name, about, steps: String
    }
    let revision, learning: String
    let checkIns: Bool
    let daily, quietStart, quietEnd: Int
    let pending: [Check]
    let suggestions: [Idea]

    init?(_ json: JSONValue, bot: String) {
        guard json["agentId"]?.string == bot, let revision = json["revision"]?.nonEmptyString,
              let learning = json["learning"]?.string, ["off", "review", "auto"].contains(learning),
              let checkIns = json["checkIns"]?.bool, let daily = json["daily"]?.int, (1...10).contains(daily),
              let start = json["quietStart"]?.int, let end = json["quietEnd"]?.int,
              (0...23).contains(start), (0...23).contains(end),
              let items = json["pending"]?.array, let ideas = json["suggestions"]?.array else { return nil }
        self.revision = revision
        self.learning = learning
        self.checkIns = checkIns
        self.daily = daily
        quietStart = start
        quietEnd = end
        pending = items.compactMap { row -> Check? in
            guard let id = row["id"]?.nonEmptyString, let title = row["title"]?.nonEmptyString,
                  let due = row["due"]?.int, let watching = row["watching"]?.bool else { return nil }
            return Check(id: id, title: title, due: Date(timeIntervalSince1970: Double(due) / 1000), watching: watching)
        }
        suggestions = ideas.compactMap { row -> Idea? in
            guard let id = row["id"]?.nonEmptyString, let name = row["name"]?.nonEmptyString,
                  let about = row["description"]?.nonEmptyString, let steps = row["instructions"]?.nonEmptyString else { return nil }
            return Idea(id: id, name: name, about: about, steps: steps)
        }
        if pending.count != items.count || suggestions.count != ideas.count { return nil }
    }
}

@MainActor @Observable
final class HQMacAssistanceModel {
    let mac: HQMacBots
    let bot: String
    private(set) var value: HQMacAssistance?
    private(set) var busy = false
    var problem: String?
    var saved = false
    var locked: Bool { !mac.changes("hq.assistance.change") || mac.isBarred(bot) }

    init(mac: HQMacBots, bot: String) { self.mac = mac; self.bot = bot }

    private func request(_ edit: [String: JSONValue] = [:]) async throws -> HQMacAssistance {
        var params = edit
        params["agentId"] = .string(bot)
        let json = try await mac.ask(edit.isEmpty ? "hq.assistance.get" : "hq.assistance.change", params)
        guard let result = HQMacAssistance(json, bot: bot) else { throw mac.unread }
        return result
    }
    func load() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        problem = nil
        saved = false
        do { value = try await request() }
        catch { problem = HQMacWords.reason(error) }
    }
    func change(_ field: String, _ next: JSONValue) async {
        guard let version = value?.revision, !locked, !busy else { return }
        busy = true
        defer { busy = false }
        problem = nil
        saved = false
        do {
            value = try await request(["revision": .string(version), "field": .string(field), "value": next])
            saved = field == "save"
        } catch {
            problem = HQMacWords.reason(error)
            value = try? await request()
        }
    }
}

private struct HQMacAssistanceView: View {
    @Bindable var model: HQMacAssistanceModel

    var body: some View {
        List {
            if let problem = model.problem {
                Section {
                    Text(problem).foregroundStyle(Color.hqRed)
                    Button(hqText("Try Again")) { Task { await model.load() } }
                }
            }
            if let info = model.value {
                if model.locked { Section { Text(hqText("Read only")) } }
                if model.saved { Section { Text(hqText("Saved in Skills for this Bot.")) } }
                controls(info).disabled(model.busy || model.locked)
            } else if model.problem == nil { ProgressView() }
        }
        .listStyle(.insetGrouped)
        .hqGroupedPage()
        .task { await model.load() }
        .refreshable { await model.load() }
    }

    @ViewBuilder private func controls(_ info: HQMacAssistance) -> some View {
        Section {
            Toggle(hqText("Check in with me"), isOn: Binding(get: { info.checkIns }, set: { change("checkIns", .bool($0)) }))
                .accessibilityIdentifier("hq-assistance.checkIns")
            if info.checkIns {
                picker("Maximum per 24 hours", "daily", info.daily, 1...10)
                picker("Quiet hours start", "quietStart", info.quietStart, 0...23)
                picker("Quiet hours end", "quietEnd", info.quietEnd, 0...23)
            }
        } header: { Text(model.bot) } footer: { HQSectionFooter {
            VStack(alignment: .leading, spacing: dp(6)) {
                Text(hqText("Try “I’ll send the report tomorrow at 10 am” or “Watch report.txt for changes”. Turning this off cancels pending check-ins."))
                if info.checkIns {
                    Text(hqText("Uses the computer’s clock while HQ is open and awake. Matching hours turn off quiet time. Watches small text files in the Bot’s folder for up to a week."))
                }
            }
        } }
        if !info.pending.isEmpty {
            Section {
                ForEach(info.pending) { item in
                    let date = item.due.formatted(date: .abbreviated, time: .shortened)
                    Button { change("cancel", .string(item.id)) } label: {
                        VStack(alignment: .leading, spacing: dp(4)) {
                            Text(item.title).foregroundStyle(Color.hqLabel)
                            Text(item.watching ? HQMacWords.fill("Watch until %@", date) : date)
                                .font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2)
                            Text(hqText("Cancel"))
                        }
                    }.accessibilityLabel(HQMacWords.fill("Cancel check-in for %@", item.title)).accessibilityValue(date)
                }
            } header: { Text(hqText("Pending check-ins")) }
        }
        Section {
            Toggle(isOn: Binding(get: { info.learning != "off" }, set: { change("learning", .string($0 ? "review" : "off")) })) {
                Text(hqText("Suggest skills"))
                Text(hqText("After two successful examples, review steps based on the tools this Bot used. Turning this off clears unsaved suggestions."))
            }.accessibilityIdentifier("hq-assistance.learning")
            if info.learning != "off" {
                Toggle(isOn: Binding(get: { info.learning == "auto" }, set: { change("learning", .string($0 ? "auto" : "review")) })) {
                    Text(hqText("Save new skills automatically"))
                    Text(hqText("Adds future suggestions to Skills for this Bot only. Skills never grant more access."))
                }.accessibilityIdentifier("hq-assistance.automatic")
            }
        } header: { Text(hqText("Skill learning")) } footer: { HQSectionFooter {
            Text(hqText("HQ checks new conversations locally without extra model calls. Saved skills can add to future prompts."))
        } }
        ForEach(info.suggestions) { idea in
            Section {
                Text(idea.name).font(Font.hq(.headline))
                Text(idea.about)
                Text(idea.steps).fixedSize(horizontal: false, vertical: true)
                Button(hqText("Save skill")) { change("save", .string(idea.id)) }
                Button(hqText("Dismiss suggestion")) { change("dismiss", .string(idea.id)) }
            } header: { Text(hqText("Suggested skill")) }
        }
    }
    private func change(_ field: String, _ next: JSONValue) {
        Task { await model.change(field, next) }
    }
    private func picker(_ title: String, _ field: String, _ value: Int, _ range: ClosedRange<Int>) -> some View {
        Picker(hqText(title), selection: Binding(get: { value }, set: { change(field, .number(Double($0))) })) {
            ForEach(Array(range), id: \.self) { n in
                Text(field == "daily" ? String(n) : String(format: "%02d:00", n)).tag(n)
            }
        }.pickerStyle(.menu)
    }
}
