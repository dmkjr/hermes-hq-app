// The model providers of the person's own Mac, read and changed from this device. A key goes to the Mac and nowhere
// else: it is in no list, log, copy or store here, and the Mac never sends one back.

import Foundation

nonisolated struct HQMacProvider: Equatable, Sendable, Identifiable {
    enum Kind: String, Sendable {
        case key, local
        /// Codex and Claude Code: they keep their own sign-in on the Mac.
        case app
        /// A server the person added.
        case custom
    }
    enum State: String, Sendable { case ready, off, noModel, missing, signedOut, unsupported, offline }

    var id: String
    var name: String
    var kind: Kind
    var state: State
    /// Of the Mac's own servers and those someone added.
    var address: String?
    /// How the saved key ends.
    var hint: String?
    var version: String?
    /// One plain sentence from the Mac: what is wrong, or where to sign in.
    var detail: String?
    /// The Mac keeps a key or an address for it.
    var saved: Bool

    static let own = "custom"

    init?(_ json: JSONValue) {
        guard let id = json["id"]?.nonEmptyString, let kind = json["kind"]?.string.flatMap(Kind.init) else { return nil }
        self.id = id
        self.kind = kind
        name = json["name"]?.nonEmptyString ?? id
        state = json["state"]?.string.flatMap(State.init) ?? .offline
        address = json["address"]?.nonEmptyString
        hint = json["hint"]?.nonEmptyString
        version = json["version"]?.nonEmptyString
        detail = json["detail"]?.nonEmptyString
        saved = json["saved"]?.bool ?? (kind == .custom || hint != nil)
    }

    /// Someone uses it, or tried to: it is in the list and not only in Add Provider.
    var listed: Bool { kind == .app || saved || state == .ready || (kind == .local && state == .noModel) }
}

nonisolated struct HQMacProviderList: Equatable, Sendable {
    /// The Mac can keep keys now.
    var storage: Bool
    /// This device may change what is saved. A new provider at its usual address always works.
    var canChange: Bool
    var providers: [HQMacProvider]

    init?(_ json: JSONValue) {
        guard let rows = json["providers"]?.array else { return nil }
        storage = json["storage"]?.bool != false
        canChange = json["canChange"]?.bool != false
        providers = rows.compactMap(HQMacProvider.init)
    }
}

/// What a save sends. Only what the person typed is in it.
nonisolated struct HQMacProviderChange: Sendable, CustomStringConvertible, CustomDebugStringConvertible, CustomReflectable {
    /// An id, or `HQMacProvider.own` for a new server.
    var provider: String
    var key: String?
    var address: String?
    var name: String?

    /// Never the key, also when something prints one.
    var description: String { "HQMacProviderChange(\(provider))" }
    var debugDescription: String { description }
    var customMirror: Mirror { Mirror(self, children: ["provider": provider]) }

    /// The Mac wants Face ID or the passcode first: what is saved changes, or a server someone names gets to read chats.
    func needsProof(saved: Bool) -> Bool { saved || provider.hasPrefix(HQMacProvider.own) || address != nil }
}

nonisolated extension HQMacBots {
    /// Providers can be added from here.
    var canAddProviders: Bool { offers("hq.providers.list") && changes("hq.providers.connect") }
    var hasProviders: Bool { offers("hq.providers.list") }

    func providers(refresh: Bool = false) async throws -> HQMacProviderList {
        guard let list = HQMacProviderList(try await call("hq.providers.list", refresh ? ["refresh": true] : [:], within: .seconds(60))) else { throw misread }
        return list
    }

    /// The Mac tries the key or address first and keeps nothing that does not work.
    func connect(_ change: HQMacProviderChange, saved: Bool, proof: HQMacFullProof?) async throws -> HQMacProvider {
        var params: [String: JSONValue] = ["provider": .string(change.provider)]
        if let key = change.key { params["key"] = .string(key) }
        if let address = change.address { params["address"] = .string(address) }
        if let name = change.name { params["name"] = .string(name) }
        if change.needsProof(saved: saved) {
            try prove(change.provider, proof)
            params["confirm"] = true
        }
        let answer = try await call("hq.providers.connect", params, within: .seconds(90))
        guard let provider = answer["provider"].flatMap(HQMacProvider.init) else { throw HQMacProblem(words: HQMacWords.didNot) }
        client.hqProvidersChanged()
        return provider
    }

    func renameProvider(_ id: String, to name: String, proof: HQMacFullProof?) async throws -> HQMacProvider {
        try prove(id, proof)
        let answer = try await call("hq.providers.rename", ["provider": .string(id), "name": .string(name), "confirm": true])
        guard let provider = answer["provider"].flatMap(HQMacProvider.init), provider.id == id else { throw HQMacProblem(words: HQMacWords.didNot) }
        client.hqProvidersChanged()
        return provider
    }

    func removeProvider(_ id: String, proof: HQMacFullProof?) async throws {
        try prove(id, proof)
        let answer = try await call("hq.providers.disconnect", ["provider": .string(id), "confirm": true], within: .seconds(60))
        guard let rows = answer["providers"]?.array,
              !rows.compactMap(HQMacProvider.init).contains(where: { $0.id == id && $0.saved }) else { throw HQMacProblem(words: HQMacWords.didNot) }
        client.hqProvidersChanged()
    }

    private func prove(_ provider: String, _ proof: HQMacFullProof?) throws {
        guard proof?.covers(.provider(provider)) == true else { throw Self.unproven }
    }

    // MARK: Shared with connected apps

    func call(_ method: String, _ params: [String: JSONValue] = [:], within: Duration = .seconds(30)) async throws -> JSONValue {
        guard offers(method) else { throw HQMacProblem(words: HQMacWords.updateForThis) }
        return try await client.openClawRequest(method, params: .object(params), timeout: within)
    }
    var misread: HQMacProblem { HQMacProblem(words: hqText("HQ couldn’t read what your Mac sent. Try again.")) }
}

nonisolated extension HQMacWords {
    /// A sentence of the Mac about something with a name. The table holds it with %@ in its place.
    static func named(_ words: String, _ name: String?) -> String {
        guard let name, !name.isEmpty, words.contains(name) else { return hqText(words) }
        let key = words.replacingOccurrences(of: name, with: "%@"), found = hqText(key)
        return found == key ? hqText(words) : found.replacingOccurrences(of: "%@", with: name)
    }
    static var updateForThis: String { hqText("Update HQ on your Mac to use this.") }
    /// Under the models a chat can use, where a Mac with an older HQ can't take a provider from here.
    static func addNote(_ client: (any GatewayClient)?) -> String? {
        guard let mac = HQMacBots(client), mac.client.openClawHandshake.isPopulated, !mac.hasProviders else { return nil }
        return hqText("Want more models?") + " " + updateForThis
    }
}

extension OpenClawGatewayClient {
    static let providersChanged = "hq.providers.changed"
    static let appsChanged = "hq.apps.changed"

    /// A provider was added, changed or removed, here or on the Mac: open lists and model pickers read again.
    nonisolated func hqProvidersChanged() {
        let id = account.id
        Task { @MainActor in ModelCatalogCache.shared.catalogDidChange(account: id) }
        hqYield(Self.providersChanged, session: "", payload: [:])
    }
}
