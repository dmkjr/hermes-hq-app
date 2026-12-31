// A Mac's own calls and events, for accounts of HQ's Bots only.

import Foundation

extension OpenClawGatewayClient {
    /// The rows a chat may need to tell: a request opened or closed. It names no choices, so nothing can answer from it.
    nonisolated static let approvalsChanged = "hq.approvals"

    nonisolated func hqOpened(_ envelope: JSONValue, epoch: Int) {
        let row = envelope["approval"] ?? envelope
        guard let approval = HQMacApproval(row, epoch: epoch, macAhead: hqClockAhead) else {
            if let id = row["id"]?.nonEmptyString { hqClosed(id) }
            return
        }
        desk.open(approval)
        hqTell(approval.session)
    }

    nonisolated func hqClosed(_ id: String) {
        if let was = desk.close(id) { hqTell(was.session) }
    }

    nonisolated func hqKeep(_ listed: Set<String>, of known: Set<String>) {
        for session in Set(desk.keep(listed, of: known).map(\.session)) { hqTell(session) }
    }

    private nonisolated func hqTell(_ session: String) {
        let open = desk.approvals(session: session)
        hqYield(Self.approvalsChanged, session: session,
                payload: ["open": .number(Double(open.count)), "title": .string(open.first?.title ?? "")])
    }

    /// `agent` events only a Mac sends. False: an ordinary one.
    nonisolated func hqAgentEvent(_ stream: String, data: JSONValue, session: String) -> Bool {
        switch stream {
        case "user":
            guard let message = data["message"], let event = HQMac.sentEvent(message, session: session) else { return true }
            if let id = event["id"]?.string { hqExpect(id) }
            hqYield("hq.sent", session: session, payload: event)
        case "steer":
            let runs = Set((data["runs"]?.array ?? []).compactMap(\.nonEmptyString)), account = account.id
            Task { @MainActor in HQMacOutbox.shared.wereRead(runs, account: account) }
            if data["start"]?.bool != true, let missed = hqDivide(session: session) {
                hqYield("message.delta", session: session, payload: ["text": .string(missed), "openclaw_replace": true])
            }
            hqYield("hq.taken", session: session, payload: ["runs": data["runs"] ?? [], "start": data["start"] ?? false])
        default:
            return false
        }
        return true
    }

    /// Answers one request, once. Allowing takes a proof that only a passed Face ID or passcode check can make.
    nonisolated func hqAnswer(_ approval: HQMacApproval, _ answer: HQMacAnswer, proof: HQMacProof?) async -> HQMacAnswered {
        guard account.isHQ, let revision = approval.revision, approval.offers(answer) else {
            return .failed(hqText("This request cannot be answered here. Use your Mac."))
        }
        guard !answer.allows || proof?.covers(approval) == true else {
            return .failed(hqText("Confirm that it is you before you allow this."))
        }
        let params: JSONValue = ["id": .string(approval.id), "revision": .string(revision), "decision": .string(answer.rawValue)]
        do {
            let receipt = try await hqResolve(params, epoch: approval.epoch) { [desk] in
                // What was read is what is answered, still open, and the check is not old.
                desk.approval(approval.id) == approval && approval.isOpen()
                    && (!answer.allows || proof?.covers(approval) == true)
            }
            guard receipt["ok"]?.bool == true, receipt["applied"]?.bool == true, receipt["id"]?.string == approval.id,
                  receipt["decision"]?.string == answer.rawValue else { return await hqBecame(approval, answer) }
            hqClosed(approval.id)
            return .done
        } catch let error as RPCError {
            if error.isNotConnected {
                return .failed(hqText("Your answer was not sent. Read the request again, then answer it."))
            }
            switch error.openClaw?.code {
            case "ALREADY_ANSWERED":
                guard let closed = HQMacClosed(error.data, id: approval.id) else { return await hqBecame(approval, answer) }
                hqClosed(approval.id)
                return .closed(closed)
            case "EXPIRED", "NOT_FOUND":
                return await hqBecame(approval, answer, refused: true)
            case "CONFLICT":
                await hqReadApprovals()
                return .failed(hqText("This request changed. Read it again, then answer it."))
            case .some:
                return .failed(hqText(error.message))
            case nil:
                return await hqBecame(approval, answer)
            }
        } catch {
            return await hqBecame(approval, answer)
        }
    }

    /// The answer to an answer got lost. The Mac says what became of the request; HQ never answers a second time.
    private nonisolated func hqBecame(_ approval: HQMacApproval, _ answer: HQMacAnswer, refused: Bool = false) async -> HQMacAnswered {
        let unsure = HQMacAnswered.failed(hqText(refused ? "This request is closed."
            : "HQ could not check whether your answer arrived. Look on your Mac."))
        // Most often the connection went with the answer: it is asked for when the Mac is back.
        for _ in 0..<60 where connectionState != .ready { try? await Task.sleep(for: .milliseconds(250)) }
        guard let status = try? await openClawRequest("hq.approval.status", params: ["id": .string(approval.id)],
                                                      timeout: .seconds(15)) else { return unsure }
        switch status["state"]?.string {
        case "closed":
            guard let closed = HQMacClosed(status, id: approval.id) else { return unsure }
            hqClosed(approval.id)
            return closed.reason == "answered" && closed.answer == answer ? .done : .closed(closed)
        case "open":
            await hqReadApprovals()
            return .failed(hqText("Your answer did not arrive. Answer again."))
        default:
            hqClosed(approval.id)
            return unsure
        }
    }
}
