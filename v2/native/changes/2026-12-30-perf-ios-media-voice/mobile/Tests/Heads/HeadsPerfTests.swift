import Foundation
import SwiftUI
import Synchronization
import Testing
import UIKit
@testable import HermesHQNative

@MainActor
private final class MockHeadBotEditing: BotEditing {
    var sectionRecords: [RosterSectionRecord] = []
    func shownSectionId(of bot: Bot) -> String? { nil }
    func botDescription(_ bot: Bot) -> String? { "Fixture bot" }
    func metaTitle(_ bot: Bot) -> String? { nil }
    func defaultName(_ bot: Bot) -> String { bot.name }
    func headState(_ bot: Bot) -> StoredHeadState { StoredHeadState(record: nil, revision: 1, saved: false) }
    func isTaken(profileName: String) -> Bool { false }
    var isReadOnly: Bool { false }
    func bot(id: String) -> Bot? { nil }
    func setPinned(_ bot: Bot, _ pinned: Bool) async throws {}
    func placeTiles(before: [String], after: [String]) {}
    var pinOrder: [String] { [] }
    var rowsManual: Bool { false }
    func setRowsManual(_ manual: Bool) {}
    func placeRows(_ rows: [String]) {}
    func setHidden(_ bot: Bot, _ hidden: Bool) async throws {}
    func move(_ bot: Bot, toSection id: String?) async throws {}
    @discardableResult func appendSection(named: String) -> RosterSectionRecord { RosterSectionRecord(id: "s", name: named) }
    func renameSection(_ id: String, to name: String) async throws {}
    func moveSection(_ id: String, by delta: Int) {}
    func memberCount(ofSection id: String) -> Int { 0 }
    func beginDeleteSection(_ id: String) throws -> SectionDeletion? { nil }
    func finishDeleteSection(_ deletion: SectionDeletion) async throws {}
    func undoDeleteSection(_ deletion: SectionDeletion) {}
    func saveEdit(_ bot: Bot, title: String?, description: String?) async throws -> EditOutcome {
        EditOutcome(titleApplied: nil, descriptionApplied: nil, reason: nil)
    }
    func saveHead(_ bot: Bot, record: JSONValue?, revision: Int) async throws -> Int { revision + 1 }
    var mirroredPNGs: [String?] = []
    var mirrorTimestamp: ContinuousClock.Instant?
    func mirrorHead(_ bot: Bot, png dataURL: String?) async {
        mirroredPNGs.append(dataURL)
        mirrorTimestamp = ContinuousClock.now
    }
    func createBot(name: String, title: String, description: String) async throws -> NewBotResult {
        throw CocoaError(.featureUnsupported)
    }
    func isDefault(_ bot: Bot) -> Bool { false }
    func modelInfo(_ bot: Bot) -> (model: String?, provider: String?) { (nil, nil) }
    func defaultModel(_ bot: Bot) -> (model: String?, provider: String?) { (nil, nil) }
    func setDefaultModel(_ bot: Bot, provider: String, model: String, baseURL: String?, confirm: Bool) async throws {}
    @discardableResult func duplicate(_ bot: Bot) async throws -> String { "dup" }
    func delete(_ bot: Bot) async throws {}
    func recentChats(_ bot: Bot) async -> [SessionSummary] { [] }
}

@MainActor
@Suite(.serialized)
struct HeadsPerfTests {

    private func allLayers(in root: CALayer) -> [CALayer] {
        [root] + (root.sublayers ?? []).flatMap { allLayers(in: $0) }
    }

    private func activeAnimationKeys(in view: UIView) -> [String] {
        allLayers(in: view.layer).flatMap { layer in
            (layer.animationKeys() ?? []).filter { key in
                guard let anim = layer.animation(forKey: key) else { return false }
                return anim.repeatCount == .infinity || key.hasPrefix("act") || key == "work" || key == "look"
            }
        }
    }

    // MARK: I-8 (MH-2, P0): MatrixHead lazy trace + async SmallHeadPicture / HeadView.showMatrix

    @Test func matrixHeadColdTraceIsLazyAndMatrixViewsRenderOffMain() async throws {
        // 1. Cold access to ONE silhouette must not eagerly trace all 13 silhouettes (254,800 erf() calls).
        // Warm `trace` & `MatrixHead` type metadata first (without touching the `leds` cache) so the ratio
        // measures pure cache-init work rather than one-time Swift runtime metadata realization under CPU load.
        _ = MatrixHead.trace(MatrixHead.outline(.arch, facing: 1))
        let singleStart = ContinuousClock.now
        _ = MatrixHead.trace(MatrixHead.outline(.arch, facing: 1))
        let singleElapsed = ContinuousClock.now - singleStart

        let coldStart = ContinuousClock.now
        _ = MatrixHead.leds(.arch, facing: 1)
        let coldElapsed = ContinuousClock.now - coldStart

        let coldMs = Double(coldElapsed.components.seconds) * 1000 + Double(coldElapsed.components.attoseconds) / 1e15
        let singleMs = max(0.05, Double(singleElapsed.components.seconds) * 1000 + Double(singleElapsed.components.attoseconds) / 1e15)
        let ratio = coldMs / singleMs
        #expect(ratio < 4.0, "MatrixHead.leds(.arch) cold init took \(coldMs)ms vs single trace \(singleMs)ms (ratio=\(ratio)x — eager 13-silhouette trace!)")

        // 2. SmallHeadPicture (via HeadImage working=false) must NOT render a .matrix head synchronously inside body.
        let matrixHead = Head.defaultMatrixHead(profile: "matrix-async-\(UUID().uuidString)")
        let host = UIHostingController(rootView: HeadImage(head: matrixHead, size: 36, working: false))
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        window.rootViewController = host
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        host.view.layoutIfNeeded()

        let scale = host.traitCollection.displayScale > 0 ? host.traitCollection.displayScale : 3
        let dark = host.traitCollection.userInterfaceStyle == .dark
        let syncHit = HeadImageCache.shared.cachedImage(for: matrixHead.plain, side: 36, scale: scale, dark: dark)
        #expect(syncHit == nil, "SmallHeadPicture rendered a .matrix head synchronously on @MainActor in body")

        // 3. HeadView.showMatrix must NOT render an uncached .matrix head synchronously on @MainActor during layout.
        let hvHead = Head.defaultMatrixHead(profile: "matrix-hv-\(UUID().uuidString)")
        let hv = HeadView(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
        hv.configure(head: hvHead, working: false)
        hv.layoutIfNeeded()
        var bodyLayerContents: Any?
        for child in Mirror(reflecting: hv).children where child.label == "bodyLayer" {
            bodyLayerContents = (child.value as? CALayer)?.contents
        }
        #expect(bodyLayerContents == nil, "HeadView.showMatrix rendered cold .matrix bitmap synchronously on @MainActor")
    }

    // MARK: I-8 (MH-2, P0): BotFaces tile cache + non-blocking faceImage after dropDecoded

    @Test func botFacesCachesTiledPhotosAndSkipsSyncDiskReadInFaceImage() async throws {
        let dir = BotsTest.tempDirectory()
        let gateway = PhotoGateway(account: .botsTestAccount, avatars: ["ivy": PhotoTest.photoA])
        let store = BotPhotoStore(client: gateway.client, account: .botsTestAccount, cacheDirectory: dir, timing: .fast)
        store.start()
        defer { store.stop() }
        store.rowsArrived([PhotoGateway.profile("ivy")], order: ["ivy"], issuedAt: Date())
        await BotsTest.waitUntil(.seconds(5)) { store.isIdle }
        BotPhotoDisk.shared.flush()

        let faces = BotFaces()
        faces.use(store)

        // 1. Repeat faceImage calls must reuse cached tiled UIImage instead of redrawing UIGraphicsImageRenderer every time.
        let tile1 = faces.faceImage(profile: "ivy", raw: nil, side: 40, scale: 3, dark: false, shape: .appIcon)
        let tile2 = faces.faceImage(profile: "ivy", raw: nil, side: 40, scale: 3, dark: false, shape: .appIcon)
        #expect(tile1 === tile2, "BotFaces.faceImage ran uncached UIGraphicsImageRenderer redraw on repeat call")

        // 2. After dropDecoded(), faceImage must NOT synchronously read disk + decode on @MainActor.
        faces.dropDecoded()
        _ = faces.faceImage(profile: "ivy", raw: nil, side: 40, scale: 3, dark: false, shape: .appIcon)
        #expect(faces.cachedPhoto("ivy") == nil, "BotFaces.faceImage performed synchronous disk read + decode on @MainActor after dropDecoded()")
        await BotsTest.waitUntil(.seconds(5)) { faces.cachedPhoto("ivy") != nil }
        #expect(faces.cachedPhoto("ivy") != nil)
    }

    // MARK: I-8 (MH-3, P0): HeadView pauses infinite animations when hidden or ancestor cell is hidden

    @Test func headViewPausesAnimationsWhenHiddenOrAncestorCellHidden() async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let vc = UIViewController()
        window.rootViewController = vc
        window.makeKeyAndVisible()
        defer { window.isHidden = true }

        let cell = UITableViewCell(frame: CGRect(x: 0, y: 0, width: 320, height: 60))
        let head = HeadView(frame: CGRect(x: 12, y: 12, width: 36, height: 36))
        cell.contentView.addSubview(head)
        vc.view.addSubview(cell)

        head.configure(head: Head.defaultHead(profile: "anim-bot"), working: true)
        head.posedMood = .thinking
        vc.view.layoutIfNeeded()

        // Wait for off-main physics/solid to install animations.
        await BotsTest.waitUntil(.seconds(3)) { !self.activeAnimationKeys(in: head).isEmpty }
        #expect(!activeAnimationKeys(in: head).isEmpty, "expected active HeadView animations while visible")

        // 1. Direct head.isHidden = true must stop animations immediately.
        head.isHidden = true
        #expect(activeAnimationKeys(in: head).isEmpty, "HeadView kept running \(activeAnimationKeys(in: head)) after head.isHidden = true")

        // 2. Unhiding resumes animations; then hiding enclosing UITableViewCell (UIKit reuse queue) must stop them.
        head.isHidden = false
        await BotsTest.waitUntil(.seconds(3)) { !self.activeAnimationKeys(in: head).isEmpty }
        #expect(!activeAnimationKeys(in: head).isEmpty)

        cell.isHidden = true
        #expect(activeAnimationKeys(in: head).isEmpty, "HeadView kept running \(activeAnimationKeys(in: head)) inside hidden recycled UITableViewCell")
    }

    // MARK: I-27 (MH-7, P1): ThemeHeadSVG.geometryCache bounded LRU + memory warning purge

    @Test func themeHeadSVGGeometryCacheIsBounded() {
        // Populate 400 unique soft seeds (cache limit should be <= 128).
        for seed in 1...400 {
            _ = ThemeHeadSVG.geometry("blob", seed: seed)
        }
        // Measure 30 hits for newest seeds (371..400) vs oldest seeds (1..30).
        // If cache is bounded (<= 128), seeds 1..30 were evicted and must recompute (~20x-100x slower than cache hits).
        let clock = ContinuousClock()
        let hotElapsed = clock.measure {
            for seed in 371...400 { _ = ThemeHeadSVG.geometry("blob", seed: seed) }
        }
        let evictedElapsed = clock.measure {
            for seed in 1...30 { _ = ThemeHeadSVG.geometry("blob", seed: seed) }
        }
        let hotUs = max(1.0, Double(hotElapsed.components.seconds) * 1e6 + Double(hotElapsed.components.attoseconds) / 1e12)
        let evictedUs = Double(evictedElapsed.components.seconds) * 1e6 + Double(evictedElapsed.components.attoseconds) / 1e12
        #expect(evictedUs / hotUs > 5.0, "ThemeHeadSVG.geometryCache retained all 400 soft seeds without eviction (evicted=\(evictedUs)us, hot=\(hotUs)us)")
    }

    // MARK: I-27 (MH-8, P1): HeadImageCache singleflight + StripHeadImages byte cost limit & singleflight

    @Test func headImageCacheSingleflightAndStripHeadImagesByteCap() async throws {
        // 1. StripHeadImages.cache must have a non-zero totalCostLimit.
        #expect(StripHeadImages.cache.totalCostLimit > 0, "StripHeadImages.cache has totalCostLimit == 0 (unbounded byte cost)")

        // 2. Concurrent cold HeadImageCache.images calls for the same key must coalesce into ONE render.
        var record = HeadRecord()
        record.theme = "robot"
        record.shape = "cat"
        record.visor = "goggles"
        record.seed = Int.random(in: 100_000...999_999)
        let robotHead = try #require(Head(record: record))

        async let a = HeadImageCache.shared.images(for: robotHead, side: 64, scale: 3, dark: false, state: .idle, parts: [.ground, .moving, .face])
        async let b = HeadImageCache.shared.images(for: robotHead, side: 64, scale: 3, dark: false, state: .idle, parts: [.ground, .moving, .face])
        async let c = HeadImageCache.shared.images(for: robotHead, side: 64, scale: 3, dark: false, state: .idle, parts: [.ground, .moving, .face])
        let (ra, rb, rc) = await (a, b, c)
        #expect(ra.count == 3 && rb.count == 3 && rc.count == 3)
        #expect(ra[0] === rb[0] && rb[0] === rc[0], "HeadImageCache.images spawned duplicate concurrent renders instead of singleflight")

        // 3. Concurrent cold HeadImageCache.actPictures calls must coalesce into ONE render.
        let mHead = Head.defaultMatrixHead(profile: "act-sf-\(UUID().uuidString)")
        async let actA = HeadImageCache.shared.actPictures(for: mHead, mood: .thinking, side: 44, scale: 3, dark: false)
        async let actB = HeadImageCache.shared.actPictures(for: mHead, mood: .thinking, side: 44, scale: 3, dark: false)
        let (pa, pb) = await (actA, actB)
        #expect(pa.lit === pb.lit, "HeadImageCache.actPictures spawned duplicate concurrent renders instead of singleflight")

        // 4. Concurrent StripHeadImages.render calls must coalesce into ONE render.
        var r2 = HeadRecord()
        r2.theme = "robot"
        r2.shape = "blob"
        r2.seed = Int.random(in: 100_000...999_999)
        let stripHead = try #require(Head(record: r2))
        async let sA = StripHeadImages.render(stripHead, size: 52, scale: 3, dark: false)
        async let sB = StripHeadImages.render(stripHead, size: 52, scale: 3, dark: false)
        let (sa, sb) = await (sA, sB)
        #expect(sa != nil && sa === sb, "StripHeadImages.render spawned duplicate concurrent renders instead of singleflight")
    }

    // MARK: I-27 (MH-6, P1): EditHeadModel.save runs mirrorPNG off @MainActor

    @Test func editHeadModelSaveRunsMirrorPNGOffMainActor() async throws {
        let editing = MockHeadBotEditing()
        let bot = Bot(id: "edit-perf", name: "EditPerf", role: nil, preview: nil, lastActive: nil, isWorking: false,
                      unread: false, pinned: false, pinOrder: nil, sectionName: nil, hidden: false,
                      canonicalSessionId: nil, head: nil)
        let model = EditHeadModel(bot: bot, editing: editing)
        var record = HeadRecord()
        record.theme = "robot"
        record.shape = "blob"
        record.visor = "goggles"
        record.seed = 424242

        // On main, EditHeadModel.save computes 288x288 mirrorPNG synchronously on @MainActor BEFORE returning,
        // so mirrorHead receives the precomputed PNG on the very first yield and save() takes >5ms on @MainActor.
        // After fix, mirrorPNG runs in Task.detached inside the background mirror task so save() returns immediately
        // and mirrorHead is NOT ready synchronously on the first yield before detached work completes.
        let saveStart = ContinuousClock.now
        let ok = await model.save(record)
        let saveElapsed = ContinuousClock.now - saveStart
        #expect(ok)

        // Wait for async mirrorHead to deliver the valid PNG.
        await BotsTest.waitUntil(.seconds(5)) { !editing.mirroredPNGs.isEmpty }
        let delivered = try #require(editing.mirroredPNGs.first ?? nil)
        #expect(delivered.hasPrefix("data:image/png;base64,"))
        let saveMs = Double(saveElapsed.components.seconds) * 1000 + Double(saveElapsed.components.attoseconds) / 1e15
        #expect(saveMs < 4.0, "EditHeadModel.save blocked @MainActor for \(saveMs)ms computing mirrorPNG synchronously")
    }

    // MARK: I-35 (MH-14 Heads, P2): HeadView addEyeBridge/addSettle actFrameRate + BotMoods.views pruning

    @Test func headViewEyeBridgeAndSettleHonorActFrameRate() async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let vc = UIViewController()
        window.rootViewController = vc
        window.makeKeyAndVisible()
        defer { window.isHidden = true }

        let head = HeadView(frame: CGRect(x: 10, y: 10, width: 64, height: 64))
        vc.view.addSubview(head)
        head.configure(head: Head.defaultHead(profile: "fps-bot"), working: true)
        head.posedMood = .thinking
        vc.view.layoutIfNeeded()

        var leftEye: CALayer?
        for child in Mirror(reflecting: head).children where child.label == "leftEyeLayer" {
            leftEye = child.value as? CALayer
        }
        let eye = try #require(leftEye)
        await BotsTest.waitUntil(.seconds(3)) { eye.animation(forKey: "act.bridge") != nil }
        let bridge = try #require(eye.animation(forKey: "act.bridge"))
        #expect(bridge.preferredFrameRateRange.maximum > 0 && bridge.preferredFrameRateRange.maximum <= 60,
                "HeadView addEyeBridge left preferredFrameRateRange uncapped: \(bridge.preferredFrameRateRange)")

        // Trigger settleJelly -> addSettle ("act.end")
        head.posedMood = nil
        head.configure(head: Head.defaultHead(profile: "fps-bot"), working: false)
        let settle = try #require(eye.animation(forKey: "act.end"))
        #expect(settle.preferredFrameRateRange.maximum > 0 && settle.preferredFrameRateRange.maximum <= 60,
                "HeadView addSettle left preferredFrameRateRange uncapped: \(settle.preferredFrameRateRange)")
    }

    @Test func botMoodsPrunesEmptyViewTables() {
        let moods = BotMoods()
        for i in 0..<200 {
            let v = HeadView(side: 36)
            moods.register(v, profile: "bot-\(i)")
            moods.unregister(v, profile: "bot-\(i)")
        }
        let retainedBuckets: Int = {
            for child in Mirror(reflecting: moods).children where child.label == "views" {
                return Mirror(reflecting: child.value).children.count
            }
            return -1
        }()
        #expect(retainedBuckets == 0, "BotMoods.views leaked \(retainedBuckets) empty NSHashTable buckets")
    }
}
