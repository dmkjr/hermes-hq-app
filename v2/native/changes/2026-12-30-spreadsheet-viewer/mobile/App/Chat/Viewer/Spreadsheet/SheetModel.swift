import CoreGraphics
import Foundation

// A spreadsheet as the phone shows it (`SpreadsheetController`). The files are read by `SheetBook`.

nonisolated struct SheetColor: Hashable, Sendable {
    var red: Double, green: Double, blue: Double

    init(red: Double, green: Double, blue: Double) {
        self.red = min(1, max(0, red)); self.green = min(1, max(0, green)); self.blue = min(1, max(0, blue))
    }

    /// "FF1F3864" or "1F3864".
    init?(hex: String) {
        guard hex.count == 6 || hex.count == 8, let value = UInt32(hex.suffix(6), radix: 16) else { return nil }
        self.init(red: Double(value >> 16 & 255) / 255, green: Double(value >> 8 & 255) / 255, blue: Double(value & 255) / 255)
    }

    /// WCAG relative luminance.
    var luminance: Double {
        func linear(_ c: Double) -> Double { c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
        return 0.2126 * linear(red) + 0.7152 * linear(green) + 0.0722 * linear(blue)
    }

    func contrast(with other: SheetColor) -> Double {
        let a = luminance, b = other.luminance
        return (max(a, b) + 0.05) / (min(a, b) + 0.05)
    }

    func mixed(with other: SheetColor, _ part: Double) -> SheetColor {
        SheetColor(red: red + (other.red - red) * part, green: green + (other.green - green) * part, blue: blue + (other.blue - blue) * part)   // token-ok: workbook RGB color
    }

    /// Excel's tint: toward white above zero, toward black below.
    func tinted(_ tint: Double) -> SheetColor {
        tint >= 0 ? mixed(with: .white, min(1, tint)) : mixed(with: .black, min(1, -tint))
    }

    /// Near-white stripes should stay close to the page. Give stronger highlights more of their original hue.
    func darkFill(on page: SheetColor) -> SheetColor {
        guard luminance > 0.3 else { return contrast(with: page) < 1.2 ? mixed(with: .white, 0.12) : self }
        let low = min(red, green, blue), range = max(red, green, blue) - low
        let strength = 0.05 + 0.17 * min(1, (1 - low) * 5)
        guard range > 0.02 else { return page.mixed(with: self, strength) }
        let hue = SheetColor(red: (red - low) / range, green: (green - low) / range, blue: (blue - low) / range)   // token-ok: workbook RGB color
        return page.mixed(with: mixed(with: hue, min(1, range * 6)), strength)
    }

    /// This colour moved just far enough to be read on `ground`.
    func readable(on ground: SheetColor, least: Double = 4.5) -> SheetColor {
        guard contrast(with: ground) < least else { return self }
        let end: SheetColor = SheetColor.white.contrast(with: ground) > SheetColor.black.contrast(with: ground) ? .white : .black
        for step in 1...10 {
            let moved = mixed(with: end, Double(step) / 10)
            if moved.contrast(with: ground) >= least { return moved }
        }
        return end
    }

    static let white = SheetColor(red: 1, green: 1, blue: 1)   // token-ok: workbook RGB color
    static let black = SheetColor(red: 0, green: 0, blue: 0)   // token-ok: workbook RGB color
}

nonisolated struct SheetCellStyle: Hashable, Sendable {
    enum Alignment: Sendable { case general, left, center, right }
    var bold = false
    var italic = false
    var underline = false
    var strike = false
    /// Points in the file. 11 is Excel's ordinary size.
    var size = 11.0
    var ink: SheetColor?
    var fill: SheetColor?
    var alignment = Alignment.general
    var wraps = false
    var indent = 0
    /// The number format's code. Nil is General.
    var format: String?
}

nonisolated struct SheetCell: Sendable, Equatable {
    /// The place in `SheetPage.columns`.
    var column: Int
    var text: String
    var number: Double?
    var style: Int
    /// Without its equals sign.
    var formula: String?
    /// A colour the number format asks for, such as red below zero.
    var ink: SheetColor?

    /// Words, not a number, a date or a TRUE.
    var isWords: Bool
}

nonisolated struct SheetRow: Sendable {
    /// As in the file, from 1.
    var number: Int
    /// By column. Cells with neither words nor a fill are left out.
    var cells: [SheetCell] = []

    func cell(_ column: Int) -> SheetCell? {
        var low = 0, high = cells.count
        while low < high {
            let middle = (low + high) / 2
            if cells[middle].column < column { low = middle + 1 } else { high = middle }
        }
        return low < cells.count && cells[low].column == column ? cells[low] : nil
    }

    var isBlank: Bool { cells.allSatisfy { $0.text.isEmpty } }
}

nonisolated struct SheetSpan: Sendable, Equatable {
    var rows: ClosedRange<Int>
    var columns: ClosedRange<Int>
}

/// One tab of a workbook.
nonisolated struct SheetPage: Sendable {
    var name: String
    var rows: [SheetRow] = []
    /// Each shown column's place in the file, from 0.
    var columns: [Int] = []
    var styles: [SheetCellStyle] = [SheetCellStyle()]
    var merges: [SheetSpan] = []
    /// The rows that stay at the top while the sheet scrolls, and the columns that stay at the left.
    var header: Range<Int> = 0..<0
    var pinnedColumns = 0
    /// More rows are in the file than were read.
    var isCut = false
    var hasDrawings = false

    var isEmpty: Bool { rows.isEmpty }

    /// "AB12".
    func reference(row: Int, column: Int) -> String {
        guard rows.indices.contains(row), columns.indices.contains(column) else { return "" }
        return Self.letters(columns[column]) + String(rows[row].number)
    }

    static func letters(_ column: Int) -> String {
        var left = column + 1, made = ""
        while left > 0 {
            left -= 1
            made = String(UnicodeScalar(UInt8(65 + left % 26))) + made
            left /= 26
        }
        return made
    }

    func style(_ cell: SheetCell) -> SheetCellStyle { styles.indices.contains(cell.style) ? styles[cell.style] : SheetCellStyle() }

    /// The header's words over a column.
    func heading(_ column: Int) -> String? {
        for row in header.reversed() {
            if let words = rows[row].cell(column)?.text.trimmingCharacters(in: .whitespacesAndNewlines), !words.isEmpty { return words }
            if let span = merges.first(where: { $0.rows.contains(row) && $0.columns.contains(column) }),
               let words = rows[span.rows.lowerBound].cell(span.columns.lowerBound)?.text, !words.isEmpty { return words }
        }
        return nil
    }

    /// The words that name a row: its first cell with words in it.
    func label(_ row: Int) -> String? {
        rows.indices.contains(row) ? rows[row].cells.first { $0.isWords && !$0.text.isEmpty }?.text : nil
    }

    /// Every cell as tab-separated text, for a spreadsheet to paste.
    var plain: String {
        rows.map { row in
            var fields = Array(repeating: "", count: columns.count)
            for cell in row.cells where cell.column < fields.count { fields[cell.column] = cell.text }
            return fields.map { field in
                field.contains(where: { $0 == "\t" || $0 == "\"" || $0.isNewline })
                    ? "\"" + field.replacingOccurrences(of: "\"", with: "\"\"") + "\"" : field
            }.joined(separator: "\t")
        }.joined(separator: "\n")
    }

    /// Finds the header when the file doesn't freeze one: the first row, near the top, that is all words, fills most of
    /// the sheet's width and has something under it. Rows of a title above it scroll away.
    static func foundHeader(_ rows: [SheetRow], width: Int) -> Range<Int> {
        guard width > 1 else { return 0..<0 }
        for (index, row) in rows.prefix(12).enumerated() {
            let words = row.cells.filter { !$0.text.isEmpty }
            guard words.count >= max(2, Int((Double(width) * 0.6).rounded(.up))), words.allSatisfy(\.isWords) else { continue }
            return index + 1 < rows.count ? index..<(index + 1) : 0..<0
        }
        return 0..<0
    }

    /// The part of the file's own frozen rows that is a header: its last rows with more than a title in them.
    static func frozenHeader(_ rows: [SheetRow], frozen: Int) -> Range<Int> {
        guard frozen > 0, frozen < rows.count else { return 0..<0 }
        var start = frozen
        while start > 0, frozen - start < 3, rows[start - 1].cells.count(where: { !$0.text.isEmpty }) >= 2 { start -= 1 }
        return start..<frozen
    }
}
