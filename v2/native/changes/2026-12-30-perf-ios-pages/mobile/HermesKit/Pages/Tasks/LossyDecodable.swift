import Foundation

/// Single-pass lossy array decoder that skips malformed elements without double-encoding
/// via `JSONValue` -> `JSONEncoder` -> `JSONDecoder`.
nonisolated struct LossyDecodableArray<Element: Decodable & Sendable>: Decodable, Sendable {
    var elements: [Element]

    private struct Skip: Decodable {}

    init(from decoder: any Decoder) throws {
        var container = try decoder.unkeyedContainer()
        var out: [Element] = []
        if let count = container.count {
            out.reserveCapacity(count)
        }
        while !container.isAtEnd {
            if let value = try? container.decode(Element.self) {
                out.append(value)
            } else {
                _ = try? container.decode(Skip.self)
            }
        }
        elements = out
    }
}

extension KeyedDecodingContainer {
    /// Decodes an optional array in a single pass, discarding only malformed items.
    nonisolated func decodeLossyArrayIfPresent<T: Decodable & Sendable>(_ type: T.Type, forKey key: Key) -> [T]? {
        (try? decodeIfPresent(LossyDecodableArray<T>.self, forKey: key))?.elements
    }

    /// Decodes an array in a single pass, discarding only malformed items (empty if key missing or invalid).
    nonisolated func decodeLossyArray<T: Decodable & Sendable>(_ type: T.Type, forKey key: Key) -> [T] {
        (try? decodeIfPresent(LossyDecodableArray<T>.self, forKey: key))?.elements ?? []
    }
}
