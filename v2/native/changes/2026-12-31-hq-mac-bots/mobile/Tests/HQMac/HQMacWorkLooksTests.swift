// Tasks and Tiles of the person's own Mac, as they look: iPhone, iPad width, light, dark and large text. What must not be
// there is checked; `HQ_PICTURES` (a folder) also saves each one as a picture.

import Foundation
import UIKit
import Testing
@testable import HermesHQNative

extension HQMacTests { @MainActor @Suite("How Tasks and Tiles look", .serialized) struct WorkLooks {
    nonisolated struct Look: Sendable, CustomStringConvertible {
        var name: String, size: CGSize, dark = false, large = false
        var description: String { name }
        static let all = [Look(name: "iphone-light", size: CGSize(width: 393, height: 852)),
                          Look(name: "iphone-dark", size: CGSize(width: 393, height: 852), dark: true),
                          Look(name: "iphone-large", size: CGSize(width: 393, height: 852), large: true),
                          Look(name: "ipad-light", size: CGSize(width: 1024, height: 1000)),
                          Look(name: "ipad-dark", size: CGSize(width: 1024, height: 1000), dark: true)]
    }

    private func show(_ page: UIViewController, _ look: Look) throws -> UIWindow {
        let window = UIWindow(windowScene: try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first))
        window.frame = CGRect(origin: .zero, size: look.size)
        window.overrideUserInterfaceStyle = look.dark ? .dark : .light
        window.traitOverrides.horizontalSizeClass = look.size.width > 700 ? .regular : .compact
        if look.large { window.traitOverrides.preferredContentSizeCategory = .accessibilityLarge }
        window.rootViewController = UINavigationController(rootViewController: page)
        window.isHidden = false
        window.layoutIfNeeded()
        return window
    }
    private func picture(_ window: UIWindow, _ name: String) {
        guard let folder = ProcessInfo.processInfo.environment["HQ_PICTURES"] else { return }
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
        try? image.pngData()?.write(to: URL(fileURLWithPath: folder).appendingPathComponent(name + ".png"))
    }
    private func words(_ view: UIView) -> [String] {
        ([(view as? UILabel)?.text, view.accessibilityLabel].compactMap { $0 }) + view.subviews.flatMap(words)
            + (view.accessibilityElements ?? []).compactMap { ($0 as? NSObject)?.accessibilityLabel }
    }
    private func shot(_ window: UIWindow, _ name: String, waits: Double = 1.2) async throws -> [String] {
        try await Task.sleep(for: .seconds(waits))
        window.layoutIfNeeded()
        picture(window, name)
        return words(window)
    }

    @Test(arguments: Look.all) func tasks(_ look: Look) async throws {
        let day = { (days: Int) in String(Date().addingTimeInterval(Double(days) * 86_400).ISO8601Format().prefix(10)) }
        let host = try await TaskMac([
            TaskMac.task("t-1", "Water the plants", ["due": .string(day(0)), "repeat": "weekly"]),
            TaskMac.task("t-2", "Compare three trains to Lisbon", ["who": "bot", "bot": "otto", "status": "ready", "due": .string(day(0)), "section": "s-1",
                                                                  "chat": ["profile": "otto", "session_id": "agent:otto:c-9"]]),
            TaskMac.task("t-3", "Which hotel should I book?", ["who": "bot", "bot": "wren", "status": "needs_you"]),
            TaskMac.task("t-4", "Pack for the trip", ["due": .string(day(1)), "priority": 2, "notes": "A coat, and shoes for rain.", "steps": [
                ["id": "s1", "title": "Coat", "who": "me", "done": true], ["id": "s2", "title": "Charger", "who": "me", "done": false]],
                "made": [["id": "m-1", "title": "Packing list", "kind": "file", "ref": "packing.md", "by": "otto"]]]),
            TaskMac.task("t-5", "Read the lease", ["section": "s-1"]),
        ])
        let client = try await host.ready()
        defer { client.shutdown(); host.mac.stop() }
        let store = TasksStore(api: TasksAPI(client: client), account: client.account, directory: nil)
        await store.refresh()
        #expect(store.tasks.count == 5)
        let bots = ["otto", "wren"].map { WorkPages.bot($0) }
        let context = MorePages.Context(services: FakeAppServices(), pages: WorkPages(client, bots: bots), client: client, account: client.account,
                                        makeChat: { _ in UIViewController() })
        for (name, view) in [("tasks", nil), ("tasks-today", TodoView.today), ("tasks-upcoming", TodoView.upcoming)] as [(String, TodoView?)] {
            let window = try show(TasksViewController(store: store, context: context, pinnedView: view), look)
            defer { window.isHidden = true; window.rootViewController = nil }
            let said = try await shot(window, "\(name)-\(look.name)")
            for gone in ["Goals", "Ideas", "Suggested", "Hermes", "gateway"] { #expect(!said.contains { $0.contains(gone) }, "\(name): \(said)") }
        }
    }

    @Test(arguments: Look.all) func tiles(_ look: Look) async throws {
        let host = try await TileMac()
        func page(_ title: String, _ big: String, _ small: String) -> String {
            """
            <!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>\(title)</title><style>:root{color-scheme:light dark}
            body{margin:0;height:100vh;display:flex;flex-direction:column;justify-content:center;padding:0 8vw;box-sizing:border-box;font:600 7vmin system-ui;background:light-dark(#fff,#1c1d21);color:light-dark(#17181b,#f2f2f4)}
            b{font-size:24vmin}</style></head><body><span>\(title)</span><b>\(big)</b><span>\(small)</span></body></html>
            """
        }
        host.pages.set([TileMac.a: page("Weather", "18°", "Rain after four"), TileMac.b: page("Reading", "42", "pages this week")])
        host.mac.on("hq.usage.get") { _ in
            .ok(["days": 30, "daily": .array((1...14).map { ["day": .string("2026-12-\($0 + 10)"), "input": .number(Double($0 * 900)), "output": .number(Double($0 * 200)), "messages": 3] }),
                 "models": [["model": "demo/plain", "input": 94_500, "output": 21_000]], "bots": [], "total": ["input": 94_500, "output": 21_000, "messages": 42, "chats": 6]])
        }
        host.mac.on("cron.list") { _ in .ok(["jobs": [
            ["id": "job-1", "agentId": "otto", "name": "Morning notes", "enabled": true, "createdAtMs": 1, "updatedAtMs": 1, "configRevision": "5",
             "schedule": ["kind": "cron", "expr": "0 8 * * *", "tz": "America/Chicago"], "sessionTarget": "isolated", "wakeMode": "now",
             "payload": ["kind": "agentTurn", "message": "Write the notes."], "delivery": ["mode": "none"],
             "state": ["nextRunAtMs": .number((Date().timeIntervalSince1970 + 7200) * 1000)]]], "total": 1]) }
        let client = try await host.ready()
        let pins = ArtifactPins.of(accountId: client.account.id), before = MorePages.context
        defer { for pin in pins.pins { pins.unpin(id: pin.id) }; client.shutdown(); host.mac.stop() }
        _ = before
        for pin in pins.pins { pins.unpin(id: pin.id) }
        _ = AttachmentCenter.center(for: client.account, client: client)
        let usage = "hq-live://usage/3f0c1d52-7a54-4b57-9f0e-5a1c2d3e4f50.tile.json", jobs = "hq-live://jobs/3f0c1d52-7a54-4b57-9f0e-5a1c2d3e4f51.tile.json"
        for (value, title, size) in [(TileMac.value(), "Weather", PinTileSize.small), (TileMac.value(TileMac.b, "reading.html"), "Reading", .small),
                                     (usage, "Token usage", .medium), (jobs, "Scheduled jobs", .medium)] {
            var pin = TileMac.pin(value)
            pin.title = title
            pin.size = size
            #expect(pins.pin(pin))
            DashboardReading.allow(pin, account: client.account.id)
        }
        let services = WorkPages(client, bots: ["otto", "wren"].map { WorkPages.bot($0) })
        let page = ArtifactsViewController(store: ArtifactsStore(client: client, account: client.account, directory: nil), scope: PagesScope(account: client.account),
                                           services: services, pinnedOnly: true, makeChat: { _ in UIViewController() })
        let window = try show(page, look)
        defer { window.isHidden = true; window.rootViewController = nil }
        #expect(await BotsTest.waitUntil(.seconds(20)) { host.mac.seen("hq.tiles.read").count >= 2 && !host.mac.seen("hq.usage.get").isEmpty }, "each is read from the Mac")
        let said = try await shot(window, "tiles-\(look.name)", waits: 5)
        #expect(host.mac.seen("hq.tiles.read").allSatisfy { $0["id"] == .string(TileMac.a) || $0["id"] == .string(TileMac.b) })
        for gone in ["Hermes", "gateway"] { #expect(!said.contains { $0.contains(gone) }, "\(said)") }
    }
} }
