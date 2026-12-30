import Foundation
import Testing
import UIKit
@testable import HermesHQNative

@MainActor
@Suite(.serialized)
struct RootThemeAndTabsPerfTests {

    // MARK: I-29 (VR-6, P1): SoftCard.tint caching + EdgeHostScrollView zero per-scroll-frame recomputation

    @Test func softCardTintCachesPerTraitAndTheme() {
        let traits = UITraitCollection(userInterfaceStyle: .dark)
        let first = SoftCard.tint(traits)
        let second = SoftCard.tint(traits)
        #expect(first === second, "SoftCard.tint recomputed gamma loop and allocated a new UIColor on identical traits/theme/backdrop")
    }

    private func findView(id: String, in root: UIView) -> UIView? {
        if root.accessibilityIdentifier == id { return root }
        for child in root.subviews {
            if let hit = findView(id: id, in: child) { return hit }
        }
        return nil
    }

    @Test func edgeHostScrollViewDoesNotRewriteCardTintEveryScrollFrame() async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let vc = UIViewController()
        vc.view.frame = CGRect(x: 0, y: 0, width: 390, height: 844)
        let list = UIScrollView(frame: vc.view.bounds)
        list.contentSize = CGSize(width: 390, height: 4000)
        vc.view.addSubview(list)
        ListBarAppearance.pinTitle(in: vc, grouped: true, softEdgeAround: list)

        let prevSource = Backdrop.app.source
        let prevCards = Backdrop.app.cards
        Backdrop.app.setPreset(.aurora)
        Backdrop.app.setCards(true)
        let installedBackdrop = PageBackdrop.install(in: vc, clearing: [list])
        defer {
            _ = installedBackdrop
            if let prevSource {
                switch prevSource {
                case .preset(let p): Backdrop.app.setPreset(p)
                case .color(let c): Backdrop.app.setColor(c)
                case .photo: break
                }
            } else {
                Backdrop.app.clear()
            }
            Backdrop.app.setCards(prevCards)
            window.isHidden = true
        }

        window.rootViewController = vc
        window.makeKeyAndVisible()
        vc.view.layoutIfNeeded()
        // Backdrop.app.setPreset renders the preset image asynchronously and posts Backdrop.pictureReady.
        for _ in 0..<100 where !BackdropCards.on(vc) {
            try await Task.sleep(for: .milliseconds(25))
            vc.view.layoutIfNeeded()
        }
        #expect(BackdropCards.on(vc), "expected BackdropCards.on(vc) == true for Soft Cards test")

        let band = try #require(findView(id: "list.cardBand", in: vc.view))

        // Scroll past the top bar so `covered` transitions false -> true and paints `cardBand`.
        list.contentOffset = CGPoint(x: 0, y: 200)
        #expect(band.backgroundColor != nil, "expected EdgeHostScrollView to paint cardBand on covered transition")

        // Replace cardBand.backgroundColor with a distinct sentinel color, then scroll 120 steady-state frames
        // while `covered` stays true. Unpatched main rewrites cardBand.backgroundColor = SoftCard.tint(...) on every frame.
        let sentinel = UIColor(red: 0.91, green: 0.13, blue: 0.77, alpha: 1.0)
        band.backgroundColor = sentinel
        var rewrites = 0
        for step in 1...120 {
            list.contentOffset = CGPoint(x: 0, y: 200 + CGFloat(step * 2))
            if band.backgroundColor != sentinel {
                rewrites += 1
                band.backgroundColor = sentinel
            }
        }
        #expect(rewrites == 0,
                "EdgeHostScrollView.updateEdge() rewrote cardBand.backgroundColor via SoftCard.tint \(rewrites) times across 120 steady-state scroll frames")

        // Transitioning covered true -> false -> true must still refresh the real SoftCard tint.
        list.contentOffset = CGPoint(x: 0, y: -list.adjustedContentInset.top - 50)
        list.contentOffset = CGPoint(x: 0, y: 200)
        #expect(band.backgroundColor != sentinel, "expected covered transition false -> true to refresh SoftCard.tint")
    }

    // MARK: I-35 (VR-10, P2): MainTabController isolated deinit removes reminderObserver & issueObserver

    @Test func mainTabControllerDeinitRemovesNotificationObservers() {
        weak var weakTabs: MainTabController?
        weak var weakReminderObserver: AnyObject?
        weak var weakIssueObserver: AnyObject?

        autoreleasepool {
            let tabs = MainTabController(services: FakeAppServices()) { _ in UIViewController() }
            tabs.updateIssueBadge()
            weakTabs = tabs
            for child in Mirror(reflecting: tabs).children {
                if child.label == "reminderObserver", let obj = (child.value as? (any NSObjectProtocol)?) ?? nil {
                    weakReminderObserver = obj
                }
                if child.label == "issueObserver", let obj = (child.value as? (any NSObjectProtocol)?) ?? nil {
                    weakIssueObserver = obj
                }
            }
            #expect(weakReminderObserver != nil, "expected reminderObserver to be registered")
            #expect(weakIssueObserver != nil, "expected issueObserver to be registered")
        }

        #expect(weakTabs == nil, "MainTabController failed to deallocate")
        #expect(weakReminderObserver == nil, "MainTabController leaked reminderObserver token in NotificationCenter")
        #expect(weakIssueObserver == nil, "MainTabController leaked issueObserver token in NotificationCenter")
    }

    // MARK: I-35 (VR-12, P2): TabMotion.play singleflight deduplicates simultaneous icon copies

    @Test func tabMotionPlayCoalescesConcurrentIconBuilds() async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let holder = UIViewController()
        window.rootViewController = holder
        window.makeKeyAndVisible()
        defer { window.isHidden = true }

        // Use a TabIcons bar symbol + bold legibility combo so we trigger a cold build.
        holder.traitOverrides.legibilityWeight = .bold
        let icon = try #require(TabIcons.barSymbol("gearshape"))
        let viewA = UIImageView(image: icon)
        let viewB = UIImageView(image: icon)
        for (idx, view) in [viewA, viewB].enumerated() {
            view.frame = CGRect(x: 40 + idx * 60, y: 80, width: 31, height: 27)
            view.preferredSymbolConfiguration = UIImage.SymbolConfiguration(pointSize: 21, weight: .medium)
            holder.view.addSubview(view)
        }
        holder.view.layoutIfNeeded()

        // Invoke back-to-back on the same frame, matching MainTabController.playTabMotion.
        TabMotion.play(in: viewA, source: icon)
        TabMotion.play(in: viewB, source: icon)

        await BotsTest.waitUntil(.seconds(5)) {
            viewA.animationImages != nil && viewB.animationImages != nil
        }
        let blankA = try #require(viewA.animationImages?.first)
        let blankB = try #require(viewB.animationImages?.first)
        #expect(blankA === blankB, "TabMotion.play spawned 2 duplicate concurrent motion/tint builds instead of singleflight sharing")
    }
}
