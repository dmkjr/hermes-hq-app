import UIKit

/// A local server can forward to another provider. Never promise a phone user
/// that a model runs locally on the basis of its name alone.
extension HQMacBotEditorModel {
    var sharingChoice: String? {
        guard let selected = change.model, !selected.isEmpty else { return nil }
        return selected
    }

    func reviewProvider(from page: UIViewController, save: @escaping @MainActor () -> Void) {
        guard canSave, page.presentedViewController == nil else { return }
        guard let choice = sharingChoice else { return save() }
        let recipient = pickedModel?.providerName ?? String(choice.prefix(while: { $0 != "/" }))
        let title = HQMacWords.fill("Use %@ for replies?", recipient)
        let detail = hqText("The model can receive messages, chat history, instructions, notes, files and connected app results. Data may leave your Mac and charges may apply.")
        let picked = pickedModel
        TextPrompt.confirm(title: title, message: choice + "\n\n" + detail, action: hqText("Continue"), from: page) { [weak self] in
            guard let self, canSave, sharingChoice == choice, pickedModel == picked else { return }
            save()
        }
    }
}
