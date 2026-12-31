// Edit, Regenerate, Rewind to Here and Branch in a chat with a Bot on the person's own Mac. The Mac does each of them in
// one step and names the conversation anew, so this phone never cuts a chat by itself: what it shows until the Mac
// answers is put back when the Mac says no.

import Foundation

extension OpenClawGatewayClient {
    /// This Mac answers `method`. False for an older HQ, and until the Mac has said what it can do.
    nonisolated func hqCan(_ method: String) -> Bool { openClawHandshake.advertisedMethods.contains(method) }
    /// What an older method learned since: `session.look`, `thinking`.
    nonisolated func hqHas(_ extra: String) -> Bool { openClawHandshake.extras.contains(extra) }

    /// The conversation a chat holds from now on.
    nonisolated func hqNote(_ chat: String, holds row: JSONValue) { hqKeepVersion(chat, OpenClawSessionVersion(row)) }
}

nonisolated extension HQMac {
    /// Beside a send's id in `storedInputIds`: the name of a file the message shows as a line of its own.
    static let fileMark = "hq:file:"

    static func fileMarks(_ message: [String: JSONValue]) -> [JSONValue] {
        (message["content"]?.array ?? []).compactMap { block in
            let type = (block["type"]?.string ?? "").lowercased()
            guard !["text", "input_text", "output_text", "thinking", "reasoning"].contains(type), OpenClawTranslation.imageURL(block) == nil,
                  let name = block["attachment"]?["fileName"]?.nonEmptyString ?? block["fileName"]?.nonEmptyString else { return nil }
            return .string(fileMark + name)
        }
    }

    /// A branch has one name, in the chat's title and in every list.
    static func branchName(_ title: String) -> String {
        let clean = title.trimmingCharacters(in: .whitespacesAndNewlines)
        return clean.isEmpty ? "Branch" : String("Branch of \(clean)".prefix(120)).trimmingCharacters(in: .whitespaces)
    }

    /// What was said in a branch itself. The Mac marks the messages it copied from the chat before.
    static func own(_ messages: [ChatMessage]) -> [ChatMessage] {
        let copied = messages.lastIndex { $0.role == .user && $0.storedInputIds.contains { $0.hasPrefix("hqb-") } }
        guard let copied else { return messages }
        guard let first = messages[(copied + 1)...].firstIndex(where: { $0.role == .user }) else { return [] }
        return Array(messages[first...])
    }

    /// A row's id in the Mac's own words: the parts of one row share it.
    static func rowId(_ ids: [String]) -> String? {
        ids.last { $0.hasPrefix("m-") }.map { String($0.prefix { $0 != ":" }) }
    }
}

extension LiveChatSession {
    /// The Mac this chat's Bot works on, while this phone may change anything there.
    var hqWritableMac: OpenClawGatewayClient? {
        guard account.isHQ, !chatGone, let mac = client as? OpenClawGatewayClient, !mac.desk.macReadOnly,
              !mac.desk.isReadOnly(profile) else { return nil }
        return mac
    }

    /// The words a person wrote, without the names of files that stand below them.
    func hqWords(_ message: ChatMessage) -> String {
        var text = ChatTranscript.messageText(message)
        for mark in message.storedInputIds.reversed() where mark.hasPrefix(HQMac.fileMark) {
            let name = String(mark.dropFirst(HQMac.fileMark.count))
            if text == name { text = "" } else if text.hasSuffix("\n" + name) { text = String(text.dropLast(name.count + 1)) }
        }
        return text
    }

    /// The id a person's message was sent under. Nil for a reply, and while it waits.
    private func hqSent(_ message: ChatMessage) -> String? {
        guard message.role == .user, !hq.tail.contains(message.id) else { return nil }
        if let id = message.storedInputIds.first(where: { !$0.hasPrefix("hq:") }) { return id }
        return HQMac.sendId(ofBubble: message.id).map { $0.hasPrefix("hq-other:") ? String($0.dropFirst("hq-other:".count)) : $0 }
    }

    private func hqTarget(_ message: ChatMessage) -> String? { HQMac.rowId(message.externalIds) ?? hqSent(message) }

    /// Nothing may be taken away while a message from here is not on the Mac yet: it was written for the chat as it is.
    var hqCanRewind: Bool {
        guard let mac = hqWritableMac, mac.hqCan("chat.rewind"), let chat = storedSessionId, !chat.contains(":cron:"),
              hq.session != nil, hq.changing == nil else { return false }
        return hqOutbox.sends(account.id, chat: chat, place: hq.place).isEmpty
    }

    func hqCanRewind(_ messageId: String) -> Bool {
        guard hqCanRewind, let at = indexById[messageId] else { return false }
        let message = messages[at]
        return message.role == .user && !message.isPending && message.error == nil && hqTarget(message) != nil
    }

    var hqCanRegenerate: Bool {
        hqCanRewind && !turn.busy && messages.last { $0.role != .system && !hq.tail.contains($0.id) }?.role == .assistant
    }
    var hqCanBranch: Bool { hqWritableMac?.hqCan("sessions.branch") == true && storedSessionId != nil }

    func hqRegenerate(onFailed: @escaping (String) -> Void) -> Bool {
        guard hqCanRegenerate, let reply = messages.lastIndex(where: { $0.role == .assistant }) else { return false }
        return hqRewind(["action": "again", "targetId": HQMac.rowId(messages[reply].externalIds).map(JSONValue.string)],
                        keep: reply, words: nil, onFailed)
    }

    func hqEdit(_ messageId: String, to text: String, onFailed: @escaping (String) -> Void) -> Bool {
        guard hqCanRewind(messageId), let at = indexById[messageId], let target = hqTarget(messages[at]) else { return false }
        let typed = ChatText.trimmed(text)
        guard !typed.isEmpty else { return false }
        if typed == ChatText.trimmed(hqWords(messages[at])) { return true }
        return hqRewind(["action": "edit", "targetId": .string(target), "message": .string(typed)], keep: at + 1, words: typed, onFailed)
    }

    func hqRewind(to messageId: String, onFailed: @escaping (String) -> Void) -> Bool {
        guard hqCanRewind(messageId), let at = indexById[messageId], let target = hqTarget(messages[at]) else { return false }
        return hqRewind(["action": "again", "targetId": .string(target)], keep: at + 1, words: nil, onFailed)
    }

    /// `keep`: how many of the shown messages stay. `words`: what the last of them says now.
    private func hqRewind(_ fields: [String: JSONValue?], keep: Int, words: String?, _ onFailed: @escaping (String) -> Void) -> Bool {
        guard let mac = hqWritableMac, let chat = storedSessionId, let session = hq.session else { return false }
        flushDeltas()
        var params = fields.compactMapValues { $0 }
        params["sessionKey"] = .string(chat)
        params["agentId"] = .string(profile)
        params["expectedSessionId"] = .string(session)
        let id = HQMac.newSendId()
        params["idempotencyKey"] = .string(id)
        if let last = messages.reversed().lazy.compactMap({ self.hqSent($0) }).first { params["lastSentId"] = .string(last) }
        hq.changing = session
        hq.asked = id
        var before: (messages: [ChatMessage], meta: [String: MessageMeta], tail: [String])?
        let kept = Set(messages.prefix(keep).map(\.id))
        let cut = { [weak self] in
            guard let self, hq.asked == id else { return }
            flushDeltas()
            before = (messages, metaById, hq.tail)
            settleFlags()
            // What was written here since then waits for the changed chat.
            let new = Set(hq.tail.filter { HQMac.sendId(ofBubble: $0).map { hqOutbox.find($0, account.id) != nil } == true })
            hq.tail.removeAll { !new.contains($0) }
            var next = messages.filter { kept.contains($0.id) || new.contains($0.id) }
            // The message goes by the id of this request from now on, as the Mac names it too. So it stands here once.
            if let at = next.lastIndex(where: { $0.role == .user && !new.contains($0.id) }) {
                let was = next[at].id, bubble = HQMac.bubbleId(id)
                if let words { next[at].parts = [.text(words)] + next[at].parts.filter { if case .text = $0 { false } else { true } } }
                next[at].id = bubble
                next[at].rowId = nil
                next[at].externalIds = []
                next[at].storedInputIds.removeAll { !$0.hasPrefix(HQMac.fileMark) }
                next[at].isPending = true
                next[at].revision += 1
                var meta = metaById[was]
                meta?.firstRowId = nil
                meta?.lastRowId = nil
                metaById[bubble] = meta
                hqShow(next)
                hqBegin(bubble)
            } else { hqShow(next) }
            changes.markState()
            scheduleFlush()
        }
        // While a reply is written, what it says next still belongs to the chat as it was. The Mac stops it first.
        if turn.busy { hq.cut = cut } else { cut() }
        changes.markState()
        scheduleFlush()
        Task { [weak self] in
            let result = await Self.hqAsk(mac, "chat.rewind", params, repeats: true)
            guard let self else { return }
            hq.changing = nil
            var now: String?? = .none
            switch result {
            case .success(let answer):
                hqCutNow()
                if let next = answer["sessionId"]?.nonEmptyString {
                    mac.hqNote(chat, holds: answer["entry"] ?? answer)
                    now = next
                }
            case .failure(let error):
                hq.cut = nil
                // It can have gone through although no answer came. Then the chat is a new one already.
                if hq.session == session, let before {
                    settleFlags()
                    // Nothing changed, so the chat stands as it did, with what was written here since then under it.
                    let was = Set(before.messages.map(\.id) + [HQMac.bubbleId(id)]), since = messages.filter { !was.contains($0.id) }
                    hq.tail = before.tail + hq.tail.filter { !before.tail.contains($0) }
                    metaById.merge(before.meta) { $1 }
                    hqShow(before.messages + since)
                }
                if let rpc = error as? RPCError, rpc.isTimeout || rpc.isConnectionLost || rpc.isNotConnected { now = .some(nil) }
                onFailed(HQMacWords.reason(error))
            }
            hq.asked = nil
            hqOutbox.chatChanged(chat, was: session, now: now, account: account.id)
            changes.markState()
            scheduleFlush()
            startRefresh(force: true)
        }
        return true
    }

    /// The Mac took away what follows a changed message.
    func hqCutNow() {
        let cut = hq.cut
        hq.cut = nil
        cut?()
    }

    private func hqShow(_ next: [ChatMessage]) {
        messages = TranscriptMerge.diff(old: messages, new: next, into: &changes)
        rebuildIndex()
        if let live = turn.streamId, indexById[live] == nil { turn.streamId = nil; turn.openPart = nil }
        cachePaintRevision += 1
    }

    /// A thread is a branch: an HQ on the Mac that can't make one has none.
    var hqCanThread: Bool {
        guard let mac = client as? OpenClawGatewayClient else { return false }
        return mac.hqCan("sessions.branch") || !mac.openClawHandshake.isPopulated
    }

    /// The same request, asked again while its answer is lost: the Mac does it once.
    private static func hqAsk(_ mac: OpenClawGatewayClient, _ method: String, _ params: [String: JSONValue], repeats: Bool) async -> Result<JSONValue, any Error> {
        for turn in 0... {
            do { return .success(try await mac.openClawRequest(method, params: .object(params), timeout: .seconds(45))) } catch {
                guard repeats, turn < 2, let rpc = error as? RPCError, rpc.isTimeout || rpc.isConnectionLost else { return .failure(error) }
                for _ in 0..<80 where mac.connectionState != .ready { try? await Task.sleep(for: .milliseconds(250)) }
            }
        }
        return .failure(RPCError.notSent(.connectionChanged))
    }

    /// A new chat that holds this one up to a message, or all of it. `name`: what the Mac and every list call it.
    func hqBranch(fromMessage messageId: String?, name: String? = nil) async throws -> ChatBranchResult {
        guard let mac = hqWritableMac, mac.hqCan("sessions.branch"), let chat = storedSessionId else { throw MenusError(HQMacWords.unreachable) }
        var params: [String: JSONValue] = ["key": .string(chat), "newKey": .string("agent:\(profile):hq-\(UUID().uuidString.lowercased())")]
        if let messageId {
            guard let message = messages.first(where: { $0.id == messageId }), let target = hqTarget(message) else {
                throw MenusError(hqText("This message is no longer in this chat."))
            }
            params["targetId"] = .string(target)
        }
        if let session = hq.session { params["expectedSessionId"] = .string(session) }
        params["label"] = .string(name ?? HQMac.branchName(title))
        switch await Self.hqAsk(mac, "sessions.branch", params, repeats: true) {
        case .success(let row):
            guard let key = row["key"]?.nonEmptyString else { throw MenusError(HQMacWords.didNot) }
            mac.hqNote(key, holds: row)
            return ChatBranchResult(storedId: key, runtimeId: nil)
        case .failure(let error): throw MenusError(HQMacWords.reason(error))
        }
    }

    // MARK: Model and thinking

    /// A chat opened while its Bot thinks: what it thought in this step so far. The next piece goes on from there.
    func hqThought(_ said: String) {
        guard !said.isEmpty else { return }
        let id = ensureLiveMessage()
        updateMessage(id) { message in
            let at = message.parts.count - 1
            if case .reasoning(let shown)? = message.parts.last {
                if said.hasPrefix(shown) { message.parts[at] = .reasoning(said) }
            } else if case .text? = message.parts.last {
                if at > 0, case .reasoning = message.parts[at - 1] { return }
                message.parts.insert(.reasoning(said), at: at)
            } else {
                message.parts.append(.reasoning(said))
            }
        }
        guard let index = indexById[id] else { return }
        switch messages[index].parts.last {
        case .text?: turn.openPart = (messages[index].parts.count - 1, false)
        case .reasoning?: turn.openPart = (messages[index].parts.count - 1, true)
        default: turn.openPart = nil
        }
    }

    /// What the Mac says about the chat beside its messages.
    func hqNoteInfo(_ page: HistoryPage) {
        guard let info = page.hqInfo else { return }
        applyModelInfo(HQMac.modelInfo(info))
    }
}

nonisolated extension HQMac {
    /// A chat's model and thinking level in the words `applyModelInfo` reads.
    static func modelInfo(_ row: JSONValue) -> JSONValue {
        var out: [String: JSONValue] = [:]
        if let provider = row["modelProvider"]?.nonEmptyString, var model = row["model"]?.nonEmptyString {
            if model.hasPrefix(provider + "/") { model.removeFirst(provider.count + 1) }
            out["model"] = .string(model)
            out["provider"] = .string(provider)
        }
        if let level = row["thinkingLevel"] { out["reasoning_effort"] = .string(level.string.map { $0 == "off" ? "none" : $0 } ?? "") }
        return .object(out)
    }

    /// The models a Bot can use now, under the names HQ gives their providers.
    static func modelOptions(_ list: JSONValue) -> JSONValue {
        let rows = (list["models"]?.array ?? []).filter { $0["available"]?.bool != false }
        guard var out = OpenClawTranslation.modelOptionsPayload(from: .object(["models": .array(rows)])).object else { return .object([:]) }
        out["providers"] = .array((out["providers"]?.array ?? []).map { provider in
            guard var fields = provider.object,
                  let name = rows.first(where: { $0["provider"] == fields["slug"] })?["providerName"]?.nonEmptyString else { return provider }
            fields["name"] = .string(name)
            return .object(fields)
        })
        return .object(out)
    }

    /// The Mac cuts the name at its first slash, and a model's own name can begin with its provider's.
    static func modelRef(fromConfigValue value: String) -> String {
        let parts = value.split(whereSeparator: \.isWhitespace).map(String.init)
        guard let model = parts.first, let at = parts.firstIndex(of: "--provider"), parts.indices.contains(at + 1) else { return value }
        return parts[at + 1] + "/" + model
    }
}
