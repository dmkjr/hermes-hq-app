// Off-@MainActor (@concurrent) codecs, image resize/decode, temp file write, and pretty JSON formatting (I-26 / OC-9).
// Note: Swift 6 SE-0461 (SWIFT_DEFAULT_ACTOR_ISOLATION=MainActor + SWIFT_APPROACHABLE_CONCURRENCY=YES) requires
// explicit `@concurrent` so these helpers actually execute off the main thread.

import Foundation
import ImageIO
import UIKit

enum OpenClawOffMainCodec {
    @concurrent
    static func encodeBase64(_ data: Data) async -> String {
        data.base64EncodedString()
    }

    @concurrent
    static func decodeBase64(_ base64: String) async -> Data? {
        Data(base64Encoded: base64, options: .ignoreUnknownCharacters)
    }

    @concurrent
    static func decodeImage(fromData data: Data) async -> UIImage? {
        UIImage(data: data)
    }

    @concurrent
    static func decodeDataURLImage(_ dataURL: String) async -> UIImage? {
        guard let comma = dataURL.firstIndex(of: ",") else { return nil }
        let b64 = String(dataURL[dataURL.index(after: comma)...])
        guard let data = Data(base64Encoded: b64, options: .ignoreUnknownCharacters) else { return nil }
        return UIImage(data: data)
    }

    @concurrent
    static func encodePNG(_ image: UIImage) async -> Data? {
        image.pngData()
    }

    /// Downscales an image to `maxSide` via ImageIO and encodes JPEG + base64 completely off `@MainActor`.
    @concurrent
    static func prepareAvatarUpload(
        imageData: Data,
        maxSide: CGFloat = 512,
        quality: CGFloat = 0.78
    ) async -> (image: UIImage, base64: String)? {
        let resized: UIImage
        if let source = CGImageSourceCreateWithData(imageData as CFData, nil) {
            let options: [CFString: Any] = [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceShouldCacheImmediately: true,
                kCGImageSourceThumbnailMaxPixelSize: Int(maxSide),
            ]
            if let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) {
                resized = UIImage(cgImage: cgImage)
            } else if let fallback = UIImage(data: imageData) {
                resized = Self.fallbackResize(fallback, maxSide: maxSide)
            } else {
                return nil
            }
        } else if let fallback = UIImage(data: imageData) {
            resized = Self.fallbackResize(fallback, maxSide: maxSide)
        } else {
            return nil
        }
        guard let jpeg = resized.jpegData(compressionQuality: quality) else { return nil }
        return (resized, jpeg.base64EncodedString())
    }

    private nonisolated static func fallbackResize(_ rawImg: UIImage, maxSide: CGFloat) -> UIImage {
        let scale = min(1.0, maxSide / max(1, max(rawImg.size.width, rawImg.size.height)))
        let targetSize = CGSize(width: max(1, rawImg.size.width * scale), height: max(1, rawImg.size.height * scale))
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        let renderer = UIGraphicsImageRenderer(size: targetSize, format: fmt)
        return renderer.image { _ in rawImg.draw(in: CGRect(origin: .zero, size: targetSize)) }
    }

    @concurrent
    static func writeTempFile(data: Data, filename: String) async -> URL? {
        let safe = filename.replacingOccurrences(of: "/", with: "_")
        let url = FileManager.default.temporaryDirectory.appendingPathComponent(safe.isEmpty ? "export.bin" : safe)
        do {
            try data.write(to: url, options: .atomic)
            return url
        } catch {
            return nil
        }
    }

    @concurrent
    static func prettyJSON(_ value: JSONValue, redact: Bool = false, compactKeyColon: Bool = false) async -> String {
        let target = redact ? OpenClawSafetyPolicy.redact(value) : value
        guard let data = try? target.encoded(),
              let obj = try? JSONSerialization.jsonObject(with: data),
              let pretty = try? JSONSerialization.data(
                  withJSONObject: obj,
                  options: compactKeyColon ? [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes] : [.prettyPrinted, .sortedKeys]
              ) else {
            return "{}"
        }
        let raw = String(decoding: pretty, as: UTF8.self)
        guard compactKeyColon else { return raw }
        return raw
            .split(separator: "\n", omittingEmptySubsequences: false)
            .map { line -> String in
                let start = line.firstIndex(where: { $0 != " " }) ?? line.endIndex
                guard start < line.endIndex, line[start] == "\"", let sep = line.range(of: "\" : ") else { return String(line) }
                return String(line[..<sep.lowerBound]) + "\": " + String(line[sep.upperBound...])
            }
            .joined(separator: "\n")
    }
}
