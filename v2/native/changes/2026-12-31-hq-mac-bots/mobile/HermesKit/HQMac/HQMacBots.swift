// Bots on the person's Mac, made and changed from this device. Everything here is asked only of a Mac that says it can
// do it, and only for accounts of HQ's Bots.

import Foundation

/// What a Bot may do without asking. In order: a later one may do more.
nonisolated enum HQMacAccess: String, CaseIterable, Comparable, Sendable, Identifiable {
    case ask, folder, full

    var id: String { rawValue }
    static func < (a: Self, b: Self) -> Bool { allCases.firstIndex(of: a)! < allCases.firstIndex(of: b)! }

    var name: String {
        switch self {
        case .ask: hqText("Ask first")
        case .folder: hqText("Work in its folder")
        case .full: hqText("Full access")
        }
    }
    var detail: String {
        switch self {
        case .ask: hqText("Reads its own folder. Asks before it changes a file, runs a command or uses anything else.")
        case .folder: hqText("Changes files in its own folder and opens web pages without asking. Asks before it goes outside it.")
        case .full: hqText("Never asks. It can read, change and delete anything you can on your Mac.")
        }
    }
}

/// One Bot as its editor needs it (`hq.bot.get`).
nonisolated struct HQMacBot: Equatable, Sendable {
    var id: String
    var name: String
    var about: String
    var emoji: String
    /// A `data:image/…` picture; empty without one.
    var avatar: String
    /// "provider/model".
    var model: String
    /// nil: the model's own.
    var thinking: String?
    var instructions: String
    var limit: Int
    var access: HQMacAccess
    var revision: Int
    /// The Bot has Full access and this device may not use such Bots.
    var barred: Bool

    init?(_ json: JSONValue) {
        guard let id = json["agentId"]?.nonEmptyString, let name = json["name"]?.string, let instructions = json["instructions"]?.string,
              let access = json["access"]?.string.flatMap(HQMacAccess.init), let revision = json["revision"]?.int else { return nil }
        self.id = id
        self.name = name
        self.instructions = instructions
        self.access = access
        self.revision = revision
        about = json["description"]?.string ?? ""
        emoji = json["emoji"]?.string ?? ""
        avatar = json["avatar"]?.string.flatMap { $0.hasPrefix("data:image/") ? $0 : nil } ?? ""
        model = json["model"]?.string ?? ""
        thinking = json["thinkingLevel"]?.nonEmptyString
        limit = json["instructionsLimit"]?.int ?? 100_000
        barred = json["phone"]?.string == "read"
    }
}

/// What a save sends. Only what the person changed is in it.
nonisolated struct HQMacBotChange: Equatable, Sendable {
    enum Set<Value: Equatable & Sendable>: Equatable, Sendable { case clear, to(Value) }

    var name: String?
    var avatar: Set<String>?
    var model: String?
    var thinking: Set<String>?
    var instructions: String?
    var access: HQMacAccess?

    var isEmpty: Bool { self == HQMacBotChange() }

    var params: [String: JSONValue] {
        var out: [String: JSONValue] = [:]
        if let name { out["name"] = .string(name) }
        if let avatar { if case .to(let picture) = avatar { out["avatar"] = .string(picture) } else { out["avatar"] = .null } }
        if let model { out["model"] = .string(model) }
        if let thinking { if case .to(let level) = thinking { out["thinkingLevel"] = .string(level) } else { out["thinkingLevel"] = .null } }
        if let instructions { out["instructions"] = .string(instructions) }
        if let access { out["access"] = .string(access.rawValue) }
        return out
    }
}

nonisolated struct HQMacModel: Equatable, Hashable, Sendable, Identifiable {
    var provider: String
    var providerName: String
    var model: String
    var name: String
    var levels: [String]

    var id: String { provider + "/" + model }

    init?(_ json: JSONValue) {
        guard let provider = json["provider"]?.nonEmptyString, let model = json["id"]?.nonEmptyString,
              json["available"]?.bool != false else { return nil }
        self.provider = provider
        self.model = model.hasPrefix(provider + "/") ? String(model.dropFirst(provider.count + 1)) : model
        providerName = json["providerName"]?.nonEmptyString ?? EnvKeys.providerDisplayName(forSlug: provider)
        name = json["name"]?.nonEmptyString ?? self.model
        levels = (json["thinkingLevels"]?.array ?? []).compactMap { $0.nonEmptyString ?? $0["id"]?.nonEmptyString ?? $0["value"]?.nonEmptyString }
    }
}

/// A Bot's notes, or About you.
nonisolated struct HQMacText: Equatable, Sendable {
    var text: String
    var revision: String
    var limit: Int
    var canSave: Bool

    init?(_ json: JSONValue) {
        guard let text = json["text"]?.string, let revision = json["revision"]?.string else { return nil }
        self.text = text
        self.revision = revision
        limit = json["limit"]?.int ?? .max
        canSave = json["canSave"]?.bool != false
    }
}

nonisolated struct HQMacSkill: Equatable, Sendable, Identifiable {
    var name: String
    var about: String
    var on: Bool
    /// New Bots get it too.
    var everyone: Bool
    var revision: JSONValue
    /// Why it can't be used as it is.
    var problem: String?
    var id: String { name }

    init?(_ json: JSONValue) {
        guard let name = json["name"]?.nonEmptyString, let on = json["on"]?.bool, let revision = json["revision"], !revision.isNull else { return nil }
        self.name = name
        self.on = on
        self.revision = revision
        about = json["description"]?.string ?? ""
        everyone = json["everyone"]?.bool == true
        problem = json["problem"]?.nonEmptyString
    }
}

/// Something HQ stops before it is sent, in the words the person reads.
nonisolated struct HQMacProblem: Error, LocalizedError, Equatable {
    var words: String
    var errorDescription: String? { words }
}

/// Bots on one Mac.
nonisolated struct HQMacBots: Sendable {
    let client: OpenClawGatewayClient

    /// nil for every other account.
    init?(_ client: (any GatewayClient)?) {
        guard let client = client as? OpenClawGatewayClient, client.account.isHQ else { return nil }
        self.client = client
    }

    /// Whether this Mac's HQ knows the call. An older one doesn't, and then nothing of it is on screen.
    func offers(_ method: String) -> Bool {
        client.openClawHandshake.isPopulated && client.hqCan(method)
    }
    /// The same, and HQ on the Mac takes changes now.
    func changes(_ method: String) -> Bool { offers(method) && !client.desk.macReadOnly }

    func isBarred(_ bot: String) -> Bool { client.desk.isReadOnly(bot) }
    /// This device may use Bots with Full access.
    var hasFull: Bool { client.desk.full }
    func access(of bot: String) -> HQMacAccess? { client.desk.access(of: bot) }

    var canCreate: Bool { changes("agents.create") }
    func canEdit(_ bot: String) -> Bool { changes("agents.update") && offers("hq.bot.get") && !isBarred(bot) }
    /// A Bot this device may only read: what it may do can still be lowered, and this device can be let in.
    func canOpenEditor(_ bot: String) -> Bool { changes("agents.update") && offers("hq.bot.get") }
    func canDuplicate(_ bot: String) -> Bool { changes("agents.duplicate") && !isBarred(bot) }
    /// The last Bot stays.
    func canDelete(_ bot: String) -> Bool { changes("agents.delete") && !isBarred(bot) && client.desk.botCount > 1 }
    /// Full access can be given from here: this device has it, or can ask for it.
    var canGiveFull: Bool { hasFull || changes("hq.phone.full") }

    // MARK: Bots

    func bot(_ id: String) async throws -> HQMacBot {
        guard let bot = HQMacBot(try await ask("hq.bot.get", ["agentId": .string(id)])), bot.id == id else { throw unread }
        client.desk.note(bot: id, revision: bot.revision, access: bot.access)
        return bot
    }

    func models() async throws -> [HQMacModel] {
        let answer = try await ask("models.list", [:])
        guard let rows = answer["models"]?.array else { throw unread }
        return rows.compactMap(HQMacModel.init)
    }

    /// Makes a Bot and says its id. `proof`: needed for Full access.
    func create(_ new: HQMacBotChange, proof: HQMacFullProof?) async throws -> String {
        var params = new.params
        // Left out when there is nothing to say: a new Bot starts without them anyway.
        for (key, value) in params where value.isNull { params[key] = nil }
        if new.access == .full {
            try await allow(.newBot, proof)
            params["confirmFullAccess"] = true
        }
        let answer = try await ask("agents.create", params)
        guard answer["ok"]?.bool == true, let id = answer["agentId"]?.nonEmptyString else { throw unsure }
        tell()
        return id
    }

    /// One save for everything that changed, over the version the person read.
    func update(_ bot: HQMacBot, _ change: HQMacBotChange, proof: HQMacFullProof?) async throws {
        guard !change.isEmpty else { return }
        var params = change.params
        params["agentId"] = .string(bot.id)
        params["expectedRevision"] = .number(Double(bot.revision))
        if change.access == .full, bot.access != .full {
            try await allow(.bot(bot.id), proof)
            params["confirmFullAccess"] = true
        }
        let answer = try await ask("agents.update", params)
        guard answer["ok"]?.bool == true, answer["agentId"]?.string == bot.id else { throw unsure }
        client.desk.note(bot: bot.id, revision: answer["revision"]?.int, access: change.access)
        tell()
    }

    func duplicate(_ id: String, name: String? = nil) async throws -> String {
        var params: [String: JSONValue] = ["agentId": .string(id)]
        if let name { params["name"] = .string(name) }
        let answer = try await ask("agents.duplicate", params)
        guard answer["ok"]?.bool == true, let copy = answer["agentId"]?.nonEmptyString, copy != id else { throw unsure }
        tell()
        return copy
    }

    func delete(_ id: String) async throws {
        do {
            let answer = try await ask("agents.delete", ["agentId": .string(id)])
            guard answer["ok"]?.bool == true, answer["agentId"]?.string == id else { throw unsure }
        } catch let error as RPCError where error.openClaw?.code == "NOT_FOUND" {
            // Deleted elsewhere: it is gone, as asked.
        }
        tell()
    }

    /// Full access takes this device's own right first, then the Bot's. One check covers both, seconds apart.
    private func allow(_ action: HQMacFullProof.Action, _ proof: HQMacFullProof?) async throws {
        guard proof?.covers(action) == true else { throw Self.unproven }
        if !hasFull { try await setPhoneFull(true, proof: proof) }
        guard proof?.covers(action) == true else { throw Self.unproven }
    }

    /// "This iPhone may use Bots with full access". On takes a check made for exactly that; off never asks.
    func setPhoneFull(_ on: Bool, proof: HQMacFullProof?) async throws {
        guard !on || proof?.covers(.phone) == true else { throw Self.unproven }
        let answer = try await ask("hq.phone.full", on ? ["on": true, "confirm": true] : ["on": false])
        guard let full = answer["full"]?.bool, full == on else { throw unsure }
        client.desk.setFull(full)
        client.hqAgentsChanged()
    }

    // MARK: Notes, About you, skills

    func notes(_ bot: String) async throws -> HQMacText { try text(try await ask("hq.notes.get", ["agentId": .string(bot)])) }
    func saveNotes(_ bot: String, _ words: String, over revision: String) async throws -> HQMacText {
        try text(try await ask("hq.notes.save", ["agentId": .string(bot), "revision": .string(revision), "text": .string(words)]))
    }
    func aboutYou() async throws -> HQMacText { try text(try await ask("hq.about.get", [:])) }
    func saveAboutYou(_ words: String, over revision: String) async throws -> HQMacText {
        try text(try await ask("hq.about.save", ["revision": .string(revision), "text": .string(words)]))
    }

    func skills(_ bot: String) async throws -> [HQMacSkill] {
        guard let rows = try await ask("hq.skills.list", ["agentId": .string(bot)])["skills"]?.array else { throw unread }
        return rows.compactMap(HQMacSkill.init)
    }
    func setSkill(_ skill: HQMacSkill, on: Bool, for bot: String) async throws -> HQMacSkill {
        let answer = try await ask("hq.skills.set", ["agentId": .string(bot), "name": .string(skill.name), "on": .bool(on), "revision": skill.revision])
        guard let row = answer["skill"], let saved = HQMacSkill(row), saved.name == skill.name, saved.on == on else { throw unsure }
        return saved
    }

    /// Everything the Bot made or named in its chats, and what was sent to it. Newest first.
    func files(_ bot: String) async throws -> (files: [HQMacFile], more: Bool) {
        let answer = try await ask("hq.files.list", ["agentId": .string(bot)])
        guard let rows = answer["files"]?.array else { throw unread }
        return (rows.compactMap(HQMacFile.init), answer["more"]?.bool == true)
    }
    /// The same of several Bots. One that cannot be read leaves the others there.
    func files(of bots: [String]) async throws -> (files: [HQMacFile], more: Bool) {
        var all: [HQMacFile] = [], more = false, problem: (any Error)?, read = false
        for bot in bots {
            do {
                let one = try await files(bot)
                all += one.files
                more = more || one.more
                read = true
            } catch is CancellationError { throw CancellationError() } catch { problem = error }
        }
        if !read, let problem { throw problem }
        return (all.sorted { ($0.at ?? .distantPast) > ($1.at ?? .distantPast) }, more)
    }

    // MARK: Asking

    private func ask(_ method: String, _ params: [String: JSONValue]) async throws -> JSONValue {
        guard offers(method) else { throw HQMacProblem(words: hqText("Update HQ on your Mac to do this here.")) }
        return try await client.openClawRequest(method, params: .object(params), timeout: .seconds(30))
    }
    private func text(_ json: JSONValue) throws -> HQMacText {
        guard let text = HQMacText(json) else { throw unread }
        return text
    }
    /// The lists read again.
    private func tell() { client.hqBotsChanged() }

    private var unread: HQMacProblem { HQMacProblem(words: hqText("HQ couldn’t read what your Mac sent. Try again.")) }
    private var unsure: HQMacProblem { HQMacProblem(words: HQMacWords.didNot) }
    static var unproven: HQMacProblem { HQMacProblem(words: hqText("Confirm that it is you before you allow this.")) }

    /// Someone changed it meanwhile: it is read again, never sent again.
    static func isStale(_ error: any Error) -> Bool { (error as? RPCError)?.openClaw?.code == "CONFLICT" }
}

extension OpenClawGatewayClient {
    /// The Bots of this Mac changed from here: the lists and this device's own rights are read again.
    nonisolated func hqBotsChanged() {
        hqYield("profiles.changed", session: "", payload: [:])
        hqAgentsChanged()
    }
}

extension GatewayAccount {
    /// An OpenClaw of someone's own, with its own Sessions list and shorter menus. HQ's Bots speak the same way but have what Hermes' have.
    nonisolated var isStockOpenClaw: Bool { isOpenClaw && !isHQ }
}
