import Foundation
import Testing
import UIKit
@testable import HermesHQNative

extension HQMacTests {
    @MainActor @Suite("HQ connector navigation", .serialized) struct Connectors {
        /// Exercise the final registry, including the OpenClaw transport filter that runs after
        /// M2Wiring. Checking the source factory alone would miss a disappearing destination.
        @Test(arguments: [false, true]) func moreSettingsAndPins(_ older: Bool) async throws {
            setenv("HQN_COMPOSIO_BASE", "http://127.0.0.1:9", 0)
            let mac = try await TalkingMac(extra: older ? [] : Apps.methods)
            let world = Apps.World()
            world.state.mutate { $0.configured = false }
            if !older { world.run(mac) }
            let client = mac.client()
            defer { client.shutdown(); mac.stop() }
            try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
            let chat = LiveChatSession(client: client, account: client.account, profile: "otto",
                                       storedSessionId: TalkingMac.chat, title: "otto", head: nil,
                                       cache: makeTempCache(), resolveSessionId: nil)
            let app = AppModel(testingThreadParent: chat, cacheDirectory: BotsTest.tempDirectory())
            let previous = M2Wiring.model
            M2Wiring.install(model: app)
            defer { if let previous { M2Wiring.install(model: previous) } }
            let host = UITabBarController()
            let pages = PagesTabs(services: app, makeChat: { _ in UIViewController() }, host: host)
            let rows = pages.moreSections(includingPinned: true).flatMap { $0.rows() }
            let id = ConnectAppsScreens.directoryID
            let matches = rows.filter { $0.id == id }
            let settings = SettingsDirectory(services: app).groups.flatMap(\.items).filter { $0 == .more(id) }
            #expect(!rows.contains { ["connectors", ComposioRow.id, "marketplace"].contains($0.id) })
            #expect(matches.count == (older ? 0 : 1))
            #expect(settings.count == matches.count)
            if older {
                #expect(HQMacConnectors.page(app) == nil)
                return
            }
            let row = try #require(matches.first)
            #expect(row.title == "Connectors")
            let page = try #require(row.make() as? ConnectAppsController)
            #expect(page.model.mac != nil && page.model.browseFirst)
            let pin = try #require(PagesTabs.pageTab(row, openClaw: true))
            #expect(pin.tabBarItem.title == hqText(row.title))
            #expect(TabChoice(tag: pin.tabBarItem.tag) == .page(id))
            #expect((pin.viewControllers.first as? ConnectAppsController)?.model.browseFirst == true)
            let keywords = MorePages.keywords(for: id)
            let shortcut = SettingsSearchEntry(id: "more:\(id)", label: row.title, context: "Connections",
                                               keywords: keywords, target: .root("more:\(id)"), isPage: true)
            for item in [MoreSearch.Item(id: id, title: row.title, keywords: keywords),
                         MoreSearch.Item(id: "tab-page-\(id)", title: row.title, keywords: keywords, tabPageID: id)] {
                for query in ["Connect Apps", "connector", "add connector", "notion", "Slack", "Composio", "integrations"] {
                    let results = MoreSearch.results(query: query, pages: [item], bots: [], sessions: [],
                                                     settings: [shortcut], actions: [])
                    #expect(results.flatMap(\.rows).map(\.id) == [item.id], "\(query) should open one destination")
                }
            }
            await page.model.start()
            #expect(page.model.phase == .setup)
            for slug in ["notion", "slack"] {
                let suggestions = ComposioFilters().suggestions(for: " \(slug.uppercased()) ")
                #expect(suggestions.first?.slug == slug)
            }
            #expect(mac.seen("hq.apps.catalog").isEmpty && mac.seen("hq.apps.setup").isEmpty)
            // The Mac can finish setup on another device. Search now needs its live project.
            world.state.mutate { $0.configured = true; $0.version += 1 }
            await page.model.start()
            let session = try #require(page.model.session)
            for slug in ["notion", "slack"] {
                let catalog = try await page.model.apps.toolkits(session: session.id, search: slug)
                #expect(catalog.items.map(\.slug) == [slug])
            }
            #expect(mac.seen("hq.apps.connect").isEmpty && mac.seen("hq.apps.access").isEmpty)
        }

        @Test func automaticApprovalIsPerBotAndNeverChangesTheGrant() throws {
            let status = try #require(HQMacAppsStatus([
                "configured": true, "revision": "s",
                "grants": [["agentId": "otto", "on": false, "autoApprove": true],
                           ["agentId": "wren", "on": true]],
            ]))
            #expect(status.automatic == ["otto"])
            #expect(status.grants == ["otto": false, "wren": true])
            let detail: JSONValue = [
                "revision": "d", "app": ["noAuth": false],
                "accounts": [["id": "work", "status": "ACTIVE"]],
                "permissions": [
                    ["agentId": "otto", "autoApprove": true, "accounts": [["id": "work", "mode": "read"]]],
                    ["agentId": "wren", "accounts": [["id": "work", "mode": "ask"]]],
                    ["agentId": "rook", "autoApprove": true, "all": true],
                ],
            ]
            let grant = try #require(HQAccountChoices(detail, revision: "s"))
            #expect(grant.automatic == Set(["otto", "rook"]))
            #expect(grant.options.first?.modes == ["otto": "read", "wren": "ask", "rook": "all"])
            #expect(HQMacConnectors.grantLabel(automatic: true) == hqText("Allow changes without asking"))
            #expect(HQMacConnectors.grantLabel(automatic: false) == hqText("Ask before changes"))
        }
    }
}
