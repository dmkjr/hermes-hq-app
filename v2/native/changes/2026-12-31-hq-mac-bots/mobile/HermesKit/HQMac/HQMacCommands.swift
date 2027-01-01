// The few commands a chat with a Bot on the person's own Mac takes: the ones HQ for desktop has there. They act on this
// app; anything else that starts with a slash goes to the Bot as written.

import Foundation

nonisolated enum HQMacCommand: Equatable, Sendable {
    case new, model, stop, help, startOver
    /// It was typed with more words than it takes.
    case alone(String)

    /// Nil: an ordinary message.
    static func read(_ text: String) -> HQMacCommand? {
        let words = text.split(maxSplits: 1, whereSeparator: \.isWhitespace)
        guard let name = words.first?.lowercased() else { return nil }
        let command: HQMacCommand
        switch name {
        case "/new": command = .new
        case "/model": command = .model
        case "/stop": command = .stop
        case "/", "/help", "/commands": command = .help
        case "/reset", "/clear": command = .startOver
        default: return nil
        }
        return words.count > 1 ? name == "/" ? nil : .alone(name) : command
    }

    static var catalog: CommandsCatalog {
        var catalog = CommandsCatalog(), commands = OpenClawCommands([])
        commands.sections = [.init(title: hqText("Chat"), rows: [
            .init(command: "/new", description: hqText("Start a new chat"), skill: false, aliases: []),
            .init(command: "/model", description: hqText("Choose a model for this chat"), skill: false, aliases: []),
            .init(command: "/stop", description: hqText("Stop the current reply"), skill: false, aliases: []),
            .init(command: "/help", description: hqText("Show available chat commands"), skill: false, aliases: ["/commands"]),
        ])]
        catalog.openClaw = commands
        return catalog
    }
}
