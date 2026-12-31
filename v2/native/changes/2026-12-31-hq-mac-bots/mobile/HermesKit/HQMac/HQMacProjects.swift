// Projects of the Bots on the person's own Mac. There a project is a name chats are kept under, for every Bot, and no
// folder. The app knows a chat's project by its folder, so such a project is given one that exists nowhere. It is made
// here from the Mac's rows and taken off again before anything is sent. Nobody ever sees it.

import Foundation

nonisolated enum HQMacProjects {
    static let root = "/hq-projects/"
    /// "Take it out of its project", for what moves a chat to a folder.
    static let none = SessionProject(id: "", label: "", root: root, paths: [])

    /// A project the page shows, for a Bot whose own list is not read yet: it is the same one.
    static func project(key: String, label: String) -> SessionProject {
        SessionProject(id: id(folder: key) ?? "", label: label, root: key, paths: [key])
    }

    static func folder(_ id: String) -> String { root + id }

    static func id(folder: String?) -> String? {
        guard let folder, folder.hasPrefix(root) else { return nil }
        let id = folder.dropFirst(root.count).prefix { $0 != "/" }
        return id.isEmpty ? nil : String(id)
    }

    /// Only a Mac's row names one: OpenClaw's rows have no `projectId`.
    static func folder(of row: JSONValue) -> String? { row["projectId"]?.nonEmptyString.map(folder) }

    static func isMade(_ path: String) -> Bool { path.hasPrefix(root) }
    /// What may be shown or searched of a folder: nothing of a made-up one.
    static func shown(_ path: String) -> String { isMade(path) ? "" : path }

    /// The Mac's list as the app reads projects.
    static func tree(_ answer: JSONValue) -> JSONValue {
        ["projects": .array((answer["projects"]?.array ?? []).compactMap { row in
            guard let id = row["id"]?.nonEmptyString else { return nil }
            return ["id": .string(id), "label": row["name"] ?? .string(id), "path": .string(folder(id)), "sessionCount": row["chatCount"] ?? .null]
        })]
    }

    static func isGone(_ error: any Error) -> Bool { (error as? RPCError)?.openClaw?.code == "NOT_FOUND" }

    static var goneWords: String { hqText("This project was deleted.") }
    static var keptOutside: String { hqText("The project was deleted, so this chat is not in a project.") }
}

/// The Mac has one list of projects and the app asks for each Bot's: one question answers those that come together.
nonisolated final class HQMacProjectList: Sendable {
    private struct State {
        var changes = 0
        var asked: (at: ContinuousClock.Instant, task: Task<JSONValue, any Error>)?
        /// New chats whose project was deleted before the Mac made them.
        var outside: Set<String> = []
    }
    private let state = Locked(State())

    func read(_ ask: @escaping @Sendable () async throws -> JSONValue) async throws -> JSONValue {
        while true {
            let (task, change) = state.mutate { state -> (Task<JSONValue, any Error>, Int) in
                if let asked = state.asked, ContinuousClock.now - asked.at < .seconds(2) { return (asked.task, state.changes) }
                let task = Task { try await ask() }
                state.asked = (.now, task)
                return (task, state.changes)
            }
            do {
                let answer = try await task.value
                // Something changed while it was asked for, so this list can be the old one.
                if state.value.changes == change { return answer }
                try Task.checkCancellation()
            } catch {
                state.mutate { if $0.changes == change { $0.asked = nil } }
                throw error
            }
        }
    }

    func changed() { state.mutate { $0.asked = nil; $0.changes += 1 } }
    func leftOutside(_ chat: String) { state.mutate { _ = $0.outside.insert(chat) } }
    func takeOutside(_ chat: String) -> Bool { state.mutate { $0.outside.remove(chat) != nil } }
}

extension OpenClawGatewayClient {
    /// What the app asks about projects, in the Mac's words. Nil: not about projects.
    nonisolated func hqProjectsCall(_ method: String, _ params: JSONValue, timeout: Duration) async throws -> JSONValue? {
        guard account.isHQ else { return nil }
        switch method {
        case "projects.tree":
            guard hqCan("projects.list") else { return [:] }
            return HQMacProjects.tree(try await desk.projects.read { [weak self] in
                guard let self else { throw CancellationError() }
                return try await openClawRequest("projects.list", timeout: .seconds(20))
            })
        case "projects.list", "projects.project_sessions":
            return [:]   // who shares a project, and its chats by page: a Mac's project is every Bot's
        case "projects.create", "projects.update", "projects.delete":
            var sent: [String: JSONValue] = [:]
            for key in ["id", "name"] { sent[key] = params[key] }
            defer { desk.projects.changed() }
            let answer = try await openClawRequest(method, params: .object(sent), timeout: timeout)
            guard let made = answer["project"], let id = made["id"]?.nonEmptyString else { return answer }
            return ["project": ["id": .string(id), "name": made["name"] ?? .null, "primary_path": .string(HQMacProjects.folder(id))]]
        case "session.workspace.move":
            guard let key = params["session_key"]?.nonEmptyString else { return nil }
            let id = HQMacProjects.id(folder: params["cwd"]?.string)
            _ = try await openClawRequest("sessions.patch", params: ["key": .string(key), "projectId": id.map(JSONValue.string) ?? .null],
                                          timeout: timeout)
            desk.projects.changed()   // its count
            return ["cwd": id.map { .string(HQMacProjects.folder($0)) } ?? .string(HQMacProjects.root)]
        default:
            return nil
        }
    }

    /// `sessions.create` with the project a chat belongs to, never with a folder. A project deleted meanwhile does not
    /// keep the chat from being made.
    nonisolated func hqCreate(_ params: [String: JSONValue], provider: String?, timeout: Duration) async throws -> JSONValue {
        var params = params
        if let model = params["model"]?.string { params["model"] = .string(OpenClawTranslation.openClawModelRef(model: model, provider: provider)) }
        let project = HQMacProjects.id(folder: params.removeValue(forKey: "cwd")?.string)
        guard let project, hqCan("projects.list") else {
            return try await openClawRequest("sessions.create", params: .object(params), timeout: timeout)
        }
        var inside = params
        inside["projectId"] = .string(project)
        do {
            defer { desk.projects.changed() }
            return try await openClawRequest("sessions.create", params: .object(inside), timeout: timeout)
        } catch let error where HQMacProjects.isGone(error) {
            let made = try await openClawRequest("sessions.create", params: .object(params), timeout: timeout)
            if let key = made["key"]?.nonEmptyString { desk.projects.leftOutside(key) }
            return made
        }
    }

    nonisolated func hqProjectsChanged() {
        desk.projects.changed()
        hqYield("projects.changed", session: "", payload: [:])
    }
}

extension SessionStore {
    private var hqClient: OpenClawGatewayClient? { account.isHQ ? client as? OpenClawGatewayClient : nil }

    /// One call names or deletes a project for every Bot. False: not a Mac's account.
    func hqRenameProject(key: String, to name: String) async throws -> Bool {
        guard let client = hqClient else { return false }
        guard let id = HQMacProjects.id(folder: key), !name.isEmpty else { return true }
        _ = try await client.call("projects.update", ["id": .string(id), "name": .string(name)], timeout: .seconds(30))
        for bot in projectsByProfile.keys {
            for at in projectsByProfile[bot]!.indices where projectsByProfile[bot]![at].id == id { projectsByProfile[bot]![at].label = name }
        }
        return true
    }

    func hqDeleteProject(key: String) async throws -> Bool {
        guard let client = hqClient else { return false }
        guard let id = HQMacProjects.id(folder: key) else { return true }
        do {
            _ = try await client.call("projects.delete", ["id": .string(id)], timeout: .seconds(30))
        } catch let error where HQMacProjects.isGone(error) {}
        for bot in projectsByProfile.keys { projectsByProfile[bot]?.removeAll { $0.id == id } }
        return true
    }

    func hqCreateProject(name: String, profile: String) async throws -> SessionProject? {
        guard let client = hqClient else { return nil }
        let made = try await client.call("projects.create", ["name": .string(name)], timeout: .seconds(30))["project"]
        guard let id = made?["id"]?.nonEmptyString else { throw RPCError.notSent(.connectionChanged) }
        let folder = HQMacProjects.folder(id)
        let project = SessionProject(id: id, label: made?["name"]?.nonEmptyString ?? name, root: folder, paths: [folder], sessionCount: 0)
        for bot in Set(projectsByProfile.keys).union([profile]) where projectsByProfile[bot]?.contains(where: { $0.id == id }) != true {
            projectsByProfile[bot, default: []].append(project)
        }
        return project
    }

    /// Branch in New Chat: the whole chat, under a name the phone gives, so asking again makes no second one.
    func hqBranch(_ session: SessionSummary) async throws -> SessionBranch? {
        guard let client = hqClient else { return nil }
        let key = "agent:\(session.profile):hq-\(UUID().uuidString.lowercased())"
        let made = try await client.openClawRequest("sessions.branch", params: ["key": .string(session.id), "newKey": .string(key),
                                                                                       "label": .string(HQMac.branchName(session.title))],
                                                    timeout: .seconds(60))
        client.hqNote(made["key"]?.nonEmptyString ?? key, holds: made)
        Task { [weak self] in await self?.refresh() }
        return SessionBranch(storedId: made["key"]?.nonEmptyString ?? key, profile: session.profile)
    }

    var hqCanBranch: Bool { hqClient.map { $0.hqCan("sessions.branch") && !$0.desk.macReadOnly } == true }

    /// The Mac runs an HQ from before projects: a view of them chosen earlier would stay empty.
    func hqLeaveProjects() {
        guard hqClient?.openClawHandshake.isPopulated == true, !hqHasProjects,
              view.pills == .projects || view.groupBy == .project || !view.projectFilter.isEmpty else { return }
        setView {
            $0.pills = .bots
            if $0.groupBy == .project { $0.groupBy = .date }
            $0.projectFilter = []
        }
    }
}
