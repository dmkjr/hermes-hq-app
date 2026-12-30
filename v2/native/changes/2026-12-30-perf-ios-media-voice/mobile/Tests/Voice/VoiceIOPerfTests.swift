// Lane D proof tests for I-26 Voice (VR-7):
// - EngineSpeechOutput.playClip offloads AVAudioPlayer construction, temp file write, and removeItem onto AudioWork.queue
// - MemoAccountStores.activate hydrates asynchronously without blocking @MainActor on sync disk reads
// - MemoPlaybackCache.adopt offloads directory eviction off @MainActor
// - MemoAccountStores.deactivate(purge:) / MemoPaths.purge avoid main-thread stalls and account-switch collisions

import Foundation
import Synchronization
import Testing
@testable import HermesHQNative

@Suite(.serialized)
@MainActor
struct VoiceIOPerfTests {

    // MARK: - VR-7: EngineSpeechOutput.playClip runs player init & file I/O on AudioWork.queue

    @Test func engineSpeechOutputPlayClipOffloadsPlayerInitAndFileIOToAudioWorkQueue() async {
        let release = DispatchSemaphore(value: 0)
        // Hold AudioWork.queue open; if playClip offloads AVAudioPlayer + file write to AudioWork.queue,
        // it must suspend behind this barrier instead of completing synchronously on @MainActor.
        await withCheckedContinuation { (entered: CheckedContinuation<Void, Never>) in
            AudioWork.queue.async {
                entered.resume()
                _ = release.wait(timeout: .now() + 2)
            }
        }

        let output = EngineSpeechOutput()
        let finished = Mutex<Bool>(false)
        let caughtFailure = Mutex<Bool>(false)
        let task = Task { @MainActor in
            do {
                try await output.playClip(SpeechClip(data: Data(repeating: 0x5A, count: 2_048), mime: "audio/mpeg"))
            } catch is VoiceFailure {
                caughtFailure.withLock { $0 = true }
            } catch {
            }
            finished.withLock { $0 = true }
        }

        try? await Task.sleep(for: .milliseconds(80))
        let completedWhileAudioQueueBlocked = finished.withLock { $0 }
        release.signal()
        await task.value

        #expect(!completedWhileAudioQueueBlocked,
                "EngineSpeechOutput.playClip must run AVAudioPlayer init and temp file I/O on AudioWork.queue, not synchronously on @MainActor")
        #expect(caughtFailure.withLock { $0 })
    }

    // MARK: - VR-7: MemoAccountStores.activate avoids synchronous disk reads on @MainActor

    @Test func memoAccountStoresActivateHydratesAsynchronouslyPreservingReadYourWrites() async throws {
        _ = VoiceTestStores.base
        let accountId = "async-hydrate-\(UUID().uuidString)"
        let key = MemoPaths.accountKey(accountId)
        let diskRec = try VoiceTestStores.recording(accountId, seconds: 2)
        let freshRec = try VoiceTestStores.recording(accountId, seconds: 3)
        defer {
            MemoAccountStores.shared.deactivate(purge: true)
            MemoPaths.purge(accountId: accountId)
        }

        // Seed drafts.json and shapes.json directly on disk before activate().
        let folder = MemoPaths.memos(key)
        MemoPaths.ensure(folder)
        let draftsFile = folder.appending(path: "drafts.json")
        let shapesFile = folder.appending(path: "shapes.json")
        let peaks = Array(repeating: 0.4, count: 48)
        let scopeDisk = "acct|ivy|disk-session"
        let scopeFresh = "acct|ivy|fresh-session"
        let shapePath = "/g/hydrated-shape.m4a"
        try JSONEncoder().encode([scopeDisk: [MemoDraft(memo: diskRec)]]).write(to: draftsFile)
        try JSONEncoder().encode([shapePath: MemoShape(peaks: peaks, seconds: 4.5, at: Date().timeIntervalSince1970)]).write(to: shapesFile)

        MemoAccountStores.shared.deactivate(purge: false)
        MemoAccountStores.shared.activate(accountId: accountId)

        // Same synchronous @MainActor turn: must NOT have done synchronous disk reads on @MainActor.
        let immediateShape = MemoAccountStores.shared.shapes?.shape(for: shapePath)
        let immediateDraft = MemoAccountStores.shared.drafts?.draft(for: scopeDisk)
        #expect(immediateShape == nil && immediateDraft == nil,
                "MemoAccountStores.activate must hydrate drafts.json and shapes.json off @MainActor")

        // Immediate write before hydration finishes must be visible immediately and survive hydration merge.
        MemoAccountStores.shared.drafts?.set(freshRec, for: scopeFresh)
        #expect(MemoAccountStores.shared.drafts?.draft(for: scopeFresh) == freshRec)

        await MemoAccountStores.shared.sweepTask?.value
        #expect(MemoAccountStores.shared.shapes?.shape(for: shapePath)?.peaks == peaks, "disk shapes hydrate cleanly")
        #expect(MemoAccountStores.shared.drafts?.draft(for: scopeDisk) == diskRec, "disk drafts hydrate cleanly")
        #expect(MemoAccountStores.shared.drafts?.draft(for: scopeFresh) == freshRec, "in-memory writes before hydration are preserved")
    }

    // MARK: - VR-7: MemoPlaybackCache.adopt offloads directory eviction off @MainActor

    @Test func memoPlaybackCacheAdoptOffloadsEvictionFromMainActor() async throws {
        _ = VoiceTestStores.base
        let accountId = "adopt-async-\(UUID().uuidString)"
        let key = MemoPaths.accountKey(accountId)
        let cache = MemoPlaybackCache(accountKey: key, maxFiles: 4, maxBytes: 1 << 20)
        defer { cache.purge() }

        MemoPaths.ensure(cache.folder)
        for i in 0..<200 {
            let url = cache.cacheURL(for: "/g/old-memo-\(i).m4a")
            try Data(repeating: UInt8(i & 0xFF), count: 16).write(to: url)
            try FileManager.default.setAttributes([.modificationDate: Date(timeIntervalSinceNow: Double(i - 500))], ofItemAtPath: url.path)
        }
        let rec = try VoiceTestStores.recording(accountId, seconds: 2)
        cache.adopt(URL(fileURLWithPath: rec.path), as: "/g/newly-adopted.wav")

        // Adopted file is immediately available locally, original staging path is moved, and heavy 197-file evict runs off-main.
        let immediateCount = cache.fileCount
        #expect(cache.local(for: "/g/newly-adopted.wav") != nil)
        #expect(!FileManager.default.fileExists(atPath: rec.path))
        #expect(immediateCount > 4, "MemoPlaybackCache.adopt must offload evict() off @MainActor instead of deleting 197 files synchronously")
        #expect(await waitUntil(timeout: .seconds(5)) { cache.fileCount <= 4 }, "background eviction must eventually trim cache to maxFiles")
    }

    // MARK: - VR-7: Sign-out purge & immediate re-activation have zero collision

    @Test func memoAccountStoresPurgeAndReactivateDoesNotCollide() async throws {
        _ = VoiceTestStores.base
        let accountId = "purge-collide-\(UUID().uuidString)"
        defer {
            MemoAccountStores.shared.deactivate(purge: true)
            MemoPaths.purge(accountId: accountId)
        }

        MemoAccountStores.shared.deactivate(purge: false)
        MemoAccountStores.shared.activate(accountId: accountId)
        let first = try VoiceTestStores.recording(accountId, seconds: 2)
        MemoAccountStores.shared.drafts?.set(first, for: "acct|ivy|s1")
        if let cache = MemoAccountStores.shared.cache {
            MemoPaths.ensure(cache.folder)
            for i in 0..<600 {
                try Data([UInt8(i & 0xFF)]).write(to: cache.cacheURL(for: "/g/c-\(i).m4a"))
            }
        }

        let purgeStart = ContinuousClock.now
        MemoAccountStores.shared.deactivate(purge: true)
        let purgeElapsed = ContinuousClock.now - purgeStart
        let purgeElapsedMs = Double(purgeElapsed.components.seconds) * 1000.0 + Double(purgeElapsed.components.attoseconds) / 1e15
        #expect(!FileManager.default.fileExists(atPath: first.path))
        // Unpatched main synchronously deletes all 600 cached files on @MainActor (>15ms);
        // O(1) rename tombstone + async unlink finishes deactivate(purge: true) in <5ms.
        #expect(purgeElapsedMs < 8.0,
                "MemoAccountStores.deactivate(purge: true) blocked @MainActor for \(String(format: "%.2f", purgeElapsedMs))ms deleting 600 files synchronously")

        // Immediate re-activation under the same accountId must start clean and keep its new draft.
        MemoAccountStores.shared.activate(accountId: accountId)
        let second = try VoiceTestStores.recording(accountId, seconds: 2)
        MemoAccountStores.shared.drafts?.set(second, for: "acct|ivy|s2")
        await MemoAccountStores.shared.sweepTask?.value
        #expect(MemoAccountStores.shared.drafts?.draft(for: "acct|ivy|s1") == nil)
        #expect(MemoAccountStores.shared.drafts?.draft(for: "acct|ivy|s2") == second)
        #expect(FileManager.default.fileExists(atPath: second.path))
    }

    // MARK: - VR-7: Unhydrated account switch A->B->A preserves edits and switch->purge never resurrects files

    @Test func memoAccountStoresUnhydratedSwitchAndPurgeAreLinearizable() async throws {
        _ = VoiceTestStores.base
        let acctA = "switch-a-\(UUID().uuidString)"
        let acctB = "switch-b-\(UUID().uuidString)"
        let acctC = "switch-c-\(UUID().uuidString)"
        let keyA = MemoPaths.accountKey(acctA)
        let keyC = MemoPaths.accountKey(acctC)
        defer {
            MemoAccountStores.shared.deactivate(purge: true)
            MemoPaths.purge(accountId: acctA)
            MemoPaths.purge(accountId: acctB)
            MemoPaths.purge(accountId: acctC)
            MemoDisk.flush()
        }

        // Seed account A with persisted disk draft + shape.
        let diskRec = try VoiceTestStores.recording(acctA, seconds: 2)
        let freshRec = try VoiceTestStores.recording(acctA, seconds: 3)
        let folderA = MemoPaths.memos(keyA)
        MemoPaths.ensure(folderA)
        let diskPeaks = Array(repeating: 0.25, count: 48)
        let freshPeaks = Array(repeating: 0.75, count: 48)
        try JSONEncoder().encode(["a|ivy|disk": [MemoDraft(memo: diskRec)]]).write(to: folderA.appending(path: "drafts.json"))
        try JSONEncoder().encode(["/g/disk.m4a": MemoShape(peaks: diskPeaks, seconds: 2.0, at: 100)]).write(to: folderA.appending(path: "shapes.json"))

        // 1. Account switch A -> B -> A before hydration finishes must preserve both disk and pre-switch edits.
        MemoAccountStores.shared.deactivate(purge: false)
        MemoAccountStores.shared.activate(accountId: acctA)
        MemoAccountStores.shared.drafts?.set(freshRec, for: "a|ivy|fresh")
        MemoAccountStores.shared.shapes?.remember("/g/fresh.m4a", peaks: freshPeaks, seconds: 3.0)
        MemoAccountStores.shared.deactivate(purge: false)
        MemoAccountStores.shared.activate(accountId: acctB)
        MemoAccountStores.shared.deactivate(purge: false)
        MemoAccountStores.shared.activate(accountId: acctA)
        await MemoAccountStores.shared.sweepTask?.value
        MemoDisk.flush()

        #expect(MemoAccountStores.shared.drafts?.draft(for: "a|ivy|disk") == diskRec, "disk draft survived A->B->A switch")
        #expect(MemoAccountStores.shared.drafts?.draft(for: "a|ivy|fresh") == freshRec, "pre-hydration draft survived A->B->A switch")
        #expect(MemoAccountStores.shared.shapes?.shape(for: "/g/disk.m4a")?.peaks == diskPeaks, "disk shape survived A->B->A switch")
        #expect(MemoAccountStores.shared.shapes?.shape(for: "/g/fresh.m4a")?.peaks == freshPeaks, "pre-hydration shape survived A->B->A switch")

        // 2. Unhydrated deactivate(purge: false) followed immediately by MemoPaths.purge must never resurrect files on disk.
        let recC = try VoiceTestStores.recording(acctC, seconds: 2)
        MemoAccountStores.shared.deactivate(purge: false)
        MemoAccountStores.shared.activate(accountId: acctC)
        MemoAccountStores.shared.drafts?.set(recC, for: "c|ivy|s1")
        MemoAccountStores.shared.shapes?.remember("/g/c.m4a", peaks: freshPeaks, seconds: 2.0)
        MemoAccountStores.shared.deactivate(purge: false)
        MemoPaths.purge(accountId: acctC)
        MemoDisk.flush()
        try await Task.sleep(for: .milliseconds(100))
        #expect(!FileManager.default.fileExists(atPath: MemoPaths.memos(keyC).path),
                "Queued pre-hydration merge must not resurrect purged account folder after sign-out")
    }
}
