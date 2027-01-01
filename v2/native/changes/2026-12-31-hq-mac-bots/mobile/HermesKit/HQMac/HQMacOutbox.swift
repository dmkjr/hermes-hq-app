// Messages for the Bots on the person's own Mac, from the tap on Send until the Mac says it has them. A phone loses its
// Mac often: the message stays where it was written, and goes when the connection is back while the app is open. Its id
// stays the same, so the Mac never runs it twice. After an hour the person is asked first.
// On disk: one small file per account, beside the messages kept for other accounts (QueueStash.swift).

import Foundation
import UIKit

nonisolated struct HQMacSend: Codable, Hashable, Identifiable, Sendable {
    var id: String
    /// Nil until the Mac made the chat.
    var chat: String?
    /// The conversation that chat held when this was written. The Mac refuses it once that one is gone.
    var session: String?
    /// The new chat it was written in, until the Mac made it. It is made under this name, so never twice.
    var place: String
    var profile: String
    /// The project a new chat was written in.
    var project: String?
    var text: String
    var shown: String
    var attachments: [DraftAttachment] = []
    var written: Date
    /// How the new chat is made when it is a task's or a tile's own.
    var start: HQMacStart?
    /// Why the Mac did not take it. Only Try Again sends it again.
    var refused: String?
    /// The conversation it was written for is gone. It goes nowhere until the person chooses where.
    var gone: Gone?
    /// The Mac has it, but no reply had taken it up yet. It is kept until one does, also across a launch, because the chat
    /// can be started over while this phone is away.
    var onMac: Bool?

    enum Gone: String, Codable, Sendable {
        case deleted, startedOver
        static let changed = "This chat was changed, so your message was not sent."
        /// As the Mac says it when it refuses such a message.
        var words: String {
            self == .deleted ? "This chat was deleted, so your message was not sent." : "This chat was started over, so your message was not sent."
        }
    }

    var main: String { OpenClawTranslation.canonicalSessionKey(agentId: profile) }
    /// Its chat can't be opened any more, so it stands in the Bot's main chat.
    var stray: Bool { gone == .deleted && chat != main }

    var bubble: String { HQMac.bubbleId(id) }
}

@MainActor
final class HQMacOutbox {
    enum State: Equatable { case waiting, sending, old, refused(String) }

    static let shared = HQMacOutbox()
    static let asksAfter: TimeInterval = 3600

    private final class Weak<T: AnyObject> { weak var value: T?; init(_ value: T) { self.value = value } }

    private var accounts: [String: [HQMacSend]] = [:]
    private var sending: Set<String> = []
    /// Told apart from `sending`, because the Mac can say it has a message before it answers.
    private var heard: Set<String> = []
    private var clients: [String: [Weak<OpenClawGatewayClient>]] = [:]
    private var chats: [Weak<LiveChatSession>] = []
    private var retries: [String: Task<Void, Never>] = [:]
    /// The last messages each Mac took, in case it says that the Bot never read one.
    private var taken: [String: [HQMacSend]] = [:]
    /// Never read, but the Mac's answer to the message itself is still on its way.
    private var unread: [String: HQMacSend.Gone] = [:]
    /// Of those never read, the ones whose chat was changed and not started over.
    private var rewound: Set<String> = []
    /// How often the Mac said that the chat was changing just then.
    private var changing: [String: Int] = [:]
    private let base: URL?
    private let clock: () -> Date
    private let retryDelay: Duration

    init(base: URL? = nil, clock: @escaping () -> Date = Date.init, retryDelay: Duration = .seconds(3)) {
        self.base = base
        self.clock = clock
        self.retryDelay = retryDelay
        Task { [weak self] in
            for await _ in NotificationCenter.default.notifications(named: UIApplication.didBecomeActiveNotification).map({ _ in () }) {
                self?.pumpAll()
            }
        }
    }

    // MARK: Connections and chats

    nonisolated static func follow(_ client: OpenClawGatewayClient) {
        Task { @MainActor in shared.connect(client) }
    }

    func connect(_ client: OpenClawGatewayClient) {
        let account = client.account.id
        clients[account] = (clients[account] ?? []).filter { $0.value != nil && $0.value !== client } + [Weak(client)]
        let states = client.connectionStates()
        Task { [weak self] in
            for await state in states where state == .ready { self?.pump(account) }
        }
    }

    func join(_ chat: LiveChatSession) {
        chats.removeAll { $0.value == nil || $0.value === chat }
        chats.append(Weak(chat))
    }

    private func client(_ account: String) -> OpenClawGatewayClient? {
        clients[account]?.last { $0.value?.connectionState == .ready }?.value
    }

    private func chats(_ send: HQMacSend, _ account: String) -> [LiveChatSession] {
        chats.compactMap(\.value).filter {
            $0.account.id == account && (send.chat != nil ? $0.storedSessionId == send.chat || send.stray && $0.storedSessionId == send.main
                                                          : $0.hq.place == send.place)
        }
    }

    // MARK: The messages

    func sends(_ account: String, chat: String?, place: String) -> [HQMacSend] {
        load(account)
        return (accounts[account] ?? []).filter {
            chat != nil && ($0.chat == chat || $0.stray && $0.main == chat) || $0.chat == nil && $0.place == place
        }
    }

    func find(_ id: String, _ account: String) -> HQMacSend? {
        load(account)
        return accounts[account]?.first { $0.id == id }
    }

    func first(_ account: String, where fits: (HQMacSend) -> Bool) -> HQMacSend? {
        load(account)
        return accounts[account]?.first(where: fits)
    }

    func state(_ send: HQMacSend) -> State {
        if let reason = send.refused { return .refused(reason) }
        if sending.contains(send.id) { return .sending }
        return isOld(send) ? .old : .waiting
    }

    private func isOld(_ send: HQMacSend) -> Bool { clock().timeIntervalSince(send.written) > Self.asksAfter }

    func count(_ account: String) -> Int {
        load(account)
        return accounts[account]?.count ?? 0
    }

    func add(_ send: HQMacSend, account: String) {
        load(account)
        accounts[account, default: []].append(send)
        save(account)
        pump(account)
    }

    /// Send, Try Again, or the answer to "Send it now?". The id stays, so a message that did arrive stays one message.
    func again(_ id: String, account: String) {
        change(id, account) { $0.refused = nil; $0.written = clock() }
        pump(account)
    }

    /// The person sends one whose conversation is gone to that chat or to the Bot's main chat, as it is now.
    func sendOn(_ id: String, account: String, toMain: Bool) {
        guard let send = find(id, account), let gone = send.gone, toMain || gone == .startedOver else { return }
        if toMain { for chat in chats(send, account) where chat.storedSessionId != send.main { chat.hqDrop(send.bubble) } }
        change(id, account) {
            if toMain { $0.chat = $0.main }
            $0.session = nil
            $0.gone = nil
            $0.refused = nil
            $0.written = clock()
        }
        if let moved = find(id, account) { for chat in chats(moved, account) { chat.hqAdopt() } }
        pump(account)
    }

    func remove(_ id: String, account: String) {
        guard let send = find(id, account) else { return }
        let open = chats(send, account)
        accounts[account]?.removeAll { $0.id == id }
        save(account)
        for chat in open { chat.hqDrop(send.bubble) }
        AttachmentCenter.existing(account)?.release(send.attachments.map(\.id))
    }

    /// The Mac has it: from its own news, or because it stands in the chat it sent.
    func arrived(_ id: String, account: String) {
        guard let send = find(id, account) else { return }
        guard !sending.contains(id) else { heard.insert(id); return }
        finish(send, Self.kept(send), account)
    }

    // MARK: Taken, but never read

    /// The chat was started over or deleted while these waited there (`sessions.changed`).
    /// `changed`: something before them was edited or answered again, which leaves the rest of the chat as it was.
    func notRead(_ ids: [String], _ gone: HQMacSend.Gone, changed: Bool = false, account: String) {
        load(account)
        for id in ids {
            if sending.contains(id) { unread[id] = gone; if changed { rewound.insert(id) }; continue }
            guard find(id, account) == nil, let at = taken[account]?.firstIndex(where: { $0.id == id }),
                  let send = taken[account]?.remove(at: at) else { continue }
            if changed { rewound.insert(id) }
            putBack(send, gone, account)
        }
    }

    /// An edit, or a reply written again, is through. What was written here meanwhile belongs to the chat as it is now.
    /// `now`: nil when nothing changed; a conversation of nil when nobody knows.
    func chatChanged(_ chat: String, was: String, now: String??, account: String) {
        if case .some(let session) = now {
            for send in accounts[account] ?? [] where send.chat == chat && send.session == was && send.refused == nil {
                change(send.id, account) { $0.session = session }
            }
        }
        pump(account)
    }

    /// A reply took these up, so nobody has to ask about them any more.
    func wereRead(_ ids: Set<String>, account: String) {
        load(account)
        guard let took = taken[account], took.contains(where: { $0.onMac == true && ids.contains($0.id) }) else { return }
        taken[account] = took.map { send in
            var send = send
            if ids.contains(send.id) { send.onMac = nil }
            return send
        }
        save(account)
    }

    private func putBack(_ send: HQMacSend, _ gone: HQMacSend.Gone, _ account: String) {
        var send = send
        send.onMac = nil
        send.gone = gone
        send.refused = rewound.remove(send.id) == nil ? gone.words : HQMacSend.Gone.changed
        accounts[account]?.removeAll { $0.id == send.id }
        accounts[account, default: []].append(send)
        save(account)
        keepFiles(send, account)
        for chat in chats(send, account) { chat.hqLost(send) }
    }

    /// The phone let go of a message's files when the Mac took it. The chat's own copies become them again.
    private func keepFiles(_ send: HQMacSend, _ account: String) {
        guard !send.attachments.isEmpty, let center = AttachmentCenter.existing(account) else { return }
        let context = MediaContext(accountId: account, profile: send.profile, storedSessionId: send.chat)
        let store = MediaLoader.shared.store(for: account)
        func copy() {
            for item in send.attachments {
                let key = context.gatewayKey(OpenClawChatAttachments.cacheKey(item))
                guard let file = center.staging.url(for: item) else { continue }
                if !center.staging.exists(item), let kept = item.kind == .image ? store.cachedOriginal(key) : store.fileURL(key, name: item.name) {
                    try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
                    try? FileManager.default.copyItem(at: kept, to: file)
                }
                if center.staging.exists(item) { center.hqKeep(item) }
            }
        }
        copy()
        Task {   // files just let go of are deleted a second later
            try? await Task.sleep(for: .milliseconds(1500))
            if find(send.id, account) != nil { copy() }
        }
    }

    /// This phone was away when `chat` was started over, with the chat open or not: the Mac says which of its messages
    /// were never read.
    func settle(_ chat: LiveChatSession) {
        guard let now = chat.hq.session else { return }
        let account = chat.account.id
        load(account)
        let ids = (taken[account] ?? []).filter { $0.chat == chat.storedSessionId && $0.session != now }.map(\.id)
        guard !ids.isEmpty, let key = chat.storedSessionId, let client = client(account) else { return }
        Task {
            let params: JSONValue = ["sessionKey": .string(key), "limit": 1, "inputRunIds": .array(ids.map(JSONValue.string))]
            guard let page = try? await client.openClawRequest("chat.history", params: params, timeout: .seconds(20)) else { return }
            let receipts = page["inputReceipts"]?.array ?? []
            wereRead(Set(ids).subtracting(receipts.compactMap { $0["runId"]?.string }), account: account)   // the Mac knows nothing of these
            for receipt in receipts {
                guard let id = receipt["runId"]?.string, ids.contains(id) else { continue }
                if receipt["state"]?.string == "cancelled", let gone = receipt["reason"]?.string.flatMap(HQMacSend.Gone.init) {
                    notRead([id], gone, changed: receipt["change"]?.string == "rewind", account: account)
                } else if receipt["state"]?.string == "consumed" {
                    taken[account]?.removeAll { $0.id == id }
                    save(account)
                }
            }
        }
    }

    /// The pictures of a message whose answer got lost: the chat goes on showing the phone's own copies.
    private static func kept(_ send: HQMacSend) -> AttachedSend {
        var files = AttachedSend()
        for item in send.attachments { files.storedPaths[item.id] = OpenClawChatAttachments.cacheKey(item) }
        return files
    }

    private func change(_ id: String, _ account: String, _ body: (inout HQMacSend) -> Void) {
        load(account)
        guard let at = accounts[account]?.firstIndex(where: { $0.id == id }) else { return }
        body(&accounts[account]![at])
        save(account)
        tell(accounts[account]![at], account)
    }

    private func tell(_ send: HQMacSend, _ account: String) {
        for chat in chats(send, account) { chat.hqLineChanged(send.bubble) }
    }

    // MARK: Sending

    private func pumpAll() { for account in accounts.keys { pump(account) } }

    /// Sends what waits, in each chat one after another in the order it was written.
    func pump(_ account: String) {
        load(account)
        guard client(account) != nil, UIApplication.shared.applicationState != .background else { return }
        var seen: Set<String> = []
        for send in accounts[account] ?? [] {
            let lane = send.chat ?? "new " + send.place
            if sending.contains(send.id) { seen.insert(lane); continue }
            // Written after an edit, so it waits for the chat that the Mac makes of it.
            if chats(send, account).contains(where: { $0.hq.changing != nil && send.refused == nil }) { seen.insert(lane); continue }
            // One that was refused, or that the person is asked about, holds up none of the later ones.
            guard send.refused == nil, !isOld(send), seen.insert(lane).inserted else {
                if send.refused == nil, isOld(send) { tell(send, account) }
                continue
            }
            sending.insert(send.id)
            tell(send, account)
            Task { await self.go(send.id, account) }
        }
    }

    private enum Outcome { case taken(AttachedSend, status: String?), later(Duration?), refused(String), changing(String), gone(HQMacSend.Gone, String, read: Bool) }

    private func go(_ id: String, _ account: String) async {
        let background = AttachmentPipeline.beginBackground()
        defer { AttachmentPipeline.endBackground(background) }
        let outcome = await attempt(id, account)
        sending.remove(id)
        let known = heard.remove(id) != nil
        if case .changing = outcome {} else { changing[id] = nil }
        let lost = unread.removeValue(forKey: id)
        guard let send = find(id, account) else { pump(account); return }   // removed meanwhile
        switch outcome {
        case _ where lost != nil: putBack(send, lost!, account)
        case .taken(let files, let status):
            finish(send, files, account, answered: status == "started", waits: status != "started" && status != "ok")
            if status == "ok" { chats(send, account).forEach { $0.startRefresh(force: true) } }
        case _ where known:
            finish(send, Self.kept(send), account)
        case .later(let wait):
            tell(send, account)
            if client(account) != nil { retry(account, after: wait ?? retryDelay) }
        case .changing(let reason):
            // The chat is being deleted or started over. A moment later the Mac knows which.
            changing[id, default: 0] += 1
            guard changing[id, default: 0] > 3 else {
                tell(send, account)
                return retry(account, after: retryDelay)
            }
            changing[id] = nil
            change(id, account) { $0.refused = reason }
        case .refused(let reason):
            change(id, account) { $0.refused = reason }
        case .gone(let gone, let reason, read: true):
            let open = chats(send, account)
            remove(id, account: account)
            for chat in open { chat.hqWasRead(send, gone, reason) }
        case .gone(let gone, let reason, read: false):
            change(id, account) { $0.refused = reason; $0.gone = gone }
            if let lost = find(id, account) { for chat in chats(lost, account) { chat.hqLost(lost) } }
        }
        if case .later = outcome { return }
        pump(account)
    }

    private func finish(_ send: HQMacSend, _ files: AttachedSend, _ account: String, answered: Bool = false, waits: Bool = true) {
        let open = chats(send, account)
        var took = send
        took.onMac = waits ? true : nil
        accounts[account]?.removeAll { $0.id == send.id }
        taken[account] = Array(((taken[account] ?? []).filter { $0.id != send.id } + [took]).suffix(50))
        save(account)
        if !send.attachments.isEmpty {
            if let chat = open.first, !files.storedPaths.isEmpty {
                chat.finishAttachmentSend(files, attachments: send.attachments, localId: send.bubble)
            } else {
                AttachmentCenter.existing(account)?.release(send.attachments.map(\.id))
            }
        }
        for chat in open { chat.hqAccepted(send.bubble, answered: answered) }
    }

    private func retry(_ account: String, after wait: Duration) {
        guard retries[account] == nil else { return }
        retries[account] = Task { [weak self] in
            try? await Task.sleep(for: wait)
            self?.retries[account] = nil
            self?.pump(account)
        }
    }

    private func attempt(_ id: String, _ account: String) async -> Outcome {
        guard let client = client(account), let send = find(id, account) else { return .later(nil) }
        let chat: String
        if let known = send.chat { chat = known } else {
            switch await makeChat(for: send, account, client) {
            case .success(let made): chat = made
            case .failure(let error): return Self.outcome(error)
            }
            for other in accounts[account] ?? [] where other.chat == nil && other.place == send.place {
                change(other.id, account) { $0.chat = chat; $0.session = client.hqSession(chat) }
            }
        }
        var files = AttachedSend()
        if !send.attachments.isEmpty {
            switch await encode(send, account, client) {
            case .ready(let ready): files = ready
            case .refused(let reason): return .refused(reason)
            case .stopped: return .later(nil)
            }
        }
        var params: [String: JSONValue] = ["sessionKey": .string(chat), "message": .string(send.text), "idempotencyKey": .string(id),
                                           "agentId": .string(send.profile)]
        if let session = find(id, account)?.session { params["expectedSessionId"] = .string(session) }
        if !files.submitAttachments.isEmpty { params["attachments"] = .array(files.submitAttachments) }
        do {
            let answer = try await client.openClawRequest("chat.send", params: .object(params),
                                                          timeout: .seconds(files.submitAttachments.isEmpty ? 20 : 120))
            return .taken(files, status: answer["status"]?.string)
        } catch {
            return Self.outcome(error)
        }
    }

    /// What an error says about the message. Only a clear no from the Mac ends it; everything else is tried again.
    private static func outcome(_ error: any Error) -> Outcome {
        guard let error = error as? RPCError else { return .later(nil) }
        if error.isNotConnected || error.isTimeout || error.isConnectionLost { return .later(nil) }
        if error.openClaw?.retryable == true {
            return .later(.milliseconds(min(60_000, max(1000, error.openClaw?.retryAfterMs ?? 5000))))
        }
        switch error.openClaw?.code {
        case "CHAT_GONE": return .gone(error.data?["reason"]?.string.flatMap(HQMacSend.Gone.init) ?? .deleted,
                                         error.data?["change"]?.string == "rewind" && error.data?["read"]?.bool != true ? HQMacSend.Gone.changed : error.message,
                                         read: error.data?["read"]?.bool == true)
        case "CONFLICT": return .changing(error.message)
        default: return .refused(HQMacOlder.words(for: error) ?? error.message)
        }
    }

    private func makeChat(for send: HQMacSend, _ account: String, _ client: OpenClawGatewayClient) async -> Result<String, any Error> {
        if let open = chats(send, account).first {
            if let id = await open.ensureStoredId() {
                if client.desk.projects.takeOutside(id) { open.hqKeptOutside() }
                return .success(id)
            }
            return .failure(open.createRefusal ?? RPCError.notSent(.connectionChanged))
        }
        do {
            var params: [String: JSONValue] = ["profile": .string(send.profile), "idempotency_key": .string(send.place)]
            for (name, value) in send.start?.params ?? [:] { params[name] = value }
            if let project = send.project { params["cwd"] = .string(HQMacProjects.folder(project)) }
            let made = try await SessionCreate.callWithoutFolder(client, params,
                                                                 timeout: .seconds(20))
            guard let id = made["stored_session_id"]?.nonEmptyString ?? made["session_id"]?.nonEmptyString else {
                return .failure(RPCError.notSent(.connectionChanged))
            }
            if let task = send.start?.task { HQMacStart.made?(client.account, task, send.profile, id) }
            return .success(id)
        } catch { return .failure(error) }
    }

    private func encode(_ send: HQMacSend, _ account: String, _ client: OpenClawGatewayClient) async -> AttachOutcome {
        let center = AttachmentCenter.center(for: client.account, client: client)
        let policy = client.openClawHandshake
        var remaining = OpenClawChatAttachments.budget(policy)
        var files = AttachedSend()
        files.viaAuthority = true
        for attachment in send.attachments {
            let item = center.items[attachment.id] ?? attachment
            guard let url = center.staging.url(for: item), let lease = center.staging.lease(item.id) else {
                return .refused(String(format: hqText("HQ could not read “%@”. Attach it again."), item.name))
            }
            defer { lease.end() }
            do {
                let wire = try await OpenClawChatAttachments.encode(item, at: url, policy: policy, remaining: remaining)
                guard lease.canPublish else { return .stopped }
                remaining -= wire["sizeBytes"]?.int ?? 0
                files.submitAttachments.append(wire)
                let key = OpenClawChatAttachments.cacheKey(item)
                files.storedPaths[item.id] = key
                if item.kind == .image { files.photos.append((item.id, key)) }
            } catch { return .refused(error.localizedDescription) }
        }
        return .ready(files)
    }

    // MARK: Disk

    nonisolated static func file(accountId: String, base: URL? = nil) -> URL {
        let beside = QueueStash.file(accountId: accountId, base: base)
        return beside.deletingPathExtension().appendingPathExtension("mac.json")
    }

    /// What the Mac does not have yet.
    nonisolated static func stored(accountId: String, base: URL? = nil) -> [HQMacSend] {
        saved(accountId: accountId, base: base).filter { $0.onMac != true }
    }

    nonisolated private static func saved(accountId: String, base: URL?) -> [HQMacSend] {
        guard let data = try? Data(contentsOf: file(accountId: accountId, base: base)) else { return [] }
        return (try? JSONDecoder().decode([HQMacSend].self, from: data)) ?? []
    }

    private func load(_ account: String) {
        guard accounts[account] == nil else { return }
        let saved = Self.saved(accountId: account, base: base)
        accounts[account] = saved.filter { $0.onMac != true }
        taken[account] = saved.filter { $0.onMac == true }
    }

    private func save(_ account: String) {
        let file = Self.file(accountId: account, base: base)
        let sends = (taken[account] ?? []).filter { $0.onMac == true } + (accounts[account] ?? [])
        guard !sends.isEmpty else { try? FileManager.default.removeItem(at: file); return }
        var folder = file.deletingLastPathComponent()
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true,
                                                 attributes: [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication])
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? folder.setResourceValues(values)
        do {
            try JSONEncoder().encode(sends).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        } catch { AppLog.swallowed("send", "messages for a Mac: file write", error) }
    }

    /// The account left this phone, and what was still to be sent with it.
    func purge(accountId: String) {
        HQMacWork.forget(accountId)
        accounts[accountId] = []
        taken[accountId] = nil
        save(accountId)
        clients[accountId] = nil
        retries.removeValue(forKey: accountId)?.cancel()
    }

    #if DEBUG
    /// As after a launch: only the file is left.
    func forgetForTests(_ account: String) {
        accounts[account] = nil
        taken[account] = nil
    }
    #endif
}
