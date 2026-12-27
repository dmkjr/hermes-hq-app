// Kanban's Factory view on iPhone and iPad: the same cards by where they stand in the work. The desktop's rules are in
// v2/src/shared/factory.ts. Pure functions on value snapshots.

import Foundation

nonisolated struct KanbanFactory {
    static let stages = ["needs_you", "find", "build", "check", "ship"]
    private static let day: Double = 86_400
    /// Hermes itself gives up on a worker after an hour without a sign of life. Say so well before that.
    private static let quietAfter: Double = 15 * 60

    var columns: [KanbanColumn]
    var working = 0
    var finished = 0
    var before = 0
    /// Finished more than a week ago, or at an unknown time. They stay on the board and in the list.
    var earlier = 0
    /// Median seconds from added to finished, over the last seven days.
    var pace: Double?

    /// Dependency and retry blocks clear by themselves. Anything unknown goes to a person.
    static func stage(_ task: KanbanTask, fallback: String) -> String {
        switch task.status {
        case "triage", "todo", "scheduled": return "find"
        case "ready": return (task.assignee ?? "").isEmpty && fallback.isEmpty ? "needs_you" : "build"
        case "running": return "build"
        case "review": return "check"
        case "done": return "ship"
        case "blocked":
            switch task.blockKind {
            case "dependency": return "find"
            case "transient": return "build"
            default: return "needs_you"
            }
        default: return "needs_you"
        }
    }

    init(_ tasks: [KanbanTask], fallback: String, now: Date = Date()) {
        var groups: [String: [KanbanTask]] = [:]
        var spans: [Double] = []
        for task in tasks where task.status != "archived" {
            let stage = Self.stage(task, fallback: fallback)
            if task.status == "running" { working += 1 }
            if stage == "ship" {
                let age = task.completedAt.map { now.timeIntervalSince1970 - $0 } ?? .infinity
                guard age < 7 * Self.day else {
                    earlier += 1
                    if age < 14 * Self.day { before += 1 }
                    continue
                }
                finished += 1
                if let start = task.createdAt, let end = task.completedAt, end >= start { spans.append(end - start) }
            }
            groups[stage, default: []].append(task)
        }
        let build = groups["build"] ?? []
        groups["build"] = build.filter { $0.status == "running" } + build.filter { $0.status != "running" }
        groups["ship"]?.sort { ($0.completedAt ?? 0) > ($1.completedAt ?? 0) }
        columns = Self.stages.compactMap { stage in
            groups[stage].flatMap { $0.isEmpty ? nil : KanbanColumn(name: stage, tasks: $0) }
        }
        if !spans.isEmpty {
            spans.sort()
            let middle = spans.count / 2
            pace = spans.count % 2 == 1 ? spans[middle] : (spans[middle - 1] + spans[middle]) / 2
        }
    }

    /// The number of the pull request a card must deliver. Other contracts name only a repository, or nothing.
    static func pull(_ contract: String?) -> Int? {
        guard let contract, let match = contract.wholeMatch(of: /https:\/\/github\.com\/[A-Za-z0-9_.\-]+\/[A-Za-z0-9_.\-]+\/pull\/([1-9][0-9]{0,9})/)
        else { return nil }
        return Int(match.1)
    }

    /// What the factory adds to a card. Its block reason and run time are already on it.
    static func lines(_ task: KanbanTask, now: Date = Date()) -> [(text: String, alert: Bool)] {
        var out: [(text: String, alert: Bool)] = []
        if task.status == "running", let beat = task.lastHeartbeatAt, now.timeIntervalSince1970 - beat >= quietAfter {
            out.append(("No activity for \(KanbanModel.runningFor(beat, now: now))", true))
        }
        // Hermes retries such a card by itself, without counting a failure, and says why only here.
        if task.status == "ready", task.lastFailureError?.contains("exited rate-limited") == true {
            out.append(("Model credits or limit reached", true))
        }
        if let failures = task.consecutiveFailures, failures > 0 {
            out.append((failures == 1 ? "Last run failed" : "Last \(failures) runs failed", true))
        }
        if let number = pull(task.completionContract) {
            // Hermes finishes such a card only once the required checks pass. It says nothing about merging.
            out.append(("Pull request #\(number)" + (task.status == "done" ? " · Checks passed" : ""), false))
        }
        return out
    }

    /// "Working now 1 · Finished in 7 days 4 · The 7 days before 2 · Typical time to finish 3 hr"
    func summary(now: Date = Date()) -> String {
        let time = pace.map { $0 < 60 ? "1 min" : KanbanModel.runningFor(now.timeIntervalSince1970 - $0, now: now) } ?? "–"
        var parts = ["Working now \(working)", "Finished in 7 days \(finished)", "The 7 days before \(before)",
                     "Typical time to finish \(time)"]
        if earlier > 0 { parts.append("\(earlier) finished earlier") }
        return parts.joined(separator: " · ")
    }
}
