import Testing
import UIKit
@testable import HermesHQNative

@MainActor
struct SheetDismissalTests {
    @Test(.serialized, arguments: [false, true])
    func backdropFadesWithTheSheet(reduceTransparency: Bool) async throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        let host = UIViewController()
        window.rootViewController = host
        window.isHidden = false
        defer { window.isHidden = true; window.rootViewController = nil }
        window.layoutIfNeeded()

        let page = UIViewController()
        page.modalPresentationStyle = .pageSheet
        await withCheckedContinuation { done in
            host.present(page, animated: false) { done.resume() }
        }
        window.layoutIfNeeded()
        let container = try #require(page.sheetPresentationController?.containerView)
        let backdrop = try #require(container.subviews.compactMap { $0 as? SheetBackdrop }.first)
        backdrop.apply(reduceTransparency: reduceTransparency, highContrast: true)
        #expect(backdrop.alpha == 1)
        #expect((backdrop.partial == nil) == reduceTransparency)

        // UIKit can register the sheet's animations after this observer. Sample
        // after all animation blocks have run, while the sheet is still on screen.
        var sample: (attached: Bool, alpha: CGFloat)?
        await withCheckedContinuation { done in
            host.dismiss(animated: true) { done.resume() }
            page.transitionCoordinator?.animate(alongsideTransition: { _ in
                DispatchQueue.main.async {
                    sample = (backdrop.window === window, backdrop.alpha)
                }
            })
        }
        let closing = try #require(sample)
        #expect(closing.attached)
        #expect(closing.alpha == 0)
        #expect(backdrop.window == nil)
        #expect(backdrop.partial == nil)
    }
}
