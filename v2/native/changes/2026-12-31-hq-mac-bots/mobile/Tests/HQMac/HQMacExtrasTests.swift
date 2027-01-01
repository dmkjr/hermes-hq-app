// What a chat with a Bot on the person's Mac has besides its messages: the few commands, Talk on this device, Voice
// settings, and the words where Bots on a Mac are not known yet.

import Foundation
import Testing
import UIKit
@testable import HermesHQNative

extension HQMacTests { @MainActor @Suite("Phone extras on your Mac", .serialized) struct Extras {
    private func start(_ extra: [String] = [], only: [String]? = nil) async throws -> (TalkingMac, TalkingMac.Phone) {
        let mac = try await TalkingMac(extra: ["projects.list", "sessions.create", "sessions.patch", "models.list"] + extra, only: only)
        Projects.Kept().install(mac)
        let phone = try await TalkingMac.Phone(mac)
        return (mac, phone)
    }

    private func open(_ phone: TalkingMac.Phone) async throws -> (ChatViewController, LiveChatSession) {
        phone.tabs.botsViewController.open("otto")
        let stack = try #require(phone.tabs.selectedViewController as? UINavigationController)
        try #require(await BotsTest.waitUntil(.seconds(10)) { stack.topViewController is ChatViewController })
        let screen = try #require(stack.topViewController as? ChatViewController), live = try #require(screen.session as? LiveChatSession)
        try #require(await BotsTest.waitUntil(.seconds(10)) { live.connection == .ready })
        try? await Task.sleep(for: .milliseconds(500))
        return (screen, live)
    }

    // MARK: Commands

    @Test func whatIsACommand() {
        #expect(HQMacCommand.read("/new") == .new && HQMacCommand.read(" /Stop ") == .stop && HQMacCommand.read("/model") == .model)
        #expect(HQMacCommand.read("/help") == .help && HQMacCommand.read("/") == .help && HQMacCommand.read("/clear") == .startOver)
        #expect(HQMacCommand.read("/new plan a trip") == .alone("/new"))
        for text in ["/usr/bin is a folder", "/plan the week", "new", "", "/ hello"] { #expect(HQMacCommand.read(text) == nil, "\(text)") }
    }

    @Test func theyActOnTheAppAndNothingElseIsHeldBack() async throws {
        let (mac, phone) = try await start()
        defer { phone.close() }
        let (screen, live) = try await open(phone)
        #expect(screen.composer.showsCommands)
        #expect(live.requestCommandsCatalogForTests.contains("/stop"))
        #expect(HQMacCommand.run("/stop", in: screen, files: false))
        #expect(HQMacCommand.run("/model now", in: screen, files: false) && screen.composer.text == "/model now", "the words come back")
        #expect(HQMacCommand.run("/new", in: screen, files: true) && screen.composer.text == "/new")
        #expect(!HQMacCommand.run("/plan the week", in: screen, files: false), "it goes to the Bot")
        let stack = try #require(phone.tabs.selectedViewController as? UINavigationController)
        #expect(await BotsTest.waitUntil(.seconds(10)) { stack.transitionCoordinator == nil && stack.presentedViewController == nil })
        try? await Task.sleep(for: .milliseconds(500))
        #expect(HQMacCommand.run("/new", in: screen, files: false))
        #expect(await BotsTest.waitUntil(.seconds(10)) {
            guard let top = stack.topViewController as? ChatViewController else { return false }
            return top !== screen || (top.session as? LiveChatSession) !== live
        }, "a new chat shows")
        #expect(mac.seen("chat.send").isEmpty)
    }

    // MARK: Talk

    @Test func aSpokenMessageGoesAsWordsAndNothingElseIsAsked() async throws {
        let (mac, phone) = try await start()
        defer { phone.close() }
        let (screen, live) = try await open(phone)
        #expect(live.allowsTalk && screen.voice.isAvailable)
        AudioSessionCoordinator.shared.reset()
        KeepAwake.reset()
        FixtureTalkCapture.script = TalkFixtureStep.parse("say:0.5;hold")
        FixtureTalkCapture.permission = "granted"
        FixtureTalkCapture.startDelay = 0.02
        let talk = TalkController(), speaker = FakeSpeaker()
        talk.makeCapture = { FixtureTalkCapture(clock: $0) }
        talk.makeWords = { ScriptedLiveWords(script: "What should I pack", onText: $0) }
        talk.speaker = speaker
        talk.isOnScreen = { true }
        talk.speaksReplies = { true }
        talk.setFront(live, onScreen: true)
        talk.start(in: live, name: "otto")
        #expect(await BotsTest.waitUntil(.seconds(15)) { !mac.seen("chat.send").isEmpty }, "\(String(describing: talk.view))")
        #expect(mac.seen("chat.send").first?["message"]?.string == "What should I pack")
        talk.end()
        #expect(await BotsTest.waitUntil { !talk.isLive })
        await talk.resetForTests()
        for call in ["talk.config", "talk.speak", "talk.session.create", "audio.transcribe", "tts.convert"] { #expect(mac.seen(call).isEmpty, "\(call)") }
    }

    /// Whatever is said, a request to run something waits for a tap.
    @Test func anApprovalIsNeverGivenByVoice() async throws {
        let (mac, phone) = try await start(["exec.approval.list"])
        defer { phone.close() }
        let (_, live) = try await open(phone)
        mac.event("exec.approval.requested", TalkingMac.request())
        #expect(await BotsTest.waitUntil(.seconds(10)) { live.openVoiceCard != nil })
        let card = try #require(live.openVoiceCard)
        #expect(card.kind == .inChat, "\(card)")
        for said in ["yes", "allow", "allow once", "approve it", "yes, go ahead"] { live.answerQuestion(card.id, spoken: said) }
        try? await Task.sleep(for: .milliseconds(500))
        #expect(mac.seen("approval.resolve").isEmpty)
        #expect(live.openVoiceCard != nil, "it still waits")
    }

    @Test func aDeviceThatCannotHearSaysWhy() {
        let was = HQMacTalk.hears
        defer { HQMacTalk.hears = was }
        HQMacTalk.hears = { true }
        #expect(HQMacTalk.notReady() == nil)
        HQMacTalk.hears = { false }
        #expect(HQMacTalk.notReady() != nil)
    }

    // MARK: Settings, sharing, Shortcuts, widgets

    @Test func settingsShowWhatWorksHere() async throws {
        let (_, phone) = try await start()
        defer { phone.close() }
        let hermes = SettingsDirectory(openClaw: false, connected: true, hasConfig: true), mac = SettingsDirectory(openClaw: true, connected: true, hasConfig: false, onMac: true)
        let other = SettingsDirectory(openClaw: true, connected: true, hasConfig: false)
        func hasVoice(_ directory: SettingsDirectory) -> Bool { directory.groups.flatMap(\.items).contains(.config("voice")) }
        #expect(hasVoice(mac) && hasVoice(hermes) && !hasVoice(other))
        let found = HQMacSettings.rows([], for: phone.account)
        #expect(found.map(\.id) == ["app:hq-voice"] && HQMacSettings.rows([], for: nil).isEmpty)
        let page = SettingsPageController(title: "Voice", HQMacVoicePage(router: SettingsRouter(services: phone.model, navigation: nil)))
        for look in ["iphone-light", "iphone-dark", "iphone-large", "ipad-light"] {
            let window = try HQMacDraw.window(page, look)
            try? await Task.sleep(for: .milliseconds(700))
            HQMacDraw.save(window, "voice-" + look)
            HQMacDraw.close(window)
        }
    }

    @Test func otherPlacesSayTheyDoNotKnowTheseBotsYet() {
        #expect(HQMacNotYet.covers(username: "hq:" + TalkingMac.macId) && !HQMacNotYet.covers(username: "me"))
        #expect(ShareFailure.onMac.message == "This isn’t available for Bots on your Mac yet.")
        #expect(HQMacWidgetWords.notYet == HQMacNotYet.words)
    }
} }

private extension LiveChatSession {
    var requestCommandsCatalogForTests: [String] { HQMacCommand.catalog.openClaw?.sections.flatMap { $0.rows.map(\.command) } ?? [] }
}
