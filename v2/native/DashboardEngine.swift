import CommonCrypto
import CryptoKit
import Foundation
import JavaScriptCore

// The actor owns JavaScriptCore for its lifetime. Only Sendable input and
// results cross the boundary. File contents are arguments, never program text.
actor DashboardEngine {
    static let shared = DashboardEngine()
    enum Failure: Error { case invalid, unavailable }
    private lazy var bridge: JSValue? = {
        guard let url = Bundle.main.url(forResource: "DashboardBridge", withExtension: "txt"),
            let source = try? String(contentsOf: url, encoding: .utf8),
            let context = JSContext()
        else { return nil }
        context.evaluateScript(source)
        return context.objectForKeyedSubscript("HQDashboard")
    }()

    private func call(_ method: String, _ arguments: [Any]) throws -> String {
        try Task.checkCancellation()
        return try autoreleasepool {
            guard let bridge else { throw Failure.unavailable }
            bridge.context.exception = nil
            defer { bridge.context.exception = nil }
            guard let value = bridge.invokeMethod(method, withArguments: arguments),
                bridge.context.exception == nil, value.isString, let string = value.toString()
            else { throw Failure.invalid }
            try Task.checkCancellation()
            return string
        }
    }

    var formats: [[String]] {
        guard let string = try? call("formats", []) else { return [] }
        return (try? JSONDecoder().decode([[String]].self, from: Data(string.utf8))) ?? []
    }

    func instructions(_ format: String) throws -> String { try call("tileInstructions", [format]) }
    func liveSource(_ path: String) throws -> String { try call("liveTileSource", [path]) }

    func emailDraft(_ document: DashboardDocument, index: Int, ids: [String],
                    action: DashboardEmailAction, folder: String) throws -> String {
        try call("emailDraft", [document.raw, index, ids, action.rawValue, folder])
    }

    func face(_ raw: String, title: String) throws -> JSONValue? {
        let result = try call("face", [raw, title])
        return result.isEmpty ? nil : try JSONValue.parse(Data(result.utf8))
    }

    func document(_ raw: String, json: Bool, title: String) throws -> DashboardDocument? {
        let result = try call("read", [raw, json, title])
        if result.isEmpty { return nil }
        return try DashboardDocument(result)
    }

    func export(_ document: DashboardDocument, password: String) async throws -> Data {
        let html = try call("report", [document.raw])
        let fields = try await Self.seal(Data(html.utf8), password: password)
        return Data(try call("protectedEnvelope", fields).utf8)
    }

    // Same format and cost as the desktop Web Crypto exporter.
    @concurrent private static func seal(_ data: Data, password: String) async throws -> [String] {
        try Task.checkCancellation()
        var salt = [UInt8](repeating: 0, count: 16)
        var nonce = [UInt8](repeating: 0, count: 18)
        guard SecRandomCopyBytes(kSecRandomDefault, salt.count, &salt) == errSecSuccess,
            SecRandomCopyBytes(kSecRandomDefault, nonce.count, &nonce) == errSecSuccess
        else { throw Failure.unavailable }
        var bytes = [UInt8](repeating: 0, count: 32)
        let status = password.withCString {
            CCKeyDerivationPBKDF(
                CCPBKDFAlgorithm(kCCPBKDF2), $0, password.utf8.count, salt, salt.count,
                CCPseudoRandomAlgorithm(kCCPRFHmacAlgSHA256), 600000, &bytes, 32)
        }
        guard status == kCCSuccess else { throw Failure.unavailable }
        try Task.checkCancellation()
        let box = try AES.GCM.seal(data, using: SymmetricKey(data: bytes))
        return [Data(nonce), Data(box.nonce), Data(salt), box.ciphertext + box.tag].map { $0.base64EncodedString() }
    }
}

nonisolated enum DashboardEmailAction: String, Sendable {
    case trash, file
}

nonisolated struct DashboardEmailSelection: Equatable {
    private(set) var index: Int?
    private(set) var ids: [String] = []
    var action: DashboardEmailAction?
    var folder = ""

    mutating func toggle(_ id: String, in section: Int) {
        guard index == nil || index == section else { return }
        if let position = ids.firstIndex(of: id) {
            ids.remove(at: position)
            if ids.isEmpty { self = Self() }
        } else {
            index = section
            ids.append(id)
        }
    }

    var destination: String {
        action == .file ? folder.trimmingCharacters(in: .whitespacesAndNewlines) : ""
    }

    var folderTooLong: Bool { folder.utf16.count > 120 }

    var canReview: Bool {
        !ids.isEmpty && (action == .trash || (action == .file && !destination.isEmpty && !folderTooLong))
    }
}

nonisolated struct DashboardDocument: Sendable {
    let raw: String
    let cards: [JSONValue]
    let seconds: Int
    let source: String?
    let asOf: String?

    init(_ raw: String) throws {
        let root = try JSONValue.parse(Data(raw.utf8))
        guard let cards = root["cards"]?.array, !cards.isEmpty else { throw DashboardEngine.Failure.invalid }
        self.cards = cards
        self.raw = raw
        seconds = root["seconds"]?.int ?? 30
        source = root["source"]?.string
        asOf = root["asOf"]?.string
    }
}

// Share only a pending read. Session-relative files, replacement connections
// and HTML with a different fallback title are different inputs.
nonisolated struct DashboardSource: Hashable, Sendable {
    let connection: ObjectIdentifier
    let account: String
    let profile: String
    let session: String
    let path: String
    let htmlTitle: String?
}

@MainActor
final class DashboardLoads {
    static let shared = DashboardLoads()
    private final class Flight {
        var task: Task<Void, Never>?
        var waiters: [UUID: CheckedContinuation<DashboardDocument?, Error>] = [:]
    }
    private var pending: [DashboardSource: Flight] = [:]

    func read(_ source: DashboardSource, id: UUID,
              fetch: @escaping @MainActor () async throws -> DashboardDocument?) async throws -> DashboardDocument? {
        try await withTaskCancellationHandler {
            try Task.checkCancellation()
            return try await withCheckedThrowingContinuation { continuation in
                if let flight = pending[source] {
                    flight.waiters[id] = continuation
                    return
                }
                let flight = Flight()
                pending[source] = flight
                flight.waiters[id] = continuation
                flight.task = Task { [weak flight] in
                    let result: Result<DashboardDocument?, Error>
                    do {
                        try Task.checkCancellation()
                        result = .success(try await fetch())
                    } catch { result = .failure(error) }
                    guard let flight, pending[source] === flight else { return }
                    pending[source] = nil
                    for waiter in flight.waiters.values { waiter.resume(with: result) }
                }
            }
        } onCancel: {
            Task { @MainActor in self.cancel(source, id: id) }
        }
    }

    func cancel(_ source: DashboardSource, id: UUID) {
        guard let flight = pending[source], let waiter = flight.waiters.removeValue(forKey: id) else { return }
        if flight.waiters.isEmpty {
            pending[source] = nil
            flight.task?.cancel()
        }
        waiter.resume(throwing: CancellationError())
    }
}

extension ArtifactPin {
    var dashboardCandidate: Bool { isPage || (kind == .file && value.lowercased().hasSuffix(".tile.json")) }
    // Reserve this scheme even for malformed inputs. Only the shared validator
    // can authorize a live source and it never falls through to a file read.
    var dashboardLive: Bool { kind == .file && value.lowercased().hasPrefix("hq-live:") }
}

@MainActor @Observable
final class DashboardReading {
    let pin: ArtifactPin
    private let account: String
    private weak var services: PagesServices?
    private weak var client: (any GatewayClient)?
    private let previewKey: String
    private let isCurrent: () -> Bool
    let activity: DashboardActivity
    private(set) var document: DashboardDocument?
    private(set) var checked: Date?
    private(set) var approved: Bool
    private(set) var generation = 0
    private(set) var failed = false
    private(set) var legacy = false
    var frame: InteractiveTile.Frame?
    private var failures = 0
    private var attempt = 0
    private var consumers: [UUID: DashboardSource] = [:]
    var loading: Bool { !consumers.isEmpty }
    var didClassify: (() -> Void)?
    // A preview grant is device-local and shared by all windows. Weak
    // references keep neither controllers nor completed documents alive.
    private static let readers = NSHashTable<DashboardReading>.weakObjects()

    init(_ pin: ArtifactPin, account: String, services: PagesServices?, activity: DashboardActivity,
         isCurrent: @escaping () -> Bool) {
        self.pin = pin
        self.account = account
        self.services = services
        self.client = services?.gateway
        self.activity = activity
        self.isCurrent = isCurrent
        let key = Self.previewKey(pin, account: account)
        previewKey = key
        approved = UserDefaults.standard.bool(forKey: key)
        Self.readers.add(self)
    }

    static func signedOut(_ account: String) {
        for reading in readers.allObjects where reading.account == account { reading.invalidate() }
    }

    private static func previewKey(_ pin: ArtifactPin, account: String) -> String {
        var parts = [account, pin.profile, pin.value]
        if !pin.dashboardLive, let path = pin.gatewayPath, !path.hasPrefix("/"), !path.hasPrefix("~/") {
            parts.append(pin.sessionId ?? "")
        }
        let identity = parts.joined(separator: "\u{0}")
        return "hq.dashboard.preview." + Data(SHA256.hash(data: Data(identity.utf8))).base64EncodedString()
    }

    static func approved(_ pin: ArtifactPin, account: String) -> Bool {
        UserDefaults.standard.bool(forKey: previewKey(pin, account: account))
    }

    static func allow(_ pin: ArtifactPin, account: String) {
        setApproval(true, for: previewKey(pin, account: account))
    }

    private static func setApproval(_ value: Bool, for key: String) {
        UserDefaults.standard.set(value, forKey: key)
        for reading in readers.allObjects where reading.previewKey == key && reading.approved != value {
            reading.reset()
            reading.approved = value
            reading.didClassify?()
        }
    }

    func approve(_ visible: Bool) {
        guard !visible || (activity.isActive && ownsSource) else { return }
        Self.setApproval(visible, for: previewKey)
    }

    func cancelLoads() {
        generation += 1
        for (id, source) in consumers { DashboardLoads.shared.cancel(source, id: id) }
        consumers.removeAll()
    }

    func invalidate() {
        Self.readers.remove(self)
        client = nil
        reset()
    }

    private func reset() {
        cancelLoads()
        document = nil
        frame = nil
        checked = nil
        failed = false
        failures = 0
        legacy = false
        approved = false
    }

    var ownsSource: Bool {
        guard let client, services?.gateway === client, services?.account?.id == account else { return false }
        return isCurrent()
    }

    var canSelectEmail: Bool {
        approved && !failed && services?.readOnlyGateway == false &&
            services?.bots.contains(where: { $0.id == pin.profile && !$0.hidden }) == true && ownsSource
    }

    private var botAvailable: Bool {
        !pin.dashboardLive || services?.bots.contains(where: { $0.id == pin.profile }) == true
    }

    func permitsDrawing(_ token: Int) -> Bool {
        legacy && activity.visible && authorized(token)
    }

    func authorized(_ token: Int) -> Bool {
        generation == token && approved && activity.isActive && ownsSource &&
            UserDefaults.standard.bool(forKey: previewKey)
    }

    func load() async {
        let token = generation
        guard !legacy, !Task.isCancelled, authorized(token), let client else { return }
        guard botAvailable else {
            failed = true
            didClassify?()
            return
        }
        let pin = self.pin
        let source = DashboardSource(connection: ObjectIdentifier(client), account: account,
                                     profile: pin.profile, session: pin.sessionId, path: pin.value,
                                     htmlTitle: pin.isPage ? pin.name : nil)
        let id = UUID()
        let read = attempt
        consumers[id] = source
        defer { consumers[id] = nil }
        do {
            let next = try await DashboardLoads.shared.read(source, id: id) {
                if pin.dashboardLive {
                    let kind = try await DashboardEngine.shared.liveSource(pin.value)
                    try Task.checkCancellation()
                    return try await Self.live(kind, client: client, profile: pin.profile)
                }
                guard let path = pin.gatewayPath, !path.lowercased().hasPrefix("hq-live:") else {
                    throw DashboardEngine.Failure.invalid
                }
                let context = MediaContext(accountId: source.account, profile: pin.profile, storedSessionId: pin.sessionId)
                let file = try await MediaLoader.shared.file(
                    path: path, name: pin.label, context: context,
                    progressKey: "dashboard|" + pin.id, fresh: true, keptOnFailure: false)
                try Task.checkCancellation()
                let raw = try await Self.read(file)
                return try await DashboardEngine.shared.document(raw, json: !pin.isPage, title: pin.name)
            }
            guard !Task.isCancelled, authorized(token), attempt == read else { return }
            guard botAvailable else { throw DashboardEngine.Failure.unavailable }
            if let next {
                document = next
                checked = Date()
                failures = 0
                failed = false
            } else {
                guard document == nil else { throw DashboardEngine.Failure.invalid }
                legacy = true
            }
        } catch {
            guard !Task.isCancelled, authorized(token), attempt == read else { return }
            failed = true
            failures = min(7, failures + 1)
        }
        // One publication and one backoff step even if several views waited.
        attempt += 1
        didClassify?()
    }

    @concurrent private static func read(_ url: URL) async throws -> String {
        let file = try FileHandle(forReadingFrom: url)
        defer { try? file.close() }
        let data = try file.read(upToCount: 2_097_153) ?? Data()
        guard data.count <= 2_097_152, !data.isEmpty, let text = String(data: data, encoding: .utf8)
        else { throw DashboardEngine.Failure.invalid }
        return text
    }

    func watch() async {
        await PowerPolls.waitUntilVisible()
        guard !Task.isCancelled, approved && activity.isActive && !legacy && ownsSource else { return }
        let interval = document?.seconds ?? 30
        let elapsed = Date().timeIntervalSince(checked ?? .distantPast)
        if loading || (!failed && (checked == nil || (interval > 0 && elapsed >= Double(interval)))) {
            await load()
        }
        while approved && activity.isActive && !legacy && !Task.isCancelled && ownsSource {
            let seconds = document?.seconds ?? 30
            guard seconds > 0 else { return }
            let wait = max(seconds, min(seconds * (1 << failures), 3600))
            await PowerPolls.wait(.seconds(wait), floor: .zero)
            guard !Task.isCancelled, approved && activity.isActive && !legacy && ownsSource else { return }
            if checked.map({ Date().timeIntervalSince($0) >= Double(seconds) - 1 }) != false { await load() }
        }
    }

    @concurrent private static func live(_ source: String, client: any GatewayClient, profile: String) async throws -> DashboardDocument {
        try Task.checkCancellation()
        var cards: [[String: Any]] = []
        if source == "usage" {
            let result = try await PagesREST.json(
                client, "GET", "/api/analytics/usage",
                query: [URLQueryItem(name: "profile", value: profile), URLQueryItem(name: "days", value: "7")],
                timeout: 30)
            try Task.checkCancellation()
            guard result.object != nil else { throw DashboardEngine.Failure.unavailable }
            let report = UsageReport(json: result, asked: 7)
            let input = result["totals"]?["total_input"]?.int ?? 0
            let output = result["totals"]?["total_output"]?.int ?? 0
            var metric: [String: Any] = [
                "kind": "metric", "title": "Tokens · 7 days", "value": (report.tokens ?? 0).formatted(),
                "caption": "\(report.sessions ?? 0) chats",
            ]
            if report.daily.count > 1 { metric["points"] = report.daily.map(\.tokens) }
            cards = [
                metric,
                [
                    "kind": "metrics", "title": "Token breakdown",
                    "items": [
                        ["label": "Input", "value": input.formatted()],
                        ["label": "Output", "value": output.formatted()],
                    ],
                ],
            ]
        } else {
            let jobs = try await JobsStore.readList(client, scope: profile)
            try Task.checkCancellation()
            let paused = jobs.filter { TileJobs.isPaused($0) }.count
            let issues = jobs.filter { job in
                switch TileJobs.health(job) {
                case .failed, .late: true
                default: false
                }
            }.count
            cards = [
                [
                    "kind": "status", "title": "Scheduled jobs",
                    "items": [
                        ["label": "Total", "value": String(jobs.count)], ["label": "Paused", "value": String(paused)],
                        ["label": "Need attention", "value": String(issues), "tone": issues == 0 ? "good" : "bad"],
                    ],
                ]
            ]
            for job in jobs.prefix(24) {
                cards.append(["kind": "text", "title": job.name ?? job.id, "text": TileJobs.status(job)])
            }
        }
        let data = try JSONSerialization.data(withJSONObject: [
            "cards": cards, "source": source == "usage" ? "Hermes usage" : "Hermes Jobs", "seconds": 30,
        ])
        return try DashboardDocument(String(decoding: data, as: UTF8.self))
    }
}
