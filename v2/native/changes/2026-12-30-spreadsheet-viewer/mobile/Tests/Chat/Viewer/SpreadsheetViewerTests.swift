import Testing
import UIKit
@testable import HermesHQNative

/// A spreadsheet opens as a page of the app: read, worked out, laid out for a phone and shown.
@MainActor @Suite struct SpreadsheetViewerTests {
    // MARK: Numbers

    @Test(arguments: [
        (-4180.0, "$#,##0;[Red]($#,##0)", "($4,180)"), (0.0712, "+0.0%;[Red]-0.0%;0.0%", "+7.1%"), (2_150_000, "$#,##0.00,,\"M\"", "$2.15M"),
        (45000, "mmm d, yyyy", "Mar 15, 2023"), (0.5, "h:mm AM/PM", "12:00 PM"), (1.25, "# ?/?", "1 1/4"), (0, "$#,##0;($#,##0);\"-\"", "-"),
        (7, "000", "007"), (1.5, "[h]:mm", "36:00"), (1500, "[>=1000]0.0,\"K\";0", "1.5K"), (1234.5, "#,##0.00", "1,234.50"),
    ]) func aNumberShowsAsTheFileAsks(number: Double, code: String, wanted: String) {
        #expect(SheetNumberFormat.text(number, code: code).text == wanted)
    }

    @Test func aLossIsRed() {
        #expect(SheetNumberFormat.text(-5, code: "0;[Red]-0").ink != nil)
        #expect(SheetNumberFormat.text(5, code: "0;[Red]-0").ink == nil)
    }

    // MARK: Formulas

    @Test(arguments: [
        ("SUM(B1:B3)*2", "120"), ("SUM(B:B)", "60"), ("IF(B1>5,\"yes\",1/0)", "yes"), ("IFERROR(B1/0,0)", "0"), ("SUMIF(A1:A3,\"a\",B1:B3)", "40"),
        ("VLOOKUP(\"b\",A1:B3,2,FALSE)", "20"), ("1/0", "#DIV/0!"), ("ROUND(2.675,2)", "2.68"), ("A1&\"-\"&B1", "a-10"), ("-2^2", "4"),
        ("INDEX(B1:B3,MATCH(\"b\",A1:A3,0))", "20"), ("XIRR(B1:B3)", "unsupported"), ("Growth*2", "unsupported"),
    ]) func aFormulaIsWorkedOut(formula: String, wanted: String) {
        let grid: [[SheetFormula.Value]] = [[.words("a"), .number(10)], [.words("b"), .number(20)], [.words("a"), .number(30)]]
        let run = SheetFormula(cell: { _, row, column in row < grid.count && column < 2 ? grid[row][column] : .blank }, extent: { _ in (3, 2) })
        let made: String
        do { made = try run.value(formula).words } catch let failure as SheetFormula.Failure { made = failure.words } catch { made = "unsupported" }
        #expect(made == wanted)
    }

    // MARK: Files

    private func file(_ name: String, _ data: Data) throws -> URL {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let url = folder.appendingPathComponent(name)
        try data.write(to: url)
        return url
    }

    private func book() async throws -> (URL, SheetBook) {
        let url = try file("Plan.xlsx", try #require(Data(base64Encoded: Self.workbook, options: .ignoreUnknownCharacters)))
        return (url, try #require(await SheetBook.open(url)))
    }

    @Test func aWorkbookKeepsItsTabsColorsAndTotals() async throws {
        let (_, book) = try await book()
        #expect(book.tabs.map(\.name) == ["Plan", "Totals"], "a hidden sheet stays hidden")
        let plan = try #require(await book.page(0))
        let head = try #require(plan.header.first)
        #expect(plan.rows[head].cells.map(\.text) == ["Item", "Jan", "Feb", "Total"])
        #expect(plan.style(plan.rows[head].cells[0]).fill == SheetColor(hex: "1F3864"))
        #expect(plan.style(plan.rows[head].cells[0]).bold)
        let rent = try #require(plan.rows.last)
        #expect(rent.cells.map(\.text) == ["Rent", "($900)", "($900)", "($1,800)"], "a total saved without its value is worked out")
        #expect(rent.cells.last?.formula == "SUM(B5:C5)")
        #expect(plan.reference(row: plan.rows.count - 1, column: 3) == "D5")
        #expect(plan.heading(3) == "Total" && plan.label(plan.rows.count - 1) == "Rent")
        let totals = try #require(await book.page(1))
        #expect(totals.rows[0].cells.last?.number == 3750, "other sheets count, hidden ones too")
        #expect(totals.rows[1].cells.last?.text.contains("XIRR") == true, "a formula it can't work out shows as itself")
    }

    @Test func aCommaFileKeepsItsWords() async throws {
        let url = try file("a.csv", Data("Name,Amount,Code\n\"Smith, Al\",\"$1,200.50\",00412\n".utf8))
        let page = try #require(await SheetBook.open(url)?.page(0))
        #expect(page.rows.last?.cells.map(\.text) == ["Smith, Al", "$1,200.50", "00412"])
        #expect(page.rows.last?.cells.map { $0.number != nil } == [false, true, false], "a code with a leading zero is no amount")
    }

    @Test func aDamagedWorkbookIsLeftToQuickLook() async throws {
        let url = try file("Broken.xlsx", Data("not a workbook".utf8))
        #expect(await SheetBook.open(url) == nil)
        #expect(!SpreadsheetController.opens(URL(fileURLWithPath: "/Users/me/notes.pdf")))
    }

    // MARK: On the screen

    private func layout(_ page: SheetPage, width: CGFloat, fits: Bool = false) -> SheetLayout {
        SheetLayout(page, .init(width: width, ink: SheetInk(SheetGridView.textFont(bold: false)),
                                bold: SheetInk(SheetGridView.textFont(bold: true)), fits: fits))
    }

    private func wide(_ columns: Int) -> SheetPage {
        let text = (["Name"] + (1..<columns).map { "Month \($0)" }).joined(separator: ",") + "\n"
            + (0..<30).map { row in (["Item \(row)"] + (1..<columns).map { "\(1000 * $0 + row)" }).joined(separator: ",") }.joined(separator: "\n")
        return SheetBook.delimited(text, separator: ",", name: "Wide") ?? SheetPage(name: "Wide")
    }

    @Test func aWideSheetScrollsBesideItsNames() {
        let page = wide(14), made = layout(page, width: 402)
        #expect(made.size.width > 402 && made.pinned == 1)
        #expect(made.pinnedWidth <= 402 * 0.55, "the names leave room for the numbers")
        #expect(!made.canFit, "fourteen columns can't be read across a phone")
    }

    @Test(arguments: [292, 320, 390, 744, 1024])
    func indentedHeadingsAndNamesFitBesideAmounts(width: Int) {
        var page = wide(14)
        page.styles[0].indent = 1
        page.rows[0].cells[0].text = "Rank"
        page.rows[0].cells[1].text = "Trail"
        page.rows[0].cells[2].text = "Distance"
        for row in 1..<page.rows.count {
            page.rows[row].cells[0] = SheetCell(column: 0, text: String(row), number: Double(row), style: 0, isWords: false)
            page.rows[row].cells[1] = SheetCell(column: 1, text: row == 1 ? "Silver Meadow • Northern approach" : "Lake", style: 0, isWords: true)
        }
        let made = layout(page, width: CGFloat(width))
        let room = made.xs[1] - 2 * SheetLayout.padH - SheetLayout.indent(page.styles[0])
        let rank = ("Rank" as NSString).size(withAttributes: [.font: SheetGridView.textFont(bold: true)])
        #expect(room >= rank.width)
        if width <= 390 {
            #expect(made.pinned == 2, "rank and name stay together, including with a ruler on a 320-point phone")
            #expect(made.ys[2] - made.ys[1] > made.ys[3] - made.ys[2], "a long name wraps even in a mostly numeric sheet")
            #expect(made.xs[3] <= CGFloat(width), "the first amount is visible next to the name")
        }
        if width == 292 {
            #expect(made.xs[6] - made.xs[5] == CGFloat(width) - made.pinnedWidth, "a swipe to F shows a full amount without part of G")
        }
    }

    @Test func aDistantNoteDoesNotStretchEveryNumber() {
        var page = wide(14)
        page.rows[1].cells[13] = SheetCell(column: 13, text: String(repeating: "Background note ", count: 12), style: 0, isWords: true)
        let made = layout(page, width: 390)
        #expect(made.ys[2] - made.ys[1] == made.ys[3] - made.ys[2])
    }

    @Test(arguments: [1, 2]) func aMergedNoteUsesTheVisibleWidth(rows: Int) {
        var page = wide(14)
        let note = "Spring survey results for trails with at least five visits, ordered by typical walking time. Distances cover the entire route in both directions."
        page.rows.insert(SheetRow(number: 1, cells: [SheetCell(column: 0, text: note, style: 0, isWords: true)]), at: 0)
        if rows == 2 { page.rows.insert(SheetRow(number: 2), at: 1) }
        page.header = rows..<(rows + 1)
        page.merges = [SheetSpan(rows: 0...(rows - 1), columns: 0...13)]
        let phone = layout(page, width: 320), pad = layout(page, width: 1_024)
        #expect(phone.ys[rows] > pad.ys[rows])
        let font = SheetGridView.textFont(bold: false)
        let label = UILabel()
        label.font = font
        label.numberOfLines = SheetLayout.maxLines
        label.text = note
        let needed = label.sizeThatFits(CGSize(width: 320 - 2 * SheetLayout.padH, height: .greatestFiniteMagnitude)).height
        #expect(needed >= 3 * font.lineHeight)
        #expect(phone.ys[rows] >= needed + 2 * SheetLayout.padV)
    }

    @Test func darkModeKeepsStripesSubtleAndHighlightsDistinct() throws {
        let stripe = try #require(SheetColor(hex: "F3F7FB")).darkFill(on: .black)
        let highlight = try #require(SheetColor(hex: "D9F2E5")).darkFill(on: .black)
        #expect(stripe.contrast(with: .black) < 1.3)
        #expect(highlight.green - max(highlight.red, highlight.blue) > 0.04)
    }

    @Test func aSheetThatFitsHasNothingPinned() {
        let made = layout(wide(3), width: 402)
        #expect(made.pinned == 0 && made.size.width <= 403)
    }

    @Test func fittingKeepsTheWordsReadable() {
        let page = wide(6)
        #expect(layout(page, width: 402).canFit)
        let made = layout(page, width: 402, fits: true)
        #expect(made.size.width <= 403 && made.scale >= 0.6)
    }

    @Test func theGridUsesSourceAddressesWhenRowsOrColumnsAreHidden() throws {
        var page = wide(14)
        page.columns = [0, 2] + Array(26...37)
        page.rows[1].number = 7
        let frame = CGRect(x: 0, y: 0, width: 390, height: 480)
        let grid = SheetGridView(frame: frame)
        grid.show(page, layout: layout(page, width: frame.width - SheetRuler.size(page, category: .large).width), keepsPlace: false)
        #expect(grid.scroll.frame.minX >= 28 && grid.scroll.frame.minY >= 26)
        let visible = try #require(grid.scroll.accessibilityElements as? [UIAccessibilityElement])
        let cell = try #require(visible.first { $0.accessibilityIdentifier == "sheet.cell.AA7" })
        #expect(cell.accessibilityActivate())
        #expect(grid.selection == SheetGridView.Place(row: 1, column: 2))
        grid.setZoom(1.5)
        #expect(grid.zoom == 1.5)
        #expect(grid.scroll.contentSize.width == grid.layout.size.width * grid.zoom)
        grid.setZoom(1)
        #expect(grid.selection?.column == 2)
        grid.scroll.contentOffset.x = grid.layout.xs[5] - grid.layout.pinnedWidth
        grid.scrollViewDidEndDecelerating(grid.scroll)
        let scrolled = try #require(grid.scroll.accessibilityElements as? [UIAccessibilityElement])
        let ids = scrolled.compactMap(\.accessibilityIdentifier)
        #expect(ids.contains("sheet.cell.A7") && ids.contains("sheet.cell.AD7"))
        #expect(!ids.contains("sheet.cell.AA7"), "cells concealed under a frozen column should not be announced")
        let next = wide(2)
        grid.show(next, layout: layout(next, width: 350), keepsPlace: false)
        #expect(grid.selection == nil)
    }

    private func find<View: UIView>(_ kind: View.Type, _ id: String, in view: UIView) -> View? {
        if let found = view as? View, view.accessibilityIdentifier == id { return found }
        for next in view.subviews { if let found = find(kind, id, in: next) { return found } }
        return nil
    }

    @Test func askingFromTheGridKeepsTheDraftAndCellContext() async throws {
        let (url, book) = try await book()
        var sent = [String]()
        let page = SpreadsheetController(book: book, file: url, ask: ("Ivy", "Plan.xlsx", { text, _ in sent.append(text) })) { _ in }
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 320, height: 600))
        window.rootViewController = UINavigationController(rootViewController: page)
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        let tabs = try #require(find(SheetTabs.self, "sheet.tabs", in: page.view))
        let ask = try #require(find(ArtifactAskBar.self, "artifact.ask.bar", in: page.view))
        let value = try #require(find(UILabel.self, "sheet.address", in: page.view))
        for _ in 0..<100 where value.text?.isEmpty != false {
            try await Task.sleep(for: .milliseconds(20))
            window.layoutIfNeeded()
        }
        let reference = try #require(value.text)
        #expect(!reference.isEmpty)
        #expect(tabs.question.accessibilityLabel == "Ask Ivy" && !tabs.question.isHidden)
        #expect(ask.superview?.isHidden == true)
        tabs.question.sendActions(for: .primaryActionTriggered)
        #expect(ask.superview?.isHidden == false && tabs.isHidden)
        ask.text = "What does this include?"
        ask.onCollapse?()
        #expect(ask.superview?.isHidden == true && !tabs.isHidden)
        #expect(sent.isEmpty)
        tabs.question.sendActions(for: .primaryActionTriggered)
        #expect(ask.text == "What does this include?")
        ask.submit()
        #expect(sent.count == 1 && sent.first?.contains("cell " + reference) == true)
        #expect(ask.superview?.isHidden == true && !tabs.isHidden)
    }

    @Test func thePageShowsTabsAndACellsDetails() async throws {
        let (url, book) = try await book()
        let page = SpreadsheetController(book: book, file: url) { _ in }
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 402, height: 874))
        window.rootViewController = UINavigationController(rootViewController: page)
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        var cells: [UIAccessibilityElement] = []
        for _ in 0..<100 where cells.isEmpty {
            try await Task.sleep(for: .milliseconds(20))
            window.layoutIfNeeded()
            cells = find(UIScrollView.self, "sheet.grid", in: page.view)?.accessibilityElements as? [UIAccessibilityElement] ?? []
        }
        let total = try #require(cells.first { $0.accessibilityIdentifier == "sheet.cell.D5" })
        let grid = try #require(find(UIScrollView.self, "sheet.grid", in: page.view))
        let tabs = try #require(find(SheetTabs.self, "sheet.tabs", in: page.view))
        #expect(grid.convert(grid.bounds, to: page.view).maxY <= tabs.convert(tabs.bounds, to: page.view).minY)
        #expect(total.accessibilityLabel == "Rent, Total, ($1,800)")
        #expect(total.accessibilityActivate())
        window.layoutIfNeeded()
        let value = try #require(find(UIButton.self, "sheet.value", in: page.view))
        #expect(find(UILabel.self, "sheet.address", in: page.view)?.text == "D5")
        #expect(value.accessibilityLabel == "=SUM(B5:C5)")
        let zoom = try #require(find(UIButton.self, "sheet.zoom.in", in: page.view))
        let reset = try #require(find(UIButton.self, "sheet.zoom.reset", in: page.view))
        zoom.sendActions(for: .primaryActionTriggered)
        #expect(reset.accessibilityValue == "110%")
        reset.sendActions(for: .primaryActionTriggered)
        #expect(reset.accessibilityValue == "100%")
        let card = try #require(find(SheetCellCard.self, "sheet.card", in: page.view))
        #expect(card.isHidden)
        value.sendActions(for: .primaryActionTriggered)
        window.layoutIfNeeded()
        #expect(!card.isHidden)
        #expect(grid.convert(grid.bounds, to: page.view).maxY <= card.convert(card.bounds, to: page.view).minY)
        #expect(find(UITextView.self, "sheet.card.value", in: page.view)?.text?.contains("($1,800)") == true)
        let actions = try #require(tabs.current.menu?.children as? [UIAction])
        #expect(actions.map(\.title) == ["Plan", "Totals"])
        #expect(actions[0].state == .on && actions[1].accessibilityIdentifier == "sheet.tab.1")
        #expect(tabs.question.isHidden, "Local files have no bot")
        #expect(SpreadsheetController.context(try #require(await book.page(0)), selection: nil) == "(Viewing the sheet “Plan”)")
    }

    /// Two shown sheets and a hidden one, with formulas saved without their values.
    private static let workbook = """
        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
        """
}
