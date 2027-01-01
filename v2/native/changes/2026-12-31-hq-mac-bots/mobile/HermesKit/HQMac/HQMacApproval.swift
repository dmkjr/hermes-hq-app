// What a Bot on the person's own Mac asks to do, and what became of an answer to it.
// Kept apart from every other approval in the app: alerts, voice, widgets, groups and the watch read those, never these.

import Foundation

nonisolated enum HQMacAnswer: String, Sendable, CaseIterable {
    case once = "allow-once"
    case chat = "allow-session"
    case deny

    var allows: Bool { self != .deny }
}

nonisolated struct HQMacApproval: Identifiable, Hashable, Sendable {
    struct Note: Hashable, Sendable {
        var sentence: String
        var name: String?
        var words: String { name.map { String(format: hqText(sentence), $0) } ?? hqText(sentence) }
    }

    var id: String
    /// Names exactly what the card shows. Without it the request can be read but not answered.
    var revision: String?
    var session: String
    var bot: String
    var title: String
    var reason: String
    var command: String
    var folder: String
    var notes: [Note]
    /// HQ offered these. Don't Allow is always there.
    var choices: [HQMacAnswer]
    /// A connected app would send or change something outside HQ: asked every time.
    var always: Bool
    var created: Double
    /// By this device's own clock.
    var expires: Double?
    /// The connection it was read on. An answer never travels on another one.
    var epoch: Int

    /// `macAhead`: how many ms the Mac's clock is ahead of this device's.
    init?(_ row: JSONValue, epoch: Int, macAhead: Double = 0) {
        guard let id = row["id"]?.nonEmptyString, let request = row["request"],
              let session = row["sessionKey"]?.nonEmptyString ?? request["sessionKey"]?.nonEmptyString else { return nil }
        self.id = id
        self.session = session
        revision = row["revision"]?.nonEmptyString
        bot = row["agentId"]?.string ?? ""
        title = request["title"]?.string ?? ""
        reason = request["description"]?.string ?? ""
        command = request["command"]?.string ?? ""
        folder = request["cwd"]?.string ?? ""
        notes = (request["notes"]?.array ?? []).compactMap { note in
            guard let sentence = note.array?.first?.nonEmptyString else { return nil }
            return Note(sentence: sentence, name: note.array?.dropFirst().first?.string)
        }
        always = request["always"]?.bool == true
        let offered = (row["allowedDecisions"]?.array ?? []).compactMap { $0.string.flatMap(HQMacAnswer.init) }
        let always = always
        choices = offered.filter { $0 != .deny && !(always && $0 == .chat) }
        created = row["createdAtMs"]?.double ?? 0
        expires = row["expiresAtMs"]?.double.map { $0 - macAhead }
        self.epoch = epoch
        // Nothing to read is nothing to allow.
        if title.isEmpty && command.isEmpty { choices = [] }
    }

    func isOpen(at now: Date = Date()) -> Bool { expires.map { $0 > now.timeIntervalSince1970 * 1000 } ?? true }
    func offers(_ answer: HQMacAnswer) -> Bool { revision != nil && (answer == .deny || choices.contains(answer)) }
}

/// How a request ended, as the Mac tells it.
nonisolated struct HQMacClosed: Hashable, Sendable {
    var id: String
    var answer: HQMacAnswer?
    var reason: String
    var name: String?
    var onPhone: Bool

    init?(_ details: JSONValue?, id: String) {
        guard let details, details["decision"] != nil || details["reason"] != nil else { return nil }
        self.id = id
        answer = details["decision"]?.string.flatMap(HQMacAnswer.init)
        reason = details["reason"]?.string ?? "answered"
        name = details["by"]?["name"]?.nonEmptyString
        onPhone = details["by"]?["kind"]?.string == "phone"
    }

    var allowed: Bool { reason == "answered" && answer?.allows == true }

    /// The Mac says the same sentences. Here they are in the phone's own language.
    var words: String {
        switch reason {
        case "expired": return hqText("This request expired.")
        case "wrote": return hqText("You replied instead.")
        case "stopped": return hqText("The reply was stopped, so this was not allowed.")
        default: break
        }
        guard let answer else { return hqText("This request is closed.") }
        if let name { return String(format: hqText(answer.allows ? "Already allowed on %@." : "Already declined on %@."), name) }
        return switch (answer.allows, onPhone) {
        case (true, true): hqText("Already allowed on your phone.")
        case (true, false): hqText("Already allowed on your Mac.")
        case (false, true): hqText("Already declined on your phone.")
        case (false, false): hqText("Already declined on your Mac.")
        }
    }
}

nonisolated enum HQMacAnswered: Hashable, Sendable {
    /// The Mac says this answer counts.
    case done
    /// Another answer came first, or the request is over.
    case closed(HQMacClosed)
    /// Nothing was decided. The person may answer again; the app never does it for them.
    case failed(String)
}

/// The open requests and the Bots a phone may only read, for one Mac.
nonisolated final class HQMacDesk: Sendable {
    private struct State {
        var open: [String: HQMacApproval] = [:]
        var closed: [String] = []
        var readOnly: Set<String> = []
        var macReadOnly = false
        var full = false
        var bots: [String: Row] = [:]
        var firstModel = ""
    }
    /// What the Mac last said about a Bot: its version, which every change names, and what it may do.
    private struct Row: Equatable {
        var revision: Int?
        var access: HQMacAccess?
    }
    /// The first Bot's model, "provider/model": what a new Bot starts with.
    var firstModel: String { state.value.firstModel }

    private let state = Locked(State())
    private let hub = Broadcast<String>()
    let projects = HQMacProjectList()
    let board = HQMacBoard()

    /// The chats whose requests changed ("" when it is about a Bot).
    func changes() -> AsyncStream<String> { hub.subscribe() }
    func finish() { hub.finish() }

    func approvals(session: String) -> [HQMacApproval] {
        state.value.open.values.filter { $0.session == session }
            .sorted { ($0.created, $0.id) < ($1.created, $1.id) }
    }
    func approval(_ id: String) -> HQMacApproval? { state.value.open[id] }
    var ids: Set<String> { Set(state.value.open.keys) }

    /// HQ on the Mac changes nothing now, so nothing is asked of it that it would refuse.
    var macReadOnly: Bool { state.value.macReadOnly }
    func setMacReadOnly(_ on: Bool) {
        let changed = state.mutate { state -> Bool in
            defer { state.macReadOnly = on }
            return state.macReadOnly != on
        }
        if changed { hub.yield("") }
    }

    /// This device may use Bots with Full access. An older Mac never says so.
    var full: Bool { state.value.full }
    func setFull(_ on: Bool) {
        let changed = state.mutate { state -> Bool in
            defer { state.full = on }
            return state.full != on
        }
        if changed { hub.yield("") }
    }

    func revision(of bot: String) -> Int? { state.value.bots[bot]?.revision }
    func access(of bot: String) -> HQMacAccess? { state.value.bots[bot]?.access }
    var botCount: Int { state.value.bots.count }
    /// Changed or read here: newer than the list, until it is read again.
    func note(bot: String, revision: Int?, access: HQMacAccess?) {
        let changed = state.mutate { state -> Bool in
            let was = state.bots[bot]
            if let revision { state.bots[bot, default: Row()].revision = revision }
            if let access { state.bots[bot, default: Row()].access = access }
            return state.bots[bot]?.access != was?.access
        }
        if changed { hub.yield("") }
    }
    func setBots(_ rows: [JSONValue]) {
        let bots = Dictionary(rows.compactMap { row in
            row["id"]?.nonEmptyString.map { ($0, Row(revision: row["revision"]?.int, access: row["access"]?.string.flatMap(HQMacAccess.init))) }
        }, uniquingKeysWith: { $1 })
        let changed = state.mutate { state -> Bool in
            defer { state.bots = bots; state.firstModel = rows.first?["model"]?["primary"]?.string ?? rows.first?["model"]?.string ?? "" }
            return state.bots.count != bots.count || state.bots.contains { bots[$0.key]?.access != $0.value.access }
        }
        if changed { hub.yield("") }
    }

    func isReadOnly(_ bot: String) -> Bool { state.value.readOnly.contains(bot) }

    func open(_ approval: HQMacApproval) {
        let changed = state.mutate { state -> Bool in
            // The list can be older than the news that a request closed.
            guard !state.closed.contains(approval.id), state.open[approval.id] != approval else { return false }
            state.open[approval.id] = approval
            return true
        }
        if changed { hub.yield(approval.session) }
    }

    @discardableResult
    func close(_ id: String) -> HQMacApproval? {
        let was = state.mutate { state -> HQMacApproval? in
            state.closed.append(id)
            if state.closed.count > 256 { state.closed.removeFirst() }
            return state.open.removeValue(forKey: id)
        }
        if let was { hub.yield(was.session) }
        return was
    }

    /// The Mac's list is complete: what was open before it was asked for and is not in it is over.
    @discardableResult
    func keep(_ listed: Set<String>, of known: Set<String>) -> [HQMacApproval] {
        known.subtracting(listed).compactMap { close($0) }
    }

    func setReadOnly(_ bots: Set<String>) {
        let changed = state.mutate { state -> Bool in
            defer { state.readOnly = bots }
            return state.readOnly != bots
        }
        if changed { hub.yield("") }
    }
}
