import UIKit
import XCTest

final class PhoneDock: XCTestCase {
    struct Fixture: Decodable {
        let url, username, password: String
    }

    /// A new simulator can put the system keyboard tutorial over the first search.
    @MainActor func dismissKeyboardTutorial(_ app: XCUIApplication) {
        let tutorial = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Speed up your typing by sliding'")).firstMatch
        if tutorial.waitForExistence(timeout: 1.5) { app.buttons["Continue"].firstMatch.tap() }
    }

    @MainActor func testNativeAccountChoiceAndPhoneDock() async throws {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "com.hqbot.mobile.preview")
        let setup = Bundle(for: PhoneDock.self).url(forResource: "setup", withExtension: "txt")
        let clawGateway = Bundle(for: PhoneDock.self).url(forResource: "claw-gateway", withExtension: "txt")
        let hqMac = Bundle(for: PhoneDock.self).url(forResource: "hq-mac", withExtension: "txt")
        let parity = Bundle(for: PhoneDock.self).url(forResource: "parity", withExtension: "txt")
        let sessionsOnly = Bundle(for: PhoneDock.self).url(forResource: "sessions", withExtension: "txt")
        let thinking = Bundle(for: PhoneDock.self).url(forResource: "thinking", withExtension: "txt")
        let faces = Bundle(for: PhoneDock.self).url(forResource: "faces", withExtension: "txt")
        let helpers = Bundle(for: PhoneDock.self).url(forResource: "helpers", withExtension: "txt")
        let questions = Bundle(for: PhoneDock.self).url(forResource: "questions", withExtension: "txt")
        let connectCard = Bundle(for: PhoneDock.self).url(forResource: "connect-card", withExtension: "txt")
        let nameChat = Bundle(for: PhoneDock.self).url(forResource: "name-chat", withExtension: "txt")
        let background = Bundle(for: PhoneDock.self).url(forResource: "background", withExtension: "txt")
        let inputs = Bundle(for: PhoneDock.self).url(forResource: "page-inputs", withExtension: "txt")
        let menus = Bundle(for: PhoneDock.self).url(forResource: "menus", withExtension: "txt")
        let memo = Bundle(for: PhoneDock.self).url(forResource: "memo", withExtension: "txt")
        let linkedBots = Bundle(for: PhoneDock.self).url(forResource: "linked-bots", withExtension: "txt")
        let gbrain = Bundle(for: PhoneDock.self).url(forResource: "gbrain", withExtension: "txt")
        let moreOnly = Bundle(for: PhoneDock.self).url(forResource: "more", withExtension: "txt")
        let guide = Bundle(for: PhoneDock.self).url(forResource: "guide", withExtension: "txt")
        let icons = Bundle(for: PhoneDock.self).url(forResource: "icons", withExtension: "txt")
        let tiles = Bundle(for: PhoneDock.self).url(forResource: "tiles", withExtension: "txt")
        let connections = Bundle(for: PhoneDock.self).url(forResource: "connections", withExtension: "txt")
        let themes = Bundle(for: PhoneDock.self).url(forResource: "themes", withExtension: "txt")
        let cards = Bundle(for: PhoneDock.self).url(forResource: "cards", withExtension: "txt")
        let appearanceControls = Bundle(for: PhoneDock.self).url(forResource: "controls", withExtension: "txt")
        let openClaw = Bundle(for: PhoneDock.self).url(forResource: "openclaw", withExtension: "txt") != nil
        let modes = [linkedBots, parity, menus, memo, thinking, faces, clawGateway, setup, cards, questions, connectCard, nameChat, gbrain,
                     themes, sessionsOnly, connections, tiles, icons, moreOnly, inputs, helpers, background, hqMac]
        let appearance = try modes.compactMap { $0 }.first.map {
            try String(contentsOf: $0, encoding: .utf8).trimmingCharacters(in: .whitespacesAndNewlines)
        }
        // An argument-domain value would mask changes made through Light or Dark.
        if appearanceControls == nil { app.launchArguments = ["-hqn.appearance", appearance ?? "light"] }
        else { app.launchArguments = ["-hqn.composerStyle", "classic"] }
        if Bundle(for: PhoneDock.self).url(forResource: "guide-a11y", withExtension: "txt") != nil ||
            Bundle(for: PhoneDock.self).url(forResource: "drawer-a11y", withExtension: "txt") != nil {
            app.launchArguments += ["-HQA11yContrast", "YES",
                                    "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryXXXL"]
        }
        // Every real sign-in walkthrough asserts the first-run choice and arrival.
        // Debug previews otherwise start on the address form and skip arrival.
        if linkedBots == nil {
            app.launchArguments += ["-HQDebugWelcome", "YES", "-HQFirstRunArrival", "YES"]
        }
        if openClaw {
            app.launchArguments += ["-HQDebugThemeSide", "openclaw"]
        }
        if Bundle(for: PhoneDock.self).url(forResource: "reduce-transparency", withExtension: "txt") != nil {
            app.launchArguments += ["-HQA11yReduceTransparency", "YES"]
        }
        // Its Mac runs beside the simulator, where real codes never point.
        if hqMac != nil { app.launchArguments += ["-HQDebugMacBeside", "YES"] }
        if connections != nil {
            let file = try XCTUnwrap(Bundle(for: PhoneDock.self).url(forResource: "composio", withExtension: "txt"))
            let url = try String(contentsOf: file, encoding: .utf8)
            XCTAssertEqual(URL(string: url)?.host, "127.0.0.1")
            app.launchEnvironment["HQN_COMPOSIO_BASE"] = url
        }
        if linkedBots != nil {
            app.launchArguments += ["-HQDemoAllGateways", "-HQDemoLinkedBots", "-HQDebugAppearance", appearance ?? "light"]
            if Bundle(for: PhoneDock.self).url(forResource: "linked-stress", withExtension: "txt") != nil {
                app.launchArguments.append("-HQDemoLinkedStress")
                app.launchArguments += ["-HQDebugMemoFixture", "granted", "-HQDebugMemoProbe", "YES",
                                        "-HQDebugMicButtonMode", "dictate", "-HQDebugNoDrag", "YES"]
                if Bundle(for: PhoneDock.self).url(forResource: "linked-a11y", withExtension: "txt") != nil {
                    app.launchArguments += ["-HQA11yAudit", "YES", "-HQA11yReduceMotion", "YES",
                                            "-HQA11yReduceTransparency", "YES", "-HQA11yContrast", "YES",
                                            "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryXXXL"]
                }
            }
        }
        app.launch()
        defer { app.terminate() }

        func shot(_ name: String) {
            let capture = XCTAttachment(screenshot: app.screenshot())
            capture.name = name
            capture.lifetime = .keepAlways
            add(capture)
        }

        if linkedBots != nil {
            try checkLinkedBots(app, shot: shot)
            return
        }
        let dock = app.descendants(matching: .any)["hq-phone-dock"]
        let address = app.buttons["onboarding.welcome.address"]
        XCTAssertTrue(address.waitForExistence(timeout: 20), "Missing first-run gateway choice")
        shot("Native first run")
        if guide != nil { checkWelcomeGuide(app, shot: shot) }
        if hqMac != nil {
            try checkHQMacBots(app, shot: shot)
            return
        }
        if clawGateway != nil {
            try checkOpenClawGateway(app, shot: shot)
            return
        }
        if setup != nil { checkSetupGuide(app, shot: shot) }
        address.tap()
        let input = app.textFields["sign-in-address"]
        XCTAssertTrue(input.waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["Hermes"].exists)
        XCTAssertTrue(app.buttons["OpenClaw"].exists)
        XCTAssertFalse(dock.exists)
        shot("Native sign in")

        let file = try XCTUnwrap(Bundle(for: PhoneDock.self).url(forResource: "fixture", withExtension: "json"))
        let local = try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: file))
        XCTAssertEqual(URL(string: local.url)?.host, "127.0.0.1")
        input.tap()
        input.typeText(local.url)
        let username = app.textFields["sign-in-username"]
        XCTAssertTrue(username.waitForExistence(timeout: 10))
        username.tap()
        username.typeText(local.username)
        let password = app.secureTextFields["sign-in-password"]
        XCTAssertTrue(password.waitForExistence(timeout: 10))
        if setup != nil { checkSetupRecovery(app, local: local) }
        // On the phone the keyboard can move the field during XCTest's automatic scroll.
        if (parity != nil || nameChat != nil || gbrain != nil || menus != nil || memo != nil || moreOnly != nil || faces != nil || questions != nil || connectCard != nil) && app.frame.width < 600 {
            username.typeText("\n") // Next
        } else {
            password.tap()
        }
        password.typeText(local.password)
        let signIn = app.buttons["sign-in-password-button"]
        for _ in 0..<4 where !signIn.isHittable { app.swipeUp(velocity: .slow) }
        signIn.tap()

        let hello = app.buttons["onboarding.here.hello"]
        XCTAssertTrue(hello.waitForExistence(timeout: 18))
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let skip = springboard.buttons["Not Now"]
        if skip.waitForExistence(timeout: 2) { skip.tap() }
        if app.buttons["Not Now"].exists { app.buttons["Not Now"].tap() }
        XCTAssertTrue(hello.wait(for: \.isEnabled, toEqual: true, timeout: 15))
        if setup != nil {
            XCTAssertEqual(hello.label, "Open chat")
            XCTAssertTrue(app.staticTexts["onboarding.here"].waitForExistence(timeout: 10))
            XCTAssertTrue(app.staticTexts["Signed in"].exists)
            shot("Setup complete")
        }
        hello.tap()
        let composer = app.textViews["composer.text"]
        XCTAssertTrue(composer.waitForExistence(timeout: 20))
        if guide != nil {
            checkUpgradeGuide(app, composer: composer, shot: shot)
            return
        }
        if parity != nil {
            checkGatewayParity(app, shot: shot)
            return
        }
        if nameChat != nil {
            checkNameChat(app, composer: composer, shot: shot)
            return
        }
        if faces != nil {
            let tip = app.buttons["memo.tip.close"]
            if tip.waitForExistence(timeout: 2) { tip.tap() }
            checkFaceEditor(app: app, shot: shot)
            return
        }
        if gbrain != nil {
            checkGBrain(app, composer: composer, shot: shot)
            return
        }
        if menus != nil {
            checkChatMenus(app, composer: composer, shot: shot)
            return
        }
        if memo != nil {
            checkSentVoiceMemo(app, shot: shot)
            return
        }
        if setup != nil {
            XCTAssertFalse(address.exists)
            XCTAssertFalse(input.exists)
            checkStarterDraft(app, composer: composer, shot: shot)
            return
        }

        if thinking != nil {
            let tip = app.buttons["memo.tip.close"]
            if tip.waitForExistence(timeout: 2) { tip.tap() }
            composer.tap()
            composer.typeText("Check the timeline")
            let center = composer.coordinate(withNormalizedOffset: CGVector(dx: 0.82, dy: 0.5))
            center.press(forDuration: 0.04, thenDragTo: center.withOffset(CGVector(dx: 0, dy: -80)),
                         withVelocity: .fast, thenHoldForDuration: 0)
            let bar = app.descendants(matching: .any)["quick.thinking.bar"]
            XCTAssertTrue(bar.waitForExistence(timeout: 5))
            XCTAssertLessThan(bar.frame.maxY, composer.frame.minY)
            let plan = app.descendants(matching: .any)["quick.thinking.plan"]
            let context = app.descendants(matching: .any)["quick.thinking.context"]
            XCTAssertTrue(plan.waitForExistence(timeout: 8))
            XCTAssertTrue(context.waitForExistence(timeout: 8))
            XCTAssertTrue((plan.value as? String)?.contains("72% left") == true)
            XCTAssertTrue((context.value as? String)?.contains("19% used") == true)
            XCTAssertEqual(composer.value as? String, "Check the timeline")
            shot("Quick thinking")
            app.buttons["quick.thinking.more"].tap()
            XCTAssertTrue(app.buttons["Model & controls"].waitForExistence(timeout: 5))
            shot("Thinking options")
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.2)).tap()
            app.buttons["quick.thinking.model"].tap()
            let search = app.searchFields.firstMatch
            XCTAssertTrue(search.waitForExistence(timeout: 8))
            let filters = app.segmentedControls["models.collection"]
            XCTAssertTrue(filters.waitForExistence(timeout: 5))
            shot("Model browser")
            search.tap()
            search.typeText("anthropic sonnet")
            let star = app.buttons["models.star.anthropic::claude-sonnet-5"]
            XCTAssertTrue(star.waitForExistence(timeout: 5))
            XCTAssertFalse(app.buttons["models.star.openai::gpt-5.5"].exists)
            star.tap()
            filters.buttons["Favorites"].tap()
            XCTAssertTrue(star.waitForExistence(timeout: 5))
            shot("Model search")
            filters.buttons["Recent"].tap()
            XCTAssertFalse(star.exists)
            filters.buttons["All"].tap()
            XCTAssertTrue(star.waitForExistence(timeout: 5))
            star.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
                .withOffset(CGVector(dx: -100, dy: 0)).tap()
            let confirm = app.alerts.buttons["Change Model"]
            XCTAssertTrue(confirm.waitForExistence(timeout: 8))
            confirm.tap()
            XCTAssertTrue(composer.waitForExistence(timeout: 5))
            XCTAssertEqual(composer.value as? String, "Check the timeline")
            return
        }
        if appearanceControls != nil {
            checkAppearanceControls(app, shot: shot)
            return
        }
        if connectCard != nil {
            checkConnectionCard(app, composer: composer, shot: shot)
            return
        }
        if questions != nil {
            checkQuestionDismissal(app, composer: composer, shot: shot)
            return
        }
        if cards != nil {
            try checkSoftCards(app, dark: appearance == "dark", shot: shot)
            return
        }
        if themes != nil {
            try checkNativeThemes(app, dark: appearance == "dark", openClaw: openClaw, shot: shot)
            return
        }
        if background != nil {
            checkBackgroundTask(app, composer: composer, shot: shot)
            return
        }

        if sessionsOnly != nil {
            if Bundle(for: PhoneDock.self).url(forResource: "drawer", withExtension: "txt") != nil {
                checkBotDrawer(app, allBots: true, shot: shot)
                return
            }
            if Bundle(for: PhoneDock.self).url(forResource: "bot-chats", withExtension: "txt") != nil {
                checkBotChatsInSessions(app, shot: shot)
                return
            }
            checkBotDrawer(app, shot: shot)
            if app.frame.width >= 600, app.buttons["BackButton"].firstMatch.isHittable {
                app.buttons["BackButton"].firstMatch.tap()
            } else {
                let bots = app.frame.width < 600 ? app.buttons["tab-bots"] : app.buttons["Bots"].firstMatch
                bots.tap()
            }
            checkBotRowSwipe(app, shot: shot)
            let tab = app.frame.width < 600 ? app.buttons["tab-sessions"] : app.buttons["Sessions"].firstMatch
            XCTAssertTrue(tab.wait(for: \.isHittable, toEqual: true, timeout: 8))
            tab.tap()
            checkSessionList(app, appearance: appearance ?? "light", shot: shot)
            checkSessionDraftSearch(app, shot: shot)
            // Inspect the loopback gateway as well as the UI, including hidden turns.
            struct State: Decodable {
                struct Write: Decodable { let method: String }
                let writes: [Write]
                let prompts: [[String: String]]
            }
            let endpoint = try XCTUnwrap(URL(string: local.url + "/__settings/state"))
            let (data, _) = try await URLSession.shared.data(from: endpoint)
            let state = try JSONDecoder().decode(State.self, from: data)
            XCTAssertFalse(state.writes.contains { $0.method == "session.create" })
            XCTAssertTrue(state.prompts.isEmpty)
            return
        }

        if connections != nil {
            checkConnections(app, shot: shot)
            return
        }
        if tiles != nil {
            checkDashboards(app, appearance: appearance ?? "light", shot: shot)
            return
        }
        if icons != nil {
            checkAppIcons(app, shot: shot)
            return
        }
        if moreOnly != nil {
            checkMore(app, appearance: appearance ?? "light", shot: shot)
            return
        }

        if inputs != nil {
            checkPageInputs(app, shot: shot)
            return
        }

        let bots = app.buttons["tab-bots"]
        let sessions = app.buttons["tab-sessions"]
        let jobs = app.buttons["tab-jobs"]
        let more = app.buttons["tab-more"]
        let ivy = app.cells["bot-row-ivy"]
        let gear = app.buttons["more.settings"]

        let initialDock = dock.frame
        func selected(_ tab: XCUIElement) {
            XCTAssertTrue(tab.waitForExistence(timeout: 5))
            XCTAssertTrue(tab.wait(for: \.isSelected, toEqual: true, timeout: 4))
            XCTAssertTrue(tab.isHittable)
            let frame = dock.frame
            XCTAssertEqual(frame.minY, initialDock.minY, accuracy: 1)
            XCTAssertEqual(frame.maxY, app.frame.maxY, accuracy: 1)
            XCTAssertEqual(tab.frame.midY, frame.minY + 28, accuracy: 1)
            let homeIndicator = app.frame.height > 736
            XCTAssertEqual(frame.height, homeIndicator ? 74 : 56, accuracy: 1)
            XCTAssertEqual(app.frame.maxY - tab.frame.midY, homeIndicator ? 46 : 28, accuracy: 1)
        }

        func checkDock(extra: XCUIElement? = nil) {
            XCTAssertTrue(dock.waitForExistence(timeout: 5))
            let buttons = [bots, sessions, jobs] + (extra.map { [$0] } ?? []) + [more]
            let step = min(85, app.frame.width * 0.84 / CGFloat(buttons.count))
            for (index, button) in buttons.enumerated() {
                XCTAssertTrue(button.isHittable)
                XCTAssertFalse(button.label.isEmpty)
                let offset = CGFloat(index) - CGFloat(buttons.count - 1) / 2
                XCTAssertEqual(button.frame.midX, app.frame.midX + offset * step, accuracy: 1)
                XCTAssertEqual(button.frame.midY, initialDock.minY + 28, accuracy: 1)
                XCTAssertEqual(button.frame.width, step, accuracy: 1)
                XCTAssertEqual(button.frame.height, 48, accuracy: 1)
            }
        }

        func checkPinHold() {
            let unpin = app.buttons["dock.unpin"]
            jobs.press(forDuration: 0.85)
            XCTAssertTrue(unpin.waitForExistence(timeout: 5))
            XCTAssertEqual(unpin.label, "Unpin from tab bar")
            XCTAssertLessThan(unpin.frame.maxY, jobs.frame.minY)
            XCTAssertFalse(app.buttons["Move Left"].exists)
            shot("Held tab")
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.4)).tap()
            XCTAssertTrue(unpin.waitForNonExistence(timeout: 4))
            selected(bots)

            // Reorder across two slots and restore the original order. The
            // current page follows its icon, even when the neighbor moves it.
            let first = bots.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            let last = jobs.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            last.press(forDuration: 0.75, thenDragTo: first, withVelocity: 230, thenHoldForDuration: 0.18)
            selected(bots)
            XCTAssertLessThan(jobs.frame.midX, bots.frame.midX)
            XCTAssertLessThan(bots.frame.midX, sessions.frame.midX)
            XCTAssertFalse(unpin.exists)
            shot("Reordered tabs")
            jobs.press(forDuration: 0.75, thenDragTo: sessions, withVelocity: 230, thenHoldForDuration: 0.18)
            selected(bots)
            checkDock()
        }

        func tabBitmap(_ tab: XCUIElement) throws -> (width: Int, height: Int, pixels: [UInt8]) {
            let image = try XCTUnwrap(tab.screenshot().image.cgImage)
            let width = image.width
            let bitmap = try XCTUnwrap(CGContext(data: nil, width: width, height: image.height,
                bitsPerComponent: 8, bytesPerRow: width * 4, space: CGColorSpaceCreateDeviceRGB(),
                bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue))
            bitmap.draw(image, in: CGRect(x: 0, y: 0, width: width, height: image.height))
            let data = try XCTUnwrap(bitmap.data).assumingMemoryBound(to: UInt8.self)
            return (width, image.height, Array(UnsafeBufferPointer(start: data, count: bitmap.bytesPerRow * image.height)))
        }

        // Sample both ends of the capsule, outside the icon. The settled fill
        // should be uniform through the rim and distinct from the page.
        func checkFlatSelection(_ tab: XCUIElement) throws {
            let (width, height, pixels) = try tabBitmap(tab)
            let scale = height / 48
            func red(_ y: Int) -> Int {
                Int(pixels[(y * width + width / 2) * 4])
            }
            let band = (5 * scale)..<(10 * scale)
            let samples = band.flatMap { [red($0), red(height - 1 - $0)] }
            XCTAssertLessThanOrEqual(try XCTUnwrap(samples.max()) - XCTUnwrap(samples.min()), 3)
            XCTAssertGreaterThan(abs(red(2 * scale) - red(8 * scale)), 10)
        }

        // Sessions and Jobs use 24 pt HQ artwork in both states. The dot sits 10 pt from center.
        func checkDot(_ tab: XCUIElement) throws {
            let frame = tab.frame
            let (width, height, pixels) = try tabBitmap(tab)
            let blue = (0..<(width * height)).filter { i in
                Int(pixels[i * 4 + 2]) - Int(pixels[i * 4]) > 100
            }
            let columns = blue.map { $0 % width }
            let left = try XCTUnwrap(columns.min())
            let right = try XCTUnwrap(columns.max())
            let top = try XCTUnwrap(blue.first) / width
            let bottom = try XCTUnwrap(blue.last) / width
            let scale = CGFloat(width) / frame.width
            XCTAssertEqual(CGFloat(left + right + 1 - width) / (2 * scale), 10, accuracy: 1)
            XCTAssertEqual(CGFloat(height - top - bottom - 1) / (2 * scale), 8, accuracy: 1)
            XCTAssertEqual(CGFloat(right - left + 1) / scale, 8, accuracy: 1)
        }

        func checkBotsHeader(_ appearance: String) throws {
            let search = app.buttons["bots.search"]
            let actions = app.buttons["bots.actions"]
            XCTAssertTrue(search.isHittable)
            XCTAssertTrue(actions.isHittable)
            XCTAssertEqual(actions.label, "Bot actions")
            XCTAssertLessThan(search.frame.midX, actions.frame.midX)
            for id in ["bots.all-chats", "bots.filter", "bots.compose"] {
                XCTAssertFalse(app.navigationBars.buttons[id].exists, "Unexpected toolbar button \(id)")
            }
            shot(appearance + " bots")

            if appearance == "Light" {
                // Search stays one tap away. Cancelling must restore the full roster.
                let research = app.cells["bot-row-research"]
                XCTAssertTrue(research.exists)
                search.tap()
                dismissKeyboardTutorial(app)
                let field = app.descendants(matching: .any)["bots.search.field"].firstMatch
                XCTAssertTrue(field.waitForExistence(timeout: 4))
                field.typeText("ivy")
                XCTAssertTrue(research.waitForNonExistence(timeout: 4))
                XCTAssertTrue(ivy.exists)
                XCTAssertLessThanOrEqual(field.frame.maxY, app.keyboards.firstMatch.frame.minY)
                shot("Bots search")
                app.buttons["bots.search.cancel"].tap()
                XCTAssertTrue(research.waitForExistence(timeout: 4))
                XCTAssertTrue(actions.wait(for: \.isHittable, toEqual: true, timeout: 4))
            }

            actions.tap()
            let allChats = app.buttons["All Chats"].firstMatch
            let filter = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Filter and Sort'")).firstMatch
            XCTAssertTrue(allChats.waitForExistence(timeout: 4))
            XCTAssertTrue(filter.exists)
            for title in ["New Bot", "New Group Chat", "New Section…"] {
                XCTAssertTrue(app.buttons[title].firstMatch.exists, "Missing \(title)")
            }
            shot(appearance + " bot actions")

            if appearance == "Light" {
                filter.tap()
                let activity = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Activity'")).firstMatch
                XCTAssertTrue(activity.waitForExistence(timeout: 4))
                XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Sort By'")).firstMatch.exists)
                shot("Bot filters")
                activity.tap()
                let recent = app.buttons["Recently Active"].firstMatch
                XCTAssertTrue(recent.waitForExistence(timeout: 4))
                recent.tap()
                let token = app.buttons["page.filter-token"]
                XCTAssertTrue(token.waitForExistence(timeout: 4))
                XCTAssertTrue(token.label.contains("Recently Active"))
                token.tap()
                XCTAssertTrue(token.waitForNonExistence(timeout: 4))
            } else {
                // All Chats uses the gateway drawer and leaves the underlying Bots tab selected.
                allChats.tap()
                let close = app.buttons["bot-chats-drawer.close"]
                XCTAssertTrue(close.waitForExistence(timeout: 5))
                shot("All chats")
                close.tap()
                XCTAssertTrue(close.waitForNonExistence(timeout: 4))
            }
            selected(bots)
            XCTAssertTrue(ivy.waitForExistence(timeout: 5))
        }

        func checkSessions(_ appearance: String) {
            let views = app.segmentedControls["sessions.views"].firstMatch
            let chats = views.buttons["Chats"]
            let projects = views.buttons["Projects"]
            let field = app.descendants(matching: .any)["sessions.search.field"].firstMatch
            let filters = app.buttons["sessions.filter"].firstMatch
            let finish = app.cells["session-row-finish"]
            let flight = app.cells["session-row-flights"]
            let studio = app.descendants(matching: .any).matching(
                NSPredicate(format: "identifier == 'sessions.header' AND label CONTAINS 'Studio renovation'")).firstMatch

            XCTAssertTrue(views.waitForExistence(timeout: 8))
            XCTAssertTrue(chats.isSelected)
            XCTAssertTrue(projects.isHittable)
            XCTAssertTrue(finish.waitForExistence(timeout: 8))
            checkSessionList(app, appearance: appearance, shot: shot)
            XCTAssertTrue(field.isHittable)
            XCTAssertTrue(filters.isHittable)
            XCTAssertGreaterThan(field.frame.minY, views.frame.maxY)
            XCTAssertLessThanOrEqual(filters.frame.maxY, dock.frame.minY)
            XCTAssertTrue(app.buttons["sessions.compose"].isHittable)
            XCTAssertFalse(app.navigationBars.buttons["sessions.filter"].exists)
            projects.tap()
            XCTAssertTrue(studio.waitForExistence(timeout: 6))
            XCTAssertTrue(projects.isSelected)
            XCTAssertFalse(finish.exists)
            if appearance == "Light" {
                field.tap()
                XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
                field.typeText("Finish samples")
                XCTAssertTrue(finish.waitForExistence(timeout: 6))
                XCTAssertLessThanOrEqual(field.frame.maxY, app.keyboards.firstMatch.frame.minY)
                shot("Search projects")
                chats.tap()
                XCTAssertTrue(chats.isSelected)
                XCTAssertEqual(field.value as? String, "Finish samples")
                XCTAssertFalse(flight.exists)
                projects.tap()
                XCTAssertTrue(finish.waitForExistence(timeout: 5))
                field.tap()
                field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: "Finish samples".count))
                XCTAssertTrue(finish.waitForNonExistence(timeout: 6))
                app.buttons["sessions.search.cancel"].tap()
                XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 4))
            }
            chats.tap()
            XCTAssertTrue(finish.waitForExistence(timeout: 5))
            selected(sessions)
            if appearance == "Light" {
                // The filter's Bot submenu shares a prefix with the Bots dock button.
                filters.tap()
                let botsMenu = app.buttons.matching(NSPredicate(
                    format: "identifier == 'sessions.filter.bot' OR label == 'Bot'")).firstMatch
                XCTAssertTrue(botsMenu.waitForExistence(timeout: 5))
                shot("Session filters")
                botsMenu.tap()
                let choice = app.buttons["Ivy"].firstMatch
                XCTAssertTrue(choice.waitForExistence(timeout: 4))
                choice.tap()
                let filterToken = app.buttons["sessions.filter-strip"]
                XCTAssertTrue(filterToken.waitForExistence(timeout: 5))
                XCTAssertTrue(finish.exists)
                XCTAssertFalse(flight.exists)
                projects.tap()
                XCTAssertTrue(filterToken.waitForExistence(timeout: 4))
                shot("Bot-filtered projects")
                chats.tap()
                filterToken.tap()
                XCTAssertTrue(flight.waitForExistence(timeout: 4))
            }
        }

        func checkBotInfo() {
            ivy.press(forDuration: 1)
            let info = app.buttons["Bot Info"].firstMatch
            XCTAssertTrue(info.waitForExistence(timeout: 5))
            XCTAssertTrue(app.buttons["Change Face"].firstMatch.exists)
            shot("Bot menu")
            info.tap()
            let tabs = app.descendants(matching: .any)["bot-info.tab"].firstMatch
            XCTAssertTrue(tabs.waitForExistence(timeout: 6))
            shot("Bot Info")
            let brain = tabs.buttons["Brain"].firstMatch
            if brain.exists { brain.tap() }
            else { tabs.tap(); app.buttons["Brain"].firstMatch.tap() }
            XCTAssertTrue(app.buttons["bot-info.default-model"].waitForExistence(timeout: 5))
            shot("Brain")
            app.buttons["bot-info.close"].tap()
            XCTAssertTrue(ivy.wait(for: \.isHittable, toEqual: true, timeout: 5))
        }

        func chat(_ appearance: String) {
            ivy.tap()
            XCTAssertTrue(composer.waitForExistence(timeout: 8))
            let tip = app.buttons["memo.tip.close"]
            if tip.waitForExistence(timeout: 1.5) { tip.tap() }
            selected(bots)
            XCTAssertTrue(composer.wait(for: \.isHittable, toEqual: true, timeout: 4))
            XCTAssertEqual(composer.frame.height, 50, accuracy: 1)
            XCTAssertLessThanOrEqual(composer.frame.maxY, dock.frame.minY)
            XCTAssertFalse(app.keyboards.firstMatch.exists)
            let reply = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'finish samples'")).firstMatch
            XCTAssertTrue(reply.waitForExistence(timeout: 5))
            shot(appearance + " chat")
            if appearance == "Light" {
                XCTAssertFalse(app.navigationBars.buttons["chat.inspector"].exists)
                app.buttons["chat.more"].tap()
                shot("Chat actions")
                let inspector = app.buttons["Inspector"].firstMatch
                XCTAssertTrue(inspector.waitForExistence(timeout: 4))
                inspector.tap()
                let library = app.buttons["Library"].firstMatch
                XCTAssertTrue(library.waitForExistence(timeout: 4))
                shot("Inspector")
                library.tap()
                XCTAssertTrue(app.navigationBars["Library"].waitForExistence(timeout: 4))
                shot("Library")
                app.navigationBars["Library"].buttons.firstMatch.tap()
                XCTAssertTrue(composer.wait(for: \.isHittable, toEqual: true, timeout: 5))
            }
            checkPhoneProfile(app: app, appearance: appearance, shot: shot)
        }

        if helpers != nil {
            bots.tap()
            XCTAssertTrue(ivy.waitForExistence(timeout: 10))
            ivy.tap()
            XCTAssertTrue(composer.waitForExistence(timeout: 8))
            let tip = app.buttons["memo.tip.close"]
            if tip.waitForExistence(timeout: 2) { tip.tap() }
            checkHelpers(app, composer: composer, shot: shot)
            return
        }

        // The first-run chat opens on Bots. A second tap goes back to its list.
        selected(bots)
        bots.press(forDuration: 0.85)
        XCTAssertFalse(app.buttons["dock.unpin"].exists)
        XCTAssertTrue(composer.isHittable, "Holding the selector must preserve the open chat")
        try checkFlatSelection(bots)
        bots.tap()
        XCTAssertTrue(ivy.waitForExistence(timeout: 10))
        checkDock()
        checkPinHold()
        // One unread session and two job issues look alike but retain their spoken counts.
        XCTAssertEqual(sessions.value as? String, "1 new")
        XCTAssertTrue((jobs.value as? String)?.contains("2 need attention") == true)
        try checkDot(sessions)
        try checkDot(jobs)
        try checkBotsHeader("Light")
        sessions.tap()
        selected(sessions)
        try checkFlatSelection(sessions)
        try checkDot(sessions)
        checkSessions("Light")
        // Sliding out of the row abandons the preview without opening a page.
        let source = sessions.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let away = more.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .withOffset(CGVector(dx: 0, dy: -135))
        source.press(forDuration: 0.05, thenDragTo: away)
        selected(sessions)
        sessions.press(forDuration: 0.85, thenDragTo: more, withVelocity: 275, thenHoldForDuration: 0.15)
        selected(more)
        checkDock()
        try checkFlatSelection(more)
        XCTAssertTrue(gear.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["more.search.leading"].exists)
        shot("Light more")
        checkWorkspaces(app, appearance: "Light", shot: shot)
        jobs.tap()
        selected(jobs)
        try checkDot(jobs)
        shot("Light jobs")
        bots.tap()
        checkBotInfo()
        chat("Light")

        // Compose a local draft, dismiss the keyboard and use the dock without losing the chat.
        let draft = "Bring the samples"
        composer.tap()
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
        composer.typeText(draft)
        XCTAssertEqual(composer.frame.height, 50, accuracy: 1)
        let send = app.buttons["composer.send"]
        XCTAssertTrue(send.isHittable)
        XCTAssertGreaterThanOrEqual(send.frame.height, 44)
        func checkComposerMargins(_ margin: CGFloat) {
            // Keep the outer buttons centered in the rounded ends of the glass bar.
            let radius = composer.frame.height / 2
            let plus = app.buttons["composer.plus"]
            XCTAssertEqual(plus.frame.midX - app.frame.minX - radius, margin, accuracy: 1)
            XCTAssertEqual(app.frame.maxX - send.frame.midX - radius, margin, accuracy: 1)
        }
        checkComposerMargins(8)
        XCTAssertLessThanOrEqual(composer.frame.maxY, keyboard.frame.minY)
        shot("Keyboard")
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.32))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95))
        start.press(forDuration: 0.05, thenDragTo: end, withVelocity: 800, thenHoldForDuration: 0.04)
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 4))
        selected(bots)
        checkBotDrawer(app, shot: shot)
        XCTAssertEqual(composer.value as? String, draft)
        selected(bots)
        more.tap()
        selected(more)
        bots.tap()
        selected(bots)
        XCTAssertTrue(composer.waitForExistence(timeout: 5))
        XCTAssertEqual(composer.value as? String, draft)
        checkComposerMargins(20)
        XCTAssertLessThanOrEqual(composer.frame.maxY, dock.frame.minY)
        bots.tap()
        XCTAssertTrue(ivy.waitForExistence(timeout: 5))

        app.terminate()
        app.launchArguments = ["-hqn.appearance", "dark"]
        app.launch()
        XCTAssertTrue(ivy.waitForExistence(timeout: 20))
        selected(bots)
        checkDock()
        try checkFlatSelection(bots)
        try checkBotsHeader("Dark")
        sessions.tap()
        selected(sessions)
        checkSessions("Dark")
        more.tap()
        selected(more)
        XCTAssertTrue(gear.waitForExistence(timeout: 5))
        shot("Dark more")
        checkWorkspaces(app, appearance: "Dark", shot: shot)
        bots.tap()
        chat("Dark")

        // Adding a fourth pin must not push More out of reach on a narrow phone.
        more.tap()
        gear.tap()
        let edit = app.buttons["settings.edit-tabs"]
        XCTAssertTrue(edit.waitForExistence(timeout: 5))
        edit.tap()
        XCTAssertTrue(app.navigationBars["Tabs"].waitForExistence(timeout: 5))
        let workspace = app.switches["tab-order.workspace"].firstMatch
        for _ in 0..<5 where !workspace.exists || !workspace.isHittable {
            let from = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.72))
            let to = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.40))
            from.press(forDuration: 0.05, thenDragTo: to, withVelocity: 300, thenHoldForDuration: 0.2)
        }
        XCTAssertTrue(workspace.isHittable)
        let toggle = workspace.switches.firstMatch
        (toggle.exists ? toggle : workspace).tap()
        XCTAssertFalse(more.isHittable)
        app.navigationBars["Tabs"].buttons.element(boundBy: 0).tap()
        let close = app.buttons["settings.close"]
        XCTAssertTrue(close.waitForExistence(timeout: 5))
        close.tap()
        let pinned = app.buttons["tab-kanban"]
        XCTAssertTrue(pinned.waitForExistence(timeout: 5))
        XCTAssertTrue(pinned.isHittable)
        XCTAssertGreaterThanOrEqual(pinned.frame.width, 44)
        XCTAssertLessThanOrEqual(pinned.frame.maxX, more.frame.minX + 1)
        selected(more)
        checkDock(extra: pinned)
        bots.tap()
        selected(bots)
        XCTAssertEqual(composer.value as? String, draft)
        shot("Custom pins")
        pinned.press(forDuration: 1)
        app.buttons["dock.unpin"].tap()
        XCTAssertTrue(pinned.waitForNonExistence(timeout: 5))
        selected(bots)
        checkDock()
        XCTAssertEqual(composer.value as? String, draft)
        let title = app.descendants(matching: .any)["chat.title"].firstMatch
        XCTAssertTrue(title.isHittable)
        title.tap()
        let controls = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Thinking & Controls'")).firstMatch
        XCTAssertTrue(controls.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'All Models'")).firstMatch.exists)
        shot("Chat model menu")
        controls.tap()
        XCTAssertTrue(app.buttons["model.panel.switch"].waitForExistence(timeout: 5))
        shot("Thinking controls")
        app.buttons["model.panel.switch"].tap()
        XCTAssertTrue(app.buttons["models.refresh"].waitForExistence(timeout: 8))
        shot("Chat models")
    }
}

extension PhoneDock {
    @MainActor
    func checkBotRowSwipe(_ app: XCUIApplication, shot: (String) -> Void) {
        let ivy = app.cells["bot-row-ivy"]
        let scope = app.buttons["bot-chats-drawer.scope"]
        let overlay = app.otherElements["bot-chats-drawer.overlay"]
        let close = app.buttons["bot-chats-drawer.close"]
        XCTAssertTrue(ivy.wait(for: \.isHittable, toEqual: true, timeout: 8))
        shot("Bot list before swipe")
        let start = ivy.coordinate(withNormalizedOffset: CGVector(dx: 0.94, dy: 0.5))
        let end = ivy.coordinate(withNormalizedOffset: CGVector(dx: 0.06, dy: 0.5))
        start.press(forDuration: 0.03, thenDragTo: end, withVelocity: .fast, thenHoldForDuration: 0.05)
        XCTAssertTrue(scope.waitForExistence(timeout: 5))
        XCTAssertEqual(scope.label, "Ivy")
        XCTAssertEqual(overlay.frame, app.frame)
        XCTAssertTrue(app.cells["bot-chats-drawer.chat.finish"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.cells["bot-chats-drawer.chat.floor"].exists)
        XCTAssertFalse(app.cells["bot-chats-drawer.chat.photos"].exists, "The other Bot shares the project only")
        XCTAssertFalse(app.cells["bot-chats-drawer.chat.weekly"].exists)
        shot("Full swipe on Ivy")
        close.tap()
        XCTAssertTrue(overlay.waitForNonExistence(timeout: 5))
        XCTAssertTrue(ivy.isHittable)

        let reveal = ivy.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.5))
        reveal.press(forDuration: 0.05, thenDragTo: reveal.withOffset(CGVector(dx: -150, dy: 0)))
        let buttons = app.collectionViews["bots.list"].buttons
        XCTAssertTrue(buttons["Mute"].waitForExistence(timeout: 5), "The full swipe left Ivy unmuted")
        XCTAssertTrue(buttons["More"].exists)
        shot("Short swipe on Ivy")
        buttons["Chats"].tap()
        XCTAssertTrue(scope.waitForExistence(timeout: 5))
        XCTAssertEqual(scope.label, "Ivy")
        close.tap()
        XCTAssertTrue(overlay.waitForNonExistence(timeout: 5))
    }

    @MainActor
    func checkBotDrawer(_ app: XCUIApplication, allBots: Bool = false, shot: (String) -> Void) {
        let tip = app.buttons["memo.tip.close"]
        if tip.waitForExistence(timeout: 1.5) { tip.tap() }
        let composer = app.textViews["composer.text"]
        XCTAssertTrue(composer.wait(for: \.isHittable, toEqual: true, timeout: 5))
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.992, dy: 0.52))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.22, dy: 0.52))
        edge.press(forDuration: 0.02, thenDragTo: end, withVelocity: .default, thenHoldForDuration: 0.05)
        let close = app.buttons["bot-chats-drawer.close"]
        XCTAssertTrue(close.wait(for: \.isHittable, toEqual: true, timeout: 5))
        let overlay = app.otherElements["bot-chats-drawer.overlay"]
        XCTAssertEqual(overlay.frame, app.frame)
        XCTAssertFalse(app.buttons["tab-sessions"].isHittable)
        XCTAssertFalse(composer.isHittable)
        shot("Bot sessions over navigation")
        if allBots {
            let scope = app.buttons["bot-chats-drawer.scope"]
            scope.tap()
            let all = app.buttons["bot-chats-drawer.all-bots"]
            XCTAssertTrue(all.waitForExistence(timeout: 5))
            all.tap()
            XCTAssertTrue(scope.wait(for: \.label, toEqual: "All Bots", timeout: 5))
            let ivy = app.cells["bot-chats-drawer.primary.ivy"]
            let research = app.cells["bot-chats-drawer.primary.research"]
            XCTAssertTrue(ivy.waitForExistence(timeout: 10))
            XCTAssertTrue(research.waitForExistence(timeout: 10))
            XCTAssertGreaterThanOrEqual(ivy.frame.height, 44)
            XCTAssertFalse(ivy.frame.intersects(research.frame))
            let project = app.cells.matching(NSPredicate(format: "identifier BEGINSWITH 'bot-chats-drawer.project.'")).firstMatch
            XCTAssertTrue(project.waitForExistence(timeout: 8))
            XCTAssertFalse(app.keyboards.firstMatch.exists)
            shot("All Chats drawer")
            let working = app.buttons["bot-chats-drawer.filter.working"]
            working.tap()
            XCTAssertTrue(working.wait(for: \.isSelected, toEqual: true, timeout: 5))
            XCTAssertTrue(ivy.exists)
            XCTAssertEqual(scope.value as? String, "Working · 1")
            XCTAssertFalse(project.exists)
            shot("Working filter")
            working.tap()
            XCTAssertTrue(project.waitForExistence(timeout: 5))
            app.buttons["bot-chats-drawer.search"].tap()
            let query = app.descendants(matching: .any)["bot-chats-drawer.query"].firstMatch
            XCTAssertTrue(query.waitForExistence(timeout: 5))
            dismissKeyboardTutorial(app)
            query.typeText("Ivy")
            XCTAssertTrue(research.waitForNonExistence(timeout: 5))
            XCTAssertTrue(ivy.exists)
            app.buttons["bot-chats-drawer.back"].tap()
            XCTAssertTrue(research.waitForExistence(timeout: 5))
        }
        close.tap()
        XCTAssertTrue(overlay.waitForNonExistence(timeout: 5))
        XCTAssertTrue(composer.isHittable)
    }

    @MainActor
    func checkSessionList(_ app: XCUIApplication, appearance: String, shot: (String) -> Void) {
        let views = app.segmentedControls["sessions.views"].firstMatch
        let phone = app.frame.width < 600
        let projects = phone ? views.buttons["Projects"] : app.buttons["sessions.pills.projects"]
        let chats = phone ? views.buttons["Chats"] : app.buttons["sessions.pills.bots"]
        let weekly = app.cells["session-row-weekly"], floor = app.cells["session-row-floor"]
        let finish = app.cells["session-row-finish"]
        let studio = app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier == 'sessions.header' AND label CONTAINS 'Studio renovation'")).firstMatch
        let back = app.buttons["sessions.projectPage.back"].firstMatch
        XCTAssertTrue(weekly.waitForExistence(timeout: 10))
        XCTAssertTrue(floor.waitForExistence(timeout: 5))
        XCTAssertLessThanOrEqual(weekly.frame.maxY, floor.frame.minY)
        if phone {
            // Standard density in the fresh simulator account, with and without a preview.
            for row in [weekly, floor] {
                XCTAssertGreaterThanOrEqual(row.frame.height, 44)
                XCTAssertLessThanOrEqual(row.frame.height, 62)
            }
        }
        XCTAssertEqual(weekly.frame.width, finish.frame.width, accuracy: 1)
        XCTAssertEqual(floor.frame.minX, weekly.frame.minX, accuracy: 1)
        XCTAssertEqual(chats.label, "Chats")
        XCTAssertEqual(projects.label, "Projects")
        XCTAssertTrue(chats.isSelected)
        XCTAssertTrue(projects.isHittable)
        if phone { XCTAssertEqual(views.buttons.count, 2) }
        let switchFrame = phone ? views.frame : nil
        shot(appearance + " sessions")
        XCTAssertTrue(weekly.debugDescription.contains("The sample review is first on Friday."))
        XCTAssertTrue(floor.debugDescription.contains("I marked the new entrance on the plan."))
        checkNewSessionDraft(app, shot: shot)
        let newProject = app.buttons["new-chat-project-new"].firstMatch
        XCTAssertTrue(newProject.waitForExistence(timeout: 5))
        newProject.tap()
        let choose = app.buttons["project.choose-folder"]
        XCTAssertTrue(choose.waitForExistence(timeout: 5))
        dismissKeyboardTutorial(app)
        choose.tap()
        let hidden = app.buttons["project-folder-.studio"]
        XCTAssertTrue(hidden.waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["project-folder-.env"].exists)
        shot(appearance + " project folders")
        hidden.tap()
        let useFolder = app.buttons["project-folder-use"]
        XCTAssertTrue(useFolder.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        useFolder.tap()
        let folder = app.textFields["project.folder"]
        XCTAssertTrue(folder.waitForExistence(timeout: 5))
        XCTAssertEqual(folder.value as? String, "/fixture/.studio")
        app.buttons["project.cancel"].tap()
        if app.frame.width < 768 || app.frame.height <= 500 {
            let back = app.navigationBars.buttons["BackButton"].firstMatch
            XCTAssertTrue(back.wait(for: \.isHittable, toEqual: true, timeout: 5))
            back.tap()
        }
        XCTAssertTrue(projects.wait(for: \.isHittable, toEqual: true, timeout: 5))
        projects.tap()
        XCTAssertTrue(studio.waitForExistence(timeout: 6))
        XCTAssertTrue(projects.isSelected)
        if let switchFrame { XCTAssertEqual(views.frame, switchFrame) }
        XCTAssertFalse(finish.exists)
        XCTAssertFalse(floor.exists)
        shot(appearance + " projects")
        studio.tap()
        XCTAssertTrue(back.waitForExistence(timeout: 5))
        XCTAssertTrue(floor.waitForExistence(timeout: 5))
        XCTAssertTrue(finish.waitForExistence(timeout: 5))
        XCTAssertTrue(app.cells["session-row-photos"].exists)
        XCTAssertFalse(app.cells["session-row-flights"].exists)
        shot(appearance + " project page")
        let icon = app.buttons["sessions.projectPage.look"].firstMatch
        XCTAssertTrue(icon.waitForExistence(timeout: 5))
        icon.tap()
        let teal = app.buttons["sessions.projectSettings.color.6"].firstMatch
        XCTAssertTrue(teal.waitForExistence(timeout: 5))
        teal.tap()
        func style(_ name: String) -> XCUIElement {
            app.buttons["project.look.style." + name].firstMatch
        }
        func closeProjectStyle() {
            let close = app.buttons["sheet.close"].firstMatch
            close.tap()
            if !phone && !close.waitForNonExistence(timeout: 2) {
                // On iPad the picker can still be presented as a popover over both panes.
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.96, dy: 0.1)).tap()
            }
            XCTAssertTrue(close.waitForNonExistence(timeout: 5))
        }
        for name in ["Outline", "Solid", "Ring", "Disc", "Tile", "Letters", "Emoji"] {
            XCTAssertTrue(style(name).waitForExistence(timeout: 5), name)
            XCTAssertGreaterThanOrEqual(style(name).frame.height, 44)
        }
        style("Emoji").tap()
        let rocket = app.buttons["project.look.emoji.0"].firstMatch
        XCTAssertTrue(rocket.waitForExistence(timeout: 5))
        rocket.tap()
        XCTAssertTrue(rocket.wait(for: \.isSelected, toEqual: true, timeout: 5))
        style("Tile").tap()
        let star = app.buttons["project.look.symbol.star.square.fill"].firstMatch
        XCTAssertTrue(star.waitForExistence(timeout: 5))
        star.tap()
        XCTAssertTrue(star.wait(for: \.isSelected, toEqual: true, timeout: 5))
        shot(appearance + " project icon styles")
        style("Ring").tap() // Browsing another style must not change the saved tile.
        closeProjectStyle()
        XCTAssertTrue(icon.wait(for: \.isHittable, toEqual: true, timeout: 5))
        XCTAssertEqual(icon.value as? String, "Star · Teal · Tile")
        // Follow a real selection out of the project, then switch within that same list.
        let composer = app.textViews["composer.text"].firstMatch
        let transcript = app.tables["chat.table"].firstMatch
        let split = app.frame.width >= 768 && app.frame.height > 500
        let listWidth = floor.frame.width
        for (row, reply) in [(finish, "Brushed or polished brass"), (floor, "I marked the new entrance")] {
            XCTAssertTrue(row.wait(for: \.isHittable, toEqual: true, timeout: 6))
            row.tap()
            XCTAssertTrue(composer.wait(for: \.isHittable, toEqual: true, timeout: 8))
            let message = transcript.descendants(matching: .any)
                .matching(NSPredicate(format: "label CONTAINS %@", reply)).firstMatch
            XCTAssertTrue(message.waitForExistence(timeout: 8))
            shot(appearance + " project chat " + reply)
            if split {
                XCTAssertLessThanOrEqual(row.frame.maxX, transcript.frame.minX + 1)
                XCTAssertEqual(row.frame.width, listWidth, accuracy: 1)
            } else {
                app.navigationBars.buttons["BackButton"].firstMatch.tap()
            }
            XCTAssertTrue(back.wait(for: \.isHittable, toEqual: true, timeout: 6))
            XCTAssertTrue(floor.isHittable && finish.isHittable)
            XCTAssertFalse(app.cells["session-row-flights"].exists)
        }
        back.tap()
        XCTAssertTrue(studio.waitForExistence(timeout: 5))
        XCTAssertFalse(finish.exists)

        let field = app.descendants(matching: .any)["sessions.search.field"].firstMatch
        field.tap()
        dismissKeyboardTutorial(app)
        field.typeText("Studio renovation")
        let match = app.cells.matching(NSPredicate(format: "identifier BEGINSWITH 'sessions.search.project.'")).firstMatch
        XCTAssertTrue(match.waitForExistence(timeout: 6))
        match.tap()
        XCTAssertTrue(back.waitForExistence(timeout: 6))
        XCTAssertTrue(finish.waitForExistence(timeout: 5))
        icon.tap()
        XCTAssertTrue(style("Tile").waitForExistence(timeout: 5))
        XCTAssertTrue(style("Tile").isSelected)
        XCTAssertTrue(star.isSelected)
        XCTAssertTrue(teal.isSelected)
        closeProjectStyle()
        XCTAssertTrue(back.wait(for: \.isHittable, toEqual: true, timeout: 5))
        back.tap()
        XCTAssertTrue(match.waitForExistence(timeout: 6))
        XCTAssertEqual(field.value as? String, "Studio renovation")
        app.buttons["sessions.search.cancel"].tap()
        XCTAssertTrue(studio.waitForExistence(timeout: 6))
        let reviews = app.descendants(matching: .any).matching(
            NSPredicate(format: "identifier == 'sessions.header' AND label CONTAINS 'Design reviews'")).firstMatch
        XCTAssertTrue(reviews.wait(for: \.isHittable, toEqual: true, timeout: 6))
        reviews.tap()
        XCTAssertTrue(back.waitForExistence(timeout: 5))
        let lastReview = app.cells["session-row-review-23"]
        for _ in 0..<6 {
            if lastReview.isHittable { break }
            app.collectionViews["sessions.list"].firstMatch.swipeUp()
        }
        XCTAssertTrue(lastReview.wait(for: \.isHittable, toEqual: true, timeout: 5))
        shot(appearance + " older project chats")
        back.tap()
        XCTAssertTrue(studio.waitForExistence(timeout: 6))
        chats.tap()
        XCTAssertTrue(weekly.waitForExistence(timeout: 6))
        XCTAssertTrue(chats.isSelected)
        let top = projects.frame.minY
        let list = app.collectionViews["sessions.list"].firstMatch
        list.swipeUp(velocity: .slow)
        XCTAssertFalse(weekly.isHittable)
        XCTAssertTrue(projects.isHittable)
        XCTAssertEqual(projects.frame.minY, top, accuracy: 1)
        shot(appearance + " sessions scrolled")
        if let switchFrame { XCTAssertEqual(views.frame, switchFrame) }
    }
}
