// What a person meets every day with the Bots on their Mac: Favorites, a Mac that takes no changes, schedules, a Bot
// that was changed, threads, files by name, and what a step wrote.

import Foundation
import Testing
import UIKit
@testable import HermesHQNative

extension HQMacTests { @MainActor @Suite("Every day with your Mac's Bots", .serialized) struct Everyday {
    private nonisolated static let methods = Bots.calls + ["hq.files.list", "hq.files.read", "sessions.branch", "sessions.patch", "projects.list"]

    private nonisolated static func row(_ id: String, name: String? = nil, model: String? = nil, access: String = "ask", phone: String? = nil) -> JSONValue {
        var row: [String: JSONValue] = ["id": .string(id), "name": .string(name ?? id), "access": .string(access), "revision": 3]
        if let phone { row["phone"] = .string(phone) }
        if let model { row["model"] = ["primary": .string(model)] }
        return .object(row)
    }
    private nonisolated static func list(_ rows: [JSONValue]) -> TalkingMac.Reply { .ok(["defaultId": "otto", "mainKey": "main", "agents": .array(rows)]) }
    private nonisolated static func bot(_ changes: [String: JSONValue] = [:]) -> TalkingMac.Reply {
        var bot: [String: JSONValue] = ["agentId": "otto", "name": "otto", "description": "", "emoji": "", "avatar": "", "model": "demo/plain", "thinkingLevel": .null,
                                        "instructions": "Be brief.", "instructionsLimit": 100_000, "access": "ask", "revision": 3, "phone": "full"]
        bot.merge(changes) { $1 }
        return .ok(.object(bot))
    }
    private nonisolated static let models: JSONValue = ["models": [
        ["id": "plain", "provider": "demo", "providerName": "Demo", "name": "Plain", "available": true, "thinkingLevels": ["low", "high"]],
        ["id": "small", "provider": "demo", "providerName": "Demo", "name": "Small", "available": true, "thinkingLevels": []],
    ]]

    private func open(_ rows: [JSONValue] = [Self.row("otto")], full: Bool = false) async throws -> (TalkingMac, OpenClawGatewayClient) {
        let mac = try await TalkingMac(extra: Self.methods, full: full)
        mac.on("agents.list") { _ in Self.list(rows) }
        mac.on("models.list") { _ in .ok(Self.models) }
        mac.on("hq.bot.get") { _ in Self.bot() }
        let client = mac.client()
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        _ = try? await client.get("/api/profiles")
        return (mac, client)
    }
    private func unlocked() -> HQMacUnlock { HQMacUnlock(check: { _ in .passed }, center: NotificationCenter()) }
    private func defaults() -> UserDefaults { UserDefaults(suiteName: "test.hq-mac.\(UUID().uuidString)")! }

    // MARK: Favorites

    @Test func favoritesOfTheMacStayApartFromEveryOtherAccounts() {
        let defaults = defaults(), account = "x|hq:mac-1", key = QuickTileStore.ownKey(account)
        // What an earlier version left in the list all accounts share, never changed: it goes, so Hermes gets its own start.
        QuickTileStore.save(QuickTileList(tiles: HQMacFavorites.starter(bot: "otto", name: "otto")), defaults, notifySync: false, key: QuickTileStore.key)
        HQMacFavorites.takeOver(account, key, defaults)
        #expect(defaults.data(forKey: QuickTileStore.key) == nil && defaults.data(forKey: key) == nil)

        // Tiles the person added on the Mac's account move out; the others stay.
        var mine = QuickTile(id: "a", kind: .botCard, name: "otto"), theirs = QuickTile(id: "b", kind: .botCard, name: "ivy")
        (mine.gatewayId, theirs.gatewayId) = (account, "x|hermes")
        QuickTileStore.save(QuickTileList(tiles: [mine, theirs]), defaults, notifySync: false, key: QuickTileStore.key)
        HQMacFavorites.takeOver(account, key, defaults)
        #expect(QuickTileStore.load(defaults, key: key).tiles.map(\.id) == ["a"])
        #expect(QuickTileStore.load(defaults, key: QuickTileStore.key).tiles.map(\.id) == ["b"])
        #expect(QuickTileStore.ownKey("x|hq:mac-2") != key, "every Mac has its own")
    }

    @Test func aTileWhoseBotIsGoneSaysSoInTheseBotsWords() async throws {
        let (mac, client) = try await open()
        defer { client.shutdown(); mac.stop() }
        var tile = QuickTile(id: "a", kind: .openChat, name: "wren")
        (tile.bot, tile.botName) = ("wren", "Wren")
        func words(_ account: String) -> String? {
            QuickTileRules.missing(tile, world: QuickTileWorld(bots: ["otto": "otto"], currentGatewayId: account))
        }
        #expect(words(client.account.id) == "Wren isn’t on your Mac any more.")
        #expect(words(mac.client(hq: false).account.id) == "Wren isn’t on this gateway.", "any other account as before")
    }

    // MARK: A Mac that takes no changes

    @MainActor private final class Holder: SessionsServices { var sessionStore: SessionStore? }

    @Test func aMacThatTakesNoChangesIsOfferedNone() async throws {
        let (mac, client) = try await open()
        defer { client.shutdown(); mac.stop() }
        let store = SessionStore(client: client, account: client.account, cacheDirectory: BotsTest.tempDirectory(), timing: .fast)
        defer { store.stop() }
        let services = TabRecordingServices(), holder = Holder(), host = UIViewController()
        services.account = client.account
        services.bots = [Bot(id: "otto", name: "otto", role: nil, preview: nil, lastActive: nil, isWorking: false, unread: false, pinned: false,
                             pinOrder: nil, sectionName: nil, hidden: false, canonicalSessionId: nil, head: nil)]
        holder.sessionStore = store
        let organizer = SessionsOrganizer(host: host, services: services, sessionsServices: holder)
        var chat = SessionSummary(id: "agent:otto:hq-1", profile: "otto", title: "Garden plan", unread: false, isRunning: false)
        func offered() -> Set<String> {
            func titles(_ nodes: [BotMenuNode]) -> [String] {
                nodes.flatMap { node in
                    switch node.kind {
                    case .tiles(let inner), .inline(let inner): titles(inner)
                    default: [node.title]
                    }
                }
            }
            return Set(titles(organizer.menuNodes(for: chat)) + organizer.trailingActions(for: chat, key: "x").actions.compactMap(\.title))
        }
        let changes: Set<String> = ["Pin", "Rename…", "Start Over…", "Move to Project", "Archive", "Delete Chat"]
        #expect(changes.subtracting(offered()).subtracting(["Move to Project"]).isEmpty, "\(offered())")
        #expect(organizer.hqCanStart("otto"))
        // A scheduled run belongs to its schedule.
        let hasProjects = store.hqHasProjects
        #expect(offered().contains("Move to Project") == hasProjects)
        chat.source = "cron"
        #expect(!offered().contains("Move to Project"))
        chat.source = nil

        client.desk.setMacReadOnly(true)
        #expect(store.hqClosed && organizer.hqReadsOnly(chat) && !organizer.hqCanStart("otto"))
        #expect(offered().isDisjoint(with: changes), "\(offered())")
        #expect(offered().contains("Share") || !offered().isEmpty, "reading goes on")
    }

    // MARK: Schedules

    @MainActor private final class PageServices: PagesServices {
        private let client: OpenClawGatewayClient
        init(_ client: OpenClawGatewayClient) { self.client = client }
        var account: GatewayAccount? { client.account }
        var gateway: (any GatewayClient)? { client }
        var bots: [Bot] { [] }
        var readOnlyGateway: Bool { false }
        func chat(for session: SessionSummary) -> ChatSessionModel { UnavailableChat(title: session.title, profile: session.profile, head: nil) }
        var onSignOutPages: (() -> Void)?
    }

    @Test func aScheduleOfABarredBotIsNotStartedFromHere() async throws {
        let (mac, client) = try await open([Self.row("otto", access: "full", phone: "read"), Self.row("wren")])
        defer { client.shutdown(); mac.stop() }
        let job: JSONValue = ["id": "job-1", "agentId": "otto", "name": "Morning notes", "enabled": true, "createdAtMs": 1, "updatedAtMs": 1, "configRevision": "5",
                              "schedule": ["kind": "cron", "expr": "0 8 * * *", "tz": "America/Chicago"], "sessionTarget": "isolated", "wakeMode": "now",
                              "payload": ["kind": "agentTurn", "message": "Write the notes."], "delivery": ["mode": "none"], "state": [:]]
        mac.on("cron.list") { _ in .ok(["jobs": [job], "total": 1]) }
        mac.on("cron.get") { _ in .ok(job) }
        let store = JobsStore(client: client, account: client.account, directory: nil)
        await store.refresh()
        let first = try #require(store.jobs.first)
        let page = JobDetailModel(jobKey: first.key, store: store, actions: JobActions(store: store), services: PageServices(client), makeChat: { _ in UIViewController() })
        page.lastJob = first
        #expect(store.startsBarred(first) && page.startsLocked && !page.runsLocked, "it can still be paused")
        #expect(store.whyLocked(first)?.contains("to run or change its schedules") == true)
        let menu = JobActions(store: store).menu(first, from: UIViewController(), source: { nil })
        let run = try #require(menu.hqAll.first { $0.title == "Run Now" }), pause = try #require(menu.hqAll.first { $0.title == "Pause" })
        #expect(run.attributes.contains(.disabled) && !pause.attributes.contains(.disabled))
    }

    // MARK: Bots

    @Test func aNewBotWithTheNameOfADeletedOneStartsFresh() async throws {
        let (mac, client) = try await open([Self.row("otto"), Self.row("wren")])
        defer { client.shutdown(); mac.stop() }
        let store = BotStore(client: client, account: client.account, cacheDirectory: BotsTest.tempDirectory(), timing: .fast)
        await store.refresh()
        try #require(await BotsTest.waitUntil(.seconds(10)) { store.bots.count == 2 })
        try await store.setHidden(name: "wren", display: "wren", true)
        try await store.setPinned(name: "otto", display: "otto", true)
        mac.on("agents.list") { _ in Self.list([Self.row("otto")]) }
        await store.refresh()
        #expect(await BotsTest.waitUntil(.seconds(10)) { store.bots.count == 1 })
        mac.on("agents.list") { _ in Self.list([Self.row("otto"), Self.row("wren")]) }
        await store.refresh()
        #expect(await BotsTest.waitUntil(.seconds(10)) { store.bots.count == 2 })
        #expect(store.bots.first { $0.id == "wren" }?.hidden == false, "a new wren is not hidden")
        #expect(store.bots.first { $0.id == "otto" }?.pinned == true, "one that stayed keeps its pin")
    }

    @Test func aNewBotUsesTheModelOfTheFirstBot() async throws {
        let (mac, client) = try await open([Self.row("otto", model: "demo/small")])
        defer { client.shutdown(); mac.stop() }
        let bots = try #require(HQMacBots(client))
        let model = HQMacBotEditorModel(mac: bots, botId: nil, unlock: unlocked())
        await model.load()
        #expect(model.model == "demo/small")
        mac.on("agents.list") { _ in Self.list([Self.row("otto", model: "other/gone")]) }
        _ = try? await client.get("/api/profiles")
        let next = HQMacBotEditorModel(mac: bots, botId: nil, unlock: unlocked())
        await next.load()
        #expect(next.model == "demo/plain", "the first one's can't be used")
    }

    @Test func theNewestVersionKeepsWhatThePersonChose() async throws {
        let (mac, client) = try await open()
        defer { client.shutdown(); mac.stop() }
        mac.on("agents.update") { _ in .no("CONFLICT", "This Bot changed meanwhile.") }
        let model = HQMacBotEditorModel(mac: try #require(HQMacBots(client)), botId: "otto", unlock: unlocked())
        await model.load()
        model.name = "Herald"
        #expect(await model.save() == nil && model.stale)
        mac.on("hq.bot.get") { _ in Self.bot(["name": "Otto the second", "access": "folder", "thinkingLevel": "high", "revision": 9]) }
        await model.load()
        #expect(model.name == "Herald" && model.access == .folder && model.thinking == "high" && !model.stale)
        mac.on("agents.update") { _ in .ok(["ok": true, "agentId": "otto", "revision": 10]) }
        #expect(await model.save() == "otto")
        #expect(mac.seen("agents.update").last?.object == ["agentId": "otto", "expectedRevision": 9, "name": "Herald"])
    }

    /// After Save, and after a change made elsewhere: the name, the access and the chat's title.
    @Test func whatWasSavedShowsAtOnce() async throws {
        let (mac, client) = try await open()
        defer { client.shutdown(); mac.stop() }
        let bots = try #require(HQMacBots(client))
        let store = BotStore(client: client, account: client.account, cacheDirectory: BotsTest.tempDirectory(), timing: .fast)
        defer { store.stop() }
        store.start()
        try #require(await BotsTest.waitUntil(.seconds(10)) { store.bots.count == 1 })
        let news = Locked(0), changes = client.desk.changes()
        let listener = Task { for await chat in changes where chat.isEmpty { news.mutate { $0 += 1 } } }
        defer { listener.cancel() }
        mac.on("agents.update") { _ in .ok(["ok": true, "agentId": "otto", "revision": 4]) }
        let model = HQMacBotEditorModel(mac: bots, botId: "otto", unlock: unlocked())
        await model.load()
        model.access = .folder
        #expect(await model.save() == "otto")
        #expect(bots.access(of: "otto") == .folder, "the row reads the new one")
        #expect(await BotsTest.waitUntil(.seconds(5)) { news.value > 0 }, "and is told to")

        mac.on("agents.list") { _ in Self.list([Self.row("otto", name: "Herald", access: "folder")]) }
        mac.event("agents.changed", ["action": "updated"])
        #expect(await BotsTest.waitUntil(.seconds(10)) { store.bots.first?.name == "Herald" }, "\(store.bots.map(\.name))")
    }

    @Test func aBotThinksAsLongAsThePersonChose() async throws {
        let (mac, client) = try await open()
        defer { client.shutdown(); mac.stop() }
        let model = HQMacThinkingModel(mac: try #require(HQMacBots(client)), botId: "otto")
        await model.load()
        #expect(model.levels == ["low", "high"] && model.level == nil)
        mac.on("agents.update") { _ in .ok(["ok": true, "agentId": "otto", "revision": 4]) }
        mac.on("hq.bot.get") { _ in Self.bot(["thinkingLevel": "high", "revision": 4]) }
        await model.set("high")
        #expect(mac.seen("agents.update").first?.object == ["agentId": "otto", "expectedRevision": 3, "thinkingLevel": "high"])
        #expect(model.level == "high" && model.problem == nil)
        mac.on("agents.update") { _ in .no("CONFLICT", "This Bot changed meanwhile.") }
        await model.set("low")
        #expect(model.level == "high" && model.problem?.isEmpty == false, "a refused choice goes back and says why")
        mac.on("hq.bot.get") { _ in Self.bot(["model": "demo/small"]) }
        await model.load()
        #expect(model.levels.isEmpty, "no row for a model without the choice")
    }

    // MARK: Threads and branches

    @Test func aThreadHoldsTheChatItIsAbout() async throws {
        let (mac, client) = try await open()
        defer { client.shutdown(); mac.stop(); HQMacOutbox.shared.purge(accountId: client.account.id) }
        func said(_ role: String, _ seq: Double, _ text: String) -> JSONValue {
            ["role": .string(role), "timestamp": .number(1_790_000_000_000 + seq * 1000), "content": [["type": "text", "text": .string(text)]],
             "__openclaw": ["id": .string("m-\(Int(seq))"), "seq": .number(seq)]]
        }
        let page = TalkingMac.history([said("user", 1, "What is on Wednesday?"), said("assistant", 2, "The dentist, at nine.")])
        mac.on("chat.history") { params in params["sessionKey"]?.string == TalkingMac.chat ? .ok(page) : .ok(TalkingMac.history([])) }
        mac.on("sessions.branch") { params in .ok(["key": params["newKey"] ?? "", "sessionId": "s-9", "entry": ["key": params["newKey"] ?? "", "sessionId": "s-9"]]) }
        HQMacOutbox.shared.connect(client)
        let chat = LiveChatSession(client: client, account: client.account, profile: "otto", storedSessionId: TalkingMac.chat, title: "otto",
                                   head: nil, cache: makeTempCache(), resolveSessionId: nil)
        chat.menus.isBotChat = true
        chat.start()
        defer { chat.stopObserving(); chat.stopListening() }
        try #require(await BotsTest.waitUntil(.seconds(20)) { chat.messages.count == 2 && chat.hq.session != nil })
        let app = AppModel(testingThreadParent: chat, cacheDirectory: BotsTest.tempDirectory()), threads = ThreadStore(model: app)
        let bot = Bot(id: "otto", name: "otto", role: nil, preview: nil, lastActive: nil, isWorking: false, unread: false, pinned: false,
                      pinOrder: nil, sectionName: nil, hidden: false, canonicalSessionId: TalkingMac.chat, head: nil)
        let key = threads.start(text: "And Thursday?", display: nil, attachments: [], memo: nil, in: chat, bot: bot, anchor: chat.messages.last)
        #expect(key != nil)
        #expect(await BotsTest.waitUntil(.seconds(10)) { !mac.seen("chat.send").isEmpty }, "\(mac.seen("sessions.branch"))")
        let branch = try #require(mac.seen("sessions.branch").first?.object)
        #expect(branch["key"]?.string == TalkingMac.chat && branch["targetId"]?.string == "m-2" && branch["label"]?.string == "And Thursday?", "\(branch)")
        let sent = try #require(mac.seen("chat.send").first?.object)
        #expect(sent["sessionKey"] == branch["newKey"] && sent["message"]?.string == "And Thursday?", "\(sent)")
        #expect(mac.seen("chat.send").count == 1, "nothing goes to the chat itself")
    }

    @Test func aThreadShowsOnlyWhatWasSaidInIt() {
        func message(_ id: String, _ role: ChatMessage.Role, _ run: String? = nil) -> ChatMessage {
            var m = ChatMessage(id: id, role: role, parts: [.text(id)], timestamp: nil, rowId: nil)
            if let run { m.storedInputIds = [run] }
            return m
        }
        let copied = [message("a", .user, "hqb-1"), message("b", .assistant)], own = [message("c", .user, "hqm-2"), message("d", .assistant)]
        #expect(HQMac.own(copied + own).map(\.id) == ["c", "d"] && HQMac.own(copied).isEmpty && HQMac.own(own).count == 2)
    }

    @Test func aBranchHasOneName() async throws {
        #expect(HQMac.branchName(" Planner ") == "Branch of Planner" && HQMac.branchName("") == "Branch")
        #expect(HQMac.branchName(String(repeating: "x", count: 300)).count == 120, "no longer than the Mac takes")
    }

    // MARK: Files

    @Test func aFileNamedInAReplyIsFound() {
        func found(_ names: [String], _ text: String) -> [String] { HQMacNamedFiles.places(names, in: text).map { (text as NSString).substring(with: $0.range) } }
        #expect(found(["plan.md"], "Your week is in plan.md.") == ["plan.md"])
        #expect(found(["plan.md"], "See `plan.md`, then plan.md again") == ["plan.md", "plan.md"])
        #expect(found(["plan.md"], "myplan.md, plan.mdx, notes/plan.md and plan.md.bak").isEmpty, "only whole names")
        #expect(found(["plan.md", "notes/plan.md"], "In notes/plan.md") == ["notes/plan.md"], "the longest name")
        let text = NSAttributedString(string: "Your week is in plan.md.", attributes: [.font: UIFont.systemFont(ofSize: 17)])
        let shown = HQMacNamedFiles.link(["plan.md"], in: RenderedMarkdown(blocks: [.text(text)], plainText: text.string), color: .red)
        guard case .text(let linked) = shown.blocks.first else { Issue.record("no text"); return }
        #expect(linked.string == text.string)
        #expect(linked.attribute(.chatLink, at: 17, effectiveRange: nil) as? URL == FileLinks.url("plan.md") && linked.attribute(.chatLink, at: 3, effectiveRange: nil) == nil)
    }

    @Test func everythingTheBotsMadeStandsTogether() async throws {
        let (mac, client) = try await open([Self.row("otto"), Self.row("wren")])
        defer { client.shutdown(); mac.stop() }
        mac.on("hq.files.list") { params in
            guard let bot = params["agentId"]?.string, bot != "juno" else { return .no("NOT_FOUND") }
            return .ok(["files": [["id": "f-1", "name": .string(bot + ".md"), "size": 10, "at": bot == "otto" ? 1_790_000_000_000 : 1_790_000_100_000, "kind": "made",
                                   "picture": false, "state": "ok", "sessionKey": .string("agent:\(bot):main")]], "more": .bool(bot == "wren")])
        }
        let bots = try #require(HQMacBots(client))
        let all = try await bots.files(of: ["otto", "juno", "wren"])
        #expect(all.files.map(\.name) == ["wren.md", "otto.md"] && all.more, "newest first; one that can't be read hides nothing")
        #expect(all.files.map(\.chat) == ["agent:wren:main", "agent:otto:main"], "each opens from its own chat")
        #expect(Set(all.files).count == 2, "two files of the same id are two rows")
        await #expect(throws: (any Error).self) { try await bots.files(of: ["juno"]) }
    }

    // MARK: Words and settings

    @Test func aStepThatWroteAFileSaysWhatItWrote() {
        func step(_ said: String, _ name: String = "write_file", _ args: String = #"{"path":"plan.md","content":"Monday: water the plants."}"#) -> ToolCall {
            ToolCall(id: "c", name: name, title: "t", argsText: args, summary: said, state: .done)
        }
        #expect(ChatRunSummary.summarize([step("Created plan.md (25 B).")], live: false) == "Created plan.md")
        #expect(ChatRunSummary.summarize([step("Replaced plan.md (25 B).")], live: false) == "Edited plan.md")
        #expect(ChatRunSummary.summarize([step(#"{"bytes_written": 25}"#)], live: false) == "Edited plan.md", "Hermes as before")
        #expect(HQMac.written(step(""), input: nil) == "Monday: water the plants.")
        #expect(HQMac.written(step("", "Write", #"{"file_path":"plan.md","content":"Tuesday"}"#), input: nil) == "Tuesday")
        #expect(HQMac.written(step("", "terminal", #"{"content":"x"}"#), input: nil) == nil)
    }

    @Test func swipeLeftOffersWhatTheseBotsHave() {
        #expect(ChatSwipeLeft.options(onMac: true) == [.chats, .threads, .off] && ChatSwipeLeft.options(onMac: false) == ChatSwipeLeft.allCases)
        for choice in ChatSwipeLeft.allCases {
            #expect(choice.on(mac: false) == choice)
            #expect(choice.on(mac: true) == ([.threads, .off].contains(choice) ? choice : .chats))
        }
    }

    @Test func theToolCallsRowSaysWhenTheStepsGoAway() throws {
        let style = try #require(ToolCallStyle.allCases.first)
        #expect(ToolCallSettings.hqSummary(style: style, hides: false) == style.title)
        #expect(ToolCallSettings.hqSummary(style: style, hides: true) == "\(style.title) · Hidden after reply")
    }

    @Test func everyNewSentenceIsTranslated() throws {
        for language in ["zh-Hans", "zh-Hant"] {
            let path = try #require(Bundle.main.path(forResource: "Localizable", ofType: "strings", inDirectory: nil, forLocalization: language))
            let table = try #require(NSDictionary(contentsOfFile: path) as? [String: String])
            for key in ["%@ isn’t on your Mac any more.", "This Bot has full access. Allow it on this %@ to run or change its schedules.", "%@ · Hidden after reply",
                        "Live Words Is Off", "This %@ writes down what you say only with Live Words on. Turn it on in Settings › Voice, or send a voice memo.",
                        "This %@ may not use Bots with full access.", "Allow…", "Allow", "Allow Bots with full access?", "Update HQ on your Mac to use this.",
                        "Opens this Bot’s main chat", "Hold a Bot and drag it here", "Drag a Bot here", "Dictate", "Files", "Written", "Thinking level",
                        "The model’s own", "You can only read here"] {
                #expect(table[key]?.isEmpty == false, "\(language): \(key)")
            }
        }
    }
} }

private extension UIMenu {
    var hqAll: [UIAction] { children.flatMap { ($0 as? UIMenu)?.hqAll ?? ($0 as? UIAction).map { [$0] } ?? [] } }
}
