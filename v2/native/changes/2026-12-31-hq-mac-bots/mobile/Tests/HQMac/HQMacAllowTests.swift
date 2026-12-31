// What a Bot on the person's Mac asks for: what the phone shows, who may allow it, and what became of an answer.

import Foundation
import Testing
import UIKit
@testable import HermesHQNative

extension HQMacTests { @MainActor @Suite("Allowing what a Bot on your Mac asks", .serialized) struct Allowing {
    private func open(_ mac: TalkingMac, hq: Bool = true) async throws -> OpenClawGatewayClient {
        let client = mac.client(hq: hq)
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        return client
    }

    private func asked(_ mac: TalkingMac, _ client: OpenClawGatewayClient, _ row: JSONValue = TalkingMac.request()) async throws -> HQMacApproval {
        let id = row["id"]?.string ?? ""
        mac.event("exec.approval.requested", row)
        try #require(await BotsTest.waitUntil(.seconds(10)) { client.desk.approval(id) != nil })
        return client.desk.approval(id)!
    }

    private func proof(_ approval: HQMacApproval) async throws -> HQMacProof {
        let unlock = HQMacUnlock(check: { _ in .passed }, center: NotificationCenter())
        guard case .allowed(let proof) = await unlock.prove(approval) else { throw GatewayFailure.signedOut }
        return proof
    }

    // MARK: What it shows

    @Test func theWholeRequestIsShownWithItsChoices() throws {
        let approval = try #require(HQMacApproval(TalkingMac.request(), epoch: 1))
        #expect(approval.title == "Run a command" && approval.command == "rm -r build" && approval.folder == "/Users/me/Projects/demo")
        #expect(approval.reason == "To start over with a clean build." && approval.notes.count == 1)
        #expect(approval.choices == [.once, .chat] && approval.offers(.deny))
    }

    @Test func aConnectedAppIsNeverAllowedForTheWholeChat() throws {
        let approval = try #require(HQMacApproval(TalkingMac.request("ask-1", ["always": true]), epoch: 1))
        #expect(approval.always && approval.choices == [.once] && !approval.offers(.chat))
    }

    @Test func aRequestWithoutItsRevisionCanOnlyBeRead() throws {
        let approval = try #require(HQMacApproval(TalkingMac.request("ask-1", revision: nil), epoch: 1))
        #expect(HQMacAnswer.allCases.allSatisfy { !approval.offers($0) })
    }

    @Test func notesNameWhatTheyCover() throws {
        let note = HQMacApproval.Note(sentence: "“Allow in this chat” covers every page on %@.", name: "example.com")
        #expect(note.words.contains("example.com") && !note.words.contains("%@"))
    }

    // MARK: Answering

    @Test func anAnswerCarriesTheRevisionAndClosesTheRequest() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        mac.on("approval.resolve") { p in .ok(["ok": true, "applied": true, "id": p["id"] ?? "", "decision": p["decision"] ?? ""]) }
        let client = try await open(mac)
        defer { client.shutdown() }
        let approval = try await asked(mac, client)
        #expect(await client.hqAnswer(approval, .chat, proof: try proof(approval)) == .done)
        let sent = try #require(mac.seen("approval.resolve").first)
        #expect(sent["id"] == "ask-1" && sent["revision"] == "r-1" && sent["decision"] == "allow-session")
        #expect(client.desk.ids.isEmpty)
    }

    @Test func allowingNeedsAPassedCheckForThisVeryRequest() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        let client = try await open(mac)
        defer { client.shutdown() }
        let approval = try await asked(mac, client)
        let other = try await asked(mac, client, TalkingMac.request("ask-2", revision: "r-2"))
        #expect(await client.hqAnswer(approval, .once, proof: nil) != .done)
        #expect(await client.hqAnswer(approval, .once, proof: try proof(other)) != .done)
        #expect(mac.seen("approval.resolve").isEmpty, "nothing left the phone")
        #expect(client.desk.ids == ["ask-1", "ask-2"])
    }

    @Test func sayingNoNeedsNoCheck() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        mac.on("approval.resolve") { p in .ok(["ok": true, "applied": true, "id": p["id"] ?? "", "decision": p["decision"] ?? ""]) }
        let client = try await open(mac)
        defer { client.shutdown() }
        #expect(await client.hqAnswer(try await asked(mac, client), .deny, proof: nil) == .done)
    }

    @Test func aNoAfterItWasAllowedSaysSo() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        mac.on("approval.resolve") { _ in
            .no("ALREADY_ANSWERED", "Already allowed.", details: ["code": "ALREADY_ANSWERED", "decision": "allow-once", "reason": "answered",
                                                                 "by": ["kind": "mac", "name": "Studio Mac"], "at": 1])
        }
        let client = try await open(mac)
        defer { client.shutdown() }
        guard case .closed(let closed) = await client.hqAnswer(try await asked(mac, client), .deny, proof: nil) else {
            Issue.record("it must say how it ended"); return
        }
        #expect(closed.allowed && closed.words == "Already allowed on Studio Mac.")
        #expect(client.desk.ids.isEmpty)
    }

    @Test(arguments: [("expired", "This request expired."), ("wrote", "You replied instead."),
                      ("stopped", "The reply was stopped, so this was not allowed.")])
    func everyOtherEndIsNoYes(reason: String, words: String) throws {
        let closed = try #require(HQMacClosed(["decision": "deny", "reason": .string(reason)], id: "ask-1"))
        #expect(!closed.allowed && closed.words == words)
    }

    @Test func aLostAnswerIsLookedUpAndNeverSentAgain() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        mac.on("approval.resolve") { _ in .lost }
        mac.on("hq.approval.status") { _ in .ok(["state": "closed", "decision": "allow-once", "reason": "answered", "by": ["kind": "phone", "name": "Demo iPhone"]]) }
        let client = try await open(mac)
        defer { client.shutdown() }
        let approval = try await asked(mac, client)
        let answered = await client.hqAnswer(approval, .once, proof: try proof(approval))
        #expect(mac.seen("approval.resolve").count == 1)
        // The look goes out on the next connection. Without one nobody claims that it worked.
        if !mac.seen("hq.approval.status").isEmpty { #expect(answered == .done) } else {
            #expect(answered == .failed("HQ could not check whether your answer arrived. Look on your Mac."))
        }
        _ = await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready }
        try? await Task.sleep(for: .milliseconds(500))
        #expect(mac.seen("approval.resolve").count == 1, "the person answers again, never the app")
    }

    @Test func anAnswerIsNotSentOverALaterConnection() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        let client = try await open(mac)
        defer { client.shutdown() }
        let approval = try await asked(mac, client)
        let proof = try await proof(approval)
        mac.on("exec.approval.list") { _ in .ok(["approvals": [TalkingMac.request()]]) }
        mac.away(true)
        try #require(await BotsTest.waitUntil(.seconds(10)) { client.connectionState != .ready })
        mac.away(false)
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready && client.desk.approval("ask-1")?.epoch != approval.epoch })
        #expect(await client.hqAnswer(approval, .once, proof: proof) != .done)
        #expect(mac.seen("approval.resolve").isEmpty)
    }

    @Test func afterAReconnectTheListIsComplete() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        let client = try await open(mac)
        defer { client.shutdown() }
        _ = try await asked(mac, client)
        _ = try await asked(mac, client, TalkingMac.request("ask-2", revision: "r-2"))
        mac.on("exec.approval.list") { _ in .ok(["approvals": [TalkingMac.request("ask-2", revision: "r-2")]]) }
        mac.away(true)
        try #require(await BotsTest.waitUntil(.seconds(10)) { client.connectionState != .ready })
        mac.away(false)
        #expect(await BotsTest.waitUntil(.seconds(20)) { client.desk.ids == ["ask-2"] })
        // Late news about the closed one does not bring it back.
        client.desk.open(try #require(HQMacApproval(TalkingMac.request(), epoch: 9)))
        #expect(client.desk.ids == ["ask-2"])
    }

    // MARK: Who may allow

    @Test func faceIDHoldsForFiveMinutesAndNotForConnectedApps() async throws {
        let asks = Locked(0), now = Locked(ContinuousClock.now), center = NotificationCenter()
        let unlock = HQMacUnlock(check: { _ in asks.mutate { $0 += 1 }; return .passed }, clock: { now.value }, center: center)
        let plain = try #require(HQMacApproval(TalkingMac.request(), epoch: 1))
        let app = try #require(HQMacApproval(TalkingMac.request("ask-2", ["always": true]), epoch: 1))
        _ = await unlock.prove(plain)
        _ = await unlock.prove(plain)
        #expect(asks.value == 1)
        _ = await unlock.prove(app)
        _ = await unlock.prove(app)
        #expect(asks.value == 3, "asked every time")
        _ = await unlock.prove(plain)
        #expect(asks.value == 4, "that check was for the app alone")
        now.mutate { $0 = $0 + .seconds(301) }
        _ = await unlock.prove(plain)
        #expect(asks.value == 5)
        // The phone locks.
        center.post(name: UIApplication.protectedDataWillBecomeUnavailableNotification, object: nil)
        try? await Task.sleep(for: .milliseconds(200))
        _ = await unlock.prove(plain)
        #expect(asks.value == 6)
    }

    @Test func withoutAPasscodeOrAMatchNothingIsAllowed() async throws {
        let approval = try #require(HQMacApproval(TalkingMac.request(), epoch: 1))
        for (check, says) in [(HQMacUnlock.Check.noPasscode, true), (.unavailable, true), (.refused, false)] {
            let unlock = HQMacUnlock(check: { _ in check }, center: NotificationCenter())
            switch await unlock.prove(approval) {
            case .allowed: Issue.record("\(check) must not allow")
            case .cannot(let words): #expect(says && !words.isEmpty)
            case .refused: #expect(!says)
            }
        }
    }

    // MARK: Nobody else can answer

    @Test func noOtherPartOfTheAppSeesARequest() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        let client = try await open(mac)
        defer { client.shutdown() }
        let seen = Locked<[GatewayEvent]>([])
        let events = client.events(where: { _ in true })
        let watch = Task { for await event in events { seen.mutate { $0.append(event) } } }
        defer { watch.cancel() }
        let center = ServerRequestCenter(client: client)
        defer { center.shutdown() }
        var waits: [NeedsInput?] = []
        center.onNeedsInput = { _, _, _, kind, _ in waits.append(kind) }
        _ = try await asked(mac, client)
        try #require(await BotsTest.waitUntil { !waits.isEmpty })
        #expect(waits == [.approval], "the row says that the chat waits")
        #expect(center.promptsForOwner("otto").approvals.isEmpty, "with nothing to answer")
        #expect(!seen.value.contains { $0.type == "approval.request" })
        let told = try #require(seen.value.first { $0.type == OpenClawGatewayClient.approvalsChanged })
        #expect(Set(told.payload.object?.keys.map { $0 } ?? []) == ["open", "title"], "no id, no revision, no choices")
        for method in ["approval.resolve", "exec.approval.resolve"] {
            await #expect(throws: (any Error).self) {
                try await client.openClawRequest(method, params: ["id": "ask-1", "revision": "r-1", "decision": "allow-once"], timeout: .seconds(2))
            }
        }
        #expect(mac.seen("approval.resolve").isEmpty && mac.seen("exec.approval.resolve").isEmpty)
    }

    @Test func openClawStaysReviewOnly() async throws {
        let mac = try await TalkingMac()
        defer { mac.stop() }
        let client = try await open(mac, hq: false)
        defer { client.shutdown() }
        let approval = try #require(HQMacApproval(TalkingMac.request(), epoch: 1))
        mac.event("exec.approval.requested", TalkingMac.request())
        try? await Task.sleep(for: .milliseconds(500))
        #expect(client.desk.ids.isEmpty)
        #expect(await client.hqAnswer(approval, .once, proof: try proof(approval)) != .done)
        #expect(await client.hqAnswer(approval, .deny, proof: nil) != .done)
        await #expect(throws: (any Error).self) { try await client.hqResolve(["id": "ask-1"], epoch: 1) { true } }
        #expect(mac.seen("approval.resolve").isEmpty)
        let page = OpenClawTranslation.pendingApprovalRow(from: TalkingMac.request(), defaultKind: "exec")
        #expect(page != nil, "its requests still show, to be read")
    }

    // MARK: The card

    private func window(_ card: HQMacApprovalCard, height: CGFloat = 700) -> UIWindow {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 375, height: height))
        let page = UIViewController()
        window.rootViewController = page
        window.isHidden = false
        card.translatesAutoresizingMaskIntoConstraints = false
        page.view.addSubview(card)
        NSLayoutConstraint.activate([card.leadingAnchor.constraint(equalTo: page.view.leadingAnchor, constant: 8),
                                     card.trailingAnchor.constraint(equalTo: page.view.trailingAnchor, constant: -8),
                                     card.bottomAnchor.constraint(equalTo: page.view.bottomAnchor, constant: -80)])
        page.view.layoutIfNeeded()
        return window
    }

    @Test func aShortRequestCanBeAnsweredAfterAMoment() async throws {
        let card = HQMacApprovalCard()
        card.update(HQMacApprovalShown(approval: try #require(HQMacApproval(TalkingMac.request(), epoch: 1)), bot: "otto"))
        let window = window(card)
        defer { window.isHidden = true; window.rootViewController = nil }
        #expect(!card.canTap(.answer(.once)), "not in the moment it appears")
        card.readToTheEnd()   // it scrolls only at the largest text sizes
        #expect(await BotsTest.waitUntil(.seconds(5)) { card.canTap(.answer(.once)) && card.canTap(.answer(.deny)) })
    }

    /// The width is known only from the second request on, and each must look the same.
    @Test func everyRequestHasTheSameButtons() throws {
        let card = HQMacApprovalCard()
        card.update(HQMacApprovalShown(approval: try #require(HQMacApproval(TalkingMac.request(), epoch: 1)), bot: "otto"))
        let window = window(card)
        defer { window.isHidden = true; window.rootViewController = nil }
        func frames() -> [CGRect] {
            window.layoutIfNeeded()
            return card.descendants(UIButton.self).map { $0.convert($0.bounds, to: card) }
        }
        let first = frames()
        #expect(first.count == 3)
        card.update(nil)
        card.update(HQMacApprovalShown(approval: try #require(HQMacApproval(TalkingMac.request("ask-2"), epoch: 1)), bot: "otto"))
        #expect(frames() == first)
    }

    @Test func aLongRequestIsReadToTheEndFirst() async throws {
        let long = (1...200).map { "echo line \($0)" }.joined(separator: "\n")
        let approval = try #require(HQMacApproval(TalkingMac.request("ask-long", ["command": .string(long)]), epoch: 1))
        let card = HQMacApprovalCard()
        var shown = HQMacApprovalShown(approval: approval, bot: "otto")
        card.update(shown)
        let window = window(card)
        defer { window.isHidden = true; window.rootViewController = nil }
        try? await Task.sleep(for: .milliseconds(900))
        #expect(!card.wasRead && !card.canTap(.answer(.once)) && !card.canTap(.answer(.deny)))
        #expect(card.frame.minY >= 0, "all of it stays on the screen")
        card.readToTheEnd()
        #expect(await BotsTest.waitUntil(.seconds(5)) { card.canTap(.answer(.once)) })
        // A new connection brings the same request: it was read already.
        shown.approval.epoch = 2
        card.update(shown)
        #expect(card.wasRead)
        shown.approval.revision = "r-2"
        card.update(shown)
        #expect(!card.wasRead, "a changed one is read again")
    }

    /// The Mac sends its sentences in English. What a person reads before a yes has to be in their language.
    @Test func whatTheMacSaysIsInTheTables() throws {
        for language in ["zh-Hans", "zh-Hant"] {
            let table = try #require(Bundle.main.path(forResource: language, ofType: "lproj").flatMap(Bundle.init(path:)))
            for sentence in ["Run a command", "Change a file that can run programs", "“Allow in This Chat” covers this exact command in this folder.",
                             "“Allow in This Chat” covers any later change to this file.", "“Allow in This Chat” covers every use of this tool.",
                             "This chat was deleted, so your message was not sent.", "This chat was started over, so your message was not sent."] {
                #expect(table.localizedString(forKey: sentence, value: "none", table: nil) != "none", "\(language): \(sentence)")
            }
        }
    }

    /// Run with `-testLanguage zh-Hans` to catch a sentence that is shown as it came.
    @Test func whatIsShownIsInThePersonsLanguage() throws {
        let card = HQMacApprovalCard()
        let approval = try #require(HQMacApproval(TalkingMac.request("ask-1", ["title": "Run a command"]), epoch: 1))
        card.update(HQMacApprovalShown(approval: approval, bot: "otto"))
        #expect(card.descendants(UILabel.self).contains { $0.text == hqText("Run a command") })
        let pill = ChatStatusPill()
        pill.set("Offline")
        #expect(pill.text == "Offline")
        #expect(pill.accessibilityLabel == hqText("Offline"))
        #expect(pill.descendants(UILabel.self).contains { $0.text == hqText("Offline") })
    }

    @Test func theCardOffersNoYesWhereThereIsNone() throws {
        let card = HQMacApprovalCard()
        card.update(HQMacApprovalShown(approval: try #require(HQMacApproval(TalkingMac.request("ask-1", ["always": true]), epoch: 1)), bot: "otto"))
        #expect(Set(card.titles) == ["Don’t Allow", "Allow"])
        let closed = try #require(HQMacClosed(["decision": "allow-once", "reason": "answered", "by": ["kind": "mac", "name": "Studio Mac"]], id: "ask-1"))
        card.update(HQMacApprovalShown(approval: try #require(HQMacApproval(TalkingMac.request(), epoch: 1)), bot: "otto", allowed: closed))
        #expect(Set(card.titles) == ["OK", "Stop"])
    }
} }

extension UIView {
    func descendants<T: UIView>(_ type: T.Type) -> [T] { subviews.flatMap { ($0 as? T).map { [$0] } ?? $0.descendants(type) } }
}
extension HQMacApprovalCard {
    func readToTheEnd() {
        guard let scroll = descendants(UIScrollView.self).first, scroll.contentSize.height > scroll.bounds.height else { return }
        scroll.contentOffset.y = scroll.contentSize.height - scroll.bounds.height
    }
    fileprivate var titles: [String] { descendants(UIButton.self).compactMap { $0.configuration?.title } }
}
