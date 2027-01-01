// The tab bar under an open chat, for an account that is the person's own Mac: over to the other tab and back, and a
// second tap on the tab that shows.

import Foundation
import Testing
import UIKit
@testable import HermesHQNative

extension HQMacTests { @MainActor @Suite("Tabs under a chat on your Mac", .serialized) struct Tabs {
    private static let side = "agent:otto:hq-1"

    private func start(only: [String]? = nil, size: CGSize? = nil) async throws -> TalkingMac.Phone {
        let mac = try await TalkingMac(extra: ["projects.list", "sessions.create", "sessions.patch"], only: only)
        Projects.Kept().install(mac)
        return try await TalkingMac.Phone(mac, size: size)
    }

    private func tap(_ tab: HQTab, _ phone: TalkingMac.Phone) async throws {
        _ = DesktopTabBar.select(try #require(phone.tabs.index(of: tab)), in: phone.tabs)
        try? await Task.sleep(for: .milliseconds(700))
    }

    private func chat(_ phone: TalkingMac.Phone) -> ChatViewController? {
        (phone.tabs.selectedViewController as? UINavigationController)?.topViewController as? ChatViewController
    }

    private func barIsThere(_ phone: TalkingMac.Phone, lit tab: HQTab, _ step: String) {
        let bar = phone.tabs.desktopTabBar
        if UIDevice.current.userInterfaceIdiom == .pad {
            // iPad keeps the system's tabs, which an open chat may cover.
            #expect(bar.superview == nil, "\(step): HQ's own bar never shows beside the system's")
        } else {
            #expect(bar.superview === phone.tabs.view && !bar.isHidden && bar.alpha == 1, "\(step): one bar, on screen")
            #expect(phone.tabs.isTabBarHidden, "\(step): the system's bar never shows beside it")
        }
        #expect(phone.tabs.shownTab == tab, "\(step)")
    }

    private func open(_ phone: TalkingMac.Phone, _ tab: HQTab, _ work: () -> Void) async throws -> ChatViewController {
        try await tap(tab, phone)
        work()
        try #require(await BotsTest.waitUntil(.seconds(10)) { chat(phone) != nil })
        let screen = try #require(chat(phone))
        try? await Task.sleep(for: .milliseconds(700))
        return screen
    }

    @Test(arguments: ["main", "side", "new"]) func aChatIsStillThereAfterTheOtherTab(_ kind: String) async throws {
        let phone = try await start()
        defer { phone.close() }
        let own: HQTab = kind == "main" ? .bots : .sessions, other: HQTab = kind == "main" ? .sessions : .bots
        let sessions = phone.tabs.sessionsViewController
        let screen = try await open(phone, own) {
            switch kind {
            case "main": phone.tabs.botsViewController.open("otto")
            case "side": if let row = phone.model.sessions.first(where: { $0.id == Self.side }) { sessions.openChat(row) }
            default: _ = sessions.openSessionDraft()
            }
        }
        barIsThere(phone, lit: own, "open")
        #expect((screen.session as? LiveChatSession)?.storedSessionId == (kind == "main" ? "agent:otto:main" : kind == "side" ? Self.side : nil))
        screen.composer.text = "Bring the ladder"
        _ = screen.composer.becomeFirstResponder()
        for round in 1...3 {
            try await tap(other, phone)
            barIsThere(phone, lit: other, "\(kind) \(round), away")
            #expect(chat(phone) == nil, "the other tab shows its own list")
            #expect(phone.window.firstResponderForTests == nil, "the keyboard goes with the chat")
            try await tap(own, phone)
            barIsThere(phone, lit: own, "\(kind) \(round), back")
            #expect(chat(phone) === screen, "the very chat, in one tap")
            #expect(screen.composer.text == "Bring the ladder")
            #expect(screen.view.window != nil && screen.navigationController?.isNavigationBarHidden == false)
        }
    }

    @Test(arguments: ["main", "side", "new"]) func theSameTabAgainGoesBackToItsList(_ kind: String) async throws {
        let phone = try await start()
        defer { phone.close() }
        let own: HQTab = kind == "main" ? .bots : .sessions
        let sessions = phone.tabs.sessionsViewController
        func go() {
            switch kind {
            case "main": phone.tabs.botsViewController.open("otto")
            case "side": if let row = phone.model.sessions.first(where: { $0.id == Self.side }) { sessions.openChat(row) }
            default: _ = sessions.openSessionDraft()
            }
        }
        let screen = try await open(phone, own, go)
        screen.composer.text = "Bring the ladder"
        try await tap(own, phone)
        #expect(chat(phone) == nil)
        barIsThere(phone, lit: own, "list")
        let again = try await open(phone, own == .bots ? .bots : .sessions, go)
        #expect(again !== screen)
        #expect(await BotsTest.waitUntil(.seconds(5)) { again.composer.text == "Bring the ladder" }, "\(kind): what was written waits: \(again.composer.text)")
    }

    /// Two panes: the lists change on the left, the chat on the right is the one the person is in.
    @Test(arguments: ["main", "side"]) func besideTheListTheChatStays(_ kind: String) async throws {
        let phone = try await start(size: CGSize(width: 1366, height: 1024))
        defer { phone.close() }
        let split = try #require(phone.tabs.split)
        #expect(split.isDouble)
        let own: HQTab = kind == "main" ? .bots : .sessions, other: HQTab = kind == "main" ? .sessions : .bots
        try await tap(own, phone)
        if kind == "main" { phone.tabs.botsViewController.open("otto") } else {
            phone.tabs.sessionsViewController.openChat(try #require(phone.model.sessions.first { $0.id == Self.side }))
        }
        try #require(await BotsTest.waitUntil(.seconds(10)) { ((phone.tabs.chatOnShow?.session as? LiveChatSession)?.storedSessionId).map { $0.hasPrefix("agent:otto") } == true })
        let screen = try #require(phone.tabs.chatOnShow)
        screen.composer.text = "Bring the ladder"
        for _ in 1...2 {
            for tab in [other, own] {
                try await tap(tab, phone)
                #expect(phone.tabs.shownTab == tab)
                #expect(phone.tabs.chatOnShow === screen, "the chat stays beside \(tab)")
                #expect(screen.composer.text == "Bring the ladder" && screen.view.window != nil)
            }
        }
    }
} }

private extension UIView {
    var firstResponderForTests: UIView? {
        isFirstResponder ? self : subviews.lazy.compactMap(\.firstResponderForTests).first
    }
}
