// Lane D proof tests for I-10 (VR-1, VR-2) and I-35 (VR-13):
// - VR-1: LiveWordsTidy precompiled lookup + incremental settled caching (avoids O(N^2) per-partial work)
// - VR-2: LiveTalkLoop wholeAnswers short-circuit, incremental streaming sanitization in LiveTalkLoop/TalkLoop,
//         and O(1) UTF-8 byte offsets in SpeechFeed
// - VR-13: PCMCarry zero-copy aligned fast path

import Foundation
import QuartzCore
import Testing
@testable import HermesHQNative

@Suite(.serialized)
struct VoiceStreamTextPerfTests {

    // MARK: - VR-1: LiveWordsTidy incremental partials

    @Test func liveWordsTidyIncrementalPartialsStayFastAndExact() {
        var fixes: [WordFix] = [
            WordFix(heard: "Kua", meant: "CUA"),
            WordFix(heard: "from mountain", meant: "for Robin"),
        ]
        for i in 0..<148 {
            fixes.append(WordFix(heard: "misheard\(i) phrase\(i)", meant: "FixedTerm\(i)"))
        }
        let names = LiveWordsTidy.builtInNames + [
            "Cobalt Engine", "NovaPilot", "Orbit Craft", "Amber Studio",
            "VegaCloud", "Prism Bridge", "Quartz Lab", "LumenWorks",
        ]
        let tidy = LiveWordsTidy(fixes: fixes, names: names)

        // Build 100 incremental LiveWordsText updates growing settled + pending up to ~300 words.
        let sentences = [
            "So, uh, check the clawed code branch before lunch.",
            "Then open test flight and review the iphone build.",
            "Ask Kua to send notes from mountain about home assistant.",
            "We also tested novapilot with chat gpt on github.",
            "Keep the draft concise and clear for the team.",
        ]
        var updates: [LiveWordsText] = []
        var settledWords: [String] = []
        for step in 0..<100 {
            let chunk = sentences[step % sentences.count].split(separator: " ").map(String.init)
            if step % 2 == 0 {
                // Pending grows while settled is unchanged.
                updates.append(LiveWordsText(
                    settled: settledWords.joined(separator: " "),
                    pending: chunk.prefix(3).joined(separator: " ")
                ))
            } else {
                // Segment settles, new pending appears.
                settledWords.append(contentsOf: chunk)
                updates.append(LiveWordsText(
                    settled: settledWords.joined(separator: " "),
                    pending: "um, checking next"
                ))
            }
        }
        let finalSettled = settledWords.joined(separator: " ")
        let finalPending = "open clawed code"
        updates.append(LiveWordsText(settled: finalSettled, pending: finalPending))

        let start = CACurrentMediaTime()
        var last = LiveWordsText()
        for update in updates {
            last = tidy.apply(update)
        }
        let elapsed = CACurrentMediaTime() - start

        // Exactness against fresh single-shot tidy.
        let fresh = LiveWordsTidy(fixes: fixes, names: names)
        let expected = LiveWordsText(settled: fresh.apply(finalSettled), pending: fresh.apply(finalPending))
        #expect(last == expected)
        #expect(last.whole.contains("Claude Code"))
        #expect(last.whole.contains("TestFlight"))
        #expect(last.whole.contains("iPhone"))
        #expect(last.whole.contains("CUA"))
        #expect(last.whole.contains("for Robin"))
        #expect(!last.whole.contains(" uh,"))
        // Unpatched main re-sorts 150 fixes + scans all 25 names/phonetics + re-tidies full settled 100x (>1.5s).
        // Precompiled + incremental settled caching finishes in a few milliseconds.
        #expect(elapsed < 0.25, "100 incremental LiveWordsTidy updates took \(String(format: "%.3f", elapsed))s (expected < 0.25s)")
    }

    // MARK: - VR-2: LiveTalkLoop wholeAnswers streaming guard

    private static func richMarkdownBlocks(count: Int) -> String {
        var parts: [String] = []
        parts.reserveCapacity(count)
        for i in 0..<count {
            switch i % 4 {
            case 0:
                parts.append("Step \(i) checks [the deployment docs](https://example.invalid/run/\(i)) and confirms `service_\(i)` is healthy.")
            case 1:
                parts.append("""
                | Service | Status | Notes |
                | --- | --- | --- |
                | worker-\(i) | ok | latency 12 ms |
                | queue-\(i) | ok | depth 0 |
                """)
            case 2:
                parts.append("```swift\nlet check\(i) = true // skipped by speech\nprint(check\(i))\n```")
            default:
                parts.append("- Item \(i) verified with **zero** regressions and clean logs.")
            }
        }
        return parts.joined(separator: "\n\n")
    }

    @Test func liveTalkLoopWholeAnswersSkipsStreamingSanitization() {
        let full = Self.richMarkdownBlocks(count: 64)
        let step = max(1, full.count / 150)
        var prefixes: [String] = []
        var idx = full.startIndex
        while idx < full.endIndex {
            let next = full.index(idx, offsetBy: step, limitedBy: full.endIndex) ?? full.endIndex
            prefixes.append(String(full[..<next]))
            idx = next
        }

        var state = TalkLoopState(now: 1000, speaksReplies: true)
        var live = LiveTalkState()
        live.engine = .grokLive
        live.gateway = false
        #expect(live.wholeAnswers)

        _ = LiveTalkLoop.reduce(&state, &live, .start, now: 1000)
        _ = LiveTalkLoop.reduce(&state, &live, .sessionReady, now: 1001)
        _ = LiveTalkLoop.reduce(&state, &live, .transcript(LiveTranscriptFragment(speaker: .user, text: "Check status", startMs: 100, endMs: 200)), now: 1002)
        _ = LiveTalkLoop.reduce(&state, &live, .askAgent(id: "call-1", request: "Check status"), now: 1003)
        _ = LiveTalkLoop.reduce(&state, &live, .turnRunning(true), now: 1004)

        let start = CACurrentMediaTime()
        var streamingSpeaks = 0
        for (i, prefix) in prefixes.enumerated() {
            let effects = LiveTalkLoop.reduce(&state, &live, .reply(SpokenReply(messageId: "r-whole", text: prefix, pending: true)), now: 1005 + Double(i) * 0.1)
            for effect in effects {
                if case .speak = effect { streamingSpeaks += 1 }
            }
        }
        let streamingElapsed = CACurrentMediaTime() - start

        #expect(streamingSpeaks == 0, "wholeAnswers must not emit partial .speak while streaming")
        // Unpatched main runs SpeechText.sanitizeForSpeech (19 regexes + table parser) 150x before checking wholeAnswers (>0.25s).
        #expect(streamingElapsed < 0.03, "wholeAnswers streaming ticks took \(String(format: "%.3f", streamingElapsed))s (expected < 0.03s)")

        // Once finished, the full sanitized answer is spoken once.
        let finalReply = SpokenReply(messageId: "r-whole", text: full, pending: false)
        _ = LiveTalkLoop.reduce(&state, &live, .reply(finalReply), now: 1050)
        let doneEffects = LiveTalkLoop.reduce(&state, &live, .turnRunning(false), now: 1051)
        let spokenChunks = doneEffects.compactMap { effect -> String? in
            if case .speak(_, let text) = effect { return text }
            return nil
        }
        #expect(spokenChunks == [LiveTalkLoop.speech(finalReply)])
    }

    // MARK: - VR-2: Streaming sanitization scaling in LiveTalkLoop (GPT-Live) & TalkLoop (Standard)

    private static func streamingPrefixes(for text: String, ticks: Int) -> [String] {
        let step = max(1, text.count / ticks)
        var out: [String] = []
        out.reserveCapacity(ticks + 1)
        var idx = text.startIndex
        while idx < text.endIndex {
            idx = text.index(idx, offsetBy: step, limitedBy: text.endIndex) ?? text.endIndex
            out.append(String(text[..<idx]))
        }
        return out
    }

    private static func runGPTLiveStream(_ text: String, ticks: Int) -> (elapsed: TimeInterval, spoken: String) {
        let prefixes = streamingPrefixes(for: text, ticks: ticks)
        var state = TalkLoopState(now: 1000, speaksReplies: true)
        var live = LiveTalkState()
        live.engine = .gptLive
        _ = LiveTalkLoop.reduce(&state, &live, .start, now: 1000)
        _ = LiveTalkLoop.reduce(&state, &live, .sessionReady, now: 1001)
        _ = LiveTalkLoop.reduce(&state, &live, .transcript(LiveTranscriptFragment(speaker: .user, text: "Status report", startMs: 100, endMs: 200)), now: 1002)
        _ = LiveTalkLoop.reduce(&state, &live, .delegation(id: "del-1"), now: 1003)
        _ = LiveTalkLoop.reduce(&state, &live, .turnRunning(true), now: 1004)

        var spoken = ""
        let start = CACurrentMediaTime()
        for (i, prefix) in prefixes.enumerated() {
            let effects = LiveTalkLoop.reduce(&state, &live, .reply(SpokenReply(messageId: "r-gpt", text: prefix, pending: true)), now: 1005 + Double(i) * 0.1)
            for effect in effects {
                if case .speak(_, let chunk) = effect { spoken += chunk }
            }
        }
        let endEffects = LiveTalkLoop.reduce(&state, &live, .reply(SpokenReply(messageId: "r-gpt", text: text, pending: false)), now: 1099)
            + LiveTalkLoop.reduce(&state, &live, .turnRunning(false), now: 1100)
        let elapsed = CACurrentMediaTime() - start
        for effect in endEffects {
            if case .speak(_, let chunk) = effect { spoken += chunk }
        }
        return (elapsed, spoken)
    }

    private static func runStandardTalkStream(_ text: String, ticks: Int) -> (elapsed: TimeInterval, spokenText: String, feeds: Int) {
        let prefixes = streamingPrefixes(for: text, ticks: ticks)
        var state = TalkLoopState(now: 1000, speaksReplies: true)
        _ = TalkLoop.reduce(&state, .start, now: 1000)
        _ = TalkLoop.reduce(&state, .micReady, now: 1001)
        _ = TalkLoop.reduce(&state, .takeEnded(file: URL(fileURLWithPath: "/tmp/t.wav"), heardSpeech: true, meterFailed: false, ms: 1500), now: 1002)
        _ = TalkLoop.reduce(&state, .transcript("Status report"), now: 1003)
        _ = TalkLoop.reduce(&state, .turnRunning(true), now: 1004)

        var feeds = 0
        let start = CACurrentMediaTime()
        for (i, prefix) in prefixes.enumerated() {
            let effects = TalkLoop.reduce(&state, .reply(SpokenReply(messageId: "r-std", text: prefix, pending: true)), now: 1005 + Double(i) * 0.1)
            for effect in effects {
                if case .feedSpeech = effect { feeds += 1 }
            }
        }
        let finalEffects = TalkLoop.reduce(&state, .reply(SpokenReply(messageId: "r-std", text: text, pending: false)), now: 1099)
        let elapsed = CACurrentMediaTime() - start
        for effect in finalEffects {
            if case .feedSpeech = effect { feeds += 1 }
        }
        return (elapsed, state.spokenText, feeds)
    }

    @Test func liveTalkLoopAndTalkLoopStreamingSanitizeScalesLinearly() {
        let small = Self.richMarkdownBlocks(count: 20)
        let large = Self.richMarkdownBlocks(count: 60)

        let gptSmall = Self.runGPTLiveStream(small, ticks: 60)
        let gptLarge = Self.runGPTLiveStream(large, ticks: 180)
        let expectedGPT = LiveTalkLoop.speech(SpokenReply(messageId: "r-gpt", text: large, pending: false))
        let norm: (String) -> [String] = { $0.split(whereSeparator: \.isWhitespace).map(String.init) }
        #expect(norm(gptLarge.spoken) == norm(expectedGPT))
        let gptRatio = gptLarge.elapsed / max(gptSmall.elapsed, 0.001)
        #expect(gptLarge.elapsed < 0.15, "GPT-Live 180 streaming ticks took \(String(format: "%.3f", gptLarge.elapsed))s (expected < 0.15s)")
        #expect(gptRatio < 5.5, "GPT-Live 3x streaming ratio was \(String(format: "%.2f", gptRatio))x (expected near-linear < 5.5x)")

        let stdSmall = Self.runStandardTalkStream(small, ticks: 60)
        let stdLarge = Self.runStandardTalkStream(large, ticks: 180)
        #expect(norm(stdLarge.spokenText) == norm(SpeechText.sanitizeForSpeech(large)))
        #expect(stdLarge.feeds > 0)
        let stdRatio = stdLarge.elapsed / max(stdSmall.elapsed, 0.001)
        #expect(stdLarge.elapsed < 0.15, "Standard TalkLoop 180 streaming ticks took \(String(format: "%.3f", stdLarge.elapsed))s (expected < 0.15s)")
        #expect(stdRatio < 5.5, "Standard TalkLoop 3x streaming ratio was \(String(format: "%.2f", stdRatio))x (expected near-linear < 5.5x)")
    }

    // MARK: - VR-2: SpeechFeed O(1) UTF-8 byte offsets

    @Test func speechFeedNextStreamTextScalesLinearlyWithUTF8Offsets() {
        let unit = "Status update for cafe\u{301} team \u{1F468}\u{200D}\u{1F469}\u{200D}\u{1F467} — latency is steady and all checks passed. "

        func measure(repeats: Int) -> (elapsed: Double, out: String, full: String) {
            let full = String(repeating: unit, count: repeats)
            let step = 200
            var idx = full.startIndex
            var prefixes: [String] = []
            while idx < full.endIndex {
                idx = full.index(idx, offsetBy: step, limitedBy: full.endIndex) ?? full.endIndex
                prefixes.append(String(full[..<idx]))
            }
            var feed = SpeechFeed()
            var out = ""
            let start = CACurrentMediaTime()
            for prefix in prefixes {
                feed.set(prefix)
                if let chunk = feed.nextStreamText(finished: false) {
                    out += chunk
                }
            }
            if let tail = feed.nextStreamText(finished: true) {
                out += tail
            }
            return (CACurrentMediaTime() - start, out, full)
        }

        let small = measure(repeats: 400)
        let large = measure(repeats: 1_200) // 3x length (~110 KB UTF-8, ~550 ticks)
        let ratio = large.elapsed / max(small.elapsed, 0.0005)

        #expect(small.out == small.full)
        #expect(large.out == large.full)
        // Unpatched main walks unicodeScalars.count + dropFirst from startIndex on every tick (O(N^2), >0.15s, ~9x ratio).
        #expect(large.elapsed < 0.025,
                "SpeechFeed 3x streaming over 110 KB took \(String(format: "%.3f", large.elapsed))s (expected < 0.025s)")
        #expect(ratio < 5.5,
                "SpeechFeed 3x scaling ratio was \(String(format: "%.2f", ratio))x (expected near-linear < 5.5x)")
    }

    // MARK: - VR-13: PCMCarry zero-copy aligned fast path

    @Test func pcmCarryAlignedFastPathIsZeroCopy() {
        var carry = Data()
        for frame in [2, 4] {
            for i in 0..<500 {
                let input = Data(repeating: UInt8(i & 0xFF), count: 4_800)
                let inputAddress = input.withUnsafeBytes { $0.baseAddress }
                let out = PCMCarry.take(&carry, adding: input, frameBytes: frame)
                let outAddress = out.withUnsafeBytes { $0.baseAddress }
                #expect(carry.isEmpty)
                #expect(out.count == input.count)
                #expect(outAddress == inputAddress, "aligned empty-carry PCM chunk must return zero-copy Data")
            }
        }
        // Unaligned carry still reassembles sample-for-sample.
        var oddCarry = Data()
        let a = PCMCarry.take(&oddCarry, adding: Data([1, 2, 3, 4, 5]), frameBytes: 4)
        let b = PCMCarry.take(&oddCarry, adding: Data([6, 7, 8]), frameBytes: 4)
        #expect(a == Data([1, 2, 3, 4]))
        #expect(b == Data([5, 6, 7, 8]))
        #expect(oddCarry.isEmpty)
    }

    // MARK: - VR-2: StreamSanitizer parity after an empty-sanitizing leading paragraph (>= 160 bytes)

    @Test func streamSanitizerPreservesWordsAfterLeadingCodeBlockParagraph() {
        let codeBlock = """
            ```swift
            let longSampleConfigurationIdentifierOne = "abcdefghijklmnopqrstuvwxyz0123456789"
            let longSampleConfigurationIdentifierTwo = "0123456789abcdefghijklmnopqrstuvwxyz"
            print(longSampleConfigurationIdentifierOne, longSampleConfigurationIdentifierTwo)
            ```

            """ + "\n"
        let p2 = "Thinking... real reply words stay spoken after a leading code block.\n\n"
        let p3 = "- bullet item also stays verbatim in spoken text."
        let full = codeBlock + p2 + p3
        let expected = SpeechText.sanitizeForSpeech(full)
        let norm: (String) -> [String] = { $0.split(whereSeparator: \.isWhitespace).map(String.init) }

        let std = Self.runStandardTalkStream(full, ticks: 12)
        #expect(norm(std.spokenText) == norm(expected),
                "TalkLoop StreamSanitizer diverged after empty leading code block: got '\(std.spokenText)' vs expected '\(expected)'")
        #expect(std.spokenText.contains("Thinking"), "must not strip 'Thinking...' on paragraph 2 after a leading fenced code block")
        #expect(std.spokenText.contains("- bullet"), "must not strip '- ' on paragraph 3 after a leading fenced code block")

        let gpt = Self.runGPTLiveStream(full, ticks: 12)
        let expectedGPT = LiveTalkLoop.speech(SpokenReply(messageId: "r-gpt", text: full, pending: false))
        #expect(norm(gpt.spoken) == norm(expectedGPT),
                "LiveTalkLoop StreamSanitizer diverged after empty leading code block: got '\(gpt.spoken)' vs expected '\(expectedGPT)'")
    }
}
