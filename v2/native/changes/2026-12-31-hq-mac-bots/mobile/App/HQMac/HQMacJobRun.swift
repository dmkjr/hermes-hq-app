// One run of a schedule on the person's Mac: it opens the chat the Bot worked in.

import UIKit

extension JobDetailModel {
    /// True: the job runs on the Mac, and the tap was answered here.
    func openedOnMac(_ run: CronRun, job: CronJob, on navigation: UINavigationController) -> Bool {
        guard store.editsOnMac, let services else { return false }
        guard let key = run.ocSessionKey, !key.isEmpty else { return true }
        let session = SessionSummary(id: key, profile: job.owner, title: store.title(job), preview: nil,
                                     lastActive: run.lastActive.map { Date(timeIntervalSince1970: $0) }, source: "cron",
                                     unread: false, isRunning: run.isActive)
        Haptics.play(.soft)
        let chat = makeChat(services.chat(for: session))
        chat.navigationItem.largeTitleDisplayMode = .never
        ChatViewController.push(chat, on: navigation) {}
        return true
    }
}
