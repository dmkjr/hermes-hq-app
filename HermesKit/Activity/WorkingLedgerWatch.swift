// [working-ledger] Which chats run a turn right now, by the gateway's own word, for the Sessions list (tester,
// 2026-11-09: "The session is running and adding a skill from the marketplace but it isn't showing as running in the
// session list"). The list only knew the turns this app's sockets heard: a turn the messaging gateway runs (another
// bot's message, Telegram, Discord, a job's hand-off) said Working… only while its chat was open, and stopped saying it
// the moment you went back to the list; one started on the desktop, another phone, or before the app was relaunched
// never said it at all. The Hermes HQ add-on names them all: `GET sessions/working` (0.9.6+, the gateway's durable
// ledger) and `GET serve/working` (0.9.20+, the turns `hermes serve` runs in memory). While a list is on screen and the
// app is in front, both are read every few seconds; a route the add-on lacks is left alone for a while.

import Foundation

@MainActor final class WorkingLedgerWatch {
    nonisolated static let ledgerPath = ExternalTurn.ledgerPath
    nonisolated static let servePath = "/api/plugins/hermes-hq-push/serve/working"

    private let client: any GatewayClient
    /// How often the routes are read while active work is running (tests shorten it).
    var interval: Duration = .seconds(5)
    /// [battery] Slower backstop cadence while no chats are working or running background jobs.
    var idleInterval: Duration = .seconds(30)
    /// A route that answered 404 (an older add-on) or 503 (`serve/working` outside the serving process) is asked again
    /// after this long.
    var missingRecheck: TimeInterval = 600
    var now: () -> Date = { Date() }
    /// The stored ids changed (the Sessions rows' Working… follows).
    var onChange: (() -> Void)?

    /// Stored ids the gateway runs a turn in, as last read.
    private(set) var storedIds: Set<String> = []
    /// [roster-working] The bots whose chats `subagent.roster` is asked about ("" or "default" = the default bot).
    var profiles: () -> [String] = { [] }
    /// [v1.0.0] One live task inside `SubagentRosterEntry.tasks`.
    nonisolated struct SubagentRosterTask: Equatable, Hashable, Sendable, Identifiable {
        var subagentId: String
        var goal: String
        var status: String
        var startedAt: Double
        var id: String { subagentId }

        static func read(_ value: JSONValue) -> SubagentRosterTask? {
            guard let id = value["subagent_id"]?.string, !id.isEmpty else { return nil }
            return SubagentRosterTask(
                subagentId: id,
                goal: value["goal"]?.string ?? "",
                status: value["status"]?.string ?? "running",
                startedAt: value["started_at"]?.double ?? 0
            )
        }
    }

    nonisolated struct RosterWork: Equatable, Sendable {
        var subagents: Int
        var background: Int
        /// [v1.0.0] Active subagent task descriptors (`SubagentRosterEntry.tasks`).
        var tasks: [SubagentRosterTask] = []
    }

    /// [roster-working] Stored ids of chats holding a running background command or helper, by `subagent.roster`
    /// (Hermes core, the call Hermes Desktop's sidebar reads). A turn that ended leaves its background build running:
    /// the chat's own capsule said so, its row didn't (owner 2026-11-19, "it was working, but in my session list it
    /// did not say that it was working"). Not cut by `turnEnded`: the turn's end doesn't end its background work.
    private(set) var backgroundIds: Set<String> = []
    /// [roster-working] Helper and background-command counts by stored session id, for descriptive list rows.
    private(set) var rosterWork: [String: RosterWork] = [:]
    private var backgroundBy: [String: [String: RosterWork]] = [:]
    private var rosterMissingSince: Date?
    private var wanted = false
    private var loop: Task<Void, Never>?
    private var pokeTimer: Task<Void, Never>?
    private var lastReadAt: Date?
    private var lastRosterAt: ContinuousClock.Instant?
    private var rosterTask: Task<Void, Never>?
    private var reading = false
    private var pokeOwed = false
    /// Minimum spacing between `poke()`-triggered reads so rapid `sessions.changed` bursts don't storm the gateway.
    var pokeCooldown: TimeInterval = 2.0
    private var missingSince: [String: Date] = [:]
    /// Ids whose turn this app saw end, with when: a read that went out before then still names them, and is not believed.
    private var endedAt: [String: Date] = [:]

    init(client: any GatewayClient) { self.client = client }

    isolated deinit {
        rosterTask?.cancel()
        loop?.cancel()
        pokeTimer?.cancel()
    }

    /// A list is on screen with the app in front (true), or not: the reads start at once, or stop. What was read is
    /// kept meanwhile and read again as soon as it is wanted again.
    func setWanted(_ on: Bool) {
        guard wanted != on else { return }
        wanted = on
        loop?.cancel()
        loop = nil
        pokeTimer?.cancel()
        pokeTimer = nil
        rosterTask?.cancel(); rosterTask = nil
        lastRosterAt = nil
        reading = false
        pokeOwed = false
        guard on else { return }
        startLoop()
    }

    /// [battery] Wake the loop when `sessions.changed` arrives while idling at `idleInterval`, coalescing bursts to at
    /// most one read per `pokeCooldown` so multi-bot activity doesn't flood `sessions/working` + N `subagent.roster` RPCs.
    func poke() {
        guard wanted else { return }
        let cooldown = interval >= .seconds(1) ? pokeCooldown : 0
        if cooldown > 0, let last = lastReadAt {
            let elapsed = now().timeIntervalSince(last)
            if elapsed >= 0 && elapsed < cooldown {
                guard pokeTimer == nil else { return }
                let remaining = cooldown - elapsed
                pokeTimer = Task { [weak self] in
                    try? await Task.sleep(for: .seconds(remaining))
                    guard !Task.isCancelled, let self, self.wanted else { return }
                    self.pokeTimer = nil
                    self.restartLoopNow()
                }
                return
            }
        }
        restartLoopNow()
    }

    private func restartLoopNow() {
        pokeTimer?.cancel()
        pokeTimer = nil
        if reading { pokeOwed = true; return }
        loop?.cancel()
        loop = nil
        startLoop()
    }

    private func startLoop() {
        loop = Task { [weak self] in
            while !Task.isCancelled {
                guard let self, self.wanted else { return }
                let idle = self.storedIds.isEmpty && self.backgroundIds.isEmpty
                // Pokes can advance the ledger, but cannot restart a slow sweep.
                let cadence = idle && self.interval >= .seconds(1) ? max(self.interval, self.idleInterval) : self.interval
                if self.rosterTask == nil, self.lastRosterAt.map({ ContinuousClock.now - $0 >= cadence * 3 }) ?? true {
                    self.lastRosterAt = .now
                    self.rosterTask = Task { [weak self] in
                        guard let self, !Task.isCancelled else { return }
                        await self.readRoster()
                        if !Task.isCancelled { self.rosterTask = nil }
                    }
                }
                self.reading = true
                await self.readOnce(includeRoster: false)
                guard !Task.isCancelled else { return }
                self.reading = false
                if self.pokeOwed { self.pokeOwed = false; continue }
                let nowIdle = self.storedIds.isEmpty && self.backgroundIds.isEmpty
                let baseWait = (nowIdle && self.interval >= .seconds(1)) ? max(self.interval, self.idleInterval) : self.interval
                await PowerPolls.wait(baseWait, floor: .zero)
            }
        }
    }

    /// A turn of this app's ended in this chat (its own events said so): the row stops saying Working… now, not at the
    /// next read, and a read already in the air doesn't bring it back.
    func turnEnded(_ storedId: String) {
        endedAt[storedId] = now()
        // A failed poll must not resurrect a turn from either route's fallback.
        for path in [Self.ledgerPath, Self.servePath] { lastBy[path]?.remove(storedId) }
        if storedIds.remove(storedId) != nil { onChange?() }
    }

    func stop() {
        wanted = false
        loop?.cancel()
        loop = nil
        pokeTimer?.cancel()
        pokeTimer = nil
        rosterTask?.cancel(); rosterTask = nil
        backgroundBy = [:]
        lastBy = [:]
        if !storedIds.isEmpty || !backgroundIds.isEmpty || !rosterWork.isEmpty {
            storedIds = []; backgroundIds = []; rosterWork = [:]; onChange?()
        }
    }

    /// [roster-working] One `subagent.roster` read per bot: the chats holding a running background command or helper.
    /// A failed read keeps that bot's last word; a gateway without the call (-32601) is asked again after a while.
    private func readRoster() async {
        if let since = rosterMissingSince, now().timeIntervalSince(since) < missingRecheck { return }
        let names = Array(Set(profiles().map { $0.isEmpty ? "default" : $0 })).sorted()
        guard !names.isEmpty else { return }
        let current = Set(names)
        var next = backgroundBy.filter { current.contains($0.key) }
        let client = self.client
        var unsupported = false
        await withChildTasks(of: (String, [String: RosterWork]?, Bool).self) { group in
            var remaining = names.makeIterator()
            func add(_ name: String) {
                group.addTask {
                    let params: JSONValue = name == "default" ? .object([:]) : .object(["profile": .string(name)])
                    do {
                        let answer = try await client.call("subagent.roster", params, timeout: .seconds(10))
                        return (name, Self.rosterCounts(answer), false)
                    } catch { return (name, nil, (error as? RPCError)?.code == -32601) }
                }
            }
            for _ in 0..<min(2, names.count) { if let name = remaining.next() { add(name) } }
            while let (name, answer, missing) = await group.next() {
                if Task.isCancelled || missing {
                    unsupported = missing
                    group.cancelAll()
                    break
                }
                if let answer { next[name] = answer }
                if let name = remaining.next() { add(name) }
            }
        }
        guard !Task.isCancelled else { return }
        rosterMissingSince = unsupported ? now() : nil
        if unsupported { next.removeAll() }
        backgroundBy = next
        var merged: [String: RosterWork] = [:]
        for perProfile in next.values {
            for (sid, counts) in perProfile {
                if var existing = merged[sid] {
                    existing.subagents += counts.subagents
                    existing.background += counts.background
                    var seen = Set(existing.tasks.map(\.subagentId))
                    for task in counts.tasks where seen.insert(task.subagentId).inserted {
                        existing.tasks.append(task)
                    }
                    merged[sid] = existing
                } else {
                    merged[sid] = counts
                }
            }
        }
        let ids = Set(merged.keys)
        guard ids != backgroundIds || merged != rosterWork else { return }
        AppLog.trace("sessions", "working ledger: \(ids.count) chat(s) with background work")
        backgroundIds = ids
        rosterWork = merged
        onChange?()
    }

    /// `{"sessions": [{"session_id", "subagents", "background", "tasks": [...]}]}` → stored ids with live counts & tasks.
    nonisolated static func rosterCounts(_ json: JSONValue) -> [String: RosterWork] {
        var out: [String: RosterWork] = [:]
        for row in json["sessions"]?.array ?? [] {
            guard let id = row["session_id"]?.string, !id.isEmpty else { continue }
            let count = { (key: String) -> Int in
                if case .number(let n)? = row[key], n.isFinite, n > 0 { return Int(n.rounded(.down)) }
                return 0
            }
            let tasks = (row["tasks"]?.array ?? []).compactMap(SubagentRosterTask.read).filter {
                !["completed", "finished", "failed", "cancelled", "canceled", "interrupted", "done"].contains($0.status.lowercased())
            }
            let subagents = max(count("subagents"), tasks.count)
            let background = count("background")
            if subagents > 0 || background > 0 || !tasks.isEmpty {
                out[id] = RosterWork(subagents: subagents, background: background, tasks: tasks)
            }
        }
        return out
    }

    /// `{"sessions": [{"session_id", "subagents", "background"}]}` → the stored ids with either still running.
    nonisolated static func rosterIds(_ json: JSONValue) -> Set<String> {
        Set(rosterCounts(json).keys)
    }

    /// One read of both routes. Nil from a route means it wasn't read (missing, or failed): what it said last stays.
    func readOnce() async {
        await readOnce(includeRoster: true)
    }

    private func readOnce(includeRoster: Bool) async {
        let started = now()
        lastReadAt = started
        async let ledger = read(Self.ledgerPath)
        async let serve = read(Self.servePath)
        async let roster: Void = includeRoster ? readRoster() : ()
        let (fromLedger, fromServe, _) = await (ledger, serve, roster)
        guard !Task.isCancelled else { return }
        if fromLedger == nil && fromServe == nil { return }
        // Filter before caching so a superseded answer cannot return on a later failed poll.
        endedAt = endedAt.filter { now().timeIntervalSince($0.value) < 60 }
        for (path, answer) in [(Self.ledgerPath, fromLedger), (Self.servePath, fromServe)] {
            if let answer { lastBy[path] = answer.filter { id in endedAt[id].map { $0 < started } ?? true } }
        }
        let next = (lastBy[Self.ledgerPath] ?? []).union(lastBy[Self.servePath] ?? [])
        guard next != storedIds else { return }
        AppLog.trace("sessions", "working ledger: \(next.count) chat(s) running")
        storedIds = next
        onChange?()
    }

    private var lastBy: [String: Set<String>] = [:]

    private func read(_ path: String) async -> Set<String>? {
        if let since = missingSince[path], now().timeIntervalSince(since) < missingRecheck { return nil }
        do {
            let json = try await PagesREST.json(client, "GET", path, timeout: 10)
            missingSince[path] = nil
            return Self.ids(json)
        } catch {
            let status = PagesREST.status(error)
            if status == 404 || status == 503 {
                if missingSince[path] == nil { AppLog.trace("sessions", "working ledger: \(path) answered \(status ?? 0), asked again later") }
                missingSince[path] = now()
                lastBy[path] = nil
                return []
            }
            return nil
        }
    }

    /// Queued admissions reserve a chat but do not prove execution. Keep the
    /// send guard in ExternalTurn independent from the list's Working badge.
    nonisolated static func ids(_ json: JSONValue) -> Set<String> {
        Set((json["sessions"]?.array ?? []).compactMap { row -> String? in
            if row["kind"]?.string == "admission", row["status"]?.string == "queued" { return nil }
            guard let id = row["id"]?.string, !id.isEmpty else { return nil }
            return id
        })
    }
}
