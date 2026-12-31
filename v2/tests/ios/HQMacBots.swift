import UIKit
import XCTest

extension PhoneDock {
    private struct MacState: Decodable {
        struct Phone: Decodable { let kind: String }
        struct Chat: Decodable { let key: String; let unread: Bool }
        let pid: Int32
        let number: String
        let phones: [Phone]
        let approvals, replies: Int
        let chats: [Chat]
    }

    /// Bots that run in HQ on a Mac: pair, chat, allow, lose the Mac, get it back and be removed. The Mac is
    /// scripts/hq-phone-dev.ts with its scripted model. Its folder is shared with this test: commands go into `do`.
    @MainActor
    func checkHQMacBots(_ app: XCUIApplication, shot: (String) -> Void) throws {
        let file = try XCTUnwrap(Bundle(for: PhoneDock.self).url(forResource: "hq-mac-folder", withExtension: "txt"))
        let folder = URL(fileURLWithPath: try String(contentsOf: file, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines))
        let phone = app.frame.width < 600
        let all = app.descendants(matching: .any)
        let composer = app.textViews["composer.text"].firstMatch
        let send = app.buttons["composer.send"].firstMatch
        let allow = app.buttons["chat.mac-approval.allow-once"].firstMatch
        let allowInChat = app.buttons["chat.mac-approval.allow-session"].firstMatch
        let deny = app.buttons["chat.mac-approval.deny"].firstMatch
        let approvalCard = all["chat.mac-approval"].firstMatch
        let otto = app.cells["bot-row-otto"].firstMatch
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

        func state() throws -> MacState {
            try JSONDecoder().decode(MacState.self, from: Data(contentsOf: folder.appendingPathComponent("state.json")))
        }
        func eventually(_ what: String, _ seconds: Double = 15, file: StaticString = #filePath, line: UInt = #line, _ check: () throws -> Bool) {
            let end = Date().addingTimeInterval(seconds)
            while Date() < end {
                if (try? check()) == true { return }
                RunLoop.current.run(until: Date().addingTimeInterval(0.2))
            }
            XCTFail(what, file: file, line: line)
        }
        func onMac(_ command: String) throws {
            let name = command.replacingOccurrences(of: " ", with: "+")
            let path = folder.appendingPathComponent("do/" + name)
            try Data().write(to: path)
            eventually("The Mac did not take “\(command)”.") { !FileManager.default.fileExists(atPath: path.path) }
        }
        func tap(_ item: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
            XCTAssertTrue(item.waitForExistence(timeout: 12), file: file, line: line)
            XCTAssertTrue(item.isHittable || item.wait(for: \.isHittable, toEqual: true, timeout: 8), file: file, line: line)
            item.tap()
        }
        func said(_ text: String) -> XCUIElement {
            all.matching(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)).firstMatch
        }
        func write(_ text: String, file: StaticString = #filePath, line: UInt = #line) {
            if composer.value(forKey: "hasKeyboardFocus") as? Bool != true {
                tap(composer, file: file, line: line)
                dismissKeyboardTutorial(app)
            }
            composer.typeText(text)
            tap(send, file: file, line: line)
        }
        func lowerKeyboard() {
            guard app.keyboards.firstMatch.exists else { return }
            let table = app.tables["chat.table"].firstMatch
            table.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.15))
                .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.97)))
            XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        }
        /// Allow is off until the whole request was on the screen.
        func ready(_ button: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
            XCTAssertTrue(button.waitForExistence(timeout: 15), file: file, line: line)
            XCTAssertTrue(button.isEnabled || button.wait(for: \.isEnabled, toEqual: true, timeout: 5), file: file, line: line)
        }
        /// The simulator's Face ID. It answers only while its sheet is up, so it is asked until the card has gone on.
        func face(_ name: String, until done: () -> Bool) {
            eventually("Face ID did not answer.", 20) {
                let permission = springboard.alerts.buttons["Allow"].exists ? springboard.alerts.buttons["Allow"] : springboard.alerts.buttons["OK"]
                if permission.exists { shot("Face ID permission"); permission.tap() }
                CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(),
                                                     CFNotificationName("com.apple.BiometricKit_Sim.pearl.\(name)" as CFString), nil, nil, true)
                RunLoop.current.run(until: Date().addingTimeInterval(0.8))
                return done()
            }
        }

        /// XCTest waits a minute for the system's Paste button to come to rest, and the number is up for a moment only.
        func atOnce(_ work: @escaping () -> Void) {
            let selector = NSSelectorFromString("_performWithInteractionOptions:block:")
            guard app.responds(to: selector), let method = app.method(for: selector) else { return work() }
            typealias Perform = @convention(c) (AnyObject, Selector, UInt32, @convention(block) () -> Void) -> Void
            unsafeBitCast(method, to: Perform.self)(app, selector, 3, work)
        }

        // Pair with the code HQ copies on the Mac.
        let start = app.buttons["onboarding.welcome.hq-mac"]
        XCTAssertTrue(start.waitForExistence(timeout: 10))
        tap(start)
        let paste = all["hq-mac.paste"].firstMatch
        XCTAssertTrue(paste.waitForExistence(timeout: 8))
        shot("Mac code")
        UIPasteboard.general.string = "hello"
        RunLoop.current.run(until: Date().addingTimeInterval(1))
        atOnce { paste.tap() }
        XCTAssertTrue(said("That isn’t the code from HQ on your Mac.").waitForExistence(timeout: 5))
        // A code works for minutes, and on a slow machine this test is built for longer than that.
        let codeFile = folder.appendingPathComponent("code.txt")
        let old = try String(contentsOf: codeFile, encoding: .utf8)
        try onMac("code")
        eventually("The Mac showed no new code.") { try String(contentsOf: codeFile, encoding: .utf8) != old }
        UIPasteboard.general.string = try String(contentsOf: codeFile, encoding: .utf8)
        RunLoop.current.run(until: Date().addingTimeInterval(1))
        atOnce { paste.tap() }
        let number = all["hq-mac.number"].firstMatch
        XCTAssertTrue(number.waitForExistence(timeout: 10))
        shot("Mac number")
        XCTAssertEqual(number.label.filter(\.isNumber), try state().number.filter(\.isNumber))
        XCTAssertTrue(otto.waitForExistence(timeout: 25))
        XCTAssertTrue(app.cells["bot-row-wren"].firstMatch.exists)
        XCTAssertTrue(said("Studio Mac").waitForExistence(timeout: 5))
        eventually("The Mac does not list this device.") { try state().phones.first?.kind == (phone ? "iPhone" : "iPad") }
        func lastWords(_ text: String) -> Bool {
            otto.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch.exists || otto.label.contains(text)
        }
        eventually("The Bot list does not show what was said last.") { lastWords("Good morning") }
        RunLoop.current.run(until: Date().addingTimeInterval(1))
        shot("Mac Bots")

        // The chat as the Mac has it, and one message more.
        tap(otto)
        let tip = app.buttons["memo.tip.close"]
        if tip.waitForExistence(timeout: 2) { tip.tap() }
        XCTAssertTrue(said("Otto said: You said: Good morning").waitForExistence(timeout: 12))
        write("Water the ferns")
        XCTAssertTrue(said("Otto said: You said: Water the ferns").waitForExistence(timeout: 12))
        shot("Mac chat")

        // Two messages while the Bot works: both go at once, and the Mac answers all three.
        write("slow please")
        XCTAssertTrue(said("word3").waitForExistence(timeout: 12))
        write("Then the lemons")
        write("And the roses")
        XCTAssertFalse(said("word40").exists, "The Bot was done before both messages were sent.")
        shot("Mac sent while working")
        XCTAssertFalse(said("Not sent").exists)
        XCTAssertTrue(said("And the roses").exists)
        eventually("The Bot did not finish.", 40) { !app.buttons["composer.stop"].exists }
        // What was written above the two messages has every word, from the first on.
        let above = said("word3 ")
        let written = [above.label, above.value as? String ?? ""].joined(separator: " ")
        let numbers = written.matches(of: /word(\d+)/).compactMap { Int($0.output.1) }
        XCTAssertGreaterThan(numbers.count, 3)
        XCTAssertEqual(numbers, Array(1...max(1, numbers.count)), "The reply lost words.")

        // Allow, with Face ID.
        write("run it")
        ready(allow)
        XCTAssertTrue(allowInChat.exists)
        XCTAssertTrue(said("ls -la notes").exists)
        XCTAssertFalse(app.buttons["Always Allow"].exists)
        shot("Mac asks first")
        tap(allow)
        face("match") { !allow.exists }
        XCTAssertTrue(said("I ran it. There are two notes.").waitForExistence(timeout: 12))
        shot("Mac allowed")
        for once in ["You said: And the roses", "Otto said: You said: Then the lemons"] {
            XCTAssertLessThanOrEqual(all.matching(NSPredicate(format: "label BEGINSWITH %@", once)).count, 1, "\(once) is in the chat twice.")
        }

        // Don’t Allow never asks for Face ID.
        write("run it again")
        ready(deny)
        tap(deny)
        XCTAssertTrue(deny.waitForNonExistence(timeout: 8))
        XCTAssertTrue(said("I did not run it").waitForExistence(timeout: 12))

        // Somebody at the Mac was first: the request goes here too.
        write("please run a third time")
        ready(allow)
        try onMac("allow")
        XCTAssertTrue(allow.waitForNonExistence(timeout: 8))
        eventually("The Mac still waits.") { try state().approvals == 0 }

        // A connected app asks every time, also within the five minutes, and has no answer that lasts.
        write("send the invitation")
        ready(allow)
        XCTAssertTrue(said("wren@example.com").exists)
        XCTAssertFalse(allowInChat.exists)
        XCTAssertEqual(approvalCard.staticTexts.matching(NSPredicate(format: "label CONTAINS 'wren@example.com'")).count, 1,
                       "The email stands on the card more than once.")
        XCTAssertFalse(all["chat.mac-approval.command"].firstMatch.exists)
        shot("Mac asks before sending")
        // The whole card, with the keyboard down. Its buttons keep their height.
        let tall = allow.frame.height
        lowerKeyboard()
        // The drag moved the chat too. Back at its end, nothing stands behind the card.
        let end = all["chat.jump"].firstMatch
        if end.waitForExistence(timeout: 2), end.isHittable { end.tap() }
        ready(allow)
        RunLoop.current.run(until: Date().addingTimeInterval(1))
        XCTAssertEqual(allow.frame.height, tall, accuracy: 1)
        XCTAssertLessThan(allow.frame.height, 70)
        let asked = all.matching(NSPredicate(format: "label BEGINSWITH 'You said: send the invitation'")).firstMatch
        if asked.exists { XCTAssertLessThanOrEqual(asked.frame.maxY, approvalCard.frame.minY + 1, "The card covers the last message.") }
        shot("Mac asks with the keyboard down")
        tap(allow)
        RunLoop.current.run(until: Date().addingTimeInterval(1.5))
        XCTAssertEqual(try state().approvals, 1, "Nothing may leave before Face ID.")
        face("match") { !allow.exists }
        XCTAssertTrue(said("The email is sent.").waitForExistence(timeout: 12))

        // The Mac goes away. What was read stays, and a message waits.
        let before = try state().replies
        try onMac("down")
        XCTAssertTrue(said("Can’t reach Studio Mac").waitForExistence(timeout: 30))
        XCTAssertTrue(said("The email is sent.").exists)
        write("Are you back")
        XCTAssertTrue(said("Waiting for your Mac").waitForExistence(timeout: 12))
        shot("Mac away")
        XCTAssertEqual(try state().replies, before)
        try onMac("up")
        let opened = Date()
        XCTAssertTrue(said("Otto said: You said: Are you back").waitForExistence(timeout: 45))
        print("Back after \(Int(Date().timeIntervalSince(opened))) s")
        XCTAssertTrue(said("Waiting for your Mac").waitForNonExistence(timeout: 5))
        eventually("The Mac did not answer.") { try state().replies > before }
        RunLoop.current.run(until: Date().addingTimeInterval(2))
        XCTAssertEqual(try state().replies, before + 1, "The message went more than once.")
        shot("Mac back")

        // The Mac goes silent without a goodbye: its process stands still. Once while nothing happens, once just before Send.
        let pid = try state().pid
        for (words, waits) in [("Quiet one", true), ("Quiet two", false)] {
            let known = try state().replies
            XCTAssertEqual(kill(pid, SIGSTOP), 0)
            defer { kill(pid, SIGCONT) }
            let stopped = Date()
            if !waits {
                write(words)
                RunLoop.current.run(until: Date().addingTimeInterval(3))
                shot("Mac silent just after Send")
            }
            XCTAssertTrue(said("Can’t reach Studio Mac").waitForExistence(timeout: 60), "Nobody was told that the Mac is silent.")
            print("Silence seen after \(Int(Date().timeIntervalSince(stopped))) s")
            if waits {
                shot("Mac silent")
                write(words)
            }
            XCTAssertTrue(said("Waiting for your Mac").waitForExistence(timeout: 12))
            XCTAssertFalse(said("Otto said: You said: " + words).exists)
            shot("Mac silent and a message waits")
            RunLoop.current.run(until: Date().addingTimeInterval(25))
            shot("Mac silent for longer")
            XCTAssertEqual(kill(pid, SIGCONT), 0)
            let on = Date()
            XCTAssertTrue(said("Otto said: You said: " + words).waitForExistence(timeout: 60))
            print("Back from silence after \(Int(Date().timeIntervalSince(on))) s")
            RunLoop.current.run(until: Date().addingTimeInterval(2))
            XCTAssertEqual(try state().replies, known + 1, "The message went more than once.")
            XCTAssertFalse(said("Can’t reach Studio Mac").exists)
        }

        // The Bot list shows what was said last.
        if !otto.exists || !otto.isHittable { tap(app.buttons["BackButton"].firstMatch) }
        XCTAssertTrue(otto.waitForExistence(timeout: 8))
        shot("Mac Bots with their last words")
        eventually("The Bot list does not show the last reply.") { lastWords("Quiet two") }

        // Unread and read, here and on the Mac.
        func openSessions() {
            let tab = phone ? app.buttons["tab-sessions"].firstMatch : app.buttons["Sessions"].firstMatch
            if !tab.waitForExistence(timeout: 3) || !tab.isHittable { tap(app.buttons["BackButton"].firstMatch) }
            tap(tab)
        }
        func gardenUnread() throws -> Bool { try XCTUnwrap(state().chats.first { $0.key == "agent:otto:hq-garden" }).unread }
        let garden = app.cells.matching(NSPredicate(format: "identifier BEGINSWITH 'session-row-' AND identifier ENDSWITH 'hq-garden'")).firstMatch
        func dotted() -> Bool { garden.debugDescription.contains("Unread") }
        func refresh() {
            let start = garden.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            start.press(forDuration: 0.05, thenDragTo: start.withOffset(CGVector(dx: 0, dy: app.frame.height * 0.45)))
            RunLoop.current.run(until: Date().addingTimeInterval(2.5))
        }
        func mark(_ title: String, picture: String? = nil) {
            garden.press(forDuration: 1)
            let choice = app.buttons[title].firstMatch
            XCTAssertTrue(choice.waitForExistence(timeout: 6))
            if let picture { shot(picture) }
            tap(choice)
        }
        openSessions()
        XCTAssertTrue(garden.waitForExistence(timeout: 10))
        XCTAssertFalse(dotted())
        mark("Mark Unread", picture: "Mac chat menu")
        eventually("The Mac did not hear that the chat is unread.") { try gardenUnread() }
        refresh()
        XCTAssertTrue(dotted(), garden.debugDescription)
        shot("Mac chat unread")
        mark("Mark Read")
        eventually("The Mac did not hear that the chat was read.") { try !gardenUnread() }
        refresh()
        XCTAssertFalse(dotted(), garden.debugDescription)
        XCTAssertFalse(try gardenUnread())
        // Marked on the Mac, and read by opening it here.
        try onMac("mark")
        eventually("The mark from the Mac does not show here.") { dotted() }
        tap(garden)
        XCTAssertTrue(said("You said: Tomatoes go beside the fence").waitForExistence(timeout: 12))
        eventually("Opening the chat did not mark it as read on the Mac.") { try !gardenUnread() }

        // Started over on the Mac while the Bot answers and one more message waits. Nothing of the old chat stays here,
        // and what the Bot never read says so and goes where the person wants it.
        let atReset = try state().replies
        write("slow please")
        XCTAssertTrue(said("word3").waitForExistence(timeout: 12))
        write("Then the plums")
        XCTAssertTrue(said("Then the plums").waitForExistence(timeout: 5))
        XCTAssertFalse(said("word40").exists, "The Bot was done before the second message was sent.")
        RunLoop.current.run(until: Date().addingTimeInterval(1))
        try onMac("over")
        let options = said("Not sent · Options")
        XCTAssertTrue(options.waitForExistence(timeout: 12))
        XCTAssertTrue(said("word3").waitForNonExistence(timeout: 5), "The old reply is still here.")
        XCTAssertFalse(said("Tomatoes go beside the fence").exists, "The old chat is still here.")
        XCTAssertEqual(all.matching(NSPredicate(format: "label BEGINSWITH 'You said: Then the plums'")).count, 1)
        XCTAssertEqual(try state().replies, atReset + 1, "The Bot read the message that waited.")
        lowerKeyboard()
        shot("Mac chat started over")
        let line = all["chat.delivery-check"].firstMatch
        line.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
        let toHere = app.buttons["Send in This Chat"].firstMatch
        XCTAssertTrue(toHere.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["Send in Main Chat"].firstMatch.exists)
        XCTAssertTrue(said("This chat was started over, so your message was not sent.").exists)
        shot("Mac chat started over options")
        tap(toHere)
        XCTAssertTrue(said("Otto said: You said: Then the plums").waitForExistence(timeout: 12))
        XCTAssertFalse(options.exists)
        XCTAssertEqual(try state().replies, atReset + 2)
        shot("Mac chat goes on after starting over")

        // Written while the Mac was away, in a chat that is deleted there meanwhile. It goes nowhere until the person says so.
        let counted = try state().replies
        try onMac("down")
        XCTAssertTrue(said("Can’t reach Studio Mac").waitForExistence(timeout: 30))
        write("Water the beans")
        XCTAssertTrue(said("Waiting for your Mac").waitForExistence(timeout: 12))
        try onMac("delete")
        try onMac("up")
        XCTAssertTrue(options.waitForExistence(timeout: 45))
        XCTAssertEqual(try state().replies, counted)
        XCTAssertFalse(try state().chats.contains { $0.key.hasSuffix("hq-garden") }, "The deleted chat came back.")
        lowerKeyboard()
        shot("Mac chat deleted")
        // The words end at the right edge of a row as wide as the chat.
        line.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.5)).tap()
        let toMain = app.buttons["Send in Main Chat"].firstMatch
        XCTAssertTrue(toMain.waitForExistence(timeout: 5))
        XCTAssertFalse(toHere.exists, "A deleted chat is offered.")
        XCTAssertTrue(app.buttons["Remove"].firstMatch.exists)
        shot("Mac chat deleted options")
        tap(toMain)
        eventually("The message did not reach the main chat.") { try state().replies == counted + 1 }
        XCTAssertFalse(try state().chats.contains { $0.key.hasSuffix("hq-garden") }, "The deleted chat came back.")
        shot("Mac sent to main chat")
        let bots = phone ? app.buttons["tab-bots"].firstMatch : app.buttons["Bots"].firstMatch
        if phone || !bots.isHittable { tap(app.buttons["BackButton"].firstMatch) }
        XCTAssertTrue(garden.waitForNonExistence(timeout: 10))
        shot("Mac Sessions")

        // Four large photos sent on the Mac. The newest three come as pictures, the first by its name.
        try onMac("photos")
        let photos = app.cells.matching(NSPredicate(format: "identifier BEGINSWITH 'session-row-' AND identifier ENDSWITH 'hq-photos'")).firstMatch
        XCTAssertTrue(photos.waitForExistence(timeout: 30))
        tap(photos)
        XCTAssertTrue(said("You said: Four photos of the garden").waitForExistence(timeout: 20))
        XCTAssertFalse(said("Couldn’t load this chat").exists)
        XCTAssertTrue(said("garden-1.jpg").waitForExistence(timeout: 5), app.tables["chat.table"].debugDescription)
        RunLoop.current.run(until: Date().addingTimeInterval(2))
        shot("Mac photos")
        if phone || !bots.isHittable { tap(app.buttons["BackButton"].firstMatch) }
        tap(bots)
        tap(otto)
        XCTAssertTrue(said("Otto said: You said: Water the beans").waitForExistence(timeout: 12))

        // What this device may do with a Bot that has full access changes on the Mac while its chat is open here.
        let locked = said("Use this Bot on your Mac")
        try onMac("access full")
        XCTAssertTrue(locked.waitForExistence(timeout: 6), "The chat still takes messages for a Bot with full access.")
        shot("Mac full access is off")
        try onMac("full on")
        XCTAssertTrue(locked.waitForNonExistence(timeout: 6), "The switch on the Mac does not count here.")
        write("Good evening")
        XCTAssertTrue(said("Otto said: You said: Good evening").waitForExistence(timeout: 12))
        shot("Mac full access is on")
        try onMac("full off")
        XCTAssertTrue(locked.waitForExistence(timeout: 6), "The switch on the Mac does not count here.")
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        shot("Mac full access is off again")
        // Its other chats offer only what the Mac still takes.
        openSessions()
        photos.press(forDuration: 1)
        XCTAssertTrue(app.buttons["Mark Unread"].firstMatch.waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["Archive"].firstMatch.exists)
        for refused in ["Rename…", "Start Over…", "Delete Chat"] { XCTAssertFalse(app.buttons[refused].exists, refused) }
        shot("Mac full access chat menu")
        tap(app.buttons["Mark Unread"].firstMatch)
        try onMac("access folder")
        tap(bots)
        // The tab may still hold the open chat.
        eventually("Neither the Bots nor the chat came up.") { otto.isHittable || composer.isHittable }
        if !composer.isHittable { tap(otto) }
        XCTAssertTrue(composer.waitForExistence(timeout: 8))
        XCTAssertTrue(locked.waitForNonExistence(timeout: 6))
        if !otto.exists || !otto.isHittable { tap(app.buttons["BackButton"].firstMatch) }

        // Removed on the Mac: nothing of it stays here.
        try onMac("remove")
        let gone = app.alerts.firstMatch
        XCTAssertTrue(gone.waitForExistence(timeout: 30))
        XCTAssertTrue(said("Studio Mac is no longer connected").exists)
        RunLoop.current.run(until: Date().addingTimeInterval(0.8))
        shot("Mac removed this phone")
        gone.buttons.firstMatch.tap()
        XCTAssertTrue(start.waitForExistence(timeout: 15))
        XCTAssertFalse(otto.exists)
    }
}
