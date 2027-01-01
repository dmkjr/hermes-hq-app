// More › Usage and ⋯ › Usage for Bots on the person's own Mac: the Hermes page without prices, which HQ does not know.

import SwiftUI
import UIKit

@MainActor @Observable final class HQMacUsageModel {
    @ObservationIgnored private let read: (Int) async throws -> HQMacUsage
    var days = 30 { didSet { if days != oldValue { PagesHaptics.selection(); Task { await load() } } } }
    private(set) var usage: HQMacUsage?
    private(set) var problem: String?
    private(set) var busy = false
    @ObservationIgnored private var asked = 0

    init(_ read: @escaping (Int) async throws -> HQMacUsage) { self.read = read }

    /// The newest pick wins, whatever order the answers come in.
    func load() async {
        asked += 1
        let mine = asked
        busy = true
        defer { if mine == asked { busy = false } }
        do {
            let next = try await read(days)
            guard mine == asked else { return }
            (usage, problem) = (next, nil)
        } catch is CancellationError {
        } catch {
            guard mine == asked else { return }
            problem = HQMacWords.reason(error)
        }
    }
}

struct HQMacUsagePage: View {
    @State private var model: HQMacUsageModel
    /// A Bot by its name. Nil on the page of one Bot, which has no list of them.
    let named: ((String) -> String?)?
    let close: (() -> Void)?
    @Environment(\.dynamicTypeSize) private var typeSize

    init(model: HQMacUsageModel, named: ((String) -> String?)?, close: (() -> Void)? = nil) {
        _model = State(initialValue: model)
        self.named = named
        self.close = close
    }

    static func page(_ mac: HQMacBots, named: @escaping (String) -> String?) -> UIViewController {
        let page = UIHostingController(rootView: HQScaledRoot(HQMacUsagePage(model: HQMacUsageModel { try await mac.usage(days: $0, bot: nil) }, named: named)))
        page.title = hqText("Usage")
        page.navigationItem.largeTitleDisplayMode = .never
        return page
    }

    /// ⋯ › Usage: the Bot of this chat, in all its chats.
    static func offers(_ live: LiveChatSession?) -> Bool { HQMacBots(live?.client)?.offers(HQMacBots.usageCall) == true }
    static func present(_ live: LiveChatSession, name: String, from screen: UIViewController) {
        guard let mac = HQMacBots(live.client), mac.offers(HQMacBots.usageCall) else { return }
        let bot = live.profile, navigation = UINavigationController()
        let page = UIHostingController(rootView: HQMacUsagePage(model: HQMacUsageModel { try await mac.usage(days: $0, bot: bot) }, named: nil,
                                                                close: { [weak navigation] in navigation?.dismiss(animated: true) }))
        page.title = HQMacWords.fill("Usage of %@", name)
        navigation.viewControllers = [page]
        SheetStyle.apply(navigation, from: screen, detents: [.medium(), .large()])
        navigation.sheetPresentationController?.hqGlassPage()
        (MenusSheet.top(screen) ?? screen).present(navigation, animated: true)
    }

    var body: some View {
        List {
            Section {
                Picker(selection: $model.days) {
                    ForEach(HQMacUsage.periods, id: \.self) { Text(HQMacWords.fill("%@ Days", String($0))).tag($0) }
                } label: {
                    HStack(spacing: dp(8)) {
                        Text(hqText("Period")).foregroundStyle(Color.hqLabel)
                        if model.busy { ProgressView().controlSize(.small) }
                    }
                }
                .hqMenuPicker()
                .accessibilityIdentifier("hq-mac.usage.period")
            }
            if let problem = model.problem {
                Section {
                    HStack(spacing: dp(12)) {
                        Text(problem).font(Font.hq(.subheadline)).foregroundStyle(Color.hqLabel2).frame(maxWidth: .infinity, alignment: .leading)
                        Button(hqText("Try Again")) { Task { await model.load() } }.hqBorderedButtonStyle()
                    }
                    .padding(.vertical, dp(4))
                    .accessibilityIdentifier("hq-mac.usage.problem")
                }
            }
            if let usage = model.usage {
                if usage.isEmpty {
                    Section {
                        HQEmptyStateView(symbol: "chart.bar", title: hqText("No Usage Yet"), text: hqText("Usage shows here after your Bots have replied."), placement: .inline)
                            .padding(.vertical, dp(24))
                            .listRowBackground(Color.clear)
                            .accessibilityIdentifier("hq-mac.usage.empty")
                    }
                } else { numbers(usage) }
            }
        }
        .listStyle(.insetGrouped)
        .hqGroupedPage()
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { if let close { ToolbarItem(placement: .confirmationAction) { Button(hqText("Done"), action: close) } } }
        .refreshable { await model.load() }
        .task { await model.load() }
        .accessibilityIdentifier("hq-mac.usage")
    }

    @ViewBuilder private func numbers(_ usage: HQMacUsage) -> some View {
        Section { tiles(usage) }
        Section {
            UsageChart(report: usage.daily).frame(height: dp(190)).padding(.vertical, dp(8))
        } header: { HQSectionLabel { Text(hqText("Daily Tokens")) } }
        if let named, !usage.bots.isEmpty {
            Section {
                ForEach(usage.bots) { row(named($0.id) ?? $0.name, $0) }
            } header: { HQSectionLabel { Text(hqText("By Bot")) } }
        }
        if !usage.models.isEmpty {
            Section {
                ForEach(usage.models.prefix(12)) { row($0.name.isEmpty ? hqText("Unknown model") : $0.name, $0) }
            } header: { HQSectionLabel { Text(hqText("By Model")) } }
        }
        Section {} footer: { HQSectionFooter { Text(hqText("Only replies whose provider reports what they used are counted. Deleted chats are not.")) } }
    }

    private func tiles(_ usage: HQMacUsage) -> some View {
        let items = [(hqText("Tokens"), usage.tokens, "tokens"), (hqText("Replies"), usage.messages, "replies"), (hqText("Chats"), usage.chats, "chats")]
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: dp(12))) : AnyLayout(HStackLayout(spacing: dp(8)))
        return layout {
            ForEach(items, id: \.2) { title, value, key in
                VStack(alignment: .leading, spacing: dp(4)) {
                    Text(UsageFormat.compact(value)).font(Font.hq(.title2, weight: .semibold)).foregroundStyle(Color.hqLabel)
                        .lineLimit(1).minimumScaleFactor(0.7).monospacedDigit()
                    Text(title).font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(title)
                .accessibilityValue(UsageFormat.compact(value))
                .accessibilityIdentifier("hq-mac.usage.\(key)")
            }
        }
        .padding(.vertical, dp(8))
    }

    private func row(_ name: String, _ row: HQMacUsage.Row) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: dp(12)) {
            VStack(alignment: .leading, spacing: dp(4)) {
                Text(name).foregroundStyle(Color.hqLabel).lineLimit(2)
                Text(row.messages == 1 ? hqText("1 reply") : HQMacWords.fill("%@ replies", row.messages.formatted()))
                    .font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2)
            }
            Spacer(minLength: 8)
            Text(UsageFormat.compact(row.tokens)).foregroundStyle(Color.hqLabel2).monospacedDigit()
        }
        .padding(.vertical, dp(6))
        .accessibilityElement(children: .combine)
    }
}
