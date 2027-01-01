// Runs what `HQMacCommand` read, typed or picked from the list.

import UIKit

extension HQMacCommand {
    /// True: the words were a command of this app and don't go to the Bot.
    @MainActor static func run(_ text: String, in screen: ChatViewController, files: Bool) -> Bool {
        guard let command = read(text), let live = screen.session as? LiveChatSession, let menus = screen.menus else { return false }
        func back(_ why: String) {
            screen.composer.text = text
            screen.showNotice(why)
        }
        if files {
            back(hqText("Send files and commands separately."))
            return true
        }
        switch command {
        case .alone(let name): back(HQMacWords.fill("%@ takes no other words.", name))
        case .new: if menus.host?.newChatEnabled(for: live) == true { menus.startNewChat() } else { back(hqText("Couldn’t start a new chat. Try again.")) }
        case .model: menus.presentModelSheet(query: nil)
        case .stop: if live.isRunning { live.stop() } else { screen.showNotice(hqText("No reply is running.")) }
        case .help: screen.presentCommandsSheet()
        case .startOver: screen.showNotice(hqText("Start a new chat with /new to start fresh. Notes your Bot saved stay."))
        }
        return true
    }
}
