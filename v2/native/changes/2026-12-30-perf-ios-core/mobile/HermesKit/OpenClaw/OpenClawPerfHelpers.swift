// Off-main OpenClaw workspace decoding, streaming event filtering, and fast-path redaction helpers.
import Foundation

nonisolated struct OpenClawWorkspaceDecoded: Sendable {
    var defaultAgentId: String
    var mainKey: String
    var agents: [OpenClawAgentSummary]
    var roots: [OpenClawSessionRow]
    var childrenByParent: [String: [OpenClawSessionRow]]
    var customGroups: [OpenClawCustomGroup]?
}

nonisolated enum OpenClawPerfHelpers {
    /// Common non-sensitive streaming delta keys checked in O(1) without lowercasing/filtering allocations.
    private static let fastSafeKeys: Set<String> = [
        "sessionKey", "runId", "state", "seq", "text", "delta", "deltaText", "replace",
        "role", "content", "type", "stream", "data", "phase", "ts", "id", "message",
        "timestamp", "name", "toolCallId", "toolName", "durationMs", "summary",
        "status", "index", "stopReason", "usage", "inputTokens", "outputTokens",
        "totalTokens", "maxTokens", "tokenCount",
    ]

    /// Fast read-only check: returns `false` when `value` has zero sensitive keys and zero query-string token patterns.
    static func needsRedaction(_ value: JSONValue) -> Bool {
        switch value {
        case .object(let dict):
            for (key, child) in dict {
                if !fastSafeKeys.contains(key), OpenClawSafetyPolicy.isSensitiveKey(key) {
                    return true
                }
                if needsRedaction(child) {
                    return true
                }
            }
            return false
        case .array(let arr):
            for item in arr where needsRedaction(item) {
                return true
            }
            return false
        case .string(let text):
            return text.contains("=") && (text.contains("?") || text.contains("&") || text.contains("#"))
        default:
            return false
        }
    }

    /// Returns `value` with zero allocations when no sensitive keys or query-token patterns exist; otherwise delegates to full redaction.
    static func redactFast(_ value: JSONValue) -> JSONValue {
        guard needsRedaction(value) else { return value }
        return OpenClawSafetyPolicy.redact(value)
    }

    /// Streaming text/thinking deltas should not trigger workspace sidebar 3-RPC refreshes.
    static func isStreamingDeltaEvent(_ event: GatewayEvent) -> Bool {
        if event.type == "chat" {
            let state = event.payload["state"]?.string?.lowercased()
            return state == "delta" || state == "status"
        }
        if event.type == "agent" {
            let stream = event.payload["stream"]?.string?.lowercased()
            return stream == "assistant" || stream == "thinking" || stream == "reasoning" || stream == "delta"
        }
        return false
    }

    /// Decodes OpenClaw workspace agents, sessions, tree, and custom groups off `@MainActor`.
    @concurrent
    static func decodeWorkspace(
        agentsPayload: JSONValue,
        sessionsPayload: JSONValue,
        groupsPayload: JSONValue?
    ) async -> OpenClawWorkspaceDecoded {
        let defaultId = RosterText.trimmed(agentsPayload["defaultId"]) ?? "main"
        let mainSuffix = RosterText.trimmed(agentsPayload["mainKey"]) ?? "main"
        let parsedSessions = OpenClawWorkspaceParser.parseSessions(
            from: sessionsPayload,
            defaultAgentId: defaultId,
            mainKey: mainSuffix
        )
        let parsedAgents = OpenClawWorkspaceParser.parseAgents(from: agentsPayload, sessions: parsedSessions)
        let tree = OpenClawWorkspaceParser.buildTree(rows: parsedSessions)
        let groups = groupsPayload.map { OpenClawWorkspaceParser.parseCustomGroups(from: $0) }
        return OpenClawWorkspaceDecoded(
            defaultAgentId: parsedAgents.defaultAgentId,
            mainKey: parsedAgents.mainKey,
            agents: parsedAgents.agents,
            roots: tree.roots,
            childrenByParent: tree.childrenByParent,
            customGroups: groups
        )
    }

    /// Decodes inbound WebSocket frames off the `OpenClawConnection` actor.
    @concurrent
    static func decodeWebSocketMessage(_ message: URLSessionWebSocketTask.Message) async -> OpenClawInboundFrame {
        switch message {
        case .string(let text): return OpenClawFrame.decode(text)
        case .data(let data): return OpenClawFrame.decode(data)
        @unknown default: return .unknown
        }
    }
}
