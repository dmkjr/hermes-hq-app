import SwiftUI

enum HQMessagingService: String, CaseIterable, Identifiable {
    case slack = "Slack", telegram = "Telegram", discord = "Discord", whatsapp = "WhatsApp"
    var id: String { rawValue.lowercased() }

    static func matching(_ query: String) -> [Self] {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        return allCases.filter { text.isEmpty || $0.rawValue.localizedCaseInsensitiveContains(text)
            || hqText("Messaging").localizedCaseInsensitiveContains(text) || "messaging".localizedCaseInsensitiveContains(text) }
    }
    var instructions: String {
        switch self {
        case .slack: hqText("Turn on Socket Mode and subscribe to message.im or the message events for your channel. Use an app token with connections:write.")
        case .telegram: hqText("Create a dedicated bot with BotFather. Remove any webhook and stop other polling clients.")
        case .discord: hqText("Invite your bot with permission to view and send messages and read history. Enable Message Content Intent.")
        case .whatsapp: hqText("Forward HTTPS to http://127.0.0.1:18936/whatsapp on the computer running HQ. Subscribe to messages in Meta after enabling replies.")
        }
    }
}

/// Both phases of Connectors use the same sheet. Its drafts stay on this device until a confirmed request.
struct HQMessagingRows: View {
    let mac: HQMacApps
    let query: String
    @State private var selected: HQMessagingService?

    var body: some View {
        let services = HQMessagingService.matching(query)
        if !services.isEmpty && mac.mac.offers("hq.channels.list") && mac.mac.offers("hq.channels.change") {
            Section {
                ForEach(services) { service in
                    Button { selected = service } label: {
                        ConnectorWayRow(title: service.rawValue, detail: hqText("Automatic replies"), symbol: "bubble.left.and.bubble.right")
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("hq-mac.messaging." + service.id)
                }
            } header: { HQSectionLabel { Text(hqText("Messaging")) } }
              footer: { HQSectionFooter { Text(hqText("Connect directly with a dedicated account. No Composio key needed.")) } }
            .sheet(item: $selected) { service in
                NavigationStack { HQMessagingSetup(mac: mac, service: service) }
            }
        }
    }
}

private struct HQMessagingSetup: View {
    let mac: HQMacApps
    let service: HQMessagingService
    @Environment(\.dismiss) private var dismiss
    @State private var status: JSONValue?
    @State private var bot = ""
    @State private var draft: [String: String] = [:]
    @State private var oauth = false
    @State private var installed = false
    @State private var busy = false
    @State private var removing = false
    @State private var issue: String?

    private var bots: [JSONValue] { status?["bots"]?.array ?? [] }
    private var route: JSONValue? {
        status?["routes"]?.array?.first { $0["agentId"]?.string == bot && $0["provider"]?.string == service.id }
    }
    private var eligible: Bool { bots.first { $0["id"]?.string == bot }?["eligible"]?.bool == true }
    private var room: String { draft["room"]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" }
    private var senders: String { draft["senders"]?.trimmingCharacters(in: .whitespacesAndNewlines) ?? "" }
    private var locked: Bool { !mac.mac.changes("hq.channels.change") }
    private func state(_ row: JSONValue) -> String {
        switch row["state"]?.string {
        case "starting": hqText("Connecting…")
        case "listening": hqText("Listening for messages")
        case "retrying": hqText("Reconnecting…")
        default: hqText("Paused")
        }
    }

    var body: some View {
        Form {
            if busy { ProgressView() }
            if let issue {
                Section {
                    Text(issue).foregroundStyle(Color.hqRed)
                    Button(hqText("Refresh")) { Task { await load() } }
                }
            }
            if status != nil {
                Section {
                    Picker(hqText("Bot"), selection: $bot) {
                        ForEach(bots.indices, id: \.self) { index in
                            Text(verbatim: bots[index]["name"]?.string ?? "").tag(bots[index]["id"]?.string ?? "")
                        }
                    }
                    .onChange(of: bot) { _, _ in reset() }
                } footer: { HQSectionFooter { Text(service.instructions) } }
                if locked { Text(HQMacAppsPages.readOnly) }
                if let route {
                    Section {
                        Text(state(route))
                        if route["failed"]?.bool == true { Text(hqText("A reply failed. Check permissions and refresh.")) }
                        Text(verbatim: (route["senders"]?.array ?? []).compactMap(\.string).joined(separator: ", "))
                        Text(route["room"]?.nonEmptyString ?? hqText("Direct messages only"))
                        Button(hqText("Disconnect"), role: .destructive) { removing = true }
                            .disabled(locked)
                            .confirmationDialog(hqText("Stop replies and remove these credentials from HQ?"),
                                                isPresented: $removing, titleVisibility: .visible) {
                                Button(hqText("Disconnect"), role: .destructive) { change("remove") }
                            }
                    } header: { HQSectionLabel { Text(hqText("Automatic replies")) } }
                } else if !eligible {
                    Text(hqText("Choose a Bot with Ask first access."))
                } else if !locked {
                    setup
                }
            }
        }
        .hqGroupedPage()   // [desktoplook] the page follows the skin
        .disabled(busy)
        .navigationTitle(service.rawValue)
        .navigationBarTitleDisplayMode(.inline)
        .interactiveDismissDisabled(busy)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button(hqText("Done")) { dismiss() }.disabled(busy) }
            ToolbarItem(placement: .primaryAction) {
                Button { Task { await load() } } label: { Label(hqText("Refresh"), systemImage: "arrow.clockwise") }.disabled(busy)
            }
        }
        .task { await load() }
    }

    @ViewBuilder private var setup: some View {
        Section {
            field("senders", service == .whatsapp ? "Allowed phone numbers with country code, digits only" : "Allowed sender IDs", secure: false)
            if service != .whatsapp { field("room", "Group or channel ID, blank for direct messages only", secure: false) }
        } footer: { HQSectionFooter {
            Text(hqText("Use only trusted sender IDs, separated by commas. They can ask this Bot to use its files and tools. Replies go back automatically while HQ is running."))
            if !room.isEmpty { Text(hqText("Everyone in this conversation can see replies.")) }
        } }
        Section {
            if service == .slack {
                Toggle(hqText("Install with Slack"), isOn: $oauth).onChange(of: oauth) { _, _ in
                    draft = ["room": room, "senders": senders]
                    installed = false
                }
                if oauth {
                    Text(hqText("Use your Slack app’s registered HTTPS redirect. After installing, paste the full returned URL here within 10 minutes."))
                    field("clientId", "Slack client ID", secure: false)
                    field("redirect", "Registered HTTPS redirect URL", secure: false)
                    Button(hqText("Open Slack")) { change("install") }.disabled(senders.isEmpty)
                    if installed {
                        field("callback", "Returned URL")
                        field("clientSecret", "Slack client secret")
                    }
                }
                field("appToken", "Socket Mode app token")
            }
            if !oauth { field("token", service == .whatsapp ? "Cloud API access token" : "Bot token") }
            if service == .whatsapp {
                field("phoneId", "Business phone number ID", secure: false)
                field("appSecret", "Meta app secret")
                field("verifyToken", "Webhook verification token (16–128 letters, digits, - or _)")
            }
        } footer: { HQSectionFooter { Text(hqText("Credentials stay encrypted on the computer running HQ.")) } }
        Button(hqText("Enable automatic replies")) { change("enable") }
            .disabled(senders.isEmpty || (oauth && !installed))
            .accessibilityIdentifier("hq-mac.messaging.enable")
    }

    private func field(_ key: String, _ title: String, secure: Bool = true) -> some View {
        let value = Binding(get: { draft[key] ?? "" }, set: { draft[key] = $0 })
        return VStack(alignment: .leading) {
            Text(hqText(title)).font(Font.hq(.subheadline))
            Group {
                if secure { SecureField(hqText(title), text: value) }
                else { TextField(hqText(title), text: value) }
            }
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .privacySensitive(secure)
            .accessibilityIdentifier("hq-mac.messaging." + key)
        }
    }
    private func reset() {
        draft = [:]
        oauth = false
        installed = false
        issue = nil
    }
    private func load() async {
        guard !busy else { return }
        busy = true
        defer { busy = false }
        do {
            let next = try await mac.mac.call("hq.channels.list")
            guard next["revision"]?.nonEmptyString != nil, let rows = next["bots"]?.array else { throw mac.mac.misread }
            status = next
            if !rows.contains(where: { $0["id"]?.string == bot }) { bot = rows.first?["id"]?.string ?? "" }
            issue = nil
        } catch { issue = HQMacWords.reason(error) }
    }
    private func change(_ action: String) {
        guard !busy, !locked, !bot.isEmpty, let revision = status?["revision"]?.nonEmptyString else { return }
        var params: [String: JSONValue] = ["action": .string(action), "agentId": .string(bot),
                                          "provider": .string(service.id), "revision": .string(revision)]
        if action != "remove" {
            params["senders"] = .string(senders)
            params["room"] = .string(room)
            let fields = action == "install" ? ["clientId", "redirect"] : ["token", "appToken", "callback", "clientSecret", "phoneId", "appSecret", "verifyToken"]
            for key in fields { if let value = draft[key] { params[key] = .string(value) } }
        }
        busy = true
        issue = nil
        Task {
            defer { busy = false }
            do {
                let answer = try await mac.changeMessaging(params)
                if action == "install" {
                    guard let raw = answer["url"]?.string, raw.hasPrefix("https://slack.com/oauth/v2/authorize?"),
                          let url = URL(string: raw) else { throw mac.mac.misread }
                    installed = true
                    LinkOpener.openOutside(url)
                } else {
                    status = answer
                    reset()
                }
            } catch where HQMacApps.isStopped(error) {
            } catch {
                if action == "enable" { installed = false }
                issue = HQMacWords.reason(error)
            }
        }
    }
}
