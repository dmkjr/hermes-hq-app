import UIKit

/// A fixed strip beside the scrolling tiles. The row and column labels use file
/// coordinates, even when hidden columns or runs of empty rows have been skipped.
final class SheetRuler: UIView {
    private let columns: Bool
    private var page: SheetPage?
    private var edges: [CGFloat] = []
    private var offset: CGFloat = 0
    private var pinned = 0..<0
    private var pinnedStart: CGFloat = 0
    private var selection: Int?
    private var font = HQFont.preferred(.caption2)

    init(columns: Bool) {
        self.columns = columns
        super.init(frame: .zero)
        isUserInteractionEnabled = false
        accessibilityIdentifier = columns ? "sheet.columns" : "sheet.rows"
        contentMode = .redraw
        backgroundColor = ChatPalette.fill2OnPage
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    static func size(_ page: SheetPage, category: UIContentSizeCategory) -> CGSize {
        let font = labelFont(category)
        let digits = max(2, String(page.rows.last?.number ?? 0).count)
        let width = (String(repeating: "8", count: digits) as NSString).size(withAttributes: [.font: font]).width
        return CGSize(width: max(28, ceil(width) + 12), height: max(26, ceil(font.lineHeight) + 10))
    }

    private static func labelFont(_ category: UIContentSizeCategory) -> UIFont {
        HQFont.scaled(11, weight: .medium, like: .caption2, category: category)
    }

    func show(_ page: SheetPage, edges: [CGFloat]) {
        self.page = page
        self.edges = edges
        font = Self.labelFont(traitCollection.preferredContentSizeCategory)
        setNeedsDisplay()
    }

    func position(offset: CGFloat, pinned: Range<Int>, start: CGFloat, selection: Int?) {
        guard self.offset != offset || self.pinned != pinned || self.pinnedStart != start || self.selection != selection else { return }
        self.offset = offset
        self.pinned = pinned
        self.pinnedStart = start
        self.selection = selection
        setNeedsDisplay()
    }

    override func draw(_ rect: CGRect) {
        guard let page, let context = UIGraphicsGetCurrentContext(), edges.count > 1 else { return }
        let hair = 1 / max(1, traitCollection.displayScale)
        let length = columns ? bounds.width : bounds.height
        let format = NSMutableParagraphStyle()
        format.alignment = .center
        format.lineBreakMode = .byClipping
        func label(_ index: Int, at start: CGFloat) {
            let span = edges[index + 1] - edges[index]
            let cell = columns ? CGRect(x: start, y: 0, width: span, height: bounds.height)
                : CGRect(x: 0, y: start, width: bounds.width, height: span)
            guard cell.intersects(rect) else { return }
            context.setFillColor(ChatPalette.fill2OnPage.cgColor)
            context.fill(cell)
            if selection == index {
                context.setFillColor(ChatPalette.tint.withAlphaComponent(HQAlpha.selected).cgColor)
                context.fill(cell)
            }
            context.setFillColor(ChatPalette.separator.cgColor)
            context.fill(CGRect(x: cell.maxX - hair, y: cell.minY, width: hair, height: cell.height))
            context.fill(CGRect(x: cell.minX, y: cell.maxY - hair, width: cell.width, height: hair))
            let text = columns ? SheetPage.letters(page.columns[index]) : String(page.rows[index].number)
            let ink = selection == index ? ChatPalette.tintText : ChatPalette.label2
            let box = cell.insetBy(dx: 1, dy: max(0, (cell.height - ceil(font.lineHeight)) / 2))
            (text as NSString).draw(in: box, withAttributes: [.font: font, .foregroundColor: ink, .paragraphStyle: format])
        }
        for i in SheetLayout.range(edges, from: offset, to: offset + length) where !pinned.contains(i) {
            label(i, at: edges[i] - offset)
        }
        for i in pinned { label(i, at: pinnedStart + edges[i] - edges[pinned.lowerBound]) }
    }
}
