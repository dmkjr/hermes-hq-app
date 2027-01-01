// A chat with a Bot on the person's Mac, as its screen draws it: the name and the model under it, the ⋯ menu, the
// microphone, Dictate, Read Aloud, thinking and the Files page.

import Foundation
import SwiftUI
import Testing
import UIKit
@testable import HermesHQNative

extension HQMacTests { @MainActor @Suite("A chat on your Mac, as it looks", .serialized) struct Looks {
    private nonisolated static let newer = ["chat.rewind", "sessions.branch", "hq.files.list", "hq.files.read", "sessions.patch", "models.list"]
    private nonisolated static func said(_ role: String, _ seq: Double, _ text: String, thinking: String? = nil) -> JSONValue {
        var content: [JSONValue] = [["type": "text", "text": .string(text)]]
        if let thinking { content.insert(["type": "thinking", "thinking": .string(thinking)], at: 0) }
        return ["role": .string(role), "timestamp": .number(1_790_000_000_000 + seq * 1000), "content": .array(content),
                "__openclaw": ["id": .string("m-\(Int(seq))"), "seq": .number(seq)]]
    }

    private final class Shown {
        let mac: TalkingMac, client: OpenClawGatewayClient, chat: LiveChatSession, screen: ChatViewController, window: UIWindow, key: String?
        init(_ mac: TalkingMac, _ client: OpenClawGatewayClient, _ chat: LiveChatSession, _ screen: ChatViewController, _ window: UIWindow, _ key: String?) {
            (self.mac, self.client, self.chat, self.screen, self.window, self.key) = (mac, client, chat, screen, window, key)
        }
        @MainActor func close() {
            window.isHidden = true
            window.rootViewController = nil   // a hidden window stays in its scene, and would lay this page out in later tests
            chat.stopObserving()
            chat.stopListening()
            if key == nil { MemoAccountStores.shared.deactivate(purge: false) }
            HQMacOutbox.shared.purge(accountId: client.account.id)
            client.shutdown()
            mac.stop()
        }
        @MainActor func picture(_ name: String) { Looks.picture(window, name) }
        @MainActor var title: ChatTitleView? { screen.navigationItem.titleView.flatMap(Looks.title) }
        @MainActor var menu: [String] { screen.menus.map { Looks.names($0.moreMenuElements()) } ?? [] }
    }
    private static func title(_ view: UIView) -> ChatTitleView? {
        view as? ChatTitleView ?? view.subviews.lazy.compactMap(title).first
    }
    private static func names(_ elements: [UIMenuElement]) -> [String] {
        elements.flatMap { element -> [String] in
            guard let menu = element as? UIMenu else { return [element.title] }
            return (menu.title.isEmpty ? [] : [menu.title]) + names(menu.children)
        }
    }
    private static func picture(_ window: UIWindow, _ name: String) {
        guard let folder = ProcessInfo.processInfo.environment["HQ_PICTURES"] else { return }
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
        try? image.pngData()?.write(to: URL(fileURLWithPath: folder).appendingPathComponent(name + ".png"))
    }

    private func open(main: Bool, older: Bool = false, hq: Bool = true, more: [String] = [], _ prepare: (TalkingMac) -> Void = { _ in }) async throws -> Shown {
        let mac = try await TalkingMac(extra: older ? [] : Self.newer + more, features: older ? [] : ["session.look", "thinking"])
        var page = TalkingMac.history([Self.said("user", 1, "What should I pack?"),
                                       Self.said("assistant", 2, "A coat, and shoes for rain.", thinking: "It is November there.")]).object ?? [:]
        if !older { page["sessionInfo"] = ["hasActiveRun": false, "model": "claude/claude-opus-5", "modelProvider": "claude", "thinkingLevel": "high"] }
        let answer = JSONValue.object(page)
        mac.on("chat.history") { _ in .ok(answer) }
        mac.on("models.list") { _ in
            .ok(["models": [["id": "claude/claude-opus-5", "provider": "claude", "providerName": "Claude", "name": "Opus 5", "available": true,
                             "reasoning": true, "thinkingLevels": ["low", "medium", "high"]]]])
        }
        prepare(mac)
        let client = mac.client(hq: hq)
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        let key = MemoAccountStores.shared.key
        if key == nil { MemoAccountStores.shared.activate(accountId: client.account.id) }
        HQMacOutbox.shared.connect(client)
        let chat = LiveChatSession(client: client, account: client.account, profile: "otto", storedSessionId: main ? TalkingMac.chat : "agent:otto:c-1",
                                   title: main ? "otto" : "Packing for Lisbon", head: nil, cache: makeTempCache(), resolveSessionId: nil)
        chat.botName = "otto"
        chat.menus.isBotChat = main
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let screen = ChatViewController(session: chat)
        ChatMenus.install(on: screen, account: client.account, info: {})
        window.rootViewController = UINavigationController(rootViewController: screen)
        window.makeKeyAndVisible()
        try #require(await BotsTest.waitUntil(.seconds(20)) { chat.connection == .ready && chat.messages.count == 2 })
        try? await Task.sleep(for: .milliseconds(500))
        return Shown(mac, client, chat, screen, window, key)
    }

    @Test(arguments: [true, false]) func theModelStandsUnderTheName(_ main: Bool) async throws {
        let o = try await open(main: main)
        defer { o.close() }
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.title?.subtitleModel != nil })
        #expect(o.title?.title == (main ? "otto" : "Packing for Lisbon"))
        #expect(o.title?.subtitleModel?.name.contains("Opus") == true, "\(String(describing: o.title?.subtitleModel))")
        #expect(o.title?.subtitle == (main ? nil : "otto"))
        #expect(o.title?.crumbPair == false)
        o.picture(main ? "title-main" : "title-chat")
    }

    @Test func theMenuHasWhatTheMacCanDo() async throws {
        let o = try await open(main: false)
        defer { o.close() }
        let menu = o.menu
        // iPad has Files in the panel beside the chat.
        #expect(menu.contains { $0.hasPrefix("Files") } == (UIDevice.current.userInterfaceIdiom == .phone), "\(menu)")
        #expect(o.screen.menus?.offersInspector == true)
        for name in ["Branch", "Rename", "Read Replies Aloud"] { #expect(menu.contains { $0.hasPrefix(name) }, "\(name): \(menu)") }
        for name in ["Changes", "Phone Call", "Watch Browser", "Talk", "Check Rich Cards"] { #expect(!menu.contains { $0.hasPrefix(name) }, "\(name): \(menu)") }

        let old = try await open(main: false, older: true)
        defer { old.close() }
        for name in ["Files", "Branch"] { #expect(!old.menu.contains { $0.hasPrefix(name) }, "\(name): \(old.menu)") }
        #expect(old.menu.contains { $0.hasPrefix("Rename") }, "\(old.menu)")
    }

    @Test func theMicrophoneAndTalkAreThere() async throws {
        let o = try await open(main: true)
        defer { o.close() }
        #expect(o.screen.voice.isAvailable && o.screen.composer.micAvailable)
        #expect(o.chat.allowsTalk)
        #expect(o.screen.voice.talkReadsAloud, "a reply can be read aloud")

        let ordinary = try await open(main: true, hq: false)
        defer { ordinary.close() }
        #expect(ordinary.chat.allowsTalk && ordinary.screen.voice.isAvailable, "any other OpenClaw has its Talk as before")
    }

    @Test(arguments: [true, false]) func dictateHearsOnThisDeviceOnly(_ hears: Bool) async throws {
        let o = try await open(main: true)
        defer { o.close() }
        KeepAwake.reset()
        AudioSessionCoordinator.shared.reset()
        let dictation = DictationController(eventCenter: NotificationCenter()), recorder = FakeDictationRecorder()
        var words: [String] = [], notices: [MemoNotice] = [], asked = 0
        dictation.canListenLocally = { false }
        dictation.hearsForMac = { hears }
        dictation.wordsAreOn = { true }
        dictation.makeWords = { ScriptedLiveWords(script: "Pack the coat", onText: $0) }
        dictation.tapsMicrophone = false
        dictation.makeRecorder = { recorder }
        dictation.transcribe = { _, _ in asked += 1; return .success("from the Mac") }
        dictation.haptics = false
        dictation.isOnScreen = { true }
        dictation.onNotice = { notices.append($1) }
        dictation.start(in: o.chat) { words.append($0) }
        if hears {
            #expect(await BotsTest.waitUntil(.seconds(10)) { dictation.phase == .recording })
            try? await Task.sleep(for: .milliseconds(600))
            dictation.done()
            #expect(await BotsTest.waitUntil(.seconds(10)) { !dictation.isActive })
            #expect(words == ["Pack the coat"], "\(words) \(notices)")
        } else {
            #expect(await BotsTest.waitUntil(.seconds(10)) { !notices.isEmpty })
            #expect(notices.first == DictationController.cantHear && words.isEmpty && recorder.finished == 0)
        }
        #expect(asked == 0, "the Mac is never asked to write the words")
        #expect(o.mac.seen("talk.config").isEmpty && o.mac.seen("audio.transcribe").isEmpty)
    }

    /// Waiting would never help there, so the notice names the switch and leads to it.
    @Test func dictateWithLiveWordsOffSaysSo() async throws {
        let o = try await open(main: true)
        defer { o.close() }
        let dictation = DictationController(eventCenter: NotificationCenter())
        var notices: [MemoNotice] = []
        dictation.hearsForMac = { false }
        dictation.wordsAreOn = { false }
        dictation.haptics = false
        dictation.isOnScreen = { true }
        dictation.onNotice = { notices.append($1) }
        dictation.start(in: o.chat) { _ in }
        #expect(await BotsTest.waitUntil(.seconds(10)) { !notices.isEmpty })
        #expect(notices.first == DictationController.wordsOff && notices.first?.action == .voiceSettings)
    }

    /// A Bot with full access this device may not use: why, and the way to allow it, on this very screen.
    @Test func fullAccessIsAllowedFromTheChat() async throws {
        let allowed = Locked(false)
        let o = try await open(main: true, more: ["hq.phone.full", "hq.bot.get"]) { mac in
            mac.on("agents.list") { _ in
                .ok(["defaultId": "otto", "mainKey": "main", "agents": [["id": "otto", "name": "otto", "access": "full", "phone": .string(allowed.value ? "full" : "read")]]])
            }
            mac.on("hq.phone.full") { params in
                allowed.set(params["on"]?.bool == true)
                return .ok(["ok": true, "full": params["on"] ?? false])
            }
        }
        defer { o.close() }
        _ = try? await o.client.get("/api/profiles")
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.screen.composer.viewOnlyReason == "You can only read here" }, "\(String(describing: o.screen.composer.viewOnlyReason))")
        let card = try #require(Self.find(HQMacFullCard.self, in: o.screen.view))
        #expect(!HQMacFullCard.text.contains("%@") && card.window != nil)
        #expect(o.screen.composer.leadingAccessories.allSatisfy { !$0.isUserInteractionEnabled && $0.alpha < 1 })
        try? await Task.sleep(for: .milliseconds(500))
        #expect(o.screen.composer.mic.isHidden && (o.screen.composer.dictateButton.isHidden || o.screen.composer.dictateButton.alpha == 0))
        o.picture("full-not-allowed")

        let refuses = try #require(HQMacChatScreen(o.screen, unlock: HQMacUnlock(check: { _ in .refused }, center: NotificationCenter())))
        await refuses.allowFull()
        #expect(o.mac.seen("hq.phone.full").isEmpty, "nothing without the check")
        let allows = try #require(HQMacChatScreen(o.screen, unlock: HQMacUnlock(check: { _ in .passed }, center: NotificationCenter())))
        await allows.allowFull()
        #expect(o.mac.seen("hq.phone.full").first?.object == ["on": true, "confirm": true])
        _ = try? await o.client.get("/api/profiles")
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.screen.composer.viewOnlyReason == nil })
        #expect(await BotsTest.waitUntil(.seconds(10)) { Self.find(HQMacFullCard.self, in: o.screen.view) == nil })
        #expect(!o.screen.composer.mic.isHidden)
        #expect(o.screen.composer.leadingAccessories.allSatisfy { $0.isUserInteractionEnabled })
        o.picture("full-allowed")
    }
    private static func find<T: UIView>(_ type: T.Type, in view: UIView?) -> T? {
        guard let view, !view.isHidden else { return nil }
        return view as? T ?? view.subviews.lazy.compactMap { find(type, in: $0) }.first
    }

    /// An older HQ on the Mac takes no provider from here: the sheet says what helps, and has no dead button.
    @Test func theModelsSheetOfAnOlderMacSaysToUpdate() async throws {
        let o = try await open(main: true)
        defer { o.close() }
        let context = ModelMenuContext(chat: o.chat, prefs: ModelPrefs(accountId: o.client.account.id))
        let sheet = ModelSheetViewController(context: context, query: nil, bot: "otto") { _ in }
        let navigation = UINavigationController(rootViewController: sheet)
        o.screen.present(navigation, animated: false)
        sheet.loadViewIfNeeded()
        try? await Task.sleep(for: .seconds(1))
        #expect(Self.labels(in: navigation.view).contains { $0.contains("Update HQ on your Mac to use this.") }, "\(Self.labels(in: navigation.view))")
        #expect(!Self.labels(in: navigation.view).contains { $0.contains("Add Provider") })
        o.picture("models")
        navigation.dismiss(animated: false)
    }
    private static func labels(in view: UIView) -> [String] {
        guard !view.isHidden else { return [] }
        return ([(view as? UILabel)?.text, (view as? UIButton)?.configuration?.title].compactMap { $0 }) + view.subviews.flatMap(labels)
    }

    /// Back from a thread, the Bot's chat is the one that is read again.
    @Test func aChatUnderAThreadIsOnScreenAgain() async throws {
        let o = try await open(main: true)
        defer { o.close() }
        var settled = 0
        let before = o.chat.onOpenSettled
        o.chat.onOpenSettled = { fresh in settled += 1; before?(fresh) }
        o.chat.stopObserving()
        o.chat.start()
        #expect(await BotsTest.waitUntil(.seconds(10)) { settled > 0 })
    }

    /// The quote of a reply is its answer, not what the Bot said between its steps.
    @Test func aQuoteIsTheAnswer() async throws {
        let o = try await open(main: true)
        defer { o.close() }
        let step = ToolCall(id: "c", name: "read_file", title: "t", argsText: nil, summary: "x", state: .done)
        let reply = ChatMessage(id: "r", role: .assistant, parts: [.text("I’ll check the notes first."), .tool(step), .text("Your week is in plan.md.")], timestamp: nil, rowId: nil)
        #expect(o.screen.quotable(reply).plainText == "Your week is in plan.md.")
        let ordinary = try await open(main: true, hq: false)
        defer { ordinary.close() }
        #expect(ordinary.screen.quotable(reply) == reply)
    }

    /// The words of a reply that name one of its files open it.
    @Test func aFileNamedInAReplyOpens() async throws {
        let o = try await open(main: true) { mac in
            mac.on("hq.files.list") { _ in
                .ok(["files": [["id": "f-1", "name": "plan.md", "size": 5300, "at": 1_790_000_000_000, "kind": "made", "picture": false, "state": "ok", "written": ["plan.md"]]]])
            }
            mac.on("chat.history") { _ in .ok(TalkingMac.history([Self.said("user", 1, "Plan my week"), Self.said("assistant", 2, "Your week is in plan.md.")])) }
        }
        defer { o.close() }
        #expect(await BotsTest.waitUntil(.seconds(10)) { o.chat.hq.files == ["plan.md"] }, "\(o.chat.hq.files)")
        try? await Task.sleep(for: .milliseconds(700))
        o.picture("named-file")
    }

    @Test func theFilesPageShowsWhatOpensAndWhatDoesNot() async throws {
        let rows: [JSONValue] = [
            ["id": "f-1", "name": "Trip plan.md", "size": 5300, "at": 1_790_000_000_000, "kind": "made", "picture": false, "state": "ok"],
            ["id": "f-2", "name": "map.png", "size": 420_000, "at": 1_790_000_000_000, "kind": "named", "picture": true, "state": "ok"],
            ["id": "f-3", "name": "old tickets.pdf", "size": 0, "kind": "named", "picture": false, "state": "missing"],
            ["id": "f-4", "name": "film.mov", "size": 90_000_000, "kind": "sent", "picture": false, "state": "tooLarge"],
        ]
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        for (name, files) in [("files", rows), ("files-empty", [])] {
            let model = HQMacFilesModel { (files.compactMap(HQMacFile.init), !files.isEmpty) }
            let window = UIWindow(windowScene: scene)
            window.rootViewController = UINavigationController(rootViewController: UIHostingController(rootView: HQMacFilesPage(model: model, open: { _, _ in }, close: {})))
            window.makeKeyAndVisible()
            #expect(await BotsTest.waitUntil(.seconds(10)) { model.loaded })
            #expect(model.files.count == files.count && model.problem == nil)
            try? await Task.sleep(for: .milliseconds(500))
            Self.picture(window, name)
            window.isHidden = true
            window.rootViewController = nil   // a hidden window stays in its scene, and would lay this page out in later tests
        }
    }
} }
