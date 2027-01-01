import SwiftUI

/// Only summaries cross from the Mac. A server's URL path, credentials and command are never read back.
nonisolated struct HQMcpList: Sendable {
    struct Server: Identifiable, Sendable {
        let id: String
        let name: String
        let origin: String?
        let local: Bool
        let managed: Bool
        let bots: Set<String>
    }
    struct Bot: Identifiable, Sendable {
        let id: String
        let name: String
        let automatic: Bool
        let barred: Bool
    }
    let revision: String
    let servers: [Server]
    let bots: [Bot]

    init?(_ json: JSONValue) {
        guard let revision = json["revision"]?.nonEmptyString, let rows = json["servers"]?.array,
              let people = json["bots"]?.array else { return nil }
        self.revision = revision
        servers = rows.compactMap { row in
            guard let id = row["id"]?.nonEmptyString, let name = row["name"]?.nonEmptyString,
                  let transport = row["transport"]?.string, ["stdio", "http"].contains(transport),
                  let granted = row["bots"]?.array, let managed = row["managed"]?.bool else { return nil }
            return Server(id: id, name: name, origin: row["origin"]?.string, local: transport == "stdio",
                          managed: managed, bots: Set(granted.compactMap(\.string)))
        }
        bots = people.compactMap { row in
            guard let id = row["id"]?.nonEmptyString, let name = row["name"]?.nonEmptyString,
                  let automatic = row["automatic"]?.bool, let barred = row["barred"]?.bool else { return nil }
            return Bot(id: id, name: name, automatic: automatic, barred: barred)
        }
        guard servers.count == rows.count, bots.count == people.count else { return nil }
    }
}

struct HQMacMcpServers: View {
    let mac: HQMacApps
    @State private var current: HQMcpList?
    @State private var issue: String?
    @State private var editing: String?
    @State private var busy = false
    @State private var tested: String?
    @State private var tools: [String] = []
    @State private var news: HQMacAppsNews?
    @State private var pending = 0

    private var writable: Bool { mac.mac.changes("hq.mcp.change") }
    private var selected: HQMcpList.Server? { current?.servers.first { $0.id == editing } }

    var body: some View {
        if mac.mac.offers("hq.mcp.list") {
            Section {
                ForEach(current?.servers ?? []) { server in
                    Button { open(server.id) } label: {
                        ConnectorWayRow(title: server.name, detail: server.origin ?? hqText("Local program (stdio)"), symbol: "server.rack")
                    }.buttonStyle(.plain)
                }
                if current != nil && writable {
                    Button { open("new") } label: { Label(hqText("Add MCP server"), systemImage: "plus") }
                        .accessibilityIdentifier("hq-mac.mcp.add")
                }
                if let issue, editing == nil {
                    Text(issue).foregroundStyle(Color.hqRed)
                    Button(hqText("Try again")) { Task { await load() } }
                } else if current == nil { ProgressView() }
            } header: { HQSectionLabel { Text(hqText("MCP servers")) } }
              footer: { if !writable { HQSectionFooter { Text(HQMacAppsPages.readOnly) } } }
            .task {
                news = HQMacAppsNews(mac.mac) { await load() }
                await load()
            }
            .onDisappear { news = nil }
            .sheet(isPresented: Binding(get: { editing != nil }, set: { if !$0 { editing = nil } })) {
                NavigationStack {
                    if editing == "new" {
                        HQMacMcpAdd(busy: busy, issue: issue, close: { editing = nil }, save: send)
                    } else {
                        details
                    }
                }
                .interactiveDismissDisabled(busy)
            }
        }
    }

    private func open(_ id: String) {
        issue = nil
        tested = nil
        editing = id
    }

    @State private var removing = false
    private var details: some View {
        List {
            if let server = selected, let current {
                Section {
                    Text(server.origin ?? hqText("Local program (stdio)"))
                    if server.local {
                        Text(hqText("Add, test and enable local programs on your Mac.")).foregroundStyle(Color.hqLabel2)
                    } else if writable {
                        Button(hqText("Test connection")) { send(["op": "test", "id": .string(server.id)]) }
                    }
                    if tested == server.id {
                        Text(HQMacWords.fill("Connection verified. Tools found: %@", String(tools.count)))
                        ForEach(Array(tools.prefix(20)), id: \.self) { Text($0).font(Font.hq(.footnote)) }
                    }
                }
                Section {
                    ForEach(current.bots) { bot in
                        let granted = server.bots.contains(bot.id)
                        Toggle(isOn: Binding(get: { granted }, set: { on in
                            send(["op": "access", "id": .string(server.id), "agentId": .string(bot.id), "on": .bool(on)])
                        })) {
                            VStack(alignment: .leading) {
                                Text(bot.name)
                                Text(hqText(bot.automatic ? "This Bot auto-approves requests." : "Ask before each call"))
                                    .font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2)
                            }
                        }
                        .disabled(!writable || bot.barred || (server.local && !granted))
                        .accessibilityIdentifier("hq-mac.mcp.access." + bot.id)
                    }
                } header: { HQSectionLabel { Text(hqText("Bot access")) } }
                  footer: { HQSectionFooter {
                    Text(hqText("The server receives tool arguments. Results go to the Bot’s model. New access starts with the next reply.")
                         + (current.bots.contains(where: { $0.barred }) ? " " + hqText("Manage Bots with Full access on your Mac.") : ""))
                } }
                if writable && !server.managed && !server.local {
                    Button(hqText("Remove server"), role: .destructive) { removing = true }
                        .disabled(current.bots.contains { $0.barred && server.bots.contains($0.id) })
                        .confirmationDialog(HQMacWords.fill("Remove %@?", server.name), isPresented: $removing, titleVisibility: .visible) {
                            Button(hqText("Remove server"), role: .destructive) { send(["op": "remove", "id": .string(server.id)]) }
                        } message: { Text(hqText("HQ will forget this server and its credentials. All Bots lose access.")) }
                }
            } else { Text(hqText("MCP servers changed. Refresh and try again.")) }
            if busy { ProgressView() }
            if let issue { Text(issue).foregroundStyle(Color.hqRed) }
        }
        .hqGroupedPage()
        .disabled(busy)
        .navigationTitle(selected?.name ?? hqText("MCP servers"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) { Button(hqText("Done")) { editing = nil }.disabled(busy) }
        }
    }

    private func load() async {
        guard !busy else { return }
        pending += 1
        let ticket = pending
        do {
            let json = try await mac.mac.call("hq.mcp.list")
            guard !Task.isCancelled, ticket == pending else { return }
            guard let next = HQMcpList(json) else { throw mac.mac.misread }
            current = next
            issue = nil
        } catch { if !Task.isCancelled && ticket == pending { issue = HQMacWords.reason(error) } }
    }

    private func send(_ params: [String: JSONValue]) {
        guard !busy, writable, let revision = current?.revision else { return }
        pending += 1
        busy = true
        issue = nil
        Task {
            defer { busy = false }
            do {
                let json = try await mac.changeMcp(params.merging(["revision": .string(revision)]) { $1 })
                guard let value = HQMcpList(json) else { throw mac.mac.misread }
                current = value
                if let id = json["tested"]?["id"]?.string {
                    tested = id
                    tools = json["tested"]?["tools"]?.array?.compactMap(\.string) ?? []
                    editing = id
                } else if params["op"]?.string == "remove" { editing = nil }
            } catch where HQMacApps.isStopped(error) {
            } catch {
                // Never render a remote error that might quote a credential from the form.
                let message = params["op"]?.string == "add"
                    ? hqText("Couldn’t add this server. Check the address, token and approval on your Mac.") : HQMacWords.reason(error)
                if let json = try? await mac.mac.call("hq.mcp.list"), let value = HQMcpList(json) { current = value }
                issue = message
            }
        }
    }
}

private struct HQMacMcpAdd: View {
    let busy: Bool
    let issue: String?
    let close: () -> Void
    let save: ([String: JSONValue]) -> Void
    @State private var name = ""
    @State private var address = ""
    @State private var token = ""
    @State private var discard = false
    private var dirty: Bool { !name.isEmpty || !address.isEmpty || !token.isEmpty }

    var body: some View {
        Form {
            Section {
                TextField(hqText("Name"), text: $name)
                TextField(hqText("MCP address"), text: $address).keyboardType(.URL)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
                SecureField(hqText("Bearer token (optional)"), text: $token)
                    .textInputAutocapitalization(.never).autocorrectionDisabled()
            } footer: { HQSectionFooter {
                Text(hqText("Use HTTPS. Confirm on your Mac, where HQ keeps the token. Testing lists the tools without giving any Bot access."))
            } }
            if let issue { Text(issue).foregroundStyle(Color.hqRed) }
            if busy { ProgressView() }
        }
        .hqGroupedPage()   // [desktoplook] the page follows the skin
        .disabled(busy)
        .interactiveDismissDisabled(dirty || busy)
        .navigationTitle(hqText("Add MCP server"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) {
                Button(hqText("Cancel")) { if dirty { discard = true } else { close() } }.disabled(busy)
            }
            ToolbarItem(placement: .confirmationAction) {
                Button(hqText("Test and save")) {
                    save(["op": "add", "name": .string(name), "url": .string(address), "token": .string(token)])
                }.disabled(busy || name.isEmpty || !address.lowercased().hasPrefix("https://"))
            }
        }
        .confirmationDialog(hqText("Discard changes?"), isPresented: $discard, titleVisibility: .visible) {
            Button(hqText("Discard changes"), role: .destructive, action: close)
        }
    }
}
