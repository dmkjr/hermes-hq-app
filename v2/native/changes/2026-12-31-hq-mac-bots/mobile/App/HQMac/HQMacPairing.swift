// Pairing with a Mac: from its code to a saved, open account. The Mac asks its own person first and this phone shows the
// number to compare, so the wait has no end of its own: it ends with the answer, the code or Cancel.

import SwiftUI

@MainActor @Observable final class HQMacPairing {
    enum Phase: Equatable {
        case start
        /// This Mac is already here: pairing again replaces its connection.
        case replace
        case waiting(number: String?)
        case failed(String)
        case done
    }

    private(set) var phase: Phase = .start
    private(set) var macName = "Mac"
    /// Why it is taking long, while HQ keeps trying.
    private(set) var trouble: String?
    /// iOS keeps HQ off the local network: only its Settings can change that.
    private(set) var needsSettings = false

    @ObservationIgnored private let service: SignInService
    @ObservationIgnored private let onDone: (GatewayAccount) -> Void
    @ObservationIgnored private let pause: Double
    /// A code works for ten minutes.
    @ObservationIgnored private let giveUp: Duration
    @ObservationIgnored private var code: HQMacCode?
    @ObservationIgnored private var task: Task<Void, Never>?

    init(service: SignInService, pause: Double = 1.5, giveUp: Duration = .seconds(600), onDone: @escaping (GatewayAccount) -> Void) {
        self.service = service
        self.pause = pause
        self.giveUp = giveUp
        self.onDone = onDone
    }

    var working: Bool { if case .waiting = phase { true } else { false } }

    /// Scanned, read from a picture or pasted. Returns what is wrong with it, or nil when it is on its way.
    @discardableResult func use(_ text: String) -> String? { use(HQMacCode.read(text) ?? .failure(.notHQ)) }

    @discardableResult func use(_ result: Result<HQMacCode, HQMacCode.Problem>) -> String? {
        guard !working, phase != .done else { return nil }
        switch result {
        case .failure(let problem): return HQMacWords.say(problem)
        case .success(let code):
            self.code = code
            macName = code.macName
            if known(code)?.hasSession == true { phase = .replace } else { pair() }
            return nil
        }
    }

    func pair() {
        guard let code, !working else { return }
        trouble = nil
        needsSettings = false
        phase = .waiting(number: nil)
        task = Task { [weak self] in await self?.run(code) }
    }

    func again() {
        stop()
        phase = .start
    }

    func stop() {
        task?.cancel()
        task = nil
        code = nil
        trouble = nil
    }

    private func known(_ code: HQMacCode) -> StoredAccount? {
        let name = StoredAccount.hqUsername(macId: code.macId)
        return service.store.accounts.lazy.compactMap { self.service.store.stored($0) }.first { $0.username == name }
    }

    private func run(_ code: HQMacCode) async {
        let before = known(code)
        // One key for the whole wait: the code belongs to the first key that shows it.
        let credentials = OpenClawCredentials(mac: code, known: before?.openclaw)
        let tailscale = code.routes.compactMap(HQMacRoute.init).contains(where: \.tailscale)
        // The Mac says when a code is too old. This only ends the asking when the Mac can't be reached for all that time.
        let start = ContinuousClock.now
        while !Task.isCancelled {
            guard ContinuousClock.now - start < giveUp else { return fail(HQMacWords.codeUsed) }
            let outcome = await HQMacHandshake.once(credentials)
            guard !Task.isCancelled else { return }
            var wait = pause
            switch outcome {
            case .hello(let hello, let phone, let route):
                guard let token = hello.deviceToken, !token.isEmpty else { return fail(HQMacWords.codeBad) }
                do {
                    let account = try await service.adoptMac(StoredAccount(mac: code, phone: phone, route: route, token: token,
                                                                          credentials: credentials, known: before))
                    macName = phone.macName
                    phase = .done
                    onDone(account)
                } catch { fail(GatewayFailure.from(error).message) }
                return
            case .refused(.waiting(let number)):
                trouble = nil
                needsSettings = false
                if let number { phase = .waiting(number: number) }
            case .refused(.rateLimited(let seconds)):
                trouble = HQMacWords.tryLater
                wait = seconds
            case .refused(.tryAgain), .refused(.unavailable):
                if case .refused(let refusal) = outcome { trouble = HQMacWords.later(refusal) }
                needsSettings = false
                wait = pause * 5   // the Mac takes ten wrong tries a minute
            case .refused(.refused): return fail(HQMacWords.refused)
            case .refused(.updateHQ): return fail(HQMacWords.updateHQ)
            case .refused(.codeUsed), .refused(.removed): return fail(HQMacWords.codeUsed)
            case .refused(.signIn), .refused(.other): return fail(HQMacWords.codeBad)
            case .failed(let error):
                if error.failure == .tls || error.failure == .notOpenClaw { return fail(HQMacWords.clash) }
                needsSettings = error.localNetworkOff
                trouble = HQMacWords.say(error, hasTailscaleRoute: tailscale)
            }
            try? await Task.sleep(for: .seconds(wait))
        }
    }

    private func fail(_ words: String) {
        trouble = nil
        task = nil
        code = nil
        phase = .failed(words)
        HQAnnounce.say(words, priority: .high, coalesce: true)
    }
}
