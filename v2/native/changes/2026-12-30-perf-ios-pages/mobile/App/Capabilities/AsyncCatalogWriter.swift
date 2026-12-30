import Foundation

/// Serial utility-QoS writer for large JSON catalog caches (`SkillCatalogStore`, `PluginCatalogStore`)
/// so encoding and atomic disk writes never run on the MainActor.
nonisolated enum AsyncCatalogWriter {
    private static let queue = DispatchQueue(label: "ai.hermes.hqnative.catalog-writer", qos: .utility)

    static func write<T: Encodable & Sendable>(_ value: T, to file: URL) {
        queue.async {
            guard let data = try? JSONEncoder().encode(value) else { return }
            try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? data.write(to: file, options: .atomic)
        }
    }

    static func writeData(_ data: Data, to file: URL) {
        queue.async {
            try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
            try? data.write(to: file, options: .atomic)
        }
    }

    /// Waits for pending writes (tests).
    static func settle() {
        queue.sync {}
    }
}
