// Schedules of Bots on the person's Mac: made, changed and deleted from here where that Mac's HQ takes it. With an older
// one they can be run and paused, and are written on the Mac.

import Foundation

extension JobsStore {
    /// The jobs belong to HQ's Bots on a Mac.
    var onMac: Bool { client.account.isHQ }
    private func macTakes(_ method: String) -> Bool { HQMacBots(client)?.changes(method) == true }

    /// They can only be run and paused here.
    var editsOnMac: Bool { onMac && !macTakes("cron.add") }
    var editsLocked: Bool { readOnlyGateway || editsOnMac }
    var lockedNotice: String { editsOnMac && !readOnlyGateway ? hqText("Change schedules on your Mac.") : Self.readOnlyNotice }

    /// The Mac hasn't said yet what it takes.
    var macUnheard: Bool { onMac && !readOnlyGateway && (client as? OpenClawGatewayClient)?.openClawHandshake.isPopulated == false }

    /// The job's Bot has Full access and this device may not use such Bots.
    func isBarred(_ bot: String) -> Bool { HQMacBots(client)?.isBarred(bot) == true }
    /// Then nothing makes the Bot work from here: no Run and no Resume. Pausing always goes.
    func startsBarred(_ job: CronJob) -> Bool { onMac && isBarred(job.owner) }
    func canEdit(_ job: CronJob) -> Bool { !editsLocked && !isBarred(job.owner) }
    func canDelete(_ job: CronJob) -> Bool {
        guard onMac else { return true }
        return !readOnlyGateway && macTakes("cron.remove") && !isBarred(job.owner)
    }
    /// Why this job can't be changed here; nil when it can.
    func whyLocked(_ job: CronJob) -> String? {
        if editsLocked { return editsOnMac && !readOnlyGateway ? hqText("You can run or pause this here. Change it on your Mac.") : Self.readOnlyNotice }
        return isBarred(job.owner) ? HQMacWords.fill("This Bot has full access. Allow it on this %@ to run or change its schedules.", DeviceWord.name) : nil
    }

    /// What a refusal says for HQ's Bots; nil for every other account.
    func macReason(_ error: any Error) -> String? {
        guard onMac else { return nil }
        if HQMacBots.isStale(error) { return Self.changedOnMac }
        return HQMacWords.reason(error)
    }

    static var changedOnMac: String { hqText("This schedule changed meanwhile. Look at it again, then try once more.") }

    /// The Mac deletes only the version the person saw.
    func macDeleteQuery(_ job: CronJob) -> [URLQueryItem] {
        guard onMac, let revision = job.ocConfigRevision, !revision.isEmpty else { return [] }
        return [URLQueryItem(name: "revision", value: revision)]
    }
}

/// What a schedule on the Mac takes.
nonisolated enum HQMacSchedule {
    static var unreadable: String {
        hqText("HQ can’t use this time. Try “weekdays at 9am” or “every 2 hours”. It can run once a minute at most.")
    }

    /// The Mac reads five parts, and runs nothing more often than every minute.
    static func takes(_ schedule: JSONValue) -> Bool {
        switch schedule["kind"]?.string {
        case "cron": schedule["expr"]?.string?.split(separator: " ").count == 5
        case "every": (schedule["everyMs"]?.double ?? 0) >= 60_000
        case "at": true
        default: false
        }
    }
}
