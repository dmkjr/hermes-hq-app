// Tiles of the Bots on the person's own Mac, in the app: when the board is kept there, what a Bot is asked for a tile,
// and Add to Tiles for a file of a chat.

import UIKit

/// The board follows the person once their Mac keeps it. Before that nothing took it, though every save was answered
/// with "saved", so this phone may think its copy is the newer one: it meets the Mac's as a new device does, once.
@MainActor enum HQMacTilesSync {
    static func key(_ account: String) -> String { "hq.mac.tiles.began.\(account)" }

    static func waits(_ document: any GatewaySynced, _ sync: GatewaySync, _ client: any GatewayClient) -> Bool {
        guard client.account.isHQ, document.syncName == "pins" else { return false }
        guard HQMacWork.tiles.on(client) else { return true }
        let key = key(client.account.id)
        if !UserDefaults.standard.bool(forKey: key) {
            sync.startOver("pins")
            UserDefaults.standard.set(true, forKey: key)
        }
        return false
    }

    /// The Mac's HQ was updated while its account is on screen.
    static func watch(_ pins: ArtifactPins, _ sync: GatewaySync, _ client: any GatewayClient) -> [NSObjectProtocol] {
        guard client.account.isHQ, !HQMacWork.tiles.on(client) else { return [] }
        let account = client.account.id
        return [NotificationCenter.default.addObserver(forName: HQMacWork.changed, object: nil, queue: .main) { [weak pins, weak sync] note in
            guard note.object as? String == account else { return }
            MainActor.assumeIsolated {
                guard let pins, let sync, !waits(pins, sync, client) else { return }
                sync.register(pins)
            }
        }]
    }
}

extension HQMacPages {
    /// A Bot saved one tile again: it is read and drawn again wherever it shows.
    static func tileChanged(_ payload: JSONValue, account: GatewayAccount?) {
        guard let account, account.isHQ, let tile = payload["tile"]?.string else { return }
        for pin in ArtifactPins.of(accountId: account.id).pins where HQMacTiles.id(pin.value) == tile {
            NotificationCenter.default.post(name: TileMaker.tileChanged, object: nil, userInfo: ["id": pin.id])
        }
    }

    /// "Token usage" as a tile: not with an older HQ, which does not count it.
    static var countsTokens: Bool { !on || HQMacBots(MorePages.context?.client)?.offers("hq.usage.get") == true }

    static var readOnlyWords: String { on ? hqText("HQ on your Mac is read only.") : "This gateway is read-only." }

    /// The words of a chat with a Bot on the person's own Mac differ: it makes a tile with a tool of HQ's.
    static func isMac(_ chat: any ChatSessionModel) -> Bool { (chat as? LiveChatSession)?.account.isHQ == true }
}

/// What a Bot on the person's own Mac is asked, in the words HQ on the Mac uses (`hqTileMaking.ts`): it knows what a tile
/// is and saves one with a tool. A chat is known as a tile's by the first line, so these stay the same on both.
nonisolated enum HQMacTilePrompts {
    private static let last = "When it’s ready, end your reply with the MEDIA line from save_tile alone on the last line. The app puts it on my Tiles page."

    static func new(_ what: String, size: PinTileSize?, schedule: TileScheduleChoice) -> String {
        """
        Make me a live tile for my Tiles page showing: \(what)

        Use save_tile, with the real numbers in it.\(shape(size)) \(words(schedule))

        \(last)
        """
    }

    static func change(_ tile: String, what: String) -> String {
        """
        Change my tile \(tile): \(what)

        Use read_tile first, then save_tile with this same tile. Keep its name (unless I asked for a new one) and \
        everything I didn’t ask to change. If a schedule of yours updates this tile, change it too so its next run keeps \
        the change.

        If you need something from me first, ask me and leave out the MEDIA line. When it’s done, say in a line or two \
        what you changed, then end your reply with this line alone: MEDIA:\(tile)
        """
    }

    static func copy(_ tile: String, name: String, what: String, size: PinTileSize?) -> String {
        """
        Make me a new tile for my Tiles page based on my tile “\(name)” (\(tile)), but changed to show: \(what)

        Use read_tile for its style, then save_tile without “tile”, so that one stays as it is.\(shape(size)) \(words(.auto))

        \(last)
        """
    }

    static func keepFresh(_ tile: String, name: String, frequency: TileJobs.Frequency) -> String {
        """
        Keep my tile “\(name)” (\(tile)) up to date \(frequency.short).

        Make a schedule for it. Each run uses read_tile and then save_tile with this same tile, puts the new numbers in \
        and keeps its look and its name. Do it once now, then end your reply with this line alone: MEDIA:\(tile)
        """
    }

    static func button(_ tile: String, name: String, prompt: String) -> String {
        """
        \(prompt)

        (Asked from my tile “\(name)”, \(tile). Do it, then use read_tile and save_tile to give that same tile its new \
        data, so it shows the result. Keep its look and its name. Reply in a line or two.)
        """
    }

    /// Added to a draft for one of the formats, which says what to write and not where.
    static let review = "Save each one with save_tile and end your reply with the MEDIA lines it gave you. Do not schedule updates."

    private static func words(_ schedule: TileScheduleChoice) -> String {
        switch schedule {
        case .oneTime: "Make it once. Do not add a schedule for it."
        case .auto: "Keep it up to date with a schedule that runs as often as makes sense, and tell me how often."
        case .every(let often): "Keep it up to date with a schedule that runs \(often.short), and tell me how often."
        }
    }

    private static func shape(_ size: PinTileSize?) -> String { size.map { " Design it to look great especially at \($0.shapeWords)." } ?? "" }
}

extension ChatViewController {
    private var hqTilesMac: OpenClawGatewayClient? {
        guard let mac = (session as? LiveChatSession)?.client as? OpenClawGatewayClient, HQMacWork.tiles.on(mac), !mac.desk.macReadOnly,
              MorePages.context?.readOnly != true else { return nil }
        return mac
    }

    /// Hold a file: Add to Tiles, or off them again when it is there.
    func hqTileAction(path: String, name: String, context: MediaContext) -> UIAction? {
        guard let mac = hqTilesMac, HQMacTiles.fits(path) else { return nil }
        let pins = ArtifactPins.of(accountId: context.accountId)
        if HQMacTiles.id(path) != nil {
            let record = PinActions.record(path: path, name: name, kind: .file, context: context, sessionId: context.storedSessionId,
                                           sessionTitle: session.title)
            return PinActions.action(pinned: pins.isPinned(record)) { [weak self] in PinActions.toggle(record, pins: pins, from: self) }
        }
        guard mac.hqCan("hq.tiles.add") else { return nil }
        return PinActions.action(pinned: false) { [weak self] in self?.hqAddTiles([path], mac: mac, context: context) }
    }

    /// The reply's own Add to Tiles: every tile and page it hands over.
    func hqTilesAction(_ message: ChatMessage) -> UIAction? {
        guard let mac = hqTilesMac, message.role == .assistant, !message.isStreaming, !message.isPending, !message.interrupted,
              message.error == nil, message.sender == nil, let context = mediaContext else { return nil }
        let pins = ArtifactPins.of(accountId: context.accountId)
        var paths: [String] = []
        for line in ChatMenus.copyText(message).split(whereSeparator: \.isNewline) {
            let text = String(line).pgTrim
            guard text.hasPrefix("MEDIA:"), let path = MediaTags.value(String(text.dropFirst(6)))?.path, HQMacTiles.fits(path),
                  HQMacTiles.id(path) != nil || mac.hqCan("hq.tiles.add"),
                  !pins.isPinned(profile: context.profile, value: path), !paths.contains(path) else { continue }
            paths.append(path)
        }
        guard (1...12).contains(paths.count) else { return nil }
        let label = paths.count == 1 ? "Add to Tiles" : "Add \(paths.count) to Tiles"
        return UIAction(title: label, image: UIImage(systemName: "rectangle.grid.2x2")) { [weak self] _ in
            self?.hqAddTiles(paths, mac: mac, context: context)
        }
    }

    private func hqAddTiles(_ paths: [String], mac: OpenClawGatewayClient, context: MediaContext) {
        let pins = ArtifactPins.of(accountId: context.accountId)
        let page = dashboardPlacement?.page ?? pins.currentPage, size = dashboardPlacement?.size, title = session.title
        Task { [weak self] in
            var added: [ArtifactPin] = []
            do {
                for path in paths {
                    let value = try await mac.hqTile(from: path, chat: context.storedSessionId)
                    guard !pins.isPinned(profile: context.profile, value: value), !added.contains(where: { $0.value == value }) else { continue }
                    var pin = ArtifactPin(kind: .file, value: value, label: (path as NSString).lastPathComponent, profile: context.profile,
                                          sessionId: context.storedSessionId ?? "", sessionTitle: title)
                    pin.page = pins.pages.contains { $0.id == page } ? page : nil
                    pin.size = size
                    added.append(pin)
                }
            } catch {
                guard let self else { return }
                PagesHaptics.error()
                var words = HQMacWords.reason(error)
                if case .onMac(let said)? = error as? MediaLoadError { words = said }
                PagesHUD.show(hqText("Couldn’t add this tile"), detail: words, symbol: "exclamationmark.triangle", from: self)
                return
            }
            guard let self else { return }
            guard added.isEmpty || pins.pinDashboard(added) else {
                PagesHaptics.error()
                PagesHUD.show(PinActions.fullWords, detail: PinActions.fullDetail, symbol: "pin.slash", from: self)
                return
            }
            for pin in added { DashboardReading.allow(pin, account: context.accountId) }
            dashboardPlacement = nil
            PagesHaptics.success()
            PagesHUD.show(added.isEmpty ? hqText("Already in Tiles") : hqText("Added to Tiles"), symbol: "checkmark", from: self)
        }
    }
}
