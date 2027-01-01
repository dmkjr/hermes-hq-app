import Foundation

/// Local text rules kept in step with hqBotDescription.ts. Only the reviewed name and
/// instructions enter the Bot editor. The purpose is their first paragraph on older Macs too.
nonisolated struct HQMacBotOutline {
    static let descriptionLimit = 2_000
    var name: String
    var purpose: String
    var instructions: String

    static func canDescribe(_ text: String) -> Bool {
        text.utf16.count <= descriptionLimit && text.rangeOfCharacter(from: .alphanumerics) != nil
    }

    private static func capitalize(_ word: String) -> String {
        word.prefix(1).uppercased() + word.dropFirst()
    }

    private static func title(_ first: String, task: String) -> String {
        let named = #"(?:\b(?:(?:bot|assistant|helper) (?:named|called)|call it)\s+|名[为為]|叫)[“"]?([\p{L}\p{N}_-]{1,32})"#
        if let pattern = try? NSRegularExpression(pattern: named, options: .caseInsensitive),
           let match = pattern.firstMatch(in: first, range: NSRange(first.startIndex..., in: first)),
           let range = Range(match.range(at: 1), in: first) { return String(first[range]) }
        let topic = task.replacingOccurrences(of: #"^(?:please |helps? me (?:to |with )?|i (?:want|need) (?:to )?|请|請|帮我|幫我)+"#,
                                              with: "", options: [.regularExpression, .caseInsensitive])
            .replacingOccurrences(of: #"(?:[,，。:：!?！？]|\s+(?:and|into|for|with|from|that|who|using|based on)\s+).*"#,
                                  with: "", options: [.regularExpression, .caseInsensitive])
        if topic.range(of: #"\p{script=Han}"#, options: .regularExpression) != nil { return String(topic.prefix(12)) }
        let words = topic.split { !$0.isLetter && !$0.isNumber && !"'’-".contains($0) }.map(String.init)
        let role: String? = switch words.first?.lowercased() {
        case "plan": "%@ Planner"
        case "track": "%@ Tracker"
        case "review": "%@ Reviewer"
        case "learn", "practice": "%@ Coach"
        default: nil
        }
        let skip = ["a", "an", "the", "my", "our", "me", "to", "of", "as", "in", "on", "turn", "make", "create", "build", "summarize", "summarise"]
        let subject = words.dropFirst(role == nil ? 0 : 1).filter { !skip.contains($0.lowercased()) }
            .prefix(3).map(capitalize).joined(separator: " ")
        if subject.isEmpty { return words.first ?? "" }
        guard let role else { return subject }
        let label = subject.replacingOccurrences(of: #"\b(Expense|Meal|Dinner|Trip|Task|Request|Project|Workout|Goal|Event|Report|Habit)s$"#,
                                                 with: "$1", options: .regularExpression)
        return hqText(role).replacingOccurrences(of: "%@", with: label)
    }

    private static func advice(_ task: String) -> String {
        func has(_ pattern: String) -> Bool { task.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil }
        if has(#"\b(?:meetings?|standups?)\b|会议|會議"#) {
            return hqText("Separate decisions from open questions. For each action, include the owner and due date when known.")
        }
        if has(#"\b(?:teach|tutor|learn|study|practi[cs]e|quiz|coach)\w*\b|学习|學習|练习|練習|教学|教學"#) {
            return hqText("Explain one idea with an example. Give me a short exercise and wait for my answer before explaining the solution.")
        }
        if has(#"\b(?:plans?|planner|planning|schedul\w*|itinerar\w*)\b|计划|計畫|規劃|规划|安排"#) {
            return hqText("Check the time and resources available. Put the steps in order and flag anything that could change the plan.")
        }
        if has(#"\b(?:summari[sz]|research|compar|brief)\w*\b|摘要|总结|總結|研究|比较|比較"#) {
            return hqText("Lead with the main findings. Point to the sources you used and separate facts from estimates.")
        }
        if has(#"\b(?:review|edit|proofread|debug)\w*\b|检查|檢查|审查|審查|校对|校對"#) {
            return hqText("Start with the most important issue. Show where it occurs, why it matters and a concrete fix.")
        }
        if has(#"\b(?:track\w*|logs?|logging|monitor\w*|organi[sz]\w*)\b|跟踪|追蹤|记录|記錄|整理"#) {
            return hqText("Group related entries, highlight changes and flag missing details instead of guessing.")
        }
        return hqText("Start with the result I asked for. If a missing detail would change the answer, ask one focused question.")
    }

    init?(_ description: String) {
        guard Self.canDescribe(description) else { return nil }
        let text = description.trimmingCharacters(in: .whitespacesAndNewlines)
        let end = text.range(of: #"\r\n|[\r\n]|[.!?](?=\s)|[。！？]"#, options: .regularExpression)?.upperBound ?? text.endIndex
        let first = text[..<end].trimmingCharacters(in: .newlines)
        let rest = text[end...].trimmingCharacters(in: .whitespacesAndNewlines)
        let intro = #"^(?:please\s+)?(?:(?:i (?:want|need|would like)|i['’]d like|(?:make|create|build)(?: me)?)\s+)?(?:an?\s+)?(?:bot|assistant|helper|someone)\s+(?:(?:named|called)\s+[“"]?[\p{L}\p{N}_-]+[”"]?\s+)?(?:(?:that|which|who)\s+(?:(?:can|will|should)\s+)?|to\s+|for\s+)?"#
        let task = first.replacingOccurrences(of: intro, with: "", options: [.regularExpression, .caseInsensitive])
            .replacingOccurrences(of: #"^(help|plan|track|review|read|summari[sz]e|create|write|make|organi[sz]e|draft|turn|monitor|check)s\b"#,
                                  with: "$1", options: [.regularExpression, .caseInsensitive])
        purpose = task.isEmpty ? first : Self.capitalize(task)
        let title = Self.title(first, task: purpose)
        name = title.isEmpty || title.utf16.count > 80 ? hqText("My Bot") : title
        instructions = [rest, Self.advice(purpose), hqText("Ask me before taking any action outside this chat.")]
            .filter { !$0.isEmpty }.joined(separator: "\n")
    }

    var reviewed: (name: String, instructions: String)? {
        let clean = name.trimmingCharacters(in: .whitespacesAndNewlines)
        let words = [purpose, instructions].map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }.joined(separator: "\n\n")
        guard !clean.isEmpty, clean.utf16.count <= 80, !words.isEmpty, words.utf16.count <= 20_000 else { return nil }
        return (clean, words)
    }
}
