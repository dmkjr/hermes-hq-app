// The files of a chat with a Bot on the person's own Mac: what the Bot made or named, and what the person sent. This
// phone never asks for a place on the Mac. It asks for a file in the Mac's own list for the chat, piece by piece.

import Foundation

nonisolated struct HQMacFile: Identifiable, Hashable, Sendable {
    enum Kind: String, Sendable { case made, named, sent }
    let id: String
    let name: String
    let size: Int64
    let at: Date?
    let kind: Kind
    let picture: Bool
    /// Nil while it opens; else why it does not.
    let blocked: String?
    let written: [String]
    /// The chat it is in. A file is only read through its chat.
    let chat: String

    init?(_ row: JSONValue) {
        guard let id = row["id"]?.nonEmptyString, let name = row["name"]?.nonEmptyString else { return nil }
        self.id = id
        self.name = name
        size = Int64(row["size"]?.double ?? 0)
        at = row["at"]?.double.map { Date(timeIntervalSince1970: $0 / 1000) }
        kind = row["kind"]?.string.flatMap(Kind.init) ?? .named
        picture = row["picture"]?.bool == true
        blocked = switch row["state"]?.string {
        case "missing": hqText("No longer there")
        case "tooLarge": hqText("Larger than 20 MB. Open it on your Mac.")
        default: nil
        }
        chat = row["sessionKey"]?.string ?? ""
        written = (row["written"]?.array ?? []).compactMap(\.string)
    }

    /// The path the loader knows it by.
    var path: String { Self.prefix + id }
    static let prefix = "hq-file:"

    /// A place as a Bot writes it, without what a link puts around it.
    static func place(_ written: String) -> String {
        var text = written.trimmingCharacters(in: .whitespaces)
        if text.hasPrefix("<"), text.hasSuffix(">") { text = String(text.dropFirst().dropLast()) }
        for scheme in ["file://localhost/", "file:///", "sandbox:///", "sandbox:/"] where text.lowercased().hasPrefix(scheme) {
            text = "/" + text.dropFirst(scheme.count)
            break
        }
        return text.removingPercentEncoding ?? text
    }
}

nonisolated struct HQMacFiles: FileDownloads {
    let mac: OpenClawGatewayClient
    let chat: String

    init?(_ client: (any GatewayClient)?, chat: String?) {
        guard let mac = client as? OpenClawGatewayClient, mac.account.isHQ, let chat, !chat.isEmpty else { return nil }
        self.mac = mac
        self.chat = chat
    }

    @MainActor static func serves(_ accountId: String) -> Bool { AttachmentCenter.existing(accountId)?.client.account.isHQ == true }

    /// Newest first. `more`: older ones exist that the Mac did not name.
    func list() async throws -> (files: [HQMacFile], more: Bool) {
        guard mac.hqCan("hq.files.list") else { throw MediaLoadError.onMac(hqText("Update HQ on your Mac to open files here.")) }
        let answer = try await mac.openClawRequest("hq.files.list", params: .object(["sessionKey": .string(chat)]))
        return ((answer["files"]?.array ?? []).compactMap(HQMacFile.init), answer["more"]?.bool == true)
    }

    func id(of path: String) async throws -> String {
        if path.hasPrefix(HQMacFile.prefix) { return String(path.dropFirst(HQMacFile.prefix.count)) }
        let place = HQMacFile.place(path)
        guard let file = try await list().files.first(where: { $0.written.contains { HQMacFile.place($0) == place } }) else {
            throw MediaLoadError.onMac(hqText("This file is no longer in this chat."))
        }
        if let blocked = file.blocked { throw MediaLoadError.onMac(blocked) }
        return file.id
    }

    func download(_ path: String, query: [URLQueryItem], to file: URL, ceiling: Int64, priority: Float,
                  progress: (@Sendable (_ received: Int64, _ expected: Int64) -> Void)?) async throws -> HTTPURLResponse {
        do {
            let id = try await id(of: query.first { $0.name == "path" }?.value ?? "")
            try await Self.read(mac, "hq.files.read", ["sessionKey": .string(chat), "id": .string(id)], to: file, ceiling: ceiling, progress)
            return HTTPURLResponse()
        } catch let error as MediaLoadError {
            throw error
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw MediaLoadError.onMac(HQMacWords.reason(error))
        }
    }

    /// Any file the Mac hands over in pieces.
    static func read(_ mac: OpenClawGatewayClient, _ method: String, _ which: [String: JSONValue], to file: URL, ceiling: Int64,
                     _ progress: (@Sendable (Int64, Int64) -> Void)?) async throws {
        do {
            try await pieces(mac, method, which, to: file, ceiling: ceiling, progress)
        } catch let error as RPCError where error.openClaw?.code == "CONFLICT" {
            try await pieces(mac, method, which, to: file, ceiling: ceiling, progress)   // it was being written: once more from the start
        }
    }

    private static func pieces(_ mac: OpenClawGatewayClient, _ method: String, _ which: [String: JSONValue], to file: URL, ceiling: Int64,
                               _ progress: (@Sendable (Int64, Int64) -> Void)?) async throws {
        try? FileManager.default.removeItem(at: file)
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try Data().write(to: file)
        let handle = try FileHandle(forWritingTo: file)
        defer { try? handle.close() }
        var params = which
        var got: Int64 = 0
        while true {
            try Task.checkCancellation()
            let piece = try await mac.openClawRequest(method, params: .object(params), timeout: .seconds(60))
            guard let data = piece["data"]?.string.flatMap({ Data(base64Encoded: $0) }), let size = piece["size"]?.double.map({ Int64($0) }) else {
                throw MediaLoadError.onMac(HQMacWords.noAnswer)
            }
            guard size <= ceiling else { throw MediaLoadError.tooLarge }
            try handle.write(contentsOf: data)
            got += Int64(data.count)
            progress?(got, size)
            guard let next = piece["next"]?.double.map({ Int64($0) }) else { break }
            // Each piece starts where the last one ended, or the file would come out wrong.
            guard next == got, !data.isEmpty, let revision = piece["revision"]?.nonEmptyString else { throw MediaLoadError.onMac(HQMacWords.noAnswer) }
            params["offset"] = .number(Double(next))
            params["revision"] = .string(revision)
        }
    }
}

extension LiveChatSession {
    /// What this chat's ⋯ offers with the Mac's Bot. Nil for any other gateway.
    var hqMenu: HQMacMenu? {
        guard account.isHQ else { return nil }
        return HQMacMenu(writes: hqWritableMac != nil, files: hqFiles != nil, branch: hqCanBranch)
    }

    var hqFiles: HQMacFiles? {
        guard let files = HQMacFiles(client, chat: storedSessionId), files.mac.hqCan("hq.files.list") else { return nil }
        return files
    }
}
