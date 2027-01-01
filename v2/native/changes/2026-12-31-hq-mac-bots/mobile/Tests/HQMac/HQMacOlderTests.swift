// A Mac with the first HQ that let phones in. The app has learned a lot since; that Mac has not. Nothing it can't do is
// offered, nothing it would refuse is asked, and where a tap can still meet it the words say what to do.

import Foundation
import Testing
import UIKit
@testable import HermesHQNative

extension HQMacTests { @MainActor @Suite("An older HQ on your Mac", .serialized) struct Older {
    private static let side = "agent:otto:hq-1"

    /// The first version takes only these of a chat, and says so of any other.
    private func first(newer: Bool = false) async throws -> (TalkingMac, TalkingMac.Phone, Locked<[String]>) {
        let more = ["projects.list", "projects.create", "projects.update", "projects.delete", "sessions.branch", "hq.files.list", "hq.files.read", "hq.usage.get",
                    "chat.rewind", "cron.add", "cron.remove"]
        let mac = try await TalkingMac(features: newer ? ["session.look", "thinking"] : [], only: TalkingMac.firstVersion + (newer ? more : []))
        Projects.Kept().install(mac)
        mac.on("models.list") { _ in .ok(["models": []]) }
        mac.on("cron.list") { _ in .ok(["jobs": []]) }
        mac.on("cron.status") { _ in .ok(["enabled": true]) }
        mac.on("sessions.search") { _ in .ok(["results": []]) }
        mac.on("agent.identity.get") { _ in .ok(["agentId": "otto", "name": "otto"]) }
        mac.on("hq.phone.info") { _ in .ok(["macName": "Studio Mac"]) }
        let odd = Locked<[String]>([])
        if !newer {
            mac.on("sessions.patch") { params in
                let known: Set<String> = ["key", "label", "archived", "pinned", "model", "expectedSessionId", "expectedLifecycleRevision", "expectedUpdatedAt", "agentId"]
                let other = (params.object ?? [:]).keys.filter { !known.contains($0) }
                guard other.isEmpty else {
                    odd.mutate { $0 += other }
                    return .no("INVALID_REQUEST", "This setting can’t be changed on your phone.")
                }
                return .ok(["ok": true, "key": params["key"] ?? ""])
            }
        }
        let phone = try await TalkingMac.Phone(mac)
        return (mac, phone, odd)
    }

    private func names(_ nodes: [BotMenuNode]) -> [String] {
        nodes.flatMap { node -> [String] in
            switch node.kind {
            case .submenu(let more), .inline(let more), .tiles(let more), .palette(let more): (node.title.isEmpty ? [] : [node.title]) + names(more)
            default: [node.title]
            }
        }
    }
    private func names(_ elements: [UIMenuElement]) -> [String] {
        elements.flatMap { element -> [String] in
            guard let menu = element as? UIMenu else { return [element.title] }
            return (menu.title.isEmpty ? [] : [menu.title]) + names(menu.children)
        }
    }
    private func labels(_ view: UIView) -> [String] {
        ([view.accessibilityLabel, (view as? UILabel)?.text, (view as? UIButton)?.configuration?.title].compactMap { $0 }) + view.subviews.flatMap(labels)
    }

    private func tour(_ phone: TalkingMac.Phone) async throws -> [String] {
        var seen: [String] = []
        let sessions = phone.tabs.sessionsViewController, bots = phone.tabs.botsViewController
        phone.tabs.select(.sessions)
        try? await Task.sleep(for: .milliseconds(800))
        let store = try #require(phone.model.sessionStore), organizer = try #require(sessions.organizer)
        for pills in [store.view.pills, .projects] {
            store.setView { $0.pills = pills }
            try? await Task.sleep(for: .milliseconds(900))
            seen += labels(phone.window)
            HQMacDraw.save(phone.window, "older-sessions-\(pills)")
        }
        for session in store.sessions { seen += names(organizer.menuNodes(for: session)) }
        phone.tabs.select(.bots)
        try? await Task.sleep(for: .milliseconds(500))
        for bot in phone.model.bots { seen += names(try #require(bots.organizer).menuNodes(for: bot)) }
        seen += names(bots.organizer?.composeMenu() ?? [])
        seen += labels(phone.window)
        for main in [true, false] {
            if main { bots.open("otto") } else if let row = store.sessions.first(where: { $0.id == Self.side }) {
                phone.tabs.select(.sessions)
                sessions.openChat(row)
            }
            let stack = try #require(phone.tabs.selectedViewController as? UINavigationController)
            try #require(await BotsTest.waitUntil(.seconds(10)) { stack.topViewController is ChatViewController })
            let screen = try #require(stack.topViewController as? ChatViewController)
            try? await Task.sleep(for: .milliseconds(900))
            seen += names(screen.menus?.moreMenuElements() ?? []) + labels(screen.view)
            HQMacDraw.save(phone.window, "older-chat-\(main ? "main" : "side")")
            stack.popToRootViewController(animated: false)
        }
        phone.tabs.select(.more)
        try? await Task.sleep(for: .milliseconds(900))
        seen += labels(phone.window)
        return seen
    }

    private static let newerNames = ["New Project", "Move to Project", "Branch", "Files", "Usage", "Choose a Project", "Delete Project"]

    @Test func nothingItCannotDoIsOffered() async throws {
        let (mac, phone, odd) = try await first()
        defer { phone.close() }
        let seen = try await tour(phone)
        for name in Self.newerNames { #expect(!seen.contains { $0.hasPrefix(name) }, "\(name)") }
        #expect(seen.contains { $0.hasPrefix("Rename") } && seen.contains { $0.hasPrefix("Pin") }, "what it does know stays: \(seen)")
        #expect(mac.refused.isEmpty, "\(Set(mac.refused))")
        #expect(odd.value.isEmpty, "\(odd.value)")
    }

    @Test func aNewerMacOffersThemAll() async throws {
        let (mac, phone, _) = try await first(newer: true)
        defer { phone.close() }
        let seen = try await tour(phone)
        for name in ["Move to Project", "Branch", "Files", "Usage"] { #expect(seen.contains { $0.hasPrefix(name) }, "\(name): \(seen)") }
        #expect(mac.refused.isEmpty, "\(Set(mac.refused))")
    }

    /// Move to Project › New Project… only where it can be made.
    @Test(arguments: [true, false]) func aNewProjectIsOfferedWhereItCanBeMade(newer: Bool) async throws {
        let (_, phone, _) = try await first(newer: newer)
        defer { phone.close() }
        phone.tabs.select(.sessions)
        #expect(await BotsTest.waitUntil(.seconds(10)) { phone.tabs.sessionsViewController.organizer != nil })
        let organizer = try #require(phone.tabs.sessionsViewController.organizer)
        let row = try #require(phone.model.sessionStore?.sessions.first { $0.id == Self.side })
        let nodes = try #require(organizer.hqMoveNodes(for: row, [], .action("New Project…", "folder.badge.plus") {}))
        #expect(names(nodes).contains("New Project…") == newer)
        #expect(phone.model.sessionStore?.hqMakesProjects == newer)
    }

    /// A tap that was on its way when the list changed: words, no call.
    @Test func aTapThatStillMeetsItSaysToUpdate() async throws {
        let (mac, phone, _) = try await first()
        defer { phone.close() }
        phone.tabs.select(.sessions)
        #expect(await BotsTest.waitUntil(.seconds(10)) { phone.tabs.sessionsViewController.organizer != nil })
        let organizer = try #require(phone.tabs.sessionsViewController.organizer)
        for (work, title) in [({ organizer.newProject(profile: "otto") }, "Couldn’t Create Project"),
                              ({ organizer.renameProject(key: "/hq-projects/p-1", title: "House") }, "Couldn’t Rename Project"),
                              ({ organizer.hqDeleteProject(key: "/hq-projects/p-1", title: "House", from: phone.tabs) }, "Couldn’t Delete Project")] {
            work()
            #expect(await BotsTest.waitUntil(.seconds(5)) { phone.tabs.presentedViewController is UIAlertController }, "\(title)")
            let alert = try #require(phone.tabs.presentedViewController as? UIAlertController)
            #expect(alert.title == title && alert.message == "Update HQ on your Mac to use this.")
            await withCheckedContinuation { done in alert.dismiss(animated: false) { done.resume() } }
        }
        #expect(mac.refused.isEmpty)
        await #expect(throws: (any Error).self) { try await phone.model.sessionStore?.createProject(name: "House", folder: "", profile: "otto") }
    }

    @Test func whatItRefusesReadsAsAnUpdate() {
        func error(_ code: String, _ words: String) -> RPCError { RPCError(code: -1, message: words, data: nil, openClaw: OpenClawErrorMeta(code: code)) }
        for (code, words) in [("FORBIDDEN", "This isn’t available on your phone."), ("FORBIDDEN", "This isn't available on your phone."),
                              ("INVALID_REQUEST", "This setting can’t be changed on your phone.")] {
            #expect(HQMacOlder.words(for: error(code, words)) == "Update HQ on your Mac to use this.", "\(words)")
        }
        #expect(HQMacOlder.words(for: error("NOT_FOUND", "This chat is gone.")) == nil)
    }

    /// Read marks, pins, names and Done stay what they were on that Mac: it takes the old fields, and is asked for no other.
    @Test func changesToAChatAreOnesItKnows() async throws {
        let (mac, phone, odd) = try await first()
        defer { phone.close() }
        let store = try #require(phone.model.sessionStore)
        func row() throws -> SessionSummary { try #require(store.sessions.first { $0.id == Self.side }) }
        try await store.setPinned(try row(), true)
        _ = try await store.rename(try row(), to: "Garden")
        store.setUnread(try row(), true)
        store.setUnread(try row(), false)
        store.setColor(try row(), 3)
        try? await Task.sleep(for: .milliseconds(700))
        try await store.setArchived(try row(), true)
        #expect(mac.seen("sessions.patch").count >= 3)
        #expect(odd.value.isEmpty && mac.refused.isEmpty, "\(odd.value) \(mac.refused)")
    }
} }
