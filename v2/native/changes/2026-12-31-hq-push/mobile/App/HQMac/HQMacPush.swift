// A separate opt-in for each paired Mac. No sharing a token just because alerts are allowed on another account.
// The app's regular notification extension opens these boxes and verifies the owner before routing a tap.
import SwiftUI
import UIKit
import UserNotifications

@MainActor enum HQMacPush {
    static let method = "hq.phone.push"
    static let kinds = ["turnDone", "turnError", "approval", "input", "backgroundDone"]
    private static var generations: [String: UUID] = [:]
    private final class Paired {
        weak var client: OpenClawGatewayClient?
        init(_ mac: HQMacBots) { client = mac.client }
    }
    private static var active: [String: Paired] = [:]

    static func offered(_ services: any AppServices) -> Bool {
        guard let model = services as? AppModel, let mac = HQMacBots(model.client) else { return false }
        if mac.offers(method) { return true }
        guard let owner = owner(model) else { return false }
        return selection(owner) != nil
    }

    static func owner(_ model: AppModel) -> String? {
        guard let account = model.account, account.isHQ, let saved = model.signIn.store.stored(account) else { return nil }
        return PushPolicy.owner(url: saved.url, username: saved.username)
    }

    static func setting(_ owner: String) -> String { "hq.mac.alerts." + owner }
    static func selection(_ owner: String, defaults: UserDefaults = .standard) -> [String]? {
        defaults.stringArray(forKey: setting(owner)).map { values in kinds.filter(values.contains) }
    }

    /// A valid HQ chat key, including a scheduled run. This never broadens a link, Share or Shortcuts.
    nonisolated static func valid(_ session: String, profile: String) -> Bool {
        let prefix = "agent:" + profile + ":"
        return ShareRules.validOpenClawAgentID(profile) && session.hasPrefix(prefix) && session.count > prefix.count
            && session.utf8.count <= 512 && session.range(of: "^[a-zA-Z0-9_.:-]+\\z", options: .regularExpression) != nil
    }

    /// Called only after PushSeal.trustedOpened has matched the account to its own Keychain key.
    static func target(_ info: [AnyHashable: Any]) -> (session: String, profile: String?)? {
        guard let remote = info["dispatch"] as? [String: Any], remote["hqMac"] as? Bool == true,
              let session = remote["session"] as? String, let profile = remote["profile"] as? String,
              valid(session, profile: profile) else { return nil }
        return (session, profile)
    }

    static func accepts(_ info: [AnyHashable: Any], defaults: UserDefaults = .standard) -> Bool {
        guard let remote = info["dispatch"] as? [String: Any] else { return false }
        guard remote["hqMac"] as? Bool == true else { return NotificationPrefs.load(defaults).enabled }
        guard let owner = NotificationRules.account(info), let kind = remote["kind"] as? String,
              selection(owner, defaults: defaults)?.contains(kind) == true else { return false }
        return target(info) != nil
    }

    /// The handshake is checked before any registration. Renew on a foreground return and whenever APNs rotates its token.
    static func refresh(_ model: AppModel) {
        guard let owner = owner(model), selection(owner) != nil, let mac = HQMacBots(model.client), mac.offers(method) else { return }
        Task { _ = await sync(owner, mac: mac) }
    }
    static func rotated() {
        for (owner, paired) in active {
            guard let mac = HQMacBots(paired.client), !mac.client.isShutDown, selection(owner) != nil else { continue }
            Task { _ = await sync(owner, mac: mac) }
        }
    }
    static func leave(_ owner: String, mac: HQMacBots?) async {
        guard selection(owner) != nil else { return }
        generations[owner] = nil
        let existing = HQMacBots(active.removeValue(forKey: owner)?.client)
        UserDefaults.standard.removeObject(forKey: setting(owner))
        PushSealKeys.remove(owner)
        guard let client = mac ?? existing, !client.client.isShutDown, client.offers(method) else { return }
        await PushRegistrar.withBudget(seconds: 3) { _ = try? await client.ask(method, ["on": false]) }
    }

    static func registration(_ owner: String, token: String, key: Data, environment: String, enabled: [String]) -> [String: JSONValue] {
        ["on": true, "token": .string(token), "account": .string(owner), "secret": .string(key.base64EncodedString()),
         "kinds": .array(enabled.map(JSONValue.string)), "environment": .string(environment),
         "language": .string(hqText("Notifications") == "Notifications" ? "en" : "zh")]
    }

    /// Only an explicit tap may ask for permission. If offline during an opt-out, keep an empty selection until
    /// the Mac acknowledges it. Discard the local key at once, so old alerts cannot open anything.
    static func sync(_ owner: String, mac: HQMacBots, prompting: Bool = false) async -> String? {
        guard let wanted = selection(owner) else { return nil }
        let generation = UUID()
        generations[owner] = generation
        active[owner] = Paired(mac)
        let center = UNUserNotificationCenter.current()
        let status = await center.notificationSettings().authorizationStatus
        var allowed = status == .authorized || status == .provisional || status == .ephemeral
        if !wanted.isEmpty && prompting && status == .notDetermined {
            allowed = (try? await center.requestAuthorization(options: [.alert, .sound, .badge])) == true
        }
        guard generations[owner] == generation else { return nil }
        let on = !wanted.isEmpty && allowed
        let params: [String: JSONValue]
        let unavailable = hqText("This device couldn’t set up notifications. Try again.")
        if on {
            guard PushRegistrar.available, let token = await PushRegistrar.shared.deviceToken() else { return unavailable }
            guard generations[owner] == generation else { return nil }
            guard let key = PushSealKeys.key(for: owner) else { return unavailable }
            params = registration(owner, token: token, key: key, environment: PushRegistrar.shared.environment, enabled: wanted)
        } else {
            params = ["on": false]
            PushSealKeys.remove(owner)
        }
        do {
            guard !mac.client.isShutDown, mac.offers(method) else { return HQMacWords.unreachable }
            let reply = try await mac.ask(method, params)
            guard generations[owner] == generation else { return nil }
            guard reply["on"]?.bool == on else { return unavailable }
            if wanted.isEmpty {
                active[owner] = nil
                generations[owner] = nil
                UserDefaults.standard.removeObject(forKey: setting(owner))
            }
            return !wanted.isEmpty && !allowed ? hqText("Allow notifications for HQ in Settings.") : nil
        } catch { return HQMacWords.reason(error) }
    }
}

struct HQMacPushPage: View {
    let mac: HQMacBots
    let owner: String
    @State private var enabled: [String] = []
    @State private var changing = false
    @State private var issue: String?
    @State private var denied = false

    static func make(_ model: AppModel) -> UIViewController? {
        guard let mac = HQMacBots(model.client), let owner = HQMacPush.owner(model) else { return nil }
        return SettingsPageController(title: hqText("Notifications"), HQMacPushPage(mac: mac, owner: owner))
    }

    var body: some View {
        List {
            Section {
                if mac.offers(HQMacPush.method) || HQMacPush.selection(owner) != nil {
                    SwitchRow(title: hqText("Alerts from this Mac"), isOn: Binding(get: { !enabled.isEmpty }, set: {
                        change($0 ? HQMacPush.kinds : [])
                    }), disabled: changing).accessibilityIdentifier("hq-mac.push")
                } else {
                    Text(mac.client.connectionState == .ready ? HQMacOlder.words : HQMacWords.unreachable)
                }
                if changing { ProgressView() }
                if let issue { Text(issue).foregroundStyle(Color.hqLabel2) }
                if denied {
                    Button(hqText("Open Settings")) {
                        if let url = URL(string: UIApplication.openNotificationSettingsURLString) { UIApplication.shared.open(url) }
                    }
                } else if issue != nil {
                    Button(hqText("Try Again")) { change(enabled) }.disabled(changing)
                }
            } footer: { HQSectionFooter {
                Text(hqText("Get alerts even when HQ is closed here. Keep HQ open on your Mac. HQ’s relay and Apple receive a device token and encrypted alerts, never your messages. Open HQ to answer."))
            } }
            if !enabled.isEmpty {
                Section {
                    ForEach(HQMacPush.kinds, id: \.self) { kind in
                        SwitchRow(title: label(kind), isOn: Binding(get: { enabled.contains(kind) }, set: { on in
                            change(on ? enabled + [kind] : enabled.filter { $0 != kind })
                        }), disabled: changing).accessibilityIdentifier("hq-mac.push." + kind)
                    }
                } header: { HQSectionLabel { Text(hqText("Notify Me About")) } }
            }
        }
        .settingsList().hqMacSettingsRows()
        .task { await read() }
        .onReceive(NotificationCenter.default.publisher(for: UIApplication.didBecomeActiveNotification)) { _ in
            Task { await read() }
        }
    }
    private func label(_ kind: String) -> String {
        switch kind {
        case "turnDone": hqText("Replies")
        case "turnError": hqText("Failed replies and schedules")
        case "approval": hqText("Approval requests")
        case "input": hqText("Questions")
        default: hqText("Finished schedules")
        }
    }
    private func read() async {
        guard !changing else { return }
        enabled = HQMacPush.selection(owner) ?? []
        denied = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .denied
        if !enabled.isEmpty && denied { issue = hqText("Allow notifications for HQ in Settings.") }
        else if HQMacPush.selection(owner) != nil { issue = await HQMacPush.sync(owner, mac: mac) }
    }
    private func change(_ new: [String]) {
        guard !changing, !mac.client.isShutDown else { issue = HQMacWords.unreachable; return }
        changing = true
        enabled = new
        UserDefaults.standard.set(new, forKey: HQMacPush.setting(owner))
        Task {
            issue = await HQMacPush.sync(owner, mac: mac, prompting: true)
            denied = await UNUserNotificationCenter.current().notificationSettings().authorizationStatus == .denied
            changing = false
        }
    }
}
