import Foundation
import Synchronization

/// Reusable cached formatters so hot SwiftUI view bodies and list rows never allocate
/// `DateFormatter` / `ISO8601DateFormatter` / `RelativeDateTimeFormatter` per render.
nonisolated enum CachedFormatters {
    private static let lock = Mutex(())

    // Protected by `lock` because Foundation formatters are not thread-safe.
    private nonisolated(unsafe) static let isoFractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    private nonisolated(unsafe) static let isoStandard: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()

    private nonisolated(unsafe) static let localClock: DateFormatter = {
        let f = DateFormatter()
        f.dateStyle = .none
        f.timeStyle = .short
        return f
    }()

    private nonisolated(unsafe) static let shortDateTime: DateFormatter = {
        let f = DateFormatter()
        f.dateStyle = .short
        f.timeStyle = .short
        return f
    }()

    private nonisolated(unsafe) static let monthDay: DateFormatter = {
        let f = DateFormatter()
        f.setLocalizedDateFormatFromTemplate("MMMd")
        return f
    }()

    private nonisolated(unsafe) static let monthDayYear: DateFormatter = {
        let f = DateFormatter()
        f.setLocalizedDateFormatFromTemplate("yMMMd")
        return f
    }()

    private nonisolated(unsafe) static let relativeFull: RelativeDateTimeFormatter = {
        let f = RelativeDateTimeFormatter()
        f.unitsStyle = .full
        return f
    }()

    private nonisolated(unsafe) static let relativeShort: RelativeDateTimeFormatter = {
        let f = RelativeDateTimeFormatter()
        f.unitsStyle = .short
        return f
    }()

    private nonisolated(unsafe) static let relativeAbbreviated: RelativeDateTimeFormatter = {
        let f = RelativeDateTimeFormatter()
        f.unitsStyle = .abbreviated
        return f
    }()

    private nonisolated(unsafe) static var weekdayByKey: [String: DateFormatter] = [:]
    private nonisolated(unsafe) static var utcClockByLocale: [String: DateFormatter] = [:]
    private nonisolated(unsafe) static var connectedDateByKey: [String: DateFormatter] = [:]
    private nonisolated(unsafe) static var goalDateByKey: [String: DateFormatter] = [:]

    private nonisolated(unsafe) static let utcGregorian: Calendar = {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: 0)!
        return cal
    }()

    private nonisolated(unsafe) static let goalNumberFormatter: NumberFormatter = {
        let f = NumberFormatter()
        f.numberStyle = .decimal
        f.maximumFractionDigits = 2
        f.locale = Locale(identifier: "en_US")
        return f
    }()

    static func parseISO8601(_ raw: String) -> Date? {
        lock.withLock { _ in
            isoFractional.date(from: raw) ?? isoStandard.date(from: raw)
        }
    }

    static func formatClock(hour: Int, minute: Int, calendar: Calendar = .current) -> String {
        let h = max(0, min(23, hour))
        let m = max(0, min(59, minute))
        return lock.withLock { _ in
            var comps = DateComponents()
            comps.hour = h
            comps.minute = m
            let date = calendar.date(from: comps) ?? Date()
            localClock.calendar = calendar
            localClock.timeZone = calendar.timeZone
            return localClock.string(from: date)
        }
    }

    static func formatClockUTC(hour: Int, minute: Int, locale: Locale = .current) -> String? {
        lock.withLock { _ in
            guard let date = utcGregorian.date(from: DateComponents(year: 2026, month: 1, day: 5, hour: hour, minute: minute)) else {
                return nil
            }
            let key = locale.identifier
            let f: DateFormatter
            if let cached = utcClockByLocale[key] {
                f = cached
            } else {
                if utcClockByLocale.count >= 16 { utcClockByLocale.removeAll(keepingCapacity: true) }
                let created = DateFormatter()
                created.locale = locale
                created.calendar = utcGregorian
                created.timeZone = utcGregorian.timeZone
                created.setLocalizedDateFormatFromTemplate("jmm")
                utcClockByLocale[key] = created
                f = created
            }
            return f.string(from: date).replacingOccurrences(of: "\u{202F}", with: " ")
        }
    }

    static func formatWeekday(_ date: Date, zone: TimeZone, locale: Locale = .current) -> String {
        lock.withLock { _ in
            let key = "\(locale.identifier)|\(zone.identifier)"
            let f: DateFormatter
            if let cached = weekdayByKey[key] {
                f = cached
            } else {
                if weekdayByKey.count >= 24 { weekdayByKey.removeAll(keepingCapacity: true) }
                let created = DateFormatter()
                created.locale = locale
                created.timeZone = zone
                created.setLocalizedDateFormatFromTemplate("EEEE")
                weekdayByKey[key] = created
                f = created
            }
            return f.string(from: date)
        }
    }

    static func formatConnectedDate(_ date: Date, short: Bool, locale: Locale = .current) -> String {
        lock.withLock { _ in
            let template = short ? "MMMd" : "MMMdyyyy"
            let key = "\(locale.identifier)|\(template)"
            let f: DateFormatter
            if let cached = connectedDateByKey[key] {
                f = cached
            } else {
                if connectedDateByKey.count >= 24 { connectedDateByKey.removeAll(keepingCapacity: true) }
                let created = DateFormatter()
                created.locale = locale
                created.setLocalizedDateFormatFromTemplate(template)
                connectedDateByKey[key] = created
                f = created
            }
            return f.string(from: date)
        }
    }

    static func formatGoalNumber(_ value: Double) -> String {
        lock.withLock { _ in
            goalNumberFormatter.string(from: NSNumber(value: value)) ?? String(value)
        }
    }

    static func formatGoalTemplate(_ date: Date, template: String, calendar: Calendar) -> String {
        lock.withLock { _ in
            let locale = calendar.locale ?? .current
            let key = "\(calendar.identifier)|\(calendar.timeZone.identifier)|\(locale.identifier)|\(template)"
            let f: DateFormatter
            if let cached = goalDateByKey[key] {
                f = cached
            } else {
                if goalDateByKey.count >= 24 { goalDateByKey.removeAll(keepingCapacity: true) }
                let created = DateFormatter()
                created.calendar = calendar
                created.timeZone = calendar.timeZone
                created.locale = locale
                created.setLocalizedDateFormatFromTemplate(template)
                goalDateByKey[key] = created
                f = created
            }
            return f.string(from: date)
        }
    }

    static func formatShortDateTime(_ date: Date) -> String {
        lock.withLock { _ in shortDateTime.string(from: date) }
    }

    static func formatMonthDay(_ date: Date, includeYear: Bool) -> String {
        lock.withLock { _ in
            (includeYear ? monthDayYear : monthDay).string(from: date)
        }
    }

    static func formatRelativeFull(_ date: Date, to now: Date = Date()) -> String {
        lock.withLock { _ in relativeFull.localizedString(for: date, relativeTo: now) }
    }

    static func formatRelativeShort(_ date: Date, to now: Date = Date()) -> String {
        lock.withLock { _ in relativeShort.localizedString(for: date, relativeTo: now) }
    }

    static func formatRelativeAbbreviated(_ date: Date, to now: Date = Date()) -> String {
        lock.withLock { _ in relativeAbbreviated.localizedString(for: date, relativeTo: now) }
    }
}
