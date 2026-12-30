import UIKit

/// Shared bounded logo cache with in-flight singleflight coalescing, negative-cache TTL for 404/failures,
/// disk-backed `URLCache`, explicit `totalCostLimit`, and `MemoryTrim` integration.
@MainActor final class LogoStoreCore {
    private let cache = NSCache<NSString, UIImage>()
    private let session: URLSession
    private var inFlight: [String: Task<UIImage?, Never>] = [:]
    private var negativeCache: [String: Date] = [:]
    private let negativeTTL: TimeInterval
    private let maxBytes: Int

    init(name: String, countLimit: Int = 64, totalCostLimit: Int = 4 << 20, negativeTTL: TimeInterval = 300, maxBytes: Int = 256 * 1024) {
        self.negativeTTL = negativeTTL
        self.maxBytes = maxBytes
        cache.countLimit = countLimit
        cache.totalCostLimit = totalCostLimit

        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 15
        config.httpCookieStorage = nil
        config.httpShouldSetCookies = false
        config.urlCache = URLCache(memoryCapacity: 2 << 20, diskCapacity: 8 << 20, diskPath: "hq-logos-\(name)")
        config.requestCachePolicy = .returnCacheDataElseLoad
        session = URLSession(configuration: config)

        Self.registerMemoryTrim(name: name, store: self)
    }

    private nonisolated static func registerMemoryTrim(name: String, store: LogoStoreCore) {
        MemoryTrim.register("logos.\(name)") { [weak store] reason in
            Task { @MainActor [weak store] in
                store?.cache.removeAllObjects()
                if reason == .pressure {
                    store?.negativeCache.removeAll()
                }
            }
            return 0
        }
    }

    private static func imageCost(_ image: UIImage) -> Int {
        if let cg = image.cgImage {
            return max(1, cg.bytesPerRow * cg.height)
        }
        let w = Int(image.size.width * image.scale)
        let h = Int(image.size.height * image.scale)
        return max(1, w * h * 4)
    }

    func cached(for key: String) -> UIImage? {
        cache.object(forKey: key as NSString)
    }

    func load(key: String, url: URL?, allowSVG: Bool) async -> UIImage? {
        if let hit = cache.object(forKey: key as NSString) { return hit }
        let now = Date()
        if let failedAt = negativeCache[key] {
            if now.timeIntervalSince(failedAt) < negativeTTL { return nil }
            negativeCache[key] = nil
        }
        if let existing = inFlight[key] {
            return await existing.value
        }
        guard let url else {
            negativeCache[key] = now
            return nil
        }
        let session = self.session
        let maxBytes = self.maxBytes
        let task = Task<UIImage?, Never> {
            let decoded = await Self.fetchAndDecode(url: url, session: session, maxBytes: maxBytes, allowSVG: allowSVG)
            return decoded
        }
        inFlight[key] = task
        let result = await task.value
        if inFlight[key] == task { inFlight[key] = nil }
        if let result {
            negativeCache[key] = nil
            cache.setObject(result, forKey: key as NSString, cost: Self.imageCost(result))
        } else {
            negativeCache[key] = Date()
        }
        return result
    }

    func clearCache() {
        cache.removeAllObjects()
        negativeCache.removeAll()
        for task in inFlight.values { task.cancel() }
        inFlight.removeAll()
    }

    @concurrent
    private static func fetchAndDecode(url: URL, session: URLSession, maxBytes: Int, allowSVG: Bool) async -> UIImage? {
        var req = URLRequest(url: url, cachePolicy: .returnCacheDataElseLoad, timeoutInterval: 15)
        req.httpShouldHandleCookies = false
        guard let (data, response) = try? await session.data(for: req),
              let http = response as? HTTPURLResponse, http.statusCode == 200,
              data.count <= maxBytes else {
            return nil
        }
        let contentType = (http.value(forHTTPHeaderField: "Content-Type") ?? "").lowercased()
        if !contentType.isEmpty,
           !contentType.hasPrefix("image/"),
           !contentType.contains("svg"),
           !contentType.hasPrefix("application/octet-stream"),
           !contentType.hasPrefix("binary/octet-stream") {
            return nil
        }
        if allowSVG {
            return await SVGLogo.decode(data)
        }
        return UIImage(data: data)
    }
}
