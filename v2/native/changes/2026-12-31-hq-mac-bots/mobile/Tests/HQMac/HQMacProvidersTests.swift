// Settings › Providers for the person's own Mac: adding, changing and removing one from here, against a small HQ on this
// machine. A typed key goes to the Mac in one call and is nowhere else.

import Foundation
import SwiftUI
import Testing
import UIKit
@testable import HermesHQNative

/// One page of the app in a window of its own, for a look at it.
@MainActor final class HQMacStage {
    enum Look: String, CaseIterable { case phone, dark, large, pad, padDark = "pad-dark" }
    let window: UIWindow
    let navigation: UINavigationController

    init(_ page: UIViewController, _ look: Look = .phone) throws {
        let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        window = UIWindow(windowScene: scene)
        window.frame = look == .pad || look == .padDark ? CGRect(x: 0, y: 0, width: 834, height: 1112) : CGRect(x: 0, y: 0, width: 393, height: 852)
        navigation = UINavigationController(rootViewController: page)
        window.rootViewController = navigation
        window.overrideUserInterfaceStyle = look == .dark || look == .padDark ? .dark : .light
        if look == .large { window.traitOverrides.preferredContentSizeCategory = .accessibilityLarge }
        if look == .pad || look == .padDark { window.traitOverrides.horizontalSizeClass = .regular }
        window.isHidden = false
        window.layoutIfNeeded()
    }
    func picture(_ name: String) {
        guard let folder = ProcessInfo.processInfo.environment["HQ_PICTURES"] else { return }
        let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in window.drawHierarchy(in: window.bounds, afterScreenUpdates: true) }
        try? image.pngData()?.write(to: URL(fileURLWithPath: folder).appendingPathComponent(name + ".png"))
    }
    func close() {
        navigation.viewControllers = []
        window.isHidden = true
        window.rootViewController = nil
    }
}

extension HQMacTests { @MainActor @Suite("Model providers of your Mac", .serialized) struct Providers {
    nonisolated static let methods = ["hq.providers.list", "hq.providers.connect", "hq.providers.rename", "hq.providers.disconnect"]
    private nonisolated static let key = "demo-key-0123456789"

    nonisolated static func row(_ id: String, _ name: String, _ kind: String, _ state: String, saved: Bool = false, _ more: [String: JSONValue] = [:]) -> JSONValue {
        var row: [String: JSONValue] = ["id": .string(id), "name": .string(name), "kind": .string(kind), "state": .string(state), "saved": .bool(saved)]
        row.merge(more) { $1 }
        return .object(row)
    }
    nonisolated static func rows(anthropic: Bool = false, own: String? = "Home models") -> [JSONValue] {
        [anthropic ? row("anthropic", "Anthropic", "key", "ready", saved: true, ["hint": "6789"]) : row("anthropic", "Anthropic", "key", "off", ["detail": "Add your Anthropic key."]),
         row("openai", "OpenAI", "key", "offline", saved: true, ["hint": "4321", "detail": "OpenAI didn’t accept this key. Paste a new one."]),
         row("openrouter", "OpenRouter", "key", "off"),
         row("codex", "Codex", "app", "ready", ["version": "1.4.0"]),
         row("claude-code", "Claude Code", "app", "signedOut", ["detail": "Open Claude Code in Terminal and sign in there, then check again."]),
         row("ollama", "Ollama", "local", "ready", ["address": "http://localhost:11434"]),
         row("lmstudio", "LM Studio", "local", "missing", ["address": "http://localhost:1234"])]
            + (own.map { [row("custom-0a1b2c3d", $0, "custom", "ready", saved: true, ["address": "https://models.example.com/v1", "hint": "7777"])] } ?? [])
    }
    private nonisolated static func answer(_ rows: [JSONValue], canChange: Bool = true) -> TalkingMac.Reply {
        .ok(["storage": true, "providers": .array(rows), "canChange": .bool(canChange)])
    }

    private func open(_ rows: [JSONValue] = rows(), canChange: Bool = true, older: Bool = false) async throws -> (TalkingMac, HQMacBots) {
        let mac = try await TalkingMac(extra: (older ? [] : Self.methods) + ["models.list"])
        mac.on("hq.providers.list") { _ in Self.answer(rows, canChange: canChange) }
        mac.on("models.list") { _ in .ok(["models": []]) }
        let client = mac.client()
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        return (mac, try #require(HQMacBots(client)))
    }
    private func close(_ mac: TalkingMac, _ bots: HQMacBots) { bots.client.shutdown(); mac.stop() }

    /// Counts how often it was asked.
    @MainActor private final class Asked { var reasons: [String] = [] }
    private func unlock(_ asked: Asked, _ answer: HQMacUnlock.Check = .passed) -> HQMacUnlock {
        HQMacUnlock(check: { reason in asked.reasons.append(reason); return answer }, center: NotificationCenter())
    }
    private func provider(_ id: String, in bots: HQMacBots) async throws -> (HQMacProvider, HQMacProviderList) {
        let list = try await bots.providers()
        return (try #require(list.providers.first { $0.id == id }), list)
    }

    @Test func theListShowsWhatIsInUseAndAnOlderMacHasNone() async throws {
        let (mac, bots) = try await open()
        defer { close(mac, bots) }
        #expect(bots.hasProviders && bots.canAddProviders)
        let list = try await bots.providers()
        #expect(list.providers.filter { $0.listed && $0.kind != .app }.map(\.id) == ["openai", "ollama", "custom-0a1b2c3d"], "what nobody set up is only in Add Provider")
        #expect(list.providers.first { $0.id == "openai" }?.line == "Not answering · Key ends in 4321")
        #expect(HQMacWords.addNote(bots.client) == nil)

        let (old, before) = try await open(older: true)
        defer { close(old, before) }
        #expect(!before.hasProviders && !before.canAddProviders)
        #expect(HQMacWords.addNote(before.client) == "Want more models? Update HQ on your Mac to use this.")
        #expect(HQMacWords.addNote(old.client(hq: false)) == nil, "no other account reads this")
        await #expect(throws: HQMacProblem.self) { try await before.providers() }
        #expect(old.seen("hq.providers.list").isEmpty)
    }

    @Test func aNewKeyGoesToTheMacOnceAndIsGoneHere() async throws {
        let (mac, bots) = try await open()
        defer { close(mac, bots) }
        mac.on("hq.providers.connect") { _ in .ok(["provider": Self.row("anthropic", "Anthropic", "key", "ready", saved: true, ["hint": "6789"])]) }
        let asked = Asked(), (one, list) = try await provider("anthropic", in: bots)
        let model = HQMacProviderEditModel(mac: bots, provider: one, list: list, unlock: unlock(asked))
        #expect(!model.canSave)
        model.key = "  \(Self.key)\n"
        #expect(await model.save())
        #expect(mac.seen("hq.providers.connect") == [["provider": "anthropic", "key": .string(Self.key)]], "nothing but what was typed")
        #expect(asked.reasons.isEmpty, "a first key gives nothing away")
        #expect(model.key.isEmpty && model.provider?.state == .ready)
        let change = HQMacProviderChange(provider: "anthropic", key: Self.key)
        #expect(!"\(change) \(String(reflecting: change)) \(String(describing: Optional(change)))".contains(Self.key))
        var dumped = ""
        dump(change, to: &dumped)
        #expect(!dumped.contains(Self.key))
    }

    @Test func aSavedKeyIsReplacedOnlyAfterFaceID() async throws {
        let (mac, bots) = try await open()
        defer { close(mac, bots) }
        mac.on("hq.providers.connect") { _ in .ok(["provider": Self.row("openai", "OpenAI", "key", "ready", saved: true, ["hint": "6789"])]) }
        let asked = Asked(), (one, list) = try await provider("openai", in: bots)
        let refused = HQMacProviderEditModel(mac: bots, provider: one, list: list, unlock: unlock(asked, .refused))
        refused.key = Self.key
        #expect(await !refused.save())
        #expect(refused.problem == nil && refused.key == Self.key && mac.seen("hq.providers.connect").isEmpty)

        let model = HQMacProviderEditModel(mac: bots, provider: one, list: list, unlock: unlock(asked))
        model.key = Self.key
        #expect(await model.save())
        #expect(mac.seen("hq.providers.connect") == [["provider": "openai", "key": .string(Self.key), "confirm": true]])
        #expect(asked.reasons == Array(repeating: "Change a model provider on your Mac", count: 2))
        await #expect(throws: (any Error).self, "no check, no call") { try await bots.removeProvider("openai", proof: nil) }
        #expect(mac.seen("hq.providers.disconnect").isEmpty)
    }

    @Test func aServerOfYourOwnIsAddedRenamedAndRemoved() async throws {
        let (mac, bots) = try await open()
        defer { close(mac, bots) }
        let made = Self.row("custom-0a1b2c3d", "Home models", "custom", "ready", saved: true, ["address": "https://models.example.com/v1"])
        mac.on("hq.providers.connect") { _ in .ok(["provider": made]) }
        mac.on("hq.providers.rename") { params in .ok(["provider": Self.row("custom-0a1b2c3d", params["name"]?.string ?? "", "custom", "ready", saved: true, ["address": "https://models.example.com/v1"])]) }
        mac.on("hq.providers.disconnect") { _ in .ok(["providers": .array(Self.rows(own: nil))]) }
        let asked = Asked()
        let new = HQMacProviderEditModel(mac: bots, provider: nil, list: try await bots.providers(), unlock: unlock(asked))
        new.name = "Home models"
        #expect(!new.canSave, "it needs an address")
        new.address = "https://models.example.com/v1"
        #expect(await new.save())
        #expect(mac.seen("hq.providers.connect") == [["provider": "custom", "address": "https://models.example.com/v1", "name": "Home models", "confirm": true]])

        let (one, list) = try await provider("custom-0a1b2c3d", in: bots)
        let model = HQMacProviderEditModel(mac: bots, provider: one, list: list, unlock: unlock(asked))
        #expect(!model.canSave && model.canRemove)
        model.name = "Studio models"
        #expect(await model.save())
        #expect(mac.seen("hq.providers.rename") == [["provider": "custom-0a1b2c3d", "name": "Studio models", "confirm": true]])
        #expect(mac.seen("hq.providers.connect").count == 1 && model.provider?.name == "Studio models")
        #expect(await model.remove())
        #expect(mac.seen("hq.providers.disconnect") == [["provider": "custom-0a1b2c3d", "confirm": true]])
        #expect(asked.reasons.count == 3)
    }

    @Test func whatTheMacSaysIsOnThePageAndTheKeyCanBeTriedAgain() async throws {
        let (mac, bots) = try await open()
        defer { close(mac, bots) }
        mac.on("hq.providers.connect") { _ in .no("SIGN_IN", "Anthropic didn’t accept this key. Check it and try again.") }
        let (one, list) = try await provider("anthropic", in: bots)
        let model = HQMacProviderEditModel(mac: bots, provider: one, list: list, unlock: unlock(Asked()))
        model.key = Self.key
        #expect(await !model.save())
        #expect(model.problem == "Anthropic didn’t accept this key. Check it and try again." && model.key == Self.key && model.work == .none)
    }

    @Test func withABotOnFullAccessOnlyNewOnesCanBeAdded() async throws {
        let (mac, bots) = try await open(canChange: false)
        defer { close(mac, bots) }
        let (saved, list) = try await provider("openai", in: bots), (new, _) = try await provider("anthropic", in: bots)
        let locked = HQMacProviderEditModel(mac: bots, provider: saved, list: list)
        locked.key = Self.key
        #expect(!locked.canSave && !locked.canRemove && locked.locked)
        let free = HQMacProviderEditModel(mac: bots, provider: new, list: list)
        free.key = Self.key
        #expect(free.canSave)
        // One's own at its usual place is new too; its address stays.
        let (local, _) = try await provider("lmstudio", in: bots)
        let own = HQMacProviderEditModel(mac: bots, provider: local, list: list)
        #expect(own.canSave && own.addressLocked)
    }

    @Test func openModelListsReadAgainAfterAChangeHereOrOnTheMac() async throws {
        let (mac, bots) = try await open()
        defer { close(mac, bots) }
        let posted = Locked(0), account = bots.client.account.id
        let token = NotificationCenter.default.addObserver(forName: ModelCatalogCache.catalogChanged, object: nil, queue: nil) { note in
            if note.userInfo?.values.contains(where: { $0 as? String == account }) == true || note.object as? String == account { posted.mutate { $0 += 1 } }
        }
        defer { NotificationCenter.default.removeObserver(token) }
        let model = HQMacProvidersModel(mac: bots)
        let follow = Task { await model.follow() }
        defer { follow.cancel() }
        #expect(await BotsTest.waitUntil(.seconds(10)) { model.list != nil })
        let reads = mac.seen("hq.providers.list").count
        mac.event("hq.providers.changed", [:])
        #expect(await BotsTest.waitUntil(.seconds(10)) { mac.seen("hq.providers.list").count > reads && posted.value == 1 })
        mac.on("hq.providers.connect") { _ in .ok(["provider": Self.row("anthropic", "Anthropic", "key", "ready", saved: true)]) }
        _ = try await bots.connect(HQMacProviderChange(provider: "anthropic", key: Self.key), saved: false, proof: nil)
        #expect(await BotsTest.waitUntil(.seconds(10)) { posted.value == 2 })
    }

    // MARK: How it looks

    @Test(arguments: HQMacStage.Look.allCases) func everyPageDraws(_ look: HQMacStage.Look) async throws {
        let (mac, bots) = try await open()
        defer { close(mac, bots) }
        let list = try await bots.providers(), model = HQMacProvidersModel(mac: bots, list: list)
        func one(_ id: String) -> HQMacProvider? { list.providers.first { $0.id == id } }
        for (name, page) in [("list", HQMacProviderPages.list(bots)), ("add", HQMacProviderPages.add(model, root: nil)), ("key", HQMacProviderPages.edit(one("anthropic"), model, root: nil)),
                             ("saved", HQMacProviderPages.edit(one("openai"), model, root: nil)), ("own", HQMacProviderPages.edit(one("custom-0a1b2c3d"), model, root: nil)),
                             ("new", HQMacProviderPages.edit(nil, model, root: nil)), ("app", HQMacProviderPages.edit(one("claude-code"), model, root: nil))] {
            let stage = try HQMacStage(page, look)
            defer { stage.close() }
            try? await Task.sleep(for: .milliseconds(name == "list" ? 1200 : 500))
            #expect(page.view.window != nil)
            stage.picture("providers-\(name)-\(look.rawValue)")
        }
    }
} }
