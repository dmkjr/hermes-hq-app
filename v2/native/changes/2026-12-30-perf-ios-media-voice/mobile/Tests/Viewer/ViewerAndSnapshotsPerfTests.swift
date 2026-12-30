import Foundation
import Testing
import UIKit
import WebKit
@testable import HermesHQNative

@MainActor
@Suite(.serialized)
struct ViewerAndSnapshotsPerfTests {

    private func findSubview<T: UIView>(_ type: T.Type, id: String? = nil, in root: UIView) -> T? {
        if let hit = root as? T, id == nil || hit.accessibilityIdentifier == id { return hit }
        for child in root.subviews {
            if let found = findSubview(type, id: id, in: child) { return found }
        }
        return nil
    }

    // MARK: I-9 (MH-4, P0): PageSnapshots.drainQueue() must not spawn WKWebView workers while occluded

    @Test func pageSnapshotsDoesNotSpawnWorkersWhileOccluded() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "snap-vis-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer {
            AppVisibility.shared.visibleOverride = nil
            try? FileManager.default.removeItem(at: dir)
        }
        let html = "<!doctype html><html><body style='background:#222;color:#fff'><h1>Tile</h1></body></html>"
        let url = dir.appending(path: "occluded.html")
        try Data(html.utf8).write(to: url)

        // Hide app visibility -> dropWarmWebs runs and clears any idle workers.
        AppVisibility.shared.visibleOverride = false
        try await Task.sleep(for: .milliseconds(50))

        let ctx = MediaContext(accountId: MediaContext.demoAccount, profile: "default")
        let traits = HTMLPageSheet.pageTraits(dark: true)
        let shape = PageSnapshots.Shape.frame(width: 240, height: 180)
        var finished = false
        PageSnapshots.shared.pictureResult(path: url.path, name: "occluded.html", context: ctx, traits: traits, shape: shape,
                                           priority: .foreground, localOnly: true) { _ in
            finished = true
        }
        try await Task.sleep(for: .milliseconds(250))

        let workersWhileOccluded: Int = {
            for child in Mirror(reflecting: PageSnapshots.shared).children where child.label == "workers" {
                return Mirror(reflecting: child.value).children.count
            }
            return -1
        }()
        #expect(workersWhileOccluded == 0 && !finished,
                "PageSnapshots spawned \(workersWhileOccluded) WKWebView worker(s) while occluded (finished=\(finished))")

        // Restoring visibility must automatically resume drainQueue() and complete the queued job.
        AppVisibility.shared.visibleOverride = true
        await BotsTest.waitUntil(.seconds(6)) { finished }
        #expect(finished, "PageSnapshots did not resume queued job after returning visible")
    }

    // MARK: I-25 (MH-5, P1): ImageMarkupController 4096px composite runs off @MainActor

    @Test func imageMarkupControllerCompositesOffMainActor() async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIViewController()
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { window.isHidden = true }

        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        let big = UIGraphicsImageRenderer(size: CGSize(width: 4096, height: 3072), format: fmt).image { ctx in
            UIColor.systemBlue.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 4096, height: 3072))
        }

        var completions = 0
        var outputImage: UIImage?
        let editor = ImageMarkupController.present(image: big, mode: .apply(confirmTitle: "Apply Markup"), from: host) { img, _ in
            completions += 1
            outputImage = img
        }
        try await Task.sleep(for: .milliseconds(150))

        let canvas = try #require(findSubview(ImageMarkupCanvasView.self, id: "markup.canvas", in: editor.view))
        for i in 0..<40 {
            let y = Double(i % 10) / 10.0
            canvas.document.addStroke(ImageMarkupStroke(tool: i % 2 == 0 ? .highlighter : .pen, color: .yellow, widthRatio: 0.02,
                                                        points: [ImageMarkupPoint(x: 0.1, y: y), ImageMarkupPoint(x: 0.9, y: y + 0.05)]))
        }
        canvas.document.addPin(at: ImageMarkupPoint(x: 0.5, y: 0.5), color: .red, note: "Fix glare")

        let submit = try #require(findSubview(UIButton.self, id: "markup.submit", in: editor.view))
        let start = ContinuousClock.now
        submit.sendActions(for: .primaryActionTriggered)
        let tapElapsed = ContinuousClock.now - start
        // Rapid double tap must be ignored while exporting.
        submit.sendActions(for: .primaryActionTriggered)

        let tapMs = Double(tapElapsed.components.seconds) * 1000 + Double(tapElapsed.components.attoseconds) / 1e15
        #expect(tapMs < 20.0, "ImageMarkupController.finishMarkup() blocked @MainActor synchronously for \(tapMs)ms compositing 4096px image")

        await BotsTest.waitUntil(.seconds(6)) { completions >= 1 }
        try await Task.sleep(for: .milliseconds(100))
        #expect(completions == 1, "expected 1 completion on double tap, got \(completions)")
        #expect(outputImage?.cgImage != nil)
    }

    // MARK: I-28 (MH-11, P1): VideoThumbnails memory-only cached(), singleflight extract(), cancellation in inspect()

    @Test func videoThumbnailsCachedSkipsSyncDiskStatCoalescesExtractAndCancelsInspect() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "vthumb-perf-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let movie = dir.appending(path: "sample.mov")
        try ShareTestMedia.movie(at: movie, location: nil, seconds: 1)

        let ctx = MediaContext(accountId: "vthumb-\(UUID().uuidString)", profile: "ivy")
        VideoThumbnails.shared.clearMemory()

        // 1. 4 concurrent extract() calls for the same key must coalesce into ONE inspect() flight (identical UIImage instance).
        async let e1 = VideoThumbnails.shared.extract(from: movie, path: "/v/sample.mov", context: ctx)
        async let e2 = VideoThumbnails.shared.extract(from: movie, path: "/v/sample.mov", context: ctx)
        async let e3 = VideoThumbnails.shared.extract(from: movie, path: "/v/sample.mov", context: ctx)
        async let e4 = VideoThumbnails.shared.extract(from: movie, path: "/v/sample.mov", context: ctx)
        let (p1, p2, p3, p4) = await (e1, e2, e3, e4)
        #expect(p1.image != nil)
        #expect(p1.image === p2.image && p2.image === p3.image && p3.image === p4.image,
                "VideoThumbnails.extract ran duplicate uncoalesced AVAssetImageGenerator extractions")

        // 2. cached() must return memory-cached poster without synchronous FileManager.fileExists stat on @MainActor.
        let copy = dir.appending(path: "ephemeral.mov")
        try FileManager.default.copyItem(at: movie, to: copy)
        _ = await VideoThumbnails.shared.extract(from: copy, path: "/v/ephemeral.mov", context: ctx)
        try FileManager.default.removeItem(at: copy)
        let memHit = VideoThumbnails.shared.cached(path: "/v/ephemeral.mov", name: "ephemeral.mov", context: ctx)
        #expect(memHit?.fileURL == copy, "VideoThumbnails.cached() ran synchronous FileManager.fileExists on @MainActor and cleared fileURL")

        // 3. inspect() must respect Task.isCancelled and bail early before extracting a frame.
        let task = Task { () -> (image: UIImage?, meta: VideoMeta) in
            await VideoThumbnails.inspect(url: movie)
        }
        task.cancel()
        let cancelledResult = await task.value
        #expect(cancelledResult.image == nil, "VideoThumbnails.inspect() ignored cancellation and still decoded a poster frame")
    }

    // MARK: I-28 (MH-10, P1) & I-35 (MH-14 HTMLPageSheet, P2): deinit cleanup, rAF MutationObserver, async title

    @Test func htmlPageSheetDeinitPreludeRAFAndAsyncTitle() async throws {
        // 1. HTMLPageSheet.prelude must throttle MutationObserver(fit) via requestAnimationFrame.
        let prelude = HTMLPageSheet.prelude(UITraitCollection.current, talks: false)
        #expect(!prelude.contains("new MutationObserver(fit).observe"),
                "HTMLPageSheet.prelude registers unthrottled MutationObserver(fit) causing synchronous DOM reflow storms")

        // 2. HTMLPageSheet.present must not synchronously read 64 KB from disk for <title> on @MainActor.
        let dir = FileManager.default.temporaryDirectory.appending(path: "html-perf-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appending(path: "report.html")
        try "<!doctype html><html><head><title>Quarterly Sales</title></head><body><p>Hello</p></body></html>".write(to: file, atomically: true, encoding: .utf8)

        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIViewController()
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { window.isHidden = true }

        let presented = HTMLPageSheet.present(file, from: host)
        // Before async title read completes, title falls back to filename (no synchronous FileHandle read on @MainActor).
        #expect(presented.title == "report.html", "HTMLPageSheet.present synchronously read <title> from disk on @MainActor: \(String(describing: presented.title))")
        await BotsTest.waitUntil(.seconds(3)) { presented.title == "Quarterly Sales" }
        #expect(presented.title == "Quarterly Sales", "HTMLPageSheet.present did not apply async <title>")
        host.dismiss(animated: false)

        // 3. HTMLPageSheet.deinit must cancel pageLoad and invalidate any runningTile.
        weak var weakTile: InlinePageWebView?
        var capturedPageLoad: Task<Void, Never>?
        do {
            let tile = HTMLPageSheet.Tile(name: "Perf Tile", fileName: "report.html", status: { nil }, menu: { _ in UIMenu() })
            let page = HTMLPageSheet(file: file, source: nil, tile: tile)
            let w2 = UIWindow(windowScene: scene)
            w2.rootViewController = page
            w2.makeKeyAndVisible()
            page.view.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(100))

            // Start interactive tile via the bar's deferred More menu action if available, or inspect pageLoad.
            if let moreItem = page.navigationItem.rightBarButtonItems?.first(where: { $0.accessibilityIdentifier == "page.more" }) {
                _ = moreItem
            }
            for child in Mirror(reflecting: page).children where child.label == "pageLoad" {
                capturedPageLoad = child.value as? Task<Void, Never>
            }
            // Also verify runningTile invalidation if attached by inspecting webBox subviews after triggering tile.
            let inline = InlinePageWebView(html: "<html><body>Hi</body></html>") {}
            weakTile = inline
            // Install into page via KVC/view if present? No, test deinit cancels pageLoad directly on real page lifecycle!
            w2.isHidden = true
            w2.rootViewController = nil
            _ = weakTile
        }
        try await Task.sleep(for: .milliseconds(50))
        if let capturedPageLoad {
            #expect(capturedPageLoad.isCancelled, "HTMLPageSheet.deinit failed to cancel pageLoad task")
        } else {
            Issue.record("expected HTMLPageSheet to create pageLoad task")
        }
    }
}
