// What asks first for a chat on the person's own Mac, where deleting it here deletes it there.

import UIKit

@MainActor
enum HQMacAsk {
    static func delete(from host: UIViewController?, yes: @escaping () -> Void) {
        guard let host, let top = FailureAlert.topmost(host) else { return }
        let alert = UIAlertController(title: hqText("Delete this chat?"), message: hqText("It is deleted on your Mac too."), preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: hqText("Cancel"), style: .cancel))
        alert.addAction(UIAlertAction(title: hqText("Delete"), style: .destructive) { _ in yes() })
        top.present(alert, animated: true)
    }
}
