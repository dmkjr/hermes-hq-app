// The Bots list for Bots on the person's Mac. The Mac keeps the Bots; their pins, sections, order and what is hidden are
// this device's own, so organising works while the Mac is away too.

import Foundation

extension BotStore {
    /// nil for every other account.
    var mac: HQMacBots? { HQMacBots(client) }

    /// Pin, hide, file: kept here, nothing is sent.
    func writeMacMeta(_ name: String, patch: (PinnedSection.Meta) -> PinnedSection.Patch?) -> PinnedSection.Meta? {
        let before = currentMeta(name)
        guard let change = patch(before), !change.isEmpty else { return nil }
        let next = PinnedSection.apply(change, to: before)
        setLocalMeta(name, next)
        return next
    }

    /// The Mac's list is complete. A Bot that is not in it any more was deleted there or on another device, and a new one
    /// can get its id: it starts without the old one's pin, section and dots.
    func hqForgetGone(_ listed: [RosterProfile], fenced: Set<String>) {
        guard account.isHQ, !listed.isEmpty else { return }
        let here = Set(listed.map(\.name)).union(fenced).union(editing.createdRows.keys)
        for name in Set(device.meta.keys).union(device.pinOrder) where !here.contains(name) {
            device.meta[name] = nil
            device.pinOrder.removeAll { $0 == name }
            device.unread.baselines[name] = nil
            device.unread.markers[name] = nil
            device.headOverlay?[name] = nil
        }
    }

    /// The Mac says its Bots changed: the list is read at once, so a name or a model is right wherever it stands.
    func hqBotsMoved() {
        guard account.isHQ else { return }
        Task { [weak self] in
            if self?.isRefreshing == true { await self?.refresh() }   // the read under way began before the news
            await self?.refresh()
        }
    }

    func duplicateMacBot(_ mac: HQMacBots, name base: String, display: String) async throws -> String {
        let title = "Couldn’t Duplicate \(display)"
        guard mac.canDuplicate(base) else { throw BotWriteError(title: title, reason: hqText("Do this on your Mac.")) }
        let copy: String
        do { copy = try await mac.duplicate(base) } catch {
            throw BotWriteError(title: title, reason: HQMacWords.reason(error))
        }
        // Filed where the original is. Its name and face come from the Mac.
        var meta = Self.duplicateMeta(currentMeta(base))
        meta["title"] = nil
        if !meta.isEmpty { setLocalMeta(copy, meta) }
        await refresh()
        return copy
    }

    func deleteMacBot(_ mac: HQMacBots, name: String, display: String) async throws {
        let title = "Couldn’t Delete \(display)"
        guard mac.canDelete(name) else { throw BotWriteError(title: title, reason: hqText("Do this on your Mac.")) }
        do { try await mac.delete(name) } catch {
            throw BotWriteError(title: title, reason: HQMacWords.reason(error))
        }
        forgetDeleted(name)
        Task { [weak self] in await self?.refresh() }
    }
}
