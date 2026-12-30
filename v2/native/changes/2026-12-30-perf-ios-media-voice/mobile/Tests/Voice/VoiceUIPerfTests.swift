// Lane D proof tests for I-29 Voice (VR-5, VR-8, VR-9) and I-35 Voice (VR-11):
// - VR-5: ReadAloudStrip stops spinner when hidden / detached / backgrounded
// - VR-8: TalkVisualView observes AppVisibility + isHidden to pause dots & spinner; TalkController.wireLive
//         suppresses levelChanged notifications while muted or backgrounded
// - VR-9: LiveWordsView caches linesHeight and fitted (attributedText, height) across repeat layout/measure passes
// - VR-11: MemoBubbleView.playerChanged skips idle bubbles; MemoPlaybackContexts enforces 32-entry LRU cap

import Foundation
import QuartzCore
import Testing
import UIKit
@testable import HermesHQNative

@Suite(.serialized)
@MainActor
struct VoiceUIPerfTests {

    private func makeHostedWindow(width: CGFloat = 390, height: CGFloat = 200) -> UIWindow? {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return nil }
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: width, height: height)
        window.rootViewController = UIViewController()
        window.isHidden = false
        return window
    }

    // MARK: - VR-5: ReadAloudStrip idle spinner

    @Test func readAloudStripSpinnerStopsWhenHiddenOrBackgrounded() throws {
        guard let window = makeHostedWindow() else { Issue.record("no window scene"); return }
        let priorVisible = AppVisibility.shared.visibleOverride
        defer {
            AppVisibility.shared.visibleOverride = priorVisible
            window.isHidden = true
        }
        AppVisibility.shared.visibleOverride = true

        // Mirrors ChatReadAloudHost.install(): strip created and hidden in every chat.
        let strip = ReadAloudStrip()
        strip.isHidden = true
        window.rootViewController?.view.addSubview(strip)
        let spinner = try #require(MemoViewTests.descendant(UIActivityIndicatorView.self, in: strip))
        #expect(!spinner.isAnimating, "ReadAloudStrip spinner must NOT animate while strip is hidden")

        // Shown in preparing state -> animates.
        strip.isHidden = false
        strip.show(.preparing("m1"), level: 0)
        #expect(spinner.isAnimating, "ReadAloudStrip spinner should animate while visible and preparing")

        // Backgrounded -> stops animating; foreground -> resumes.
        AppVisibility.shared.visibleOverride = false
        #expect(!spinner.isAnimating, "ReadAloudStrip spinner must stop while app is not visible")
        AppVisibility.shared.visibleOverride = true
        #expect(spinner.isAnimating, "ReadAloudStrip spinner must resume when app becomes visible")

        // Hidden while still preparing -> stops animating.
        strip.isHidden = true
        #expect(!spinner.isAnimating, "ReadAloudStrip spinner must stop when strip transitions to isHidden = true")
    }

    // MARK: - VR-8: TalkVisualView background & hidden pause

    @Test func talkVisualViewPausesDotsAndSpinnerOnVisibilityAndHidden() throws {
        guard let window = makeHostedWindow() else { Issue.record("no window scene"); return }
        let priorVisible = AppVisibility.shared.visibleOverride
        defer {
            AppVisibility.shared.visibleOverride = priorVisible
            window.isHidden = true
        }
        AppVisibility.shared.visibleOverride = true

        let visual = TalkVisualView(style: .dock)
        window.rootViewController?.view.addSubview(visual)
        visual.set(.dots)
        visual.layoutIfNeeded()

        let pulsedLayers: () -> [CALayer] = {
            (visual.layer.sublayers ?? []).filter { $0.animation(forKey: "pulse") != nil }
        }
        #expect(pulsedLayers().count == 3, "dots should pulse while visible")

        // Entering background pauses dot animations immediately.
        AppVisibility.shared.visibleOverride = false
        #expect(pulsedLayers().isEmpty, "TalkVisualView dot animations must stop when AppVisibility.isVisible == false")

        // Returning to foreground resumes dot animations.
        AppVisibility.shared.visibleOverride = true
        #expect(pulsedLayers().count == 3, "TalkVisualView dot animations must resume when visible")

        // Setting isHidden = true pauses dot animations immediately.
        visual.isHidden = true
        #expect(pulsedLayers().isEmpty, "TalkVisualView dot animations must stop when isHidden = true")
        visual.isHidden = false
        #expect(pulsedLayers().count == 3, "TalkVisualView dot animations must resume when unhidden")

        // Spinner mode also pauses in background and when hidden.
        let spinner = try #require(MemoViewTests.descendant(UIActivityIndicatorView.self, in: visual))
        visual.set(.spinner)
        #expect(spinner.isAnimating)
        AppVisibility.shared.visibleOverride = false
        #expect(!spinner.isAnimating, "TalkVisualView spinner must stop when AppVisibility.isVisible == false")
        AppVisibility.shared.visibleOverride = true
        #expect(spinner.isAnimating, "TalkVisualView spinner must resume when visible")
        visual.isHidden = true
        #expect(!spinner.isAnimating, "TalkVisualView spinner must stop when isHidden = true")
    }

    // MARK: - VR-8: TalkController.wireLive levelChanged guards

    @Test func talkControllerWireLiveSuppressesLevelNotificationsWhenBackgroundedOrMuted() async throws {
        let priorVisible = AppVisibility.shared.visibleOverride
        AudioSessionCoordinator.shared.reset()
        KeepAwake.reset()
        TalkController.chosenEngine = nil
        FixtureLiveVoice.failWith = nil
        FixtureLiveVoice.sent = []
        FixtureLiveVoice.exchanged = []
        FixtureLiveVoice.script = [(0.02, #"{"type":"session.started","session":{"id":"sess_perf"}}"#)]

        let talk = TalkController()
        var transport: FixtureLiveVoice?
        var config = TalkConfig()
        config.chatMode = .gptLive
        talk.makeCapture = { FixtureTalkCapture(clock: $0) }
        talk.speaker = FakeSpeaker()
        talk.loadConfig = { _ in config }
        talk.transcribe = { _, _ in .success("") }
        talk.selectedEngine = { _ in .gptLive }
        talk.loadGatewayLiveStatus = { _ in nil }
        talk.loadLiveStatus = { _ in LiveVoiceStatus(mode: .gptLive, available: true) }
        talk.makeLiveTransport = {
            let t = FixtureLiveVoice()
            transport = t
            return t
        }
        talk.exchangeLive = { _, _, _ in "v=0\r\nanswer" }
        talk.holdsLeases = false
        talk.isOnScreen = { true }
        talk.speaksReplies = { true }
        talk.playConnectedChime = {}

        var posts = 0
        let observer = NotificationCenter.default.addObserver(forName: TalkController.levelChanged, object: talk, queue: .main) { _ in
            MainActor.assumeIsolated { posts += 1 }
        }
        defer {
            NotificationCenter.default.removeObserver(observer)
            AppVisibility.shared.visibleOverride = priorVisible
            TalkController.chosenEngine = nil
            AudioSessionCoordinator.shared.reset()
            KeepAwake.reset()
        }

        AppVisibility.shared.visibleOverride = true
        let chat = FakeTalkChat()
        talk.setFront(chat, onScreen: true)
        talk.start(in: chat, name: "Ivy")
        #expect(await waitUntil(timeout: .seconds(3)) { talk.view?.phase == .listening })
        let live = try #require(transport)

        // Foreground + unmuted: levelChanged posts normally.
        posts = 0
        live.onMicLevel?(0.55)
        #expect(posts == 1 && talk.level == 0.55)

        // Background + unmuted: level updates (feeding SilenceClock), but UI levelChanged is suppressed.
        AppVisibility.shared.visibleOverride = false
        posts = 0
        for _ in 0..<5 { live.onMicLevel?(0.72) }
        #expect(posts == 0, "wireLive must not post TalkController.levelChanged while backgrounded (got \(posts))")
        #expect(talk.level == 0.72)

        // Foreground + muted: zeros level once, then suppresses subsequent levelChanged notifications.
        AppVisibility.shared.visibleOverride = true
        talk.toggleMute()
        live.onMicLevel?(0.8) // may zero level once if non-zero
        posts = 0
        for _ in 0..<5 { live.onMicLevel?(0.8) }
        #expect(posts == 0, "wireLive must not post TalkController.levelChanged while muted (got \(posts))")
        #expect(talk.level == 0)

        talk.end()
        #expect(await waitUntil { !talk.isLive })
        await talk.resetForTests()
    }

    // MARK: - VR-9: LiveWordsView caching across repeated height/layout calls

    @Test func liveWordsViewCachesLinesHeightAndFittedLayout() throws {
        let view = LiveWordsView(frame: CGRect(x: 0, y: 0, width: 280, height: 80))
        view.maxLines = 3
        let longSettled = (1...120).map { "word\($0)" }.joined(separator: " ")
        view.update(LiveWordsText(settled: longSettled, pending: "still speaking"), listening: true)
        let firstHeight = view.height(for: 280)
        view.frame = CGRect(x: 0, y: 0, width: 280, height: firstHeight)
        view.layoutIfNeeded()

        let start = CACurrentMediaTime()
        for _ in 0..<150 {
            let h = view.height(for: 280)
            #expect(h == firstHeight)
            view.setNeedsLayout()
            view.layoutIfNeeded()
        }
        let elapsed = CACurrentMediaTime() - start

        // Unpatched main runs 300 full binary-search TextKit passes (>0.15s); cached hits finish in <2 ms.
        #expect(elapsed < 0.025, "150 cached height()+layoutIfNeeded() cycles took \(String(format: "%.3f", elapsed))s (expected < 0.025s)")

        // Changing text / width / maxLines invalidates cache properly.
        view.update(LiveWordsText(settled: "Short phrase", pending: ""), listening: false)
        let shortHeight = view.height(for: 280)
        #expect(shortHeight < firstHeight - 10)
        let label = try #require(MemoViewTests.descendant(UILabel.self, in: view))
        view.frame = CGRect(x: 0, y: 0, width: 280, height: shortHeight)
        view.layoutIfNeeded()
        #expect(label.attributedText?.string == "Short phrase")
    }

    // MARK: - VR-11: MemoBubbleView.playerChanged guard & MemoPlaybackContexts LRU cap

    private func makeMemoBubbleView(path: String, scope: String) throws -> MemoBubbleView {
        let style = ChatStyle.make(category: .large)
        let message = ChatMessage(
            id: "stored-row-\(path)-user",
            role: .user,
            parts: [.text("MEDIA:\"\(path)\"\n\nVoice memo transcript: Quick check.")],
            timestamp: Date(),
            rowId: 1
        )
        let input = ChatRowBuilder.Input(messages: [message], isRunning: false, botName: "Ivy", expanded: [], scope: scope)
        let row = try #require(ChatRowBuilder.build(input).filter(\.isBubble).first)
        guard case .bubble(let spec) = row.kind, let memo = spec.memo else {
            throw NSError(domain: "VoiceUIPerfTests", code: 1)
        }
        let layout = MemoBubbleLayout.make(spec, memo: memo, row: row, width: 390, style: style)
        guard case .bubble(let bubble) = layout.content, let geometry = bubble.memo else {
            throw NSError(domain: "VoiceUIPerfTests", code: 2)
        }
        let view = MemoBubbleView(frame: CGRect(origin: .zero, size: bubble.frame.size))
        view.configure(geometry, scope: scope, speaker: "You")
        return view
    }

    @Test func memoBubbleViewPlayerChangedSkipsIdleBubbles() throws {
        MemoPlayer.shared.stop()
        let savedSpeed = UserDefaults.standard.object(forKey: MemoPlayer.speedKey)
        UserDefaults.standard.set(1.0, forKey: MemoPlayer.speedKey)
        defer {
            MemoPlayer.shared.stop()
            UserDefaults.standard.set(savedSpeed, forKey: MemoPlayer.speedKey)
        }

        let scope = "acct|ivy|perf-bubbles"
        var bubbles: [MemoBubbleView] = []
        var playButtons: [UIControl] = []
        for i in 0..<10 {
            let bubble = try makeMemoBubbleView(path: "/g/memo-\(i).m4a", scope: scope)
            let playButton = try #require(MemoViewTests.descendant(UIControl.self, in: bubble, id: "memo.play"))
            playButton.accessibilityLabel = "sentinel"
            bubbles.append(bubble)
            playButtons.append(playButton)
        }

        // Notify that only memo-0 changed; idle bubbles 1...9 must NOT run updatePlayback().
        NotificationCenter.default.post(
            name: MemoPlayer.didChange,
            object: MemoPlayer.shared,
            userInfo: [MemoPlayer.pathKey: "/g/memo-0.m4a"]
        )

        #expect(playButtons[0].accessibilityLabel == "Play Voice Memo", "affected bubble must update on playerChanged")
        for i in 1..<10 {
            #expect(playButtons[i].accessibilityLabel == "sentinel",
                    "idle MemoBubbleView \(i) must not run updatePlayback() when an unrelated memo changed")
        }
    }

    @Test func memoPlaybackContextsCapsEntriesWithLRU() {
        let client = FakeGatewayClient()
        let prefix = "lru-scope-\(UUID().uuidString)-"
        for i in 0..<64 {
            MemoPlaybackContexts.register(scope: "\(prefix)\(i)", client: client, profile: "ivy")
        }
        var retained = 0
        for i in 0..<64 {
            if MemoPlaybackContexts.context("\(prefix)\(i)") != nil { retained += 1 }
        }
        #expect(retained <= 32, "MemoPlaybackContexts must bound retained entries to <= 32 (got \(retained))")
        // Newest entries remain; oldest entries were evicted.
        #expect(MemoPlaybackContexts.context("\(prefix)63") != nil)
        #expect(MemoPlaybackContexts.context("\(prefix)0") == nil)
    }
}
