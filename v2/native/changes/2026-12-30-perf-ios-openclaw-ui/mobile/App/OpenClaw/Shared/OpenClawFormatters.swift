// Shared static @MainActor formatters for OpenClaw UI surfaces (I-36 / OC-13).
// Eliminates per-row / per-render DateFormatter, ISO8601DateFormatter, RelativeDateTimeFormatter, and ByteCountFormatter allocations,
// with bounded locale-aware caches so SwiftUI list redraws avoid repeated ICU formatting within the same render second.

import Foundation

@MainActor
enum OpenClawFormatters {
    private struct RelativeCacheKey: Hashable {
        let dateSec: Int64
        let nowSec: Int64
    }

    private static let maxCacheEntries = 256
    private static var cachedLocaleId: String = Locale.current.identifier
    private static var isoDateCache: [String: Date] = [:]
    private static var relativeAbbrevCache: [RelativeCacheKey: String] = [:]
    private static var memoryStrictCache: [Int64: String] = [:]
    private static var memoryCache: [Int64: String] = [:]
    private static var fileCache: [Int64: String] = [:]

    private static func syncLocaleCache() {
        let current = Locale.current.identifier
        if current != cachedLocaleId {
            cachedLocaleId = current
            relativeAbbrevCache.removeAll(keepingCapacity: true)
            memoryStrictCache.removeAll(keepingCapacity: true)
            memoryCache.removeAll(keepingCapacity: true)
            fileCache.removeAll(keepingCapacity: true)
        }
    }

    static let relativeAbbreviated: RelativeDateTimeFormatter = {
        let f = RelativeDateTimeFormatter()
        f.unitsStyle = .abbreviated
        return f
    }()

    static let relativeFull: RelativeDateTimeFormatter = {
        let f = RelativeDateTimeFormatter()
        f.unitsStyle = .full
        return f
    }()

    static let isoFractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    static let isoStandard: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()

    static let memoryBytesStrict: ByteCountFormatter = {
        let f = ByteCountFormatter()
        f.countStyle = .memory
        f.allowsNonnumericFormatting = false
        return f
    }()

    static let memoryBytes: ByteCountFormatter = {
        let f = ByteCountFormatter()
        f.countStyle = .memory
        return f
    }()

    static let fileBytes: ByteCountFormatter = {
        let f = ByteCountFormatter()
        f.countStyle = .file
        return f
    }()

    static let utcDay: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = .gmt
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    private static var dayFormattersByZone: [String: DateFormatter] = ["GMT": utcDay, "UTC": utcDay]

    static func dayFormatter(for timeZone: TimeZone) -> DateFormatter {
        let key = timeZone.identifier
        if let cached = dayFormattersByZone[key] { return cached }
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = timeZone
        f.dateFormat = "yyyy-MM-dd"
        if dayFormattersByZone.count > 16 {
            dayFormattersByZone = ["GMT": utcDay, "UTC": utcDay]
        }
        dayFormattersByZone[key] = f
        return f
    }

    static func parseISO8601(_ raw: String) -> Date? {
        if let cached = isoDateCache[raw] { return cached }
        let parsed = isoFractional.date(from: raw) ?? isoStandard.date(from: raw)
        if let parsed {
            if isoDateCache.count >= maxCacheEntries {
                isoDateCache.removeAll(keepingCapacity: true)
            }
            isoDateCache[raw] = parsed
        }
        return parsed
    }

    static func relativeAbbreviated(fromEpochMs ms: Double?, now: Date = Date()) -> String? {
        guard let ms, ms > 0 else { return nil }
        let secs = ms > 10_000_000_000 ? ms / 1000.0 : ms
        return relativeAbbreviated(from: Date(timeIntervalSince1970: secs), now: now)
    }

    static func relativeMs(_ ms: Double?, now: Date = Date()) -> String? {
        relativeAbbreviated(fromEpochMs: ms, now: now)
    }

    static func relativeAbbreviated(from date: Date, now: Date = Date()) -> String {
        let dSec = date.timeIntervalSince1970
        let nSec = now.timeIntervalSince1970
        guard dSec.isFinite, nSec.isFinite, abs(dSec) < 1e15, abs(nSec) < 1e15 else {
            return relativeAbbreviated.localizedString(for: date, relativeTo: now)
        }
        syncLocaleCache()
        let key = RelativeCacheKey(dateSec: Int64(dSec), nowSec: Int64(nSec))
        if let cached = relativeAbbrevCache[key] { return cached }
        let formatted = relativeAbbreviated.localizedString(for: date, relativeTo: now)
        if relativeAbbrevCache.count >= maxCacheEntries {
            relativeAbbrevCache.removeAll(keepingCapacity: true)
        }
        relativeAbbrevCache[key] = formatted
        return formatted
    }

    static func relative(to date: Date, now: Date = Date()) -> String {
        relativeAbbreviated(from: date, now: now)
    }

    nonisolated static func isoDay(_ date: Date, timeZone: TimeZone) -> String {
        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = timeZone
        let comps = cal.dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", comps.year ?? 0, comps.month ?? 0, comps.day ?? 0)
    }

    static func memorySizeStrict(_ value: Double) -> String {
        guard value.isFinite, value >= 0, let exact = SafeInt.exact(value) else { return "?" }
        return memorySizeStrict(Int64(exact))
    }

    static func memorySizeStrict(_ bytes: Int64) -> String {
        syncLocaleCache()
        if let cached = memoryStrictCache[bytes] { return cached }
        let formatted = memoryBytesStrict.string(fromByteCount: bytes)
        if memoryStrictCache.count >= maxCacheEntries {
            memoryStrictCache.removeAll(keepingCapacity: true)
        }
        memoryStrictCache[bytes] = formatted
        return formatted
    }

    static func memorySize(_ bytes: Int64) -> String {
        syncLocaleCache()
        if let cached = memoryCache[bytes] { return cached }
        let formatted = memoryBytes.string(fromByteCount: bytes)
        if memoryCache.count >= maxCacheEntries {
            memoryCache.removeAll(keepingCapacity: true)
        }
        memoryCache[bytes] = formatted
        return formatted
    }

    static func fileSize(_ bytes: Int64) -> String {
        syncLocaleCache()
        if let cached = fileCache[bytes] { return cached }
        let formatted = fileBytes.string(fromByteCount: bytes)
        if fileCache.count >= maxCacheEntries {
            fileCache.removeAll(keepingCapacity: true)
        }
        fileCache[bytes] = formatted
        return formatted
    }
}
