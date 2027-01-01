// Tiles with a Mac that runs HQ's own Bots: one board on every device, kept there. A save counts only when that Mac took
// it: before Tiles, every one was answered with "saved" and kept by nobody.

import Foundation
import UIKit
import Testing
@testable import HermesHQNative

/// A Mac that keeps the board, as `notes-h-tiles` says it answers.
nonisolated final class TileMac: Sendable {
    static let calls = ["hq.sync.get", "hq.sync.save", "hq.tiles.add", "hq.tiles.read", "hq.usage.get"]
    static let a = "t-" + String(repeating: "a", count: 32), b = "t-" + String(repeating: "b", count: 32)
    static func value(_ id: String = a, _ file: String = "weather.html") -> String { "hq-tile:\(id)/\(file)" }

    let mac: TalkingMac
    let board = Locked<(value: JSONValue, revision: Int)>((.null, 0))
    let pages = Locked<[String: String]>([:])

    init(extra: [String] = []) async throws {
        mac = try await TalkingMac(extra: Self.calls + TaskMac.calls + extra)
        mac.on("hq.sync.get") { [board] params in
            params["name"] == "pins" ? .ok(["value": board.value.value, "revision": .number(Double(board.value.revision))]) : .ok(["value": .null, "revision": 0])
        }
        mac.on("hq.sync.save") { [board] params in
            guard params["name"] == "pins" else { return .ok(["revision": 1]) }
            guard params["expectedRevision"]?.int == board.value.revision else { return .no("CONFLICT", "Changed.") }
            let pins = params["value"]?["data"]?["pins"]?.array ?? []
            if pins.contains(where: { $0["value"]?.string?.hasPrefix("/") == true }) { return .no("INVALID_REQUEST", "Not a tile.") }
            board.mutate { $0 = (params["value"] ?? .null, $0.revision + 1) }
            return .ok(["revision": .number(Double(board.value.revision))])
        }
        mac.on("hq.tiles.read") { [pages] params in
            guard let id = params["id"]?.string, let page = pages.value[id] else { return .no("NOT_FOUND", "It is gone.") }
            let data = Data(page.utf8)
            return .ok(["id": .string(id), "name": "tile.html", "mime": "text/html", "size": .number(Double(data.count)), "revision": "r-1", "offset": 0,
                        "data": .string(data.base64EncodedString()), "next": .null])
        }
    }

    /// Another device's board.
    func put(_ values: [String], at: Double = 5) {
        let pins = values.map { value -> JSONValue in
            (try? JSONValue.parse(JSONEncoder().encode(Self.pin(value)))) ?? .null
        }
        board.mutate { $0 = (["v": 1, "at": .number(at), "by": "Mac", "data": ["pins": .array(pins), "pages": []]], $0.revision + 1) }
    }
    static func pin(_ value: String, _ profile: String = "otto") -> ArtifactPin {
        ArtifactPin(kind: value.hasPrefix("http") ? .link : .file, value: value, label: (value as NSString).lastPathComponent, profile: profile, sessionId: "", sessionTitle: "", pinnedAt: 1)
    }
    var values: [String] { board.value.value["data"]?["pins"]?.array?.compactMap { $0["value"]?.string } ?? [] }

    @MainActor func ready(hq: Bool = true) async throws -> OpenClawGatewayClient {
        let client = mac.client(hq: hq)
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        return client
    }
}

extension HQMacTests { @MainActor @Suite("Tiles on your Mac", .serialized) struct Tiles {
    /// A phone: its Bots, its board and what keeps the two in step.
    @MainActor private final class Phone {
        let client: OpenClawGatewayClient, bots: BotStore, pins = ArtifactPins(fileURL: nil), sync: GatewaySync
        let defaults = UserDefaults(suiteName: "hq.tiles.test.\(UUID().uuidString)")!
        init(_ client: OpenClawGatewayClient) {
            self.client = client
            let bots = BotStore(client: client, account: client.account, cacheDirectory: BotsTest.tempDirectory(), timing: .fast)
            self.bots = bots
            sync = GatewaySync(client: client, accountId: client.account.id, deviceName: "iPhone", defaults: defaults, knownDirectory: BotsTest.tempDirectory(),
                               defaultRow: { [weak bots] in
                                   guard let bots, bots.phase == .full else { return nil }
                                   return bots.profiles.first(where: \.isDefault)
                               })
            sync.debounceNanoseconds = 20_000_000
            sync.backoffUnit = 0.01
            pins.syncChanged = { [weak sync] in sync?.changed("pins") }
            bots.onChange = { [weak sync] in sync?.pulled() }
        }
        var values: [String] { pins.pins.map(\.value) }
        func close() { sync.shutdown(); bots.stop(); client.shutdown() }
    }

    @Test func theBoardIsTheSameOnBothBothWays() async throws {
        let host = try await TileMac()
        host.put([TileMac.value()])
        let phone = Phone(try await host.ready())
        defer { phone.close(); host.mac.stop() }
        phone.sync.register(phone.pins)
        phone.bots.start()
        #expect(await BotsTest.waitUntil(.seconds(15)) { phone.values == [TileMac.value()] }, "\(phone.values) \(phone.bots.phase)")

        #expect(phone.pins.pin(TileMac.pin("https://example.com/news")))
        #expect(await BotsTest.waitUntil(.seconds(10)) { Set(host.values) == [TileMac.value(), "https://example.com/news"] }, "\(host.values)")
        let sent = try #require(host.mac.seen("hq.sync.save").last)
        #expect(sent["name"] == "pins" && sent["expectedRevision"] == 1 && sent["value"]?["v"] == 1 && sent["value"]?["by"] == "iPhone", "the whole of it")

        // Changed on the Mac: its word alone is enough.
        try? await Task.sleep(for: .milliseconds(300))
        host.put([TileMac.value(TileMac.b, "news.tile.json")], at: Date().timeIntervalSince1970 * 1000 + 60_000)
        host.mac.event("hq.tiles.changed", ["name": "pins", "revision": .number(Double(host.board.value.revision))])
        #expect(await BotsTest.waitUntil(.seconds(15)) { phone.values == [TileMac.value(TileMac.b, "news.tile.json")] }, "\(phone.values)")
    }

    @Test func aBoardOnlyThisPhoneThoughtWasSavedDoesNotReplaceTheMacs() async throws {
        let host = try await TileMac()
        host.put([TileMac.value()])
        let phone = Phone(try await host.ready())
        defer { UserDefaults.standard.removeObject(forKey: HQMacTilesSync.key(phone.client.account.id)); phone.close(); host.mac.stop() }
        UserDefaults.standard.removeObject(forKey: HQMacTilesSync.key(phone.client.account.id))
        // As the version before left it: "saved" and newer than anything there.
        phone.defaults.set(Data(#"{"base":9000000000000,"pending":false}"#.utf8), forKey: "hq.gatewaySync.pins|\(phone.client.account.id)")
        #expect(phone.pins.pin(TileMac.pin("https://example.com/mine")))
        #expect(!HQMacTilesSync.waits(phone.pins, phone.sync, phone.client))
        phone.sync.register(phone.pins)
        phone.bots.start()
        #expect(await BotsTest.waitUntil(.seconds(15)) { phone.values.contains(TileMac.value()) }, "\(phone.values)")
        #expect(await BotsTest.waitUntil(.seconds(10)) { host.values.contains("https://example.com/mine") }, "\(host.values)")
        #expect(host.values.contains(TileMac.value()) && phone.values.contains("https://example.com/mine"), "both are kept")
        #expect(UserDefaults.standard.bool(forKey: HQMacTilesSync.key(phone.client.account.id)), "once")
    }

    @Test func nothingIsSavedUntilTheMacSaysSo() async throws {
        let old = try await TalkingMac()
        let client = old.client()
        defer { client.shutdown(); old.stop() }
        try #require(await BotsTest.waitUntil(.seconds(20)) { client.connectionState == .ready })
        let pins: JSONValue = ["name": "otto", "ui_meta": ["hermes-hq-sync.pins": ["v": 1, "at": 1, "by": "iPhone", "data": ["pins": [], "pages": []]]]]
        #expect(try await client.call("profiles.configure", pins)["applied"]?["ui_meta"] == nil, "an older Mac kept nothing")
        #expect(old.seen("hq.sync.save").isEmpty && old.seen("hq.sync.get").isEmpty)
        let phone = Phone(client)
        defer { phone.close() }
        #expect(HQMacTilesSync.waits(phone.pins, phone.sync, client))

        let host = try await TileMac()
        let newer = try await host.ready()
        defer { newer.shutdown(); host.mac.stop() }
        func save(_ revision: Int) async throws -> JSONValue? {
            var params = pins.object ?? [:]
            params["ui_meta_expected_revisions"] = ["hermes-hq-sync.pins": .number(Double(revision))]
            return try await newer.call("profiles.configure", .object(params))["applied"]?["ui_meta"]
        }
        #expect(try await save(0) == true)
        #expect(try await save(0) == false, "changed there meanwhile: read it again")
        host.mac.on("hq.sync.save") { _ in .no("READ_ONLY", "Read only.") }
        #expect(try await save(1) == nil)
        host.mac.on("hq.sync.save") { _ in .lost }
        await #expect(throws: (any Error).self) { _ = try await save(1) }
    }

    @Test func oneThingTheMacDoesNotTakeDoesNotStopTheRest() {
        let good = [TileMac.value(), "hq-live://usage/3f0c1d52-7a54-4b57-9f0e-5a1c2d3e4f50.tile.json", "https://example.com/a"]
        for value in good { #expect(HQMacTiles.taken(value), "\(value)") }
        let bad = ["/Users/me/weather.html", "https://me:key@example.com/a", "hq-tile:t-1/weather.html", TileMac.value(TileMac.a, "../weather.html"), "hq-live://other/x.tile.json"]
        for value in bad { #expect(!HQMacTiles.taken(value), "\(value)") }
        let envelope: JSONValue = ["v": 1, "data": ["pins": .array((good + bad).map { ["value": .string($0)] }), "pages": [["id": "p-1", "name": "Work"]]]]
        let kept = HQMacTiles.board(envelope)
        #expect(kept["data"]?["pins"]?.array?.compactMap { $0["value"]?.string } == good && kept["data"]?["pages"] == envelope["data"]?["pages"])
    }

    /// One pin the Mac can't read and it refuses the whole board.
    @Test func everyPinHasWhatTheMacAsksFor() throws {
        let pins = ArtifactPins(fileURL: nil)
        #expect(pins.pin(TileMac.pin(TileMac.value())) && pins.pin(TileMac.pin("https://example.com/a")))
        let old: JSONValue = ["value": .string(TileMac.value(TileMac.b)), "profile": "otto", "label": .null, "pinnedAt": "yesterday"]
        let mine = pins.syncValue()
        let sent = HQMacTiles.board(["v": 1, "data": ["pins": .array((mine["pins"]?.array ?? []) + [old]),
                                                      "pages": [["id": "main", "name": "Main"], ["id": "p-1", "name": "Work"], ["id": "p-1", "name": "Again"]]]])
        let rows = try #require(sent["data"]?["pins"]?.array)
        #expect(rows.count == 3)
        for pin in rows { #expect(pin["label"]?.string != nil && pin["sessionId"]?.string != nil && pin["sessionTitle"]?.string != nil && pin["pinnedAt"]?.double != nil, "\(pin)") }
        #expect(rows.prefix(2).elementsEqual(mine["pins"]?.array ?? []), "what is right stays as it is")
        #expect(sent["data"]?["pages"]?.array?.compactMap { $0["name"]?.string } == ["Main", "Work"])
    }

    @Test func aBoardThatDidNotAnswerIsNotAnEmptyOne() async throws {
        let host = try await TileMac()
        host.put([TileMac.value()])
        let client = try await host.ready()
        defer { client.shutdown(); host.mac.stop() }
        func pins() async throws -> Int? {
            try JSONValue.parse(try await client.get("/api/profiles"))["profiles"]?.array?.first?["ui_meta"]?["hermes-hq-sync.pins"]?["data"]?["pins"]?.array?.count
        }
        #expect(try await pins() == 1)
        host.mac.on("hq.sync.get") { _ in .no("UNAVAILABLE", "Not now.") }
        #expect(try await pins() == 1, "the last one it gave")
    }

    // MARK: A tile

    @Test func aReplyHandsATileOverOnALineOfItsOwn() {
        let line = "MEDIA:" + TileMac.value()
        #expect(HQMacTiles.value(in: "Here it is.\n\n\(line)") == TileMac.value())
        #expect(HQMacTiles.value(in: "`\(line)`\nMEDIA: " + TileMac.value(TileMac.b, "b.tile.json")) == TileMac.value(TileMac.b, "b.tile.json"), "the last")
        #expect(HQMacTiles.value(in: "End with \(line) please") == nil)
        #expect(HQMacTiles.value(in: "```\n\(line)\n```") == nil, "an example")
        #expect(HQMacTiles.value(in: "MEDIA:/Users/me/a.html") == nil && HQMacTiles.id("hq-tile:t-1/a.html") == nil)
        #expect(TileMaker.pagePath(in: "Done.\n\(line)") == TileMac.value())
        #expect(TileMaker.pagePath(in: "Done.\nMEDIA:/Users/me/a.html") == "/Users/me/a.html", "other accounts as before")
        #expect(MediaTags.value(TileMac.value())?.path == TileMac.value())
    }

    /// In the chat the line is the tile itself, not words.
    @Test func theLineOfATileIsShownAsTheTile() throws {
        let line = "MEDIA:" + TileMac.value(), shown = MediaTags.renderTags(line)
        #expect(shown.mediaOnly && MarkdownMedia.isMediaOnlyLine(line))
        let from = try #require(shown.text.range(of: "(")), to = try #require(shown.text.range(of: ")", options: .backwards))
        let ref = try #require(MarkdownMedia.ref(destination: String(shown.text[from.upperBound..<to.lowerBound]), title: "", image: false), "\(shown.text)")
        #expect(ref.attachment.gatewayPath == TileMac.value())
        #expect(!MarkdownMedia.isMediaOnlyLine("MEDIA:other:thing"))
    }

    /// The same words as on the Mac (`hqTileMaking.ts`), which knows a tile's request by them.
    @Test func aBotIsAskedInTheMacsWords() {
        let tile = TileMac.value()
        #expect(HQMacTilePrompts.new("the weather", size: nil, schedule: .oneTime) == """
            Make me a live tile for my Tiles page showing: the weather

            Use save_tile, with the real numbers in it. Make it once. Do not add a schedule for it.

            When it’s ready, end your reply with the MEDIA line from save_tile alone on the last line. The app puts it on my Tiles page.
            """)
        #expect(HQMacTilePrompts.change(tile, what: "bigger").hasPrefix("Change my tile \(tile): bigger\n\nUse read_tile first"))
        #expect(HQMacTilePrompts.copy(tile, name: "Weather", what: "rain", size: nil).hasPrefix(
            "Make me a new tile for my Tiles page based on my tile “Weather” (\(tile)), but changed to show: rain\n\nUse read_tile"))
        #expect(HQMacTilePrompts.button(tile, name: "Weather", prompt: "Again").hasPrefix("Again\n\n(Asked from my tile “Weather”, \(tile). Do it"))
        let every = HQMacTilePrompts.new("news", size: .large, schedule: .every(TileJobs.frequencies[2]))
        #expect(every.contains("a schedule that runs hourly") && every.contains("Design it to look great"))
        for text in [every, HQMacTilePrompts.keepFresh(tile, name: "Weather", frequency: TileJobs.frequencies[5])] {
            #expect(!text.contains("skill") && !text.contains("/absolute"), "nothing it does not have")
        }
    }

    @Test func aFileOfAChatBecomesATileThroughTheMac() async throws {
        let host = try await TileMac(extra: ["hq.files.list", "hq.files.read"])
        host.mac.on("hq.tiles.add") { _ in .ok(["value": .string(TileMac.value(TileMac.a, "report.html")), "name": "report.html"]) }
        let client = try await host.ready()
        defer { client.shutdown(); host.mac.stop() }
        #expect(try await client.hqTile(from: TileMac.value(), chat: nil) == TileMac.value(), "it is one already")
        #expect(host.mac.seen("hq.tiles.add").isEmpty)
        let value = try await client.hqTile(from: HQMacFile.prefix + "f-1", chat: TalkingMac.chat)
        #expect(value == TileMac.value(TileMac.a, "report.html"))
        #expect(host.mac.seen("hq.tiles.add").first == ["sessionKey": .string(TalkingMac.chat), "id": "f-1"])
    }

    @Test func aTileIsReadByItsIdAndAGoneOneSaysSo() async throws {
        let host = try await TileMac()
        host.pages.set([TileMac.a: "<title>Weather</title>"])
        let client = try await host.ready()
        defer { client.shutdown(); host.mac.stop() }
        let reads = try #require(HQMacReads(client, chat: nil)), file = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: file) }
        func read(_ value: String) async throws {
            _ = try await reads.download("/api/fs/download", query: [URLQueryItem(name: "path", value: value)], to: file, ceiling: 10_000, priority: 0.5, progress: nil)
        }
        try await read(TileMac.value())
        #expect(try String(contentsOf: file, encoding: .utf8) == "<title>Weather</title>")
        #expect(host.mac.seen("hq.tiles.read").first?["id"] == .string(TileMac.a))
        do { try await read(TileMac.value(TileMac.b)); Issue.record("it is gone") }
        catch let error as MediaLoadError { guard case .notFound = error else { Issue.record("\(error)"); return } }
    }

    @Test func aTileSavedAgainIsDrawnAgain() async throws {
        let host = try await TileMac()
        let client = try await host.ready()
        defer { client.shutdown(); host.mac.stop() }
        let pins = ArtifactPins.of(accountId: client.account.id), pin = TileMac.pin(TileMac.value())
        defer { pins.unpin(id: pin.id) }
        #expect(pins.pin(pin))
        let drawn = Locked<[String]>([])
        let watch = NotificationCenter.default.addObserver(forName: TileMaker.tileChanged, object: nil, queue: nil) { note in
            if let id = note.userInfo?["id"] as? String { drawn.mutate { $0.append(id) } }
        }
        defer { NotificationCenter.default.removeObserver(watch) }
        HQMacPages.tileChanged(["name": "pins", "tile": .string(TileMac.b)], account: client.account)
        #expect(drawn.value.isEmpty)
        HQMacPages.tileChanged(["name": "pins", "tile": .string(TileMac.a)], account: client.account)
        #expect(drawn.value == [pin.id])
        let heard = Locked(0), events = client.events()
        let listener = Task { for await event in events where event.type == "hq.tiles.changed" { heard.mutate { $0 += 1 } } }
        defer { listener.cancel() }
        #expect(await BotsTest.waitUntil(.seconds(10)) { host.mac.event("hq.tiles.changed", ["name": "pins", "revision": 1, "tile": .string(TileMac.a)]); return heard.value > 0 })
    }

    @Test func theTokensOfABotAreCounted() async throws {
        let host = try await TileMac()
        host.mac.on("hq.usage.get") { _ in
            .ok(["days": 7, "daily": [["day": "2026-11-18", "input": 100, "output": 20, "messages": 2]], "models": [["model": "demo/plain", "input": 100, "output": 20]],
                 "bots": [], "total": ["input": 100, "output": 20, "messages": 2, "chats": 1]])
        }
        let client = try await host.ready()
        defer { client.shutdown(); host.mac.stop() }
        let answer = try JSONValue.parse(try await client.get("/api/analytics/usage", [URLQueryItem(name: "days", value: "7"), URLQueryItem(name: "profile", value: "otto")]))
        #expect(answer["totals"]?["total_input"] == 100 && answer["totals"]?["total_sessions"] == 1 && answer["daily"]?.array?.first?["output_tokens"] == 20)
        #expect(host.mac.seen("hq.usage.get").first == ["days": 7, "agentId": "otto"])
    }

    @Test func tilesAreOfferedOnlyWhereTheMacKeepsThem() async throws {
        let host = try await TileMac()
        let client = try await host.ready(), other = host.mac.client(hq: false)
        defer { client.shutdown(); other.shutdown(); host.mac.stop() }
        #expect(HQMacWork.tiles.on(client) && HQMacPages.keeps(row: "pinned", for: client.account, client))
        #expect(!HQMacWork.tiles.on(other), "an OpenClaw of someone's own")
        let before = client.desk.macReadOnly
        #expect(!before)
    }
} }
