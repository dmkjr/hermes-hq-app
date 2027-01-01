import Foundation

/// Presentation only. A code never supplies credentials or routes outside the usual signed, pinned connection.
nonisolated enum HQDedicated: String, Sendable {
    case linux, darwin

    var connected: String {
        switch self {
        case .linux: hqText("Connected to HQ on Linux over Tailscale.")
        case .darwin: hqText("Connected to HQ on a dedicated Mac over Tailscale.")
        }
    }

    static func from(_ info: JSONValue) -> Self? {
        info["dedicated"]?.string.flatMap { Self(rawValue: $0) }
    }
}
