// Connect Apps for the person's own Mac: the Mac holds the Composio key and does every call. Against a small HQ on this
// machine; nothing here reaches Composio.

import Foundation
import SwiftUI
import Testing
import UIKit
@testable import HermesHQNative

extension HQMacTests { @MainActor @Suite("Connected apps of your Mac", .serialized) struct Apps {
    nonisolated static let methods = ["status", "setup", "forget", "catalog", "detail", "access", "connect", "check", "cancel", "identity", "rename", "disconnect"].map { "hq.apps." + $0 }
    private nonisolated static let key = "demo_composio_key_0123"

    /// The Mac's side: what is connected and which Bots may use it. Every change gives a new version.
    nonisolated final class World: Sendable {
        struct State: Sendable {
            var configured = true
            var all = false
            var grants = ["otto": true, "wren": false]
            var version = 1
            var canChange = true
            var accounts: [(id: String, status: String, alias: String, canIdentify: Bool)] = [("a-1", "ACTIVE", "", true)]
            var seen = 1
            var checks = 0
            /// The sign-in is done at this many checks; 0 for never.
            var doneAt = 2
            var custom = false
        }
        let state = Locked(State())
        var now: State { state.value }

        var status: JSONValue {
            let s = now
            return ["configured": .bool(s.configured), "linked": .bool(s.configured), "label": s.configured ? "Composio" : "", "multiple": true, "all": .bool(s.all),
                    "grants": .array(s.grants.keys.sorted().map { ["agentId": .string($0), "on": .bool(s.grants[$0]!)] }), "revision": .string("s-\(s.version)"), "canChange": .bool(s.canChange)]
        }
        func detail(_ slug: String) -> JSONValue {
            let s = now, gmail = slug == "gmail"
            return ["app": ["slug": .string(slug), "name": gmail ? "Gmail" : "Notion", "description": gmail ? "Search mail and draft replies" : "Search pages and organize notes", "noAuth": false,
                            "status": gmail && !s.accounts.isEmpty ? "ACTIVE" : "", "custom": .bool(s.custom)],
                    "accounts": .array(gmail ? s.accounts.map { ["id": .string($0.id), "status": .string($0.status), "alias": .string($0.alias), "created": "2026-09-29T20:00:00Z", "canIdentify": .bool($0.canIdentify)] } : []),
                    "tools": [["name": "Search emails", "description": "Finds mail by words."], ["name": "Read an email", "description": ""], ["name": "Write a draft", "description": ""],
                              ["name": "Send an email", "description": ""]],
                    "revision": .string("d-\(s.seen)")]
        }
        /// nil when both versions are the current ones.
        private func stale(_ p: JSONValue) -> TalkingMac.Reply? {
            let s = now
            guard p["revision"]?.string == "s-\(s.version)", p["before"].map({ $0.string == "d-\(s.seen)" }) ?? true else {
                return .no("CONFLICT", "This changed on your Mac. Look again, then try once more.")
            }
            return nil
        }
        static let unconfirmed = TalkingMac.Reply.no("CONFIRM_REQUIRED", "Confirm that it is you first.")
        func run(_ mac: TalkingMac) {
            mac.on("hq.apps.status") { _ in .ok(self.status) }
            mac.on("hq.apps.setup") { p in
                guard p["confirm"]?.bool == true else { return Self.unconfirmed }
                if let no = self.stale(p) { return no }
                guard p["key"]?.string == Apps.key else { return .no("INVALID_REQUEST", "Composio didn’t accept this key \(p["key"]?.string ?? "").") }
                self.state.mutate { $0.configured = true; $0.version += 1 }
                return .ok(self.status)
            }
            mac.on("hq.apps.forget") { p in
                guard p["confirm"]?.bool == true else { return Self.unconfirmed }
                if let no = self.stale(p) { return no }
                self.state.mutate { $0.configured = false; $0.all = false; $0.grants = $0.grants.mapValues { _ in false }; $0.version += 1 }
                return .ok(self.status)
            }
            mac.on("hq.apps.catalog") { p in
                if let no = self.stale(p) { return no }
                func row(_ slug: String, _ name: String, _ about: String, _ status: String = "") -> JSONValue {
                    ["slug": .string(slug), "name": .string(name), "description": .string(about), "noAuth": .bool(slug == "hackernews"), "status": .string(status), "custom": .bool(slug == "shopify")]
                }
                let rows = [row("gmail", "Gmail", "Search mail and draft replies", self.now.accounts.isEmpty ? "" : "ACTIVE"), row("slack", "Slack", "Find messages and follow channels", "EXPIRED"),
                            row("notion", "Notion", "Search pages and organize notes"), row("hackernews", "Hacker News", "Read what is new"), row("shopify", "Shopify", "See your orders")]
                if p["connected"]?.bool == true { return .ok(["results": .array(rows.filter { $0["status"]?.string?.isEmpty == false }), "next": ""]) }
                let search = p["search"]?.string?.lowercased() ?? ""
                return .ok(["results": .array(rows.filter { search.isEmpty || $0["name"]!.string!.lowercased().contains(search) }), "next": ""])
            }
            mac.on("hq.apps.detail") { p in self.stale(p) ?? .ok(self.detail(p["slug"]?.string ?? "")) }
            mac.on("hq.apps.access") { p in
                if let no = self.stale(p) { return no }
                let changes = (p["changes"]?.object ?? [:]).compactMapValues(\.bool)
                if changes.values.contains(true) || (p["all"]?.bool == true && !self.now.all) { guard p["confirm"]?.bool == true else { return Self.unconfirmed } }
                guard changes["wren"] != true || self.now.canChange else { return .no("FULL_ACCESS", "This Bot has full access. Change it on your Mac.") }
                self.state.mutate { $0.grants.merge(changes) { $1 }; $0.all = p["all"]?.bool == true; $0.version += 1 }
                return .ok(self.status)
            }
            mac.on("hq.apps.connect") { p in
                p["confirm"]?.bool != true ? Self.unconfirmed : self.stale(p) ?? .ok(["ticket": "t-1", "url": "https://connect.composio.dev/link/demo", "expiresAt": .number(Date().addingTimeInterval(900).timeIntervalSince1970 * 1000)])
            }
            mac.on("hq.apps.check") { p in
                if let no = self.stale(p) { return no }
                self.state.mutate { s in
                    s.checks += 1
                    if s.checks == s.doneAt { s.accounts.append(("a-2", "ACTIVE", "work", true)); s.seen += 1 }
                }
                let s = self.now
                return .ok(s.doneAt > 0 && s.checks >= s.doneAt ? ["connected": true, "detail": self.detail("gmail")] : ["connected": false])
            }
            mac.on("hq.apps.cancel") { _ in .ok(["ok": true]) }
            mac.on("hq.apps.identity") { p in self.stale(p) ?? .ok(["label": .string(p["id"]?.string == "a-1" ? "otto@example.com" : "Otto at work")]) }
            mac.on("hq.apps.rename") { p in
                if let no = self.stale(p) { return no }
                self.state.mutate { s in
                    if let i = s.accounts.firstIndex(where: { $0.id == p["id"]?.string }) { s.accounts[i].alias = p["alias"]?.string ?? "" }
                    s.seen += 1
                }
                return .ok(["detail": self.detail("gmail")])
            }
            mac.on("hq.apps.disconnect") { p in
                guard p["confirm"]?.bool == true else { return Self.unconfirmed }
                if let no = self.stale(p) { return no }
                self.state.mutate { s in s.accounts.removeAll { $0.id == p["id"]?.string }; s.seen += 1 }
                return .ok(["detail": self.detail("gmail")])
            }
        }
    }

    /// Face ID in these tests: what it answers, and what it was asked for.
    private final class Face { var answer = HQMacUnlock.Check.passed, reasons: [String] = [] }

    private final class Setting {
        let face: Face
        let mac: TalkingMac, client: OpenClawGatewayClient, world: World, apps: HQMacApps, services = TabRecordingServices()
        init(_ mac: TalkingMac, _ client: OpenClawGatewayClient, _ world: World, _ apps: HQMacApps, _ face: Face) {
            (self.mac, self.client, self.world, self.apps, self.face) = (mac, client, world, apps, face)
            services.account = client.account
            services.bots = [("otto", "Otto"), ("wren", "Wren")].map { id, name in
                Bot(id: id, name: name, role: nil, preview: nil, lastActive: nil, isWorking: false, unread: false, pinned: false,
                    pinOrder: nil, sectionName: nil, hidden: false, canonicalSessionId: nil, head: nil)
            }
        }
        func model(browse: Bool = false) -> ComposioModel { ComposioModel(services: services, browseFirst: browse, mac: apps) }
        func ready() async throws -> ComposioModel {
            let model = model()
            await model.start()
            try #require(model.phase == .ready)
            return model
        }
        func close() { client.shutdown(); mac.stop() }
    }

    private func open(_ change: @Sendable (inout World.State) -> Void = { _ in }) async throws -> Setting {
        // A logo asked for in a test goes nowhere.
        setenv("HQN_COMPOSIO_BASE", "http://127.0.0.1:9", 0)
        let mac = try await TalkingMac(extra: Self.methods), world = World()
        world.state.mutate(change)
        world.run(mac)
        let client = mac.client()
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        let face = Face(), unlock = HQMacUnlock(check: { reason in face.reasons.append(reason); return face.answer }, center: NotificationCenter())
        let apps = HQMacApps(client, unlock: unlock, names: { ["gmail": "Gmail", "notion": "Notion", "github": "GitHub"] })
        return Setting(mac, client, world, try #require(apps), face)
    }
    /// The browser sheet, closed right away or left open.
    private func sheet(open: Bool, _ work: () async throws -> Void) async rethrows {
        let (driver, every, after) = (ComposioConnect.driver, ComposioConnect.macEvery, ComposioConnect.macAfter)
        defer { (ComposioConnect.driver, ComposioConnect.macEvery, ComposioConnect.macAfter) = (driver, every, after) }
        (ComposioConnect.macEvery, ComposioConnect.macAfter) = (.milliseconds(150), .milliseconds(600))
        ComposioConnect.driver = { _, _ in
            if open { try? await Task.sleep(for: .seconds(4)) }
            return nil
        }
        try await work()
    }

    @Test func onlyAMacThatKnowsItOffersIt() async throws {
        let old = try await TalkingMac()
        let client = old.client()
        defer { client.shutdown(); old.stop() }
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        #expect(HQMacBots(client)?.hasApps == false)
        #expect(HQMacApps(old.client(hq: false)) == nil, "no other account goes through the Mac")
        #expect(HQMacPages.keeps(row: ConnectAppsScreens.directoryID, for: client.account) && !HQMacPages.keeps(row: ComposioRow.id, for: client.account))
        #expect(ComposioModel(services: TabRecordingServices()).mac == nil)
    }

    @Test(arguments: [false, true]) func settingsAndMoreLeadThere(_ older: Bool) async throws {
        let mac = try await TalkingMac(extra: older ? [] : Self.methods + ["hq.providers.list", "hq.providers.connect"])
        let client = mac.client()
        defer { client.shutdown(); mac.stop() }
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        let chat = LiveChatSession(client: client, account: client.account, profile: "otto", storedSessionId: TalkingMac.chat, title: "otto",
                                   head: nil, cache: makeTempCache(), resolveSessionId: nil)
        let app = AppModel(testingThreadParent: chat, cacheDirectory: BotsTest.tempDirectory()), groups = SettingsDirectory(services: app).groups
        #expect(groups.contains { $0.items.contains(.providers) } == !older)
        #expect(groups.contains { $0.items.contains(.more(ConnectAppsScreens.directoryID)) } == !older)
        #expect(HQMacAppsPages.moreRows(app).map(\.id) == (older ? [] : [ConnectAppsScreens.directoryID]))
        #expect(HQMacPages.searchEntries(app).isEmpty == older)
    }

    @Test func theKeyGoesToTheMacAndStaysNowhereHere() async throws {
        let s = try await open { $0.configured = false }
        defer { s.close() }
        let model = s.model()
        await model.start()
        #expect(model.phase == .setup)
        await model.runSetUp(typed: "short")
        #expect(model.setupNotice?.isError == true && s.mac.seen("hq.apps.setup").isEmpty)
        await model.runSetUp(typed: "wrong_key_12345")
        #expect(model.setupNotice?.message == "Composio didn’t accept this key ….", "the key is not in the words")
        #expect(model.phase == .setup && !model.settingUp)
        await model.runSetUp(typed: " \(Self.key) ")
        #expect(model.phase == .ready && model.setupNotice == nil)
        #expect(s.mac.seen("hq.apps.setup").last == ["revision": "s-1", "key": .string(Self.key), "confirm": true])
        #expect(s.face.reasons.count == 2, "once for each key that could be one")
        #expect(!model.keys.status().saved, "not in this device's Keychain")
        let kept = UserDefaults.standard.dictionaryRepresentation().filter { "\($0.value)".contains(Self.key) || ($0.key.hasPrefix("connectapps.") && $0.key.contains(s.client.account.id)) }
        #expect(kept.isEmpty, "\(kept.keys)")
        #expect(model.connected?.map(\.slug) == ["gmail", "slack"])
        #expect(model.popularShown.contains { $0.slug == "notion" } && !model.popularShown.contains { $0.slug == "gmail" })
    }

    @Test func accessIsChangedOneByOneAndForAll() async throws {
        let s = try await open()
        defer { s.close() }
        let model = try await s.ready(), wren = try #require(model.bots.first { $0.id == "wren" }), otto = try #require(model.bots.first { $0.id == "otto" })
        #expect(model.onBots.map(\.id) == ["otto"] && !model.allBots)
        model.setAllBots(true)
        #expect(await BotsTest.waitUntil(.seconds(10)) { !model.applyingAll })
        #expect(s.mac.seen("hq.apps.access").last == ["revision": "s-1", "changes": ["wren": true], "all": true, "confirm": true], "only who had none")
        #expect(model.allBots && model.onBots.count == 2)
        model.setBot(otto, on: false)
        #expect(await BotsTest.waitUntil(.seconds(10)) { model.botBusy.isEmpty })
        #expect(s.mac.seen("hq.apps.access").last == ["revision": "s-2", "changes": ["otto": false], "all": false])
        #expect(s.face.reasons.count == 1, "taking it away asks nothing")
        #expect(!model.allBots && model.onBots.map(\.id) == ["wren"])

        // Changed on the Mac meanwhile: said on the row, never sent again on its own.
        s.world.state.mutate { $0.version += 1; $0.grants["wren"] = true }
        model.setBot(otto, on: true)
        #expect(await BotsTest.waitUntil(.seconds(10)) { model.botBusy.isEmpty })
        #expect(s.mac.seen("hq.apps.access").count == 3)
        #expect(model.botStates?["otto"] == .failed(on: true, reason: "This changed on your Mac. Look again, then try once more."))
        model.setBot(wren, on: false)
        #expect(await BotsTest.waitUntil(.seconds(10)) { model.botBusy.isEmpty })
        #expect(model.botStates?["wren"] == .off && model.botStates?["otto"] != .on)
    }

    @Test func aChangeOnTheMacShowsHere() async throws {
        let s = try await open()
        defer { s.close() }
        let model = try await s.ready()
        s.world.state.mutate { $0.grants["wren"] = true; $0.version += 1 }
        s.mac.event("hq.apps.changed", [:])
        #expect(await BotsTest.waitUntil(.seconds(10)) { model.onBots.count == 2 })
        s.world.state.mutate { $0.configured = false; $0.version += 1 }
        s.mac.event("hq.apps.changed", [:])
        #expect(await BotsTest.waitUntil(.seconds(10)) { model.phase == .setup && model.connected == nil })
    }

    @Test func anAccountIsNamedAndTakenAwayOverTheVersionOnScreen() async throws {
        let s = try await open { $0.accounts.append(("a-2", "ACTIVE", "work", false)) }
        defer { s.close() }
        let model = try await s.ready()
        let list = try await model.accounts("gmail")
        #expect(list.map(\.id) == ["a-1", "a-2"])
        await model.loadIdentities("gmail", accounts: list)
        #expect(model.identities == ["a-1": ComposioIdentity(email: "otto@example.com")], "only where the app can say it")
        #expect(s.mac.seen("hq.apps.identity") == [["revision": "s-1", "slug": "gmail", "id": "a-1", "before": "d-1"]])
        try await model.apps.rename("a-1", alias: "home")
        #expect(s.mac.seen("hq.apps.rename") == [["revision": "s-1", "slug": "gmail", "id": "a-1", "before": "d-1", "alias": "home"]])
        #expect(s.face.reasons.isEmpty)
        #expect(try await model.accounts("gmail").first?.alias == "home")
        // HQ on the Mac started again: the same account, a new version. One more try gets it through.
        s.world.state.mutate { $0.version += 1; $0.seen += 1 }
        try await model.apps.disconnect("a-2")
        #expect(s.face.reasons.count == 1, "one yes for the one thing asked")
        #expect(s.mac.seen("hq.apps.disconnect").count == 2 && s.world.now.accounts.map(\.id) == ["a-1"])
        // Renamed on the Mac meanwhile: not the account on screen any more.
        s.world.state.mutate { $0.seen += 1; $0.accounts[0].alias = "studio" }
        await #expect(throws: ComposioError.self) { try await model.apps.disconnect("a-1") }
        #expect(s.world.now.accounts.count == 1)
    }

    @Test func aSignInEndsWhenTheMacHasTheAccount() async throws {
        let s = try await open()
        defer { s.close() }
        let model = try await s.ready(), connect = ComposioConnect()
        await sheet(open: true) {
            let start = ContinuousClock.now
            await connect.run(s.apps, slug: "gmail", alias: "work", window: nil)
            #expect(start.duration(to: .now) < .seconds(3), "it does not wait for the page to be closed")
        }
        #expect(connect.outcome == .connected && connect.phase == .idle)
        #expect(s.mac.seen("hq.apps.connect") == [["revision": "s-1", "slug": "gmail", "before": "d-1", "alias": "work", "confirm": true]], "and no way back is asked for")
        #expect(try await model.accounts("gmail").map(\.alias) == ["", "work"])
        #expect(s.mac.seen("hq.apps.cancel").isEmpty)
    }

    @Test func aSignInGivenUpIsCancelledOnTheMac() async throws {
        let s = try await open { $0.doneAt = 0 }
        defer { s.close() }
        let connect = ComposioConnect()
        await sheet(open: false) { await connect.run(s.apps, slug: "notion", window: nil) }
        #expect(connect.outcome == .unfinished)
        #expect(await BotsTest.waitUntil(.seconds(5)) { s.mac.seen("hq.apps.cancel") == [["ticket": "t-1"]] })
        #expect(s.world.now.checks >= 2, "asked right after the page closed, and again")

        s.world.state.mutate { $0.custom = true }
        await connect.run(s.apps, slug: "shopify", window: nil)
        #expect(connect.outcome == .needsOwnApp)
        #expect(s.mac.seen("hq.apps.connect").count == 1)
    }

    @Test func aPageThatIsNotComposiosIsNeverOpened() async throws {
        let s = try await open()
        defer { s.close() }
        s.mac.on("hq.apps.connect") { _ in .ok(["ticket": "t-9", "url": "https://composio.dev.example.com/link", "expiresAt": 0]) }
        let connect = ComposioConnect(), opened = Locked(false), driver = ComposioConnect.driver
        ComposioConnect.driver = { _, _ in opened.set(true); return nil }
        defer { ComposioConnect.driver = driver }
        await connect.run(s.apps, slug: "notion", window: nil)
        #expect(connect.outcome == .failed(ComposioError.problem.message) && !opened.value)
        #expect(await BotsTest.waitUntil(.seconds(5)) { !s.mac.seen("hq.apps.cancel").isEmpty })
    }

    @Test func removingItEndsEverything() async throws {
        let s = try await open()
        defer { s.close() }
        let model = try await s.ready()
        #expect(await model.remove(unlink: true) == nil)
        #expect(model.phase == .setup && model.connected == nil && model.session == nil && s.mac.seen("hq.apps.forget") == [["revision": "s-1", "confirm": true]])
    }

    @Test func aCancelledCheckSendsNothingAndSaysNothing() async throws {
        let s = try await open()
        defer { s.close() }
        let model = try await s.ready(), wren = try #require(model.bots.first { $0.id == "wren" })
        _ = try await model.accounts("gmail")
        s.face.answer = .refused
        model.setBot(wren, on: true)
        #expect(await BotsTest.waitUntil(.seconds(10)) { model.botBusy.isEmpty })
        #expect(model.botStates?["wren"] == .off, "the switch goes back")
        model.setAllBots(true)
        #expect(await BotsTest.waitUntil(.seconds(10)) { !model.applyingAll })
        #expect(!model.allBots && model.botsNotice == nil)
        await model.runSetUp(typed: Self.key)
        #expect(model.setupNotice == nil && !model.settingUp && model.macKeysSaved == 0)
        #expect(await model.remove(unlink: true) == nil)
        #expect(model.phase == .ready)
        do { try await model.apps.disconnect("a-1"); Issue.record("it went out") } catch { #expect(HQMacApps.isStopped(error)) }
        let connect = ComposioConnect()
        await connect.run(s.apps, slug: "notion", window: nil)
        #expect(connect.outcome == nil && connect.phase == .idle)
        #expect(s.face.reasons.count == 6)
        for method in ["access", "setup", "forget", "disconnect", "connect"] { #expect(s.mac.seen("hq.apps." + method).isEmpty) }

        // No passcode on this device: that is said.
        s.face.answer = .noPasscode
        model.setBot(wren, on: true)
        #expect(await BotsTest.waitUntil(.seconds(10)) { model.botBusy.isEmpty })
        if case .failed(true, let reason)? = model.botStates?["wren"] { #expect(reason.contains("passcode")) } else { Issue.record("not said") }
        #expect(s.mac.seen("hq.apps.access").isEmpty)
    }

    @Test func aBarredPhoneOnlyLooks() async throws {
        let s = try await open { $0.canChange = false }
        defer { s.close() }
        let model = try await s.ready()
        #expect(model.macBarred == HQMacAppsPages.barred && !model.readOnly)
        model.setAllBots(true)
        #expect(!model.applyingAll && s.mac.seen("hq.apps.access").isEmpty)
        #expect(HQMacAppsPages.menu(model, on: UIViewController()).count == 1)
        s.client.desk.setMacReadOnly(true)
        #expect(model.readOnly && model.macBarred == HQMacAppsPages.readOnly)
    }

    // MARK: How it looks

    @Test(arguments: HQMacStage.Look.allCases) func everyPageDraws(_ look: HQMacStage.Look) async throws {
        let s = try await open { $0.accounts = [("a-1", "ACTIVE", "", true), ("a-2", "EXPIRED", "work", true)] }
        defer { s.close() }
        func show(_ name: String, _ page: UIViewController, wait: Int = 900) async throws {
            let stage = try HQMacStage(page, look)
            defer { stage.close() }
            try? await Task.sleep(for: .milliseconds(wait))
            #expect(page.view.window != nil)
            stage.picture("apps-\(name)-\(look.rawValue)")
        }
        try await show("home", ConnectAppsController(services: s.services, browseFirst: true, mac: s.apps), wait: 1800)
        let model = try await s.ready()
        let gmail = try #require(model.connected?.first { $0.slug == "gmail" }), notion = try #require(model.popularShown.first { $0.slug == "notion" })
        try await show("app", ConnectAppController(model: model, toolkit: gmail) { _ in }, wait: 1500)
        try await show("connect", ConnectAppController(model: model, toolkit: notion) { _ in }, wait: 1200)
        try await show("account", ConnectAccountController(model: model, toolkit: gmail, accountID: "a-1", connect: ComposioConnect(), signIn: { _ in }, changed: {}))
        try await show("bots", UIHostingController(rootView: ConnectAppsBotsView(model: model)).titled("Bots"))
        s.world.state.mutate { $0.configured = false; $0.version += 1 }
        try await show("setup", ConnectAppsController(services: s.services, mac: s.apps), wait: 1200)
        try await show("browse", ConnectAppsController(services: s.services, browseFirst: true, mac: s.apps), wait: 1200)
    }
} }
