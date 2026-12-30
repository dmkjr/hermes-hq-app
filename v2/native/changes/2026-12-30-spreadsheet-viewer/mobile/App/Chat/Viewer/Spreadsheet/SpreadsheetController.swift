import UIKit

/// A spreadsheet opened from a chat, Files or a task, as a page of the app. Quick Look drew it as a small white printed
/// page. Here the words are the size of a message, the headings and the first column stay in place, the workbook's tabs
/// are at the bottom, and a tap on a cell shows all of it. The Bot can be asked about what is on the screen.
final class SpreadsheetController: UIViewController {
    private let book: SheetBook
    private let file: URL
    private var held: MediaStore.Preview?
    /// Opens the file in Quick Look, which draws charts and pictures.
    private let original: @MainActor (UIViewController) -> Void
    private var ask: (botName: String?, path: String, send: (String, String) -> Void)?

    private let grid = SheetGridView()
    private let foot = UIStackView()
    private let card = SheetCellCard()
    private let tabs = SheetTabs()
    private let spinner = UIActivityIndicatorView(style: .medium)
    private var askBar: ArtifactAskBar?
    private var pages: [Int: SheetPage] = [:]
    private var shownTab: Int
    private var reading: Task<Void, Never>?
    private var laying: Task<Void, Never>?
    private var laid: (tab: Int, request: SheetLayout.Request)?
    /// Every column across the screen, by tab.
    private var fits: Set<Int> = []
    private lazy var finder = UIFindInteraction(sessionDelegate: self)
    private lazy var moreItem = UIBarButtonItem(image: UIImage(systemName: "ellipsis"), menu: nil)

    static func opens(_ url: URL) -> Bool { SheetBook.reads(url) }

    /// Shows the file over `presenter`, or runs `fallback` for a workbook that can't be read here.
    static func present(_ url: URL, from presenter: UIViewController, gateway: (path: String, context: MediaContext)? = nil,
                        preview: MediaStore.Preview? = nil, fallback: @escaping @MainActor (UIViewController) -> Void) {
        Task { @MainActor [weak presenter] in
            let book = await SheetBook.open(url)
            guard let presenter, presenter.viewIfLoaded?.window != nil else { return }
            guard let book else {
                AppLog.trace("chatui", "spreadsheet could not be read, Quick Look instead")
                fallback(presenter)
                return
            }
            let page = SpreadsheetController(book: book, file: url, original: fallback)
            page.held = preview
            if let gateway {
                let source = FilePreviewPresenter.pageSource(gateway.path, gateway.context, from: presenter)
                if let send = source.comment { page.ask = (source.botName, gateway.path, send) }
            }
            let sheet = ChatSheet.wrap(page, title: url.deletingPathExtension().lastPathComponent, detents: [.large()])
            SheetStyle.widen(sheet, to: 1_180, from: presenter)
            AppLog.trace("chatui", "spreadsheet opened: \(book.tabs.count) tabs")
            presenter.present(sheet, animated: true)
        }
    }

    init(book: SheetBook, file: URL, original: @escaping @MainActor (UIViewController) -> Void) {
        self.book = book
        self.file = file
        self.original = original
        shownTab = book.first
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    isolated deinit { reading?.cancel(); laying?.cancel() }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = ChatPalette.page
        view.accessibilityIdentifier = "sheet.page"
        grid.translatesAutoresizingMaskIntoConstraints = false
        grid.picked = { [weak self] in self?.picked($0) }
        view.addSubview(grid)
        view.addInteraction(finder)
        spinner.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(spinner)

        foot.axis = .vertical
        foot.spacing = 8
        foot.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(foot)
        card.isHidden = true
        card.close = { [weak self] in self?.grid.pick(nil); self?.picked(nil) }
        card.showRow = { [weak self] in self?.showRow() }
        foot.addArrangedSubview(card)
        if book.tabs.count > 1 {
            tabs.show(book.tabs.map(\.name), selected: shownTab)
            tabs.picked = { [weak self] in self?.open($0) }
            foot.addArrangedSubview(tabs)
        }
        if let ask {
            let bar = ArtifactAskBar(botName: ask.botName)
            bar.onSend = { [weak self] in self?.send($0) }
            foot.addArrangedSubview(bar)
            askBar = bar
        }

        let safe = view.safeAreaLayoutGuide
        let fill = foot.widthAnchor.constraint(equalTo: safe.widthAnchor, constant: -24)
        fill.priority = UILayoutPriority(999)
        let keyboard = foot.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor, constant: -8)
        keyboard.priority = UILayoutPriority(999)
        NSLayoutConstraint.activate([
            grid.topAnchor.constraint(equalTo: safe.topAnchor),
            grid.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            grid.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
            grid.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            spinner.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: safe.centerYAnchor),
            foot.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
            foot.widthAnchor.constraint(lessThanOrEqualToConstant: 680),
            foot.bottomAnchor.constraint(lessThanOrEqualTo: safe.bottomAnchor, constant: -8),
            fill, keyboard,
        ])

        let find = UIBarButtonItem(image: UIImage(systemName: "magnifyingglass"), primaryAction: UIAction { [weak self] _ in self?.findInSheet() })
        find.accessibilityLabel = hqText("Find in Sheet")
        find.accessibilityIdentifier = "sheet.find"
        moreItem.accessibilityLabel = hqText("Spreadsheet Options")
        moreItem.accessibilityIdentifier = "sheet.more"
        navigationItem.rightBarButtonItems = [moreItem, find]
        askBar?.followPageInputs(in: nil, visible: [], hidden: [])
        refreshMenu()
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self, UITraitLegibilityWeight.self]) { (page: SpreadsheetController, _) in
            page.lay()
        }
        open(shownTab)
    }

    override var canBecomeFirstResponder: Bool { true }

    override var keyCommands: [UIKeyCommand]? {
        [UIKeyCommand(title: hqText("Find in Sheet"), action: #selector(findInSheet), input: "f", modifierFlags: .command)]
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        let covered = foot.arrangedSubviews.allSatisfy(\.isHidden) ? view.safeAreaInsets.bottom : max(0, view.bounds.maxY - foot.frame.minY)
        grid.bottomInset = covered + 12
        lay()
    }

    // MARK: Tabs

    private func open(_ index: Int) {
        shownTab = index
        tabs.select(index)
        grid.pick(nil)
        picked(nil)
        finder.dismissFindNavigator()
        contentUnavailableConfiguration = nil
        reading?.cancel()
        if pages[index] != nil { shown(); return }
        grid.alpha = 0.35
        let book = book
        reading = Task { [weak self] in
            // A tab that is read at once shows no spinner.
            let wait = Task { @MainActor [weak self] in
                try await Task.sleep(for: .milliseconds(200))
                self?.spinner.startAnimating()
            }
            let page = await book.page(index)
            wait.cancel()
            guard let self, !Task.isCancelled, self.shownTab == index else { return }
            self.pages[index] = page ?? SheetPage(name: book.tabs[index].name)
            self.shown()
        }
    }

    private func shown() {
        spinner.stopAnimating()
        guard let page = pages[shownTab] else { return }
        navigationItem.subtitle = subtitle(page)
        refreshMenu()
        laid = nil
        guard !page.isEmpty else {
            grid.isHidden = true
            var empty = UIContentUnavailableConfiguration.empty()
            empty.image = UIImage(systemName: page.hasDrawings ? "chart.bar.xaxis" : "tablecells")
            empty.text = hqText(page.hasDrawings ? "This sheet only has charts or pictures" : "This sheet is empty")
            if page.hasDrawings {
                var button = UIButton.Configuration.bordered()
                button.title = hqText("Show Original")
                empty.button = button
                empty.buttonProperties.primaryAction = UIAction { [weak self] _ in self?.showOriginal() }
            }
            contentUnavailableConfiguration = empty
            return
        }
        grid.isHidden = false
        lay()
    }

    private func subtitle(_ page: SheetPage) -> String? {
        guard !page.isEmpty else { return nil }
        let rows = page.rows.count - page.header.upperBound, columns = page.columns.count
        let first = page.isCut ? "First \(rows.formatted()) rows" : "\(rows.formatted()) \(rows == 1 ? "row" : "rows")"
        return "\(first) · \(columns) \(columns == 1 ? "column" : "columns")"
    }

    /// Sizes the columns for this width, away from the main thread.
    private func lay() {
        guard let page = pages[shownTab], !page.isEmpty, grid.bounds.width > 0 else { return }
        let request = SheetLayout.Request(width: grid.bounds.width, ink: SheetInk(SheetGridView.bodyFont), bold: SheetInk(SheetGridView.boldFont),
                                          fits: fits.contains(shownTab))
        guard laid?.tab != shownTab || laid?.request != request else { return }
        let isNew = laid?.tab != shownTab, index = shownTab
        laid = (shownTab, request)
        laying?.cancel()
        // A short sheet is ready before the page is on the screen.
        if page.rows.count * page.columns.count < 6_000 {
            grid.show(page, layout: SheetLayout(page, request), keepsPlace: !isNew)
            grid.alpha = 1
            return
        }
        laying = Task { [weak self] in
            let made = await Task.detached(priority: .userInitiated) { SheetLayout(page, request) }.value
            guard let self, !Task.isCancelled, self.shownTab == index else { return }
            self.spinner.stopAnimating()
            self.grid.show(page, layout: made, keepsPlace: !isNew)
            self.grid.alpha = 1
        }
    }

    // MARK: A cell

    private func picked(_ place: SheetGridView.Place?) {
        guard let page = pages[shownTab], let place, let cell = page.rows[place.row].cell(place.column) else {
            guard !card.isHidden else { return }
            card.isHidden = true
            view.setNeedsLayout()
            return
        }
        let isHead = page.header.contains(place.row), heading = isHead ? nil : page.heading(place.column)
        let label = page.label(place.row).flatMap { $0 == cell.text ? nil : $0 }
        let name = isHead ? hqText("Heading") : [label, heading].compactMap { $0 }.joined(separator: " · ")
        card.show(name: name, reference: page.reference(row: place.row, column: place.column), text: cell.text, formula: cell.formula, hasRow: !isHead)
        card.isHidden = false
        view.layoutIfNeeded()
        viewDidLayoutSubviews()
        grid.reveal(place, animated: true)
        UIAccessibility.post(notification: .layoutChanged, argument: card)
    }

    private func showRow() {
        guard let page = pages[shownTab], let place = grid.selection else { return }
        let detail = SheetRowController(page: page, row: place.row)
        detail.moved = { [weak self] row in
            let next = SheetGridView.Place(row: row, column: place.column)
            self?.grid.pick(next)
            self?.picked(next)
        }
        navigationItem.backButtonDisplayMode = .minimal
        navigationController?.pushViewController(detail, animated: true)
    }

    // MARK: Asking

    private func send(_ question: String) {
        guard let ask else { return }
        let name = file.lastPathComponent
        var (text, display) = ArtifactAskBar.message(question, file: name, path: ask.path, isPage: false)
        if let page = pages[shownTab] { text += "\n" + Self.context(page, selection: grid.selection) }
        ask.send(text, display)
        let bot = (ask.botName ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        HQToast.show("Sent to \(bot.isEmpty ? "bot" : bot)", in: self, lift: max(0, view.bounds.maxY - foot.frame.minY - view.safeAreaInsets.bottom + 8),
                     identifier: "artifact.ask.sent")
    }

    /// What the person was looking at, so "why is this so low?" can be answered.
    static func context(_ page: SheetPage, selection: SheetGridView.Place?) -> String {
        var words = "(Viewing the sheet “\(page.name)”"
        if let selection, let cell = page.rows[selection.row].cell(selection.column) {
            let label = [page.label(selection.row), page.header.contains(selection.row) ? nil : page.heading(selection.column)].compactMap { $0 }
                .filter { $0 != cell.text }.joined(separator: ", ")
            words += ", cell \(page.reference(row: selection.row, column: selection.column))"
            words += (label.isEmpty ? "" : " [\(label)]") + ": \(cell.text.prefix(300))"
        }
        return words + ")"
    }

    // MARK: The menu

    private func refreshMenu() {
        let page = pages[shownTab]
        let share = UIAction(title: hqText("Share…"), image: UIImage(systemName: "square.and.arrow.up")) { [weak self] _ in self?.share() }
        share.accessibilityIdentifier = "sheet.share"
        let copy = UIAction(title: hqText("Copy Sheet"), image: UIImage(systemName: "doc.on.doc"),
                            attributes: page?.isEmpty == false ? [] : .disabled) { [weak self] _ in
            guard let self, let page = self.pages[self.shownTab] else { return }
            UIPasteboard.general.string = page.plain
            HQToast.show(hqText("Copied"), in: self, lift: self.grid.bottomInset - self.view.safeAreaInsets.bottom)
        }
        let fit = UIAction(title: hqText("Fit Columns to Screen"), image: UIImage(systemName: "arrow.left.and.right.square"),
                           state: fits.contains(shownTab) ? .on : .off) { [weak self] _ in
            guard let self else { return }
            if self.fits.remove(self.shownTab) == nil { self.fits.insert(self.shownTab) }
            self.laid = nil
            self.lay()
            self.refreshMenu()
        }
        let look = UIAction(title: hqText("Show Original"), subtitle: page?.hasDrawings == true ? hqText("With charts and pictures") : nil,
                            image: UIImage(systemName: "doc.text.magnifyingglass")) { [weak self] _ in self?.showOriginal() }
        look.accessibilityIdentifier = "sheet.original"
        moreItem.menu = UIMenu(children: [
            UIMenu(options: .displayInline, children: [share, copy]),
            // Read as the menu opens: the question field may have been hidden or shown since.
            UIDeferredMenuElement.uncached { [weak self] done in done((self?.canFit == true ? [fit] : []) + [look] + [self?.askBar?.moreAction].compactMap { $0 }) },
        ])
    }

    /// A sheet too wide to read all at once has pinching instead.
    private var canFit: Bool { grid.canFit || fits.contains(shownTab) }

    private func showOriginal() { original(self) }

    private func share() {
        let sheet = UIActivityViewController(activityItems: [file], applicationActivities: nil)
        let held = held
        sheet.completionWithItemsHandler = { _, _, _, _ in withExtendedLifetime(held) {} }
        sheet.popoverPresentationController?.barButtonItem = moreItem
        present(sheet, animated: true)
    }

    // MARK: Finding

    @objc private func findInSheet() {
        guard pages[shownTab]?.isEmpty == false else { return }
        grid.pick(nil)
        picked(nil)
        finder.presentFindNavigator(showingReplace: false)
    }

    fileprivate func matches(_ words: String) -> [SheetGridView.Place] {
        guard let page = pages[shownTab], !words.isEmpty else { return [] }
        return page.rows.enumerated().flatMap { index, row in
            row.cells.filter { $0.text.range(of: words, options: [.caseInsensitive, .diacriticInsensitive]) != nil }
                .map { SheetGridView.Place(row: index, column: $0.column) }
        }
    }

    fileprivate func show(found: [SheetGridView.Place], at index: Int?) {
        grid.highlight(Set(found))
        let place = index.map { found[$0] }
        grid.pick(place)
        if let place { grid.reveal(place, animated: true) }
    }
}

extension SpreadsheetController: UIFindInteractionDelegate {
    func findInteraction(_ interaction: UIFindInteraction, sessionFor view: UIView) -> UIFindSession? { SheetFindSession(self) }

    func findInteraction(_ interaction: UIFindInteraction, didEnd session: UIFindSession) { show(found: [], at: nil) }
}

/// The system's own find bar, over the sheet's cells.
private final class SheetFindSession: UIFindSession {
    private weak var page: SpreadsheetController?
    private var found: [SheetGridView.Place] = []
    private var at: Int?

    init(_ page: SpreadsheetController) {
        self.page = page
        super.init()
        searchResultDisplayStyle = .currentAndTotal
    }

    override var resultCount: Int { found.count }
    override var highlightedResultIndex: Int { at ?? NSNotFound }

    override func performSearch(query: String, options: UITextSearchOptions?) {
        found = page?.matches(query) ?? []
        at = found.isEmpty ? nil : 0
        page?.show(found: found, at: at)
    }

    override func highlightNextResult(in direction: UITextStorageDirection) {
        guard let now = at, !found.isEmpty else { return }
        at = (now + (direction == .forward ? 1 : found.count - 1)) % found.count
        page?.show(found: found, at: at)
    }

    override func invalidateFoundResults() { found = []; at = nil; page?.show(found: [], at: nil) }
}
