import UIKit

/// How wide words are, from each letter's own width: quick enough to size every cell of a long sheet off the main thread.
nonisolated struct SheetInk: Sendable, Equatable {
    var lineHeight: CGFloat
    private var ascii: [CGFloat]
    private var wide: CGFloat
    private var other: CGFloat

    init(_ font: UIFont) {
        lineHeight = ceil(font.lineHeight)
        ascii = (0..<128).map { code in
            code < 32 ? 0 : (String(UnicodeScalar(UInt8(code))) as NSString).size(withAttributes: [.font: font]).width
        }
        wide = ("漢" as NSString).size(withAttributes: [.font: font]).width
        other = ("ö" as NSString).size(withAttributes: [.font: font]).width
    }

    func width(_ words: some StringProtocol) -> CGFloat {
        var total: CGFloat = 0
        for scalar in words.unicodeScalars { total += scalar.value < 128 ? ascii[Int(scalar.value)] : scalar.value > 0x2E7F ? wide : other }
        return total
    }

    func longestWord(_ words: String) -> CGFloat {
        words.split(whereSeparator: \.isWhitespace).reduce(0) { max($0, width($1)) }
    }

    /// The lines `words` take in `room`, breaking between words and inside one that is too long.
    func lines(_ words: String, in room: CGFloat) -> Int {
        guard room > 0 else { return 1 }
        var count = 0
        for paragraph in words.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline) {
            count += 1
            var used: CGFloat = 0
            for word in paragraph.split(separator: " ", omittingEmptySubsequences: false) {
                let wide = width(word)
                if used > 0, used + ascii[32] + wide > room { count += 1; used = 0 }
                if wide > room { count += Int(ceil(wide / room)) - 1; used = wide.truncatingRemainder(dividingBy: room) } else { used += (used > 0 ? ascii[32] : 0) + wide }
            }
        }
        return max(1, count)
    }
}

/// Where a sheet's rows and columns sit. Columns are as wide as what is in them, not as wide as the file says: a file
/// made on a computer leaves them cut off, or far too wide, on a phone.
nonisolated struct SheetLayout: Sendable {
    struct Request: Sendable, Equatable {
        var width: CGFloat
        var ink: SheetInk
        var bold: SheetInk
        /// Show every column across the screen, as small as it takes.
        var fits = false
    }

    static let padH: CGFloat = 7
    static let padV: CGFloat = 7
    static let maxLines = 4

    /// A workbook often indents every cell, including narrow headings and amounts.
    static func indent(_ style: SheetCellStyle) -> CGFloat { CGFloat(style.indent) * 3 }

    /// Leading edges, one more than there are columns or rows.
    private(set) var xs: [CGFloat] = [0]
    private(set) var ys: [CGFloat] = [0]
    /// Columns that stay at the left. None when the whole sheet fits.
    private(set) var pinned = 0
    /// Below 1 only when Fit to Screen has to shrink the words.
    private(set) var scale: CGFloat = 1

    /// Wider than the screen, and still readable with every column on it.
    private(set) var canFit = false
    private static let smallestScale: CGFloat = 0.62

    /// A distant notes column shouldn't leave blank lines under every number in a wide report.
    private var compactFrom = Int.max

    func lineLimit(_ cell: SheetCell, style: SheetCellStyle, header: Bool) -> Int {
        guard cell.isWords else { return 1 }
        return header || style.wraps || cell.column < compactFrom ? Self.maxLines : 1
    }

    var size: CGSize { CGSize(width: xs.last ?? 0, height: ys.last ?? 0) }
    var pinnedWidth: CGFloat { xs[pinned] }

    init() {}

    init(_ page: SheetPage, _ request: Request) {
        let count = page.columns.count
        guard count > 0 else { return }
        let narrow = request.width < 500
        let cap: CGFloat = request.ink.lineHeight * (narrow ? 11 : 15)
        var natural = Array(repeating: CGFloat(0), count: count), least = natural, isWords = Array(repeating: true, count: count)
        var heading = natural, headingWord = natural
        let merged = Dictionary(page.merges.map { ($0.rows.lowerBound << 16 | $0.columns.lowerBound, $0) },
                                uniquingKeysWith: { first, _ in first })
        for (index, row) in page.rows.enumerated() {
            for (place, cell) in row.cells.enumerated() where !cell.text.isEmpty {
                if merged[index << 16 | cell.column] != nil { continue }
                let style = page.style(cell), isHeader = page.header.contains(index)
                let ink = style.bold || isHeader ? request.bold : request.ink
                let grown = Self.grown(style), indent = Self.indent(style)
                let wide = ink.width(cell.text) * grown + indent
                if isHeader {
                    heading[cell.column] = max(heading[cell.column], wide)
                    headingWord[cell.column] = max(headingWord[cell.column], ink.longestWord(cell.text) * grown + indent)
                    continue
                }
                // A title or a note with nothing beside it runs on over the empty cells.
                if Self.runsOver(page, row, place, style: style), wide > cap * 0.6 || row.cells.count == 1 { continue }
                natural[cell.column] = max(natural[cell.column], wide)
                if cell.isWords { least[cell.column] = max(least[cell.column], min(cap, ink.longestWord(cell.text) * grown + indent)) }
                else { least[cell.column] = max(least[cell.column], wide); isWords[cell.column] = false }
            }
        }
        var widths = (0..<count).map { column -> CGFloat in
            if natural[column] == 0, heading[column] == 0 { return 18 }   // a spacer
            // Leave room beside a name for the first amount. Longer names wrap at word boundaries.
            let textWidth = narrow ? min(cap, request.width * 0.41) : cap
            let room = max(min(natural[column], isWords[column] ? textWidth : cap * 1.5),
                           headingWord[column], min(heading[column], request.bold.lineHeight * 4.5))
            return ceil(min(room, cap * 1.5)) + 2 * Self.padH + 2
        }
        let smallest = (0..<count).map { column in
            widths[column] <= 18 ? widths[column] : min(widths[column], ceil(max(least[column], headingWord[column], 32)) + 2 * Self.padH + 2)
        }

        // Room to spare goes to the columns in proportion. A little too wide, the columns of words give some up.
        let total = widths.reduce(0, +)
        canFit = total > request.width && smallest.reduce(0, +) * Self.smallestScale <= request.width
        let fits = request.fits && canFit
        if total < request.width {
            let spare = request.width - total, most = narrow ? 1.9 : 1.6
            let grow = min(1 + spare / total, most)
            widths = widths.map { $0 <= 18 ? $0 : ($0 * grow).rounded(.down) }
        } else if fits || total < request.width * 1.3 {
            let give = zip(widths, smallest).map { $0 - $1 }, all = give.reduce(0, +)
            if all > 0, fits || all >= total - request.width {
                let part = min(1, (total - request.width) / all)
                widths = zip(widths, give).map { ($0 - $1 * part).rounded(.down) }
            }
        }
        let made = widths.reduce(0, +)
        if fits, made > request.width { scale = request.width / made }
        if made * scale > request.width + 1 {
            // A narrow rank or ID column on its own is little help when reading the amounts.
            // Keep its adjacent name as well when at least one full amount still fits.
            let hasNames = count > 2 && !isWords[0] && isWords[1] && natural[1] > 0
                && widths[0] < request.width * 0.2 && widths.prefix(3).reduce(0, +) <= request.width
            var wanted = max(page.pinnedColumns, 1)
            if page.pinnedColumns == 0, natural[0] == 0, heading[0] == 0, count > 1 { wanted = 2 }
            wanted = min(max(wanted, hasNames ? 2 : 1), count - 1)
            let most = request.width * (hasNames ? 0.66 : narrow ? 0.42 : 0.4)
            while wanted > 1, widths[..<wanted].reduce(0, +) > most { wanted -= 1 }
            if wanted == 1, widths[0] > most { widths[0] = max(floor(most), min(smallest[0], request.width * 0.55)) }
            pinned = max(0, wanted)

            // Avoid opening on half a number. Let a preceding label wrap a little sooner, or give
            // the visible columns the spare space when another amount would squeeze the label.
            var used: CGFloat = 0
            for column in widths.indices {
                let extra = used + widths[column] - request.width
                if extra <= 0 { used += widths[column]; continue }
                guard !isWords[column], column > pinned else { break }
                if let label = (0..<column).last(where: { isWords[$0] && widths[$0] > smallest[$0] }),
                   extra <= min(widths[label] * 0.14, widths[label] - smallest[label]) {
                    widths[label] -= extra
                } else if request.width - used < used * 0.25 || extra < widths[column] * 0.25 {
                    let visible = CGFloat(column - pinned)
                    let slot = (request.width - widths[..<pinned].reduce(0, +)) / visible
                    // Give comparable amounts the same space all the way across. After a
                    // swipe the next set of digits should still end at the screen edge.
                    if narrow, !isWords[pinned...].contains(true), widths[pinned...].allSatisfy({ $0 <= slot }) {
                        for i in pinned..<count { widths[i] = slot }
                    } else {
                        let share = (request.width - used) / visible
                        for i in pinned..<column { widths[i] += share }
                    }
                }
                break
            }
        }
        xs = [0]
        for width in widths { xs.append(xs[xs.count - 1] + width * scale) }
        if isWords.count(where: { !$0 }) * 2 >= count, let edge = xs.firstIndex(where: { $0 >= request.width }) {
            compactFrom = edge
        }

        ys = [0]
        ys.reserveCapacity(page.rows.count + 1)
        var mergedBottom: [Int: CGFloat] = [:]
        for (index, row) in page.rows.enumerated() {
            var tall: CGFloat = 0
            for (place, cell) in row.cells.enumerated() where !cell.text.isEmpty {
                let style = page.style(cell), grown = Self.grown(style), isHeader = page.header.contains(index)
                let ink = style.bold || isHeader ? request.bold : request.ink
                var lines = 1
                if cell.isWords {
                    let span = merged[index << 16 | cell.column]
                    var end = cell.column + 1
                    if let span {
                        end = span.columns.upperBound + 1
                    } else if !isHeader, Self.runsOver(page, row, place, style: style) {
                        end = Self.nextWords(row, after: place) ?? count
                    }
                    // A title crossing the frozen edge is drawn over the visible part of the sheet.
                    let across = !isHeader && cell.column < pinned && end > pinned
                    let right = across ? min(request.width, xs[end]) : xs[end]
                    let room = (right - xs[cell.column]) / scale - 2 * Self.padH - Self.indent(style)
                    let limit = span == nil ? lineLimit(cell, style: style, header: isHeader) : Self.maxLines
                    if limit > 1 { lines = min(limit, ink.lines(cell.text, in: (room - 1) / grown)) }
                    if let span, span.rows.count > 1 {
                        let height = ceil(CGFloat(lines) * ink.lineHeight * grown + 2 * Self.padV) * scale
                        let bottom = span.rows.upperBound
                        mergedBottom[bottom] = max(mergedBottom[bottom] ?? 0, ys[index] + height)
                        lines = 1
                    }
                }
                tall = max(tall, CGFloat(lines) * ink.lineHeight * grown)
            }
            let bottom = ys[index] + (tall == 0 ? 18 : ceil(tall + 2 * Self.padV)) * scale
            ys.append(max(bottom, mergedBottom[index] ?? 0))
        }
    }

    /// Type set larger in the file stays larger here, up to a page title. Small type is brought up to be read.
    static func grown(_ style: SheetCellStyle) -> CGFloat { style.size > 12 ? min(1.5, CGFloat(style.size / 12)) : 1 }

    /// Words with only empty cells after them, which Excel lets run on.
    static func runsOver(_ page: SheetPage, _ row: SheetRow, _ place: Int, style: SheetCellStyle) -> Bool {
        let cell = row.cells[place]
        guard cell.isWords, !style.wraps, style.alignment == .general || style.alignment == .left, cell.column + 1 < page.columns.count,
              !cell.text.contains(where: \.isNewline) else { return false }
        let next = nextWords(row, after: place)
        return next == nil || next! > cell.column + 1
    }

    /// The next column with something written in it.
    static func nextWords(_ row: SheetRow, after place: Int) -> Int? {
        row.cells[(place + 1)...].first { !$0.text.isEmpty }?.column
    }

    /// The row or column at a point along one of the edges.
    static func index(_ edges: [CGFloat], at point: CGFloat) -> Int {
        var low = 0, high = max(0, edges.count - 2)
        while low < high {
            let middle = (low + high + 1) / 2
            if edges[middle] <= point { low = middle } else { high = middle - 1 }
        }
        return low
    }

    static func range(_ edges: [CGFloat], from: CGFloat, to: CGFloat) -> Range<Int> {
        guard edges.count > 1, to > from, to > 0, from < edges[edges.count - 1] else { return 0..<0 }
        return index(edges, at: max(0, from))..<(index(edges, at: to - 0.01) + 1)
    }

    func frame(_ span: SheetSpan) -> CGRect {
        CGRect(x: xs[span.columns.lowerBound], y: ys[span.rows.lowerBound],
               width: xs[span.columns.upperBound + 1] - xs[span.columns.lowerBound], height: ys[span.rows.upperBound + 1] - ys[span.rows.lowerBound])
    }
}
