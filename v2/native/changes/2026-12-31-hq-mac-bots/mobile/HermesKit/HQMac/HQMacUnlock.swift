// Face ID or the passcode before anything is allowed on the person's Mac. A phone someone left unlocked on a table can
// read a request, and decline it, but not allow it.

import Foundation
import LocalAuthentication
import UIKit

/// Only a passed check makes one (its `init` stays in this file), for one request, for a moment.
nonisolated struct HQMacProof: Sendable {
    private let id: String
    private let revision: String?
    private let made: ContinuousClock.Instant

    fileprivate init(_ approval: HQMacApproval, at now: ContinuousClock.Instant) {
        (id, revision, made) = (approval.id, approval.revision, now)
    }

    func covers(_ approval: HQMacApproval) -> Bool {
        revision != nil && approval.id == id && approval.revision == revision && made.duration(to: .now) < .seconds(30)
    }
}

/// The same for Full access: a check of its own, made for what is asked right now, good for one save.
nonisolated struct HQMacFullProof: Sendable {
    enum Action: Hashable, Sendable {
        /// This device may use Bots with Full access.
        case phone
        /// This Bot gets it.
        case bot(String)
        case newBot
        /// Where the Bots' models come from: a saved key or address changes or goes, or a server someone names is added.
        case provider(String)
        /// One change to the apps the Bots can use, named by its call.
        case apps(String)
    }
    private let actions: Set<Action>
    private let made: ContinuousClock.Instant

    fileprivate init(_ actions: Set<Action>, at now: ContinuousClock.Instant) { (self.actions, made) = (actions, now) }

    func covers(_ action: Action) -> Bool { actions.contains(action) && made.duration(to: .now) < .seconds(30) }
}

@MainActor
final class HQMacUnlock: NSObject {
    enum Check: Equatable, Sendable { case passed, refused, noPasscode, unavailable }
    enum Answer: Sendable {
        case allowed(HQMacProof)
        /// Face ID was cancelled or did not match: nothing to say.
        case refused
        case cannot(String)
    }
    enum FullAnswer: Sendable {
        case allowed(HQMacFullProof)
        case refused
        case cannot(String)
    }

    static let shared = HQMacUnlock(check: ask)
    static let lasts = Duration.seconds(300)

    private let check: (String) async -> Check
    private let clock: () -> ContinuousClock.Instant
    /// In memory only.
    private var passed: ContinuousClock.Instant?
    private var generation = 0

    init(check: @escaping (String) async -> Check, clock: @escaping () -> ContinuousClock.Instant = { .now },
         center: NotificationCenter = .default) {
        self.check = check
        self.clock = clock
        super.init()
        // The phone locks: whoever picks it up next is asked again.
        for name in [UIApplication.protectedDataWillBecomeUnavailableNotification, UIApplication.willTerminateNotification] {
            center.addObserver(self, selector: #selector(forget), name: name, object: nil)
        }
    }

    @objc func forget() {
        passed = nil
        generation += 1
    }

    func prove(_ approval: HQMacApproval) async -> Answer {
        // The clock runs on while the app is away, so five minutes off the screen end it too.
        if !approval.always, let passed, passed.duration(to: clock()) < Self.lasts { return .allowed(HQMacProof(approval, at: .now)) }
        passed = nil
        let asked = generation
        switch await check(hqText("Allow what your Bot asks to do on your Mac")) {
        case .passed:
            // Locked while the check was up: that answer is worth nothing now.
            guard asked == generation else { return .refused }
            if !approval.always { passed = clock() }
            return .allowed(HQMacProof(approval, at: .now))
        case .refused:
            return .refused
        case .noPasscode:
            return .cannot(hqText("To allow this here, first set a passcode for this device in the Settings app. You can also allow it on your Mac."))
        case .unavailable:
            return .cannot(hqText("This device could not check that it is you. Try again, or allow it on your Mac."))
        }
    }

    /// Asked every time: a check passed for something else a moment ago never gives Full access.
    /// `reason`: what the check says it is for, when it is not that.
    func proveFull(_ actions: Set<HQMacFullProof.Action>, reason: String? = nil) async -> FullAnswer {
        let asked = generation
        switch await check(reason ?? hqText("Give full access to your Mac")) {
        case .passed: return asked == generation ? .allowed(HQMacFullProof(actions, at: .now)) : .refused
        case .refused: return .refused
        case .noPasscode:
            return .cannot(hqText("To allow this here, first set a passcode for this device in the Settings app. You can also allow it on your Mac."))
        case .unavailable:
            return .cannot(hqText("This device could not check that it is you. Try again, or allow it on your Mac."))
        }
    }

    private static func ask(_ reason: String) async -> Check {
        let context = LAContext()
        // A Face ID passed for something else a moment ago does not count here.
        context.touchIDAuthenticationAllowableReuseDuration = 0
        var error: NSError?
        guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &error) else {
            return error?.code == LAError.passcodeNotSet.rawValue ? .noPasscode : .unavailable
        }
        do {
            return try await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: reason) ? .passed : .refused
        } catch let error as LAError {
            return error.code == .passcodeNotSet ? .noPasscode : .refused
        } catch {
            return .refused
        }
    }
}
