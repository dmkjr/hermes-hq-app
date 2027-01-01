// Read-only on iPhone and iPad. Only the computer can change a limit, a rate or an unconfirmed charge.
import Foundation

nonisolated struct HQMacSpending: Equatable, Sendable {
    struct Scope: Equatable, Sendable {
        let daily: Double?
        let monthly: Double?
        let today: Double
        let month: Double
        let review: Bool

        var reached: Bool { daily.map { today >= $0 } == true || monthly.map { month >= $0 } == true }

        init?(_ value: JSONValue?) {
            guard let value, let today = value["today"]?.double, let month = value["month"]?.double,
                  today.isFinite, month.isFinite, today >= 0, month >= 0 else { return nil }
            self.today = today
            self.month = month
            daily = value["daily"]?.double.flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
            monthly = value["monthly"]?.double.flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
            review = (value["review"]?.int ?? 0) > 0
        }
    }

    let reported: Double
    let estimated: Double
    let priced: Int
    let unknown: Int
    let tokens: Int
    let scope: Scope
    let shared: Scope?

    init?(_ value: JSONValue?) {
        guard let value, let scope = Scope(value["scope"]),
              let reported = value["reported"]?.double, let estimated = value["estimated"]?.double,
              reported.isFinite, estimated.isFinite, reported >= 0, estimated >= 0 else { return nil }
        self.reported = reported
        self.estimated = estimated
        priced = max(0, value["priced"]?.int ?? 0)
        unknown = max(0, value["unknown"]?.int ?? 0)
        tokens = max(0, value["input"]?.int ?? 0) + max(0, value["output"]?.int ?? 0)
        self.scope = scope
        shared = Scope(value["shared"])
    }
}
