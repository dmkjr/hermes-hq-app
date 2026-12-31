import Foundation
import Testing
@testable import HermesHQNative

/// The big connector list. The desktop's connector-directory.test.ts has the same rules.
struct ConnectorDirectoryTests {
    private let rows = [
        CommunityConnector(name: "Hotel Prices", about: "Compare hotels and find a cheap room", url: "https://hotels.example.com/mcp",
                           icon: "https://hotels.example.com/icon.png"),
        CommunityConnector(name: "Room Finder", about: "Cheap rooms near you", url: "https://rooms.example.com/mcp"),
        CommunityConnector(name: "Notes", about: "Keep notes", url: "https://notes.example.com/mcp"),
    ]
    private let index = ["gmail": "Gmail", "canva": "Canva", "github": "GitHub", "notion": "Notion"]
    private func merge(_ input: AppDirectory.Input) -> [AppEntry] {
        AppDirectory.merge(input, index: index, slugs: AppDirectory.slugs(index))
    }

    @Test func aTaskFindsConnectorsWithTheBestMatchFirst() {
        let list = ConnectorIndex(rows)
        #expect(ConnectorIndex.searchWords("find me cheap hotels") == ["hotel"])
        #expect(list.search("find me a hotel room", limit: 10).rows.map(\.name) == ["Hotel Prices", "Room Finder"])
        #expect(list.search("zzz", limit: 10).total == 0)
        #expect(list.search("  ", limit: 10).total == 0)
        let one = list.search("rooms", limit: 1)
        #expect(one.rows.count == 1 && one.total == 2)
        #expect(list.connector(at: "https://notes.example.com/mcp/")?.name == "Notes")
    }

    @Test func aConnectorNeverTakesTheNameOfAKnownAppOrAnExistingServer() {
        func name(_ name: String, _ url: String, taken: [String] = []) -> String {
            ConnectorIndex.serverName(name, url: url, taken: taken) { $0 == "gmail" }
        }
        #expect(name("Hotel Prices", "https://x.example.com/mcp") == "hotel_prices")
        #expect(name("Hotel Prices", "https://x.example.com/mcp", taken: ["Hotel_Prices"]) == "hotel_prices_2")
        #expect(name("Gmail", "https://mcp.mail.example.com/mcp") == "mail_example_com")
        #expect(name("酒店", "https://hotels.example.com/mcp") == "hotels_example_com")
        #expect(ConnectorIndex.isKnownApp("gmail", slugs: [:]))
        #expect(ConnectorIndex.isKnownApp("canva", slugs: [:]))
        #expect(!ConnectorIndex.isKnownApp("hotelprices", slugs: [:]))
    }

    @Test func theBundledListOpensAndSearchesQuickly() throws {
        let clock = ContinuousClock()
        var list: ConnectorIndex?
        let opened = clock.measure { list = ConnectorIndex.bundled() }
        let found = try #require(list)
        #expect(found.rows.count > 30_000)
        #expect(found.rows.allSatisfy { $0.url.hasPrefix("https://") })
        #expect(found.rows.filter { $0.icon.hasPrefix("https://") }.count > found.rows.count * 8 / 10)
        var hotels: [CommunityConnector] = []
        let searched = clock.measure { hotels = found.search("find cheap hotels", limit: 60).rows }
        #expect(hotels.count == 60)
        #expect(hotels.prefix(10).allSatisfy { ($0.name + $0.about + $0.host).localizedCaseInsensitiveContains("hotel") })
        print("connector list: opened in \(opened), searched in \(searched)")
        #expect(searched < .seconds(1))
    }

    @Test func aBlockedSiteIsLeftOut() throws {
        let file = Data(#"{"apps":[["One","a","https://mcp.bad.example/mcp"],["Two","b","https://good.example/mcp",1]]}"#.utf8)
        #expect(try #require(ConnectorIndex.read(file, blocked: ["bad.example"])).rows.map(\.name) == ["Two"])
    }

    @Test func pickedAppsConnectDirectlyAndAnAppIsListedOnce() throws {
        let canva = try #require(PickedConnectors.shared.apps.first { $0.slug == "canva" })
        let apps = merge(.init(picked: [canva]))
        let one = AppDirectory.oneEach(apps).filter { $0.appID == "canva" }
        #expect(one.map(\.id) == ["hermes-canva"])
        #expect(one.first?.via == "Picked by HQ")
        #expect(AppDirectory.otherWays(apps, one[0]).map(\.id) == ["composio-canva"])
        // Apps that need a project key come after the ones that don't.
        #expect(AppDirectory.popular(apps, 1).map(\.id) == ["hermes-canva"])
    }

    @Test func aServerFromTheListKeepsItsNameAndSaysWhoRunsIt() throws {
        let server = McpServer(name: "hotel_prices", transport: "http", enabled: true, source: "config", plugin: nil, status: "connected",
                               tools: 3, url: rows[0].url)
        let app = try #require(merge(.init(servers: [server], composio: false, community: ["hotel_prices": rows[0]])).first)
        #expect(app.name == "Hotel Prices" && app.via == "Community" && app.host == "hotels.example.com" && app.state == .connected)
        #expect(app.explanation(bot: "Otto").contains("nobody at HQ has reviewed it"))
        let fresh = AppDirectory.community(rows[0])
        #expect(fresh.id == "community-" + rows[0].url)
        #expect(AppDirectory.ideas([app], 4).isEmpty)
        #expect(app.logo == rows[0].icon && app.logoKey == rows[0].url && fresh.logoKey == rows[0].url)
        // Without a picture of its own it shows its first letter, and nothing is looked up.
        #expect(AppDirectory.community(rows[1]).logoKey == nil)
        let own = McpServer(name: "studio_notes", transport: "http", enabled: true, source: "config", plugin: nil, status: "connected",
                            tools: 3, url: "https://studio.example.com/mcp")
        #expect(merge(.init(servers: [own], composio: false)).first?.logoKey == nil)
        #expect(merge(.init()).first { $0.appID == "gmail" }?.logoKey == "gmail")
    }
}
