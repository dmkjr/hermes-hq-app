// Connect Apps for the Bots on the person's own Mac: the pages Hermes accounts have, over the Mac. What differs is
// here: the key goes to the Mac and stays there, and access is a list on the Mac.

import SwiftUI
import UIKit

@MainActor enum HQMacAppsPages {
    static var keyStays: String { HQMacWords.fill("Your Mac tries the key and keeps it there. This %@ never saves it.", DeviceWord.name) }
    static var asksFirst: String {
        hqText("Bots can look things up in these apps. Sending, changing, buying and deleting there always asks you first, also with full access.")
    }
    static var readOnly: String { hqText("Your Mac takes no changes right now. You can look at everything here.") }
    static var barred: String {
        HQMacWords.fill("One of your Bots has full access, so this %@ can’t change your apps. Change them on your Mac, or turn on full access here in Settings first.", DeviceWord.name)
    }
    static var chosenBots: String { hqText("These are the Bots you turned on. Change them under Bot access.") }

    /// More › Connect Apps. Not there with an older HQ.
    static func moreRows(_ model: AppModel) -> [MoreRow] {
        guard ConnectAppsFeature.isOn, HQMacBots(model.client)?.hasApps == true else { return [] }
        return [MoreRow(id: ConnectAppsScreens.directoryID, title: ConnectAppsScreens.directoryTitle, marketplaceDetail: "Gmail, Slack, Notion and more",
                        symbol: "square.grid.2x2.fill", image: nil, tile: .systemBlue) { [weak model] in
            guard let model, model.account?.isHQ == true else { return nil }
            return ConnectAppsScreens.makeRoot(services: model, browseFirst: true)
        }]
    }

    static func menu(_ model: ComposioModel, on page: UIViewController) -> [UIMenuElement] {
        let open = UIAction(title: "Open Composio", image: UIImage(systemName: "safari")) { _ in
            LinkOpener.openOutside(ComposioSignIn.dashboard)
        }
        guard model.macBarred == nil else { return [open] }
        let replace = UIAction(title: hqText("Replace Key…"), image: UIImage(systemName: "key")) { [weak page] _ in
            page?.present(keySheet(model), animated: true)
        }
        let remove = UIAction(title: hqText("Remove Composio"), image: UIImage(systemName: "trash"), attributes: .destructive) { [weak page] _ in
            TextPrompt.confirm(title: hqText("Remove Composio?"),
                               message: hqText("Your Bots lose your apps, and the key is removed from your Mac. The accounts stay at Composio. The same key brings them back."),
                               action: hqText("Remove"), style: .actionSheet, from: page) {
                Task {
                    guard let page else { return }
                    if let issue = await model.remove(unlink: true) {
                        FailureAlert.present(title: "Composio", reason: issue, from: page)
                    } else { page.navigationController?.popToViewController(page, animated: true) }
                }
            }
        }
        return [open, replace, UIMenu(options: .displayInline, children: [remove])]
    }

    static func keySheet(_ model: ComposioModel) -> UIViewController {
        model.setupNotice = nil
        let host = UIHostingController(rootView: AnyView(EmptyView()))
        host.rootView = AnyView(HQScaledRoot(HQMacAppsKeySheet(model: model) { [weak host] in host?.dismiss(animated: true) }))
        return host
    }
}

private struct HQMacAppsKeySheet: View {
    @Bindable var model: ComposioModel
    let close: () -> Void

    var body: some View {
        NavigationStack {
            ConnectAppsSetupView(model: model)
                .navigationTitle(hqText("Replace Key"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Cancel", action: close).disabled(model.settingUp).accessibilityIdentifier("connect-apps.back-to-apps")
                    }
                }
        }
        .interactiveDismissDisabled(model.settingUp)
        .onChange(of: model.macKeysSaved) { close() }
    }
}

/// Reads again whenever the Mac says so, for as long as someone holds it.
@MainActor final class HQMacAppsNews {
    private let task: Task<Void, Never>

    init(_ mac: HQMacBots, _ read: @escaping @MainActor () async -> Void) {
        let news = mac.client.events(matching: [OpenClawGatewayClient.appsChanged, "profiles.changed", "gateway.ready"])
        task = Task { for await _ in news { await read() } }
    }
    deinit { task.cancel() }

    /// The bundled names of the apps.
    nonisolated static let names: @Sendable () async -> [String: String] = {
        #if targetEnvironment(macCatalyst)
        [:]
        #else
        await ComposioDirectoryCache.warm().index
        #endif
    }
}

// MARK: - The model over the Mac

extension ComposioModel {
    /// Why nothing can be changed from here now.
    var macBarred: String? {
        guard mac != nil else { return nil }
        if readOnly { return HQMacAppsPages.readOnly }
        return macStatus?.canChange == false ? HQMacAppsPages.barred : nil
    }

    func startMac(_ mac: HQMacApps) async {
        if phase != .ready { phase = .loading }
        if macNews == nil { macNews = HQMacAppsNews(mac.mac) { [weak self] in await self?.macChanged() } }
        do { await take(try await mac.readStatus()) } catch {
            guard phase != .ready, !Task.isCancelled else { return }
            phase = .failed(HQMacWords.reason(error))
        }
    }

    func macAppeared() {
        guard phase == .ready else { return }
        Task { await loadHome() }
    }

    private func macChanged() async {
        guard let mac, !settingUp, let status = try? await mac.readStatus(), !settingUp else { return }
        await take(status)
    }

    /// `again`: other accounts are behind the key now, so the lists start over.
    private func take(_ status: HQMacAppsStatus, again: Bool = false) async {
        macStatus = status
        guard status.configured else {
            if phase == .ready { emptied() } else { phase = .setup }
            identities = [:]
            return
        }
        showGrants(status)
        guard again || phase != .ready else { return }
        if again { emptied(); showGrants(status) }
        session = ComposioSession(id: "mac", mcpURL: "", userID: "")
        phase = .ready
        await loadHome()
    }

    private func showGrants(_ status: HQMacAppsStatus) {
        let before = botStates ?? [:]
        botStates = Dictionary(uniqueKeysWithValues: status.grants.map { id, on in
            // What did not go through stays on its row until it does.
            if case .failed(let wanted, _)? = before[id], wanted != on { return (id, before[id]!) }
            return (id, on ? .on : .off)
        })
    }

    func setUpMac(_ mac: HQMacApps, key typed: String?) async {
        let key = typed?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard ComposioKeychain.plausible(key) else { return fail("Key Not Accepted", "That doesn’t look like a Composio key.") }
        settingUp = true
        setupNotice = nil
        do {
            let status = try await mac.setUp(key: key)
            settingUp = false
            macKeysSaved += 1
            Haptics.play(.success)
            await take(status, again: true)
        } catch {
            settingUp = false
            guard !HQMacApps.isStopped(error) else { return }
            fail("Couldn’t Set Up Composio", HQMacWords.reason(error).replacingOccurrences(of: key, with: "…"))
        }
    }

    func forgetMac(_ mac: HQMacApps) async -> String? {
        guard !settingUp, !applyingAll, botBusy.isEmpty else { return HQMacWords.didNot }
        applyingAll = true
        defer { applyingAll = false }
        do {
            await take(try await mac.forget())
            Haptics.play(.success)
            return nil
        } catch { return HQMacApps.isStopped(error) ? nil : HQMacWords.reason(error) }
    }

    func loadMacBots(_ mac: HQMacApps) async {
        do {
            let status = try await mac.readStatus()
            botsNotice = nil
            await take(status)
        } catch {
            guard !Task.isCancelled else { return }
            botsNotice = Notice(title: "Couldn’t Check Bot Access", message: HQMacWords.reason(error), isError: true)
        }
    }

    func applyMac(_ mac: HQMacApps, _ bot: String, on: Bool) async {
        do {
            // Taking it from one Bot ends “all”, for the others it stays as it is.
            await take(try await mac.setAccess([bot: on], all: on && allBots))
        } catch {
            // Cancelled: the switch goes back to what the Mac has.
            if HQMacApps.isStopped(error) { if let macStatus { botStates?[bot] = nil; await take(macStatus) }; return }
            Haptics.play(.error)
            if HQMacBots.isStale(error), let now = try? await mac.readStatus() {
                await take(now)
                if now.grants[bot] == on { return }
            }
            botStates?[bot] = .failed(on: on, reason: HQMacWords.reason(error))
        }
    }

    func setAllMac(_ mac: HQMacApps, _ on: Bool) {
        guard let status = macStatus, !applyingAll, botBusy.isEmpty, macBarred == nil else { return }
        applyingAll = true
        botsNotice = nil
        Task {
            defer { applyingAll = false }
            do {
                await take(try await mac.setAccess(on ? status.grants.filter { !$0.value }.mapValues { _ in true } : [:], all: on))
                Haptics.play(.success)
            } catch where HQMacApps.isStopped(error) {
            } catch {
                Haptics.play(.error)
                if HQMacBots.isStale(error), let now = try? await mac.readStatus() { await take(now) }
                botsNotice = Notice(title: "Couldn’t Change All Bots", message: HQMacWords.reason(error), isError: true)
            }
        }
    }

    /// In memory only: whose account it is stays on the Mac.
    func loadMacIdentities(_ mac: HQMacApps, _ accounts: [ComposioAccount], again: Bool) async {
        for account in accounts where account.isActive && (again || identities[account.id] == nil) {
            if let found = try? await mac.identity(account.id) { identities[account.id] = found }
        }
    }
}

// MARK: - Signing in to an app

extension ComposioConnect {
    /// How often the Mac is asked while the sign-in page is open, and for how long after it is closed.
    static var macEvery = Duration.seconds(3)
    static var macAfter = Duration.seconds(6)

    /// The sign-in page has no way back into the app: this asks the Mac until the account is there, then closes the page.
    func run(_ mac: HQMacApps, slug: String, alias: String? = nil, window: UIWindow?) async {
        guard !Self.running else { return }
        Self.running = true
        cancelled = false
        outcome = nil
        defer { (Self.running, phase, authSession) = (false, .idle, nil) }
        phase = .link
        let ticket: HQMacAppTicket
        do {
            _ = try await mac.detail(slug)
            if await mac.needsOwnSignIn(slug) { outcome = .needsOwnApp; return }
            ticket = try await mac.connect(slug, alias: alias)
        } catch {
            if !HQMacApps.isStopped(error) { outcome = .failed(HQMacApps.problem(error).message) }
            return
        }
        guard !cancelled, let url = ComposioClient.connectLink(ticket.url) else {
            mac.cancel(ticket)
            outcome = cancelled ? .unfinished : .failed(ComposioError.problem.message)
            return
        }
        phase = .signIn
        let sheet = Sheet()
        Task {
            _ = await open(url, window: window)
            sheet.closed = .now
        }
        while true {
            let step = sheet.closed == nil ? Self.macEvery : min(Self.macEvery, .seconds(1)), start = ContinuousClock.now
            let open = sheet.closed == nil
            // Closing the page asks at once.
            while start.duration(to: .now) < step, !cancelled, open == (sheet.closed == nil) { try? await Task.sleep(for: .milliseconds(100)) }
            if sheet.closed != nil { phase = .checking }
            if !cancelled {
                do {
                    if try await mac.check(ticket, slug: slug) { return connected(sheet) }
                } catch where HQMacApps.code(error) == "EXPIRED" {
                    // Something else changed on the Mac meanwhile. The account may well be there.
                    let there = try? await mac.detail(slug, again: true).accounts.contains { $0.account.isActive && (alias == nil || $0.account.alias == alias) }
                    if there == true { return connected(sheet) }
                    close(sheet)
                    outcome = .failed(HQMacApps.problem(error).message)
                    return
                } catch {}   // the next one may get through
            }
            let over = sheet.closed.map { $0.duration(to: .now) >= Self.macAfter } ?? false
            if cancelled || over || Date() >= ticket.expires {
                mac.cancel(ticket)
                close(sheet)
                outcome = .unfinished
                return
            }
        }
    }

    @MainActor private final class Sheet { var closed: ContinuousClock.Instant? }

    private func close(_ sheet: Sheet) {
        if sheet.closed == nil, let authSession { WebAuthRuntime.cancel(authSession) }
    }
    private func connected(_ sheet: Sheet) {
        close(sheet)
        Haptics.play(.success)
        outcome = .connected
    }
}
