// Schedules of Bots on the person's Mac can be run and paused here. They are written on the Mac.

import Foundation

extension JobsStore {
    var editsOnMac: Bool { client.account.isHQ }
    var editsLocked: Bool { readOnlyGateway || editsOnMac }
    var lockedNotice: String { editsOnMac && !readOnlyGateway ? hqText("Change schedules on your Mac.") : Self.readOnlyNotice }
}
