import SwiftUI

extension HQMacBotEditorModel {
    var canUseOutline: Bool { isNew && state == .ready && !saving && !stale && mac.canCreate }

    func useOutline(_ draft: HQMacBotOutline) -> Bool {
        guard canUseOutline, let fields = draft.reviewed else { return false }
        name = fields.name
        instructions = fields.instructions
        return true
    }
}

/// The sheet keeps its own edits, so cancelling leaves even a half-typed manual Bot intact.
struct HQMacBotDescription: View {
    let model: HQMacBotEditorModel
    @State private var open = false
    @State private var request = ""
    @State private var draft: HQMacBotOutline?
    @State private var reviewing = false
    @FocusState private var writing: Bool

    var body: some View {
        Button(hqText("Describe your Bot")) { open = true }
            .disabled(!model.canUseOutline)
            .accessibilityIdentifier("hq-bot.describe")
            .sheet(isPresented: $open) {
                NavigationStack {
                    descriptionForm
                        .navigationDestination(isPresented: $reviewing) {
                            if let outline = Binding($draft) { review(outline) }
                        }
                }
            }
    }

    private var descriptionForm: some View {
        Form {
            Section {
                TextField(hqText("Turn my meeting notes into a list of decisions and next steps. Keep it short."), text: $request, axis: .vertical)
                    .lineLimit(4...12)
                    .foregroundStyle(Color.hqLabel)
                    .focused($writing)
                    .accessibilityLabel(hqText("What should this Bot help with?"))
                    .accessibilityIdentifier("hq-bot.description")
                    .onChange(of: request) { draft = nil }
            } header: { HQSectionLabel { Text(hqText("What should this Bot help with?")) } }
            footer: { HQSectionFooter {
                if request.utf16.count > HQMacBotOutline.descriptionLimit {
                    Text(hqText("Keep the description to 2,000 characters or fewer.")).foregroundStyle(Color.hqRed)
                } else {
                    Text(hqText("HQ drafts on this device without sending a message or using a model."))
                }
            } }
            Section {
                Button(hqText("Review draft")) {
                    if draft == nil { draft = HQMacBotOutline(request) }
                    reviewing = draft != nil
                }
                .disabled(!model.canUseOutline || !HQMacBotOutline.canDescribe(request))
                .accessibilityIdentifier("hq-bot.review")
            }
        }
        .hqGroupedPage()
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle(hqText("Describe your Bot"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { ToolbarItem(placement: .cancellationAction) { Button(hqText("Cancel")) { open = false } } }
        .onAppear { writing = true }
    }

    private func review(_ outline: Binding<HQMacBotOutline>) -> some View {
        Form {
            if !model.name.isEmpty || !model.instructions.isEmpty {
                Section { Text(hqText("Using this draft replaces the name and instructions in the form.")) }
            }
            Section {
                TextField(hqText("Name"), text: outline.name)
                    .textInputAutocapitalization(.words)
                    .accessibilityIdentifier("hq-bot.draft-name")
            } header: { HQSectionLabel { Text(hqText("Name")) } }
            Section {
                TextField(hqText("Purpose"), text: outline.purpose, axis: .vertical)
                    .lineLimit(2...8)
                    .accessibilityIdentifier("hq-bot.draft-purpose")
            } header: { HQSectionLabel { Text(hqText("Purpose")) } }
            Section {
                TextField(hqText("Instructions"), text: outline.instructions, axis: .vertical)
                    .lineLimit(4...12)
                    .accessibilityIdentifier("hq-bot.draft-instructions")
            } header: { HQSectionLabel { Text(hqText("Instructions")) } } footer: { HQSectionFooter {
                if outline.wrappedValue.name.utf16.count > 80 {
                    Text(hqText("Use a bot name between 1 and 80 characters.")).foregroundStyle(Color.hqRed)
                } else if outline.wrappedValue.reviewed == nil {
                    Text(hqText("Enter a name and keep the purpose and instructions together between 1 and 20,000 characters.")).foregroundStyle(Color.hqRed)
                } else {
                    Text(hqText("The purpose goes at the start of the instructions. You can still edit both before creating the Bot."))
                }
            } }
        }
        .hqGroupedPage()
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle(hqText("Review Bot draft"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button(hqText("Use draft")) {
                    if model.useOutline(outline.wrappedValue) {
                        open = false
                        reviewing = false
                    }
                }
                .disabled(!model.canUseOutline || outline.wrappedValue.reviewed == nil)
                .accessibilityIdentifier("hq-bot.use-draft")
            }
        }
    }
}
