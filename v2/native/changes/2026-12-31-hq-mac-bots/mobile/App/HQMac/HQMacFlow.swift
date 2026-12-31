// Opens "Use Bots from my Mac" as a sheet: from the first screen, from Add and when a Mac wants pairing again.

import SwiftUI
import UIKit

@MainActor enum HQMacFlow {
    static let title = "Use Bots from my Mac"
    static let addTitle = "Bots from my Mac"
    static let text = "Scan the code HQ shows on your Mac."
    static let symbol = "macbook.and.iphone"

    /// Whether to offer it. HQ on a Mac has these Bots of its own.
    static var offered: Bool { HQOwnBots.on && !DeviceWord.isMac }

    /// `connected`: what the first run does once the sheet has gone. Without it the app moves to the new Mac at once.
    @discardableResult
    static func present(from presenter: UIViewController?, services: any AppServices,
                        connected: ((GatewayAccount) -> Void)? = nil) -> HQMacPairing? {
        guard let model = services as? AppModel, let host = FailureAlert.topmost(presenter) else { return nil }
        weak var sheet: UINavigationController?
        let pairing = HQMacPairing(service: model.signIn) { account in
            if connected == nil { model.adoptSignedInAccount(account) }
            if let sheet { sheet.dismiss(animated: true) { connected?(account) } } else { connected?(account) }
        }
        let root = HQMacPairingController(pairing)
        let nav = UINavigationController(rootViewController: root)
        sheet = nav
        SheetStyle.apply(nav, from: host)
        nav.sheetPresentationController?.detents = [.large()]
        host.present(nav, animated: true)
        return pairing
    }
}

final class HQMacPairingController: UIHostingController<HQScaledRoot<HQMacPairingView>> {
    private let model: HQMacPairing

    init(_ model: HQMacPairing) {
        self.model = model
        super.init(rootView: HQScaledRoot(HQMacPairingView(model: model)))
        view.backgroundColor = HQPalette.page
        navigationItem.largeTitleDisplayMode = .never
        let close = UIBarButtonItem.hqClose(.cancel, action: UIAction { [weak self] _ in self?.dismiss(animated: true) })
        close.accessibilityIdentifier = "hq-mac.cancel"
        navigationItem.leftBarButtonItem = close
    }

    @available(*, unavailable) required dynamic init?(coder: NSCoder) { fatalError("not from a storyboard") }

    override func viewDidDisappear(_ animated: Bool) {
        super.viewDidDisappear(animated)
        // Closed, not covered by the photo picker.
        if navigationController?.isBeingDismissed == true || navigationController?.presentingViewController == nil { model.stop() }
    }
}
