// The Bot editor's switch and save, against the loopback fixture. No real authentication.
import Foundation
import SwiftUI
import Testing
@testable import HermesHQNative

extension HQMacTests { @MainActor @Suite("Automatic approvals on your Mac", .serialized) struct AutoApproval {
    private static let calls = ["hq.bot.get", "models.list", "agents.create", "agents.update", "hq.phone.full", "hq.bot.approvals"]

    private func editor(_ mac: TalkingMac, new: Bool = false, access: String = "ask", on: Bool = false,
                        barred: Bool = false, check: @escaping (String) -> HQMacUnlock.Check = { _ in .passed }) async throws -> HQMacBotEditorModel {
        let bot: JSONValue = ["agentId": "otto", "name": "Otto", "instructions": "", "model": "demo/plain", "revision": 7,
                              "access": .string(access), "autoApprove": .bool(on), "phone": .string(barred ? "read" : "full")]
        mac.on("hq.bot.get") { _ in .ok(bot) }
        mac.on("models.list") { _ in .ok(["models": [["provider": "demo", "id": "plain"]]]) }
        mac.on("hq.phone.full") { _ in .ok(["full": true]) }
        mac.on("agents.create") { _ in .ok(["ok": true, "agentId": "wren"]) }
        mac.on("agents.update") { _ in .ok(["ok": true, "agentId": "otto", "revision": 8]) }
        let client = mac.client()
        do {
            try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
            let unlock = HQMacUnlock(check: { check($0) }, center: NotificationCenter())
            let editor = HQMacBotEditorModel(mac: try #require(HQMacBots(client)), botId: new ? nil : "otto", unlock: unlock)
            await editor.load()
            try #require(editor.state == .ready)
            return editor
        } catch {
            client.shutdown()
            throw error
        }
    }

    @Test func theSwitchConfirmsBeforeRaisingAccessAndSaveChecksTheDevice() async throws {
        let mac = try await TalkingMac(extra: Self.calls)
        defer { mac.stop() }
        var checked: [String] = []
        let model = try await editor(mac, new: true) { reason in checked.append(reason); return .passed }
        defer { model.mac.client.shutdown() }
        model.name = "Wren"
        var confirmations = 0
        let toggle = model.approvalSwitch { confirmations += 1 }
        #expect(model.offersAutoApproval && model.canChangeAutoApproval && !toggle.wrappedValue && model.access == .ask)
        toggle.wrappedValue = true
        #expect(confirmations == 1 && !toggle.wrappedValue && model.access == .ask && model.change.autoApprove == nil)
        model.setAutoApproval(true)
        #expect(model.access == .full && toggle.wrappedValue)
        toggle.wrappedValue = false
        #expect(model.access == .ask && model.change.autoApprove == nil && confirmations == 1)
        model.access = .folder
        toggle.wrappedValue = true
        model.setAutoApproval(true)
        #expect(model.access == .full && checked.isEmpty && mac.seen("hq.phone.full").isEmpty)
        #expect(await model.save() == "wren")
        #expect(checked == [hqText("Auto-approve all requests")])
        #expect(mac.seen("hq.phone.full") == [["on": true, "confirm": true]])
        #expect(mac.seen("agents.create") == [["name": "Wren", "model": "demo/plain", "access": "full",
                                               "autoApprove": true, "confirmAutoApprove": true, "confirmFullAccess": true]])
        #expect(mac.seen("hq.bot.approvals").isEmpty)
    }

    @Test func alreadyFullStillRequiresFreshProofForThatBotAndRevision() async throws {
        let mac = try await TalkingMac(extra: Self.calls, full: true)
        defer { mac.stop() }
        var checks = 0
        let model = try await editor(mac, access: "full") { _ in checks += 1; return checks == 1 ? .refused : .passed }
        defer { model.mac.client.shutdown() }
        model.setAutoApproval(true)
        #expect(model.hasChanges && model.canSave)
        #expect(await model.save() == nil)
        #expect(checks == 1 && mac.seen("agents.update").isEmpty)
        let bot = try #require(model.loaded)
        for actions: Set<HQMacFullProof.Action> in [[.phone, .bot("otto")], [.phone, .bot("otto"), .autoApprove("otto", 6)]] {
            guard case .allowed(let proof) = await model.unlock.proveFull(actions) else { Issue.record("missing fixture proof"); return }
            await #expect(throws: HQMacProblem.self) { try await model.mac.update(bot, model.change, proof: proof) }
        }
        #expect(mac.seen("agents.update").isEmpty)
        #expect(await model.save() == "otto")
        #expect(checks == 4 && mac.seen("hq.phone.full").isEmpty)
        #expect(mac.seen("agents.update") == [["agentId": "otto", "expectedRevision": 7,
                                              "autoApprove": true, "confirmAutoApprove": true, "confirmFullAccess": true]])
    }

    @Test func unchangedOffAndLoweredAreDifferentSaves() async throws {
        let mac = try await TalkingMac(extra: Self.calls, full: true)
        defer { mac.stop() }
        let model = try await editor(mac, access: "full", on: true) { _ in Issue.record("unexpected device check"); return .refused }
        defer { model.mac.client.shutdown() }
        #expect(model.autoApprove && !model.hasChanges)
        model.name = "Herald"
        #expect(await model.save() == "otto")
        await model.load()
        model.approvalSwitch { Issue.record("disabling needs no confirmation") }.wrappedValue = false
        #expect(!model.autoApprove && model.access == .full)
        #expect(await model.save() == "otto")
        await model.load()
        model.access = .folder
        #expect(!model.autoApprove)
        #expect(await model.save() == "otto")
        #expect(mac.seen("agents.update") == [["agentId": "otto", "expectedRevision": 7, "name": "Herald"],
                                              ["agentId": "otto", "expectedRevision": 7, "autoApprove": false],
                                              ["agentId": "otto", "expectedRevision": 7, "access": "folder"]])
    }

    @Test func aBarredDeviceCanStillLowerAccess() async throws {
        let mac = try await TalkingMac(extra: Self.calls)
        defer { mac.stop() }
        let model = try await editor(mac, access: "full", on: true, barred: true)
        defer { model.mac.client.shutdown() }
        #expect(model.autoApprove && !model.canChangeAutoApproval)
        model.setAutoApproval(false)
        #expect(!model.hasChanges && model.autoApprove)
        model.access = .ask
        #expect(await model.save() == "otto")
        #expect(mac.seen("agents.update") == [["agentId": "otto", "expectedRevision": 7, "access": "ask"]])
    }

    @Test func anOlderMacGetsNoNewFields() async throws {
        let mac = try await TalkingMac(extra: Array(Self.calls.dropLast()))
        defer { mac.stop() }
        let model = try await editor(mac, new: true)
        defer { model.mac.client.shutdown() }
        #expect(!model.offersAutoApproval && !model.canChangeAutoApproval)
        model.setAutoApproval(true)
        model.name = "Wren"
        #expect(await model.save() == "wren")
        #expect(mac.seen("agents.create") == [["name": "Wren", "model": "demo/plain", "access": "ask"]])
    }

    @Test func reloadingAfterConflictKeepsTheDraftButNeedsNewConsent() async throws {
        let mac = try await TalkingMac(extra: Self.calls, full: true)
        defer { mac.stop() }
        let model = try await editor(mac, access: "folder")
        defer { model.mac.client.shutdown() }
        mac.on("agents.update") { _ in .no("CONFLICT") }
        model.name = "Herald"
        model.setAutoApproval(true)
        #expect(await model.save() == nil)
        #expect(model.stale && !model.canSave)
        #expect(mac.seen("agents.update") == [["agentId": "otto", "expectedRevision": 7, "name": "Herald", "access": "full",
                                              "autoApprove": true, "confirmAutoApprove": true, "confirmFullAccess": true]])
        await model.load()
        #expect(model.name == "Herald" && model.access == .folder && !model.autoApprove && model.change.autoApprove == nil)
    }
} }
