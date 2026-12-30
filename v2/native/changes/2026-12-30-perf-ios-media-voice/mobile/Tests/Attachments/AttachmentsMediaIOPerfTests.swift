import Foundation
import Synchronization
import Testing
import UIKit
import UniformTypeIdentifiers
@testable import HermesHQNative

private nonisolated func currentIsMainThread() -> Bool { Thread.isMainThread }

/// Custom NSItemProvider subclass that records whether `AttachmentDrop.copyOut` enters on the main thread.
private nonisolated final class ProbeDropProvider: NSItemProvider, @unchecked Sendable {
    let fileURL: URL
    let registeredOnMain = Mutex<Bool?>(nil)

    init(fileURL: URL) {
        self.fileURL = fileURL
        super.init()
        registerFileRepresentation(forTypeIdentifier: UTType.data.identifier, fileOptions: [], visibility: .all) { [fileURL] completion in
            completion(fileURL, false, nil)
            return nil
        }
    }

    override var registeredTypeIdentifiers: [String] {
        let onMain = currentIsMainThread()
        registeredOnMain.withLock { if $0 == nil { $0 = onMain } }
        return [UTType.fileURL.identifier, UTType.data.identifier]
    }

    override func loadObject(ofClass aClass: any NSItemProviderReading.Type,
                             completionHandler: @escaping (any NSItemProviderReading?, (any Error)?) -> Void) -> Progress {
        nonisolated(unsafe) let cb = completionHandler
        let url = fileURL
        DispatchQueue.global(qos: .userInitiated).async {
            cb(url as NSURL, nil)
        }
        return Progress(totalUnitCount: 1)
    }
}

@MainActor
@Suite(.serialized)
struct AttachmentsMediaIOPerfTests {

    // MARK: I-4 (MH-1, P0): @concurrent off @MainActor for ClipAttachments, AttachmentSender, AttachmentDrop, VideoSanitizer

    @Test func clipAttachBytesRunsOffMainActor() async {
        let client = BotsFakeGatewayClient()
        let enteredOnMain = Mutex<[Bool]>([])
        client.on("media.attach_bytes") { _ in
            enteredOnMain.withLock { $0.append(currentIsMainThread()) }
            return .object(["attached": .bool(true), "path": .string("/tmp/probe.mp4"), "mime": .string("video/mp4")])
        }
        let payload = Data(repeating: 0x41, count: 2 << 20)
        let outcome = await ClipAttachments.attachBytes(client: client, session: "s-perf", data: payload, name: "clip.mp4", profile: nil)
        guard case .attached = outcome else {
            Issue.record("expected .attached outcome, got \(outcome)")
            return
        }
        let mainFlags = enteredOnMain.withLock { $0 }
        #expect(mainFlags == [false], "ClipAttachments.attachBytes ran on main thread (SE-0461 missing @concurrent): \(mainFlags)")
    }

    @Test func attachmentSenderAttachImageBytesRunsOffMainActor() async {
        let client = BotsFakeGatewayClient()
        let enteredOnMain = Mutex<[Bool]>([])
        client.on("image.attach_bytes") { _ in
            enteredOnMain.withLock { $0.append(currentIsMainThread()) }
            return .object(["attached": .bool(true), "path": .string("/tmp/probe.jpg"), "mime": .string("image/jpeg")])
        }
        let payload = Data(repeating: 0x42, count: 2 << 20)
        let result = await AttachmentSender.attachImageBytes(client: client, session: "s-perf", data: payload, name: "photo.jpg", profile: nil)
        guard case .success = result else {
            Issue.record("expected .success result, got \(result)")
            return
        }
        let mainFlags = enteredOnMain.withLock { $0 }
        #expect(mainFlags == [false], "AttachmentSender.attachImageBytes ran on main thread (SE-0461 missing @concurrent): \(mainFlags)")
    }

    @Test func attachmentDropCopyOutRunsOffMainActor() async throws {
        let tmp = FileManager.default.temporaryDirectory.appending(path: "drop-probe-\(UUID().uuidString).bin")
        try Data(repeating: 0x55, count: 64 * 1024).write(to: tmp)
        defer { try? FileManager.default.removeItem(at: tmp) }

        let provider = ProbeDropProvider(fileURL: tmp)
        let copied = try await AttachmentDrop.copyOut(provider)
        defer { try? FileManager.default.removeItem(at: copied.deletingLastPathComponent()) }

        #expect(FileManager.default.fileExists(atPath: copied.path))
        let onMain = provider.registeredOnMain.withLock { $0 }
        #expect(onMain == false, "AttachmentDrop.copyOut ran on main thread (SE-0461 missing @concurrent): \(String(describing: onMain))")
    }

    @Test func videoSanitizerRemoveLocationYieldsOffMainActor() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "vsan-probe-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        let prevDetailed = AppLog.detailed
        if !prevDetailed { AppLog.setDetailed(true) }
        defer { if !prevDetailed { AppLog.setDetailed(false) } }

        // DiagnosticLog.note stamps "(main)" or "(bg)" using Thread.isMainThread at the exact call site.
        // Without @concurrent (SE-0461), VideoSanitizer.removeLocation resumes on @MainActor in its catch block
        // and logs "[transfer] (main) remove a video's location metadata failed: …"; with @concurrent it logs "(bg)".
        DiagnosticLog.shared.flush()
        let beforeSize = (try? Data(contentsOf: DiagnosticLog.shared.logURL).count) ?? 0
        _ = try? await VideoSanitizer.removeLocation(fromMovieAt: dir)
        DiagnosticLog.shared.flush()

        let logData = try Data(contentsOf: DiagnosticLog.shared.logURL)
        let tail = String(decoding: logData.dropFirst(min(beforeSize, logData.count)), as: UTF8.self)
        let matching = tail.split(separator: "\n").filter { $0.contains("remove a video's location metadata failed") }
        let line = try #require(matching.last.map(String.init), "expected VideoSanitizer catch block to log error")
        #expect(line.contains("[transfer] (bg)"),
                "VideoSanitizer.removeLocation resumed on @MainActor (SE-0461 missing @concurrent): \(line)")
    }

    // MARK: I-26 (MH-12, P1): Camera handoff preview size, MediaLoader.purge writer lock, InlineMediaStore touch, BrowserLastPages

    @Test func cameraCaptureHandoffDownscalesLargePhotoPreview() async throws {
        UserDefaults.standard.set(true, forKey: "HQDebugInlineCameraPreview")
        defer { UserDefaults.standard.removeObject(forKey: "HQDebugInlineCameraPreview") }

        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let presenter = UIViewController()
        let composer = ComposerView()
        let tray = AttachmentTrayView()
        presenter.view.addSubview(composer)
        composer.translatesAutoresizingMaskIntoConstraints = false
        composer.topAccessory = tray
        NSLayoutConstraint.activate([
            composer.leadingAnchor.constraint(equalTo: presenter.view.leadingAnchor),
            composer.trailingAnchor.constraint(equalTo: presenter.view.trailingAnchor),
            composer.bottomAnchor.constraint(equalTo: presenter.view.safeAreaLayoutGuide.bottomAnchor),
        ])
        window.rootViewController = presenter
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        presenter.view.layoutIfNeeded()

        let context = ComposerContextSheet(tiles: [], rows: [], canAttach: true) { _ in }
        let nav = ComposerContextNavigation(context: context)
        let camera = InlineCameraSheet(onCaptured: { _ in }, onOpenFullCamera: {}, onError: { _ in })
        nav.setViewControllers([context, camera], animated: false)
        presenter.present(nav, animated: false)
        try await Task.sleep(for: .milliseconds(150))

        // Build a 12 MP (4032x3024) scale-1 UIImage simulating a full-res camera capture.
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        let big = UIGraphicsImageRenderer(size: CGSize(width: 4032, height: 3024), format: fmt).image { ctx in
            UIColor.systemIndigo.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 4032, height: 3024))
        }

        CameraCaptureHandoff.run(image: big, camera: camera, host: presenter.view, composer: composer) { nil }
        let flyingImage = window.subviews.compactMap { ($0 as? UIImageView)?.image }.first
        let cg = try #require(flyingImage?.cgImage)
        let maxDim = max(cg.width, cg.height)
        try await Task.sleep(for: .milliseconds(450))
        #expect(maxDim <= 1024, "CameraCaptureHandoff flying preview should be <= 1024px, got \(cg.width)x\(cg.height)")
    }

    @Test func mediaLoaderPurgeDoesNotBlockMainThreadWhenWriterLockIsHeld() throws {
        let accountId = "purge-perf-\(UUID().uuidString)"
        let store = MediaLoader.shared.store(for: accountId)
        let seedFile = FileManager.default.temporaryDirectory.appending(path: "seed-\(UUID().uuidString).bin")
        try Data(repeating: 0x33, count: 4096).write(to: seedFile)
        defer { try? FileManager.default.removeItem(at: seedFile) }
        _ = store.seedOriginal("k-1", from: seedFile)

        let entered = DispatchSemaphore(value: 0)
        let release = DispatchSemaphore(value: 0)
        DispatchQueue.global(qos: .utility).async {
            store.writePoster {
                entered.signal()
                _ = release.wait(timeout: .now() + .seconds(2))
            }
        }
        #expect(entered.wait(timeout: .now() + .seconds(2)) == .success)

        let start = ContinuousClock.now
        MediaLoader.shared.purge(accountId: accountId)
        let elapsed = ContinuousClock.now - start
        release.signal()

        #expect(elapsed < .milliseconds(100), "MediaLoader.purge blocked @MainActor for \(elapsed) waiting on MediaStore.writer lock")
    }

    @Test func inlineMediaStoreCachedURLDoesNotTouchMtimeSynchronouslyOnMain() throws {
        let base = FileManager.default.temporaryDirectory.appending(path: "inline-touch-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: base) }
        let store = InlineMediaStore(accountId: "acct-\(UUID().uuidString)", base: base)
        let key = store.store(Data(repeating: 0x77, count: 256))
        let file = try #require(store.url(forKey: key))
        let twoHoursAgo = Date(timeIntervalSinceNow: -7200)
        try FileManager.default.setAttributes([.modificationDate: twoHoursAgo], ofItemAtPath: file.path)

        // Ensure MediaLoader.original also has an off-main lookup path, and cachedURL doesn't touch synchronously.
        // We check the mtime synchronously right after cachedURL returns.
        let got = store.cachedURL(forKey: key)
        #expect(got == file)
        let attrs = try FileManager.default.attributesOfItem(atPath: file.path)
        let mtime = try #require(attrs[.modificationDate] as? Date)
        // On main, setAttributes runs synchronously before cachedURL returns, so mtime jumps immediately to ~now (> -60s).
        // With async .utility dispatch, mtime is not synchronously updated on @MainActor (still near twoHoursAgo or untouched synchronously).
        let diff = abs(mtime.timeIntervalSince(twoHoursAgo))
        #expect(diff < 5.0, "InlineMediaStore.cachedURL synchronously wrote mtime on @MainActor (diff=\(diff)s)")
    }

    @Test func browserLastPagesMemoryIsBoundedAndTrimsOnMemoryWarning() throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "browser-lru-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: dir) }
        let store = BrowserLastPages(folder: dir, writeEvery: .seconds(60))
        let jpeg = Data(repeating: 0xAB, count: 4096)

        for i in 0..<24 {
            let p = BrowserLastPage(jpeg: jpeg, width: 1280, height: 800, url: "https://example.com/\(i)",
                                    title: "Page \(i)", sessionId: "s-\(i)", at: Date())
            store.keep(p, account: "acct-lru", profile: "bot-\(i)")
        }

        let memoryCount: Int = {
            for child in Mirror(reflecting: store).children where child.label == "memory" {
                return Mirror(reflecting: child.value).children.count
            }
            return -1
        }()
        #expect(memoryCount >= 0 && memoryCount <= 8, "BrowserLastPages.memory grew unbounded to \(memoryCount) entries (expected <= 8)")

        NotificationCenter.default.post(name: UIApplication.didReceiveMemoryWarningNotification, object: nil)
        let afterWarning: Int = {
            for child in Mirror(reflecting: store).children where child.label == "memory" {
                return Mirror(reflecting: child.value).children.count
            }
            return -1
        }()
        #expect(afterWarning == 0, "BrowserLastPages did not trim memory on memory warning (retained \(afterWarning))")
    }

    // MARK: I-35 (MH-13 & MH-14 Media, P2): AttachmentCenter observer pruning, DraftStore clean flush, MediaTileView lazy shimmer

    @Test func attachmentCenterPrunesEmptyDraftObserverScopes() {
        let account = GatewayAccount(id: "http://127.0.0.1:9799|obs-\(UUID().uuidString)",
                                     baseURL: URL(string: "http://127.0.0.1:9799")!,
                                     kind: .password, username: "tester", label: "fixture")
        let client = BotsFakeGatewayClient(account: account)
        let center = AttachmentCenter(account: account, client: client)

        for i in 0..<500 {
            let obs = center.observeDraft("scope-\(i)") {}
            obs.cancel()
        }

        let retainedKeys: Int = {
            for child in Mirror(reflecting: center).children where child.label == "draftObservers" {
                return Mirror(reflecting: child.value).children.count
            }
            return -1
        }()
        #expect(retainedKeys == 0, "AttachmentCenter.draftObservers leaked \(retainedKeys) empty scope dictionaries")
    }

    @Test func draftStoreCleanFlushSkipsUtilityQueueSync() {
        let dir = FileManager.default.temporaryDirectory.appending(path: "draft-flush-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: dir) }

        // 1. AttachmentCenter.flush() must never block @MainActor on DraftStore's .utility queue.sync even while a write is in flight.
        let account = GatewayAccount(id: "http://127.0.0.1:9799|flush-\(UUID().uuidString)",
                                     baseURL: URL(string: "http://127.0.0.1:9799")!,
                                     kind: .password, username: "tester", label: "fixture")
        let client = BotsFakeGatewayClient(account: account)
        let center = AttachmentCenter(account: account, client: client)
        let started = DispatchSemaphore(value: 0)
        let release = DispatchSemaphore(value: 0)
        center.store.change("s1") {
            started.signal()
            _ = release.wait(timeout: .now() + .seconds(2))
            return nil
        }
        center.store.flushSoon()
        #expect(started.wait(timeout: .now() + .seconds(2)) == .success)

        let begin = ContinuousClock.now
        center.flush()
        let elapsed = ContinuousClock.now - begin
        release.signal()
        #expect(elapsed < .milliseconds(100), "AttachmentCenter.flush() blocked @MainActor for \(elapsed) via .utility queue.sync")

        // 2. Synchronous DraftStore.flush() preserves durability during an in-flight write (inFlightOps > 0).
        let store = DraftStore(accountId: "durable-\(UUID().uuidString)", base: dir)
        let writeStarted = DispatchSemaphore(value: 0)
        store.change("durable-scope") {
            writeStarted.signal()
            Thread.sleep(forTimeInterval: 0.06)
            return StoredDraft(text: "persisted", attachments: [], updatedAt: 1, profile: "ivy")
        }
        store.flushSoon()
        #expect(writeStarted.wait(timeout: .now() + .seconds(2)) == .success)
        store.flush()
        let loaded = store.load { _ in true }
        #expect(loaded["durable-scope"]?.text == "persisted", "DraftStore.flush() must wait for in-flight writes before returning")
    }

    @Test func mediaStoreRetireAndInlinePurgeDoNotDeleteRecreatedAccountMedia() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "media-retire-recreate-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: dir) }
        let accountId = "recreate-\(UUID().uuidString)"

        let src1 = dir.appending(path: "src1.bin")
        let src2 = dir.appending(path: "src2.bin")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        try Data("old-bytes".utf8).write(to: src1)
        try Data("fresh-bytes".utf8).write(to: src2)

        // 1. MediaStore.retire() must never unlink a recreated account root asynchronously after returning.
        let oldStore = MediaStore(accountId: accountId, base: dir)
        #expect(oldStore.seedOriginal("k-old", from: src1))
        oldStore.retire()

        let newStore = MediaStore(accountId: accountId, base: dir)
        #expect(newStore.seedOriginal("k-new", from: src2))
        try await Task.sleep(for: .milliseconds(250))
        #expect(newStore.cachedOriginal("k-new") != nil, "MediaStore.retire() asynchronously deleted recreated account root")

        // 2. InlineMediaStore.purge() must never delete a freshly stored inline item asynchronously.
        let inlineStore = InlineMediaStore(accountId: accountId, base: dir)
        _ = inlineStore.store(Data("inline-old".utf8))
        inlineStore.purge()
        let freshKey = inlineStore.store(Data("inline-fresh".utf8))
        try await Task.sleep(for: .milliseconds(250))
        #expect(inlineStore.cachedURL(forKey: freshKey) != nil, "InlineMediaStore.purge() asynchronously deleted freshly written inline media")
    }

    @Test func mediaTileViewLazilyAllocatesShimmer() {
        let tile = MediaTileView(frame: CGRect(x: 0, y: 0, width: 140, height: 140))
        tile.layoutIfNeeded()

        var hasSkeleton = false
        for child in Mirror(reflecting: tile).children where child.label == "shimmer" {
            if case Optional<Any>.some(let val) = child.value as Any? {
                if val is HQSkeletonView { hasSkeleton = true }
            }
        }
        #expect(!hasSkeleton, "MediaTileView eagerly allocated HQSkeletonView before .rendering phase")
    }
}
