// How a Mac is kept in the saved accounts.

import Foundation

extension SavedAccounts {
    /// An older HQ that saved the list drops the parts it does not know. The account's name still says which Mac it is,
    /// and the address it was paired at still leads there.
    nonisolated func markingMacs() -> SavedAccounts {
        guard accounts.contains(where: { $0.isHQ && $0.openclaw != nil && $0.openclaw?.isHQ != true }) else { return self }
        var out = self
        out.accounts = accounts.map { account in
            guard account.isHQ, account.openclaw?.isHQ == false else { return account }
            var account = account
            account.openclaw?.product = HQMac.product
            account.openclaw?.macId = String(account.username.dropFirst(HQMac.product.count + 1))
            return account
        }
        return out
    }
}

extension StoredAccount {
    /// `routes` of an account whose list was lost: where it was paired.
    nonisolated static func pairedRoute(_ url: String) -> [String] {
        guard let base = URL(string: url), let host = base.host(percentEncoded: false), let port = base.port else { return [] }
        return ["\(host):\(port)"]
    }

    /// The Mac's own name, until the person gives it another one here.
    nonisolated static func macLabel(_ name: String, before: StoredAccount?) -> String {
        guard let label = before?.label, !label.isEmpty, label != before?.openclaw?.macName else { return name }
        return label
    }

    /// A Mac this phone was just let in by. `known`: the same Mac's account from before, whose place in the app (its
    /// address in the list, its name here) stays, so its kept chats and settings stay too.
    nonisolated init(mac code: HQMacCode, phone: HQPhoneInfo, route: String, token: String, credentials: OpenClawCredentials, known: StoredAccount?) {
        var signedIn = credentials
        signedIn.bootstrapToken = nil
        signedIn.deviceToken = token
        signedIn.macName = phone.macName
        signedIn.routes = phone.ordered(using: route, saved: code.routes)
        self.init(url: known?.url ?? "https://" + code.routes[0], username: Self.hqUsername(macId: code.macId), label: Self.macLabel(phone.macName, before: known),
                  engine: .openclaw, openclaw: signedIn)
    }
}

extension OpenClawCredentials {
    /// For a code just scanned. The phone's key for this Mac is kept, so the Mac knows it for the same phone.
    nonisolated init(mac code: HQMacCode, known: OpenClawCredentials?) {
        self.init(bootstrapToken: code.bootstrapToken, devicePrivateKey: known?.devicePrivateKey ?? OpenClawDeviceIdentity.generatePrivateKey(),
                  clientId: known?.clientId ?? OpenClawDeviceIdentity.defaultClientId())
        tlsFingerprint = code.pin
        product = HQMac.product
        macId = code.macId
        macName = code.macName
        routes = code.routes
    }
}

/// Writes what a verified connection learned about its Mac: name and addresses. Only into an account that is still saved
/// for that Mac, and never its certificate.
@MainActor func followMacs(_ store: AccountStore) -> Task<Void, Never> {
    let news = HQMacNews.all.subscribe()
    return Task { [weak store] in
        for await item in news {
            guard let store else { return }
            guard let old = store.accounts.lazy.compactMap({ store.stored($0) }).first(where: { $0.key == item.key }), old.isHQ,
                  old.openclaw?.macId == item.phone.macId,
                  old.openclaw?.routes != item.routes || old.openclaw?.macName != item.phone.macName else { continue }
            let renamed = old.openclaw?.macName != item.phone.macName
            let vault = store.vault
            await withCheckedContinuation { done in
                vault.later {
                    _ = try? vault.update(item.key) { saved in
                        guard saved.openclaw?.macId == item.phone.macId else { return }
                        saved.label = StoredAccount.macLabel(item.phone.macName, before: saved)
                        saved.openclaw?.macName = item.phone.macName
                        saved.openclaw?.routes = item.routes
                    }
                    done.resume()
                }
            }
            _ = try? await store.reloadOffMain()
            if renamed { NotificationCenter.default.post(name: HQMacNews.renamed, object: nil) }
        }
    }
}
