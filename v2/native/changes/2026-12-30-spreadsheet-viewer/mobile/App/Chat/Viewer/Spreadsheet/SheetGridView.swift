import UIKit

/// A sheet drawn in the app's own type and colours. The header row stays at the top and the first column at the left.
/// Only what is on the screen is drawn, in tiles, so a long sheet scrolls as easily as a short one.
final class SheetGridView: UIView, UIScrollViewDelegate {
    struct Place: Hashable { var row: Int, column: Int }

    var picked: ((Place?) -> Void)?
    var inspect: (() -> Void)?
    var zoomChanged: ((CGFloat) -> Void)?
    private let letters = SheetRuler(columns: true), numbers = SheetRuler(columns: false)
    private let origin = UIView()
    private var gutter = CGSize.zero
    private var pinnedCount = 0
    private(set) var selection: Place?
    private(set) var page: SheetPage?
    private(set) var layout = SheetLayout()

    let scroll = UIScrollView()
    private let body = UIView(), left = UIView(), over = UIView(), head = UIView(), corner = UIView()
    private let headRule = UIView(), leftRule = UIView(), mark = UIView()
    private var tiles: [TileKey: SheetTile] = [:]
    private var spare: [SheetTile] = []
    private var titles: [Int: UILabel] = [:]
    /// Rows whose words start in a pinned column and run on past it: a title, a section's name, a merged heading.
    private var running: [Int: Running] = [:]
    private var mergesByRow: [Int: [SheetSpan]] = [:]
    private var found: Set<Place> = []
    private var look = Look()

    /// The layout's edges at the present zoom.
    private var xs: [CGFloat] = [0], ys: [CGFloat] = [0]
    private(set) var zoom: CGFloat = 1
    private var pinchFrom: (zoom: CGFloat, at: CGPoint)?

    private struct Running { var place: Int; var span: SheetSpan? }
    private enum Part { case body, left, head, corner }
    private struct TileKey: Hashable { var part: Part, x: Int, y: Int }
    private struct FontKey: Hashable { var bold: Bool, italic: Bool, grown: Int, scaled: Bool }
    private struct Look {
        var ground = SheetColor.white, ink = SheetColor.black, tint = SheetColor.black
        var line = UIColor.separator
        var band = SheetColor.white, stripe = SheetColor.white
        var fonts: [FontKey: UIFont] = [:]
    }
    private static let tile: CGFloat = 384

    override init(frame: CGRect) {
        super.init(frame: frame)
        clipsToBounds = true
        scroll.delegate = self
        scroll.contentInsetAdjustmentBehavior = .never
        scroll.alwaysBounceVertical = true
        scroll.isDirectionalLockEnabled = true
        scroll.accessibilityIdentifier = "sheet.grid"
        addSubview(scroll)
        origin.backgroundColor = ChatPalette.fill2OnPage
        addSubview(letters)
        addSubview(numbers)
        addSubview(origin)
        for layer in [body, left, over, head, corner] { layer.clipsToBounds = false; scroll.addSubview(layer) }
        over.isUserInteractionEnabled = false
        scroll.addSubview(headRule)
        scroll.addSubview(leftRule)
        mark.isUserInteractionEnabled = false
        mark.layer.borderWidth = 2
        mark.accessibilityIdentifier = "sheet.selection"
        addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped(_:))))
        addGestureRecognizer(UIPinchGestureRecognizer(target: self, action: #selector(pinched(_:))))
        registerForTraitChanges([UITraitUserInterfaceStyle.self, ThemeGenerationTrait.self, UITraitAccessibilityContrast.self]) { (grid: SheetGridView, _) in
            grid.redraw()
        }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    // MARK: Showing a sheet

    /// Use the same Dynamic Type category for measuring and drawing, with fixed-width digits.
    static func textFont(bold: Bool, category: UIContentSizeCategory? = nil) -> UIFont {
        let font = HQFont.scaled(14, weight: bold ? .semibold : .regular, like: .subheadline, category: category)
        let feature: [UIFontDescriptor.FeatureKey: Int] = [.type: kNumberSpacingType, .selector: kMonospacedNumbersSelector]
        return UIFont(descriptor: font.fontDescriptor.addingAttributes([.featureSettings: [feature]]), size: font.pointSize)
    }

    func show(_ page: SheetPage, layout: SheetLayout, keepsPlace: Bool) {
        let from = scroll.contentOffset
        self.page = nil    // A resize can trigger scroll callbacks before both axes have been rebuilt.
        self.layout = layout
        if !keepsPlace { zoom = 1; found = []; selection = nil; numericColumns = nil }
        mergesByRow = [:]
        for span in page.merges { for row in span.rows { mergesByRow[row, default: []].append(span) } }
        gutter = SheetRuler.size(page, category: traitCollection.preferredContentSizeCategory)
        layoutRulers()
        self.page = page
        measure()
        redraw()
        scroll.contentOffset = keepsPlace ? clamped(from) : .zero
        place()
        readable()
        zoomChanged?(zoom)
    }

    private func runningLabels(_ page: SheetPage) {
        running = [:]
        if pinnedCount > 0 {
            for (index, row) in page.rows.enumerated() where !page.header.contains(index) {
                guard let place = row.cells.lastIndex(where: { $0.column < pinnedCount && !$0.text.isEmpty }) else { continue }
                let cell = row.cells[place]
                let span = mergesByRow[index]?.first { $0.rows.lowerBound == index && $0.columns.lowerBound == cell.column }
                if let span { if span.columns.upperBound >= pinnedCount { running[index] = Running(place: place, span: span) } }
                else if SheetLayout.runsOver(page, row, place, style: page.style(cell)),
                        SheetLayout.nextWords(row, after: place).map({ $0 >= pinnedCount }) ?? true { running[index] = Running(place: place, span: nil) }
            }
        }
    }

    private func measure() {
        xs = layout.xs.map { $0 * zoom }
        ys = layout.ys.map { $0 * zoom }
        if let page {
            // At high zoom a frozen column must not obscure the rest of the sheet.
            var visible = layout.pinned
            while visible > 0 && xs[visible] > scroll.bounds.width * 0.68 { visible -= 1 }
            if visible != pinnedCount || pinchFrom == nil {
                pinnedCount = visible
                runningLabels(page)
            }
            letters.show(page, edges: xs)
            numbers.show(page, edges: ys)
        }
        scroll.contentSize = CGSize(width: xs[xs.count - 1], height: ys[ys.count - 1])
    }

    private func clamped(_ offset: CGPoint) -> CGPoint {
        let inset = scroll.contentInset
        return CGPoint(x: max(0, min(offset.x, scroll.contentSize.width - scroll.bounds.width)),
                       y: max(-inset.top, min(offset.y, scroll.contentSize.height + inset.bottom - scroll.bounds.height)))
    }

    var canFit: Bool { layout.canFit }

    private func redraw() {
        func color(_ color: UIColor) -> SheetColor {
            var (r, g, b, a): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
            color.resolvedColor(with: traitCollection).getRed(&r, green: &g, blue: &b, alpha: &a)
            return SheetColor(red: r, green: g, blue: b)   // token-ok: workbook RGB color
        }
        let paper = color(ChatPalette.page), ink = color(ChatPalette.label), tint = color(ChatPalette.tint)
        let dark = paper.luminance < 0.2
        let ground = paper.mixed(with: ink, paper.luminance < 0.015 ? 0.055 : 0)
        let band = ground.mixed(with: ink, dark ? 0.07 : 0.02).mixed(with: tint, dark ? 0.14 : 0.08)
        look = Look(ground: ground, ink: ink, tint: tint,
                    line: ChatPalette.separator.resolvedColor(with: traitCollection),
                    band: band, stripe: ground.mixed(with: ink, dark ? 0.032 : 0.018))
        backgroundColor = uiColor(ground)
        for layer in [left, head, corner] { layer.backgroundColor = backgroundColor }
        headRule.backgroundColor = ChatPalette.separator
        leftRule.backgroundColor = ChatPalette.separator
        letters.setNeedsDisplay()
        numbers.setNeedsDisplay()
        mark.backgroundColor = ChatPalette.tint.withAlphaComponent(HQAlpha.selected)
        mark.layer.borderColor = ChatPalette.tint.resolvedColor(with: traitCollection).cgColor
        for tile in tiles.values { tile.removeFromSuperview(); spare.append(tile) }
        tiles = [:]
        titles.values.forEach { $0.removeFromSuperview() }
        titles = [:]
        place()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        layoutRulers()
        place()
    }

    private func layoutRulers() {
        let size = CGSize(width: max(0, bounds.width - gutter.width), height: max(0, bounds.height - gutter.height))
        let viewport = CGRect(origin: CGPoint(x: gutter.width, y: gutter.height), size: size)
        origin.frame = CGRect(origin: .zero, size: gutter)
        letters.frame = CGRect(x: gutter.width, y: 0, width: size.width, height: gutter.height)
        numbers.frame = CGRect(x: 0, y: gutter.height, width: gutter.width, height: size.height)
        if scroll.frame != viewport {
            scroll.frame = viewport
            readable()
        }
    }

    // MARK: Placing

    func scrollViewDidScroll(_ scrollView: UIScrollView) { place() }
    /// Stops where a column starts: half of a number beside the pinned column reads as another number.
    func scrollViewWillEndDragging(_ scrollView: UIScrollView, withVelocity velocity: CGPoint, targetContentOffset: UnsafeMutablePointer<CGPoint>) {
        targetContentOffset.pointee.x = columnStart(near: targetContentOffset.pointee.x)
    }

    private func columnStart(near x: CGFloat) -> CGFloat {
        let end = scroll.contentSize.width - scroll.bounds.width
        guard pinnedCount > 0, x > 0, x < end - 1 else { return x }
        // A wide column of words can be read part by part.
        let starts = xs[pinnedCount...].map { $0 - pinnedWidth }
        guard let next = starts.firstIndex(where: { $0 > x }), next > starts.startIndex else { return x }
        let from = starts[next - 1], to = starts[next]
        guard to - from <= scroll.bounds.width - pinnedWidth else { return x }
        return min(end, x - from < to - x ? from : to)
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { readable() }
    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate: Bool) { if !willDecelerate { readable() } }
    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) { readable() }

    private var pinnedWidth: CGFloat { xs[min(pinnedCount, xs.count - 1)] }
    private var headerHeight: CGFloat { page.map { $0.header.isEmpty ? 0 : ys[$0.header.upperBound] - ys[$0.header.lowerBound] } ?? 0 }
    /// Pulled past its start, a pinned part goes with the sheet.
    private var leftEdge: CGFloat { max(0, scroll.contentOffset.x) }
    private var headerTop: CGFloat {
        guard let page, !page.header.isEmpty else { return 0 }
        let start = ys[page.header.lowerBound]
        return headerHeight > scroll.bounds.height * 0.6 ? start : max(start, scroll.contentOffset.y)
    }

    private func place() {
        guard let page, scroll.bounds.width > 0 else { return }
        let seen = CGRect(origin: scroll.contentOffset, size: scroll.bounds.size)
        let wide = xs[xs.count - 1], tall = ys[ys.count - 1]
        let edge = leftEdge, top = headerTop, header = headerHeight, pinned = pinnedWidth
        let naturalTop = page.header.isEmpty ? 0 : ys[page.header.lowerBound]

        CATransaction.begin()
        CATransaction.setDisableActions(true)
        body.frame = CGRect(x: 0, y: 0, width: wide, height: tall)
        left.frame = CGRect(x: edge, y: 0, width: pinned, height: tall)
        over.frame = CGRect(x: edge, y: 0, width: seen.width, height: tall)
        head.frame = CGRect(x: 0, y: top, width: wide, height: header)
        corner.frame = CGRect(x: edge, y: top, width: pinned, height: header)
        let hair = 1 / max(1, traitCollection.displayScale)
        headRule.isHidden = header == 0
        headRule.frame = CGRect(x: min(0, seen.minX), y: top + header - hair, width: max(wide, seen.width), height: hair)
        leftRule.isHidden = pinned == 0 || edge < 1
        // It starts under the titles above the headings, which run past it.
        let ruleTop = max(naturalTop, seen.minY)
        leftRule.frame = CGRect(x: edge + pinned - hair, y: ruleTop, width: hair, height: max(0, min(tall, seen.maxY) - ruleTop))

        // What each part shows, in the sheet's own coordinates, with a little ahead of the scroll.
        let ahead = seen.insetBy(dx: -96, dy: -160)
        var wanted: Set<TileKey> = []
        func want(_ part: Part, _ area: CGRect, in bounds: CGRect) {
            let area = area.intersection(bounds)
            guard !area.isNull, area.width > 0, area.height > 0 else { return }
            for y in Int(area.minY / Self.tile)...Int((area.maxY - 0.01) / Self.tile) {
                for x in Int(area.minX / Self.tile)...Int((area.maxX - 0.01) / Self.tile) { wanted.insert(TileKey(part: part, x: x, y: y)) }
            }
        }
        want(.body, ahead, in: CGRect(x: 0, y: 0, width: wide, height: tall))
        if pinned > 0 { want(.left, CGRect(x: 0, y: ahead.minY, width: pinned, height: ahead.height), in: CGRect(x: 0, y: 0, width: pinned, height: tall)) }
        if header > 0 {
            want(.head, CGRect(x: ahead.minX, y: 0, width: ahead.width, height: header), in: CGRect(x: 0, y: 0, width: wide, height: header))
            if pinned > 0 { want(.corner, CGRect(x: 0, y: 0, width: pinned, height: header), in: CGRect(x: 0, y: 0, width: pinned, height: header)) }
        }
        for (key, tile) in tiles where !wanted.contains(key) {
            tile.removeFromSuperview()
            tiles[key] = nil
            if spare.count < 12 { spare.append(tile) }
        }
        for key in wanted where tiles[key] == nil {
            let (host, size): (UIView, CGSize) = switch key.part {
            case .body: (body, CGSize(width: wide, height: tall))
            case .left: (left, CGSize(width: pinned, height: tall))
            case .head: (head, CGSize(width: wide, height: header))
            case .corner: (corner, CGSize(width: pinned, height: header))
            }
            let frame = CGRect(x: CGFloat(key.x) * Self.tile, y: CGFloat(key.y) * Self.tile, width: Self.tile, height: Self.tile)
                .intersection(CGRect(origin: .zero, size: size))
            let tile = spare.popLast() ?? SheetTile()
            tile.paint = { [weak self] context in
                var area = frame
                if key.part == .head || key.part == .corner { area.origin.y += naturalTop }
                self?.paint(key.part, area, in: context)
            }
            tile.frame = frame
            tile.setNeedsDisplay()
            host.insertSubview(tile, at: 0)
            tiles[key] = tile
        }
        placeTitles(page, seen: seen)
        placeMark()
        CATransaction.commit()
    }

    private func placeTitles(_ page: SheetPage, seen: CGRect) {
        guard !running.isEmpty else { return }
        let rows = SheetLayout.range(ys, from: seen.minY - 60, to: seen.maxY + 60)
        for (row, label) in titles where !rows.contains(row) { label.removeFromSuperview(); titles[row] = nil }
        for row in rows {
            guard let run = running[row] else { continue }
            let cell = page.rows[row].cells[run.place], style = page.style(cell)
            let label = titles[row] ?? {
                let label = UILabel()
                label.text = cell.text
                label.font = font(style, header: false)
                label.textColor = uiColor(ink(cell, style, on: ground(style, header: false)))
                label.isAccessibilityElement = false
                over.addSubview(label)
                titles[row] = label
                return label
            }()
            let pad = SheetLayout.padH * layout.scale * zoom
            var start = xs[cell.column], end: CGFloat
            if let span = run.span {
                // Centred over what can be seen of the merged cells.
                end = max(min(xs[span.columns.upperBound + 1] - seen.minX, seen.width), pinnedWidth)
                label.numberOfLines = span.rows.count > 1 ? 0 : SheetLayout.maxLines
                label.textAlignment = style.alignment == .center ? .center : style.alignment == .right ? .right : .natural
            } else {
                let next = SheetLayout.nextWords(page.rows[row], after: run.place)
                end = max(min((next.map { xs[$0] } ?? .greatestFiniteMagnitude) - seen.minX, seen.width), pinnedWidth)
                label.textAlignment = .natural
                label.numberOfLines = SheetLayout.maxLines
            }
            start += pad + SheetLayout.indent(style) * layout.scale * zoom
            let bottom = ys[(run.span?.rows.upperBound ?? row) + 1]
            label.frame = CGRect(x: start, y: ys[row], width: max(0, end - pad - start), height: bottom - ys[row])
        }
    }

    // MARK: Drawing

    private func uiColor(_ color: SheetColor) -> UIColor { UIColor(red: color.red, green: color.green, blue: color.blue, alpha: 1) }   // token-ok: workbook RGB color
    private var isDark: Bool { look.ground.luminance < 0.2 }

    /// A cell's fill as it shows: a pale one becomes a quiet shade of itself on a dark page.
    private func fill(_ style: SheetCellStyle) -> SheetColor? {
        guard let fill = style.fill else { return nil }
        if fill.luminance > 0.98 { return look.ground }
        let mapped = isDark ? fill.darkFill(on: look.ground) : fill
        let strength = style.size >= 16 ? 0.07 : fill.luminance > 0.7 ? 0.45 : 0.74
        return look.ground.mixed(with: mapped, strength)
    }

    private func ground(_ style: SheetCellStyle, header: Bool) -> SheetColor { header ? look.band : fill(style) ?? look.ground }

    private func ink(_ cell: SheetCell, _ style: SheetCellStyle, on ground: SheetColor) -> SheetColor {
        if ground == look.band { return look.ink.mixed(with: look.tint, 0.14).readable(on: ground) }
        if let ink = cell.ink ?? style.ink, ink.luminance > 0.012 {
            let contrast: Double = traitCollection.accessibilityContrast == .high ? 12 : 9
            return ink.readable(on: ground, least: isDark && ground.luminance < 0.1 ? contrast : 4.5)
        }
        if look.ink.contrast(with: ground) >= 4.5 { return look.ink }
        return SheetColor.white.contrast(with: ground) > SheetColor.black.contrast(with: ground) ? .white : .black
    }

    private func font(_ style: SheetCellStyle, header: Bool, scaled: Bool = true) -> UIFont {
        let grown = SheetLayout.grown(style)
        let key = FontKey(bold: style.bold || header, italic: style.italic, grown: Int(grown * 100), scaled: scaled)
        if let font = look.fonts[key] { return font }
        let base = Self.textFont(bold: key.bold, category: traitCollection.preferredContentSizeCategory)
        var made = base.withSize(base.pointSize * grown * (scaled ? layout.scale * zoom : 1))
        if key.italic, let slanted = made.fontDescriptor.withSymbolicTraits(made.fontDescriptor.symbolicTraits.union(.traitItalic)) {
            made = UIFont(descriptor: slanted, size: made.pointSize)
        }
        look.fonts[key] = made
        return made
    }

    private func paint(_ part: Part, _ area: CGRect, in context: CGContext) {
        guard let page else { return }
        context.setFillColor(uiColor(look.ground).cgColor)
        context.fill(CGRect(origin: .zero, size: area.size))
        context.translateBy(x: -area.minX, y: -area.minY)
        let columns = part == .left || part == .corner ? 0..<pinnedCount : pinnedCount..<page.columns.count
        let isHead = part == .head || part == .corner
        let hair = 1 / max(1, traitCollection.displayScale)
        let k = layout.scale * zoom
        for row in SheetLayout.range(ys, from: area.minY, to: area.maxY) where page.header.contains(row) == isHead {
            let line = page.rows[row], top = ys[row], tall = ys[row + 1] - top
            let spans = mergesByRow[row] ?? []
            if isHead || (row >= page.header.upperBound && (row - page.header.upperBound) % 2 == 1 && spans.isEmpty) {
                context.setFillColor(uiColor(isHead ? look.band : look.stripe).cgColor)
                context.fill(CGRect(x: area.minX, y: top, width: area.width, height: tall))
            }
            func covers(_ cell: SheetCell) -> SheetSpan? { spans.first { $0.columns.contains(cell.column) } }

            for cell in line.cells where !isHead && (columns.contains(cell.column) || covers(cell) != nil) {
                let span = covers(cell)
                let isStart = span.map { $0.rows.lowerBound == row && $0.columns.lowerBound == cell.column } ?? true
                if !isStart { continue }
                guard let fill = fill(page.style(cell)) else { continue }
                context.setFillColor(uiColor(fill).cgColor)
                context.fill((span.map(frame) ?? CGRect(x: xs[cell.column], y: top, width: xs[cell.column + 1] - xs[cell.column], height: tall)))
            }
            // Continue a fill from a previous tile once, before drawing the merged text.
            for span in spans where !isHead && top <= area.minY && span.rows.lowerBound < row {
                guard let start = page.rows[span.rows.lowerBound].cell(span.columns.lowerBound), let fill = fill(page.style(start)) else { continue }
                context.setFillColor(uiColor(fill).cgColor)
                context.fill(frame(span))
            }
            for cell in line.cells where found.contains(Place(row: row, column: cell.column)) && columns.contains(cell.column) {
                context.setFillColor(uiColor(look.tint).withAlphaComponent(0.24).cgColor)
                context.fill(CGRect(x: xs[cell.column], y: top, width: xs[cell.column + 1] - xs[cell.column], height: tall))
            }

            // Draw borders at visible cell edges only. Merged titles and text flowing
            // through empty cells have one uninterrupted background.
            context.setFillColor(look.line.cgColor)
            let visible = SheetLayout.range(xs, from: area.minX, to: area.maxX).clamped(to: columns)
            var blocked = IndexSet()
            for span in spans { blocked.insert(integersIn: span.columns.lowerBound..<span.columns.upperBound) }
            if !isHead {
                for (place, cell) in line.cells.enumerated() where !cell.text.isEmpty {
                    if cell.column >= visible.upperBound { break }
                    guard covers(cell) == nil, SheetLayout.runsOver(page, line, place, style: page.style(cell)) else { continue }
                    let next = SheetLayout.nextWords(line, after: place) ?? page.columns.count
                    let room = xs[next] - xs[cell.column]
                    // Ordinary blank cells retain their grid even when the preceding value could overflow.
                    let style = page.style(cell)
                    let width = (cell.text as NSString).size(withAttributes: [.font: font(style, header: false)]).width
                        + (2 * SheetLayout.padH + SheetLayout.indent(style)) * k
                    let limit = xs[cell.column] + min(room, width)
                    for edge in visible where edge >= cell.column && xs[edge + 1] < limit { blocked.insert(edge) }
                }
            }
            for column in visible where !blocked.contains(column) {
                context.fill(CGRect(x: xs[column + 1] - hair, y: top, width: hair, height: tall))
            }
            if tall > 0 {
                var from = max(area.minX, xs[columns.lowerBound])
                for span in spans.filter({ $0.rows.upperBound > row }).sorted(by: { $0.columns.lowerBound < $1.columns.lowerBound }) {
                    let edge = xs[span.columns.lowerBound]
                    if edge > from { context.fill(CGRect(x: from, y: top + tall - hair, width: edge - from, height: hair)) }
                    from = max(from, xs[span.columns.upperBound + 1])
                }
                if from < area.maxX { context.fill(CGRect(x: from, y: top + tall - hair, width: area.maxX - from, height: hair)) }
            }
            paintWords(context, page, row, spans.filter { $0.rows.lowerBound == row }, columns: columns, area: area, isHead: isHead, scale: k)
        }
        // The words of a tall merged block may start above this tile.
        if !isHead, let first = SheetLayout.range(ys, from: area.minY, to: area.maxY).first {
            for span in mergesByRow[first] ?? [] where span.rows.lowerBound < first {
                paintWords(context, page, span.rows.lowerBound, [span], columns: columns, area: area, isHead: false, scale: k, only: span.columns.lowerBound)
            }
        }
    }

    private func frame(_ span: SheetSpan) -> CGRect {
        CGRect(x: xs[span.columns.lowerBound], y: ys[span.rows.lowerBound], width: xs[span.columns.upperBound + 1] - xs[span.columns.lowerBound],
               height: ys[span.rows.upperBound + 1] - ys[span.rows.lowerBound])
    }

    private func paintWords(_ context: CGContext, _ page: SheetPage, _ row: Int, _ spans: [SheetSpan], columns: Range<Int>, area: CGRect, isHead: Bool, scale k: CGFloat,
                            only: Int? = nil) {
        let line = page.rows[row], top = ys[row]
        for (place, cell) in line.cells.enumerated() where !cell.text.isEmpty && columns.contains(cell.column) {
            if let only, cell.column != only { continue }
            if xs[cell.column] >= area.maxX { break }
            if running[row]?.place == place { continue }
            let span = (mergesByRow[row] ?? []).first { $0.columns.contains(cell.column) }
            if let span, span.rows.lowerBound != row || span.columns.lowerBound != cell.column { continue }
            let style = page.style(cell)
            var box = span.map(frame) ?? CGRect(x: xs[cell.column], y: top, width: xs[cell.column + 1] - xs[cell.column], height: ys[row + 1] - top)
            let most = layout.lineLimit(cell, style: style, header: isHead)
            if span == nil, !isHead, SheetLayout.runsOver(page, line, place, style: style) {
                let next = SheetLayout.nextWords(line, after: place)
                box.size.width = (next.map { xs[$0] } ?? xs[xs.count - 1]) - box.minX
            }
            guard box.maxX > area.minX, box.maxY > area.minY else { continue }
            box = box.insetBy(dx: SheetLayout.padH * k, dy: 0)
            let indent = SheetLayout.indent(style) * k
            box.origin.x += indent
            box.size.width -= indent
            guard box.width > 2 else { continue }

            let font = font(style, header: isHead, scaled: false), paragraph = NSMutableParagraphStyle()
            paragraph.lineBreakMode = .byWordWrapping
            // A heading stands over its numbers, wherever the file put it.
            paragraph.alignment = switch style.alignment {
            case .left: .left
            case .center: .center
            case .right: .right
            case .general: cell.number != nil ? .right : !cell.isWords ? .center : .natural
            }
            if isHead, span == nil, columnIsNumbers(cell.column) { paragraph.alignment = .right }
            var attributes: [NSAttributedString.Key: Any] = [
                .font: font, .paragraphStyle: paragraph, .foregroundColor: uiColor(ink(cell, style, on: ground(style, header: isHead))),
            ]
            if style.underline { attributes[.underlineStyle] = NSUnderlineStyle.single.rawValue }
            if style.strike { attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
            let words = cell.text as NSString
            // Drawn at full size and shrunk: small type is set wider apart, and would no longer fit the column it was measured for.
            let full = CGRect(x: 0, y: 0, width: box.width / k, height: box.height / k)
            let options: NSStringDrawingOptions = [.usesLineFragmentOrigin, .truncatesLastVisibleLine]
            let lines = span.map { $0.rows.count > 1 ? 99 : SheetLayout.maxLines } ?? most
            let room = CGSize(width: full.width, height: min(full.height, ceil(font.lineHeight * CGFloat(lines)) + 1))
            let high = min(room.height, ceil(words.boundingRect(with: CGSize(width: full.width, height: .greatestFiniteMagnitude), options: options,
                                                                attributes: attributes, context: nil).height))
            // Numbers line up with the first line of a wrapped name beside them.
            let y = isHead || span != nil ? (full.height - high) / 2
                : full.height <= font.lineHeight + 2 * SheetLayout.padV + 4 ? (full.height - high) / 2 : SheetLayout.padV
            context.saveGState()
            context.translateBy(x: box.minX, y: box.minY)
            context.scaleBy(x: k, y: k)
            words.draw(with: CGRect(x: 0, y: y, width: full.width, height: high + 1), options: options, attributes: attributes, context: nil)
            context.restoreGState()
        }
    }

    private var numericColumns: (page: String, columns: Set<Int>)?
    private func columnIsNumbers(_ column: Int) -> Bool {
        guard let page else { return false }
        if numericColumns?.page != page.name {
            var amounts: [Int: Int] = [:], words: [Int: Int] = [:]
            for row in page.rows[page.header.upperBound...].prefix(200) {
                for cell in row.cells where !cell.text.isEmpty { if cell.number != nil { amounts[cell.column, default: 0] += 1 } else { words[cell.column, default: 0] += 1 } }
            }
            numericColumns = (page.name, Set(amounts.filter { $0.value > words[$0.key, default: 0] }.keys))
        }
        return numericColumns?.columns.contains(column) == true
    }

    // MARK: Picking a cell

    @objc private func tapped(_ tap: UITapGestureRecognizer) {
        guard let page, !page.isEmpty else { return }
        let location = tap.location(in: scroll), offset = scroll.contentOffset
        let point = CGPoint(x: location.x - offset.x, y: location.y - offset.y)
        guard point.x >= 0, point.y >= 0 else { return }
        let x = point.x < pinnedWidth ? point.x : point.x + offset.x
        let y: CGFloat
        if !page.header.isEmpty, point.y + offset.y >= headerTop, point.y + offset.y < headerTop + headerHeight {
            y = point.y + offset.y - headerTop + ys[page.header.lowerBound]
        } else { y = point.y + offset.y }
        guard x >= 0, y >= 0, x < xs[xs.count - 1], y < ys[ys.count - 1] else { choose(nil); return }
        var place = Place(row: SheetLayout.index(ys, at: y), column: SheetLayout.index(xs, at: x))
        if let span = mergesByRow[place.row]?.first(where: { $0.columns.contains(place.column) }) {
            place = Place(row: span.rows.lowerBound, column: span.columns.lowerBound)
        } else if let run = running[place.row], page.rows[place.row].cell(place.column)?.text.isEmpty ?? true, place.column < pinnedCount || run.span != nil {
            place.column = page.rows[place.row].cells[run.place].column
        }
        let isEmpty = page.rows[place.row].cell(place.column)?.text.isEmpty ?? true
        choose(isEmpty ? nil : place)
    }

    private func choose(_ place: Place?) {
        if place == selection {
            if place != nil { inspect?() }
            return
        }
        if place != nil { Haptics.play(.selection) }
        pick(place)
        picked?(place)
    }

    func pick(_ place: Place?) {
        selection = place
        placeMark()
        readable()
    }

    private func placeMark() {
        let offset = scroll.contentOffset
        letters.position(offset: offset.x, pinned: 0..<pinnedCount, start: leftEdge - offset.x, selection: selection?.column)
        numbers.position(offset: offset.y, pinned: page?.header ?? 0..<0, start: headerTop - offset.y, selection: selection?.row)
        guard let page, let selection, page.rows.indices.contains(selection.row), page.columns.indices.contains(selection.column) else {
            mark.removeFromSuperview()
            return
        }
        let span = mergesByRow[selection.row]?.first { $0.rows.lowerBound == selection.row && $0.columns.lowerBound == selection.column }
        var box = span.map(frame) ?? CGRect(x: xs[selection.column], y: ys[selection.row], width: xs[selection.column + 1] - xs[selection.column],
                                            height: ys[selection.row + 1] - ys[selection.row])
        let isHead = page.header.contains(selection.row), isLeft = selection.column < pinnedCount
        let host = isHead ? (isLeft ? corner : head) : (isLeft ? left : body)
        if let span, isLeft, span.columns.upperBound >= pinnedCount {
            box.size.width = max(pinnedWidth, box.maxX - leftEdge) - box.minX
        }
        if isHead { box.origin.y -= ys[page.header.lowerBound] }
        if mark.superview !== host { host.addSubview(mark) } else { host.bringSubviewToFront(mark) }
        mark.frame = box
    }

    /// Brings a cell into the part of the sheet nothing covers.
    func reveal(_ place: Place, animated: Bool) {
        guard let page, page.rows.indices.contains(place.row), page.columns.indices.contains(place.column) else { return }
        var offset = scroll.contentOffset
        let room = scroll.bounds.size
        if place.column >= pinnedCount {
            if xs[place.column + 1] > offset.x + room.width {
                let least = xs[place.column + 1] - room.width
                offset.x = xs[pinnedCount...place.column].map { $0 - pinnedWidth }.first { $0 >= least } ?? least
            }
            if xs[place.column] < offset.x + pinnedWidth { offset.x = xs[place.column] - pinnedWidth }
        }
        if !page.header.contains(place.row) {
            let header = place.row >= page.header.upperBound && headerHeight <= room.height * 0.6 ? headerHeight : 0
            if ys[place.row + 1] > offset.y + room.height { offset.y = ys[place.row + 1] - room.height }
            if ys[place.row] < offset.y + header { offset.y = ys[place.row] - header }
        }
        let moves = animated && !HQAccessibility.current.reduceMotion
        scroll.setContentOffset(clamped(offset), animated: moves)
        if !moves { readable() }
    }

    // MARK: Finding

    func highlight(_ places: Set<Place>) {
        guard places != found else { return }
        found = places
        tiles.values.forEach { $0.setNeedsDisplay() }
    }

    // MARK: Zooming

    @objc private func pinched(_ pinch: UIPinchGestureRecognizer) {
        switch pinch.state {
        case .began: pinchFrom = (zoom, pinch.location(in: scroll))
        case .changed:
            guard let pinchFrom else { return }
            let wanted = min(2.5, max(0.45, pinchFrom.zoom * pinch.scale))
            guard abs(wanted - zoom) > 0.03 else { return }
            let point = pinch.location(in: scroll)
            setZoom(wanted, around: CGPoint(x: point.x - scroll.contentOffset.x, y: point.y - scroll.contentOffset.y))
        default: pinchFrom = nil; readable()
        }
    }

    func setZoom(_ value: CGFloat, around point: CGPoint? = nil) {
        let wanted = min(2.5, max(0.45, value))
        guard wanted != zoom else { return }
        let offset = scroll.contentOffset
        let anchor = point ?? .zero
        let k = wanted / zoom
        zoom = wanted
        measure()
        redraw()
        // Preserve the spot between the fingers. The buttons keep the selection visible.
        scroll.contentOffset = clamped(CGPoint(x: (offset.x + anchor.x) * k - anchor.x, y: (offset.y + anchor.y) * k - anchor.y))
        if point == nil {
            if let selection { reveal(selection, animated: false) } else { readable() }
        }
        zoomChanged?(zoom)
    }

    // MARK: VoiceOver

    /// The cells on the screen, each with its row and column.
    private func readable() {
        guard let page, scroll.bounds.width > 0 else { return }
        let seen = CGRect(origin: scroll.contentOffset, size: scroll.bounds.size)
        var made: [SheetCellElement] = []
        let columns = SheetLayout.range(xs, from: seen.minX + pinnedWidth, to: seen.maxX)
        var rows = Array(SheetLayout.range(ys, from: seen.minY, to: seen.maxY))
        if !page.header.isEmpty {
            rows.removeAll { !page.header.contains($0) && $0 >= page.header.upperBound && ys[$0 + 1] <= headerTop + headerHeight }
            if headerTop < seen.maxY && headerTop + headerHeight > seen.minY {
                rows = Array(page.header) + rows.filter { !page.header.contains($0) }
            }
        }
        for row in rows {
            for cell in page.rows[row].cells where !cell.text.isEmpty && (cell.column < pinnedCount || columns.contains(cell.column)) {
                let element = SheetCellElement(accessibilityContainer: scroll), place = Place(row: row, column: cell.column)
                let isHead = page.header.contains(row), heading = row < page.header.upperBound || cell.column < pinnedCount ? nil : page.heading(cell.column)
                let label = isHead || cell.column < pinnedCount ? nil : page.label(row)
                element.accessibilityLabel = [label, heading, cell.text].compactMap { $0 }.reduce(into: [String]()) { if $0.last != $1 { $0.append($1) } }
                    .joined(separator: ", ")
                element.accessibilityTraits = isHead ? [.header, .button] : .button
                if place == selection { element.accessibilityTraits.insert(.selected) }
                element.accessibilityIdentifier = "sheet.cell." + page.reference(row: row, column: cell.column)
                element.accessibilityFrameInContainerSpace = CGRect(
                    x: xs[cell.column] + (cell.column < pinnedCount ? leftEdge : 0),
                    y: isHead ? ys[row] - ys[page.header.lowerBound] + headerTop : ys[row],
                    width: xs[cell.column + 1] - xs[cell.column], height: ys[row + 1] - ys[row])
                element.activate = { [weak self] in self?.choose(place) }
                made.append(element)
            }
        }
        scroll.accessibilityElements = made
    }
}

private final class SheetCellElement: UIAccessibilityElement {
    var activate: (() -> Void)?
    override func accessibilityActivate() -> Bool { activate?(); return activate != nil }
}

private final class SheetTile: UIView {
    var paint: ((CGContext) -> Void)?

    init() {
        super.init(frame: .zero)
        isOpaque = true
        isUserInteractionEnabled = false
        contentMode = .redraw
        isAccessibilityElement = false
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func draw(_ rect: CGRect) {
        if let context = UIGraphicsGetCurrentContext() { paint?(context) }
    }
}
