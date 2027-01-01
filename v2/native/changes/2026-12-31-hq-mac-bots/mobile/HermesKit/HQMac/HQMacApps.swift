// The apps connected to the Bots on the person's own Mac. The Mac holds the Composio key and does every call; this
// device asks it, and gets names, states and sentences back. Nothing here reaches Composio.

import Foundation

/// Where the Connect Apps pages read and change apps: Composio itself, or the person's own Mac.
nonisolated protocol ComposioSource: Sendable {
    func toolkits(session: String, search: String, slugs: [String], cursor: String, limit: Int, connectedOnly: Bool) async throws(ComposioError) -> ToolkitPage
    func tools(toolkit: String) async throws(ComposioError) -> [ComposioTool]
    func rename(_ id: String, alias: String) async throws(ComposioError)
    func disconnect(_ id: String) async throws(ComposioError)
}
extension ComposioSource {
    nonisolated func toolkits(session: String, search: String = "", slugs: [String] = [], cursor: String = "", limit: Int = 30,
                              connectedOnly: Bool = false) async throws(ComposioError) -> ToolkitPage {
        try await toolkits(session: session, search: search, slugs: slugs, cursor: cursor, limit: limit, connectedOnly: connectedOnly)
    }
}
nonisolated extension ComposioClient: ComposioSource {}

nonisolated struct HQMacAppsStatus: Equatable, Sendable {
    /// A key is on the Mac.
    var configured: Bool
    var label: String
    /// Every Bot, and those made later.
    var all: Bool
    var grants: [String: Bool]
    var revision: String
    /// False while a Bot has Full access and this device may not use such Bots.
    var canChange: Bool

    init?(_ json: JSONValue) {
        guard let revision = Self.mark(json["revision"]), let configured = json["configured"]?.bool else { return nil }
        self.revision = revision
        self.configured = configured
        label = json["label"]?.string ?? ""
        all = json["all"]?.bool == true
        canChange = json["canChange"]?.bool != false
        grants = Dictionary((json["grants"]?.array ?? []).compactMap { row in
            row["agentId"]?.nonEmptyString.map { ($0, row["on"]?.bool == true) }
        }, uniquingKeysWith: { first, _ in first })
    }

    static func mark(_ value: JSONValue?) -> String? { value?.nonEmptyString ?? value?.int.map(String.init) }
}

/// One sign-in that waits in the browser.
nonisolated struct HQMacAppTicket: Sendable, Equatable {
    var ticket: String
    var url: String
    var expires: Date
}

actor HQMacApps: ComposioSource {
    struct Account: Sendable, Equatable {
        var account: ComposioAccount
        var canIdentify: Bool
    }
    struct Detail: Sendable, Equatable {
        var slug: String
        var name: String
        var about: String
        var noAuth: Bool
        /// It needs a sign-in of the person's own at Composio first.
        var custom: Bool
        var accounts: [Account]
        var tools: [ComposioTool]?
        var revision: String

        init?(_ json: JSONValue) {
            guard let app = json["app"], let slug = app["slug"]?.nonEmptyString, let revision = HQMacAppsStatus.mark(json["revision"]) else { return nil }
            self.slug = slug
            self.revision = revision
            name = app["name"]?.nonEmptyString ?? slug
            about = app["description"]?.string ?? ""
            noAuth = app["noAuth"]?.bool == true
            custom = app["custom"]?.bool == true
            accounts = (json["accounts"]?.array ?? []).compactMap { row in
                guard let account = HQMacApps.account(row) else { return nil }
                return Account(account: account, canIdentify: row["canIdentify"]?.bool == true)
            }
            tools = json["tools"]?.array?.enumerated().compactMap { index, row in
                row["name"]?.nonEmptyString.map { ComposioTool(slug: "\(slug)-\(index)", name: $0, description: row["description"]?.string ?? "") }
            }
        }

        /// The app as the pages know one. A working account speaks for it, else the one that needs a new sign-in.
        var toolkit: ComposioToolkit {
            let one = accounts.first { $0.account.isActive } ?? accounts.first
            return ComposioToolkit(slug: slug, name: name, logo: "", description: about, noAuth: noAuth, account: one?.account)
        }
    }

    nonisolated let mac: HQMacBots
    private var status: HQMacAppsStatus?
    private var details: [String: (detail: Detail, at: ContinuousClock.Instant)] = [:]
    /// The connected apps as last read, for lists that name their apps.
    private var linked: [String: ComposioToolkit] = [:]
    /// Bundled names, for apps shown before anyone asks the Mac about them.
    private let names: @Sendable () async -> [String: String]

    /// nil for every other account.
    /// Face ID or the passcode, once for each change that gives the Bots more or takes an account away.
    private let unlock: HQMacUnlock?

    init?(_ client: (any GatewayClient)?, unlock: HQMacUnlock? = nil, names: @escaping @Sendable () async -> [String: String] = { [:] }) {
        guard let mac = HQMacBots(client) else { return nil }
        self.mac = mac
        self.names = names
        self.unlock = unlock
    }

    /// Apps can be seen and set up from here.
    nonisolated var offered: Bool { mac.hasApps }

    // MARK: Status, setup, access

    @discardableResult
    func readStatus() async throws -> HQMacAppsStatus { try take(await mac.call("hq.apps.status", within: .seconds(60))) }

    /// The key goes to the Mac in this one call and is kept nowhere here.
    func setUp(key: String) async throws -> HQMacAppsStatus {
        let proof = try await prove("hq.apps.setup")
        let answer = try await fresh { mark in
            try await self.confirmed("hq.apps.setup", proof, ["revision": .string(mark), "key": .string(key)])
        }
        forgetRead()
        let status = try take(answer)
        guard status.configured else { throw HQMacProblem(words: HQMacWords.didNot) }
        return status
    }

    func forget() async throws -> HQMacAppsStatus {
        let proof = try await prove("hq.apps.forget")
        let answer = try await fresh { mark in try await self.confirmed("hq.apps.forget", proof, ["revision": .string(mark)]) }
        forgetRead()
        let status = try take(answer)
        guard !status.configured else { throw HQMacProblem(words: HQMacWords.didNot) }
        return status
    }

    /// Never sent twice on its own: who may use the apps changed meanwhile, and the person sees that first.
    func setAccess(_ changes: [String: Bool], all: Bool) async throws -> HQMacAppsStatus {
        // What the person saw when they said yes: a change on the Mac while the check is up is refused there.
        let mark = try await revision(), more = changes.values.contains(true) || (all && status?.all != true)
        let params: [String: JSONValue] = ["revision": .string(mark), "changes": .object(changes.mapValues { .bool($0) }), "all": .bool(all)]
        guard more else { return try take(await mac.call("hq.apps.access", params, within: .seconds(60))) }
        return try take(await confirmed("hq.apps.access", prove("hq.apps.access"), params))
    }

    // MARK: Saying yes

    /// Thrown when the person cancelled the check: nothing was sent, and there is nothing to say.
    static let stopped = ComposioError(kind: .rejected, message: "")
    static func isStopped(_ error: any Error) -> Bool { error as? ComposioError == stopped }

    private func prove(_ method: String) async throws -> HQMacFullProof {
        let shared = await HQMacUnlock.shared
        switch await (unlock ?? shared).proveFull([.apps(method)], reason: hqText("Change connected apps on your Mac")) {
        case .allowed(let proof): return proof
        case .refused: throw Self.stopped
        case .cannot(let words): throw HQMacProblem(words: words)
        }
    }
    /// The only way `confirm` leaves this device: with a check just passed for this very call.
    private func confirmed(_ method: String, _ proof: HQMacFullProof, _ params: [String: JSONValue]) async throws -> JSONValue {
        guard proof.covers(.apps(method)) else { throw HQMacBots.unproven }
        return try await mac.call(method, params.merging(["confirm": true]) { $1 }, within: .seconds(60))
    }

    private func take(_ json: JSONValue) throws -> HQMacAppsStatus {
        guard let next = HQMacAppsStatus(json) else { throw mac.misread }
        status = next
        return next
    }
    private func forgetRead() { (details, linked) = ([:], [:]) }
    private func revision() async throws -> String {
        if let status { return status.revision }
        return try await readStatus().revision
    }
    /// Again once when something else on the Mac changed since the last read.
    private func fresh(_ work: (String) async throws -> JSONValue) async throws -> JSONValue {
        do { return try await work(revision()) } catch where HQMacBots.isStale(error) {
            return try await work(readStatus().revision)
        }
    }

    // MARK: Lists

    func toolkits(session: String, search: String, slugs: [String], cursor: String, limit: Int, connectedOnly: Bool) async throws(ComposioError) -> ToolkitPage {
        do {
            if slugs.count == 1 { return ToolkitPage(items: [try await detail(slugs[0]).toolkit], next: "") }
            if !slugs.isEmpty { return ToolkitPage(items: await known(slugs), next: "") }
            let answer = try await fresh { mark in
                var params: [String: JSONValue] = ["revision": .string(mark), "connected": .bool(connectedOnly), "scan": .bool(connectedOnly)]
                if !search.isEmpty { params["search"] = .string(String(search.prefix(300))) }
                if !cursor.isEmpty { params["cursor"] = .string(cursor) }
                return try await self.mac.call("hq.apps.catalog", params, within: .seconds(60))
            }
            guard let rows = answer["results"]?.array else { throw mac.misread }
            let items = rows.compactMap(Self.toolkit)
            if connectedOnly {
                if cursor.isEmpty { linked = [:] }
                for item in items { linked[item.slug] = item }
            }
            return ToolkitPage(items: items, next: answer["next"]?.string ?? "")
        } catch { throw Self.problem(error) }
    }

    private func known(_ slugs: [String]) async -> [ComposioToolkit] {
        let names = await names(), about = Dictionary(ComposioCatalog.featured.map { ($0.slug, $0.description) }, uniquingKeysWith: { first, _ in first })
        return slugs.compactMap { slug in
            if let app = linked[slug] { return app }
            guard let name = names[slug] ?? ComposioCatalog.featured.first(where: { $0.slug == slug })?.name else { return nil }
            return ComposioToolkit(slug: slug, name: name, logo: "", description: about[slug] ?? "", noAuth: false, account: nil)
        }
    }

    private static func toolkit(_ row: JSONValue) -> ComposioToolkit? {
        guard let slug = row["slug"]?.nonEmptyString else { return nil }
        let state = row["status"]?.string ?? ""
        return ComposioToolkit(slug: slug, name: row["name"]?.nonEmptyString ?? slug, logo: "", description: row["description"]?.string ?? "",
                               noAuth: row["noAuth"]?.bool == true,
                               account: state.isEmpty ? nil : ComposioAccount(id: "", status: state.uppercased(), reason: "", createdAt: "", alias: row["alias"]?.string ?? ""))
    }
    fileprivate static func account(_ row: JSONValue) -> ComposioAccount? {
        guard let id = row["id"]?.nonEmptyString else { return nil }
        return ComposioAccount(id: id, status: (row["status"]?.string ?? "").uppercased(), reason: "", createdAt: row["created"]?.string ?? "",
                               alias: row["alias"]?.string ?? "")
    }

    // MARK: One app

    /// `again` false: what was read in the last moments counts, for a page that asks for its parts one by one.
    func detail(_ slug: String, again: Bool = false) async throws -> Detail {
        if !again, let known = details[slug], known.at.duration(to: .now) < .seconds(3) { return known.detail }
        let answer = try await fresh { mark in
            try await self.mac.call("hq.apps.detail", ["revision": .string(mark), "slug": .string(slug)], within: .seconds(60))
        }
        return try keep(answer, slug)
    }
    @discardableResult
    private func keep(_ json: JSONValue?, _ slug: String) throws -> Detail {
        guard let json, let detail = Detail(json), detail.slug == slug else { throw mac.misread }
        details[slug] = (detail, .now)
        return detail
    }

    func tools(toolkit: String) async throws(ComposioError) -> [ComposioTool] {
        do { return try await detail(toolkit).tools ?? [] } catch { throw Self.problem(error) }
    }
    func accounts(_ slug: String) async throws(ComposioError) -> [ComposioAccount] {
        do { return try await detail(slug).accounts.map(\.account) } catch { throw Self.problem(error) }
    }

    /// Who an account is signed in as; nil when the app can't say.
    func identity(_ id: String) async throws(ComposioError) -> ComposioIdentity? {
        guard let known = details.values.first(where: { $0.detail.accounts.contains { $0.account.id == id } })?.detail,
              known.accounts.first(where: { $0.account.id == id })?.canIdentify == true else { return nil }
        do {
            let answer = try await onAccount("hq.apps.identity", id)
            guard let label = answer["label"]?.nonEmptyString else { return nil }
            return label.contains("@") ? ComposioIdentity(email: label) : ComposioIdentity(email: "", name: label)
        } catch { throw Self.problem(error) }
    }

    func rename(_ id: String, alias: String) async throws(ComposioError) {
        do { try await keepAnswer(onAccount("hq.apps.rename", id, ["alias": .string(alias)])) } catch { throw Self.problem(error) }
    }
    func disconnect(_ id: String) async throws(ComposioError) {
        do {
            let detail = try await keepAnswer(onAccount("hq.apps.disconnect", id, proof: prove("hq.apps.disconnect")))
            guard !detail.accounts.contains(where: { $0.account.id == id }) else { throw HQMacProblem(words: HQMacWords.didNot) }
        } catch { throw Self.problem(error) }
    }
    @discardableResult
    private func keepAnswer(_ answer: JSONValue) throws -> Detail {
        guard let slug = answer["detail"]?["app"]?["slug"]?.nonEmptyString else { throw mac.misread }
        return try keep(answer["detail"], slug)
    }

    /// A call about one account, over the version this device read. When that is out of date it is read again, and the
    /// call goes out once more only if the account is still the one the person saw.
    private func onAccount(_ method: String, _ id: String, _ more: [String: JSONValue] = [:], proof: HQMacFullProof? = nil) async throws -> JSONValue {
        guard let seen = details.values.first(where: { $0.detail.accounts.contains { $0.account.id == id } })?.detail else {
            throw HQMacProblem(words: hqText("This account is no longer connected."))
        }
        func send(_ detail: Detail) async throws -> JSONValue {
            var params: [String: JSONValue] = ["revision": .string(try await revision()), "slug": .string(detail.slug), "id": .string(id), "before": .string(detail.revision)]
            params.merge(more) { $1 }
            if let proof { return try await confirmed(method, proof, params) }
            return try await mac.call(method, params, within: .seconds(60))
        }
        do { return try await send(seen) } catch where HQMacBots.isStale(error) {
            try await readStatus()
            let now = try await detail(seen.slug, again: true)
            guard now.accounts.first(where: { $0.account.id == id }) == seen.accounts.first(where: { $0.account.id == id }) else { throw error }
            return try await send(now)
        }
    }

    // MARK: Signing in to an app

    func connect(_ slug: String, alias: String?) async throws -> HQMacAppTicket {
        let proof = try await prove("hq.apps.connect")
        func send(_ detail: Detail) async throws -> JSONValue {
            var params: [String: JSONValue] = ["revision": .string(try await revision()), "slug": .string(slug), "before": .string(detail.revision)]
            if let alias { params["alias"] = .string(alias) }
            return try await confirmed("hq.apps.connect", proof, params)
        }
        let answer: JSONValue
        do { answer = try await send(detail(slug)) } catch where HQMacBots.isStale(error) {
            try await readStatus()
            answer = try await send(detail(slug, again: true))
        }
        guard let ticket = answer["ticket"]?.nonEmptyString, let url = answer["url"]?.nonEmptyString else { throw mac.misread }
        let expires = answer["expiresAt"]?.double.map { Date(timeIntervalSince1970: $0 / 1000) } ?? Date().addingTimeInterval(900)
        return HQMacAppTicket(ticket: ticket, url: url, expires: expires)
    }

    func check(_ ticket: HQMacAppTicket, slug: String) async throws -> Bool {
        let answer = try await fresh { mark in
            try await self.mac.call("hq.apps.check", ["revision": .string(mark), "ticket": .string(ticket.ticket)], within: .seconds(30))
        }
        guard answer["connected"]?.bool == true else { return false }
        if answer["detail"] == nil || (try? keep(answer["detail"], slug)) == nil { details[slug] = nil }
        return true
    }

    nonisolated func cancel(_ ticket: HQMacAppTicket) {
        Task { _ = try? await mac.call("hq.apps.cancel", ["ticket": .string(ticket.ticket)]) }
    }

    /// Whether the app needs a sign-in the person makes at Composio first.
    func needsOwnSignIn(_ slug: String) -> Bool { details[slug]?.detail.custom == true }

    // MARK: Words

    static func problem(_ error: any Error) -> ComposioError {
        if let error = error as? ComposioError { return error }
        let away = (error as? RPCError).map { $0.isTimeout || $0.isConnectionLost || $0.isNotConnected } ?? false
        return ComposioError(kind: away ? .network : code(error) == "EXPIRED" ? .notFound : .rejected, message: HQMacWords.reason(error))
    }
    static func code(_ error: any Error) -> String? { (error as? RPCError)?.openClaw?.code }
}

nonisolated extension HQMacBots {
    var hasApps: Bool { offers("hq.apps.status") }
}
