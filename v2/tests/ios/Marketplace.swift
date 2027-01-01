import UIKit
import XCTest

extension PhoneDock {
    @MainActor
    func dismissMarketplaceKeyboard(_ app: XCUIApplication) {
        let keyboard = app.keyboards.firstMatch
        guard keyboard.exists else { return }
        let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.62, dy: 0.32))
        let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.62, dy: 0.95))
        start.press(forDuration: 0.05, thenDragTo: end, withVelocity: 800, thenHoldForDuration: 0.04)
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 6))
    }

    enum MarketplaceGateway { case hermes, openClaw, installed }

    @MainActor
    func checkMarketplaceRow(_ row: XCUIElement, like standard: XCUIElement, title: String, spokenDetail: String) {
        XCTAssertEqual(row.label, title)
        XCTAssertEqual(row.value as? String, spokenDetail)
        XCTAssertGreaterThanOrEqual(row.frame.height, 44)
        XCTAssertEqual(row.frame.height, standard.frame.height, accuracy: 1, title)

        // UIKit exposes the cell as one VoiceOver element even when a subtitle is drawn.
        // At the fixture's default text size, all visible text fits in one centered 24 pt line.
        let width = Int(row.frame.width), height = Int(row.frame.height)
        guard width > 112, height > 4, let image = row.screenshot().image.cgImage,
              let bitmap = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width,
                                     space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue) else {
            return XCTFail("Could not read the \(title) row")
        }
        bitmap.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        let ink = withExtendedLifetime(bitmap) {
            let pixels = bitmap.data!.assumingMemoryBound(to: UInt8.self)
            // Exclude the separators, leading artwork, and disclosure indicator.
            return (2..<(height - 2)).filter { y in
                let line = UnsafeBufferPointer(start: pixels + y * width + 64, count: width - 112)
                return Int(line.max()!) - Int(line.min()!) > 32
            }
        }
        XCTAssertFalse(ink.isEmpty, title)
        XCTAssertTrue(ink.allSatisfy { abs($0 - height / 2) <= 12 }, "Expected one centered title for \(title)")
    }

    /// Start and finish on More. The disposable gateway has no Composio key.
    @MainActor
    func checkMarketplace(_ app: XCUIApplication, gateway: MarketplaceGateway, shot: (String) -> Void) {
        let openClaw = gateway != .hermes
        let installed = gateway == .installed
        typealias Destination = (id: String, title: String, detail: String, page: String, query: String, intent: String)
        let hermes: [Destination] = [
            ("connect-apps", "Connect Apps", "Gmail, Slack, Notion and more",
             "connect-apps.list", "connect apps", "integrations"),
            ("marketplace", "Skills & Plugins", "Nous Research · Built into Hermes",
             "marketplace.page", "nous research", "plugins")
        ]
        let providers: [Destination] = [
            ("connectors", "Built-in Connectors", "Nous Research · Built into Hermes",
             "capabilities.list", "nous research connectors", "connectors"),
            ("composio", "Composio", "More apps · Uses a project key",
             "connect-apps.directory", "composio", "composio")
        ]
        let claw: [Destination] = [
            ("openclaw-skills", "Skills", installed ? "Installed skills" : "ClawHub · Discover new capabilities",
             installed ? "openclaw.skills.card.git-helper" : "openclaw.skills.hub.studio-brief",
             installed ? "installed skills" : "clawhub", "skills"),
            ("openclaw-plugins", "Plugins", installed ? "Installed plugins" : "OpenClaw · Extend your gateway",
             "openclaw.plugins.refresh", installed ? "installed plugins" : "extensions", "plugins")
        ]
        let choices = openClaw ? claw : hermes
        let routes = openClaw ? claw : hermes + providers
        let hidden = openClaw ? hermes : claw
        let all = app.descendants(matching: .any)
        let phone = app.frame.width < 600
        // On iPad the Connectors toolbar also has a button named More.
        let more = app.buttons["tab-more"]
        let field = all["more.search.field"].firstMatch
        let list = app.collectionViews["more.list"].firstMatch
        func tap(_ item: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
            XCTAssertTrue(item.isHittable || item.wait(for: \.isHittable, toEqual: true, timeout: 6), file: file, line: line)
            item.tap()
        }
        func back() {
            tap(app.navigationBars.buttons["BackButton"].firstMatch)
        }
        func checkBuiltInConnectors() {
            XCTAssertTrue(all["connector-row-github"].firstMatch.waitForExistence(timeout: 10))
            XCTAssertFalse(all["connect-apps.key"].firstMatch.exists)
            shot("Built-in Connectors")
            let browse = all["connectors.all-apps"].firstMatch
            for _ in 0..<4 where !browse.isHittable { app.swipeUp(velocity: .slow) }
            tap(browse)
            XCTAssertTrue(all["catalog.all"].firstMatch.waitForExistence(timeout: 6))
            tap(all["catalog-row-figma"].firstMatch)
            XCTAssertTrue(all["catalog-app.page"].firstMatch.waitForExistence(timeout: 6))
            // Inspect installation details without installing anything for this Bot.
            XCTAssertTrue(all["catalog-app.install"].firstMatch.exists)
            shot("Built-in connector review")
            back()
            XCTAssertTrue(all["catalog.all"].firstMatch.waitForExistence(timeout: 6))
            back()
            XCTAssertTrue(browse.waitForExistence(timeout: 6))
        }
        func checkComposio() {
            let key = app.secureTextFields["connect-apps.key"].firstMatch
            XCTAssertFalse(key.exists)
            let connect = all["connect-apps.connect-project"].firstMatch
            let gmail = all["connect-app-row-gmail"].firstMatch
            XCTAssertTrue(connect.isHittable)
            XCTAssertTrue(gmail.isHittable)
            shot("Composio")
            let directorySearch = app.searchFields.firstMatch
            tap(directorySearch)
            directorySearch.typeText("Zotero")
            let match = all["connect-app-row-zotero"].firstMatch
            XCTAssertTrue(match.waitForExistence(timeout: 6))
            XCTAssertFalse(gmail.exists)
            shot("Composio directory search")
            tap(phone ? app.navigationBars["Composio"].buttons["Close"].firstMatch
                      : app.buttons["connect-apps.cancel-search"].firstMatch)
            XCTAssertTrue(app.navigationBars.buttons["BackButton"].firstMatch.waitForExistence(timeout: 6))
            XCTAssertTrue(gmail.waitForExistence(timeout: 6))
            for id in ["googlecalendar", "github", "slack", "notion"] {
                let row = all["connect-app-row-" + id].firstMatch
                if !row.exists { app.swipeUp(velocity: .slow) }
                XCTAssertTrue(row.exists, id)
            }
            // Stay in the fixture. The public directory is an external link.
            let browse = all["connect-apps.browse-all"].firstMatch
            for _ in 0..<3 where !browse.isHittable { app.swipeUp(velocity: .slow) }
            XCTAssertTrue(browse.isHittable)
            for _ in 0..<3 where !connect.isHittable { app.swipeDown() }
            tap(phone ? gmail : connect)
            XCTAssertTrue(key.waitForExistence(timeout: 6))
            XCTAssertTrue(app.staticTexts[phone ? "Connect Gmail" : "Set up Composio"].firstMatch.exists)
            XCTAssertFalse(app.buttons["connect-apps.continue"].firstMatch.isEnabled)
            shot("Composio setup")
            tap(all["connect-apps.back-to-apps"].firstMatch)
            XCTAssertTrue(gmail.waitForExistence(timeout: 6))
            XCTAssertFalse(key.exists)
        }
        func checkConnectApps() {
            // Each action identifies its provider before a key or sign-in is requested.
            XCTAssertTrue(all["connect-apps.list"].firstMatch.waitForExistence(timeout: 10))
            XCTAssertFalse(app.secureTextFields["connect-apps.key"].firstMatch.exists)
            // Popular can be below the visible rows. Search the full directory for both Calendar routes.
            let gmail = app.buttons["app-manage-nous-gmail"].firstMatch
            XCTAssertTrue(gmail.waitForExistence(timeout: 6))
            let search = app.textViews["connect-apps.search.field"].firstMatch
            tap(search)
            search.typeText("Google Calendar")
            // The fixture offers Calendar directly and through Composio. The direct route comes first.
            let direct = app.buttons["app-connect-hermes-googlecalendar"].firstMatch
            XCTAssertTrue(direct.waitForExistence(timeout: 6))
            XCTAssertEqual(direct.label, "Connect Google Calendar via Bot server")
            XCTAssertGreaterThanOrEqual(direct.frame.height, 28)
            tap(app.buttons["app-row-hermes-googlecalendar"].firstMatch)
            let alternate = app.buttons["app-other-composio-googlecalendar"].firstMatch
            XCTAssertTrue(alternate.waitForExistence(timeout: 6))
            if !alternate.isHittable { app.swipeUp(velocity: .slow) }
            tap(alternate)
            let connect = app.buttons["app-connect-composio-googlecalendar"].firstMatch
            XCTAssertTrue(connect.waitForExistence(timeout: 6))
            XCTAssertEqual(connect.label, "Set up Google Calendar via Composio")
            XCTAssertGreaterThanOrEqual(connect.frame.height, 28)
            back()
            XCTAssertTrue(alternate.waitForExistence(timeout: 6))
            back()
            XCTAssertTrue(direct.waitForExistence(timeout: 6))
            XCTAssertEqual(search.value as? String, "Google Calendar")
            tap(app.buttons["connect-apps.search.cancel"].firstMatch)
            XCTAssertTrue(gmail.waitForExistence(timeout: 6))
            tap(app.buttons["connect-apps.options"].firstMatch)
            let servers = app.buttons["Servers and Connectors"].firstMatch
            XCTAssertTrue(servers.waitForExistence(timeout: 6))
            // Composio has nothing to manage until a key is saved.
            XCTAssertFalse(app.buttons["Composio Settings"].exists)
            tap(servers)
            XCTAssertTrue(all["capabilities.list"].firstMatch.waitForExistence(timeout: 10))
            XCTAssertFalse(app.buttons["settings.close"].exists)
            checkBuiltInConnectors()
            back()
            XCTAssertTrue(all["connect-apps.list"].firstMatch.waitForExistence(timeout: 6))
        }
        func open(_ item: XCUIElement, _ choice: Destination, pinned: Bool = false, capture: Bool = false) {
            tap(item)
            XCTAssertTrue(all[choice.page].firstMatch.waitForExistence(timeout: 10), choice.id)
            XCTAssertFalse(app.buttons["settings.close"].exists)
            if installed && choice.id == "openclaw-plugins" {
                XCTAssertTrue(all["openclaw.plugins.installed.telegram"].firstMatch.waitForExistence(timeout: 6))
                for prefix in ["openclaw.plugins.available.", "openclaw.plugins.catalog."] {
                    XCTAssertFalse(all.matching(NSPredicate(format: "identifier BEGINSWITH %@", prefix)).firstMatch.exists)
                }
            }
            if capture { shot("Marketplace " + choice.title) }
            if capture && choice.id == "connect-apps" { checkConnectApps() }
            if capture && choice.id == "composio" { checkComposio() }
            if pinned {
                tap(more)
            } else {
                back()
            }
            XCTAssertTrue(field.waitForExistence(timeout: 6))
        }
        let header = installed ? "Installed" : "Marketplace"
        XCTAssertTrue(list.descendants(matching: .any)[header].firstMatch.waitForExistence(timeout: 6))
        if installed { XCTAssertFalse(list.descendants(matching: .any)["Marketplace"].firstMatch.exists) }
        let rows = list.descendants(matching: .any).matching(NSPredicate(
            format: "identifier BEGINSWITH 'more-row-' AND NOT (identifier BEGINSWITH 'more-row-update-')"))
        let standard = all[openClaw ? "more-row-jobs" : "more-row-tasks"].firstMatch
        for (index, choice) in choices.enumerated() {
            let row = rows.element(boundBy: index)
            XCTAssertTrue(row.wait(for: \.isHittable, toEqual: true, timeout: 6))
            XCTAssertEqual(row.identifier, "more-row-" + choice.id)
            checkMarketplaceRow(row, like: standard, title: choice.title, spokenDetail: choice.detail)
            XCTAssertLessThanOrEqual(row.frame.maxY, field.frame.minY)
            open(row, choice, capture: true)
        }
        for choice in hidden { XCTAssertFalse(all["more-row-" + choice.id].firstMatch.exists) }
        for provider in providers { XCTAssertFalse(all["more-row-" + provider.id].firstMatch.exists) }

        let cancel = app.buttons["more.search.cancel"]
        func search(_ text: String) {
            tap(field)
            field.typeText(text)
        }
        search(header.lowercased())
        for choice in choices {
            let result = all["more.result.goTo." + choice.id].firstMatch
            XCTAssertTrue(result.waitForExistence(timeout: 6), choice.id)
            XCTAssertFalse(all["more.result.settings.more:" + choice.id].firstMatch.exists)
        }
        for other in hidden { XCTAssertFalse(all["more.result.goTo." + other.id].firstMatch.exists) }
        shot(header + " search")
        tap(cancel)
        for choice in routes {
            search(choice.query)
            let result = all["more.result.goTo." + choice.id].firstMatch
            XCTAssertTrue(result.waitForExistence(timeout: 6), choice.query)
            open(result, choice, capture: choice.id == "composio")
            XCTAssertEqual(field.value as? String, choice.query)
            tap(cancel)
        }
        if installed {
            search("clawhub")
            XCTAssertFalse(all["more.result.goTo.openclaw-skills"].firstMatch.exists)
            tap(cancel)
        }

        for choice in routes {
            let row = all["more-row-" + choice.id].firstMatch
            let provider = providers.contains { $0.id == choice.id }
            if phone && !provider {
                row.swipeLeft()
                tap(app.buttons["Pin"].firstMatch)
            } else {
                // Providers remain directly pinnable in Edit Tabs, without their own More rows.
                tap(app.buttons["more.settings"])
                tap(app.buttons["settings.edit-tabs"])
                let add = all["tab-order.page." + choice.id].firstMatch
                for _ in 0..<18 {
                    if add.exists && add.isHittable { break }
                    app.swipeUp(velocity: .slow)
                }
                XCTAssertTrue(add.isHittable, choice.id)
                if phone || openClaw {
                    add.coordinate(withNormalizedOffset: CGVector(dx: 1, dy: 0.5))
                        .withOffset(CGVector(dx: -26, dy: 0)).tap()
                } else {
                    tap(add)
                    tap(app.buttons["Replace Jobs"].firstMatch)
                }
                tap(app.buttons["settings.close"])
            }
            let tabTitle = choice.id == "connectors" ? "Connectors" : choice.title
            let pin = phone ? app.buttons["tab-page-" + choice.id] : app.buttons[tabTitle].firstMatch
            open(pin, choice, pinned: true)
            if !provider { open(row, choice, pinned: true) }
            // After pinning, an intent search should select the same tab, without pushing a second page.
            search(choice.intent)
            let result = all["more.result.goTo.tab-page-" + choice.id].firstMatch
            XCTAssertTrue(result.waitForExistence(timeout: 6), choice.id)
            open(result, choice, pinned: true)
            if cancel.isHittable { tap(cancel) }
            if phone {
                pin.press(forDuration: 0.85)
                tap(app.buttons["dock.unpin"])
                XCTAssertTrue(pin.waitForNonExistence(timeout: 5))
            } else {
                tap(app.buttons["more.settings"])
                tap(app.buttons["settings.edit-tabs"])
                let reset = app.buttons["tab-order.default"].firstMatch
                for _ in 0..<10 {
                    if reset.exists && reset.isHittable { break }
                    app.swipeUp()
                }
                tap(reset)
                tap(app.buttons["settings.close"])
            }
        }
    }
}
