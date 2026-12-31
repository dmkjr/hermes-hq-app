import Foundation
import Testing
@testable import HermesHQNative

/// One app list for Nous, the gateway's servers and Composio. The desktop's app-directory.test.ts has the same rules.
struct AppDirectoryTests {
    private let index = ["gmail": "Gmail", "github": "GitHub", "gitlab": "GitLab", "googlecalendar": "Google Calendar", "slack": "Slack",
                         "linear": "Linear", "notion": "Notion", "notion_mcp": "Notion MCP"]
    private var slugs: [String: String] { AppDirectory.slugs(index) }
    private func find(_ input: AppDirectory.Input, _ id: String) -> [AppEntry] {
        AppDirectory.merge(input, index: index, slugs: slugs).filter { $0.appID == id }
    }
    private func preset(_ name: String, transport: String = "http", requires: [JSONValue] = [], installed: Bool = false) throws -> AppPreset {
        try #require(AppPreset(["name": .string(name), "description": "About", "transport": .string(transport),
                                "requires": .array(requires), "installed": .bool(installed)]))
    }

    @Test func eachProviderHasItsOwnConnectionAndAliasesStayTogether() throws {
        let rows = find(.init(presets: [try preset("linear")]), "linear")
        #expect(Set(rows.map(\.id)) == ["hermes-linear", "composio-linear"])
        #expect(find(.init(), "linear").map(\.setup) == [true])
        #expect(find(.init(composioReady: true), "linear").map(\.setup) == [false])
        #expect(find(.init(presets: [try preset("google_calendar_mcp")]), "googlecalendar").count == 2)
        #expect(find(.init(), "notion").map(\.name) == ["Notion"])
    }

    @Test func aServerThatNeedsKeysOrACommandIsNotOneTap() throws {
        #expect(find(.init(presets: [try preset("studio_notes", requires: ["TOKEN"])]), "studionotes").isEmpty)
        #expect(find(.init(presets: [try preset("studio_notes", transport: "stdio")]), "studionotes").isEmpty)
        #expect(find(.init(presets: [try preset("studio_notes")]), "studionotes").count == 1)
    }

    @Test func serversABotAlreadyHasShowWithoutPresets() throws {
        func server(_ name: String, transport: String = "http", enabled: Bool = true, source: String = "config", status: String = "connected") -> McpServer {
            McpServer(name: name, transport: transport, enabled: enabled, source: source, plugin: nil, status: status, tools: 3)
        }
        let servers = [server("linear"), server("studio_notes", transport: "stdio"), server("notion", status: "needs_auth"),
                       server("stripe", enabled: false), server("composio"), server("plugin_demo", source: "plugin")]
        let rows = AppDirectory.merge(.init(servers: servers, composio: false), index: index, slugs: slugs)
        let states = Dictionary(uniqueKeysWithValues: rows.map { ($0.slug, $0.state) })
        #expect(states == ["linear": .connected, "studio_notes": .connected, "notion": .attention, "stripe": .off])
        #expect(AppDirectory.merge(.init(presets: [try preset("linear")], servers: [server("linear")], composio: false),
                                   index: index, slugs: slugs).count == 1)
    }

    @Test func aGatewayWithoutComposioListsOnlyItsOwnApps() throws {
        #expect(AppDirectory.merge(.init(presets: [try preset("linear")], composio: false), index: index, slugs: slugs).map(\.id) == ["hermes-linear"])
    }

    @Test func searchPutsNamesFirst() {
        let apps = AppDirectory.merge(.init(composioReady: true), index: index, slugs: slugs)
        #expect(AppDirectory.search(apps, "git").first?.appID == "github")
        #expect(AppDirectory.search(apps, "no such app anywhere").isEmpty)
        #expect(AppDirectory.popular(apps, 3).map(\.id) == ["composio-gmail", "composio-googlecalendar", "composio-notion"])
    }

    @Test func sharedSearchKeepsBothAccountsAndPrioritizesRepairs() {
        let nous = AppEntry(appID: "gmail", source: .nous, slug: "gmail", name: "Gmail", about: "", state: .connected)
        var project = nous
        project.source = .composio
        project.state = .attention
        let entries = [nous, project]
        #expect(AppDirectory.mine(entries).map(\.id) == ["composio-gmail", "nous-gmail"])
        // Providers answer in any order, so two connections in the same state keep one order.
        var working = project
        working.state = .connected
        #expect(AppDirectory.mine([nous, working]) == AppDirectory.mine([working, nous]))
        #expect(AppDirectory.oneEach(entries) == entries)
        let matches = AppDirectory.search(entries, "gmail")
        #expect(matches.map(\.id) == ["nous-gmail", "composio-gmail"])
        #expect(AppDirectory.search(entries, "composio") == [project])
        var expired = nous
        expired.state = .attention
        project.state = .connected
        #expect(AppDirectory.search([expired, project], "gmail").first == project)
    }

    @Test func aSignInLinkNamesAnAppOnlyWhenItIsCertain() {
        let link = "https://connect.composio.dev/link/lk_demo"
        func apps(_ text: String) -> [String?] { AppDirectory.signInLinks(text, index: index, slugs: slugs).map(\.slug) }
        #expect(apps("Your calendar is missing. [Connect Google Calendar](\(link))") == ["googlecalendar"])
        #expect(apps("Only Gmail is connected, not Slack. [Connect it here](\(link))") == [nil])
        #expect(apps("[Gmail](\(link)1) and [Slack](\(link)2)") == ["gmail", "slack"])
        #expect(apps("Read https://connect.composio.dev/docs").isEmpty)
        #expect(apps("https://connect.composio.dev.example.com/link/x").isEmpty)
    }
}

/// The chat's connection card. The desktop's connection-cards.test.ts has the same rules.
@MainActor struct ConnectionCardTests {
    private func payload(_ seq: Int, state: String = "pending", link: String? = nil, settled: Bool? = nil, id: String = "op-1") -> JSONValue {
        var target: [String: JSONValue] = ["name": "google_calendar", "kind": "connector", "action": "connect", "state": .string(state),
                                           "display": "Google Calendar",
                                           "required_env": [["name": "TOKEN", "required": true, "secret": true, "default": ""]]]
        if let link { target["connect_url"] = .string(link) }
        var body: [String: JSONValue] = ["op_id": .string(id), "seq": .number(Double(seq)), "deadline_at": .number(Date().timeIntervalSince1970 + 600),
                                         "targets": [.object(target)]]
        if let settled { body["settled"] = .bool(settled) }
        return .object(body)
    }

    @Test func aRequestOpensUpdatesAndSettles() throws {
        let cards = ConnectionCards()
        #expect(cards.receive("connection.request", session: "s1", payload: payload(1)) == nil)
        #expect(cards.ask(for: ["s2"]) == nil)
        _ = cards.receive("connection.update", session: "s1", payload: payload(3, state: "initiated", link: "https://example.com/sign-in"))
        #expect(cards.ask(for: ["s1"])?.targets.first?.link?.host == "example.com")
        // A replay of the first request is older than what is shown.
        _ = cards.receive("connection.request", session: "s1", payload: payload(1))
        #expect(cards.ask(for: ["s1"])?.seq == 3)
        #expect(cards.receive("connection.update", session: "s1", payload: payload(4, state: "connected", settled: true)) == ["Google Calendar"])
        #expect(cards.ask(for: ["s1"]) == nil)
    }

    @Test func aResumeNamesTheOneOpenRequest() {
        let cards = ConnectionCards()
        _ = cards.receive("connection.request", session: "s1", payload: payload(1))
        cards.restore(session: "s1", pending: payload(2, id: "op-2"))
        #expect(cards.ask(for: ["s1"])?.id == "op-2")
        cards.restore(session: "s1", pending: .null)
        #expect(cards.sessions.isEmpty)
        // A page's own account sign-in is not a chat's card.
        _ = cards.receive("connection.update", session: "s1", payload: payload(2))
        #expect(cards.sessions.isEmpty)
    }

    @Test func anExpiredRequestAndAnUnsafeLinkAreNotShown() throws {
        let cards = ConnectionCards()
        _ = cards.receive("connection.request", session: "s1", payload: payload(1, link: "javascript:alert(1)"))
        #expect(cards.ask(for: ["s1"])?.targets.first?.link == nil)
        #expect(cards.ask(for: ["s1"], now: Date().addingTimeInterval(601)) == nil)
    }

    @Test func anAnswerSendsOnlyWhatWasAsked() throws {
        let ask = try #require(ConnectionAsk(payload(1)))
        let call = try #require(ask.call(.approve("google_calendar", env: ["TOKEN": "abc", "OTHER": "no"]), session: "s1", profile: "otto"))
        #expect(call.method == "connection.respond")
        #expect(call.params["owner"]?["session_id"]?.string == "s1")
        #expect(call.params["profile"]?.string == "otto")
        let row = call.params["result"]?["targets"]?.array?.first
        #expect(row?["status"]?.string == "approved")
        #expect(row?["env"]?.object?.keys.sorted() == ["TOKEN"])
        #expect(ask.call(.skip("slack"), session: "s1", profile: nil) == nil)
        let again = try #require(ask.call(.retry("google_calendar"), session: "s1", profile: nil))
        #expect(again.method == "connectors.connect")
        #expect(again.params["reconnect"]?.bool == true)
    }

    @Test func aResumeCarriesThePendingRequest() throws {
        let events = OpenRequestsIntercept.events(method: "session.resume", params: [:], result: ["session_id": "s1", "pending_connection": payload(2)], epoch: 1)
        #expect(events.last?.payload["pending_connection"]?["op_id"]?.string == "op-1")
        let quiet = OpenRequestsIntercept.events(method: "session.events.since", params: ["session_id": "s1"], result: ["events": []], epoch: 1)
        #expect(quiet.last?.payload["pending_connection"] == nil)
    }
}
