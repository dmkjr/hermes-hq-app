import UIKit

/// These transient shortcuts belong to the current gateway and stay out of the tab registry.
@MainActor final class MoreUpdates {
    /// Reuse OpenClaw update probe results across tab switches within this TTL.
    static let cacheTTL: TimeInterval = 300
    private var visible = false
    private var probe: Task<Void, Never>?
    private weak var clawClient: (any GatewayClient)?
    private var handshake: OpenClawHandshakeInfo?
    private var lastProbeAt: Date?
    private var gatewayUpdate = false
    private var pluginCount = 0

    func setVisible(_ visible: Bool) {
        self.visible = visible
        if !visible {
            // Cancel only any in-flight probe; retain cached update results across tab switches.
            probe?.cancel()
            probe = nil
        }
    }

    private func reset() {
        probe?.cancel()
        probe = nil
        clawClient = nil
        handshake = nil
        lastProbeAt = nil
        gatewayUpdate = false
        pluginCount = 0
    }

    // More reloads when a connection finishes negotiating. Read once per visible
    // connection (and reuse across tab switches within `cacheTTL`), including when the
    // handshake completes after opening More.
    private func refresh(_ client: any GatewayClient, info: OpenClawHandshakeInfo, in host: MoreViewController) {
        if clawClient === client && handshake == info {
            if probe != nil { return }
            if let lastProbeAt, Date().timeIntervalSince(lastProbeAt) < Self.cacheTTL { return }
        } else {
            reset()
            clawClient = client
            handshake = info
        }
        probe = Task { [weak self, weak host] in
            async let status = Self.read("update.status", client, allowed: info.supportsMethod("update.status")
                                         && info.hasScope("operator.admin"))
            async let list = Self.read("plugins.list", client, allowed: client.openClawMarketplace.plugins)
            let (update, inventory) = await (status, list)
            guard !Task.isCancelled, let self, let host, clawClient === client else { return }
            self.probe = nil
            self.lastProbeAt = Date()
            gatewayUpdate = update?["updateAvailable"]?.object != nil
            pluginCount = (inventory?["plugins"]?.array ?? []).count { item in
                item["installed"]?.bool == true && item["updateAvailable"]?.bool == true
                    && RosterText.trimmed(item["id"]) != nil
            }
            host.reload()
        }
    }

    private static func read(_ method: String, _ client: any GatewayClient, allowed: Bool) async -> JSONValue? {
        guard allowed else { return nil }
        return try? await client.openClawNativeRequest(method, params: .object([:]), timeout: .seconds(15))
    }

    func rows(in host: MoreViewController) -> [MoreRow] {
        guard let main = host.tabBarController as? MainTabController, let app = main.services as? AppModel,
              let account = app.account, !app.readOnlyGateway else {
            reset()
            return []
        }
        var rows: [MoreRow] = []
        func add(_ id: String, _ title: String, _ symbol: String, status: MoreRowStatus? = nil,
                 open: @escaping @MainActor (AppModel, MoreViewController) -> UIViewController?) {
            var row = MoreRow(id: id, title: title, symbol: symbol, image: nil, tile: .systemBlue) { [weak host, weak app] in
                guard let host, let app, app.account?.id == account.id else { return nil }
                return open(app, host)
            }
            if let status { row.status = { status } }
            rows.append(row)
        }
        func addPlugins(_ count: Int, open: @escaping @MainActor (AppModel, MoreViewController) -> UIViewController?) {
            guard count > 0 else { return }
            let status = MoreRowStatus(text: "\(count)", isIssue: false, spoken: "\(count) available")
            add("update-plugins", "Plugin updates", "puzzlepiece.extension", status: status, open: open)
        }
        if account.isOpenClaw {
            guard visible, app.connection == .ready, let client = app.client,
                  let info = client.openClawHandshakeInfo else {
                reset()
                return []
            }
            refresh(client, info: info, in: host)
            if gatewayUpdate {
                add("update-openclaw", "Update OpenClaw", "arrow.down.circle") { app, _ in
                    guard app.client === client else { return nil }
                    return OpenClawAboutScreen.make(client: client, account: account, updates: true)
                }
            }
            addPlugins(pluginCount) { app, host in
                guard app.client === client else { return nil }
                host.open(rowId: "openclaw-plugins")
                return nil
            }
            return rows
        }

        // Hermes already announces checks through PagesTabs and AddOnReminder.
        if clawClient != nil { reset() }
        let center = HermesUpdateCenter.shared
        if center.checks[account.id]?.updateAvailable == true {
            add("update-hermes", "Update Hermes", "arrow.down.circle") { _, host in
                // Hosted agents use the cloud action on their Gateway page.
                if CloudGatewayFlow.isCloud(account.baseURL) {
                    (host.tabBarController as? MainTabController)?.showSettings(target: .root("gateway"))
                } else {
                    center.update(account, from: host)
                }
                return nil
            }
        }
        let addOn = AddOnReminder.shared
        if addOn.browser != nil || (addOn.badged && addOn.need != .missing) {
            add("update-addon", "Update HQ add-on", "puzzlepiece.extension") { app, host in
                Task { @MainActor in
                    guard app.account?.id == account.id else { return }
                    _ = await PushSetupOffer.shared.check(model: app, fromSettings: true, from: host)
                }
                return nil
            }
        }
        addPlugins(PluginUpdateReminder.shared.count) { app, host in
            PluginUpdateFlow.shared.run(model: app, preferCached: true, from: host)
            return nil
        }
        return rows
    }
}
