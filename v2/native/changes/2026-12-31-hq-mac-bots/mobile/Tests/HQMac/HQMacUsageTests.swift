// Usage of the Bots on the person's Mac: More › Usage and ⋯ › Usage, as that Mac counted it.

import Foundation
import SwiftUI
import Testing
import UIKit
@testable import HermesHQNative

extension HQMacTests { @MainActor @Suite("Usage on your Mac", .serialized) struct Usage {
    private nonisolated static func answer(_ days: Int, empty: Bool = false) -> JSONValue {
        let today = Date(timeIntervalSince1970: 1_790_000_000)
        let daily: [JSONValue] = (0..<days).map { index in
            let day = ISO8601DateFormatter.string(from: today.addingTimeInterval(Double(index - days + 1) * 86_400), timeZone: .gmt, formatOptions: .withFullDate)
            let used = empty || index % 7 > 4 ? 0 : 900 + index * 140
            return ["day": .string(day), "input": .number(Double(used * 6)), "output": .number(Double(used)), "messages": .number(used == 0 ? 0 : 3)]
        }
        return ["days": .number(Double(days)), "daily": .array(daily),
                "models": empty ? [] : [["model": "claude/claude-opus-5", "name": "Opus 5", "input": 812_000, "output": 96_400, "messages": 58],
                                        ["model": "chatgpt/gpt-5", "name": "GPT-5", "input": 120_000, "output": 9_300, "messages": 1],
                                        ["model": "", "name": "", "input": 40, "output": 2, "messages": 2]],
                "bots": empty ? [] : [["agentId": "otto", "input": 700_000, "output": 80_000, "messages": 44], ["agentId": "gone", "input": 232_040, "output": 25_702, "messages": 17]],
                "total": empty ? ["input": 0, "output": 0, "messages": 0, "chats": 0] : ["input": 932_040, "output": 105_702, "messages": 61, "chats": 12]]
    }

    @Test func theAnswerIsReadAsItStands() throws {
        let usage = try #require(HQMacUsage(Self.answer(30), asked: 30))
        #expect(usage.tokens == 1_037_742 && usage.messages == 61 && usage.chats == 12 && usage.days == 30)
        #expect(usage.daily.daily.count == 30, "every day has its bar")
        #expect(usage.models.map(\.name) == ["Opus 5", "GPT-5", ""] && usage.models[0].tokens == 908_400)
        #expect(usage.bots.map(\.id) == ["otto", "gone"] && !usage.isEmpty)
        #expect(try #require(HQMacUsage(Self.answer(7, empty: true), asked: 7)).isEmpty)
        #expect(HQMacUsage(["ok": true], asked: 7) == nil && HQMacUsage(["total": [:]], asked: 7) == nil)
    }

    @Test func theNewestPickIsTheOneShown() async throws {
        let waits = Locked<[Int: CheckedContinuation<Void, Never>]>([:])
        let model = HQMacUsageModel { days in
            await withCheckedContinuation { go in waits.mutate { $0[days] = go } }
            return HQMacUsage(Self.answer(days), asked: days)!
        }
        let first = Task { await model.load() }
        #expect(await BotsTest.waitUntil { waits.value[30] != nil })
        model.days = 7
        #expect(await BotsTest.waitUntil { waits.value[7] != nil })
        waits.value[7]?.resume()
        #expect(await BotsTest.waitUntil { model.usage?.days == 7 })
        waits.value[30]?.resume()
        await first.value
        #expect(model.usage?.days == 7 && !model.busy)
    }

    @Test func aMacThatIsAwaySaysSoAndKeepsWhatIsShown() async throws {
        let away = Locked(false)
        let model = HQMacUsageModel { days in
            if away.value { throw HQMacProblem(words: "HQ on your Mac isn’t answering.") }
            return HQMacUsage(Self.answer(days), asked: days)!
        }
        await model.load()
        away.set(true)
        await model.load()
        #expect(model.problem == "HQ on your Mac isn’t answering." && model.usage != nil)
        away.set(false)
        await model.load()
        #expect(model.problem == nil)
    }

    @Test func oneBotAsksForItsOwn() async throws {
        let mac = try await TalkingMac(extra: ["hq.usage.get"])
        defer { mac.stop() }
        mac.on("hq.usage.get") { .ok(Self.answer($0["days"]?.int ?? 0)) }
        let client = mac.client()
        defer { client.shutdown() }
        #expect(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        let bots = try #require(HQMacBots(client))
        #expect(bots.offers(HQMacBots.usageCall))
        _ = try await bots.usage(days: 7, bot: "otto")
        _ = try await bots.usage(days: 90, bot: nil)
        #expect(mac.seen("hq.usage.get") == [["days": 7, "agentId": "otto"], ["days": 90]])
    }

    @Test(arguments: ["iphone-light", "iphone-dark", "iphone-large", "ipad-light", "iphone-empty", "iphone-problem"]) func itsPage(_ look: String) async throws {
        let model = HQMacUsageModel { days in
            if look.hasSuffix("problem") { throw HQMacProblem(words: "HQ on your Mac isn’t answering.") }
            return HQMacUsage(Self.answer(days, empty: look.hasSuffix("empty")), asked: days)!
        }
        let page = UIHostingController(rootView: HQScaledRoot(HQMacUsagePage(model: model, named: { $0 == "otto" ? "Otto" : nil })))
        page.title = "Usage"
        let window = try HQMacDraw.window(page, look)
        defer { HQMacDraw.close(window) }
        #expect(await BotsTest.waitUntil(.seconds(5)) { model.usage != nil || model.problem != nil })
        try? await Task.sleep(for: .milliseconds(700))
        HQMacDraw.save(window, "usage-" + look)
    }
} }

/// Pages as they stand on a phone or beside the list on an iPad, kept when `HQ_PICTURES` names a folder.
@MainActor enum HQMacDraw {
    static func window(_ page: UIViewController, _ look: String) throws -> UIWindow {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        let window = UIWindow(windowScene: scene)
        if look.hasPrefix("ipad") { window.frame = CGRect(x: 0, y: 0, width: 744, height: 1000) }
        window.overrideUserInterfaceStyle = look.contains("dark") ? .dark : .light
        if look.contains("large") { window.traitOverrides.preferredContentSizeCategory = .accessibilityLarge }
        window.rootViewController = page is UINavigationController ? page : UINavigationController(rootViewController: page)
        window.makeKeyAndVisible()
        return window
    }

    static func close(_ window: UIWindow) {
        window.isHidden = true
        window.rootViewController = nil
    }

    static func save(_ window: UIWindow, _ name: String) {
        guard let folder = ProcessInfo.processInfo.environment["HQ_PICTURES"] else { return }
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
        try? image.pngData()?.write(to: URL(fileURLWithPath: folder).appendingPathComponent(name + ".png"))
    }
}
