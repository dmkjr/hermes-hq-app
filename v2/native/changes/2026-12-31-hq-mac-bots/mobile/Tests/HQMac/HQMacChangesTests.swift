// Edit, Regenerate, Rewind to Here, Branch, files and thinking in a chat with a Bot on the person's Mac.

import Foundation
import Testing
import UIKit
@testable import HermesHQNative

extension HQMacTests { @MainActor @Suite("Changing a chat on your Mac", .serialized) struct Changes {
    private nonisolated static let sent = "hqm-22222222-2222-3333-4444-555555555555"
    private nonisolated static let newer = ["chat.rewind", "sessions.branch", "hq.files.list", "hq.files.read", "sessions.patch"]

    private nonisolated static func said(_ role: String, _ id: String, _ seq: Double, _ text: String, _ extra: [String: JSONValue] = [:]) -> JSONValue {
        var row: [String: JSONValue] = ["role": .string(role), "timestamp": .number(1_790_000_000_000 + seq * 1000),
                                        "__openclaw": ["id": .string(id), "seq": .number(seq)],
                                        "content": [["type": "text", "text": .string(text)]]]
        row.merge(extra) { $1 }
        return .object(row)
    }
    private nonisolated static func mark(_ id: String, _ seq: Double, _ send: String) -> [String: JSONValue] {
        ["__openclaw": ["id": .string(id), "seq": .number(seq), "sent": ["id": .string(send)]]]
    }
    private nonisolated static func talk(_ thinking: String? = nil) -> [JSONValue] {
        var last: [JSONValue] = [["type": "text", "text": "Rain, so take a coat."]]
        if let thinking { last.insert(["type": "thinking", "thinking": .string(thinking)], at: 0) }
        return [
            said("user", "m-1", 1, "Plan my day", mark("m-1", 1, "hqm-11111111-2222-3333-4444-555555555555")),
            said("assistant", "m-2", 2, "Done."),
            said("user", "m-3", 3, "And the weather?", mark("m-3", 3, sent)),
            said("assistant", "m-4", 4, "", ["content": .array(last)]),
        ]
    }

    @MainActor private final class Open {
        let mac: TalkingMac, client: OpenClawGatewayClient, chat: LiveChatSession
        init(_ mac: TalkingMac, _ client: OpenClawGatewayClient, _ chat: LiveChatSession) { (self.mac, self.client, self.chat) = (mac, client, chat) }
        func close() {
            chat.stopObserving()
            chat.stopListening()
            HQMacOutbox.shared.purge(accountId: client.account.id)
            client.shutdown()
            mac.stop()
        }
        var words: [String] { chat.messages.map { ChatTranscript.messageText($0) } }
        func id(_ text: String) throws -> String { try #require(chat.messages.first { ChatTranscript.messageText($0) == text }?.id) }
    }

    private func open(_ methods: [String] = newer, features: [String] = ["session.look", "thinking"], _ history: JSONValue? = nil) async throws -> Open {
        let mac = try await TalkingMac(extra: methods, features: features)
        let page = history ?? TalkingMac.history(Self.talk())
        mac.on("chat.history") { _ in .ok(page) }
        let client = mac.client()
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        HQMacOutbox.shared.purge(accountId: client.account.id)
        HQMacOutbox.shared.connect(client)
        let chat = LiveChatSession(client: client, account: client.account, profile: "otto", storedSessionId: TalkingMac.chat, title: "otto",
                                   head: nil, cache: makeTempCache(), resolveSessionId: nil)
        chat.start()
        try #require(await BotsTest.waitUntil(.seconds(20)) { !mac.seen("chat.history").isEmpty && chat.connection == .ready && !chat.messages.isEmpty })
        return Open(mac, client, chat)
    }

    private nonisolated static func changed() -> JSONValue {
        ["sessionId": "s-2", "cut": 2, "runId": "hqm-9", "status": "started", "entry": ["key": .string(TalkingMac.chat), "sessionId": "s-2"]]
    }

    @Test func anEditCutsWhatCameAfterAndNamesTheMessage() async throws {
        let o = try await open()
        defer { o.close() }
        o.mac.on("chat.rewind") { _ in .ok(Self.changed()) }
        #expect(o.chat.hqEdit(try o.id("And the weather?"), to: "And the news?") { Issue.record("\($0)") })
        #expect(o.words == ["Plan my day", "Done.", "And the news?"], "at once: \(o.words)")
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.mac.seen("chat.rewind").count == 1 })
        let asked = try #require(o.mac.seen("chat.rewind").first)
        #expect(asked["action"] == "edit" && asked["targetId"] == "m-3" && asked["message"] == "And the news?", "\(asked)")
        #expect(asked["expectedSessionId"] == "s-1" && asked["sessionKey"] == .string(TalkingMac.chat), "\(asked)")
        #expect(asked["lastSentId"] == .string(Self.sent), "\(asked)")
        #expect(asked["idempotencyKey"]?.string?.isEmpty == false)
    }

    @Test func regenerateAsksForTheLastReplyAgain() async throws {
        let o = try await open()
        defer { o.close() }
        o.mac.on("chat.rewind") { _ in .ok(Self.changed()) }
        #expect(o.chat.hqCanRegenerate)
        #expect(o.chat.hqRegenerate { Issue.record("\($0)") })
        #expect(o.words == ["Plan my day", "Done.", "And the weather?"], "\(o.words)")
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.mac.seen("chat.rewind").first?["targetId"] == "m-4" })
        #expect(o.mac.seen("chat.rewind").first?["action"] == "again")
    }

    @Test func aLostAnswerIsAskedForAgainUnderTheSameId() async throws {
        let o = try await open()
        defer { o.close() }
        let tries = Locked(0)
        o.mac.on("chat.rewind") { _ in
            tries.mutate { $0 += 1 }
            return tries.value == 1 ? .lost : .ok(Self.changed())
        }
        #expect(o.chat.hqRewind(to: try o.id("Plan my day")) { Issue.record("\($0)") })
        #expect(await BotsTest.waitUntil(.seconds(20)) { o.mac.seen("chat.rewind").count == 2 })
        let keys = Set(o.mac.seen("chat.rewind").compactMap { $0["idempotencyKey"]?.string })
        #expect(keys.count == 1, "the Mac does it once: \(keys)")
    }

    @Test func aRefusalPutsTheChatBackAndSaysWhy() async throws {
        let o = try await open()
        defer { o.close() }
        o.mac.on("chat.rewind") { _ in .no("CONFLICT", "This chat has changed. Look at it again before you change it.") }
        let before = o.words
        var said: String?
        #expect(o.chat.hqRewind(to: try o.id("Plan my day")) { said = $0 })
        #expect(await BotsTest.waitUntil(.seconds(10)) { said != nil })
        #expect(said == "This chat has changed. Look at it again before you change it.")
        #expect(o.words == before, "\(o.words)")
        #expect(o.chat.hqCanRewind, "it can be tried again")
    }

    @Test func aBranchIsAChatOfItsOwn() async throws {
        let o = try await open()
        defer { o.close() }
        o.mac.on("sessions.branch") { params in .ok(["key": params["newKey"] ?? "", "sessionId": "s-9"]) }
        let whole = try await o.chat.hqBranch(fromMessage: nil)
        let part = try await o.chat.hqBranch(fromMessage: o.id("Done."))
        let asked = o.mac.seen("sessions.branch")
        #expect(asked.first?["targetId"] == nil && asked.last?["targetId"] == "m-2", "\(asked)")
        #expect(whole.storedId.hasPrefix("agent:otto:") && whole.storedId != part.storedId)
        #expect(o.words.count == 4, "this chat keeps everything")
    }

    @Test func anOlderMacIsAskedForNoneOfIt() async throws {
        let o = try await open([], features: [])
        defer { o.close() }
        #expect(!o.chat.hqCanRewind && !o.chat.hqCanRegenerate && !o.chat.hqCanBranch)
        #expect(o.chat.messages.allSatisfy { !o.chat.canRewind($0.id) })
        let menu = try #require(o.chat.hqMenu)
        #expect(!menu.offers(.files) && !menu.offers(.branch) && !menu.offers(.changes) && menu.offers(.rename) && menu.offers(.find))
        var state = ChatMenuState()
        state.mac = menu
        let offered = ChatMenuModel.more(state).map(\.id)
        #expect(!offered.contains(.files) && !offered.contains(.branch), "\(offered)")
    }

    @Test func aFileComesPieceByPieceUnderTheIdTheMacGaveIt() async throws {
        let o = try await open()
        defer { o.close() }
        let first = Data(repeating: 1, count: 300), second = Data(repeating: 2, count: 200)
        o.mac.on("hq.files.list") { _ in
            .ok(["files": [["id": "f-1", "name": "trip plan.md", "mime": "text/markdown", "size": 500, "at": 1_790_000_000_000, "kind": "made",
                            "picture": false, "state": "ok", "written": ["file:///Users/me/bots/otto/trip%20plan.md"]],
                           ["id": "f-2", "name": "old.pdf", "size": 0, "kind": "named", "picture": false, "state": "missing", "written": []]],
                 "more": true])
        }
        let conflicts = Locked(0)
        o.mac.on("hq.files.read") { params in
            guard params["offset"]?.double == 300 else {
                return .ok(["id": "f-1", "name": "trip plan.md", "size": 500, "revision": "r-1", "offset": 0, "data": .string(first.base64EncodedString()), "next": 300])
            }
            conflicts.mutate { $0 += 1 }
            if conflicts.value == 1 { return .no("CONFLICT", "This file changed while it was opening. Try again.") }
            return .ok(["id": "f-1", "name": "trip plan.md", "size": 500, "revision": "r-1", "offset": 300, "data": .string(second.base64EncodedString()), "next": .null])
        }
        let files = try #require(o.chat.hqFiles)
        let (list, more) = try await files.list()
        #expect(list.map(\.id) == ["f-1", "f-2"] && more && list[1].blocked != nil && list[0].blocked == nil)
        let to = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: to) }
        // As a link in the reply names it.
        _ = try await files.download("/api/fs/download", query: [URLQueryItem(name: "path", value: "/Users/me/bots/otto/trip plan.md")], to: to,
                                     ceiling: 1 << 20, priority: 1, progress: nil)
        #expect(try Data(contentsOf: to) == first + second)
        let reads = o.mac.seen("hq.files.read")
        #expect(reads.count == 4 && reads[2]["offset"] == nil && reads[3]["revision"] == "r-1", "once more from the start: \(reads)")
        #expect(reads.allSatisfy { $0["id"] == "f-1" && $0["path"] == nil }, "a phone never names a place")
        await #expect(throws: MediaLoadError.self) {
            _ = try await files.download("", query: [URLQueryItem(name: "path", value: "/etc/hosts")], to: to, ceiling: 1 << 20, priority: 1, progress: nil)
        }
        #expect(o.mac.seen("hq.files.read").count == 4, "a place the Mac did not name is never asked for")
    }

    @Test func whatTheBotThoughtShowsAndGoesOnWhereItWas() async throws {
        let kept = try await open(newer(), TalkingMac.history(Self.talk("It is November there.")))
        #expect(kept.chat.messages.last?.parts.first == .reasoning("It is November there."), "\(String(describing: kept.chat.messages.last?.parts))")
        kept.close()

        var page = TalkingMac.history(Array(Self.talk().prefix(3)), running: "hqm-7", text: "").object ?? [:]
        page["inFlightRun"] = ["runId": "hqm-7", "text": "", "thinking": "First the map"]
        let o = try await open(newer(), .object(page))
        defer { o.close() }
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.chat.messages.last?.parts == [.reasoning("First the map")] }, "\(String(describing: o.chat.messages.last?.parts))")
        o.mac.event("agent", ["runId": "hqm-7", "sessionKey": .string(TalkingMac.chat), "stream": "thinking", "data": ["delta": ", then the train."]])
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.chat.messages.last?.parts == [.reasoning("First the map, then the train.")] },
                "\(String(describing: o.chat.messages.last?.parts))")
    }
    private func newer() -> [String] { Self.newer }

    @Test func theModelAndItsLevelComeFromTheMac() async throws {
        var page = TalkingMac.history(Self.talk()).object ?? [:]
        page["sessionInfo"] = ["hasActiveRun": false, "model": "claude/opus-5", "modelProvider": "claude", "thinkingLevel": "off"]
        let o = try await open(newer(), .object(page))
        defer { o.close() }
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.chat.modelState.model == "opus-5" }, "\(o.chat.modelState)")
        #expect(o.chat.modelState.provider == "claude" && o.chat.modelState.reasoningEffort == "none", "\(o.chat.modelState)")
        o.mac.on("sessions.patch") { params in
            .ok(["ok": true, "key": params["key"] ?? "", "entry": ["key": params["key"] ?? "", "sessionId": "s-1", "thinkingLevel": params["thinkingLevel"] ?? .null]])
        }
        _ = try await o.client.call("config.set", ["session_id": .string(TalkingMac.chat), "key": "reasoning", "value": "max"], timeout: .seconds(10))
        #expect(o.mac.seen("sessions.patch").last?["thinkingLevel"] == "max", "as the Mac offers it: \(o.mac.seen("sessions.patch"))")
    }

    @Test func onlyModelsThatWorkNowAreOffered() {
        let options = HQMac.modelOptions(["models": [
            ["id": "claude/opus-5", "provider": "claude", "providerName": "Claude", "name": "Opus 5", "available": true, "reasoning": true, "thinkingLevels": ["low", "max"]],
            ["id": "local/tiny", "provider": "local", "providerName": "On this Mac", "name": "tiny", "available": true, "reasoning": false, "thinkingLevels": []],
            ["id": "codex/gpt", "provider": "codex", "providerName": "Codex", "available": false],
        ]])
        let providers = options["providers"]?.array ?? []
        #expect(providers.map { $0["name"]?.string } == ["Claude", "On this Mac"], "\(options)")
        #expect(providers.last?["capabilities"]?["tiny"]?["reasoning"] == false, "no levels, none shown")
    }
} }
