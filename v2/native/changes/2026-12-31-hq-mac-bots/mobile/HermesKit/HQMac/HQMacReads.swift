// What a page or a chat opens from the person's own Mac: a file of a chat, a file of a task, or a tile. Each is asked
// for by its own name, never by a place on the Mac.

import Foundation

nonisolated struct HQMacReads: FileDownloads {
    let mac: OpenClawGatewayClient
    let chat: String?

    init?(_ client: (any GatewayClient)?, chat: String?) {
        guard let mac = client as? OpenClawGatewayClient, mac.account.isHQ else { return nil }
        self.mac = mac
        self.chat = chat
    }

    func download(_ path: String, query: [URLQueryItem], to file: URL, ceiling: Int64, priority: Float,
                  progress: (@Sendable (_ received: Int64, _ expected: Int64) -> Void)?) async throws -> HTTPURLResponse {
        let place = query.first { $0.name == "path" }?.value ?? ""
        do {
            if let of = HQMacTasks.file(place) {
                try await HQMacFiles.read(mac, "tasks.file.read", ["id": .string(of.task), "item": .string(of.item)], to: file, ceiling: ceiling, progress)
            } else if let tile = HQMacTiles.id(place) {
                try await HQMacFiles.read(mac, "hq.tiles.read", ["id": .string(tile)], to: file, ceiling: ceiling, progress)
            } else if let files = HQMacFiles(mac, chat: chat) {
                return try await files.download(path, query: query, to: file, ceiling: ceiling, priority: priority, progress: progress)
            } else { throw MediaLoadError.notFound }
            return HTTPURLResponse()
        } catch let error as MediaLoadError {
            throw error
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as RPCError where error.openClaw?.code == "NOT_FOUND" {
            throw MediaLoadError.notFound
        } catch let error as RPCError where error.isNotConnected || error.isConnectionLost || error.isTimeout {
            throw MediaLoadError.unreachable   // the copy on this phone still opens
        } catch {
            throw MediaLoadError.onMac(HQMacWords.reason(error))
        }
    }
}
