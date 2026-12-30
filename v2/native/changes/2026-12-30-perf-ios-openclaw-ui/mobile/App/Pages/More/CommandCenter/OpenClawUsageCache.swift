// Off-@MainActor (@concurrent) report parser, cached date formatting, and lazy Transferable export for OpenClaw Usage (I-14 / IP-3).

import Foundation
import SwiftUI
import UniformTypeIdentifiers

nonisolated struct OpenClawParsedUsageReport: Sendable {
    var avgLatencyMs: Int?
    var p95LatencyMs: Int?
    var messagesTotal: Int
    var messagesUser: Int
    var messagesAssistant: Int
    var messageErrors: Int
    var toolCallsTotal: Int
    var uniqueTools: Int
    var topTools: [OpenClawUsageBreakdownRow]
    var byAgent: [OpenClawUsageBreakdownRow]
    var byProvider: [OpenClawUsageBreakdownRow]
    var byChannel: [OpenClawUsageBreakdownRow]
    var byModel: [OpenClawUsageBreakdownRow]
    var byCreator: [OpenClawUsageCreatorRow]
    var availableAgents: [String]?
    var availableCreators: [OpenClawUsageCreatorRow]?
    var daily: [OpenClawUsageDayRow]
    var dailyDates: Set<String>
    var totalInput: Int
    var totalOutput: Int
    var totalCacheRead: Int
    var totalCacheWrite: Int
    var totalTokens: Int
    var totalCost: Double
    var parsedCustomStart: Date?
    var parsedCustomEnd: Date?
    var sessions: [OpenClawUsageSessionRow]
    var limitReached: Bool
    var sessionCount: Int
    var cacheStatusNote: String?

    // Pre-computed derived analytics (zero recomputation in SwiftUI body)
    var hasDailyBreakdown: Bool
    var throughput: Int?
    var peakErrorDays: [OpenClawUsageBreakdownRow]
    var weekdays: [Int]
    var hours: [Int]
    var errorHours: [Int]
    var channelChoices: [String]
    var providerChoices: [String]
    var modelChoices: [String]
    var toolChoices: [String]
}

/// Lazy Transferable wrapper for Usage ShareLink items: does NOT evaluate `filteredSessions` or build CSV/JSON during SwiftUI `body`.
nonisolated struct OpenClawLazyUsageExport: Transferable, Sendable {
    var name: String
    var buildAsync: @Sendable () async -> Data

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(exportedContentType: .data) { item in
            let data = await item.buildAsync()
            let url = FileManager.default.temporaryDirectory.appendingPathComponent(item.name)
            try data.write(to: url, options: .atomic)
            return SentTransferredFile(url)
        }
    }
}

enum OpenClawUsageParser {
    /// Parses a `sessions.usage` payload (up to 1,000 sessions + 365+ daily rows) off `@MainActor`
    /// using a single local `DateFormatter` instance and precomputing all summary/chart/facet caches.
    @concurrent
    static func parseReport(
        _ res: JSONValue,
        selectedRange: String,
        selectedAgent: String,
        selectedCreator: String,
        utc: Bool,
        timeZoneIdentifier: String
    ) async -> OpenClawParsedUsageReport {
        let tz = utc ? TimeZone.gmt : (TimeZone(identifier: timeZoneIdentifier) ?? .current)
        let dayFmt = DateFormatter()
        dayFmt.locale = Locale(identifier: "en_US_POSIX")
        dayFmt.timeZone = tz
        dayFmt.dateFormat = "yyyy-MM-dd"

        func parseDay(_ text: String) -> Date? { dayFmt.date(from: text) }

        let totals = res["totals"]
        let agg = res["aggregates"]
        let avgLatencyMs = agg?["latency"]?["avgMs"]?.int
        let p95LatencyMs = agg?["latency"]?["p95Ms"]?.int

        let msgs = agg?["messages"]
        let messagesTotal = msgs?["total"]?.int ?? 0
        let messagesUser = msgs?["user"]?.int ?? 0
        let messagesAssistant = msgs?["assistant"]?.int ?? 0
        let messageErrors = msgs?["errors"]?.int ?? 0
        let tools = agg?["tools"]
        let toolCallsTotal = tools?["totalCalls"]?.int ?? msgs?["toolCalls"]?.int ?? 0
        let uniqueTools = tools?["uniqueTools"]?.int ?? 0
        let topTools: [OpenClawUsageBreakdownRow] = (tools?["tools"]?.array ?? []).enumerated().compactMap { idx, row in
            guard let name = RosterText.trimmed(row["name"]) else { return nil }
            return OpenClawUsageBreakdownRow(id: "\(idx)-\(name)", label: name, tokens: row["count"]?.int ?? 0, cost: nil, count: row["count"]?.int)
        }
        .sorted { $0.tokens > $1.tokens }

        let byAgent = parseBreakdown(agg?["byAgent"]?.array ?? [], labelKey: "agentId")
        let byProvider = parseBreakdown(agg?["byProvider"]?.array ?? [], labelKey: "provider")
        let byChannel = parseBreakdown(agg?["byChannel"]?.array ?? [], labelKey: "channel")
        let byModel = parseBreakdown(agg?["byModel"]?.array ?? [], labelKey: "model")

        func parseCreator(_ row: JSONValue) -> OpenClawUsageCreatorRow? {
            guard let key = RosterText.trimmed(row["key"]) else { return nil }
            let rowTotals = row["totals"]
            let actor = row["actor"]
            let label = RosterText.trimmed(actor?["label"]) ?? RosterText.trimmed(actor?["name"])
                ?? RosterText.trimmed(actor?["id"]) ?? (key.hasPrefix("[") ? "Unknown" : key)
            return OpenClawUsageCreatorRow(
                key: key,
                label: label,
                tokens: tokenCount(rowTotals),
                cost: rowTotals?["totalCost"]?.double,
                sessions: row["sessionCount"]?.int ?? 0
            )
        }

        let byCreator = (agg?["byCreator"]?.array ?? []).compactMap { parseCreator($0) }.sorted { $0.tokens > $1.tokens }
        let availableAgents: [String]? = selectedAgent == "all" ? byAgent.map(\.label) : nil
        let availableCreators: [OpenClawUsageCreatorRow]?
        if let options = res["creatorOptions"]?.array {
            availableCreators = options.compactMap { parseCreator($0) }
        } else if selectedCreator == "all" {
            availableCreators = byCreator
        } else {
            availableCreators = nil
        }

        var days: [String: OpenClawUsageDayRow] = [:]
        var parsedDateCache: [String: Date] = [:]
        func cachedDay(_ dateStr: String) -> Date? {
            if let hit = parsedDateCache[dateStr] { return hit }
            guard let parsed = parseDay(dateStr) else { return nil }
            parsedDateCache[dateStr] = parsed
            return parsed
        }

        for row in res["costDaily"]?.array ?? agg?["costDaily"]?.array ?? [] {
            guard let date = RosterText.trimmed(row["date"]), let day = cachedDay(date) else { continue }
            var item = OpenClawUsageDayRow(date: date, day: day)
            item.input = row["input"]?.int ?? 0
            item.output = row["output"]?.int ?? 0
            item.cacheRead = row["cacheRead"]?.int ?? 0
            item.cacheWrite = row["cacheWrite"]?.int ?? 0
            item.totalTokens = row["totalTokens"]?.int ?? (item.input + item.output + item.cacheRead + item.cacheWrite)
            item.cost = row["totalCost"]?.double ?? 0
            days[date] = item
        }
        for row in agg?["daily"]?.array ?? [] {
            guard let date = RosterText.trimmed(row["date"]), let day = cachedDay(date) else { continue }
            var item = days[date] ?? OpenClawUsageDayRow(date: date, day: day)
            if item.input + item.output + item.cacheRead + item.cacheWrite == 0 {
                item.input = row["input"]?.int ?? 0
                item.output = row["output"]?.int ?? 0
                item.cacheRead = row["cacheRead"]?.int ?? 0
                item.cacheWrite = row["cacheWrite"]?.int ?? 0
            }
            if item.totalTokens == 0 { item.totalTokens = row["tokens"]?.int ?? tokenCount(row) }
            if item.cost == 0 { item.cost = row["cost"]?.double ?? 0 }
            item.messages = row["messages"]?.int ?? 0
            item.toolCalls = row["toolCalls"]?.int ?? 0
            item.errors = row["errors"]?.int ?? 0
            days[date] = item
        }
        let daily = days.values.sorted { $0.date < $1.date }
        let dailyDates = Set(days.keys)

        let totalInput = totals?["input"]?.int ?? daily.reduce(0) { $0 + $1.input }
        let totalOutput = totals?["output"]?.int ?? daily.reduce(0) { $0 + $1.output }
        let totalCacheRead = totals?["cacheRead"]?.int ?? daily.reduce(0) { $0 + $1.cacheRead }
        let totalCacheWrite = totals?["cacheWrite"]?.int ?? daily.reduce(0) { $0 + $1.cacheWrite }
        let byType = totalInput + totalOutput + totalCacheRead + totalCacheWrite
        let totalTokens = totals?["totalTokens"]?.int ?? (byType > 0 ? byType : daily.reduce(0) { $0 + $1.totalTokens })
        let totalCost = totals?["totalCost"]?.double ?? daily.reduce(0) { $0 + $1.cost }

        var parsedCustomStart: Date?
        var parsedCustomEnd: Date?
        if selectedRange != "custom" {
            parsedCustomEnd = res["endDate"]?.string.flatMap { cachedDay($0) }
            parsedCustomStart = selectedRange == "all" ? daily.first?.day : res["startDate"]?.string.flatMap { cachedDay($0) }
        }

        let rawRows = res["sessions"]?.array ?? []
        let limitReached = res["sessionsLimitReached"]?.bool ?? (rawRows.count >= 1000)
        let sessions = rawRows.compactMap { parseSession($0) }
            .sorted { ($0.cost ?? 0, $0.tokens) > ($1.cost ?? 0, $1.tokens) }
        let sessionCount = agg?["sessionCount"]?.int ?? sessions.count

        let cache = res["cacheStatus"] ?? agg?["cacheStatus"]
        let incomplete = ["stale", "partial", "warming", "paused"].contains(cache?["status"]?.string ?? "")
            || (cache?["pendingFiles"]?.int ?? 0) > 0 || sessions.contains(where: \.computing)
            || ["stale", "paused", "warming"].contains { cache?[$0]?.bool == true }
        let cacheStatusNote = incomplete ? RosterText.trimmed(cache?["message"])
            ?? "Usage is still being calculated. Refresh for the latest totals." : nil

        let derived = computeDerived(daily: daily, sessions: sessions, utc: utc, timeZone: tz)

        return OpenClawParsedUsageReport(
            avgLatencyMs: avgLatencyMs,
            p95LatencyMs: p95LatencyMs,
            messagesTotal: messagesTotal,
            messagesUser: messagesUser,
            messagesAssistant: messagesAssistant,
            messageErrors: messageErrors,
            toolCallsTotal: toolCallsTotal,
            uniqueTools: uniqueTools,
            topTools: topTools,
            byAgent: byAgent,
            byProvider: byProvider,
            byChannel: byChannel,
            byModel: byModel,
            byCreator: byCreator,
            availableAgents: availableAgents,
            availableCreators: availableCreators,
            daily: daily,
            dailyDates: dailyDates,
            totalInput: totalInput,
            totalOutput: totalOutput,
            totalCacheRead: totalCacheRead,
            totalCacheWrite: totalCacheWrite,
            totalTokens: totalTokens,
            totalCost: totalCost,
            parsedCustomStart: parsedCustomStart,
            parsedCustomEnd: parsedCustomEnd,
            sessions: sessions,
            limitReached: limitReached,
            sessionCount: sessionCount,
            cacheStatusNote: cacheStatusNote,
            hasDailyBreakdown: derived.hasDailyBreakdown,
            throughput: derived.throughput,
            peakErrorDays: derived.peakErrorDays,
            weekdays: derived.weekdays,
            hours: derived.hours,
            errorHours: derived.errorHours,
            channelChoices: derived.channelChoices,
            providerChoices: derived.providerChoices,
            modelChoices: derived.modelChoices,
            toolChoices: derived.toolChoices
        )
    }

    nonisolated static func computeDerived(
        daily: [OpenClawUsageDayRow],
        sessions: [OpenClawUsageSessionRow],
        utc: Bool,
        timeZone: TimeZone
    ) -> (
        hasDailyBreakdown: Bool,
        throughput: Int?,
        peakErrorDays: [OpenClawUsageBreakdownRow],
        weekdays: [Int],
        hours: [Int],
        errorHours: [Int],
        channelChoices: [String],
        providerChoices: [String],
        modelChoices: [String],
        toolChoices: [String]
    ) {
        let activeDays = daily.filter { $0.totalTokens > 0 }
        let hasDailyBreakdown = !activeDays.isEmpty && activeDays.allSatisfy {
            $0.input > 0 || $0.output > 0 || $0.cacheRead > 0 || $0.cacheWrite > 0
        }

        let peakErrorDays = daily.filter { $0.errors > 0 }.sorted { $0.errors > $1.errors }
            .map { OpenClawUsageBreakdownRow(id: $0.date, label: $0.date, tokens: $0.errors, cost: nil, count: $0.errors) }

        var timedMs = 0.0
        var timedTokens = 0.0
        var weekdays = Array(repeating: 0, count: 7)
        var hours = Array(repeating: 0, count: 24)
        var errorHours = Array(repeating: 0, count: 24)
        var channels = Set<String>()
        var providers = Set<String>()
        var models = Set<String>()
        var tools = Set<String>()

        var calendar = Calendar.current
        calendar.timeZone = utc ? TimeZone.gmt : timeZone

        for session in sessions {
            if let dur = session.durationMs, dur > 0, !session.computing {
                timedMs += dur
                timedTokens += Double(session.tokens)
            }
            if let seen = session.lastSeen {
                let parts = calendar.dateComponents([.weekday, .hour], from: seen)
                if let weekday = parts.weekday, (1...7).contains(weekday) { weekdays[weekday - 1] += session.tokens }
                if let hour = parts.hour, (0..<24).contains(hour) {
                    hours[hour] += session.tokens
                    errorHours[hour] += session.errorCount
                }
            }
            if let ch = session.channel { channels.insert(ch) }
            if let pr = session.provider { providers.insert(pr) }
            if let mo = session.model { models.insert(mo) }
            for t in session.tools { tools.insert(t) }
        }

        let minutes = timedMs / 60_000.0
        let throughput = minutes > 0 ? Int(exactly: (timedTokens / minutes).rounded()) : nil

        return (
            hasDailyBreakdown: hasDailyBreakdown,
            throughput: throughput,
            peakErrorDays: peakErrorDays,
            weekdays: weekdays,
            hours: hours,
            errorHours: errorHours,
            channelChoices: channels.sorted(),
            providerChoices: providers.sorted(),
            modelChoices: models.sorted(),
            toolChoices: tools.sorted()
        )
    }

    private nonisolated static func tokenCount(_ data: JSONValue?) -> Int {
        if let count = data?["totalTokens"]?.int { return count }
        return (data?["input"]?.int ?? 0)
            + (data?["output"]?.int ?? 0)
            + (data?["cacheRead"]?.int ?? 0)
            + (data?["cacheWrite"]?.int ?? 0)
    }

    private nonisolated static func contextTokens(_ weight: JSONValue?) -> Int? {
        guard let prompt = weight?["systemPrompt"]?["chars"]?.double else { return nil }
        let skills = weight?["skills"]?["promptChars"]?.double ?? 0
        let tools = (weight?["tools"]?["listChars"]?.double ?? 0) + (weight?["tools"]?["schemaChars"]?.double ?? 0)
        let files = (weight?["injectedWorkspaceFiles"]?.array ?? []).reduce(0.0) { total, file in
            file["injectionStatus"]?.string == "native_unverified" ? total : total + (file["injectedChars"]?.double ?? 0)
        }
        let sum = (prompt / 4).rounded() + (skills / 4).rounded() + (tools / 4).rounded() + (files / 4).rounded()
        return Int(exactly: sum)
    }

    private nonisolated static func parseSession(_ row: JSONValue) -> OpenClawUsageSessionRow? {
        guard let key = RosterText.trimmed(row["key"]), !key.isEmpty else { return nil }
        let u = row["usage"]
        func date(_ value: JSONValue?) -> Date? {
            OpenClawTranslation.unixSeconds(value).map { Date(timeIntervalSince1970: $0) }
        }
        var item = OpenClawUsageSessionRow(
            key: key,
            label: RosterText.trimmed(row["label"]) ?? OpenClawWorkspaceParser.fallbackDisplayName(forKey: key),
            agentId: RosterText.trimmed(row["agentId"]),
            model: RosterText.trimmed(row["model"]),
            tokens: tokenCount(u),
            cost: u?["totalCost"]?.double,
            messageCount: u?["messageCounts"]?["total"]?.int ?? 0,
            errorCount: u?["messageCounts"]?["errors"]?.int ?? 0,
            contextWeight: row["contextWeight"]?.double,
            contextTokens: contextTokens(row["contextWeight"]),
            computing: row["computing"]?.bool == true
        )
        item.provider = RosterText.trimmed(row["modelProvider"])
        item.channel = RosterText.trimmed(row["channel"])
        item.updatedAt = date(row["updatedAt"])
        item.firstActivity = date(u?["firstActivity"])
        item.lastActivity = date(u?["lastActivity"])
        item.durationMs = u?["durationMs"]?.double
        item.toolCalls = u?["toolUsage"]?["totalCalls"]?.int ?? 0
        item.tools = (u?["toolUsage"]?["tools"]?.array ?? []).compactMap { RosterText.trimmed($0["name"]) }
        var days = Set((u?["activityDates"]?.array ?? []).compactMap { RosterText.trimmed($0) })
        for field in ["dailyBreakdown", "dailyMessageCounts"] {
            days.formUnion((u?[field]?.array ?? []).compactMap { RosterText.trimmed($0["date"]) })
        }
        item.days = days.sorted()
        return item
    }

    private nonisolated static func parseBreakdown(_ rows: [JSONValue], labelKey: String) -> [OpenClawUsageBreakdownRow] {
        rows.enumerated().compactMap { idx, row in
            let label = RosterText.trimmed(row[labelKey] ?? row["name"] ?? row["id"]) ?? ""
            guard !label.isEmpty else { return nil }
            let totals = row["totals"] ?? row
            let tokens = tokenCount(totals)
            let cost = totals["totalCost"]?.double ?? row["cost"]?.double
            let count = row["count"]?.int ?? row["sessions"]?.int
            return OpenClawUsageBreakdownRow(id: "\(idx)-\(label)", label: label, tokens: tokens, cost: cost, count: count)
        }
        .sorted { $0.tokens > $1.tokens }
    }
}
