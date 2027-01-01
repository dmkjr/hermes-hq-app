import UIKit

extension UISheetPresentationController {
    @objc dynamic func hqGlassDismissalTransitionWillBegin() {
        hqGlassDismissalTransitionWillBegin()   // Original implementation, exchanged by SheetGlass.
        guard let backdrop = containerView?.subviews.first(where: { $0 is SheetBackdrop }) else { return }

        // UIKit keeps the container past the last visible frame of the sheet.
        // Fade the layer with the sheet, leaving its partial blur intact for a cancelled swipe.
        let joined = presentedViewController.transitionCoordinator?.animate(alongsideTransition: { _ in
            backdrop.alpha = 0
        }, completion: { context in
            if context.isCancelled { backdrop.alpha = 1 }
        })
        if joined != true { backdrop.alpha = 0 }
    }
}
