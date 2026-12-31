// Bots on the person's Mac, made and changed from this device: what an older Mac hides, what each save sends, Full
// access and its check, and what stays on this device.

import Foundation
import UIKit
import Testing
@testable import HermesHQNative

extension HQMacTests { @MainActor @Suite("Bots on your Mac", .serialized) struct Bots {
    nonisolated static let calls = ["hq.bot.get", "agents.create", "agents.update", "agents.duplicate", "agents.delete", "hq.phone.full", "hq.notes.get", "hq.notes.save",
                        "hq.about.get", "hq.about.save", "hq.skills.list", "hq.skills.set", "models.list", "cron.add", "cron.update", "cron.remove"]

    private func connected(_ client: OpenClawGatewayClient) async throws {
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
    }

    private nonisolated static func row(_ id: String, access: String = "ask", phone: String? = nil, revision: Int = 3) -> JSONValue {
        var row: [String: JSONValue] = ["id": .string(id), "name": .string(id), "access": .string(access), "revision": .number(Double(revision))]
        if let phone { row["phone"] = .string(phone) }
        return .object(row)
    }
    private nonisolated static func list(_ rows: [JSONValue]) -> TalkingMac.Reply { .ok(["defaultId": "otto", "mainKey": "main", "agents": .array(rows)]) }
    private nonisolated static func bot(_ id: String = "otto", access: String = "ask", revision: Int = 3, phone: String = "full") -> JSONValue {
        ["agentId": .string(id), "name": .string(id), "description": "", "emoji": "", "avatar": "", "model": "demo/plain", "thinkingLevel": .null,
         "instructions": "Be brief.", "instructionsLimit": 100_000, "access": .string(access), "revision": .number(Double(revision)), "phone": .string(phone)]
    }
    private nonisolated static let models: JSONValue = ["models": [
        ["id": "plain", "provider": "demo", "providerName": "Demo", "name": "Plain", "available": true, "thinkingLevels": ["off", "low", "high"]],
        ["id": "small", "provider": "demo", "providerName": "Demo", "name": "Small", "available": true, "thinkingLevels": []],
    ]]
    private func unlock(_ answer: HQMacUnlock.Check, _ asked: Locked<Int> = Locked(0)) -> HQMacUnlock {
        HQMacUnlock(check: { _ in asked.mutate { $0 += 1 }; return answer }, center: NotificationCenter())
    }

    // MARK: What is offered

    @Test func anOlderMacShowsNoneOfIt() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        let client = mac.client()
        defer { client.shutdown() }
        try await connected(client)
        let bots = try #require(HQMacBots(client))
        for call in Self.calls where call != "models.list" { #expect(!bots.offers(call), "\(call)") }
        #expect(!bots.canCreate && !bots.canOpenEditor("otto") && !bots.canDuplicate("otto") && !bots.canDelete("otto") && !bots.canGiveFull)
        await #expect(throws: HQMacProblem.self) { try await bots.bot("otto") }
        #expect(mac.seen("hq.bot.get").isEmpty, "it is never asked")
        #expect(HQMacBots(mac.client(hq: false)) == nil, "an OpenClaw of someone's own has none of it")
    }

    @Test func aNewerMacOffersWhatItTakes() async throws {
        let mac = try await TalkingMac(extra: Self.calls)
        defer { mac.stop() }
        mac.on("agents.list") { _ in Self.list([Self.row("otto"), Self.row("wren", access: "full", phone: "read")]) }
        let client = mac.client()
        defer { client.shutdown() }
        try await connected(client)
        _ = try? await client.get("/api/profiles")
        let bots = try #require(HQMacBots(client))
        #expect(bots.canCreate && bots.canEdit("otto") && bots.canDuplicate("otto") && bots.canDelete("otto") && bots.canGiveFull)
        #expect(!bots.canEdit("wren") && !bots.canDuplicate("wren") && !bots.canDelete("wren"), "only its Mac may")
        #expect(bots.canOpenEditor("wren"), "what it may do can still be lowered")
        #expect(bots.access(of: "wren") == .full)
        mac.on("agents.list") { _ in Self.list([Self.row("otto")]) }
        _ = try? await client.get("/api/profiles")
        #expect(!bots.canDelete("otto"), "the last Bot stays")
    }

    // MARK: Make and edit

    @Test func aNewBotGoesOutInOneCall() async throws {
        let mac = try await TalkingMac(extra: Self.calls)
        defer { mac.stop() }
        mac.on("models.list") { _ in .ok(Self.models) }
        mac.on("agents.create") { _ in .ok(["ok": true, "agentId": "juno", "name": "Juno"]) }
        let client = mac.client()
        defer { client.shutdown() }
        try await connected(client)
        let asked = Locked(0)
        let model = HQMacBotEditorModel(mac: try #require(HQMacBots(client)), botId: nil, unlock: unlock(.passed, asked))
        await model.load()
        #expect(!model.canSave, "a Bot has a name")
        model.name = " Juno "
        model.instructions = "Plan the week."
        model.thinking = "high"
        #expect(await model.save() == "juno")
        let sent = try #require(mac.seen("agents.create").first?.object)
        #expect(sent == ["name": "Juno", "model": "demo/plain", "thinkingLevel": "high", "instructions": "Plan the week.", "access": "ask"])
        #expect(asked.value == 0 && mac.seen("chat.send").isEmpty, "no check, and nothing said to it")
    }

    @Test func aSaveSendsOnlyWhatChangedOverTheVersionRead() async throws {
        let mac = try await TalkingMac(extra: Self.calls)
        defer { mac.stop() }
        mac.on("models.list") { _ in .ok(Self.models) }
        mac.on("hq.bot.get") { _ in .ok(Self.bot(revision: 7)) }
        mac.on("agents.update") { _ in .ok(["ok": true, "agentId": "otto", "revision": 8]) }
        let client = mac.client()
        defer { client.shutdown() }
        try await connected(client)
        let model = HQMacBotEditorModel(mac: try #require(HQMacBots(client)), botId: "otto", unlock: unlock(.passed))
        await model.load()
        #expect(model.state == .ready && !model.hasChanges && !model.canSave)
        model.thinking = "high"
        model.pick(try #require(model.models.last))
        #expect(model.thinking == nil, "Small has no such level")
        #expect(await model.save() == "otto")
        #expect(mac.seen("agents.update").first?.object == ["agentId": "otto", "expectedRevision": 7, "model": "demo/small"])
    }

    @Test func aBotChangedMeanwhileIsNeverWrittenOver() async throws {
        let mac = try await TalkingMac(extra: Self.calls)
        defer { mac.stop() }
        mac.on("models.list") { _ in .ok(Self.models) }
        mac.on("hq.bot.get") { _ in .ok(Self.bot()) }
        mac.on("agents.update") { _ in .no("CONFLICT", "This Bot changed meanwhile.") }
        let client = mac.client()
        defer { client.shutdown() }
        try await connected(client)
        let model = HQMacBotEditorModel(mac: try #require(HQMacBots(client)), botId: "otto", unlock: unlock(.passed))
        await model.load()
        model.name = "Herald"
        #expect(await model.save() == nil)
        #expect(model.stale && model.name == "Herald" && model.problem?.isEmpty == false, "the words stay")
        #expect(!model.canSave)
        #expect(await model.save() == nil)
        #expect(mac.seen("agents.update").count == 1, "never sent again over a version nobody read")
    }

    // MARK: Full access

    @Test func fullAccessIsCheckedEachTimeAndTheDeviceComesFirst() async throws {
        let mac = try await TalkingMac(extra: Self.calls)
        defer { mac.stop() }
        let order = Locked<[String]>([])
        mac.on("models.list") { _ in .ok(Self.models) }
        mac.on("hq.bot.get") { _ in .ok(Self.bot()) }
        mac.on("hq.phone.full") { params in order.mutate { $0.append("phone") }; return .ok(["ok": true, "full": params["on"] ?? false]) }
        mac.on("agents.update") { _ in order.mutate { $0.append("bot") }; return .ok(["ok": true, "agentId": "otto", "revision": 4]) }
        let client = mac.client()
        defer { client.shutdown() }
        try await connected(client)
        let bots = try #require(HQMacBots(client))

        let refused = HQMacBotEditorModel(mac: bots, botId: "otto", unlock: unlock(.refused))
        await refused.load()
        refused.access = .full
        #expect(await refused.save() == nil && refused.problem == nil)
        #expect(order.value.isEmpty, "nothing goes out without the check")

        let asked = Locked(0)
        let model = HQMacBotEditorModel(mac: bots, botId: "otto", unlock: unlock(.passed, asked))
        await model.load()
        model.access = .full
        #expect(await model.save() == "otto")
        #expect(order.value == ["phone", "bot"] && asked.value == 1, "one check for both")
        #expect(mac.seen("hq.phone.full").first?.object == ["on": true, "confirm": true])
        #expect(mac.seen("agents.update").first?.object == ["agentId": "otto", "expectedRevision": 3, "access": "full", "confirmFullAccess": true])
        #expect(client.desk.full)

        // Without a check made for exactly this, HQ sends nothing.
        await #expect(throws: HQMacProblem.self) { try await bots.setPhoneFull(true, proof: nil) }
        #expect(mac.seen("hq.phone.full").count == 1)
    }

    @Test func turningItOffNeverAsks() async throws {
        let mac = try await TalkingMac(extra: Self.calls, full: true)
        defer { mac.stop() }
        mac.on("models.list") { _ in .ok(Self.models) }
        mac.on("hq.bot.get") { _ in .ok(Self.bot(access: "full")) }
        mac.on("hq.phone.full") { params in .ok(["ok": true, "full": params["on"] ?? false]) }
        mac.on("agents.update") { _ in .ok(["ok": true, "agentId": "otto", "revision": 4]) }
        let client = mac.client()
        defer { client.shutdown() }
        try await connected(client)
        #expect(client.desk.full)
        let bots = try #require(HQMacBots(client)), asked = Locked(0)
        let model = HQMacBotEditorModel(mac: bots, botId: "otto", unlock: unlock(.passed, asked))
        await model.load()
        model.access = .ask
        #expect(await model.save() == "otto")
        #expect(mac.seen("agents.update").first?.object == ["agentId": "otto", "expectedRevision": 3, "access": "ask"])
        #expect(await HQMacFull.set(false, mac: bots, unlock: unlock(.refused, asked)) == nil)
        #expect(mac.seen("hq.phone.full").first?.object == ["on": false])
        #expect(asked.value == 0 && !client.desk.full)
    }

    @Test func aCheckForAnAskDoesNotOpenFullAccess() async throws {
        let asked = Locked(0), unlock = unlock(.passed, asked)
        guard case .allowed(let proof) = await unlock.proveFull([.phone]) else { Issue.record("no proof"); return }
        #expect(proof.covers(.phone) && !proof.covers(.bot("otto")) && !proof.covers(.newBot))
        _ = await unlock.proveFull([.phone])
        #expect(asked.value == 2, "asked every time, never remembered")
    }

    @Test func aBarredBotCanOnlyDoLess() async throws {
        let mac = try await TalkingMac(extra: Self.calls)
        defer { mac.stop() }
        mac.on("agents.list") { _ in Self.list([Self.row("otto", access: "full", phone: "read")]) }
        mac.on("models.list") { _ in .ok(Self.models) }
        mac.on("hq.bot.get") { _ in .ok(Self.bot(access: "full", phone: "read")) }
        mac.on("agents.update") { _ in .ok(["ok": true, "agentId": "otto", "revision": 4]) }
        let client = mac.client()
        defer { client.shutdown() }
        try await connected(client)
        let model = HQMacBotEditorModel(mac: try #require(HQMacBots(client)), botId: "otto", unlock: unlock(.passed))
        await model.load()
        #expect(model.barred)
        model.name = "Herald"
        #expect(!model.canSave, "its name is the Mac's to change")
        model.access = .folder
        #expect(await model.save() == "otto")
        #expect(mac.seen("agents.update").first?.object == ["agentId": "otto", "expectedRevision": 3, "access": "folder"])
    }

    // MARK: Notes, About you, skills

    @Test func notesAreReadSavedAndDeletedOverTheirVersion() async throws {
        let mac = try await TalkingMac(extra: Self.calls)
        defer { mac.stop() }
        mac.on("hq.notes.get") { _ in .ok(["agentId": "otto", "text": "Likes tea.", "revision": "a", "limit": 8000, "canSave": true]) }
        mac.on("hq.notes.save") { params in .ok(["agentId": "otto", "text": params["text"] ?? "", "revision": "b", "limit": 8000, "canSave": true]) }
        let client = mac.client()
        defer { client.shutdown() }
        try await connected(client)
        let model = HQMacTextModel(mac: try #require(HQMacBots(client)), kind: .notes("otto"))
        await model.load()
        #expect(model.text == "Likes tea." && model.canDelete && !model.ready)
        model.text = "Likes coffee."
        #expect(await model.save())
        #expect(await model.delete())
        #expect(mac.seen("hq.notes.save") == [["agentId": "otto", "revision": "a", "text": "Likes coffee."], ["agentId": "otto", "revision": "b", "text": ""]])
        mac.on("hq.notes.save") { _ in .no("CONFLICT", "The notes changed meanwhile.") }
        model.text = "Likes water."
        #expect(await !model.save() && model.stale && model.text == "Likes water." && !model.ready)
    }

    @Test func aboutYouThatThisDeviceMayOnlyReadSaysWhy() async throws {
        let mac = try await TalkingMac(extra: Self.calls)
        defer { mac.stop() }
        mac.on("hq.about.get") { _ in .ok(["text": "I run a small shop.", "revision": "a", "limit": 8000, "canSave": false]) }
        let client = mac.client()
        defer { client.shutdown() }
        try await connected(client)
        let model = HQMacTextModel(mac: try #require(HQMacBots(client)), kind: .aboutYou)
        await model.load()
        #expect(!model.canSave && model.locked != nil)
        model.text = "Something else"
        #expect(await !model.save() && mac.seen("hq.about.save").isEmpty)
    }

    @Test func aSkillSwitchesWithItsOwnVersion() async throws {
        let mac = try await TalkingMac(extra: Self.calls)
        defer { mac.stop() }
        mac.on("hq.skills.list") { _ in .ok(["skills": [["name": "recipes", "description": "Cooks.", "on": false, "everyone": false, "revision": "r1"],
                                                        ["name": "broken", "description": "", "on": true, "everyone": false, "revision": "r2", "problem": "It can’t be read."]]]) }
        mac.on("hq.skills.set") { params in .ok(["skill": ["name": params["name"] ?? "", "description": "", "on": params["on"] ?? false, "everyone": false, "revision": "r3"]]) }
        let client = mac.client()
        defer { client.shutdown() }
        try await connected(client)
        let bots = try #require(HQMacBots(client))
        let skills = try await bots.skills("otto")
        #expect(skills.map(\.name) == ["recipes", "broken"] && skills.last?.problem != nil)
        let on = try await bots.setSkill(try #require(skills.first), on: true, for: "otto")
        #expect(on.on && mac.seen("hq.skills.set").first?.object == ["agentId": "otto", "name": "recipes", "on": true, "revision": "r1"])
    }

    // MARK: The list

    @Test func pinsSectionsAndHiddenBotsStayOnThisDevice() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        mac.on("agents.list") { _ in Self.list([Self.row("otto"), Self.row("wren")]) }
        let client = mac.client()
        defer { client.shutdown() }
        try await connected(client)
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = BotStore(client: client, account: client.account, cacheDirectory: folder, timing: .fast)
        await store.refresh()
        try #require(await BotsTest.waitUntil(.seconds(10)) { store.bots.count == 2 })
        let calls = ["agents.update", "config.patch", "config.set"].reduce(0) { $0 + mac.seen($1).count }
        mac.away(true)
        try await store.setPinned(name: "wren", display: "wren", true)
        #expect(store.bots.first { $0.id == "wren" }?.pinned == true, "with the Mac away")
        try await store.setHidden(name: "otto", display: "otto", true)
        #expect(store.bots.first { $0.id == "otto" }?.hidden == true)
        #expect(["agents.update", "config.patch", "config.set"].reduce(0) { $0 + mac.seen($1).count } == calls)
    }

    @Test func duplicateAndDeleteAskTheMac() async throws {
        let mac = try await TalkingMac(extra: Self.calls)
        defer { mac.stop() }
        mac.on("agents.list") { _ in Self.list([Self.row("otto"), Self.row("wren")]) }
        mac.on("agents.duplicate") { _ in .ok(["ok": true, "agentId": "wren-2", "name": "wren copy"]) }
        mac.on("agents.delete") { params in .ok(["ok": true, "agentId": params["agentId"] ?? ""]) }
        let client = mac.client()
        defer { client.shutdown() }
        try await connected(client)
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: folder) }
        let store = BotStore(client: client, account: client.account, cacheDirectory: folder, timing: .fast)
        await store.refresh()
        let bots = try #require(HQMacBots(client))
        #expect(try await store.duplicateMacBot(bots, name: "wren", display: "wren") == "wren-2")
        #expect(mac.seen("agents.duplicate").first?.object == ["agentId": "wren"])
        try await store.deleteMacBot(bots, name: "wren", display: "wren")
        #expect(mac.seen("agents.delete").first?.object == ["agentId": "wren"])
    }

    // MARK: Jobs

    private nonisolated static let job: JSONValue = ["id": "job-1", "agentId": "otto", "name": "Morning notes", "enabled": true, "createdAtMs": 1, "updatedAtMs": 1, "configRevision": "5",
                                         "schedule": ["kind": "cron", "expr": "0 8 * * *", "tz": "America/Chicago"], "sessionTarget": "isolated", "wakeMode": "now",
                                         "payload": ["kind": "agentTurn", "message": "Write the notes."], "delivery": ["mode": "none"], "state": [:]]

    private func jobs(_ mac: TalkingMac, _ client: OpenClawGatewayClient) async throws -> JobsStore {
        mac.on("cron.list") { _ in .ok(["jobs": [Self.job], "total": 1]) }
        mac.on("cron.get") { _ in .ok(Self.job) }
        mac.on("models.list") { _ in .ok(Self.models) }
        try await connected(client)
        let store = JobsStore(client: client, account: client.account, directory: nil)
        await store.refresh()
        return store
    }

    @Test func jobsAreMadeHere() async throws {
        let mac = try await TalkingMac(extra: Self.calls)
        defer { mac.stop() }
        mac.on("cron.add") { _ in .ok(["job": Self.job]) }
        let client = mac.client()
        defer { client.shutdown() }
        let store = try await jobs(mac, client)
        let first = try #require(store.jobs.first)
        #expect(store.onMac && !store.editsLocked && store.canEdit(first))
        let model = JobEditorModel(store: store, mode: .create, bots: [(id: "otto", name: "otto")], profile: "otto", prompt: "Water the plants", schedule: "every 30s")
        await model.load()
        #expect(!model.canSave, "once a minute at most")
        model.setCustomSchedule("0 0 9 * * *")
        #expect(!model.canSave, "five parts")
        model.setCustomSchedule("every 2 hours")
        #expect(model.canSave)
        _ = await model.save()
        let sent = try #require(mac.seen("cron.add").first?.object)
        #expect(sent["schedule"] == ["kind": "every", "everyMs": 7_200_000] && sent["agentId"] == "otto" && sent["sessionTarget"] == "isolated")
        #expect(sent["payload"] == ["kind": "agentTurn", "message": "Water the plants"], "no thinking, no timeout")
        #expect(sent["delivery"] == ["mode": "none"] && sent["deleteAfterRun"] == false)
        #expect(mac.seen("channels.status").isEmpty, "there is nowhere else to send results")
    }

    @Test func aJobIsEditedOverItsVersionAndAChangeElsewhereIsReadFirst() async throws {
        let mac = try await TalkingMac(extra: Self.calls)
        defer { mac.stop() }
        let client = mac.client()
        defer { client.shutdown() }
        let store = try await jobs(mac, client)
        mac.on("cron.update") { _ in .no("CONFLICT", "It changed.") }
        let model = JobEditorModel(store: store, mode: .edit(try #require(store.jobs.first)), bots: [(id: "otto", name: "otto")], profile: "otto")
        model.form.model = JobModelChoice(provider: "demo", model: "small")
        mac.on("cron.get") { _ in
            var job = Self.job.object ?? [:]
            (job["configRevision"], job["name"]) = ("6", "Evening notes")
            return .ok(.object(job))
        }
        #expect(await model.save() == .failed)
        let first = try #require(mac.seen("cron.update").first)
        #expect(first["expectedConfigRevision"] == "5")
        #expect(first["patch"] == ["payload": ["kind": "agentTurn", "message": "Write the notes.", "model": "demo/small"]])
        #expect(model.failure == JobsStore.changedOnMac && model.form.name == "Evening notes" && model.form.model?.model == "small")
        mac.on("cron.update") { _ in .ok(["job": Self.job]) }
        #expect(await model.save() == .saved)
        #expect(mac.seen("cron.update").last?["expectedConfigRevision"] == "6")
    }

    @Test func aJobIsDeletedOverTheVersionSeen() async throws {
        let mac = try await TalkingMac(extra: Self.calls)
        defer { mac.stop() }
        let client = mac.client()
        defer { client.shutdown() }
        let store = try await jobs(mac, client)
        let job = try #require(store.jobs.first)
        #expect(store.canDelete(job))
        mac.on("cron.remove") { _ in .ok(["ok": true, "removed": false]) }
        #expect(await store.delete(job) == .done, "already gone is gone")
        #expect(mac.seen("cron.remove").first?.object == ["id": "job-1", "expectedConfigRevision": "5"])
    }

    @Test func aBarredBotsJobsCanOnlyBePaused() async throws {
        let mac = try await TalkingMac(extra: Self.calls)
        defer { mac.stop() }
        mac.on("agents.list") { _ in Self.list([Self.row("otto", access: "full", phone: "read"), Self.row("wren")]) }
        let client = mac.client()
        defer { client.shutdown() }
        let store = try await jobs(mac, client)
        _ = try? await client.get("/api/profiles")
        let job = try #require(store.jobs.first)
        #expect(!store.canEdit(job) && !store.canDelete(job) && store.whyLocked(job) != nil)
    }

    @Test func anOpenClawOfSomeonesOwnGetsTheSameRequestsAsBefore() async throws {
        let mac = try await TalkingMac(extra: Self.calls)
        defer { mac.stop() }
        mac.on("cron.remove") { _ in .ok(["ok": true]) }
        mac.on("cron.add") { _ in .ok(["job": Self.job]) }
        let client = mac.client(hq: false)
        defer { client.shutdown() }
        let store = try await jobs(mac, client)
        let job = try #require(store.jobs.first)
        #expect(!store.onMac && store.canDelete(job))
        let model = JobEditorModel(store: store, mode: .create, bots: [(id: "otto", name: "otto")], profile: "otto", prompt: "Water the plants", schedule: "every 30s")
        #expect(model.modelWords == "Default (global model)" && model.canSave)
        _ = await model.save()
        #expect(mac.seen("cron.add").first?["deleteAfterRun"] == nil)
        _ = await store.delete(job)
        #expect(mac.seen("cron.remove").first?.object == ["id": "job-1"])
    }

    // MARK: Favorites

    @Test func favoritesStartWithWhatTheMacCanFill() {
        let starter = HQMacFavorites.starter(bot: "otto", name: "otto")
        #expect(starter.allSatisfy { $0.known.map(HQMacFavorites.kinds.contains) == true })
        #expect(starter.first?.bot == "otto")
        #expect(!HQMacFavorites.kinds.contains(.memo) && !HQMacFavorites.kinds.contains(.usage))
    }

    /// A repeating job would be gone after its first run.
    @Test func onlyAJobThatRunsOnceOffersToDeleteItself() async throws {
        let mac = try await TalkingMac(extra: Self.calls)
        defer { mac.stop() }
        let client = mac.client()
        defer { client.shutdown() }
        let model = JobEditorModel(store: JobsStore(client: client, account: client.account, directory: nil), mode: .create,
                                   bots: [(id: "otto", name: "otto")], profile: "otto", prompt: "Water the plants", schedule: "0 9 * * *")
        #expect(!model.offersDeleteAfterRun)
        model.form.schedule = "2027-03-01T09:00:00Z"
        #expect(model.offersDeleteAfterRun)
        model.form.schedule = "0 9 * * *"
        model.form.ocDeleteAfterRun = true
        #expect(model.offersDeleteAfterRun, "one that is on can still be turned off")
    }

    /// The next run is written on the person's clock, so a daily job never looks as if it skipped a run.
    @Test func theNextRunIsOnThePersonsClock() throws {
        let raw: JSONValue = ["id": "job-1", "name": "Morning notes", "schedule": ["kind": "cron", "expr": "0 9 * * *"], "state": ["nextRunAtMs": 1_798_729_200_000]]
        let zone = try #require(TimeZone(identifier: "America/Chicago"))
        #expect(OpenClawTranslation.cronJobObject(from: raw, clock: zone)?["next_run_at"]?.string == "2026-12-31T09:00:00-06:00")
        #expect(OpenClawTranslation.cronJobObject(from: raw)?["next_run_at"]?.string == "2026-12-31T15:00:00Z", "OpenClaw as before")
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let night = Date(timeIntervalSince1970: 1_798_702_200)
        #expect(JobWords.jobNextWords(state: "scheduled", schedule: CronSchedule(json: ["kind": "cron", "expr": "0 9 * * *"]), nextRunAt: "2026-12-31T09:00:00-06:00",
                                      scheduleWords: "Every day at 9:00 AM", now: night, calendar: calendar).hasPrefix("Next"))
    }

    // MARK: Words

    /// Every sentence of these pages is in both Chinese tables.
    @Test func everyNewSentenceIsTranslated() throws {
        for language in ["zh-Hans", "zh-Hant"] {
            let path = try #require(Bundle.main.path(forResource: "Localizable", ofType: "strings", inDirectory: nil, forLocalization: language))
            let table = try #require(NSDictionary(contentsOfFile: path) as? [String: String])
            for key in ["Ask first", "Work in its folder", "Full access", "This %@ may use Bots with full access", "Works in", "A new chat each time",
                        "A Bot with full access never asks. It can change or delete anything on your Mac."] {
                #expect(table[key]?.isEmpty == false, "\(language): \(key)")
            }
        }
    }
} }
