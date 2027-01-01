import SwiftUI

struct HQMacSpendingSection: View {
    let spending: HQMacSpending
    let single: Bool

    private func usd(_ value: Double) -> String {
        value.formatted(.currency(code: "USD").precision(.fractionLength(2...6)))
    }

    private func row(_ label: String, _ amount: String) -> some View {
        LabeledContent {
            Text(amount).foregroundStyle(Color.hqLabel2).monospacedDigit()
        } label: { Text(hqText(label)).foregroundStyle(Color.hqLabel) }
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private func limits(_ scope: HQMacSpending.Scope, _ label: String) -> some View {
        if scope.daily != nil || scope.monthly != nil {
            Section {
                if let daily = scope.daily { row("Today", usd(scope.today) + " / " + usd(daily)) }
                if let monthly = scope.monthly { row("This month", usd(scope.month) + " / " + usd(monthly)) }
                if scope.reached { Text(hqText("Limit reached")).font(Font.hq(.subheadline, weight: .semibold)) }
                if scope.review { Text(hqText("Requests are paused until you review missing usage or the limit resets.")) }
            } header: { HQSectionLabel { Text(hqText(label)) } }
        }
    }

    var body: some View {
        Section {
            if spending.priced > 0 {
                row("Reported charges", usd(spending.reported))
                row("Estimated charges", usd(spending.estimated))
            } else { Text(hqText("No priced usage for this period")) }
            if spending.unknown > 0 {
                Text(HQMacWords.fill("Requests without a price or count · %@", spending.unknown.formatted()))
                    .font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2)
            }
            Text(HQMacWords.fill("%@ tokens including deleted chats and summaries", UsageFormat.compact(spending.tokens)))
                .font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2)
        } header: { HQSectionLabel { Text(hqText("Spending in USD")) } }
        footer: { HQSectionFooter { Text(hqText("Manage prices and limits in Token Usage on your Mac. A request already in progress can exceed a limit.")) } }
        limits(spending.scope, single ? "Spending limits" : "Shared spending")
        if let shared = spending.shared { limits(shared, "Shared spending") }
    }
}
