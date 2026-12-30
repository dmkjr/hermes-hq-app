import UIKit

/// One row of a sheet read down the screen, each value under its heading, with a step to the next row. A wide sheet is
/// easier to read this way on a phone than across it.
final class SheetRowController: UITableViewController {
    private let page: SheetPage
    private(set) var row: Int
    private var fields: [(heading: String, cell: SheetCell)] = []
    /// The page underneath follows along.
    var moved: ((Int) -> Void)?
    private lazy var up = UIBarButtonItem(image: UIImage(systemName: "chevron.up"), primaryAction: UIAction { [weak self] _ in self?.step(-1) })
    private lazy var down = UIBarButtonItem(image: UIImage(systemName: "chevron.down"), primaryAction: UIAction { [weak self] _ in self?.step(1) })

    init(page: SheetPage, row: Int) {
        self.page = page
        self.row = row
        super.init(style: .insetGrouped)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        tableView.accessibilityIdentifier = "sheet.row"
        tableView.backgroundColor = ChatPalette.page
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "field")
        up.accessibilityLabel = hqText("Previous Row")
        down.accessibilityLabel = hqText("Next Row")
        down.accessibilityIdentifier = "sheet.row.next"
        navigationItem.rightBarButtonItems = [down, up]
        navigationItem.largeTitleDisplayMode = .never
        fill()
    }

    private func next(_ way: Int) -> Int? {
        var at = row + way
        while page.rows.indices.contains(at) {
            // A section's name alone has nothing more to show.
            if !page.header.contains(at), page.rows[at].cells.count(where: { !$0.text.isEmpty }) > 1 { return at }
            at += way
        }
        return nil
    }

    private func step(_ way: Int) {
        guard let next = next(way) else { return }
        Haptics.play(.selection)
        row = next
        fill()
        tableView.setContentOffset(CGPoint(x: 0, y: -tableView.adjustedContentInset.top), animated: false)
        moved?(row)
        UIAccessibility.post(notification: .screenChanged, argument: nil)
    }

    private func fill() {
        fields = page.rows[row].cells.filter { !$0.text.isEmpty }.map { cell in
            (page.heading(cell.column) ?? hqText("Column") + " " + SheetPage.letters(page.columns[cell.column]), cell)
        }
        title = page.label(row) ?? "\(hqText("Row")) \(page.rows[row].number)"
        navigationItem.subtitle = "\(page.name) · \(hqText("Row")) \(page.rows[row].number)"
        up.isEnabled = next(-1) != nil
        down.isEnabled = next(1) != nil
        tableView.reloadData()
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { fields.count }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "field", for: indexPath), field = fields[indexPath.row]
        // A short value sits across from its heading. Longer words go under it.
        var look = field.cell.text.count <= 18 && field.heading.count <= 22 ? UIListContentConfiguration.valueCell() : .subtitleCell()
        let stacked = field.cell.text.count > 18 || field.heading.count > 22
        look.text = field.heading
        look.secondaryText = field.cell.text
        look.textProperties.font = HQFont.preferred(stacked ? .footnote : .body)
        look.textProperties.color = stacked ? ChatPalette.label2 : ChatPalette.label
        look.secondaryTextProperties.font = HQFont.preferred(.body)
        look.secondaryTextProperties.color = stacked ? ChatPalette.label : ChatPalette.label2
        look.textToSecondaryTextVerticalPadding = 3
        cell.contentConfiguration = look
        var back = UIBackgroundConfiguration.listCell()
        back.backgroundColor = ChatPalette.fill4
        cell.backgroundConfiguration = back
        cell.selectionStyle = .none
        cell.accessibilityIdentifier = "sheet.row.field"
        return cell
    }

    override func tableView(_ tableView: UITableView, contextMenuConfigurationForRowAt indexPath: IndexPath, point: CGPoint) -> UIContextMenuConfiguration? {
        let words = fields[indexPath.row].cell.text
        return UIContextMenuConfiguration(actionProvider: { _ in
            UIMenu(children: [UIAction(title: hqText("Copy"), image: UIImage(systemName: "doc.on.doc")) { _ in UIPasteboard.general.string = words }])
        })
    }
}
