// Talk with a Bot on the person's own Mac: why it can't start on this device, and what it says when it heard nothing.

import UIKit

@MainActor enum HQMacTalk {
    /// Tests swap it: a simulator has no speech model.
    static var hears: @MainActor () -> Bool = { LiveWords.canListen }

    /// Why this device can't write down what is said now; nil when it can.
    static func notReady() -> MemoNotice? {
        guard !hears() else { return nil }
        guard LiveWords.isOn else {
            return MemoNotice(tone: .warning, title: hqText("Live Words Is Off"),
                              message: HQMacWords.fill("Talk needs Live Words to write down what you say on this %@. Turn it on in Settings › Voice.", DeviceWord.name),
                              action: .voiceSettings)
        }
        LiveWords.prepare(.use)
        return MemoNotice(tone: .warning, title: hqText("Talk Isn’t Ready"),
                          message: HQMacWords.fill("This %@ can’t turn speech into words yet. Try again in a moment, or send a voice memo.", DeviceWord.name))
    }

    static func say(_ notice: MemoNotice, in chat: any ChatVoiceTurns) {
        Haptics.play(.warning)
        MemoController.shared.post(notice, scope: chat.memoScope)
    }

    nonisolated static var heardNothing: VoiceFailure {
        VoiceFailure(reason: hqText("HQ didn’t hear any words. Try again."), detail: nil)
    }

    /// The bar's words while the connection is away.
    static func view(_ view: TalkDockView?, for chat: (any ChatVoiceTurns)?) -> TalkDockView? {
        guard var view, view.phase == .reconnecting, chat?.voiceClient.account.isHQ == true else { return view }
        view.hint = hqText("Waiting for your Mac.")
        return view
    }
}
