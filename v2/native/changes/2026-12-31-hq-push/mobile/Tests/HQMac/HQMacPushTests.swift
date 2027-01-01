import Foundation
import Testing
@testable import HermesHQNative

extension HQMacTests { @MainActor @Suite("Alerts from a paired Mac", .serialized) struct Push {
    @Test func anAlertBelongsToTheMacThatSentIt() throws {
        let suite = "test.hq.push." + UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let owner = String(repeating: "a", count: 64)
        let chat = "agent:otto:cron:one:run"
        var remote: [String: Any] = ["account": owner, "session": chat, "profile": "otto", "kind": "approval", "hqMac": true]
        #expect(!HQMacPush.accepts(["dispatch": remote], defaults: defaults))
        defaults.set(["approval"], forKey: HQMacPush.setting(owner))
        #expect(HQMacPush.accepts(["dispatch": remote], defaults: defaults))
        #expect(HQMacPush.target(["dispatch": remote])?.session == chat)
        remote["kind"] = "turnDone"
        #expect(!HQMacPush.accepts(["dispatch": remote], defaults: defaults))
        remote["kind"] = "approval"
        remote["account"] = "other"
        #expect(!HQMacPush.accepts(["dispatch": remote], defaults: defaults))
        for wrong in ["agent:wren:main", "agent:otto:", "agent:otto:main\n", "agent:otto:../other", "chat"] {
            #expect(!HQMacPush.valid(wrong, profile: "otto"))
        }
        #expect(HQMacPush.valid("agent:otto:hq-side", profile: "otto"))
        #expect(HQMacPush.valid("agent:otto:main", profile: "otto"))
        #expect(!NotificationRules.valid(chat))
        #expect(!ShareRules.openClawSession(chat, profile: "otto"))
    }

    @Test func registrationAndRemovalGoToThePairedMacOnly() async throws {
        let action = HQMacPush.method
        let mac = try await TalkingMac(extra: [action])
        defer { mac.stop() }
        mac.on(action) { .ok(["on": $0["on"] ?? .null]) }
        let client = mac.client()
        defer { client.shutdown() }
        #expect(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        let bots = try #require(HQMacBots(client))
        let data = HQMacPush.registration(String(repeating: "a", count: 64), token: String(repeating: "b", count: 64),
                                          key: Data(repeating: 7, count: 32), environment: "sandbox", enabled: ["approval"])
        let answer = try await bots.ask(action, data)
        #expect(answer["on"]?.bool == true)
        let off = try await bots.ask(action, ["on": false])
        #expect(off["on"]?.bool == false)
        #expect(mac.seen(action) == [.object(data), ["on": false]])
        let chat = LiveChatSession(client: client, account: client.account, profile: "otto", storedSessionId: TalkingMac.chat, title: "otto",
                                   head: nil, cache: makeTempCache(), resolveSessionId: nil)
        let app = AppModel(testingThreadParent: chat, cacheDirectory: BotsTest.tempDirectory())
        let settings = SettingsDirectory(services: app)
        #expect(HQMacPages.searchEntries(app).filter { $0.target == .root("notifications") }.count == 1)
        let other = SettingsDirectory(openClaw: true, connected: true, hasConfig: false)
        #expect(settings.groups.flatMap(\.items).filter { $0 == .notifications }.count == 1)
        #expect(!other.groups.flatMap(\.items).contains(.notifications))
    }
} }
