import UIKit
import XCTest

extension PhoneDock {
    @MainActor
    func checkConnections(_ app: XCUIApplication, shot: (String) -> Void) {
        let phone = app.frame.width < 600
        let more = phone ? app.buttons["tab-more"] : app.buttons["More"].firstMatch
        if !phone, app.buttons["BackButton"].firstMatch.isHittable { app.buttons["BackButton"].firstMatch.tap() }
        XCTAssertTrue(more.wait(for: \.isHittable, toEqual: true, timeout: 8))
        more.tap()
        let gear = app.buttons["more.settings"]
        XCTAssertTrue(gear.waitForExistence(timeout: 8))
        gear.tap()
        let all = app.descendants(matching: .any)
        func open(_ name: String) {
            let row = all["settings.more." + name].firstMatch
            let list = all["settings.list"].firstMatch
            XCTAssertTrue(list.waitForExistence(timeout: 8))
            for _ in 0..<6 where !row.isHittable { list.swipeUp(velocity: .slow) }
            XCTAssertTrue(row.isHittable, name)
            row.tap()
        }
        open("connectors")
        let problem = app.buttons["connector-row-github"].firstMatch
        let healthy = app.buttons["connector-row-browser"].firstMatch
        XCTAssertTrue(problem.waitForExistence(timeout: 10))
        XCTAssertTrue(healthy.waitForExistence(timeout: 10))
        XCTAssertLessThan(problem.frame.minY, healthy.frame.minY)
        shot("Connectors")
        let gatewayKey = Bundle(for: PhoneDock.self).url(forResource: "gateway-key", withExtension: "txt") != nil
        if gatewayKey {
            let browse = all["connectors.all-apps"].firstMatch
            for _ in 0..<3 where !browse.isHittable { app.swipeUp(velocity: .slow) }
            XCTAssertTrue(browse.isHittable)
            shot("Hermes apps")
        }
        app.navigationBars["Connectors"].buttons["BackButton"].tap()
        open("composio")
        let key = app.secureTextFields["connect-apps.key"].firstMatch
        let method = app.buttons["connect-apps.switch-key"].firstMatch
        let useGateway = app.buttons["connect-apps.use-gateway-key"].firstMatch
        if gatewayKey {
            XCTAssertTrue(useGateway.waitForExistence(timeout: 12))
            XCTAssertFalse(key.exists)
            shot("Composio gateway key")
            method.tap()
        }
        XCTAssertTrue(key.waitForExistence(timeout: 10))
        XCTAssertFalse(all["connect-apps.search.field"].firstMatch.exists)
        XCTAssertFalse(app.buttons["connect-apps.search"].firstMatch.exists)
        let submit = app.buttons["connect-apps.continue"].firstMatch
        XCTAssertFalse(submit.isEnabled)
        shot("Composio setup")
        key.tap()
        key.typeText("ak_\n")
        let notice = all["connect-apps.notice"].firstMatch
        XCTAssertTrue(notice.waitForExistence(timeout: 8))
        shot("Composio invalid key")
        if gatewayKey {
            method.tap()
            XCTAssertFalse(notice.exists)
            useGateway.tap()
        } else {
            key.tap()
            key.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 3) + "ak_mock_dispatch\n")
        }
        let active = app.buttons["connect-app-row-gmail"].firstMatch
        let expired = app.buttons["connect-app-row-github"].firstMatch
        XCTAssertTrue(active.waitForExistence(timeout: 15))
        XCTAssertTrue(expired.exists)
        XCTAssertLessThan(expired.frame.minY, active.frame.minY)
        shot("Composio apps")
        app.buttons["connect-apps.bots-row"].firstMatch.tap()
        XCTAssertTrue(all["connect-apps.bots"].firstMatch.waitForExistence(timeout: 8))
        shot("Composio bot access")
        app.buttons["settings.close"].firstMatch.tap()
        let apps = all["more-row-connect-apps"].firstMatch
        XCTAssertTrue(apps.wait(for: \.isHittable, toEqual: true, timeout: 6))
        checkMarketplaceRow(apps, like: all["more-row-tasks"].firstMatch, title: "Connect Apps",
                            spokenDetail: "Gmail, Slack, Notion and more")
        shot("Linked More destinations")
        apps.tap()
        let options = app.buttons["connect-apps.options"].firstMatch
        let hidden = Bundle(for: PhoneDock.self).url(forResource: "page-toggle", withExtension: "txt") != nil
        let broken = app.buttons["app-connect-composio-github"].firstMatch, linked = app.buttons["app-manage-composio-gmail"].firstMatch
        XCTAssertTrue(broken.wait(for: \.isHittable, toEqual: true, timeout: 12))
        XCTAssertTrue(linked.waitForExistence(timeout: 6))
        XCTAssertEqual(broken.label, "Reconnect GitHub via Composio")
        XCTAssertLessThan(broken.frame.minY, linked.frame.minY)
        shot("Connect Apps")
        linked.tap()
        XCTAssertTrue(all["app-page"].firstMatch.waitForExistence(timeout: 8))
        XCTAssertTrue(all["app-page.connected"].firstMatch.waitForExistence(timeout: 6))
        XCTAssertTrue(app.staticTexts["Via Composio"].firstMatch.exists)
        shot("Connected app")
        app.navigationBars.buttons["BackButton"].firstMatch.tap()
        if !hidden {
            let searchField = app.textViews["connect-apps.search.field"].firstMatch
            XCTAssertTrue(searchField.wait(for: \.isHittable, toEqual: true, timeout: 6))
            searchField.tap()
            searchField.typeText("Gmail")
            let builtIn = app.buttons["app-manage-nous-gmail"].firstMatch
            XCTAssertTrue(builtIn.waitForExistence(timeout: 6))
            XCTAssertTrue(linked.exists)
            XCTAssertEqual(builtIn.label, "Manage Gmail via Nous")
            shot("Gmail through both providers")
            builtIn.tap()
            XCTAssertTrue(app.staticTexts["Via Nous"].firstMatch.waitForExistence(timeout: 6))
            app.navigationBars.buttons["BackButton"].firstMatch.tap()
            XCTAssertEqual(searchField.value as? String, "Gmail")
            app.buttons["connect-apps.search.cancel"].firstMatch.tap()
            // A task finds connectors from the public list. Each says who runs it before it can be connected.
            XCTAssertTrue(searchField.wait(for: \.isHittable, toEqual: true, timeout: 6))
            searchField.tap()
            searchField.typeText("find cheap hotels")
            let review = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'app-review-community-'")).firstMatch
            XCTAssertTrue(review.waitForExistence(timeout: 15))
            XCTAssertTrue(app.staticTexts["Made by others, not reviewed by HQ"].firstMatch.exists)
            XCTAssertFalse(app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'app-connect-community-'")).firstMatch.exists)
            shot("Community connectors")
            review.tap()
            let connect = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH 'app-connect-community-'")).firstMatch
            XCTAssertTrue(connect.waitForExistence(timeout: 8))
            XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'nobody at HQ has reviewed it'")).firstMatch.exists)
            shot("Community connector")
            app.navigationBars.buttons["BackButton"].firstMatch.tap()
            XCTAssertEqual(searchField.value as? String, "find cheap hotels")
            app.buttons["connect-apps.search.cancel"].firstMatch.tap()
        }
        func openComposio() {
            XCTAssertTrue(options.wait(for: \.isHittable, toEqual: true, timeout: 6))
            options.tap()
            let item = app.buttons["Composio Settings"].firstMatch
            XCTAssertTrue(item.waitForExistence(timeout: 5))
            item.tap()
        }
        openComposio()
        XCTAssertTrue(active.waitForExistence(timeout: 15))
        XCTAssertTrue(all["connect-apps.all"].firstMatch.exists)
        XCTAssertFalse(all["connect-apps.directory"].firstMatch.exists)
        XCTAssertFalse(key.exists)
        XCTAssertTrue(app.buttons["connect-apps.account"].firstMatch.exists)
        shot("Composio linked catalog")
        let field = app.textViews["connect-apps.search.field"].firstMatch
        let search = app.buttons["connect-apps.search"].firstMatch
        let cancel = app.buttons["connect-apps.search.cancel"].firstMatch
        let slack = app.buttons["connect-app-row-slack"].firstMatch
        func choose(_ id: String, _ value: String) {
            let menu = all["connect-apps." + id].firstMatch
            XCTAssertTrue(menu.wait(for: \.isHittable, toEqual: true, timeout: 6))
            menu.tap()
            let choice = app.buttons[value].firstMatch
            XCTAssertTrue(choice.waitForExistence(timeout: 5), value)
            choice.tap()
        }
        // The last match comes from the second page of a project-wide search.
        if hidden { search.tap() } else { field.tap() }
        field.typeText("Extra")
        XCTAssertTrue(app.buttons["connect-apps.search.action"].firstMatch.wait(for: \.isEnabled, toEqual: true, timeout: 8))
        XCTAssertTrue(all["connect-apps.partial"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["connect-app-row-extra060"].firstMatch.exists)
        choose("sort", "Name Z–A")
        let last = app.buttons["connect-app-row-extra060"].firstMatch
        XCTAssertTrue(last.wait(for: \.isHittable, toEqual: true, timeout: 8))
        XCTAssertEqual(field.value as? String, "Extra")
        shot("Composio sorted search")
        choose("sort", "Popular")
        cancel.tap()
        choose("filter", "No sign-in")
        XCTAssertTrue(app.buttons["connect-app-row-hackernews"].firstMatch.waitForExistence(timeout: 8))
        XCTAssertFalse(active.exists)
        choose("filter", "All apps")
        XCTAssertTrue(active.waitForExistence(timeout: 8))
        func checkSearch(_ page: String) {
            XCTAssertFalse(app.searchFields["Search Apps"].firstMatch.exists)
            XCTAssertEqual(search.exists, hidden)
            XCTAssertEqual(field.exists, !hidden)
            checkDockRim(app, visible: hidden)
            if hidden { search.tap() }
            XCTAssertTrue(field.wait(for: \.isHittable, toEqual: true, timeout: 6))
            if !hidden {
                XCTAssertGreaterThan(field.frame.midY, app.frame.midY)
                field.tap()
            }
            field.typeText("Slack")
            XCTAssertTrue(active.waitForNonExistence(timeout: 6))
            XCTAssertTrue(slack.waitForExistence(timeout: 8))
            XCTAssertTrue(app.buttons["connect-apps.search.action"].firstMatch.wait(for: \.isEnabled, toEqual: true, timeout: 5))
            shot(page + " search results")
            field.typeText("\n")
            XCTAssertTrue(all["connect-app.page"].firstMatch.waitForExistence(timeout: 6))
            XCTAssertTrue(app.navigationBars["Slack"].firstMatch.exists)
            XCTAssertFalse(field.exists)
            app.navigationBars.buttons["BackButton"].firstMatch.tap()
            XCTAssertTrue(slack.waitForExistence(timeout: 8))
            XCTAssertEqual(field.value as? String, "Slack")
            cancel.tap()
            XCTAssertTrue(active.waitForExistence(timeout: 8))
            XCTAssertEqual(field.exists, !hidden)
        }
        checkSearch("Composio")
        all["connect-apps.all"].firstMatch.tap()
        XCTAssertTrue(all["connect-apps.all-list"].firstMatch.waitForExistence(timeout: 6))
        XCTAssertTrue(active.waitForExistence(timeout: 8))
        shot("All Apps")
        checkSearch("All Apps")
        app.navigationBars.buttons["BackButton"].firstMatch.tap()
        XCTAssertTrue(all["connect-apps.home"].firstMatch.waitForExistence(timeout: 6))
        app.navigationBars.buttons["BackButton"].firstMatch.tap()
        XCTAssertTrue(options.waitForExistence(timeout: 6))

        // Hide only this pair of lists. More must keep its own field.
        guard !hidden else { return }
        app.navigationBars.buttons["BackButton"].firstMatch.tap()
        XCTAssertTrue(gear.wait(for: \.isHittable, toEqual: true, timeout: 6))
        gear.tap()
        app.buttons["settings.appearance-row"].firstMatch.tap()
        let picker = app.buttons["settings.page-action.connect-apps"].firstMatch
        revealPageAction(picker, in: app)
        XCTAssertEqual(picker.label, "Connect Apps")
        XCTAssertEqual(picker.value as? String, "Search apps")
        picker.tap()
        app.buttons["Hide field"].firstMatch.tap()
        app.buttons["settings.close"].firstMatch.tap()
        XCTAssertTrue(all["more.search.field"].firstMatch.waitForExistence(timeout: 6))
        apps.tap()
        openComposio()
        for list in ["connect-apps.home", "connect-apps.all-list"] {
            if list == "connect-apps.all-list" { all["connect-apps.all"].firstMatch.tap() }
            XCTAssertTrue(all[list].firstMatch.waitForExistence(timeout: 8))
            XCTAssertTrue(search.wait(for: \.isHittable, toEqual: true, timeout: 6))
            XCTAssertFalse(field.exists)
            checkDockRim(app, visible: false)
            shot(list + " with field hidden")
        }
    }
}
