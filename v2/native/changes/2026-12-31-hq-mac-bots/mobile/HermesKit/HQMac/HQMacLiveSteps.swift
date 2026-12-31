// What a Bot on the person's own Mac did in the reply it is writing right now. The Mac tells it with the chat
// (`inFlightRun.steps`), so a chat opened in the middle of a reply shows the steps so far, each where it was done.

import Foundation

nonisolated extension HQMac {
    /// The steps as rows of a page: the words before a call, the call, its result. Nil: an older Mac, or none yet.
    static func liveSteps(_ run: JSONValue?, session: String) -> JSONValue? {
        guard let steps = run?["steps"]?.array, !steps.isEmpty,
              let rows = OpenClawTranslation.historyPage(sessionKey: session, profile: nil, payload: ["messages": .array(steps)],
                                                         requestedLimit: nil, requestedOffset: 0, hq: true)["messages"]?.array,
              !rows.isEmpty else { return nil }
        return .array(rows)
    }

    /// Where each step stands in the reply's `text`: after the words the Bot said before it. The words themselves are only
    /// the way to that place. Older steps the Mac left out leave their words above the first step that is told.
    static func placed(_ parts: [ChatPart], in text: String) -> [Placed] {
        var out: [Placed] = [], at = 0, from = text.startIndex
        for part in parts {
            guard case .text(let said) = part else {
                out.append(Placed(at: at, part: part))
                continue
            }
            let words = ChatText.trimmed(said)
            guard !words.isEmpty, let found = text.range(of: words, range: from..<text.endIndex) else { continue }
            // Thoughts come before the words they led to, not after the ones before.
            let start = text[..<found.lowerBound].utf16.count
            for i in out.indices.reversed() {
                guard case .reasoning = out[i].part, out[i].at == at else { break }
                out[i].at = start
            }
            from = found.upperBound
            at = text[..<from].utf16.count
        }
        return out
    }

    /// A step or a thought, and how much of the reply's text stood before it.
    struct Placed: Equatable { var at: Int; var part: ChatPart }

    /// The running reply: `told` is what the Mac's steps say, `shown` what is on screen, `text` everything it wrote.
    /// Each step shows once, the furthest along of the two. The text is never doubled and never cut.
    static func joined(_ told: [Placed], shown: [ChatPart], text: String) -> [ChatPart] {
        let seen = TranscriptMerge.texts(shown)
        // Pieces that arrived before the chat was open are missing at the start of what is shown.
        let whole = seen.count > text.count && !text.hasSuffix(seen) ? seen : text
        let shift = whole.hasPrefix(seen) ? 0 : whole.hasSuffix(seen) ? whole.count - seen.count : 0
        var items = told.map { step in
            let units = whole.utf16
            let to = units.index(units.startIndex, offsetBy: step.at, limitedBy: units.endIndex).flatMap { String.Index($0, within: whole) }
            return Placed(at: to.map { whole.distance(from: whole.startIndex, to: $0) } ?? 0, part: step.part)
        }
        var thoughts = items.compactMap { if case .reasoning(let t) = $0.part { t } else { nil } }
        var at = shift
        for part in shown {
            switch part {
            case .text(let said): at += said.count
            case .tool(let call):
                if let i = items.firstIndex(where: { if case .tool(let c) = $0.part { c.id == call.id } else { false } }) {
                    if call.state != .running, call.summary != "Result unavailable" { items[i].part = part }
                } else { items.append(Placed(at: min(at, whole.count), part: part)) }
            case .reasoning(let thought):
                guard !thoughts.contains(where: { $0.hasPrefix(thought) }) else { continue }
                thoughts.append(thought)
                items.append(Placed(at: min(at, whole.count), part: part))
            default: items.append(Placed(at: min(at, whole.count), part: part))
            }
        }

        var out: [ChatPart] = [], from = whole.startIndex, passed = 0
        for item in items.enumerated().sorted(by: { ($0.element.at, $0.offset) < ($1.element.at, $1.offset) }).map(\.element) {
            if item.at > passed {
                let to = whole.index(from, offsetBy: item.at - passed)
                out.append(.text(String(whole[from..<to])))
                (from, passed) = (to, item.at)
            }
            out.append(item.part)
        }
        if from < whole.endIndex { out.append(.text(String(whole[from...]))) }
        return out
    }
}

extension LiveChatSession {
    /// Puts the steps so far into the running reply. What comes live afterwards goes on from there.
    func hqGraftSteps(_ inflight: [String: JSONValue]) {
        guard !turn.interrupted else { return }
        let rows = inflight["hq_steps"]?.array ?? [], text = inflight["assistant"]?.string ?? ""
        let page = Hydration.fold(rows)
        let ended = Set(rows.compactMap { $0["role"]?.string == "tool" ? $0["tool_call_id"]?.string : nil })
        let live = turn.streamId.flatMap { indexById[$0] != nil ? $0 : nil }
        var parts: [ChatPart] = []
        for part in page.messages.filter({ $0.role == .assistant }).flatMap(\.parts) {
            guard case .tool(var call) = part else {
                parts.append(part)
                continue
            }
            if let owner = toolOwner(call.id), owner != live { continue }   // above a message the reply took up
            if !ended.contains(call.id) {
                let args = call.argsText.flatMap { ChatJSON.parse(string: $0)?.object } ?? [:]
                call.state = .running
                call.summary = nil
                call.title = ToolPresentation.title(for: .init(name: call.name, args: args, pending: true, failed: false, hasResult: false), live: true)
            }
            parts.append(.tool(call))
        }
        let told = HQMac.placed(parts, in: text)
        let shown = live.flatMap { indexById[$0] }.map { messages[$0].parts } ?? []
        let next = HQMac.joined(told, shown: shown, text: text)
        guard next != shown else { return }
        let id = live ?? ensureLiveMessage()
        updateMessage(id) { $0.parts = next }
        var meta = metaById[id] ?? MessageMeta()
        for detail in page.meta.values.flatMap(\.tools) where meta.tools[detail.key] == nil || ended.contains(detail.key) {
            meta.tools[detail.key] = detail.value
        }
        metaById[id] = meta
        switch next.last {
        case .text?: turn.openPart = (next.count - 1, false)
        case .reasoning?: turn.openPart = (next.count - 1, true)
        default: turn.openPart = nil
        }
        turn.sawAssistantPayload = true
        turn.awaitingResponse = false
        changes.markState()
    }
}
