// A chat with a Bot on the person's own Mac. Send always sends, also while the Bot works. What the Bot did not take up
// yet stands last, in the order it was written, and the rest of the running reply is written above it.

import Foundation

/// What such a chat keeps beside its messages.
struct HQMacChat {
    /// Bubbles no reply took up yet, the newest last. They are always the end of `messages`.
    var tail: [String] = []
    /// When the Mac said it has one of them.
    var accepted: [String: Date] = [:]
    /// The conversation on screen, as the Mac named it.
    var session: String?
    /// Names this chat before the Mac made it.
    var place = UUID().uuidString
    /// A task's or a tile's own chat, until the Mac made it.
    var start: HQMacStart?
    /// The conversation the Mac is changing right now, for an edit or a reply written again.
    var changing: String?
    /// The id an edit or a reply written again was asked for under.
    var asked: String?
    /// What the change takes away, once the reply under way has stopped.
    var cut: (() -> Void)?
    /// Replies the chat holds from their first word to their last.
    var whole: Set<String> = []
    /// What the Bot calls the files of this chat, in its own words. Those words open them.
    var files: [String] = []
}

extension LiveChatSession {
    var hqOutbox: HQMacOutbox { .shared }

    // MARK: Sending

    func hqSend(_ text: String, display: String?, attachments: [DraftAttachment]) {
        let send = HQMacSend(id: HQMac.newSendId(), chat: storedSessionId, session: storedSessionId.flatMap(hqSession) ?? hq.session, place: hq.place, profile: profile,
                             project: storedSessionId == nil ? HQMacProjects.id(folder: menus.cwd) : nil, text: text,
                             shown: display ?? text, attachments: attachments, written: Date(), start: storedSessionId == nil ? hq.start : nil)
        let scope = draftScope
        flushDeltas()
        hqShow(send)
        if scope != draftScope { AttachmentCenter.existing(account.id)?.moveDraft(from: scope, to: draftScope) }
        invalidateIdleProbe()
        cachePaintRevision += 1
        hqOutbox.join(self)
        hqOutbox.add(send, account: account.id)
        changes.markState()
        scheduleFlush()
    }

    /// The recorded words go as a message; a recording nobody could write down goes as a file.
    func hqSendMemo(_ memo: MemoFile, text: String, attachments: [DraftAttachment]) {
        if let words = memo.words.map(ChatText.trimmed), !words.isEmpty {
            hqSend([words, text].filter { !ChatText.trimmed($0).isEmpty }.joined(separator: "\n\n"), display: nil, attachments: attachments)
            MemoPaths.remove(memo.path)
            return
        }
        let center = attachmentCenter
        let url = URL(fileURLWithPath: memo.path)
        Task {
            do {
                let item = try await AttachmentImporter.prepare(.file(url, name: url.lastPathComponent), id: UUID().uuidString,
                                                                staging: center.staging)
                hqSend(text, display: nil, attachments: attachments + [item])
                MemoPaths.remove(memo.path)
            } catch { onNotice?(error.localizedDescription) }
        }
    }

    private func hqShow(_ send: HQMacSend) {
        guard indexById[send.bubble] == nil else {
            if !hq.tail.contains(send.bubble) { hqMoveToEnd(send.bubble) }
            return
        }
        var bubble = ChatMessage(id: send.bubble, role: .user, parts: send.shown.isEmpty ? [] : [.text(send.shown)],
                                 timestamp: send.written, rowId: nil)
        bubble.isPending = true
        hq.tail.append(send.bubble)
        appendMessage(bubble)
        if !send.attachments.isEmpty { noteLocalAttachments(send.bubble, send.attachments) }
    }

    private func hqMoveToEnd(_ id: String) {
        hq.tail.append(id)
        hqArrange()
    }

    /// Messages still to be sent from an earlier visit to this chat.
    func hqAdopt() {
        guard account.isHQ else { return }
        hqOutbox.join(self)
        let stored = Set(messages.flatMap(\.storedInputIds))
        hqOutbox.wereRead(stored, account: account.id)
        for send in hqOutbox.sends(account.id, chat: storedSessionId, place: hq.place) {
            if stored.contains(send.id) { hqOutbox.arrived(send.id, account: account.id) } else { hqShow(send) }
        }
        scheduleFlush()
    }

    /// The chat's folder, when it has a real one. A project on the Mac is none.
    var realFolder: String? { menus.cwd.flatMap { HQMacProjects.isMade($0) ? nil : $0 } }

    /// The project was deleted before the Mac made this chat.
    func hqKeptOutside() {
        menus.cwd = nil
        onNotice?(HQMacProjects.keptOutside)
        changes.markState()
        scheduleFlush()
    }

    // MARK: Started over

    /// The Mac says that this chat was started over.
    func hqWasReset(_ payload: JSONValue) -> Bool {
        account.isHQ && payload["action"]?.string == "reset" && payload["sessionKey"]?.string == readSessionId
    }

    func hqIsNewConversation(_ page: HistoryPage) -> Bool {
        guard let shown = hq.session, let now = page.hqSession else { return false }
        return shown != now
    }

    func hqNoteSession(_ page: HistoryPage) {
        if hqIsNewConversation(page) { hqClear() }
        if let now = page.hqSession { hq.session = now }
        if page.openClawRun?["hasActiveRun"]?.bool == false {
            hq.whole = Set(page.rows.filter { $0["role"]?.string == "assistant" }.flatMap { ($0[Hydration.idsKey]?.array ?? []).compactMap(\.string) })
        }
        hqNoteInfo(page)
        if page.openClawRun?["hasActiveRun"]?.bool != true { hqReadFileNames() }
    }

    /// Asked once a reply is whole, and only when something in the chat reads like the name of a file.
    private func hqReadFileNames() {
        guard let files = hqFiles else { return }
        Task { [weak self] in
            await Task.yield()   // the page is on its way into the chat
            guard self?.hqNamesFiles == true, let names = try? await files.list().files.filter({ $0.blocked == nil }).flatMap(\.written) else { return }
            self?.hqNoteFiles(names)
        }
    }

    private var hqNamesFiles: Bool {
        messages.contains { $0.role == .assistant && $0.plainText.split(whereSeparator: \.isWhitespace).contains { word in
            FileLinks.hasExtension(word.trimmingCharacters(in: .punctuationCharacters))
        } }
    }

    func hqNoteFiles(_ names: [String]) {
        var seen = Set<String>()
        let names = names.filter { !$0.isEmpty && seen.insert($0).inserted }
        guard names != hq.files else { return }
        let changed = Set(names).symmetricDifference(hq.files)
        hq.files = names
        for message in messages where message.role == .assistant && changed.contains(where: message.plainText.contains) { hqLineChanged(message.id) }
    }

    /// Late news of a reply that is in the chat already, as the Mac saved it. Taken again, it would show twice.
    func hqIsSaved(_ event: GatewayEvent) -> Bool {
        guard event.type != "session.usage", let run = event.payload[HQMac.runKey]?.string, hq.whole.contains(run) else { return false }
        // The end of the reply on screen still settles it. The next read joins the two.
        if turn.busy, turn.userAnchorId.map({ HQMac.send(run, isOf: $0) }) ?? true { return false }
        AppLog.trace("turn", "\(event.type) on \(logIds) is of a reply the chat holds already, dropped")
        return true
    }

    /// Whether the saved copy is of the conversation the page belongs to. The numbers of a new one begin again, so a
    /// message has to be the same one, not only have the same number.
    func hqSameChat(_ page: HydratedPage) -> Bool {
        guard account.isHQ else { return true }
        let shown = Dictionary(messages.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        return page.messages.contains { fresh in
            shown[fresh.id].map { $0.role == fresh.role && $0.timestamp == fresh.timestamp } == true
        }
    }

    /// The whole screen shows the new conversation, also when the old one was in the middle of a reply.
    func hqStartOver(_ page: HistoryPage, _ folded: HydratedPage) {
        AppLog.note("history", "\(logIds): the chat was started over on the Mac; everything shown is replaced")
        // A reply that runs in the new conversation keeps what this phone heard of it.
        let run = page.openClawRun?["runId"]?.string
        let live = run != nil && turn.busy && turn.userAnchorId.map({ HQMac.send(run!, isOf: $0) }) == true
            ? turn.streamId.flatMap { indexById[$0] }.map { messages[$0] } : nil
        flushDeltas()
        let heard = live.flatMap { indexById[$0.id] }.map { (messages[$0], metaById[messages[$0].id]) }
        applyFirstPage(page, folded)
        hqAdopt()
        if let (reply, detail) = heard, indexById[reply.id] == nil {
            turn.busy = true
            turn.turnLive = true
            appendMessage(reply)
            metaById[reply.id] = detail
            turn.streamId = reply.id
            hqAnchor()
        }
        if let gateway = client as? OpenClawGatewayClient, let stored = readSessionId {
            graftInflight(gateway.restoreChat(page.openClawRun, session: stored))
        }
        hqOutbox.settle(self)
        scheduleFlush()
    }

    private func hqClear() {
        flushDeltas()
        terminalRevision += 1
        settleFlags()
        turn.interrupted = false
        turn.stopPending = false
        turn.stopRetried = false
        turn.stopTerminalPending = false
        turn.sawAssistantPayload = false
        turn.userAnchorId = nil
        messages = TranscriptMerge.diff(old: messages, new: [], into: &changes)
        rebuildIndex()
        metaById = [:]
        aliases = [:]
        lastCompletedRow = nil
        hq.tail = []
        hq.accepted = [:]
        changes.markState()
    }

    /// `answered`: the Bot was free, so its reply to this one starts now.
    func hqAccepted(_ bubble: String, answered: Bool = false) {
        guard indexById[bubble] != nil else { return }
        if hq.tail.contains(bubble), hq.accepted[bubble] == nil { hq.accepted[bubble] = Date() }
        // A chat that began here was never read as a first page, which is what names the conversation otherwise.
        if hq.session == nil { hq.session = storedSessionId.flatMap(hqSession) }
        updateMessage(bubble) { $0.isPending = false }
        if answered, hq.tail.contains(bubble) {
            hqTake([bubble])
            hqBegin(bubble)
            changes.markState()
        }
        scheduleFlush()
    }

    /// The words under a bubble changed, not the bubble.
    func hqLineChanged(_ bubble: String) {
        guard let at = indexById[bubble] else { return }
        messages[at].revision += 1
        changes.update(bubble)
        scheduleFlush()
    }

    func hqConnectionChanged() {
        guard account.isHQ else { return }
        for id in hq.tail where hq.accepted[id] == nil { hqLineChanged(id) }
    }

    /// Which conversation this chat holds, as far as this phone knows.
    private func hqSession(_ chat: String) -> String? { (client as? OpenClawGatewayClient)?.hqSession(chat) }

    var goneWords: String { account.isHQ ? HQMacWords.chatGone : "This chat is no longer on your gateway." }

    /// The Mac has no such conversation any more. The message stays where the person finds it.
    func hqLost(_ send: HQMacSend) {
        hq.accepted[send.bubble] = nil   // the Mac had taken it, but the Bot never read it
        hqAdopt()
        hqLineChanged(send.bubble)
        guard storedSessionId == send.chat else { return }
        if send.gone == .deleted {
            chatGone = true
            changes.markState()
            scheduleFlush()
        } else { startRefresh(force: true) }
    }

    /// The Bot had read it before the conversation went, so there is nothing to send again.
    func hqWasRead(_ send: HQMacSend, _ gone: HQMacSend.Gone, _ words: String) {
        guard storedSessionId == send.chat else { return }
        hqDrop(send.bubble)
        onNotice?(hqText(words))
        if gone == .deleted {
            chatGone = true
            changes.markState()
        } else { startRefresh(force: true) }
        scheduleFlush()
    }

    enum HQSendLine: Equatable {
        /// `lost`: the conversation is gone. `main`: the Bot's main chat can still take it. `stray`: it shows in that one.
        case away, refused(String), lost(String, main: Bool, stray: Bool), old
        var words: String {
            switch self {
            case .away: hqText("Waiting for your Mac") + " · " + hqText("Remove")
            case .refused: hqText("Not sent") + " · " + hqText("Try Again")
            case .lost: hqText("Not sent") + " · " + hqText("Options")
            case .old: hqText("Not sent for over an hour") + " · " + hqText("Send")
            }
        }
    }

    /// What stands under a message that is not on the Mac. Nil: nothing, or the usual "Sending…".
    func hqLine(_ bubble: String) -> HQSendLine? {
        guard account.isHQ, hq.accepted[bubble] == nil, let id = HQMac.sendId(ofBubble: bubble),
              let send = hqOutbox.find(id, account.id) else { return nil }
        if let gone = send.gone, let reason = send.refused {
            return .lost(reason, main: gone == .startedOver || send.stray, stray: storedSessionId != send.chat)
        }
        if case .refused(let reason) = hqOutbox.state(send) { return .refused(reason) }
        switch connection {
        case .offline, .reconnecting, .signedOut: return .away
        case .connecting, .ready: return hqOutbox.state(send) == .old ? .old : nil
        }
    }

    func hqSendAgain(_ bubble: String) {
        guard let id = HQMac.sendId(ofBubble: bubble) else { return }
        hqOutbox.again(id, account: account.id)
    }

    func hqRemove(_ bubble: String) {
        guard let id = HQMac.sendId(ofBubble: bubble), hq.accepted[bubble] == nil else { return }
        hqOutbox.remove(id, account: account.id)
        hqDrop(bubble)
    }

    enum HQSendChoice: Equatable { case here, main }

    /// Where a message can still go whose conversation is gone. A chat that was started over is still there.
    func hqChoices(_ bubble: String) -> [HQSendChoice] {
        guard case .lost(_, let main, _) = hqLine(bubble), let send = HQMac.sendId(ofBubble: bubble).flatMap({ hqOutbox.find($0, account.id) }) else { return [] }
        return (send.gone == .startedOver ? [.here] : []) + (main && send.chat != send.main ? [.main] : [])
    }

    func hqSendOn(_ bubble: String, _ choice: HQSendChoice) {
        guard let id = HQMac.sendId(ofBubble: bubble) else { return }
        hqOutbox.sendOn(id, account: account.id, toMain: choice == .main)
    }

    func hqSendToMain(_ bubble: String) { hqSendOn(bubble, .main) }

    /// It was removed, or belongs to another chat now.
    func hqDrop(_ bubble: String) {
        guard indexById[bubble] != nil else { return }
        hq.tail.removeAll { $0 == bubble }
        removeMessage(bubble)
        scheduleFlush()
    }

    // MARK: Order

    /// Anything new goes above the messages no reply took up yet. False: it belongs at the very end.
    func hqInsert(_ message: ChatMessage) -> Bool {
        guard !hq.tail.isEmpty, !hq.tail.contains(message.id), let first = hq.tail.lazy.compactMap({ self.indexById[$0] }).min() else { return false }
        var next = messages
        next.insert(message, at: first)
        messages = TranscriptMerge.diff(old: messages, new: next, into: &changes)
        rebuildIndex()
        return true
    }

    private func hqArrange(taken: [String] = []) {
        hq.tail.removeAll { indexById[$0] == nil }
        let last = Set(hq.tail + taken)
        let byId = Dictionary(messages.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        let next = messages.filter { !last.contains($0.id) } + (taken + hq.tail).compactMap { byId[$0] }
        guard next.map(\.id) != messages.map(\.id) else { return }
        messages = TranscriptMerge.diff(old: messages, new: next, into: &changes)
        rebuildIndex()
    }

    /// The Bot has these now. One that was not sent keeps its place, so it stays above them.
    private func hqTake(_ ids: [String]) {
        guard let last = hq.tail.lastIndex(where: ids.contains) else { return }
        let moved = hq.tail[...last].filter { id in
            if ids.contains(id) { return true }
            guard let send = HQMac.sendId(ofBubble: id).flatMap({ hqOutbox.find($0, account.id) }) else { return false }
            return send.refused != nil
        }
        hq.tail.removeAll(where: moved.contains)
        for id in moved { hq.accepted[id] = nil }
        hqArrange(taken: moved)
    }

    // MARK: News from the Mac

    /// `hq.sent`: the Mac saved a message, from here, another phone or its own window.
    func hqHeard(_ p: JSONValue) {
        guard let send = p["id"]?.nonEmptyString else { return }
        let id = HQMac.bubbleId(heard: send), waiting = p["waiting"]?.bool == true
        hqOutbox.arrived(send, account: account.id)
        guard !messages.contains(where: { $0.storedInputIds.contains(send) }) else { return }
        if indexById[id] == nil {
            guard let row = p["row"] else { return }
            let page = Hydration.fold([row])
            guard var message = page.messages.first else { return }
            let meta = page.meta[message.id]
            message.id = id
            message.storedInputIds = []
            // The Mac had this one first, so it stands above those still on their way to it.
            let open = hq.tail.firstIndex { hq.accepted[$0] == nil && hqLine($0) == nil } ?? hq.tail.count
            hq.tail.insert(id, at: open)
            messages.append(message)
            indexById[id] = messages.count - 1
            if let meta { metaById[id] = meta }
            changes.append(id)
            hqArrange()
        }
        updateMessage(id) { $0.isPending = false }
        guard hq.tail.contains(id) else { return }
        hq.accepted[id] = Date()
        if !waiting {
            hqTake([id])
            hqBegin(id)
        }
        changes.markState()
    }

    /// `hq.taken`: a working reply took messages up, or the next reply starts with them.
    func hqTaken(_ p: JSONValue) {
        flushDeltas()
        let ids = (p["runs"]?.array ?? []).compactMap(\.nonEmptyString).map(HQMac.bubbleId(heard:))
        if p["start"]?.bool != true {
            // What was written stays above them. The rest gets a bubble of its own below.
            if let live = turn.streamId, let at = indexById[live] {
                if messages[at].hasVisibleContent {
                    updateMessage(live) { m in m.isStreaming = false; LiveChatSession.sealTools(&m, summary: "Result unavailable") }
                } else { removeMessage(live) }
            }
            turn.streamId = nil
            turn.openPart = nil
        }
        for id in ids { updateMessage(id) { $0.isPending = false } }
        hqTake(ids)
        if let last = ids.last(where: { indexById[$0] != nil }) { turn.userAnchorId = last }
        if !turn.interrupted { turn.awaitingResponse = true; turn.sawAssistantPayload = false }
        if ids.contains(where: { id in
            indexById[id] == nil && !messages.contains { $0.storedInputIds.contains { HQMac.send($0, isOf: id) } }
        }) { startRefresh(force: true) }
        changes.markState()
    }

    /// The working reply took up a message, or the next one began, while this phone was away: `hq.taken` was missed, so
    /// the page says it. What was written stays above the message.
    func hqPassMissed(_ page: HistoryPage, _ folded: HydratedPage) {
        guard account.isHQ, turn.busy, !turn.interrupted, page.openClawRun?["hasActiveRun"]?.bool == true else { return }
        let settled = folded.messages.filter { !$0.storedInputIds.contains(HQMac.waitingMark) }
        guard let at = hqPrompt(in: settled), let newest = settled[(at + 1)...].last(where: { $0.role == .user }) else { return }
        AppLog.trace("turn", "read \(logIds): the running reply took up a message while away; live row \(AppLog.tag(turn.streamId)) sealed")
        flushDeltas()
        if let live = turn.streamId, let i = indexById[live] {
            if messages[i].hasVisibleContent {
                updateMessage(live) { m in m.isStreaming = false; LiveChatSession.sealTools(&m, summary: "Result unavailable") }
            } else { removeMessage(live) }
        }
        turn.streamId = nil
        turn.openPart = nil
        turn.userAnchorId = newest.storedInputIds.map(HQMac.bubbleId(heard:)).first { indexById[$0] != nil } ?? aliases[newest.id] ?? newest.id
        turn.anchorPromptKey = nil
        turn.awaitingResponse = true
        turn.sawAssistantPayload = false
        changes.markState()
    }

    /// The whole reply so far. What the open chat misses at the end is added, so its steps stay where they are.
    func hqCatchUp(_ text: String) -> Bool {
        let shown = turn.streamId.flatMap { indexById[$0] }.map { TranscriptMerge.texts(messages[$0].parts) } ?? ""
        guard text.hasPrefix(shown) else { return false }
        onDelta(String(text.dropFirst(shown.count)), reasoning: false)
        return true
    }

    /// The Mac put the message in the chat and answers it next.
    func hqBegin(_ id: String) {
        guard !turn.busy || turn.stopTerminalPending else { return }
        settleFlags()
        turn.busy = true
        turn.awaitingResponse = true
        turn.sawAssistantPayload = false
        turn.interrupted = false
        turn.stopPending = false
        turn.stopRetried = false
        turn.stopTerminalPending = false
        turn.idleConfirmed = false
        turn.userAnchorId = id
        turn.anchorPromptKey = nil
        turn.armedAt = Date()
        turn.turnStartedAt = Date()
        armWatchdog()
    }

    /// The reply after a stopped one starts by itself. Its text is not the stopped one's.
    func hqStartsAnew() -> Bool {
        guard account.isHQ, turn.interrupted, !turn.stopTerminalPending else { return false }
        turn.interrupted = false
        turn.stopPending = false
        turn.stopRetried = false
        return true
    }

    /// A reply this phone only joined answers the last message a reply took up.
    func hqAnchor() {
        guard account.isHQ, turn.busy, turn.userAnchorId == nil else { return }
        turn.userAnchorId = messages.last { $0.role == .user && !hq.tail.contains($0.id) }?.id
    }

    // MARK: The chat as the Mac sent it

    /// Takes the messages no reply took up yet out of a page, and settles the bubbles the page holds.
    func hqSplit(_ fresh: inout [ChatMessage], _ meta: inout [String: MessageMeta], previous: inout [ChatMessage]) -> [ChatMessage] {
        let waiting = fresh.filter { $0.storedInputIds.contains(HQMac.waitingMark) }
        fresh.removeAll { $0.storedInputIds.contains(HQMac.waitingMark) }
        let placed = Set(fresh.flatMap(\.storedInputIds))
        for id in placed where id.hasPrefix("hqm-") { hqOutbox.arrived(id, account: account.id) }
        var shown = Dictionary(previous.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
        var order: [String] = []
        for var message in waiting {
            guard let send = message.storedInputIds.first else { continue }
            let id = HQMac.bubbleId(heard: send)
            hqOutbox.arrived(send, account: account.id)
            if var known = shown[id] {
                known.isPending = false
                shown[id] = known
            } else {
                if let mm = meta[message.id] { metaById[id] = mm }
                message.id = id
                message.storedInputIds = []
                shown[id] = message
            }
            hq.accepted[id] = Date()
            order.append(id)
        }
        var rest: [String] = []
        for id in hq.tail where !order.contains(id) {
            guard let send = HQMac.sendId(ofBubble: id) else { continue }
            if placed.contains(where: { HQMac.send($0, isOf: id) }) { hq.accepted[id] = nil; continue }
            // The Mac had it a while ago and has it no more. Until then the page may just be older than the news.
            if let at = hq.accepted[id], hqOutbox.find(send, account.id) == nil, Date().timeIntervalSince(at) > 10 {
                hq.accepted[id] = nil
                previous.removeAll { $0.id == id }
                continue
            }
            rest.append(id)
        }
        // Those the Mac has come first, but one that was not sent keeps its place above what was written after it.
        if rest.isEmpty || order.isEmpty { hq.tail = order + rest } else {
            hq.tail = hq.tail.filter { order.contains($0) || rest.contains($0) }
            for id in order where !hq.tail.contains(id) {
                hq.tail.insert(id, at: hq.tail.firstIndex { hq.accepted[$0] == nil && hqLine($0) == nil } ?? hq.tail.count)
            }
        }
        let tail = Set(hq.tail)
        previous.removeAll { tail.contains($0.id) }
        // The stored reply says itself why it could not be finished.
        if fresh.last(where: { $0.role == .assistant })?.error != nil { previous.removeAll { $0.id.hasPrefix("local-error-") } }
        return hq.tail.compactMap { shown[$0] }
    }

    /// The running reply's prompt, by its send alone: words can be the same twice.
    func hqPrompt(in fresh: [ChatMessage]) -> Int? {
        guard let anchor = turn.userAnchorId else { return nil }
        let canonical = canonicalId(anchor)
        return fresh.lastIndex { $0.id == canonical || $0.storedInputIds.contains { HQMac.send($0, isOf: anchor) } }
    }
}

nonisolated extension HQMac {
    /// Messages as a list row tells them: a reply that worked in steps ("I'll check the notes first.", a tool, the answer)
    /// is its last words, as the Mac's own rows say it, not every step run together.
    static func lastWords(_ messages: [ChatMessage]) -> [ChatMessage] {
        messages.map { message in
            guard message.role == .assistant,
                  let last = message.parts.lastIndex(where: { if case .text(let text) = $0 { !ChatText.trimmed(text).isEmpty } else { false } }),
                  let tool = message.parts[..<last].lastIndex(where: { if case .tool = $0 { true } else { false } }) else { return message }
            var short = message
            short.parts = Array(message.parts[message.parts.index(after: tool)...])
            return short
        }
    }
}
