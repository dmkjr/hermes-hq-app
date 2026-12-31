import UIKit

/// A read-only grid for files opened from chat, Files or a task.
final class SpreadsheetController: UIViewController {
    private let book: SheetBook
    private let file: URL
    private var held: MediaStore.Preview?
    /// Opens the file in Quick Look, which draws charts and pictures.
    private let original: @MainActor (UIViewController) -> Void
    typealias QuestionTarget = (botName: String?, path: String, send: (String, String) -> Void)
    private let ask: QuestionTarget?

    private let grid = SheetGridView()
    private let foot = UIStackView()
    private let card = SheetCellCard()
    private let tabs = SheetTabs()
    private let formula = SheetFormulaBar()
    private let composer = UIStackView()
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
            var ask: QuestionTarget?
            if let gateway {
                let source = FilePreviewPresenter.pageSource(gateway.path, gateway.context, from: presenter)
                if let send = source.comment { ask = (source.botName, gateway.path, send) }
            }
            let page = SpreadsheetController(book: book, file: url, ask: ask, original: fallback)
            page.held = preview
            let sheet = ChatSheet.wrap(page, title: url.deletingPathExtension().lastPathComponent, detents: [.large()])
            SheetStyle.widen(sheet, to: 1_180, from: presenter)
            AppLog.trace("chatui", "spreadsheet opened: \(book.tabs.count) tabs")
            presenter.present(sheet, animated: true)
        }
    }

    init(book: SheetBook, file: URL, ask: QuestionTarget? = nil, original: @escaping @MainActor (UIViewController) -> Void) {
        self.book = book
        self.file = file
        self.original = original
        self.ask = ask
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
        grid.inspect = { [weak self] in self?.inspect() }
        grid.zoomChanged = { [weak self] in self?.formula.showZoom($0) }
        formula.inspect = { [weak self] in self?.inspect() }
        formula.resize = { [weak self] in self?.grid.setZoom($0) }
        formula.isHidden = true
        view.addSubview(grid)
        view.addInteraction(finder)
        spinner.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(spinner)

        foot.axis = .vertical
        foot.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(foot)
        func rule() {
            let line = UIView()
            line.backgroundColor = ChatPalette.separator
            line.heightAnchor.constraint(equalToConstant: HQShape.hairline).isActive = true
            foot.addArrangedSubview(line)
        }
        card.isHidden = true
        card.close = { [weak self] in self?.card.isHidden = true }
        card.showRow = { [weak self] in self?.showRow() }
        foot.addArrangedSubview(card)
        rule()
        foot.addArrangedSubview(formula)
        rule()
        tabs.show(book.tabs.map(\.name), selected: shownTab)
        tabs.picked = { [weak self] in self?.open($0) }
        foot.addArrangedSubview(tabs)
        composer.isHidden = true
        if let ask {
            let bar = ArtifactAskBar(botName: ask.botName)
            askBar = bar
            bar.onSend = { [weak self] in self?.send($0); self?.setAsking(false) }
            bar.onCollapse = { [weak self] in self?.setAsking(false) }
            tabs.configureQuestion(ask.botName)
            tabs.ask = { [weak self] in self?.setAsking(true) }
            let done = UIButton(type: .system)
            done.setImage(UIImage(systemName: "chevron.down"), for: .normal)
            done.accessibilityLabel = hqText("Hide question field")
            done.accessibilityIdentifier = "sheet.ask.close"
            done.addAction(UIAction { [weak self] _ in self?.setAsking(false) }, for: .primaryActionTriggered)
            done.widthAnchor.constraint(equalToConstant: 44).isActive = true
            done.heightAnchor.constraint(equalToConstant: 44).isActive = true
            composer.isLayoutMarginsRelativeArrangement = true
            composer.directionalLayoutMargins = NSDirectionalEdgeInsets(top: 5, leading: 12, bottom: 5, trailing: 6)
            composer.alignment = .center
            composer.addArrangedSubview(bar)
            composer.addArrangedSubview(done)
            foot.addArrangedSubview(composer)
            NotificationCenter.default.addObserver(self, selector: #selector(inputsChanged), name: PageInputPreference.didChange, object: nil)
            tabs.question.isHidden = false
        }

        let safe = view.safeAreaLayoutGuide
        let keyboard = foot.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor)
        keyboard.priority = UILayoutPriority(999)
        let room = grid.heightAnchor.constraint(greaterThanOrEqualToConstant: 80)
        room.priority = UILayoutPriority(751)
        NSLayoutConstraint.activate([
            grid.topAnchor.constraint(equalTo: safe.topAnchor),
            grid.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            grid.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
            grid.bottomAnchor.constraint(equalTo: foot.topAnchor),
            spinner.centerXAnchor.constraint(equalTo: safe.centerXAnchor),
            spinner.centerYAnchor.constraint(equalTo: safe.centerYAnchor),
            foot.leadingAnchor.constraint(equalTo: safe.leadingAnchor),
            foot.trailingAnchor.constraint(equalTo: safe.trailingAnchor),
            foot.bottomAnchor.constraint(lessThanOrEqualTo: safe.bottomAnchor),
            keyboard, room,
        ])

        let find = UIBarButtonItem(image: UIImage(systemName: "magnifyingglass"), primaryAction: UIAction { [weak self] _ in self?.findInSheet() })
        find.accessibilityLabel = hqText("Find in Sheet")
        find.accessibilityIdentifier = "sheet.find"
        moreItem.accessibilityLabel = hqText("Spreadsheet Options")
        moreItem.accessibilityIdentifier = "sheet.more"
        navigationItem.rightBarButtonItems = [moreItem, find]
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
        lay()
    }

    // MARK: Tabs

    private func open(_ index: Int) {
        shownTab = index
        tabs.select(index)
        laying?.cancel()
        laid = nil
        grid.isUserInteractionEnabled = false
        formula.isHidden = true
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
        // Keep the file name compact. Sheet dimensions are in the options menu.
        navigationItem.subtitle = nil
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
        let category = traitCollection.preferredContentSizeCategory
        let width = grid.bounds.width - SheetRuler.size(page, category: category).width
        guard width > 0 else { return }
        let request = SheetLayout.Request(width: width,
                                          ink: SheetInk(SheetGridView.textFont(bold: false, category: category)),
                                          bold: SheetInk(SheetGridView.textFont(bold: true, category: category)), fits: fits.contains(shownTab))
        guard laid?.tab != shownTab || laid?.request != request else { return }
        let isNew = laid?.tab != shownTab, index = shownTab
        laid = (shownTab, request)
        laying?.cancel()
        // A short sheet is ready before the page is on the screen.
        if page.rows.count * page.columns.count < 6_000 {
            display(page, layout: SheetLayout(page, request), isNew: isNew)
            return
        }
        laying = Task { [weak self] in
            let made = await Task.detached(priority: .userInitiated) { SheetLayout(page, request) }.value
            guard let self, !Task.isCancelled, self.shownTab == index else { return }
            self.spinner.stopAnimating()
            self.display(page, layout: made, isNew: isNew)
        }
    }

    private func display(_ page: SheetPage, layout: SheetLayout, isNew: Bool) {
        grid.show(page, layout: layout, keepsPlace: !isNew)
        grid.alpha = 1
        grid.isUserInteractionEnabled = true
        formula.isHidden = !composer.isHidden
        if isNew, let row = page.rows.indices.dropFirst(page.header.upperBound).first(where: { !page.rows[$0].isBlank }) {
            let cells = page.rows[row].cells
            let first = cells.first { $0.number != nil && $0.column >= layout.pinned && layout.xs[$0.column + 1] <= grid.scroll.bounds.width }
                ?? cells.first { !$0.text.isEmpty }
            if let first {
                let place = SheetGridView.Place(row: row, column: first.column)
                grid.pick(place)
                updateValue(place)
            }
        }
    }

    // MARK: A cell

    private func updateValue(_ place: SheetGridView.Place?) {
        guard let page = pages[shownTab], let place, page.rows.indices.contains(place.row) else {
            formula.show("", cell: nil)
            return
        }
        formula.show(page.reference(row: place.row, column: place.column), cell: page.rows[place.row].cell(place.column))
    }

    private func picked(_ place: SheetGridView.Place?) {
        updateValue(place)
        card.isHidden = true
        if let place { grid.reveal(place, animated: true) }
    }

    private func inspect() {
        guard let page = pages[shownTab], let place = grid.selection, let cell = page.rows[place.row].cell(place.column) else { return }
        if !composer.isHidden { setAsking(false) }
        let isHead = page.header.contains(place.row), heading = isHead ? nil : page.heading(place.column)
        let label = page.label(place.row).flatMap { $0 == cell.text ? nil : $0 }
        let name = isHead ? hqText("Heading") : [label, heading].compactMap { $0 }.joined(separator: " · ")
        card.show(name: name, reference: page.reference(row: place.row, column: place.column), text: cell.text, formula: cell.formula, hasRow: !isHead)
        card.isHidden = false
        view.layoutIfNeeded()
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

    @objc private func inputsChanged() {
        // The compact Ask button is always available. Hide the field without losing the draft.
        if !PageInputPreference.showsInputs { setAsking(false) }
    }

    private func setAsking(_ active: Bool) {
        guard let askBar else { return }
        if active {
            finder.dismissFindNavigator()
            card.isHidden = true
        } else { askBar.dismissKeyboard() }
        composer.isHidden = !active
        tabs.isHidden = active
        formula.isHidden = active || pages[shownTab]?.isEmpty != false
        if active {
            view.layoutIfNeeded()
            askBar.focusQuestion()
        }
    }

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
            HQToast.show(hqText("Copied"), in: self, lift: self.view.safeAreaLayoutGuide.layoutFrame.maxY - self.grid.frame.maxY)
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
        moreItem.menu = UIMenu(title: page.flatMap(subtitle) ?? "", children: [
            UIMenu(options: .displayInline, children: [share, copy]),
            // Column fit depends on the current window width.
            UIDeferredMenuElement.uncached { [weak self] done in done((self?.canFit == true ? [fit] : []) + [look]) },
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
        setAsking(false)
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
        updateValue(place)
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
