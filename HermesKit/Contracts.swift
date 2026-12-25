// Shared contracts for milestone 1. Every module codes against these types; change them only in integration.
// Protocol facts: docs/spec/*.md. Default actor isolation is MainActor (project setting); network-facing
// types below are explicitly `nonisolated` so they can be used from any context.

import Foundation

// MARK: - JSON

/// Loosely typed JSON for gateway payloads (Hermes adds fields freely; decode strictly only where needed).
nonisolated enum JSONValue: Codable, Sendable, Hashable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([JSONValue].self) { self = .array(a) }
        else { self = .object(try c.decode([String: JSONValue].self)) }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let b): try c.encode(b)
        case .number(let n):
            if n.rounded() == n, abs(n) < 9.007e15 { try c.encode(Int64(n)) } else { try c.encode(n) }
        case .string(let s): try c.encode(s)
        case .array(let a): try c.encode(a)
        case .object(let o): try c.encode(o)
        }
    }

    subscript(key: String) -> JSONValue? { if case .object(let o) = self { return o[key] } else { return nil } }
    subscript(index: Int) -> JSONValue? {
        if case .array(let a) = self, a.indices.contains(index) { return a[index] } else { return nil }
    }
    var string: String? { if case .string(let s) = self { return s } else { return nil } }
    var double: Double? {
        switch self { case .number(let n): return n; case .string(let s): return Double(s); default: return nil }
    }
    /// nil for NaN, ±inf and values past Int's range ("1e400", "nan" in a string): `Int(Double)` traps on those.
    var int: Int? { double.flatMap { $0.isFinite && abs($0) < 9.2e18 ? Int($0) : nil } }
    var bool: Bool? { if case .bool(let b) = self { return b } else { return nil } }
    var array: [JSONValue]? { if case .array(let a) = self { return a } else { return nil } }
    var object: [String: JSONValue]? { if case .object(let o) = self { return o } else { return nil } }
    var isNull: Bool { if case .null = self { return true } else { return false } }

    /// Decode raw JSON bytes. Throws on invalid JSON.
    static func parse(_ data: Data) throws -> JSONValue { try JSONDecoder().decode(JSONValue.self, from: data) }
    func encoded() throws -> Data { try JSONEncoder().encode(self) }
}

extension JSONValue: ExpressibleByStringLiteral, ExpressibleByIntegerLiteral, ExpressibleByBooleanLiteral,
    ExpressibleByDictionaryLiteral, ExpressibleByArrayLiteral, ExpressibleByFloatLiteral, ExpressibleByNilLiteral {
    nonisolated init(stringLiteral v: String) { self = .string(v) }
    nonisolated init(integerLiteral v: Int) { self = .number(Double(v)) }
    nonisolated init(floatLiteral v: Double) { self = .number(v) }
    nonisolated init(booleanLiteral v: Bool) { self = .bool(v) }
    nonisolated init(nilLiteral: ()) { self = .null }
    nonisolated init(dictionaryLiteral elements: (String, JSONValue)...) {
        self = .object(Dictionary(elements, uniquingKeysWith: { _, b in b }))
    }
    nonisolated init(arrayLiteral elements: JSONValue...) { self = .array(elements) }
}

// MARK: - Accounts and connection (owner: Net)

/// Which agent gateway runtime an account speaks to.
nonisolated enum GatewayEngine: String, Codable, Sendable, Hashable {
    case hermes
    case openclaw

    var displayName: String {
        switch self {
        case .hermes: "Hermes"
        case .openclaw: "OpenClaw"
        }
    }
}

/// Feature flags advertised by a `GatewayClient` so the UI and stores cleanly gate engine-specific surfaces
/// instead of failing against unsupported routes or RPC methods.
nonisolated struct GatewayCapabilities: OptionSet, Sendable, Hashable {
    let rawValue: UInt64

    static let profiles          = Self(rawValue: 1 << 0)
    static let sessions          = Self(rawValue: 1 << 1)
    static let chat              = Self(rawValue: 1 << 2)
    static let execApprovals     = Self(rawValue: 1 << 3)
    static let inlineAttachments = Self(rawValue: 1 << 4)
    static let fileStaging       = Self(rawValue: 1 << 5)
    static let clarifyQuestions  = Self(rawValue: 1 << 6)
    static let passwordVault     = Self(rawValue: 1 << 7)
    static let voiceTalk         = Self(rawValue: 1 << 8)
    static let watchBrowser      = Self(rawValue: 1 << 9)
    static let botScreen         = Self(rawValue: 1 << 10)
    static let terminal          = Self(rawValue: 1 << 11)
    static let groupRooms        = Self(rawValue: 1 << 12)
    static let kanban            = Self(rawValue: 1 << 13)
    static let proactivity       = Self(rawValue: 1 << 14)
    static let pushRelay         = Self(rawValue: 1 << 15)
    static let hermesUpdate      = Self(rawValue: 1 << 16)
    static let uiPreferencesSync = Self(rawValue: 1 << 17)
    static let profileConfigure  = Self(rawValue: 1 << 18)
    static let diagnosticsUpload = Self(rawValue: 1 << 19)
    static let parkedProbe       = Self(rawValue: 1 << 20)
    static let cronJobs          = Self(rawValue: 1 << 21)
    static let skills            = Self(rawValue: 1 << 22)
    static let configEdit        = Self(rawValue: 1 << 23)
    static let channels          = Self(rawValue: 1 << 24)
    static let workspaceFiles    = Self(rawValue: 1 << 25)
    static let composio          = Self(rawValue: 1 << 26)
    static let starMap           = Self(rawValue: 1 << 27)
    static let previewTabs       = Self(rawValue: 1 << 28)

    static let allHermes: Self = [
        .profiles, .sessions, .chat, .execApprovals, .inlineAttachments, .fileStaging,
        .clarifyQuestions, .passwordVault, .voiceTalk, .watchBrowser, .botScreen, .terminal,
        .groupRooms, .kanban, .proactivity, .pushRelay, .hermesUpdate, .uiPreferencesSync,
        .profileConfigure, .diagnosticsUpload, .parkedProbe, .cronJobs, .skills, .configEdit,
        .channels, .workspaceFiles, .composio, .starMap, .previewTabs,
    ]

    /// Capabilities supported out of the box against a stock OpenClaw gateway (no server plugin required).
    static let openClawStock: Self = [
        .profiles, .profileConfigure, .sessions, .chat, .execApprovals, .inlineAttachments,
        .cronJobs, .skills, .channels, .configEdit, .workspaceFiles, .voiceTalk,
    ]
}

/// One saved gateway sign-in (spec 01 §2.1, §2.4.1). Secrets (cookies, bearer pairs) live in the Keychain, never here.
nonisolated struct GatewayAccount: Codable, Sendable, Hashable, Identifiable {
    enum Kind: String, Codable, Sendable { case password, nous, openclaw }
    var id: String               // stable key, e.g. "<normalized base URL>|<username>" or "nous:<user id>@<base>"
    var baseURL: URL             // normalized, no trailing slash
    var kind: Kind
    var username: String?        // password accounts only; never shown for Nous ("Nous account")
    var label: String            // human label for the gateway (host name)
    /// [own-login] `.nous` accounts signed in with the gateway's own login provider instead (self-hosted OIDC): its
    /// name on the wire. nil for Nous and for password accounts.
    var provider: String? = nil
    /// Which gateway runtime this account speaks to. Defaults to `.hermes` for existing saved records.
    var engine: GatewayEngine = .hermes

    init(id: String, baseURL: URL, kind: Kind, username: String?, label: String, provider: String? = nil,
         engine: GatewayEngine? = nil) {
        self.id = id
        self.baseURL = baseURL
        self.kind = kind
        self.username = username
        self.label = label
        self.provider = provider
        self.engine = engine ?? (kind == .openclaw ? .openclaw : .hermes)
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        baseURL = try c.decode(URL.self, forKey: .baseURL)
        kind = try c.decode(Kind.self, forKey: .kind)
        username = try c.decodeIfPresent(String.self, forKey: .username)
        label = try c.decode(String.self, forKey: .label)
        provider = try c.decodeIfPresent(String.self, forKey: .provider)
        engine = try c.decodeIfPresent(GatewayEngine.self, forKey: .engine) ?? (kind == .openclaw ? .openclaw : .hermes)
    }

    /// Signed in in the browser with the gateway's own login provider, not Nous.
    var usesOwnLogin: Bool { kind == .nous && provider != nil && provider != "nous" }
    /// True when this account targets an OpenClaw gateway.
    var isOpenClaw: Bool { engine == .openclaw || kind == .openclaw }
}

nonisolated enum ConnectionState: Sendable, Equatable {
    case connecting
    case ready
    case reconnecting(attempt: Int)
    case offline(reason: String)
    case signedOut(reason: String)   // session ended (401 after refresh, revoked): show sign-in again
}

/// A gateway event frame: {"method":"event","params":{type, session_id, payload?, seq?}} (spec 01 §11.4).
nonisolated struct GatewayEvent: Sendable {
    var type: String
    var sessionId: String            // runtime id (8 hex) or "" for broadcasts
    var seq: Int?
    var payload: JSONValue           // .null when absent
    /// [presence] Delivered by a reconnect's (or a gap repair's) catch-up, not as it happened: old news (spec 3x-presence §3.4).
    var replayed = false
    /// [authority] The turn this frame belongs to (`execution_generation`, sent by a gateway-hosted Hermes's session authority).
    var generation: Int? = nil
    /// Authority events may settle a queued input while another turn is still running.
    var admissionId: String? = nil
}

/// Structured OpenClaw Protocol v4 error metadata attached to `RPCError` without altering `data` or conforming
/// `RPCError` to `LocalizedError` (Hermes curated error copy relies on `RPCError` not being a `LocalizedError`).
nonisolated struct OpenClawErrorMeta: Sendable, Equatable, Hashable {
    var code: String?
    var detailCode: String?
    var retryable: Bool = false
    var retryAfterMs: Int? = nil
}

nonisolated struct RPCError: Error, Sendable, CustomStringConvertible {
    var code: Int
    var message: String
    var data: JSONValue?
    var openClaw: OpenClawErrorMeta? = nil
    var description: String { "RPC \(code): \(message)" }
}

nonisolated struct HTTPError: Error, Sendable, CustomStringConvertible {
    var status: Int
    var body: String?
    var description: String { "HTTP \(status)" }
}

/// Everything the rest of the app needs from a signed-in gateway. Implemented by `LiveGatewayClient` (Net) and by
/// test/preview fakes. Implementations reconnect by themselves and keep auth fresh (Nous renewal, single-flight).
nonisolated protocol GatewayClient: AnyObject, Sendable {
    var account: GatewayAccount { get }
    /// Authenticated REST call relative to the base URL ("/api/sessions/x/messages"). Throws `HTTPError` for a non-2xx
    /// answer from the gateway; transport and session failures (unreachable, timeout, a 401 whose renewal failed…)
    /// throw `GatewayFailure` (a `LocalizedError` with plain-words copy).
    func rest(_ method: String, _ path: String, query: [URLQueryItem], body: Data?) async throws -> Data
    /// JSON-RPC call over /api/ws. Waits for the socket to be ready (bounded by `timeout`). Throws `RPCError` only, or
    /// `CancellationError` when the caller's task is cancelled. Besides the gateway's own error answers, three client
    /// kinds (GatewayFailure.swift): `isTimeout` (sent, no answer in time), `isConnectionLost` (sent, then the socket
    /// closed first: delivery unconfirmed), `isNotConnected` (never sent: safe to send again).
    func call(_ method: String, _ params: JSONValue, timeout: Duration) async throws -> JSONValue
    /// New subscriber stream for every event frame (multicast). Includes "gateway.ready" after each (re)connect.
    func events() -> AsyncStream<GatewayEvent>
    /// `events()` narrowed to these types, in order. A consumer that wants a few types uses it so it is not woken (on
    /// the main actor) for every message delta.
    func events(matching types: Set<String>) -> AsyncStream<GatewayEvent>
    /// `events()` narrowed by a cheap lock-safe predicate before the event is queued.
    func events(where predicate: @escaping @Sendable (GatewayEvent) -> Bool) -> AsyncStream<GatewayEvent>
    /// New subscriber stream of connection state changes; yields the current state first.
    func connectionStates() -> AsyncStream<ConnectionState>
    /// Payload of the latest gateway.ready (replay_epoch, performance plugin info…), nil before the first.
    var latestReady: JSONValue? { get }
    /// Returns once `session`'s (runtime id) missed events have been replayed after a reconnect — at once when nothing
    /// is held. A chat awaits this before re-reading that session's history so the read never races the replay
    /// (spec 01 §13.3). Held events are released by the client on its own; this only orders the caller's read.
    func replayDone(session: String) async
    /// After `replayDone`: the `last_seen` cursor the connection's own replay of `session` answered from on this socket
    /// (every frame after it was delivered, possibly none), nil when it did not replay that session in full.
    func replayedCursor(session: String) async -> Int?
    /// App lifecycle hints: foreground → reconnect now if needed; background → let the socket go after a grace.
    func appDidBecomeActive()
    func appDidEnterBackground()
    /// [talk-background] A conversation running with the app away keeps the socket (true) until it ends (false).
    func holdThroughBackground(_ on: Bool)
    /// Close the socket and stop reconnecting (sign-out / account switch).
    func shutdown()
    /// [load-cache] `GET /api/config` (with `query`, e.g. `profile=`) for a reader that only reads it: the live client
    /// shares a read in flight and reuses an answer for `maxAge` seconds (0: only shared), dropping it on any write
    /// (SharedConfigReads). Fakes read every time.
    func configData(_ query: [URLQueryItem], maxAge: TimeInterval) async throws -> Data
    /// Capabilities advertised by this gateway client so UI and stores can gate unsupported engine features cleanly.
    var capabilities: GatewayCapabilities { get }
    /// Current connection state snapshot.
    var connectionState: ConnectionState { get }
    /// True after `shutdown()` has ended this client.
    var isShutDown: Bool { get }
    /// Ask the connection to redial immediately if disconnected/reconnecting.
    func reconnectNow()
    /// Lift any read outage hold on foreground return.
    func wakeReads()
    /// REST call with an explicit timeout (seconds).
    func rest(_ method: String, _ path: String, query: [URLQueryItem], body: Data?, timeout: TimeInterval) async throws -> Data
    /// Check gateway compatibility (Hermes version check; non-Hermes engines return `.compatible`).
    func compatibility() async -> GatewayCompatibility
    /// Last connection failure reported by the client, if any.
    var lastFailure: GatewayFailure? { get }
    /// Next scheduled reconnect attempt, if waiting out a backoff.
    var nextRetry: Date? { get }
    /// Stream of retry-schedule changes.
    func retryChanges() -> AsyncStream<Date?>
    /// [battery] Mac Catalyst occlusion / hide / sleep state hint.
    func setMacOccluded(_ occluded: Bool)
    /// [battery] Low Power Mode or thermal stress hint.
    func setPowerSaving(_ saving: Bool)
}

extension GatewayClient {
    nonisolated var capabilities: GatewayCapabilities { .allHermes }
    nonisolated var connectionState: ConnectionState { .ready }
    nonisolated var isShutDown: Bool { false }
    nonisolated func reconnectNow() {}
    nonisolated func wakeReads() {}
    nonisolated func rest(_ method: String, _ path: String, query: [URLQueryItem] = [], body: Data?,
                          timeout: TimeInterval) async throws -> Data {
        try await rest(method, path, query: query, body: body)
    }
    nonisolated func compatibility() async -> GatewayCompatibility { .compatible }
    nonisolated var lastFailure: GatewayFailure? { nil }
    nonisolated var nextRetry: Date? { nil }
    nonisolated func retryChanges() -> AsyncStream<Date?> { AsyncStream { $0.finish() } }
    nonisolated func setMacOccluded(_ occluded: Bool) {}
    nonisolated func setPowerSaving(_ saving: Bool) {}

    /// [load-cache] Fakes: a plain read.
    nonisolated func configData(_ query: [URLQueryItem], maxAge: TimeInterval) async throws -> Data {
        try await rest("GET", "/api/config", query: query, body: nil)
    }

    nonisolated func configData(_ query: [URLQueryItem]) async throws -> Data {
        try await configData(query, maxAge: SharedConfigReads.defaultMaxAge)
    }

    /// Fakes and clients with no background close: nothing to hold.
    nonisolated func holdThroughBackground(_ on: Bool) {}
    /// Fakes and clients without a replay hold: nothing to wait for.
    nonisolated func replayDone(session: String) async {}
    nonisolated func replayedCursor(session: String) async -> Int? { nil }

    /// Fakes: `events()` filtered after the fact (the live client filters before the event is queued).
    nonisolated func events(matching types: Set<String>) -> AsyncStream<GatewayEvent> {
        events(where: { types.contains($0.type) })
    }

    /// Fakes: `events()` filtered after the fact (the live client filters before the event is queued).
    nonisolated func events(where predicate: @escaping @Sendable (GatewayEvent) -> Bool) -> AsyncStream<GatewayEvent> {
        let all = events()
        return AsyncStream { continuation in
            let pump = Task {
                for await event in all where predicate(event) { continuation.yield(event) }
                continuation.finish()
            }
            continuation.onTermination = { _ in pump.cancel() }
        }
    }

    nonisolated func get(_ path: String, _ query: [URLQueryItem] = []) async throws -> Data {
        try await rest("GET", path, query: query, body: nil)
    }
    nonisolated func call(_ method: String, _ params: JSONValue) async throws -> JSONValue {
        try await call(method, params, timeout: .seconds(30))
    }
}

// MARK: - Bots and sessions (owner: Data/Bots)

/// One row of the Bots list. A bot is a Hermes profile; its chat is the session titled "Bot Chat" (spec 02 §1, §8).
nonisolated struct Bot: Identifiable, Hashable, Sendable {
    var id: String                   // profile name ("default" shows as "Hermes")
    var name: String                 // display name
    var role: String?                // second line when there is no preview
    var preview: String?             // cleaned last-message preview
    var lastActive: Date?
    var isWorking: Bool              // a turn is running on its chat
    var unread: Bool                 // device-local dot (spec 02 §6.6–6.7)
    var pinned: Bool
    var pinOrder: Int?               // order among pinned tiles
    var sectionName: String?
    var hidden: Bool
    var canonicalSessionId: String?  // stored id of its "Bot Chat" if the roster knows it
    var head: JSONValue?             // raw ui_meta["dispatch-head"] record (spec 02 §10); nil → default head
    /// [questions] Its chat waits for an answer: "Waiting for your approval / reply" (spec 1x §3.6).
    var needsInput: NeedsInput? = nil
    /// The preview's lead ("Draft:", "From Inbox:"), drawn apart in the label colour (spec 02 §6.4 item 4); `preview`
    /// starts with it.
    var previewPrefix: String? = nil
    /// [presence] Its browser or its screen in use (spec 3x-presence §4, §5); nil when neither, so an idle roster hashes as before.
    var presence: BotPresence? = nil
    /// [botslist] Its chat's open has taken more than a second: the row says "Waking up…" (parity §3 L184). Display only.
    var waking: Bool = false
    /// [botslist] A standing problem's words, shown in orange as the row's status ("Sign in again for this bot",
    /// parity §3 L185). Display only, never saved.
    var attention: String? = nil
    /// [toolnow] Its Bot Chat's running step in a few words ("reading package.json", LiveSteps): the row's live line
    /// names it instead of "Working…". Display only.
    var step: String? = nil
}

nonisolated struct SessionPRStatus: Hashable, Sendable {
    enum State: String, Hashable, Sendable { case none, draft, open, merged, closed, unknown }
    /// Why a status is `.unknown`: lets the UI separate "still checking" from an error, missing add-on, or unmatched branch.
    enum UnknownReason: String, Hashable, Sendable { case checking, unavailable, unsupported, unmatched }
    var state: State
    var repo: String? = nil
    var branch: String? = nil
    var number: Int? = nil
    var url: URL? = nil
    var manual = false
    /// [pr-multi] Every pull request and branch of the chat's own the answer rests on, newest first (add-on 0.9.75).
    /// nil: an add-on that names only the one answer. Empty: a newer add-on with nothing of the chat's to list.
    var items: [SessionPRItem]? = nil
    /// [pr-review-facts] The lead's review facts (HermesKit/Model/PullRequestFacts.swift); nil: not known (an add-on
    /// before them, or not sent for this state). Never `checks.runs` here: those are on the lead's entry of `items`.
    var size: SessionPRSize? = nil
    var checks: SessionPRChecks? = nil
    var title: String? = nil
    var base: String? = nil
    /// Display-only cause for `.unknown` (never persisted to the marks cache).
    var unknownReason: UnknownReason? = nil

    /// True while the first check for this chat has not answered yet: avoids flashing a misleading `?`.
    var isPendingCheck: Bool { state == .unknown && unknownReason == .checking }

    /// Whether a coding row (or chat title bar) should draw a PR mark for this status.
    var drawsMark: Bool { state != .none && !isPendingCheck }

    /// Plain explanation shown when tapping an unknown mark or diagnosing why status couldn't be read.
    var unknownExplanation: String {
        switch unknownReason {
        case .checking: return "Checking pull request status…"
        case .unavailable: return "Couldn’t reach the gateway to check pull request status."
        case .unsupported: return "Pull request tracking requires the HQ add-on on this gateway."
        case .unmatched, nil: return "No linked repository matched this chat’s branch."
        }
    }

    /// The pull requests and branches not merged yet (draft or open); the one answer when nothing is listed.
    var waitingCount: Int {
        guard let items else { return [.draft, .open].contains(state) ? 1 : 0 }
        return items.filter { [.draft, .open].contains($0.state) }.count
    }

    /// The states a project's counts and filter find this chat under: each listed item's (a chat with a merged PR
    /// and an open one is under both), else the one answer. The owner's own Closed mark stands alone: they said the
    /// chat is done, so an item still open on GitHub doesn't count it as open. Resolved `.unknown` counts so the
    /// project's `?` filter finds unmatched chats; an in-flight `.checking` placeholder is never counted.
    var countedStates: Set<State> {
        if isPendingCheck { return [] }
        if manual || items?.isEmpty != false { return [state] }
        let listed = Set(items?.map(\.state) ?? []).subtracting([.none])
        if !listed.isEmpty { return listed }
        return [state]
    }

    /// The one answer, and how many more are still waiting ("Open #12, 1 more not merged"; under the owner's own
    /// Closed mark, "Closed, 1 not merged").
    var summary: String {
        let waiting = waitingCount
        if [.draft, .open].contains(state) && !manual { return waiting > 1 ? "\(label), \(waiting - 1) more not merged" : label }
        return waiting > 0 ? "\(label), \(waiting) not merged" : label
    }

    var label: String {
        let name: String
        switch state {
        case .none: return "No PR yet"
        case .draft: name = "Draft"
        case .open: name = "Open"
        case .merged: name = "Merged"
        case .closed: name = "Closed"
        case .unknown: return "PR status unknown"
        }
        return number.map { "\(name) #\($0)" } ?? name
    }

    /// One thing the row's right side shows: a pull request's number, or a branch's mark when it has none.
    struct Tag: Hashable, Sendable {
        var state: State
        var number: Int? = nil

        /// [pr-pill] The row's pill: "#44", or for work with no pull request, "Branch" (not merged yet) or its state.
        var pillText: String {
            if let number { return "#\(number)" }
            switch state {
            case .none, .draft: return "Branch"
            case .open: return "Open"
            case .merged: return "Merged"
            case .closed: return "Closed"
            case .unknown: return "Unknown"
            }
        }
    }

    /// [pr-numbers] The row's right side: each pull request's number in its state's colour (owner 2026-11-20: "I want
    /// the pr # listed somehow with the session page in the color of its status … on the right side in place of the
    /// current identifiers"). Not merged yet first, then unknown, merged, closed; newest first within each. At most
    /// `limit`, and how many more. The owner's own Closed mark, or an add-on that names one answer: that one.
    func tags(limit: Int = 2) -> (shown: [Tag], more: Int) {
        guard !manual, let items, !items.isEmpty else { return ([Tag(state: state, number: number)], 0) }
        let rank: [State: Int] = [.open: 0, .draft: 0, .unknown: 1, .merged: 2, .closed: 3]
        var seen = Set<Int>(), all: [Tag] = []
        for item in items.enumerated().sorted(by: { (rank[$0.element.state] ?? 4, $0.offset) < (rank[$1.element.state] ?? 4, $1.offset) })
        where item.element.state != .none {
            if let n = item.element.number, !seen.insert(n).inserted { continue }
            all.append(Tag(state: item.element.state, number: item.element.number))
        }
        if all.isEmpty { return ([Tag(state: state, number: number)], 0) }
        let shown = Array(all.prefix(max(1, limit)))
        return (shown, all.count - shown.count)
    }
}

/// [pr-multi] One pull request (GitHub's word) or branch (git's) of a chat's own, as the add-on lists it.
nonisolated struct SessionPRItem: Hashable, Sendable {
    enum Source: String, Hashable, Sendable { case github, git }
    var state: SessionPRStatus.State
    var repo: String? = nil
    var branch: String? = nil
    var number: Int? = nil
    var url: URL? = nil
    var source: Source = .git
    /// [pr-review-facts] Its review facts; `files` and `checks.runs` only from a `detail: true` answer.
    var size: SessionPRSize? = nil
    var checks: SessionPRChecks? = nil
    var title: String? = nil
    var base: String? = nil
    var files: [SessionPRFile]? = nil

    /// As one answer, for the marks and words a single status already has.
    var status: SessionPRStatus {
        SessionPRStatus(state: state, repo: repo, branch: branch, number: number, url: url,
                        size: size, checks: checks, title: title, base: base)
    }

    /// "Open #12", "Draft · feat/login", "Merged · fix/x".
    var label: String {
        if number != nil { return status.label }
        let word = state == .unknown ? "Unknown" : status.label
        return branch.map { "\(word) · \($0)" } ?? word
    }
}

nonisolated struct SessionSummary: Identifiable, Hashable, Sendable {
    var id: String                   // stored session id
    var profile: String
    var title: String
    var preview: String?
    var lastActive: Date?
    var source: String?
    var unread: Bool
    var isRunning: Bool
    /// Sessions row actions: pinned on the gateway (the list's Pinned group), archived (the Archived view's rows).
    var pinned: Bool = false
    /// [project-pins] Pinned on its project's page alone (device-synced, never the gateway's flag): it sits in the
    /// page's Pinned pile and nowhere else's. Set by `SessionListPipeline.projectPage` on that page's rows only.
    var projectPinned: Bool = false
    var archived: Bool = false
    /// More › Color: one of `SessionColors` (device-local), nil for none.
    var color: Int? = nil
    /// From the messaging slice: a chat that started outside the app (Telegram, Discord, API…).
    var outside: Bool = false
    /// The platform the row's mark names (`ChatSource.origin`): a messaging chat's source, or where a handoff began.
    var origin: String? = nil
    /// Search: the hit's cleaned snippet with its matches marked (`SessionSearch.matchSnippet`), shown for the preview.
    var searchSnippet: String? = nil
    // [sessions-m9] Filter & Sort, Row Detail, the pending line (docs/spec/3x-sessions.md §3.1; types in Contracts+sessions.swift).
    var startedAt: Date? = nil
    /// `input_tokens + output_tokens`.
    var tokens: Int = 0
    /// The actual cost, else the estimate, else 0 (`sessionCostUsd`).
    var cost: Double = 0
    /// "main · hermes-4 · 2 messages · 1 tool call": the second line when Preview is off or there is none.
    var metadata: String = ""
    /// [project-pills] The chat's git branch (`git_branch`), for the project page's header.
    var branch: String? = nil
    var status: SessionStatus = .idle
    var pending: SessionPending? = nil
    var cwd: String? = nil
    var projectId: String? = nil
    // [/sessions-m9]
    /// [toolnow] The running turn's step in a few words (LiveSteps): the row says it instead of "Working…".
    var step: String? = nil
    /// Last confirmed, current coding-session update, in bounded human wording; never a command or tool output.
    var lastResult: String? = nil
    /// The current question or approval from this chat's open prompt, never a typed answer.
    var inputDetail: String? = nil
    /// The sign-in Hermes stamped on it (`SidebarSessionRow.userId`), for a refused edit's words.
    var owner: String? = nil
    /// nil means not coding, not yet known, or unavailable; `.none` is a confirmed absence.
    var pullRequest: SessionPRStatus? = nil
    // OpenClaw-native session metadata (nil/false on Hermes accounts).
    var isMainChat: Bool = false
    var openClawZone: String? = nil
    var openClawGroupId: String? = nil
    var openClawSnoozedUntil: Date? = nil
    var openClawRepo: String? = nil
    var openClawNodeHost: String? = nil
    /// The chat this side chat branched from (OpenClaw `parentSessionKey` / `spawnedBy`, or a fork's source).
    var openClawParentId: String? = nil
    /// What the parent is called on its row ("Main chat", a side chat's title); nil when it isn't listed.
    var openClawParentTitle: String? = nil
    /// Helper (subagent) runs working for this chat right now: its row says "2 helpers working".
    var openClawHelpers: Int = 0
    /// A snooze that ended: the row came back to the top with a dot.
    var openClawWoke: Bool = false

    func isSnoozed(at now: Date = Date()) -> Bool {
        guard let until = openClawSnoozedUntil else { return false }
        return until > now && !archived
    }
}

// MARK: - Chat (owner: Data/Chat)

/// [v0.23.5] A display-only card posted by a plugin (`ctx.post_card` / `plugin.card` WS event / `plugin_card` row).
nonisolated struct PluginCard: Hashable, Sendable, Codable {
    var pluginId: String
    var cardId: String
    var directiveName: String? = nil
    var directiveAttrs: [String: String] = [:]

    static func parse(_ raw: JSONValue?) -> PluginCard? {
        guard let obj = raw?.object,
              let pluginId = obj["plugin_id"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !pluginId.isEmpty,
              let cardId = obj["card_id"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !cardId.isEmpty else {
            return nil
        }
        var directiveName: String?
        var directiveAttrs: [String: String] = [:]
        if let dir = obj["directive"]?.object,
           let name = dir["name"]?.string?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
            directiveName = name
            if let attrs = dir["attrs"]?.object {
                for (k, v) in attrs {
                    if let s = v.string { directiveAttrs[k] = s }
                }
            }
        }
        return PluginCard(pluginId: pluginId, cardId: cardId, directiveName: directiveName, directiveAttrs: directiveAttrs)
    }
}

/// [v0.23.x] Risk warning attached to a tool call (`tool.output_risk` WS event).
nonisolated struct ToolOutputRisk: Hashable, Sendable, Codable {
    var risk: String
    var findings: [String]
    var redacted: Bool
}

/// One tool call inside an assistant turn (spec 03 §6, spec 04 §3.2).
nonisolated struct ToolCall: Hashable, Sendable {
    enum State: String, Hashable, Sendable { case running, done, failed }
    var id: String
    var name: String
    var title: String                // human wording ("Read file ios/App.swift", spec 03 §8.3); falls back to name
    var argsText: String?
    var summary: String?             // tool.complete summary / short result
    var state: State
    var durationSeconds: Double?
    /// [activity] A finished card tool's bounded result (delegate rows, generated image; docs/spec/1x-activity.md §11.1).
    var card: ToolCard? = nil
    /// [transcript] The finished call's size in words ("10 KB output") or its one short line of shell output, shown at
    /// the row's trailing edge (docs/spec/3x-transcript.md §5.1). Not kept in the transcript cache.
    var note: String? = nil
    /// [v0.23.x] Output risk notice reported by `tool.output_risk` (never cached).
    var outputRisk: ToolOutputRisk? = nil
}

nonisolated enum ChatPart: Hashable, Sendable {
    case text(String)                // markdown
    case reasoning(String)
    case tool(ToolCall)
}

/// One message: a user row, one whole assistant turn (parts interleaved in order), or a system notice.
nonisolated struct ChatMessage: Identifiable, Hashable, Sendable {
    enum Role: String, Hashable, Sendable { case user, assistant, system }
    var id: String                   // "stored-row-{rowId}-{kind}" for history; "local-…" for optimistic/live rows
    var role: Role
    var parts: [ChatPart]
    var timestamp: Date?
    var rowId: Int?
    var isStreaming: Bool = false    // assistant turn still receiving events
    var isPending: Bool = false      // optimistic user row not yet acknowledged
    var interrupted: Bool = false    // stopped by the user
    var error: String? = nil         // turn failed / delivery unconfirmed
    /// Bumped on every content change; UI layout caches key on (id, revision, width).
    var revision: Int = 0
    /// [groups] Another sender's message (a room member, a delivery from another bot): an incoming bubble with its
    /// name and face (docs/spec/3x-groups.md §7.12). nil = you, or the chat's own bot.
    var sender: ChatSender? = nil
    /// #601: true when this bot delivery came from `bot_mode_dm.py --run-delivery` (`process_complete`, the other
    /// bot's answer to our `message_agent`) rather than an unsolicited inbound DM (`internal_notification`).
    var replyToOurDM: Bool = false
    /// #601: latest stored row timestamp folded into a multi-row assistant message (when newer than `timestamp`).
    var latestTimestamp: Date? = nil
    /// [transcript] A cron delivery's job name, on the byline beside its bot (docs/spec/3x-transcript.md §2.1); and a
    /// turn whose reply was the scheduler's "[SILENT]": the note drawn after its tool rows. Display-time only (set by
    /// the resolver pass the chat screen runs; never stored).
    var job: String? = nil
    var silentNote: Bool = false
    /// A background process's note: what it printed (command, output), opened from its one-line title. Display-time only.
    var report: String? = nil
    /// The full phone result when this user row shows its short title.
    var phoneResultText: String? = nil
    /// The full gateway fallback line when this system row shows a plain notice.
    var fallbackText: String? = nil
    /// Structured async report identity, retained before its envelope is removed for display.
    var helperReport: HelperReport? = nil
    /// Tapback reactions on the message (yours and the bot's), from its stored rows or `message.react`'s answer.
    var reactions: [MessageReaction] = []
    /// The stored row a reaction is written to when that differs from `rowId` (a reply folded from several rows reacts on
    /// the row holding its words, as the live turn's `final_assistant_row_id` does).
    var reactionRow: Int? = nil
    /// [v0.23.5] Plugin card identity & optional directive for live/history deduplication (`plugin.card` / `plugin_card`).
    var pluginCard: PluginCard? = nil
    /// [v0.23.x] Non-nil when this row is a safety-refused user turn (`display_kind == "content_refused"`).
    var contentRefusedNotice: String? = nil
    /// [openclaw-chat] Where the message came from when that is not this app, which message a reply answers, and the
    /// ids the gateway knows the message by (a reply names one). Set from an OpenClaw gateway's history only
    /// (`MessageThreading`); a Hermes gateway's messages leave all three empty. Not kept in the transcript cache: a
    /// chat opened from it gets them with its first fresh page.
    var source: MessageSource? = nil
    var replyTo: MessageReplyRef? = nil
    var externalIds: [String] = []

    /// The row `message.react` addresses; nil for a message not stored yet.
    var reactionTarget: Int? { reactionRow ?? rowId }
}

/// What changed, so UIKit can update precisely instead of reloading everything.
nonisolated enum ChatChange: Sendable {
    case reset                               // messages replaced wholesale (fresh page over cache, history mode)
    case updated(ids: [String])              // these messages' content changed (streaming deltas, tool states)
    case appended(ids: [String])             // new messages at the newest end
    case prependedOlder(count: Int)          // older messages added at the oldest end
    case removed(ids: [String])
    case state                               // isRunning / connection / title / hasOlder changed
}

/// Optional details a chat session offers the chat screen (the live session and the demo fakes adopt it); the screen
/// falls back to the session's profile and title without them.
protocol ChatSessionDetails: AnyObject {
    /// "<account id>|<profile>|<stored session id>": the cache scope of the chat's layouts. Message ids such as
    /// "stored-row-12-assistant" repeat in every profile's state.db, so they never identify a row on their own.
    var layoutScope: String { get }
    /// The bot the chat belongs to: "Message Ivy", "Ivy couldn’t finish this reply", "Ivy said:".
    var botName: String { get }
    /// The model answering ("Waiting for <model>"); nil when unknown.
    var modelName: String? { get }
    /// The gateway's time of the newest stored message shown (the `seenThrough` a bot's unread baseline moves to when
    /// the chat is left, spec 02 §6.7); nil when nothing stored is shown.
    var seenThrough: Date? { get }
}

/// A chat whose sends wait in a local queue while a reply runs (spec 04 §6.2 M1). The chat screen shows the queue as a
/// card above the composer; the live session adopts it.
protocol ChatQueueing: AnyObject {
    /// Already accepted by Hermes. These never belong in the local outbox or its drainer.
    var serverQueuedMessages: [QueuedMessage] { get }
    var serverQueueHeld: Bool { get }
    func canDiscardQueued(_ id: String) -> Bool
    /// Oldest first.
    var queuedMessages: [QueuedMessage] { get }
    /// Stop parked the queue: it waits for Send Now or the next send.
    var isQueueParked: Bool { get }
    func sendQueuedNow(_ id: String)
    /// Takes a message out of the queue and returns its text.
    @discardableResult func removeQueued(_ id: String) -> String?
    /// L463: a reply is running (Send Now steers when it can; Stop and Send is offered).
    var isReplyRunning: Bool { get }
    /// Whether Send Now may steer this row into the running reply (text only, no slash command; gateway supports it).
    func canSteer(_ id: String) -> Bool
    /// Steer this row into the reply. A refusal leaves it queued. An uncertain delivery may need Check.
    func steerQueued(_ id: String) async -> Bool
    /// The row is going out now (Send Now steering it into the reply): its caption reads "Sending…".
    func isQueuedSending(_ id: String) -> Bool
    /// Delete (spec 3x-composer §15.3): the row is thrown away, its photos, files and memo recording with it; nothing
    /// comes back to the field.
    func discardQueued(_ id: String)
    /// Edit (spec 3x-composer §15.5): the row being edited, which doesn't send until Save or Cancel.
    var queueEditingId: String? { get }
    /// Whether Edit is offered for the row (its typed words; photos and files beside them stay as they are).
    func canEditQueued(_ id: String) -> Bool
    /// Holds the row for an edit and returns its words; nil when it can't be edited.
    func beginQueuedEdit(_ id: String) -> String?
    /// Save: the row's words become `text` in place (same id, same position) and the hold ends. False when it is gone.
    @discardableResult func saveQueuedEdit(_ id: String, text: String) -> Bool
    /// Cancel (or Save done): the hold ends and the queue goes on.
    func endQueuedEdit()
}

extension ChatQueueing {
    var serverQueuedMessages: [QueuedMessage] { [] }
    var serverQueueHeld: Bool { false }
    func canDiscardQueued(_ id: String) -> Bool { true }
    var isReplyRunning: Bool { false }
    func canSteer(_ id: String) -> Bool { false }
    func steerQueued(_ id: String) async -> Bool { false }
    func isQueuedSending(_ id: String) -> Bool { false }
    func discardQueued(_ id: String) { removeQueued(id) }
    var queueEditingId: String? { nil }
    func canEditQueued(_ id: String) -> Bool { false }
    func beginQueuedEdit(_ id: String) -> String? { nil }
    func saveQueuedEdit(_ id: String, text: String) -> Bool { false }
    func endQueuedEdit() {}
}

/// A chat that can deliver its pending changes now instead of at the next display frame: a send's own bubble reaches
/// the screen in the same frame the field clears (spec 06 §5.2). The live session adopts it.
protocol ChatChangeFlushing: AnyObject {
    func flushChanges()
}

/// How far a chat's open has got. With nothing to paint, the screen shows a skeleton while it opens (spec 06 §4.2) and,
/// when it failed, the reason with Retry (spec 03 §4.7; Retry calls `start()` again).
enum ChatOpenPhase: Equatable, Sendable { case opening, open, failed(String) }

protocol ChatOpenStatus: AnyObject {
    var openPhase: ChatOpenPhase { get }
}

/// A tool call's full detail for its step sheet (spec 03 §8.8, spec 06 §3.3): output, error output, exit code, diff.
/// The row only carries a one-line summary.
protocol ChatToolDetails: AnyObject {
    func toolDetail(messageId: String, toolId: String) -> ToolDetail?
}

/// "Delivery Unconfirmed · Check" under your message (spec 04 §2.5): a read-only look for it in the stored chat.
/// `true` = it is there (the mark goes), `false` = not there, `nil` = couldn't tell. Never resends.
protocol ChatDeliveryChecking: AnyObject {
    func checkDelivery(_ messageId: String) async -> Bool?
}

/// The open chat as the chat screen sees it. `messages` is oldest → newest.
/// `init` of the live implementation fills `messages` from the disk cache synchronously so the first frame of the push
/// already shows the chat; `start()` then fetches fresh history and attaches to live events.
protocol ChatSessionModel: AnyObject {
    var title: String { get }
    var profile: String { get }
    var head: JSONValue? { get }
    var messages: [ChatMessage] { get }
    var isRunning: Bool { get }              // a turn is in flight (show Stop instead of Send)
    var hasOlder: Bool { get }
    var isLoadingOlder: Bool { get }
    var connection: ConnectionState { get }
    var statusText: String? { get }          // "Working…", "Reconnecting…", tool in progress, nil when idle
    /// Called on the main actor after every change, already coalesced to at most one call per display frame.
    var onChange: ((ChatChange) -> Void)? { get set }
    func start()                             // begin refresh + live attach (idempotent)
    func stopObserving()                     // screen went away; keep cache
    func loadOlder()                         // page older history in (no-op when !hasOlder or already loading)
    func send(_ text: String)
    func stop()                              // interrupt the running turn
}

// MARK: - Factories the UI uses (owner: integration)

/// The app-wide model the UI talks to. Implemented in App/AppModel.swift (integration); UI modules use fakes until then.
protocol AppServices: AnyObject {
    var account: GatewayAccount? { get }
    /// Display order (spec 02 §7). One listener: `BotsViewController` owns `onBotsChange` and its owner
    /// (`MainTabController`) fans roster changes out to the Sessions list.
    var bots: [Bot] { get }
    /// The Sessions list's recents slice (all bots); cron and messaging-platform rows are not in it.
    var sessions: [SessionSummary] { get }
    /// [project-keep] `sessions` less the chats a kept project keeps on its page: what the bots' rows list under them.
    var sessionsOutsideKeptProjects: [SessionSummary] { get }
    var connection: ConnectionState { get }
    var onBotsChange: (() -> Void)? { get set }
    var onSessionsChange: (() -> Void)? { get set }
    /// Called on the main actor whenever `connection` changes (the lists' skeleton, offline state and subtitle).
    var onConnectionChange: (() -> Void)? { get set }
    func refreshBots()
    func refreshSessions()
    /// Builds the chat for a bot synchronously from cache (instant), then starts it.
    func chat(for bot: Bot) -> ChatSessionModel
    func chat(for session: SessionSummary) -> ChatSessionModel
    func markRead(_ bot: Bot)
    func signOut()
    /// The roster has answered at least once since sign-in (or its read failed): until then an empty list is still
    /// loading (skeleton rows), not "No Bots Yet".
    var botsLoaded: Bool { get }
    /// Whether the Bots list (or the Mac sidebar holding the bots) is currently visible: its roster refreshes on the
    /// on-screen cadence and `LiveStatusWatch` checks at the visible-list pace while it is.
    func setBotsListShown(_ shown: Bool)
    /// Whether the Sessions tab is the one showing (no chat pushed over it counts separately): its list refreshes on the
    /// on-screen cadence only then (spec 03 §7.7: 10 s on screen, 45 s with a probe first off it).
    func setSessionsListShown(_ shown: Bool)
    /// [m9/ipad] Two panes: the selected list stays on screen beside an open chat, so it keeps its on-screen cadence.
    func setListsBesideChat(_ beside: Bool)
    /// A finger rests on a bot's row: read its chat's newest rows now, so the open that may follow paints at once
    /// (spec 03 §4.1 finger-down warm). Cheap to call repeatedly.
    func prefetchChat(for bot: Bot)
}

extension AppServices {
    var botsLoaded: Bool { true }
    var sessionsOutsideKeptProjects: [SessionSummary] { sessions }
    func setBotsListShown(_ shown: Bool) {}
    func setSessionsListShown(_ shown: Bool) {}
    func setListsBesideChat(_ beside: Bool) {}
    func prefetchChat(for bot: Bot) {}
}
