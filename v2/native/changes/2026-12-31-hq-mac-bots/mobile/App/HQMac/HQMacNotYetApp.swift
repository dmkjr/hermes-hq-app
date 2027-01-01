// [hq-mac] The app's own shortcuts: the words when the current account is HQ on the person's Mac, nil otherwise.

import Foundation

extension HQMacNotYet {
    nonisolated static var current: String? {
        AccountVault.app.peek()?.isHQ == true ? hqText(words) : nil
    }
}
