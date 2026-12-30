// Lane D proof tests for I-11 (VR-3, VR-4):
// - VR-3: MemoLiveWave CADisplayLink pause on AppVisibility, MemoLockedRow 15 Hz layout thrash + pulse pause
//         + reviewLink resume on foreground return, DictationRow pulse/spinner pause, DictationController &
//         MemoRecorder background 15 Hz timer suspension
// - VR-4: GrokLiveWire / GeminiLiveWire direct mic frame encoding without JSONEncoder slash-escape bloat
//         and GrokLiveAudio concurrency/lifecycle safety

import AVFAudio
import Foundation
import QuartzCore
import Testing
import UIKit
@testable import HermesHQNative

@Suite(.serialized)
@MainActor
struct RecordingAndLiveAudioPerfTests {

    private func makeHostedWindow(width: CGFloat = 390, height: CGFloat = 200) -> UIWindow? {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first else { return nil }
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: width, height: height)
        window.rootViewController = UIViewController()
        window.isHidden = false
        return window
    }

    private func pulsingDotLayer(in root: UIView) -> CALayer? {
        if root.layer.animation(forKey: "pulse") != nil { return root.layer }
        for sub in root.subviews {
            if let hit = pulsingDotLayer(in: sub) { return hit }
        }
        return nil
    }

    private func shapeMaskLayer(in wave: MemoLiveWave) -> CAShapeLayer? {
        for sub in wave.layer.sublayers ?? [] {
            if let shape = sub.mask as? CAShapeLayer { return shape }
        }
        return nil
    }

    // MARK: - VR-3: MemoLiveWave CADisplayLink pauses when AppVisibility.isVisible == false

    @Test func memoLiveWaveDisplayLinkPausesWhenBackgroundedAndResumes() async throws {
        guard let window = makeHostedWindow() else { Issue.record("no window scene"); return }
        let priorVisible = AppVisibility.shared.visibleOverride
        defer {
            AppVisibility.shared.visibleOverride = priorVisible
            window.isHidden = true
        }
        AppVisibility.shared.visibleOverride = true

        let wave = MemoLiveWave(frame: CGRect(x: 0, y: 0, width: 220, height: 32))
        window.rootViewController?.view.addSubview(wave)
        wave.feed(level: 0.8, levels: [0.3, 0.5, 0.8], running: true)
        wave.layoutIfNeeded()
        try? await Task.sleep(for: .milliseconds(80))

        let mask = try #require(shapeMaskLayer(in: wave))
        // Hide app: CADisplayLink must pause so bars.path stops rebuilding every frame.
        AppVisibility.shared.visibleOverride = false
        try? await Task.sleep(for: .milliseconds(60))
        let frozenPath = mask.path
        try? await Task.sleep(for: .milliseconds(200))
        #expect(mask.path == frozenPath, "MemoLiveWave display link must pause while AppVisibility.isVisible == false")

        // Return to foreground: CADisplayLink resumes advancing bars.path.
        AppVisibility.shared.visibleOverride = true
        wave.feed(level: 0.9, levels: [0.3, 0.5, 0.9], running: true)
        #expect(await waitUntil(timeout: .seconds(2)) { mask.path != frozenPath }, "MemoLiveWave display link must resume on foreground return")
    }

    // MARK: - VR-3: MemoLockedRow layout thrash, dot pulse pause, and reviewLink foreground resume

    @Test func memoLockedRowSkipsRedundantLayoutAndPausesPulseInBackground() async throws {
        guard let window = makeHostedWindow() else { Issue.record("no window scene"); return }
        let priorVisible = AppVisibility.shared.visibleOverride
        defer {
            AppVisibility.shared.visibleOverride = priorVisible
            window.isHidden = true
        }
        AppVisibility.shared.visibleOverride = true

        let row = MemoLockedRow(frame: CGRect(x: 0, y: 0, width: 340, height: 44))
        window.rootViewController?.view.addSubview(row)
        row.showLocked(seconds: 1.0, limit: 600, level: 0.4, levels: [0.4], ending: false)
        row.layoutIfNeeded()
        #expect(!row.layer.needsLayout())

        // 15 ticks within the same displayed second ("0:01") with only level changing must NOT dirty row layout.
        for tick in 1...15 {
            let level = 0.2 + Double(tick % 5) * 0.15
            row.showLocked(seconds: 1.0 + Double(tick) * 0.05, limit: 600, level: level, levels: [0.4, level], ending: false)
            #expect(!row.layer.needsLayout(), "MemoLockedRow.showLocked must not call setNeedsLayout() when only level changed (tick \(tick))")
        }

        // Advancing to the next displayed second ("0:02") DOES dirty layout.
        row.showLocked(seconds: 2.05, limit: 600, level: 0.5, levels: [0.4, 0.5], ending: false)
        #expect(row.layer.needsLayout(), "MemoLockedRow.showLocked must lay out when displayed second changes")
        row.layoutIfNeeded()

        // Dot pulse pauses on AppVisibility.didChange(visible: false) and resumes on foreground return.
        let dotLayer = try #require(pulsingDotLayer(in: row))
        AppVisibility.shared.visibleOverride = false
        #expect(dotLayer.animation(forKey: "pulse") == nil, "MemoLockedRow dot pulse must stop when backgrounded")
        AppVisibility.shared.visibleOverride = true
        #expect(dotLayer.animation(forKey: "pulse") != nil, "MemoLockedRow dot pulse must resume on foreground return")
    }

    @Test func memoLockedRowReviewLinkResumesOnForegroundReturn() async throws {
        guard let window = makeHostedWindow() else { Issue.record("no window scene"); return }
        let priorVisible = AppVisibility.shared.visibleOverride
        let accountId = "review-link-\(UUID().uuidString)"
        let recording = try VoiceTestStores.recording(accountId, seconds: 5)
        defer {
            MemoPlayer.shared.stop()
            MemoPaths.remove(recording.path)
            AppVisibility.shared.visibleOverride = priorVisible
            window.isHidden = true
        }
        AppVisibility.shared.visibleOverride = true

        let row = MemoLockedRow(frame: CGRect(x: 0, y: 0, width: 340, height: 44))
        window.rootViewController?.view.addSubview(row)
        let url = URL(fileURLWithPath: recording.path)
        MemoPlayer.shared.play(recording.path) { url }
        #expect(await waitUntil(timeout: .seconds(4)) { MemoPlayer.shared.state(of: recording.path) == .playing })
        row.showReview(file: recording, ending: false)
        row.layoutIfNeeded()

        // Pause display link via background transition.
        AppVisibility.shared.visibleOverride = false
        try? await Task.sleep(for: .milliseconds(150))

        // Return to foreground: reviewLink must resume updating the countdown timer label.
        let wave = try #require(MemoViewTests.descendant(MemoWaveView.self, in: row))
        let timerLabel = try #require(wave.superview?.subviews.compactMap { $0 as? UILabel }.first)
        AppVisibility.shared.visibleOverride = true
        let textAtResume = timerLabel.text
        let updated = await waitUntil(timeout: .seconds(2.5)) {
            MemoPlayer.shared.state(of: recording.path) == .playing && timerLabel.text != textAtResume
        }
        #expect(updated, "MemoLockedRow reviewLink must resume ticking after returning to foreground")
    }

    // MARK: - VR-3: DictationRow dot pulse & spinner pause in background

    @Test func dictationRowPausesPulseAndSpinnerWhenBackgrounded() throws {
        guard let window = makeHostedWindow() else { Issue.record("no window scene"); return }
        let priorVisible = AppVisibility.shared.visibleOverride
        defer {
            AppVisibility.shared.visibleOverride = priorVisible
            window.isHidden = true
        }
        AppVisibility.shared.visibleOverride = true

        let row = DictationRow(style: .composer, frame: CGRect(x: 0, y: 0, width: 340, height: 44))
        window.rootViewController?.view.addSubview(row)
        row.show(phase: .recording, elapsed: 1, level: 0.4, levels: [0.4], limit: 120)
        row.layoutIfNeeded()

        let dotLayer = try #require(pulsingDotLayer(in: row))
        AppVisibility.shared.visibleOverride = false
        #expect(dotLayer.animation(forKey: "pulse") == nil, "DictationRow dot pulse must pause while backgrounded")
        AppVisibility.shared.visibleOverride = true
        #expect(dotLayer.animation(forKey: "pulse") != nil, "DictationRow dot pulse must resume in foreground")

        let spinner = try #require(MemoViewTests.descendant(UIActivityIndicatorView.self, in: row))
        row.show(phase: .transcribing, elapsed: 2, level: 0, levels: [], limit: 120)
        #expect(spinner.isAnimating)
        AppVisibility.shared.visibleOverride = false
        #expect(!spinner.isAnimating, "DictationRow spinner must stop animating while backgrounded")
        AppVisibility.shared.visibleOverride = true
        #expect(spinner.isAnimating, "DictationRow spinner must resume animating in foreground")
    }

    // MARK: - VR-3: DictationController & MemoRecorder pause 15 Hz polling in background

    @Test func dictationControllerPauses15HzLevelTimerInBackground() async {
        let priorVisible = AppVisibility.shared.visibleOverride
        let events = NotificationCenter()
        let controller = DictationController(eventCenter: events)
        let recorder = FakeDictationRecorder()
        controller.canListenLocally = { false }
        controller.makeWords = { _ in nil }
        controller.tapsMicrophone = false
        controller.makeRecorder = { recorder }
        controller.loadConfig = { _ in TalkConfig() }
        controller.transcribe = { _, _ in .success("ok") }
        controller.holdsLeases = false
        controller.haptics = false
        controller.isOnScreen = { true }

        var levelPosts = 0
        let token = NotificationCenter.default.addObserver(forName: DictationController.levelChanged, object: controller, queue: .main) { _ in
            MainActor.assumeIsolated { levelPosts += 1 }
        }
        defer {
            NotificationCenter.default.removeObserver(token)
            controller.cancel()
            AppVisibility.shared.visibleOverride = priorVisible
            KeepAwake.reset()
            AudioSessionCoordinator.shared.reset()
        }

        AppVisibility.shared.visibleOverride = true
        let chat = FakeTalkChat()
        controller.start(in: chat) { _ in }
        #expect(await waitUntil { controller.phase == .recording })
        #expect(await waitUntil { levelPosts >= 2 })

        // Background: 15 Hz UI level polling must stop.
        AppVisibility.shared.visibleOverride = false
        try? await Task.sleep(for: .milliseconds(50))
        let countAfterHide = levelPosts
        try? await Task.sleep(for: .milliseconds(350))
        #expect(levelPosts == countAfterHide, "DictationController must not post 15 Hz levelChanged while backgrounded (got \(levelPosts - countAfterHide))")

        // Foreground return: 15 Hz polling resumes.
        AppVisibility.shared.visibleOverride = true
        #expect(await waitUntil(timeout: .seconds(1)) { levelPosts > countAfterHide })
    }

    #if DEBUG && targetEnvironment(simulator)
    @Test func memoRecorderPauses15HzLevelEventsInBackground() async throws {
        let priorVisible = AppVisibility.shared.visibleOverride
        let recorder = MemoRecorder.shared
        let priorFixture = recorder.fixture
        let priorBg = recorder.continuesInBackground
        let priorOnEvent = recorder.onEvent
        var startedId: String?
        var levelEvents = 0
        defer {
            recorder.onEvent = priorOnEvent
            recorder.continuesInBackground = priorBg
            recorder.fixture = priorFixture
            AppVisibility.shared.visibleOverride = priorVisible
            AudioSessionCoordinator.shared.reset()
            KeepAwake.reset()
        }

        AppVisibility.shared.visibleOverride = true
        recorder.fixture = MemoRecorder.Fixture(permission: "granted", startDelay: 0.01)
        recorder.continuesInBackground = true
        recorder.onEvent = { event in
            if case .level = event { levelEvents += 1 }
        }
        let (id, _) = try await recorder.begin()
        startedId = id
        #expect(await waitUntil { levelEvents >= 2 })

        AppVisibility.shared.visibleOverride = false
        try? await Task.sleep(for: .milliseconds(50))
        let countAfterHide = levelEvents
        try? await Task.sleep(for: .milliseconds(350))
        #expect(levelEvents == countAfterHide, "MemoRecorder must not emit 15 Hz .level events while backgrounded (got \(levelEvents - countAfterHide))")

        AppVisibility.shared.visibleOverride = true
        #expect(await waitUntil(timeout: .seconds(1)) { levelEvents > countAfterHide })
        if let startedId {
            _ = try? await recorder.end(id: startedId, action: .cancel)
        }
    }
    #endif

    // MARK: - VR-4: Live socket mic PCM framing avoids JSONEncoder overhead/escaping

    @Test func liveVoiceWireEncodesMicAudioDirectlyWithoutJSONEncoderSlashEscaping() throws {
        // Base64 of 0xFF bytes contains '/' characters ("////"), which JSONEncoder escapes as "\/".
        let pcm = Data(repeating: 0xFF, count: 4_800)
        let grokFrame = GrokLiveWire.append(pcm)
        let geminiFrame = GeminiLiveWire.microphone(pcm)

        // Direct template avoids JSONEncoder allocation + slash-escaping overhead while emitting exact valid JSON.
        #expect(!grokFrame.contains("\\/"), "GrokLiveWire.append should format base64 directly without JSONEncoder slash-escaping")
        #expect(!geminiFrame.contains("\\/"), "GeminiLiveWire.microphone should format base64 directly without JSONEncoder slash-escaping")

        let grokJSON = try JSONValue.parse(Data(grokFrame.utf8))
        #expect(grokJSON["type"]?.string == "input_audio_buffer.append")
        #expect(grokJSON["audio"]?.string.flatMap { Data(base64Encoded: $0) } == pcm)

        let geminiJSON = try JSONValue.parse(Data(geminiFrame.utf8))
        #expect(geminiJSON["realtimeInput"]?["audio"]?["mimeType"]?.string == "audio/pcm;rate=16000")
        #expect(geminiJSON["realtimeInput"]?["audio"]?["data"]?.string.flatMap { Data(base64Encoded: $0) } == pcm)
    }

    // MARK: - VR-4: GrokLiveAudio barge-in flushAsync clears isPlaying immediately while AudioWork.queue is held

    @Test func grokLiveAudioBargeInClearsIsPlayingImmediatelyWhileAudioQueueHeld() async {
        let audio = GrokLiveAudio()
        let held = DispatchSemaphore(value: 0)
        let release = DispatchSemaphore(value: 0)
        AudioWork.later {
            held.signal()
            _ = release.wait(timeout: .now() + .seconds(2))
        }
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            DispatchQueue.global(qos: .userInitiated).async {
                _ = held.wait(timeout: .now() + .seconds(2))
                cont.resume()
            }
        }
        defer { release.signal() }

        let pcm = Data(repeating: 0x01, count: 960)
        audio.playAsync(pcm)
        audio.playAsync(pcm)
        #expect(audio.isPlaying, "queued playAsync chunks should mark audio.isPlaying == true")

        audio.flushAsync()
        #expect(!audio.isPlaying, "barge-in flushAsync must clear isPlaying immediately even while AudioWork.queue is still blocked")

        // Subsequent playAsync after barge-in must remain playing and not be undercounted when cancelled chunks drain.
        audio.playAsync(pcm)
        #expect(audio.isPlaying)
        release.signal()
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            AudioWork.later { cont.resume() }
        }
        #expect(!audio.isPlaying)
    }
}
