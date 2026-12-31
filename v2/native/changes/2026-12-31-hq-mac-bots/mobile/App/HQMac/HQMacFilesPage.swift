// ⋯ › Files in a chat with a Bot on the person's own Mac.

import SwiftUI
import UIKit

struct HQMacFilesPage: View {
    @State private var model: HQMacFilesModel
    let open: (HQMacFile, FilePreviewPresenter.Delivery) -> Void
    /// Nil on a page with a way back.
    let close: (() -> Void)?
    /// The Bot by its name, where the files of several stand together.
    let named: (String) -> String?

    init(model: HQMacFilesModel, open: @escaping (HQMacFile, FilePreviewPresenter.Delivery) -> Void, named: @escaping (String) -> String? = { _ in nil },
         close: (() -> Void)? = nil) {
        self.named = named
        _model = State(initialValue: model)
        self.open = open
        self.close = close
    }

    static func present(_ live: LiveChatSession, from screen: UIViewController?) {
        guard let screen, let files = live.hqFiles else { return }
        let context = live.mediaContext
        let navigation = UINavigationController()
        let page = HQMacFilesPage(model: HQMacFilesModel { try await files.list() }, open: { [weak navigation] file, delivery in
            guard let navigation else { return }
            if case .share = delivery {
                FilePreviewPresenter.shared.shareFile(path: file.path, name: file.name, context: context, from: navigation, row: nil)
            } else {
                FilePreviewPresenter.shared.open(path: file.path, name: file.name, context: context, from: navigation, row: nil)
            }
        }, close: { [weak navigation] in navigation?.dismiss(animated: true) })
        navigation.viewControllers = [UIHostingController(rootView: page)]
        SheetStyle.apply(navigation, from: screen, detents: [.medium(), .large()])
        navigation.sheetPresentationController?.hqGlassPage()
        (MenusSheet.top(screen) ?? screen).present(navigation, animated: true)
    }

    /// The files of these Bots, from all their chats.
    static func page(_ mac: HQMacBots, named: @escaping (String) -> String? = { _ in nil }, bots: @escaping () -> [String]) -> UIViewController {
        weak var shown: UIViewController?
        let page = UIHostingController(rootView: HQScaledRoot(HQMacFilesPage(model: HQMacFilesModel { try await mac.files(of: bots()) }, open: { file, delivery in
            guard let shown else { return }
            let context = MediaContext(accountId: mac.client.account.id, profile: OpenClawTranslation.agentId(fromSessionKey: file.chat),
                                       storedSessionId: file.chat)
            if case .share = delivery {
                FilePreviewPresenter.shared.shareFile(path: file.path, name: file.name, context: context, from: shown, row: nil)
            } else {
                FilePreviewPresenter.shared.open(path: file.path, name: file.name, context: context, from: shown, row: nil)
            }
        }, named: named)))
        shown = page
        page.title = hqText("Files")
        page.navigationItem.largeTitleDisplayMode = .never
        return page
    }

    var body: some View {
        List {
            Section {
                ForEach(model.files, id: \.self) { row($0) }
            } footer: {
                if model.more { Text(hqText("Older files are on your Mac.")).accessibilityIdentifier("hq-mac.files.more") }
            }
        }
        .hqGroupedPage()   // [desktoplook] the page follows the skin
        .overlay { if model.files.isEmpty { empty } }
        .navigationTitle(hqText("Files"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar { if let close { ToolbarItem(placement: .confirmationAction) { Button(hqText("Done"), action: close) } } }
        .refreshable { await model.load() }
        .task { await model.load() }
    }

    @ViewBuilder private var empty: some View {
        if let problem = model.problem {
            ContentUnavailableView {
                Label(hqText("Couldn’t load the files"), systemImage: "exclamationmark.triangle")
            } description: { Text(problem) } actions: {
                Button(hqText("Try Again")) { Task { await model.load() } }.accessibilityIdentifier("hq-mac.files.retry")
            }
        } else if model.loaded {
            ContentUnavailableView(hqText("No files yet"), systemImage: "doc",
                                   description: Text(hqText("Files you send, and files the Bot makes or names, show here.")))
        } else {
            ProgressView()
        }
    }

    private func row(_ file: HQMacFile) -> some View {
        Button { open(file, .open) } label: {
            HStack(spacing: 12) {
                Image(systemName: file.picture ? "photo" : MediaKinds.glyph(MediaKinds.kind(ofName: file.name)))
                    .foregroundStyle(Color.hqLabel2).frame(width: 28)
                VStack(alignment: .leading, spacing: 2) {
                    Text(file.name).foregroundStyle(Color.hqLabel).lineLimit(2)
                    Text(([named(OpenClawTranslation.agentId(fromSessionKey: file.chat))].compactMap { $0 } + [Self.detail(file)]).joined(separator: " · ")).font(Font.hq(.footnote)).foregroundStyle(Color.hqLabel2)
                }
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(file.blocked != nil)
        .contextMenu {
            if file.blocked == nil {
                Button { open(file, .open) } label: { Label(hqText("Open"), systemImage: "eye") }
                Button { open(file, .share) } label: { Label(hqText("Share…"), systemImage: "square.and.arrow.up") }
            }
        }
        .accessibilityIdentifier("hq-mac.file")
    }

    static func detail(_ file: HQMacFile) -> String {
        if let blocked = file.blocked { return blocked }
        let kind = switch file.kind {
        case .made: hqText("Made by the Bot")
        case .named: hqText("Named by the Bot")
        case .sent: hqText("Sent by you")
        }
        return ([kind, ByteCountFormatter.string(fromByteCount: file.size, countStyle: .file)]
            + [file.at.map { $0.formatted(.relative(presentation: .named)) }].compactMap { $0 }).joined(separator: " · ")
    }
}

@MainActor @Observable final class HQMacFilesModel {
    private(set) var files: [HQMacFile] = []
    private(set) var more = false
    private(set) var loaded = false
    private(set) var problem: String?
    private let read: () async throws -> (files: [HQMacFile], more: Bool)

    init(_ read: @escaping () async throws -> (files: [HQMacFile], more: Bool)) { self.read = read }

    func load() async {
        do {
            (files, more) = try await read()
            problem = nil
        } catch is CancellationError {
            return
        } catch {
            problem = (error as? MediaLoadError)?.fileMessage ?? HQMacWords.reason(error)
        }
        loaded = true
    }
}
