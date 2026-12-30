import SwiftUI
#if !targetEnvironment(macCatalyst)
import Synchronization

/// Shared single-parse cache for `composioDirectory.json` so `ComposioFilters` and `ConnectAppsList`
/// never decode the bundled directory twice or repeatedly block the MainActor.
nonisolated enum ComposioDirectoryCache {
    struct Snapshot: Sendable {
        let index: [String: String]
        let slugs: [String: String]
        let directory: [ComposioToolkit]
    }

    private static let cached = Mutex<Snapshot?>(nil)
    private static let warmTask = Mutex<Task<Snapshot, Never>?>(nil)

    /// Returns the already-parsed snapshot if warmed, otherwise parses once and caches it.
    static func snapshot() -> Snapshot {
        if let hit = cached.withLock({ $0 }) { return hit }
        let built = loadFromBundle()
        cached.withLock { if $0 == nil { $0 = built } }
        return cached.withLock { $0 } ?? built
    }

    /// Warms `composioDirectory.json` off the MainActor with singleflight coalescing.
    static func warm() async -> Snapshot {
        if let hit = cached.withLock({ $0 }) { return hit }
        let task: Task<Snapshot, Never> = warmTask.withLock { existing in
            if let existing { return existing }
            let created = Task.detached(priority: .utility) {
                let built = loadFromBundle()
                cached.withLock { if $0 == nil { $0 = built } }
                warmTask.withLock { $0 = nil }
                return cached.withLock { $0 } ?? built
            }
            existing = created
            return created
        }
        return await task.value
    }

    private static func loadFromBundle() -> Snapshot {
        let featured = ComposioCatalog.featured
        guard let url = Bundle.main.url(forResource: "composioDirectory", withExtension: "json"),
              let data = try? Data(contentsOf: url),
              let names = try? JSONDecoder().decode([String: String].self, from: data) else {
            return Snapshot(index: [:], slugs: [:], directory: featured)
        }
        let known = Set(featured.map(\.slug))
        let extra = names.compactMap { slug, name -> ComposioToolkit? in
            guard !known.contains(slug) else { return nil }
            return ComposioToolkit(slug: slug, name: name, logo: "", description: "", noAuth: false, account: nil)
        }.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
        return Snapshot(index: names, slugs: AppDirectory.slugs(names), directory: featured + extra)
    }
}
#endif

nonisolated struct ComposioFilters: Hashable, Sendable {
    enum Order: String, CaseIterable, Sendable {
        case standard = "Popular", ascending = "Name A–Z", descending = "Name Z–A"
    }
    enum Scope: String, CaseIterable, Sendable {
        case all = "All apps", connected = "Connected", unconnected = "Not connected", noAuth = "No sign-in"
    }

    var order = Order.standard
    var scope = Scope.all
    var letter = ""
    static let initials = Array("ABCDEFGHIJKLMNOPQRSTUVWXYZ#").map(String.init)

    // Popular and Connected preserve server order. Local filters and name
    // sorting require the complete catalog to identify the first match.
    var needsAllPages: Bool {
        order != .standard || !letter.isEmpty || scope == .unconnected || scope == .noAuth
    }

    private func initial(_ name: String) -> String {
        let first = name.prefix(1).folding(options: .diacriticInsensitive, locale: .current).uppercased()
        return Self.initials.contains(first) ? first : "#"
    }

    func apply(to apps: [ComposioToolkit]) -> [ComposioToolkit] {
        let matches = apps.filter { app in
            guard letter.isEmpty || initial(app.name) == letter else { return false }
            switch scope {
            case .all: return true
            case .connected: return app.connected
            case .unconnected: return !app.connected
            case .noAuth: return app.noAuth
            }
        }
        guard order != .standard else { return matches }
        return matches.sorted { left, right in
            let comparison = left.name.localizedStandardCompare(right.name)
            if comparison == .orderedSame { return left.slug < right.slug }
            return comparison == (order == .ascending ? .orderedAscending : .orderedDescending)
        }
    }

    @concurrent
    static func applyAsync(_ filters: ComposioFilters, to apps: [ComposioToolkit]) async -> [ComposioToolkit] {
        filters.apply(to: apps)
    }

    #if !targetEnvironment(macCatalyst)
    // This bundled index only suggests names. Project data comes from the verified session.
    private static var directory: [ComposioToolkit] { ComposioDirectoryCache.snapshot().directory }

    func suggestions(for query: String) -> [ComposioToolkit] {
        let text = query.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.isEmpty && self == Self() { return ComposioCatalog.featured }
        let matches = Self.directory.filter {
            text.isEmpty || $0.name.localizedStandardContains(text) || $0.slug.localizedStandardContains(text)
                || $0.description.localizedStandardContains(text)
        }
        return apply(to: matches)
    }
    #endif
}

struct ComposioFilterBar: View {
    @Binding var filters: ComposioFilters
    var linked: Bool

    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: dp(16)) {
                if linked { scope }
                initial
                order
            }.fixedSize(horizontal: true, vertical: false)
            Menu {
                if linked { scope }
                initial
                order
                Button("Reset filters") { filters = ComposioFilters() }
            } label: {
                Label("Filter and Sort", systemImage: "line.3.horizontal.decrease.circle")
                    .frame(minHeight: 44)
            }
        }
        .font(Font.hq(.subheadline, weight: .medium))
        .foregroundStyle(Color.hqTint)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, dp(20))
    }

    private var scope: some View {
        Menu {
            Picker("Filter apps", selection: $filters.scope) {
                ForEach(ComposioFilters.Scope.allCases, id: \.self) { Text($0.rawValue) }
            }
        } label: { caption(filters.scope.rawValue) }
        .accessibilityIdentifier("connect-apps.filter")
    }

    private var initial: some View {
        Menu {
            Picker("First letter", selection: $filters.letter) {
                Text("Any letter").tag("")
                ForEach(ComposioFilters.initials, id: \.self) { Text($0) }
            }
        } label: { caption(filters.letter.isEmpty ? "Any letter" : filters.letter) }
        .accessibilityIdentifier("connect-apps.initial")
    }

    private var order: some View {
        Menu {
            Picker("Sort apps", selection: $filters.order) {
                ForEach(ComposioFilters.Order.allCases, id: \.self) { Text($0.rawValue) }
            }
            if filters != ComposioFilters() {
                Button("Reset filters") { filters = ComposioFilters() }
            }
        } label: { caption(filters.order == .standard ? "Sort" : filters.order.rawValue) }
        .accessibilityIdentifier("connect-apps.sort")
    }

    private func caption(_ title: String) -> some View {
        HStack(spacing: dp(4)) {
            Text(title)
            Image(systemName: "chevron.down").imageScale(.small).accessibilityHidden(true)
        }.frame(minHeight: 44).contentShape(Rectangle())
    }
}

/// The project search and All Apps have independent state. A change of order or initial
/// reuses the same pages. An obsolete search cannot contribute rows to a newer one.
@MainActor @Observable
final class ComposioPages {
    /// Hard cap on automatic full-catalog page walks so large Composio catalogs never trigger a 50-page waterfall.
    static let maxPages = 20
    /// Publish accumulated pages to `@Observable items` in batches instead of triggering SwiftUI re-sorts per page.
    private static let publishBatchSize = 5

    struct Request: Equatable {
        let session: String
        let search: String
        let connected: Bool
        let revision: Int
    }

    private(set) var request: Request?
    private(set) var items: [ComposioToolkit] = []
    private(set) var error: String?
    private(set) var complete = false
    private var cursor = ""
    private var visited = Set<String>()
    private var seen = Set<String>()
    private var fetchedPageCount = 0

    private(set) var loading = false
    private var generation = 0
    private var requestedMore = false

    func more() {
        guard !loading, !complete else { return }
        requestedMore = true
    }

    // Catalyst also uses this model. Its existing list doesn't have a
    // pagination control, so it still follows the catalog up to `maxPages`.
    func load(_ target: Request?, client: ComposioClient, all: Bool = true) async {
        guard !Task.isCancelled else { return }
        generation += 1
        let ticket = generation
        loading = false
        let changed = request != target
        if changed {
            request = target
            items = []
            cursor = ""
            visited = []
            seen = []
            fetchedPageCount = 0
            complete = false
            requestedMore = false
            error = nil
        }
        guard let target, !complete, all || cursor.isEmpty || requestedMore else { return }
        if error != nil && !requestedMore && !all { return }
        loading = true
        var pending: [ComposioToolkit] = []
        var pagesSincePublish = 0
        func flushPending() {
            guard !pending.isEmpty else { return }
            items.append(contentsOf: pending)
            pending.removeAll(keepingCapacity: true)
            pagesSincePublish = 0
        }
        defer {
            if ticket == generation {
                flushPending()
                loading = false
            }
        }
        error = nil
        if cursor.isEmpty && !target.search.isEmpty {
            do { try await Task.sleep(for: .milliseconds(250)) } catch { return }
        }
        while !Task.isCancelled && ticket == generation {
            if all && fetchedPageCount >= Self.maxPages {
                complete = true
                return
            }
            do {
                let page = try await client.toolkits(session: target.session, search: target.search, cursor: cursor,
                                                     limit: 50, connectedOnly: target.connected)
                guard !Task.isCancelled, ticket == generation else { return }
                requestedMore = false
                fetchedPageCount += 1
                let added = page.items.filter { seen.insert($0.slug).inserted }
                if all {
                    pending.append(contentsOf: added)
                    pagesSincePublish += 1
                    if pagesSincePublish >= Self.publishBatchSize {
                        flushPending()
                    }
                } else {
                    items.append(contentsOf: added)
                }
                if !page.next.isEmpty && !visited.insert(page.next).inserted {
                    error = "Composio repeated a page. Refresh the list to try again."
                    return
                }
                cursor = page.next
                complete = cursor.isEmpty || (all && fetchedPageCount >= Self.maxPages)
                if complete || !all { return }
            } catch {
                if !Task.isCancelled && ticket == generation {
                    requestedMore = false
                    self.error = error.message
                }
                return
            }
        }
    }
}
