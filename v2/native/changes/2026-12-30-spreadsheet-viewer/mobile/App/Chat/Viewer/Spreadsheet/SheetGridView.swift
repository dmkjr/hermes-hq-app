import UIKit

/// A sheet drawn in the app's own type and colours. The header row stays at the top and the first column at the left.
/// Only what is on the screen is drawn, in tiles, so a long sheet scrolls as easily as a short one.
final class SheetGridView: UIView, UIScrollViewDelegate {
    struct Place: Hashable { var row: Int, column: Int }

    var picked: ((Place?) -> Void)?
    private(set) var selection: Place?
    private(set) var page: SheetPage?
    private(set) var layout = SheetLayout()

    let scroll = UIScrollView()
    private let body = UIView(), left = UIView(), over = UIView(), head = UIView(), corner = UIView()
    private let headRule = UIView(), leftRule = UIView(), strip = UIView(), mark = UIView()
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
        var line = UIColor.separator, band = UIColor.secondarySystemFill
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
        for layer in [body, left, over, head, corner] { layer.clipsToBounds = false; scroll.addSubview(layer) }
        over.isUserInteractionEnabled = false
        strip.isUserInteractionEnabled = false
        strip.isHidden = true
        over.addSubview(strip)
        scroll.addSubview(headRule)
        scroll.addSubview(leftRule)
        mark.isUserInteractionEnabled = false
        mark.layer.borderWidth = 2
        mark.layer.cornerRadius = HQRadius.chip
        mark.layer.cornerCurve = .continuous
        addGestureRecognizer(UITapGestureRecognizer(target: self, action: #selector(tapped(_:))))
        addGestureRecognizer(UIPinchGestureRecognizer(target: self, action: #selector(pinched(_:))))
        registerForTraitChanges([UITraitUserInterfaceStyle.self, ThemeGenerationTrait.self, UITraitAccessibilityContrast.self]) { (grid: SheetGridView, _) in
            grid.redraw()
        }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    // MARK: Showing a sheet

    static var bodyFont: UIFont { digits(HQFont.scaled(15, like: .subheadline)) }
    static var boldFont: UIFont { digits(HQFont.scaled(15, weight: .semibold, like: .subheadline)) }

    /// Digits of one width, so amounts line up.
    private static func digits(_ font: UIFont) -> UIFont {
        let feature: [UIFontDescriptor.FeatureKey: Int] = [.type: kNumberSpacingType, .selector: kMonospacedNumbersSelector]
        return UIFont(descriptor: font.fontDescriptor.addingAttributes([.featureSettings: [feature]]), size: font.pointSize)
    }

    func show(_ page: SheetPage, layout: SheetLayout, keepsPlace: Bool) {
        let from = scroll.contentOffset
        self.page = page
        self.layout = layout
        if !keepsPlace { zoom = 1; found = []; pick(nil) }
        mergesByRow = [:]
        for span in page.merges { for row in span.rows { mergesByRow[row, default: []].append(span) } }
        running = [:]
        if layout.pinned > 0 {
            for (index, row) in page.rows.enumerated() where !page.header.contains(index) {
                guard let place = row.cells.lastIndex(where: { $0.column < layout.pinned && !$0.text.isEmpty }) else { continue }
                let cell = row.cells[place]
                let span = page.merges.first { $0.rows.lowerBound == index && $0.columns.lowerBound == cell.column }
                if let span { if span.columns.upperBound >= layout.pinned { running[index] = Running(place: place, span: span) } }
                else if SheetLayout.runsOver(page, row, place, style: page.style(cell)),
                        SheetLayout.nextWords(row, after: place).map({ $0 >= layout.pinned }) ?? true { running[index] = Running(place: place, span: nil) }
            }
        }
        measure()
        redraw()
        scroll.contentOffset = keepsPlace ? clamped(from) : CGPoint(x: 0, y: -scroll.contentInset.top)
        place()
        readable()
    }

    private func measure() {
        xs = layout.xs.map { $0 * zoom }
        ys = layout.ys.map { $0 * zoom }
        scroll.contentSize = CGSize(width: xs[xs.count - 1], height: ys[ys.count - 1])
    }

    private func clamped(_ offset: CGPoint) -> CGPoint {
        let inset = scroll.contentInset
        return CGPoint(x: max(0, min(offset.x, scroll.contentSize.width - scroll.bounds.width)),
                       y: max(-inset.top, min(offset.y, scroll.contentSize.height + inset.bottom - scroll.bounds.height)))
    }

    var canFit: Bool { layout.canFit }

    var bottomInset: CGFloat {
        get { scroll.contentInset.bottom }
        set {
            guard scroll.contentInset.bottom != newValue else { return }
            scroll.contentInset.bottom = newValue
            scroll.verticalScrollIndicatorInsets.bottom = newValue
            scroll.horizontalScrollIndicatorInsets.bottom = newValue
        }
    }

    private func redraw() {
        func color(_ color: UIColor) -> SheetColor {
            var (r, g, b, a): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
            color.resolvedColor(with: traitCollection).getRed(&r, green: &g, blue: &b, alpha: &a)
            return SheetColor(red: r, green: g, blue: b)   // token-ok: workbook RGB color
        }
        look = Look(ground: color(ChatPalette.page), ink: color(ChatPalette.label), tint: color(ChatPalette.tint),
                    line: ChatPalette.separator.resolvedColor(with: traitCollection), band: ChatPalette.fill3.resolvedColor(with: traitCollection))
        backgroundColor = ChatPalette.page
        for layer in [left, head, corner] { layer.backgroundColor = ChatPalette.page }
        headRule.backgroundColor = ChatPalette.separator
        leftRule.backgroundColor = ChatPalette.separator
        strip.backgroundColor = ChatPalette.tint.withAlphaComponent(HQAlpha.selected)
        mark.layer.borderColor = ChatPalette.tint.resolvedColor(with: traitCollection).cgColor
        for tile in tiles.values { tile.removeFromSuperview(); spare.append(tile) }
        tiles = [:]
        titles.values.forEach { $0.removeFromSuperview() }
        titles = [:]
        place()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if scroll.frame != bounds { scroll.frame = bounds }
        place()
    }

    // MARK: Placing

    func scrollViewDidScroll(_ scrollView: UIScrollView) { place() }
    /// Stops where a column starts: half of a number beside the pinned column reads as another number.
    func scrollViewWillEndDragging(_ scrollView: UIScrollView, withVelocity velocity: CGPoint, targetContentOffset: UnsafeMutablePointer<CGPoint>) {
        targetContentOffset.pointee.x = columnStart(near: targetContentOffset.pointee.x)
    }

    private func columnStart(near x: CGFloat) -> CGFloat {
        let end = scroll.contentSize.width - scroll.bounds.width
        guard layout.pinned > 0, x > 0, x < end - 1 else { return x }
        // A wide column of words can be read part by part.
        let starts = xs[layout.pinned...].map { $0 - pinnedWidth }
        guard let next = starts.firstIndex(where: { $0 > x }), next > starts.startIndex else { return x }
        let from = starts[next - 1], to = starts[next]
        guard to - from <= (scroll.bounds.width - pinnedWidth) * 0.6 else { return x }
        return min(end, x - from < to - x ? from : to)
    }

    func scrollViewDidEndDecelerating(_ scrollView: UIScrollView) { readable() }
    func scrollViewDidEndDragging(_ scrollView: UIScrollView, willDecelerate: Bool) { if !willDecelerate { readable() } }
    func scrollViewDidEndScrollingAnimation(_ scrollView: UIScrollView) { readable() }

    private var pinnedWidth: CGFloat { xs[min(layout.pinned, xs.count - 1)] }
    private var headerHeight: CGFloat { page.map { $0.header.isEmpty ? 0 : ys[$0.header.upperBound] - ys[$0.header.lowerBound] } ?? 0 }
    /// Pulled past its start, a pinned part goes with the sheet.
    private var leftEdge: CGFloat { max(0, scroll.contentOffset.x) }
    private var headerTop: CGFloat {
        guard let page, !page.header.isEmpty else { return 0 }
        return max(ys[page.header.lowerBound], scroll.contentOffset.y)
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
                label.numberOfLines = span.rows.count > 1 || style.wraps ? 0 : 1
                label.textAlignment = style.alignment == .center ? .center : style.alignment == .right ? .right : .natural
            } else {
                let next = SheetLayout.nextWords(page.rows[row], after: run.place)
                end = max(min((next.map { xs[$0] } ?? .greatestFiniteMagnitude) - seen.minX, seen.width), pinnedWidth)
                label.textAlignment = .natural
                label.numberOfLines = next == nil ? SheetLayout.maxLines : 1
            }
            start += pad + CGFloat(style.indent) * 10 * zoom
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
        guard isDark else { return fill }
        if fill.luminance > 0.3 { return look.ground.mixed(with: vivid(fill), 0.26) }
        return fill.contrast(with: look.ground) < 1.2 ? fill.mixed(with: .white, 0.12) : fill
    }

    /// A pale colour with its hue brought out, or it would only read as grey.
    private func vivid(_ color: SheetColor) -> SheetColor {
        let low = min(color.red, color.green, color.blue), high = max(color.red, color.green, color.blue)
        guard high - low > 0.02 else { return color }
        let part = min(1, (high - low) * 3.2)
        func pull(_ c: Double) -> Double { let full = (c - low) / (high - low); return c * (1 - part) + full * part }
        return SheetColor(red: pull(color.red), green: pull(color.green), blue: pull(color.blue))   // token-ok: workbook RGB color
    }

    private func ground(_ style: SheetCellStyle, header: Bool) -> SheetColor { fill(style) ?? look.ground }

    private func ink(_ cell: SheetCell, _ style: SheetCellStyle, on ground: SheetColor) -> SheetColor {
        if let ink = cell.ink ?? style.ink, ink.luminance > 0.012 { return ink.readable(on: ground, least: isDark && ground == look.ground ? 7 : 4.5) }
        if look.ink.contrast(with: ground) >= 4.5 { return look.ink }
        return SheetColor.white.contrast(with: ground) > SheetColor.black.contrast(with: ground) ? .white : .black
    }

    private func font(_ style: SheetCellStyle, header: Bool, scaled: Bool = true) -> UIFont {
        let grown = SheetLayout.grown(style)
        let key = FontKey(bold: style.bold || header, italic: style.italic, grown: Int(grown * 100), scaled: scaled)
        if let font = look.fonts[key] { return font }
        let base = key.bold ? Self.boldFont : Self.bodyFont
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
        let columns = part == .left || part == .corner ? 0..<layout.pinned : layout.pinned..<page.columns.count
        let isHead = part == .head || part == .corner
        let hair = 1 / max(1, traitCollection.displayScale)
        let k = layout.scale * zoom
        for row in SheetLayout.range(ys, from: area.minY, to: area.maxY) where page.header.contains(row) == isHead {
            let line = page.rows[row], top = ys[row], tall = ys[row + 1] - top
            let spans = mergesByRow[row] ?? []
            if isHead, !line.cells.contains(where: { page.style($0).fill != nil }) {
                context.setFillColor(look.band.cgColor)
                context.fill(CGRect(x: area.minX, y: top, width: area.width, height: tall))
            }
            func covers(_ cell: SheetCell) -> SheetSpan? { spans.first { $0.columns.contains(cell.column) } }

            for cell in line.cells where columns.contains(cell.column) || covers(cell) != nil {
                let span = covers(cell)
                let isStart = span.map { $0.rows.lowerBound == row && $0.columns.lowerBound == cell.column } ?? true
                if !isStart { continue }
                guard let fill = fill(page.style(cell)) else { continue }
                context.setFillColor(uiColor(fill).cgColor)
                context.fill((span.map(frame) ?? CGRect(x: xs[cell.column], y: top, width: xs[cell.column + 1] - xs[cell.column], height: tall)))
            }
            // A merged block that started in a row above.
            for span in spans where span.rows.lowerBound < row {
                guard let start = page.rows[span.rows.lowerBound].cell(span.columns.lowerBound), let fill = fill(page.style(start)) else { continue }
                context.setFillColor(uiColor(fill).cgColor)
                context.fill(frame(span))
            }
            for cell in line.cells where found.contains(Place(row: row, column: cell.column)) && columns.contains(cell.column) {
                context.setFillColor(uiColor(look.tint).withAlphaComponent(0.24).cgColor)
                context.fill(CGRect(x: xs[cell.column], y: top, width: xs[cell.column + 1] - xs[cell.column], height: tall))
            }

            // One quiet line under a row, not through a merged block.
            if !isHead, tall > 0 {
                context.setFillColor(look.line.cgColor)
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
            var most = cell.isWords ? layout.lines(cell.column, isHead: isHead) : 1
            if span == nil, !isHead, SheetLayout.runsOver(page, line, place, style: style) {
                let next = SheetLayout.nextWords(line, after: place)
                box.size.width = (next.map { xs[$0] } ?? xs[xs.count - 1]) - box.minX
                most = next == nil ? SheetLayout.maxLines : 1
            }
            guard box.maxX > area.minX, box.maxY > area.minY else { continue }
            box = box.insetBy(dx: SheetLayout.padH * k, dy: 0)
            let indent = CGFloat(style.indent) * 10 * k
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

    private var numbers: (page: String, columns: Set<Int>)?
    private func columnIsNumbers(_ column: Int) -> Bool {
        guard let page else { return false }
        if numbers?.page != page.name {
            var amounts: [Int: Int] = [:], words: [Int: Int] = [:]
            for row in page.rows[page.header.upperBound...].prefix(200) {
                for cell in row.cells where !cell.text.isEmpty { if cell.number != nil { amounts[cell.column, default: 0] += 1 } else { words[cell.column, default: 0] += 1 } }
            }
            numbers = (page.name, Set(amounts.filter { $0.value > words[$0.key, default: 0] }.keys))
        }
        return numbers?.columns.contains(column) == true
    }

    // MARK: Picking a cell

    @objc private func tapped(_ tap: UITapGestureRecognizer) {
        guard let page, !page.isEmpty else { return }
        let point = tap.location(in: self), offset = scroll.contentOffset
        let x = point.x < pinnedWidth ? point.x : point.x + offset.x
        let y: CGFloat
        if !page.header.isEmpty, point.y + offset.y >= headerTop, point.y + offset.y < headerTop + headerHeight {
            y = point.y + offset.y - headerTop + ys[page.header.lowerBound]
        } else { y = point.y + offset.y }
        guard x >= 0, y >= 0, x < xs[xs.count - 1], y < ys[ys.count - 1] else { choose(nil); return }
        var place = Place(row: SheetLayout.index(ys, at: y), column: SheetLayout.index(xs, at: x))
        if let span = mergesByRow[place.row]?.first(where: { $0.columns.contains(place.column) }) {
            place = Place(row: span.rows.lowerBound, column: span.columns.lowerBound)
        } else if let run = running[place.row], page.rows[place.row].cell(place.column)?.text.isEmpty ?? true, place.column < layout.pinned || run.span != nil {
            place.column = page.rows[place.row].cells[run.place].column
        }
        let isEmpty = page.rows[place.row].cell(place.column)?.text.isEmpty ?? true
        choose(isEmpty || place == selection ? nil : place)
    }

    private func choose(_ place: Place?) {
        guard place != selection else { return }
        if place != nil { Haptics.play(.selection) }
        pick(place)
        picked?(place)
    }

    func pick(_ place: Place?) {
        selection = place
        placeMark()
    }

    private func placeMark() {
        guard let page, let selection, page.rows.indices.contains(selection.row), page.columns.indices.contains(selection.column) else {
            mark.removeFromSuperview()
            strip.isHidden = true
            return
        }
        let span = mergesByRow[selection.row]?.first { $0.rows.lowerBound == selection.row && $0.columns.lowerBound == selection.column }
        var box = span.map(frame) ?? CGRect(x: xs[selection.column], y: ys[selection.row], width: xs[selection.column + 1] - xs[selection.column],
                                            height: ys[selection.row + 1] - ys[selection.row])
        let isHead = page.header.contains(selection.row), isLeft = selection.column < layout.pinned
        let host = isHead ? (isLeft ? corner : head) : (isLeft ? left : body)
        if isHead { box.origin.y -= ys[page.header.lowerBound] }
        if mark.superview !== host { host.addSubview(mark) } else { host.bringSubviewToFront(mark) }
        mark.frame = box
        strip.isHidden = isHead
        strip.frame = CGRect(x: 0, y: ys[selection.row], width: scroll.bounds.width, height: ys[selection.row + 1] - ys[selection.row])
    }

    /// Brings a cell into the part of the sheet nothing covers.
    func reveal(_ place: Place, animated: Bool) {
        guard let page, page.rows.indices.contains(place.row), page.columns.indices.contains(place.column) else { return }
        var offset = scroll.contentOffset
        let room = CGSize(width: scroll.bounds.width, height: scroll.bounds.height - scroll.contentInset.bottom)
        if place.column >= layout.pinned {
            if xs[place.column + 1] > offset.x + room.width {
                let least = xs[place.column + 1] - room.width
                offset.x = xs[layout.pinned...place.column].map { $0 - pinnedWidth }.first { $0 >= least } ?? least
            }
            if xs[place.column] < offset.x + pinnedWidth { offset.x = xs[place.column] - pinnedWidth }
        }
        if !page.header.contains(place.row) {
            let header = place.row >= page.header.upperBound ? headerHeight : 0
            if ys[place.row + 1] > offset.y + room.height { offset.y = ys[place.row + 1] - room.height }
            if ys[place.row] < offset.y + header { offset.y = ys[place.row] - header }
        }
        scroll.setContentOffset(clamped(offset), animated: animated && !HQAccessibility.current.reduceMotion)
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
        case .began: pinchFrom = (zoom, pinch.location(in: self))
        case .changed:
            guard let pinchFrom else { return }
            let wanted = min(2.5, max(0.45, pinchFrom.zoom * pinch.scale))
            guard abs(wanted - zoom) > 0.03 else { return }
            let anchor = pinch.location(in: self), offset = scroll.contentOffset, k = wanted / zoom
            zoom = wanted
            measure()
            redraw()
            // The cell under the fingers stays there.
            scroll.contentOffset = clamped(CGPoint(x: (offset.x + anchor.x) * k - anchor.x, y: (offset.y + anchor.y) * k - anchor.y))
        default: pinchFrom = nil; readable()
        }
    }

    // MARK: VoiceOver

    /// The cells on the screen, each with its row and column.
    private func readable() {
        guard let page, scroll.bounds.width > 0 else { return }
        let seen = CGRect(origin: scroll.contentOffset, size: scroll.bounds.size)
        var made: [SheetCellElement] = []
        let columns = SheetLayout.range(xs, from: seen.minX, to: seen.maxX)
        var rows = Array(SheetLayout.range(ys, from: seen.minY, to: seen.maxY))
        if !page.header.isEmpty { rows = Array(page.header) + rows.filter { !page.header.contains($0) } }
        for row in rows {
            for cell in page.rows[row].cells where !cell.text.isEmpty && (cell.column < layout.pinned || columns.contains(cell.column)) {
                let element = SheetCellElement(accessibilityContainer: scroll), place = Place(row: row, column: cell.column)
                let isHead = page.header.contains(row), heading = row < page.header.upperBound || cell.column < layout.pinned ? nil : page.heading(cell.column)
                let label = isHead || cell.column < layout.pinned ? nil : page.label(row)
                element.accessibilityLabel = [label, heading, cell.text].compactMap { $0 }.reduce(into: [String]()) { if $0.last != $1 { $0.append($1) } }
                    .joined(separator: ", ")
                element.accessibilityTraits = isHead ? [.header, .button] : .button
                element.accessibilityIdentifier = "sheet.cell." + page.reference(row: row, column: cell.column)
                element.accessibilityFrameInContainerSpace = CGRect(
                    x: xs[cell.column] + (cell.column < layout.pinned ? leftEdge : 0),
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
