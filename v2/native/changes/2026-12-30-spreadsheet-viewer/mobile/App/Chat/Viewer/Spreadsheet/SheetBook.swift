import Foundation

/// Reads a spreadsheet file for `SpreadsheetController`: .xlsx with its look (fills, bold, number formats, merged cells,
/// frozen rows) and .csv or .tsv. A tab is read when it is first shown. Everything stays on the phone, and nothing in the
/// file is run or fetched. An old .xls, a Numbers file, a locked or damaged workbook isn't read, and Quick Look has it.
actor SheetBook {
    struct Tab: Sendable, Equatable { var name: String }

    nonisolated let tabs: [Tab]
    /// The tab the file was saved on.
    nonisolated let first: Int

    static let extensions: Set<String> = ["xlsx", "xlsm", "xltx", "csv", "tsv"]
    nonisolated static let maxBytes = 24_000_000
    nonisolated static let maxCells = 250_000
    nonisolated static let maxRows = 20_000
    nonisolated static let maxColumns = 512

    nonisolated static func reads(_ url: URL) -> Bool { extensions.contains(url.pathExtension.lowercased()) }

    private let source: Source
    private var pages: [Int: SheetPage] = [:]
    private var raws: [Int: RawSheet] = [:]
    private var computed: [Place: SheetFormula.Value?] = [:]
    private var computing: Set<Place> = []

    private struct Place: Hashable { var tab: Int, row: Int, column: Int }

    private enum Source { case workbook(Workbook), text(SheetPage) }

    private init(_ source: Source, tabs: [Tab], first: Int) {
        self.source = source
        self.tabs = tabs
        self.first = first
    }

    /// Nil when the file can't be read here.
    @concurrent static func open(_ url: URL) async -> SheetBook? {
        guard reads(url), let size = (try? url.resourceValues(forKeys: [.fileSizeKey]))?.fileSize, size > 0, size <= maxBytes,
              let data = try? Data(contentsOf: url) else { return nil }
        let kind = url.pathExtension.lowercased()
        if kind == "csv" || kind == "tsv" {
            guard let text = SpreadsheetFile.decoded(data) else { return nil }
            let separator: Character = kind == "tsv" ? "\t" : SpreadsheetFile.separator(of: text)
            let name = url.deletingPathExtension().lastPathComponent
            guard let page = delimited(text, separator: separator, name: name) else { return nil }
            return SheetBook(.text(page), tabs: [Tab(name: name)], first: 0)
        }
        guard let book = Workbook(data) else { return nil }
        return SheetBook(.workbook(book), tabs: book.sheets.map { Tab(name: $0.name) }, first: book.first)
    }

    func page(_ index: Int) -> SheetPage? {
        if let page = pages[index] { return page }
        switch source {
        case .text(let page): return page
        case .workbook(let book):
            guard tabs.indices.contains(index), let raw = raw(index) else { return nil }
            let page = build(raw, book: book, tab: index)
            pages[index] = page
            return page
        }
    }

    private func raw(_ index: Int) -> RawSheet? {
        if let raw = raws[index] { return raw }
        guard case .workbook(let book) = source, let raw = book.read(index) else { return nil }
        raws[index] = raw
        return raw
    }

    // MARK: Cells

    private func value(_ tab: Int, _ row: Int, _ column: Int) throws -> SheetFormula.Value {
        guard case .workbook(let book) = source, let sheet = raw(tab), let cell = sheet.cells[row]?[column] else { return .blank }
        if let stored = cell.value, !stored.isEmpty || cell.formula == nil {
            switch cell.kind {
            case .shared: return .words(Int(stored).flatMap { book.strings.indices.contains($0) ? book.strings[$0] : nil } ?? "")
            case .truth: return .truth(stored == "1")
            case .words: return .words(stored)
            case .error: return .error(stored)
            case .number: return Double(stored).map(SheetFormula.Value.number) ?? .words(stored)
            }
        }
        guard let formula = cell.formula, !formula.isEmpty else { return .blank }
        let place = Place(tab: tab, row: row, column: column)
        if let known = computed[place] {
            guard let known else { throw SheetFormula.Unsupported() }
            return known
        }
        // A circle, or a chain too long to follow.
        guard computing.count < 400, computing.insert(place).inserted else { throw SheetFormula.Unsupported() }
        defer { computing.remove(place) }
        let run = SheetFormula(cell: { name, row, column in
            try self.value(try self.tab(name, from: tab), row, column)
        }, extent: { name in
            guard let index = try? self.tab(name, from: tab), let sheet = self.raw(index) else { return (0, 0) }
            return (sheet.lastRow + 1, sheet.lastColumn + 1)
        })
        do {
            let made = try run.value(formula)
            computed[place] = .some(made)
            return made
        } catch let failure as SheetFormula.Failure {
            computed[place] = .some(.error(failure.words))
            return .error(failure.words)
        } catch {
            computed[place] = .some(nil)
            throw error
        }
    }

    private func tab(_ name: String?, from tab: Int) throws -> Int {
        guard let name else { return tab }
        guard case .workbook(let book) = source, let index = book.places[name.lowercased()] else { throw SheetFormula.Unsupported() }
        return index
    }

    // MARK: A tab

    private func build(_ raw: RawSheet, book: Workbook, tab: Int) -> SheetPage {
        var page = SheetPage(name: raw.name)
        page.styles = book.styles.isEmpty ? [SheetCellStyle()] : book.styles
        page.isCut = raw.isCut
        page.hasDrawings = raw.hasDrawings

        // What each cell shows, by the file's own rows and columns.
        var made: [Int: [SheetCell]] = [:]
        var lastColumn = -1, lastRow = -1
        for (number, cells) in raw.cells where !raw.hiddenRows.contains(number) {
            var row: [SheetCell] = []
            for (column, cell) in cells where !raw.hides(column) {
                let style = page.styles.indices.contains(cell.style) ? page.styles[cell.style] : SheetCellStyle()
                guard let shown = shown(cell, style: style, book: book, at: (tab, number, column)) else { continue }
                if !shown.text.isEmpty { lastColumn = max(lastColumn, column); lastRow = max(lastRow, number) }
                row.append(shown)
            }
            made[number] = row.sorted { $0.column < $1.column }
        }
        guard lastRow >= 0 else { return page }
        page.columns = (0...lastColumn).filter { !raw.hides($0) }
        let places = Dictionary(uniqueKeysWithValues: page.columns.enumerated().map { ($1, $0) })

        // Rows in order. A long run of blank rows closes up to one.
        var rowPlaces: [Int: Int] = [:], blanks = 0
        for number in 0...lastRow where !raw.hiddenRows.contains(number) {
            let cells = (made[number] ?? []).compactMap { cell -> SheetCell? in
                guard let place = places[cell.column] else { return nil }
                var moved = cell
                moved.column = place
                return moved
            }
            if cells.allSatisfy({ $0.text.isEmpty }) {
                blanks += 1
                if blanks > 1, page.rows.last?.isBlank == true, cells.isEmpty { continue }
                if page.rows.isEmpty { continue }   // nothing above the sheet's first words
            } else { blanks = 0 }
            rowPlaces[number] = page.rows.count
            page.rows.append(SheetRow(number: number + 1, cells: cells))
        }
        page.merges = raw.merges.compactMap { span in
            let rows = span.rows.compactMap { rowPlaces[$0] }, columns = span.columns.clamped(to: 0...max(0, lastColumn)).compactMap { places[$0] }
            guard let top = rows.first, let bottom = rows.last, let left = columns.first, let right = columns.last,
                  bottom > top || right > left, rowPlaces[span.rows.lowerBound] != nil else { return nil }
            return SheetSpan(rows: top...bottom, columns: left...right)
        }
        let frozenRows = (0..<max(0, raw.frozenRows)).compactMap { rowPlaces[$0] }.last.map { $0 + 1 } ?? 0
        page.header = SheetPage.frozenHeader(page.rows, frozen: frozenRows)
        if page.header.isEmpty { page.header = SheetPage.foundHeader(page.rows, width: page.columns.count) }
        page.pinnedColumns = (0..<max(0, raw.frozenColumns)).count { places[$0] != nil }
        return page
    }

    private func shown(_ cell: RawCell, style: SheetCellStyle, book: Workbook, at place: (tab: Int, row: Int, column: Int)) -> SheetCell? {
        var made = SheetCell(column: place.column, text: "", number: nil, style: cell.style, formula: cell.formula.flatMap { $0.isEmpty ? nil : $0 },
                             ink: nil, isWords: true)
        let value: SheetFormula.Value
        do { value = try self.value(place.tab, place.row, place.column) } catch {
            made.text = "=" + (cell.formula ?? "")
            return made
        }
        switch value {
        case .blank: return style.fill == nil ? nil : made
        case .words(let words), .error(let words): made.text = words.replacingOccurrences(of: "\r\n", with: "\n")
        case .truth: made.text = value.words; made.isWords = false
        case .number(let number):
            let shown = SheetNumberFormat.text(number, code: style.format, from1904: book.from1904)
            made.text = shown.text
            made.ink = shown.ink
            made.number = number
            made.isWords = false
        }
        if made.text.isEmpty, style.fill == nil { return nil }
        return made
    }

    // MARK: Text files

    /// A field in quotes may hold the separator, line breaks and doubled quotes.
    nonisolated static func delimited(_ text: String, separator: Character, name: String) -> SheetPage? {
        var page = SheetPage(name: name), fields: [String] = [], field = "", quoted = false, began = false
        var number = 0, width = 0, cells = 0
        let mark = separator.unicodeScalars.first ?? ","
        var input = text.unicodeScalars.makeIterator(), held: Unicode.Scalar?
        func finishRow() {
            fields.append(field)
            field = ""; began = false; number += 1
            defer { fields = [] }
            guard fields.contains(where: { !$0.allSatisfy(\.isWhitespace) }) else { return }
            var row = SheetRow(number: number)
            for (column, words) in fields.prefix(maxColumns).enumerated() where !words.isEmpty {
                let amount = Self.amount(words)
                row.cells.append(SheetCell(column: column, text: words, number: amount, style: 0, formula: nil, ink: nil, isWords: amount == nil))
                width = max(width, column + 1)
            }
            cells += row.cells.count
            page.rows.append(row)
        }
        while let c = held ?? input.next() {
            held = nil
            if page.rows.count >= maxRows || cells >= maxCells { page.isCut = true; break }
            if quoted {
                if c == "\"" {
                    let next = input.next()
                    if next == "\"" { field.unicodeScalars.append(c) } else { quoted = false; held = next }
                } else { field.unicodeScalars.append(c) }
            } else if c == "\"", !began { quoted = true; began = true }
            else if c == mark { fields.append(field); field = ""; began = false }
            else if c == "\r" { let next = input.next(); if next != "\n" { held = next }; finishRow() }
            else if c == "\n" { finishRow() }
            else { field.unicodeScalars.append(c); began = true }
        }
        if !page.isCut, !field.isEmpty || !fields.isEmpty { finishRow() }
        guard !page.rows.isEmpty, width > 0 else { return nil }
        page.columns = Array(0..<width)
        page.header = page.rows.count > 1 && page.rows[0].cells.allSatisfy(\.isWords) ? 0..<1 : SheetPage.foundHeader(page.rows, width: width)
        return page
    }

    /// "1,204", "$14.50", "(300)" or "8.2%" as a number. A code such as "00412" stays words.
    nonisolated static func amount(_ words: String) -> Double? {
        var plain = words.trimmingCharacters(in: .whitespaces)
        guard let first = plain.first, plain.count <= 24 else { return nil }
        if first == "0", plain.count > 1, !plain.hasPrefix("0."), plain != "0%" { return nil }
        var sign = 1.0
        if plain.hasPrefix("("), plain.hasSuffix(")") { sign = -1; plain = String(plain.dropFirst().dropLast()) }
        if plain.hasPrefix("-") { sign = -sign; plain.removeFirst() } else if plain.hasPrefix("+") { plain.removeFirst() }
        if let money = plain.first, "$€£¥".contains(money) { plain.removeFirst() }
        let percent = plain.hasSuffix("%")
        if percent { plain.removeLast() }
        if plain.contains(",") {
            let parts = (plain.split(separator: ".", omittingEmptySubsequences: false).first ?? "").split(separator: ",", omittingEmptySubsequences: false)
            guard parts.count > 1, (1...3).contains(parts[0].count), parts.dropFirst().allSatisfy({ $0.count == 3 }) else { return nil }
            plain.removeAll { $0 == "," }
        }
        guard !plain.isEmpty, plain.allSatisfy({ $0.isASCII && ($0.isNumber || $0 == ".") }), let number = Double(plain) else { return nil }
        return sign * number / (percent ? 100 : 1)
    }
}

// MARK: - The workbook's files

nonisolated struct RawCell {
    enum Kind { case number, shared, words, truth, error }
    var kind = Kind.number
    var style = 0
    var value: String?
    var formula: String?
}

/// A tab as its file has it. Rows and columns count from 0.
nonisolated struct RawSheet {
    var name = ""
    var cells: [Int: [Int: RawCell]] = [:]
    var hiddenRows: Set<Int> = []
    var hiddenColumns: [ClosedRange<Int>] = []
    var merges: [SheetSpan] = []
    var frozenRows = 0
    var frozenColumns = 0
    var lastRow = -1
    var lastColumn = -1
    var isCut = false
    var hasDrawings = false

    func hides(_ column: Int) -> Bool { hiddenColumns.contains { $0.contains(column) } }
}

nonisolated struct Workbook {
    struct Entry { var name: String; var path: String }
    private let archive: SpreadsheetFile.Archive
    private(set) var sheets: [Entry] = []
    /// Every tab by its lowercased name, hidden ones too: a shown tab's formulas may read them.
    private(set) var places: [String: Int] = [:]
    private var all: [Entry] = []
    private(set) var first = 0
    private(set) var strings: [String] = []
    private(set) var styles: [SheetCellStyle] = []
    private(set) var from1904 = false

    init?(_ data: Data) {
        guard let archive = SpreadsheetFile.Archive(data), let book = archive.file("xl/workbook.xml") else { return nil }
        self.archive = archive
        var found: [(name: String, id: String, hidden: Bool)] = [], active = 0, old = false
        SheetXML.read(book) { element, attributes, opening in
            guard opening else { return }
            switch element {
            case "sheet":
                if let name = attributes["name"], let id = attributes["r:id"] ?? attributes.first(where: { $0.key.hasSuffix(":id") })?.value {
                    found.append((name, id, attributes["state"].map { $0 != "visible" } ?? false))
                }
            case "workbookPr": old = attributes["date1904"].map { $0 == "1" || $0 == "true" } ?? false
            case "workbookView": active = attributes["activeTab"].flatMap { Int($0) } ?? 0
            default: break
            }
        }
        from1904 = old
        var targets: [String: String] = [:]
        if let rels = archive.file("xl/_rels/workbook.xml.rels") {
            SheetXML.read(rels) { element, attributes, opening in
                if opening, element == "Relationship", let id = attributes["Id"], let target = attributes["Target"] { targets[id] = target }
            }
        }
        // Shown tabs first, so a shown tab's place is the same in both lists.
        for hidden in [false, true] {
            for (index, sheet) in found.enumerated() where sheet.hidden == hidden {
                let target = targets[sheet.id] ?? "worksheets/sheet\(index + 1).xml"
                // A tab that is only a chart has no cells to show.
                if target.contains("chartsheets") { continue }
                if index == active, !hidden { first = all.count }
                places[sheet.name.lowercased()] = all.count
                all.append(Entry(name: sheet.name, path: target.hasPrefix("/") ? String(target.dropFirst()) : "xl/" + target))
            }
            if !hidden { sheets = all }
        }
        guard !sheets.isEmpty else { return nil }
        if let shared = archive.file("xl/sharedStrings.xml") { strings = SpreadsheetFile.SharedStrings.read(shared) }
        if let sheet = archive.file("xl/styles.xml") {
            styles = SheetStyles.read(sheet, theme: archive.file("xl/theme/theme1.xml").map(SheetStyles.theme) ?? SheetStyles.office)
        }
    }

    func read(_ index: Int) -> RawSheet? {
        guard all.indices.contains(index), let xml = archive.file(all[index].path) else { return nil }
        let reader = SheetReader(name: all[index].name)
        let parser = XMLParser(data: xml)
        parser.delegate = reader
        guard parser.parse() || reader.sheet.isCut else { return nil }
        return reader.sheet
    }
}

/// Each element of an XML file as it opens and closes, without its prefix.
nonisolated final class SheetXML: NSObject, XMLParserDelegate {
    private let each: (String, [String: String], Bool) -> Void
    private init(_ each: @escaping (String, [String: String], Bool) -> Void) { self.each = each }

    static func read(_ data: Data, _ each: (String, [String: String], Bool) -> Void) {
        withoutActuallyEscaping(each) { each in
            let reader = SheetXML(each), parser = XMLParser(data: data)
            parser.delegate = reader
            parser.parse()
        }
    }

    static func plain(_ name: String) -> String { name.contains(":") ? String(name.split(separator: ":").last ?? "") : name }

    func parser(_ parser: XMLParser, didStartElement elementName: String, namespaceURI: String?, qualifiedName qName: String?,
                attributes attributeDict: [String: String] = [:]) { each(Self.plain(elementName), attributeDict, true) }

    func parser(_ parser: XMLParser, didEndElement elementName: String, namespaceURI: String?, qualifiedName qName: String?) {
        each(Self.plain(elementName), [:], false)
    }
}

nonisolated enum SheetStyles {
    /// Office's own theme, for a file without one: light 1, dark 1, light 2, dark 2, six accents, two links.
    static let office = ["FFFFFF", "000000", "E7E6E6", "44546A", "4472C4", "ED7D31", "A5A5A5", "FFC000", "5B9BD5", "70AD47", "0563C1", "954F72"]
        .compactMap(SheetColor.init(hex:))

    static func theme(_ data: Data) -> [SheetColor] {
        var named: [String: SheetColor] = [:], slot: String?
        let order = ["lt1", "dk1", "lt2", "dk2", "accent1", "accent2", "accent3", "accent4", "accent5", "accent6", "hlink", "folHlink"]
        SheetXML.read(data) { element, attributes, opening in
            if order.contains(element) { slot = opening ? element : nil }
            guard opening, let slot, named[slot] == nil else { return }
            if let color = (element == "srgbClr" ? attributes["val"] : element == "sysClr" ? attributes["lastClr"] : nil).flatMap(SheetColor.init(hex:)) {
                named[slot] = color
            }
        }
        return order.enumerated().map { named[$1] ?? office[$0] }
    }

    private static let indexed = """
    000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF 000000 FFFFFF FF0000 00FF00 0000FF FFFF00 FF00FF 00FFFF \
    800000 008000 000080 808000 800080 008080 C0C0C0 808080 9999FF 993366 FFFFCC CCFFFF 660066 FF8080 0066CC CCCCFF \
    000080 FF00FF FFFF00 00FFFF 800080 800000 008080 0000FF 00CCFF CCFFFF CCFFCC FFFF99 99CCFF FF99CC CC99FF FFCC99 \
    3366FF 33CCCC 99CC00 FFCC00 FF9900 FF6600 666699 969696 003366 339966 003300 333300 993300 993366 333399 333333
    """.split(separator: " ").compactMap { SheetColor(hex: String($0)) }

    static func read(_ data: Data, theme: [SheetColor]) -> [SheetCellStyle] {
        var codes: [Int: String] = [:], fonts: [SheetCellStyle] = [], fills: [SheetColor?] = [], made: [SheetCellStyle] = []
        var inside: [String] = [], solid = false
        func color(_ attributes: [String: String]) -> SheetColor? {
            var color: SheetColor?
            if let hex = attributes["rgb"] { color = SheetColor(hex: hex) }
            else if let index = attributes["theme"].flatMap({ Int($0) }), theme.indices.contains(index) { color = theme[index] }
            else if let index = attributes["indexed"].flatMap({ Int($0) }), indexed.indices.contains(index) { color = indexed[index] }
            return attributes["tint"].flatMap { Double($0) }.map { tint in color?.tinted(tint) } ?? color
        }
        func on(_ attributes: [String: String]) -> Bool { attributes["val"].map { $0 != "0" && $0 != "false" && $0 != "none" } ?? true }
        SheetXML.read(data) { element, attributes, opening in
            guard opening else {
                if inside.last == element { inside.removeLast() }
                return
            }
            let section = inside.first { ["fonts", "fills", "cellXfs", "numFmts"].contains($0) }
            inside.append(element)
            switch (section, element) {
            case ("numFmts", "numFmt"): if let id = attributes["numFmtId"].flatMap({ Int($0) }) { codes[id] = attributes["formatCode"] }
            case ("fonts", "font"): fonts.append(SheetCellStyle())
            case ("fonts", "b") where !fonts.isEmpty: fonts[fonts.count - 1].bold = on(attributes)
            case ("fonts", "i") where !fonts.isEmpty: fonts[fonts.count - 1].italic = on(attributes)
            case ("fonts", "u") where !fonts.isEmpty: fonts[fonts.count - 1].underline = on(attributes)
            case ("fonts", "strike") where !fonts.isEmpty: fonts[fonts.count - 1].strike = on(attributes)
            case ("fonts", "sz") where !fonts.isEmpty: fonts[fonts.count - 1].size = attributes["val"].flatMap { Double($0) } ?? 11
            case ("fonts", "color") where !fonts.isEmpty:
                // Theme 1 is the ordinary black, which follows the app's own ink.
                fonts[fonts.count - 1].ink = attributes["theme"] == "1" && attributes["tint"] == nil || attributes["indexed"] == "64" ? nil : color(attributes)
            case ("fills", "fill"): fills.append(nil)
            case ("fills", "patternFill"): solid = attributes["patternType"].map { $0 != "none" && $0 != "gray125" } ?? false
            case ("fills", "fgColor") where solid && !fills.isEmpty: fills[fills.count - 1] = color(attributes)
            case ("cellXfs", "xf"):
                func index(_ name: String) -> Int { attributes[name].flatMap { Int($0) } ?? 0 }
                var style = fonts.indices.contains(index("fontId")) ? fonts[index("fontId")] : SheetCellStyle()
                style.fill = fills.indices.contains(index("fillId")) ? fills[index("fillId")] : nil
                // A white fill is only paper.
                if let fill = style.fill, min(fill.red, fill.green, fill.blue) > 0.985 { style.fill = nil }
                style.format = codes[index("numFmtId")] ?? SheetNumberFormat.code(index("numFmtId"))
                made.append(style)
            case ("cellXfs", "alignment") where !made.isEmpty:
                switch attributes["horizontal"] {
                case "left"?: made[made.count - 1].alignment = .left
                case "center"?, "centerContinuous"?: made[made.count - 1].alignment = .center
                case "right"?: made[made.count - 1].alignment = .right
                default: break
                }
                made[made.count - 1].wraps = attributes["wrapText"].map { $0 == "1" || $0 == "true" } ?? false
                made[made.count - 1].indent = min(6, max(0, attributes["indent"].flatMap { Int($0) } ?? 0))
            default: break
            }
        }
        return made
    }
}

nonisolated final class SheetReader: NSObject, XMLParserDelegate {
    private(set) var sheet = RawSheet()
    private var row = -1, column = -1, count = 0
    private var cell = RawCell(), words = "", reading = false, phonetic = false

    init(name: String) { sheet.name = name }

    func parser(_ parser: XMLParser, didStartElement elementName: String, namespaceURI: String?, qualifiedName qName: String?,
                attributes attributeDict: [String: String] = [:]) {
        switch SheetXML.plain(elementName) {
        case "row":
            row = attributeDict["r"].flatMap { Int($0) }.map { $0 - 1 } ?? row + 1
            column = -1
            guard row >= 0, count < SheetBook.maxCells, sheet.cells.count < SheetBook.maxRows else { sheet.isCut = true; parser.abortParsing(); return }
            if attributeDict["hidden"] == "1" || attributeDict["hidden"] == "true" { sheet.hiddenRows.insert(row) }
        case "c":
            column = attributeDict["r"].flatMap(SpreadsheetFile.SheetCells.column(of:)) ?? column + 1
            cell = RawCell()
            cell.style = attributeDict["s"].flatMap { Int($0) } ?? 0
            switch attributeDict["t"] {
            case "s"?: cell.kind = .shared
            case "str"?, "inlineStr"?, "d"?: cell.kind = .words
            case "b"?: cell.kind = .truth
            case "e"?: cell.kind = .error
            default: cell.kind = .number
            }
        case "v", "f": words = ""; reading = true
        case "t": words = cell.value ?? ""; reading = !phonetic   // text in runs reads as one
        case "rPh": phonetic = true
        case "mergeCell":
            let ends = (attributeDict["ref"] ?? "").split(separator: ":").compactMap { SheetFormula.place(String($0)) }
            if ends.count == 2, let top = ends[0].row, let bottom = ends[1].row, top <= bottom, ends[0].column <= ends[1].column,
               top <= max(0, sheet.lastRow), sheet.merges.count < 4_000 {
                sheet.merges.append(SheetSpan(rows: top...min(bottom, max(top, sheet.lastRow)), columns: ends[0].column...ends[1].column))
            }
        case "col":
            if attributeDict["hidden"] == "1" || attributeDict["hidden"] == "true",
               let low = attributeDict["min"].flatMap({ Int($0) }), let high = attributeDict["max"].flatMap({ Int($0) }), low >= 1, high >= low {
                sheet.hiddenColumns.append((low - 1)...(high - 1))
            }
        case "pane":
            guard attributeDict["state"]?.hasPrefix("frozen") == true else { return }
            sheet.frozenRows = min(100, max(0, attributeDict["ySplit"].flatMap { Double($0) }.map { Int(clamping: $0) } ?? 0))
            sheet.frozenColumns = min(50, max(0, attributeDict["xSplit"].flatMap { Double($0) }.map { Int(clamping: $0) } ?? 0))
        case "drawing": sheet.hasDrawings = true
        default: break
        }
    }

    func parser(_ parser: XMLParser, foundCharacters string: String) { if reading { words += string } }

    func parser(_ parser: XMLParser, didEndElement elementName: String, namespaceURI: String?, qualifiedName qName: String?) {
        switch SheetXML.plain(elementName) {
        case "v", "t": if reading { cell.value = words }; reading = false
        case "f": cell.formula = words; reading = false
        case "rPh": phonetic = false
        case "c":
            guard row >= 0, column >= 0, column < SheetBook.maxColumns else { return }
            // A styled empty cell counts only for its fill.
            sheet.cells[row, default: [:]][column] = cell
            count += 1
            if cell.value != nil || cell.formula != nil { sheet.lastRow = max(sheet.lastRow, row); sheet.lastColumn = max(sheet.lastColumn, column) }
        default: break
        }
    }
}

extension Int {
    /// A double cut to a whole number that fits.
    nonisolated init(clamping value: Double) { self = value.isFinite ? Int(Swift.max(-1e15, Swift.min(1e15, value))) : 0 }
}
