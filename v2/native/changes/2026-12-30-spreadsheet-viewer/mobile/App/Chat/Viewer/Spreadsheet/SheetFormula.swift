import Foundation

/// Works out a formula whose file holds no result. Bots write workbooks with tools that store "=SUM(B5:B9)" and nothing
/// else until Excel opens the file, so those cells would be blank here. It covers the arithmetic and functions common in
/// such files. Anything else throws, and the cell shows its formula instead.
nonisolated struct SheetFormula {
    enum Value: Equatable {
        case blank, number(Double), words(String), truth(Bool), error(String)

        var number: Double? {
            switch self {
            case .blank: 0
            case .number(let n): n
            case .truth(let yes): yes ? 1 : 0
            case .words(let words): Double(words.trimmingCharacters(in: .whitespaces))
            case .error: nil
            }
        }

        var words: String {
            switch self {
            case .blank: ""
            case .number(let n): SheetNumberFormat.general(n)
            case .words(let words): words
            case .truth(let yes): yes ? "TRUE" : "FALSE"
            case .error(let words): words
            }
        }
    }

    struct Unsupported: Error {}

    /// A block of cells, kept as its corners so a whole column costs nothing until it is read.
    struct Area { var sheet: String?; var rows: ClosedRange<Int>; var columns: ClosedRange<Int> }

    /// Reads one cell: sheet (nil for the formula's own), row and column from 0.
    let cell: (String?, Int, Int) throws -> Value
    /// How far a sheet goes, so A:A stops at the last row with something in it.
    let extent: (String?) -> (rows: Int, columns: Int)

    func value(_ formula: String) throws -> Value {
        var parser = Parser(text: Array(formula), run: self)
        let made = try parser.comparison()
        parser.space()
        guard parser.at == parser.text.count else { throw Unsupported() }
        return try single(made)
    }

    private enum Operand { case value(Value), area(Area) }

    private func single(_ operand: Operand) throws -> Value {
        switch operand {
        case .value(let value): return value
        case .area(let area):
            guard area.rows.count == 1, area.columns.count == 1 else { throw Unsupported() }
            return try cell(area.sheet, area.rows.lowerBound, area.columns.lowerBound)
        }
    }

    private func clipped(_ area: Area) -> (rows: Range<Int>, columns: Range<Int>) {
        let size = extent(area.sheet)
        let rows = area.rows.lowerBound..<max(area.rows.lowerBound, min(area.rows.upperBound + 1, size.rows))
        let columns = area.columns.lowerBound..<max(area.columns.lowerBound, min(area.columns.upperBound + 1, size.columns))
        return (rows, columns)
    }

    /// Each cell of an operand, in reading order.
    private func each(_ operand: Operand, _ visit: (Value) throws -> Void) throws {
        switch operand {
        case .value(let value): try visit(value)
        case .area(let area):
            let (rows, columns) = clipped(area)
            for row in rows { for column in columns { try visit(try cell(area.sheet, row, column)) } }
        }
    }

    // MARK: Reading

    private struct Parser {
        let text: [Character]
        let run: SheetFormula
        var at = 0
        var depth = 0

        mutating func space() { while at < text.count, text[at].isWhitespace { at += 1 } }

        mutating func take(_ words: String) -> Bool {
            space()
            let wanted = Array(words)
            guard at + wanted.count <= text.count, Array(text[at..<(at + wanted.count)]) == wanted else { return false }
            at += wanted.count
            return true
        }

        private func number(_ operand: Operand) throws -> Double {
            let value = try run.single(operand)
            if case .error(let words) = value { throw Failure(words: words) }
            guard let number = value.number else { throw Failure(words: "#VALUE!") }
            return number
        }

        private func plain(_ operand: Operand) throws -> Value {
            let value = try run.single(operand)
            if case .error(let words) = value { throw Failure(words: words) }
            return value
        }

        mutating func comparison() throws -> Operand {
            depth += 1
            defer { depth -= 1 }
            guard depth < 60 else { throw Unsupported() }
            var left = try joined()
            while true {
                let sign: String
                if take("<>") { sign = "<>" } else if take(">=") { sign = ">=" } else if take("<=") { sign = "<=" }
                else if take("=") { sign = "=" } else if take(">") { sign = ">" } else if take("<") { sign = "<" } else { return left }
                let right = try joined()
                left = .value(.truth(SheetFormula.compare(try plain(left), try plain(right), sign)))
            }
        }

        private mutating func joined() throws -> Operand {
            var left = try sum()
            while take("&") {
                let right = try sum()
                left = .value(.words(try plain(left).words + (try plain(right).words)))
            }
            return left
        }

        private mutating func sum() throws -> Operand {
            var left = try product()
            while true {
                if take("+") { let right = try product(); left = .value(.number(try number(left) + number(right))) }
                else if take("-") { let right = try product(); left = .value(.number(try number(left) - number(right))) }
                else { return left }
            }
        }

        private mutating func product() throws -> Operand {
            var left = try power()
            while true {
                if take("*") { let right = try power(); left = .value(.number(try number(left) * number(right))) }
                else if take("/") {
                    let right = try power(), under = try number(right)
                    guard under != 0 else { throw Failure(words: "#DIV/0!") }
                    left = .value(.number(try number(left) / under))
                } else { return left }
            }
        }

        private mutating func power() throws -> Operand {
            var left = try signed()
            while take("^") { let right = try signed(); left = .value(.number(pow(try number(left), try number(right)))) }
            return left
        }

        private mutating func signed() throws -> Operand {
            if take("-") { return .value(.number(-(try number(try signed())))) }
            if take("+") { return try signed() }
            var made = try atom()
            while take("%") { made = .value(.number(try number(made) / 100)) }
            return made
        }

        private mutating func atom() throws -> Operand {
            space()
            guard at < text.count else { throw Unsupported() }
            if take("(") {
                let made = try comparison()
                guard take(")") else { throw Unsupported() }
                return made
            }
            if text[at] == "\"" { return .value(.words(try quoted("\""))) }
            if text[at] == "#" {
                let start = at
                while at < text.count, !",) ".contains(text[at]) { at += 1 }
                throw Failure(words: String(text[start..<at]))
            }
            if text[at].isASCII, text[at].isNumber || text[at] == "." {
                // "5:9" is whole rows, which these files don't use.
                let start = at
                while at < text.count, text[at].isNumber || text[at] == "." { at += 1 }
                if at < text.count, text[at] == "E" || text[at] == "e" {
                    at += 1
                    if at < text.count, "+-".contains(text[at]) { at += 1 }
                    while at < text.count, text[at].isNumber { at += 1 }
                }
                guard let number = Double(String(text[start..<at])) else { throw Unsupported() }
                return .value(.number(number))
            }
            var sheet: String?
            if text[at] == "'" {
                sheet = try quoted("'")
                guard take("!") else { throw Unsupported() }
            }
            let start = at
            while at < text.count, text[at].isLetter || text[at].isNumber || "$_.".contains(text[at]) { at += 1 }
            var word = String(text[start..<at])
            guard !word.isEmpty else { throw Unsupported() }
            if sheet == nil, at < text.count, text[at] == "!" {
                sheet = word
                at += 1
                let from = at
                while at < text.count, text[at].isLetter || text[at].isNumber || text[at] == "$" { at += 1 }
                word = String(text[from..<at])
            }
            if sheet == nil, at < text.count, text[at] == "(" { at += 1; return try call(word.uppercased()) }
            if word.uppercased() == "TRUE" { return .value(.truth(true)) }
            if word.uppercased() == "FALSE" { return .value(.truth(false)) }
            guard let first = SheetFormula.place(word) else { throw Unsupported() }
            var last = first
            if at < text.count, text[at] == ":" {
                at += 1
                let from = at
                while at < text.count, text[at].isLetter || text[at].isNumber || text[at] == "$" { at += 1 }
                guard let end = SheetFormula.place(String(text[from..<at])) else { throw Unsupported() }
                last = end
            } else if first.row == nil {
                throw Unsupported()   // a name the workbook defines
            }
            let top = first.row ?? 0, bottom = last.row ?? 1_048_575
            return .area(Area(sheet: sheet, rows: min(top, bottom)...max(top, bottom),
                              columns: min(first.column, last.column)...max(first.column, last.column)))
        }

        private mutating func quoted(_ mark: Character) throws -> String {
            at += 1
            var made = ""
            while at < text.count {
                if text[at] == mark {
                    guard at + 1 < text.count, text[at + 1] == mark else { at += 1; return made }
                    at += 1
                }
                made.append(text[at])
                at += 1
            }
            throw Unsupported()
        }

        private mutating func call(_ name: String) throws -> Operand {
            // IF and IFERROR must not fail on the branch they don't take.
            var arguments: [Result<Operand, any Error>] = []
            if !take(")") {
                while true {
                    space()
                    if at < text.count, text[at] == "," || text[at] == ")" {
                        arguments.append(.success(.value(.blank)))
                    } else {
                        let start = at
                        do {
                            arguments.append(.success(try comparison()))
                        } catch let failure as Failure {
                            at = start
                            try skipArgument()
                            arguments.append(.failure(failure))
                        }
                    }
                    if take(")") { break }
                    guard take(",") || take(";") else { throw Unsupported() }
                }
            }
            return try run.function(name.replacingOccurrences(of: "_XLFN.", with: ""), arguments)
        }

        private mutating func skipArgument() throws {
            var open = 0
            while at < text.count {
                let c = text[at]
                if c == "\"" || c == "'" { _ = try quoted(c); continue }
                if c == "(" { open += 1 }
                if c == ")" { if open == 0 { return }; open -= 1 }
                if c == ",", open == 0 { return }
                at += 1
            }
            throw Unsupported()
        }
    }

    /// An Excel error such as #DIV/0!, carried up to the nearest IFERROR.
    struct Failure: Error { var words: String }

    /// "$AB$12", or "AB" for a whole column.
    static func place(_ words: String) -> (row: Int?, column: Int)? {
        let plain = words.replacingOccurrences(of: "$", with: "").uppercased()
        let letters = plain.prefix { $0.isASCII && $0.isLetter }, rest = plain.dropFirst(letters.count)
        guard (1...3).contains(letters.count), rest.allSatisfy(\.isNumber) else { return nil }
        let column = letters.unicodeScalars.reduce(0) { $0 * 26 + Int($1.value) - 64 } - 1
        guard column < 16_384 else { return nil }
        if rest.isEmpty { return (nil, column) }
        guard let row = Int(rest), (1...1_048_576).contains(row) else { return nil }
        return (row - 1, column)
    }

    private static func compare(_ a: Value, _ b: Value, _ sign: String) -> Bool {
        func rank(_ v: Value) -> Int { switch v { case .number: 0; case .words: 1; case .truth: 2; case .blank, .error: -1 } }
        var left = a, right = b
        if left == .blank { left = rank(right) == 1 ? .words("") : .number(0) }
        if right == .blank { right = rank(left) == 1 ? .words("") : .number(0) }
        let order: Int
        if rank(left) != rank(right) { order = rank(left) < rank(right) ? -1 : 1 }
        else if rank(left) == 1 {
            let found = left.words.compare(right.words, options: .caseInsensitive)
            order = found == .orderedAscending ? -1 : found == .orderedSame ? 0 : 1
        } else {
            let x = left.number ?? 0, y = right.number ?? 0
            order = x < y ? -1 : x == y ? 0 : 1
        }
        switch sign {
        case "=": return order == 0
        case "<>": return order != 0
        case ">": return order > 0
        case "<": return order < 0
        case ">=": return order >= 0
        default: return order <= 0
        }
    }

    // MARK: Functions

    private func function(_ name: String, _ given: [Result<Operand, any Error>]) throws -> Operand {
        func operand(_ index: Int) throws -> Operand {
            guard given.indices.contains(index) else { throw Unsupported() }
            return try given[index].get()
        }
        func value(_ index: Int) throws -> Value {
            let made = try single(try operand(index))
            if case .error(let words) = made { throw Failure(words: words) }
            return made
        }
        func number(_ index: Int, _ otherwise: Double? = nil) throws -> Double {
            if index >= given.count, let otherwise { return otherwise }
            guard let made = try value(index).number else { throw Failure(words: "#VALUE!") }
            return made
        }
        func truth(_ value: Value) throws -> Bool {
            if case .words(let words) = value {
                if words.uppercased() == "TRUE" { return true }
                if words.uppercased() == "FALSE" { return false }
                throw Failure(words: "#VALUE!")
            }
            return value.number != 0
        }
        /// The numbers in every argument. Words in a range are passed over, as Excel does.
        func numbers() throws -> [Double] {
            var made: [Double] = []
            for argument in given {
                let operand = try argument.get()
                try each(operand) { value in
                    switch value {
                    case .number(let n): made.append(n)
                    case .error(let words): throw Failure(words: words)
                    case .truth, .words:
                        if case .value = operand { if let n = value.number { made.append(n) } else { throw Failure(words: "#VALUE!") } }
                    case .blank: break
                    }
                }
            }
            return made
        }
        func area(_ index: Int) throws -> Area {
            guard case .area(let area) = try operand(index) else { throw Unsupported() }
            return area
        }
        func list(_ index: Int) throws -> [Value] {
            var made: [Value] = []
            try each(try operand(index)) { made.append($0) }
            return made
        }
        /// The places in a range where every criterion holds, from pairs of arguments starting at `from`.
        func matching(from: Int) throws -> [Bool] {
            var keep: [Bool]?
            var index = from
            while index + 1 < given.count {
                let values = try list(index), test = Self.criterion(try value(index + 1))
                let found = values.map(test)
                if let before = keep {
                    guard before.count == found.count else { throw Failure(words: "#VALUE!") }
                    keep = zip(before, found).map { $0 && $1 }
                } else { keep = found }
                index += 2
            }
            guard let keep else { throw Unsupported() }
            return keep
        }
        func rounded(_ rule: FloatingPointRoundingRule) throws -> Operand {
            let scale = pow(10, try number(1, 0)), n = try number(0)
            // Excel rounds 2.675 up: judge it by the digits people see.
            let near = n * scale, seen = (near * 1e6).rounded() / 1e6
            return .value(.number((abs(near - seen) < 1e-6 ? seen : near).rounded(rule) / scale))
        }
        func result(_ n: Double) throws -> Operand {
            guard n.isFinite else { throw Failure(words: "#NUM!") }
            return .value(.number(n))
        }

        switch name {
        case "SUM": return try result(try numbers().reduce(0, +))
        case "AVERAGE":
            let all = try numbers()
            guard !all.isEmpty else { throw Failure(words: "#DIV/0!") }
            return try result(all.reduce(0, +) / Double(all.count))
        case "MIN": return try result(try numbers().min() ?? 0)
        case "MAX": return try result(try numbers().max() ?? 0)
        case "MEDIAN":
            let all = try numbers().sorted()
            guard !all.isEmpty else { throw Failure(words: "#NUM!") }
            return try result(all.count % 2 == 1 ? all[all.count / 2] : (all[all.count / 2 - 1] + all[all.count / 2]) / 2)
        case "PRODUCT": return try result(try numbers().reduce(1, *))
        case "COUNT", "COUNTA":
            var count = 0
            for argument in given {
                try each(try argument.get()) { value in
                    if case .number = value { count += 1 } else if name == "COUNTA", value != .blank { count += 1 }
                }
            }
            return try result(Double(count))
        case "COUNTIF", "COUNTIFS": return try result(Double(try matching(from: 0).count { $0 }))
        case "SUMIF", "AVERAGEIF":
            let keep = try zip(try list(0).map(Self.criterion(try value(1))), try list(given.count > 2 ? 2 : 0)).compactMap { $0 ? $1 : nil }
            return try total(keep, average: name == "AVERAGEIF")
        case "SUMIFS", "AVERAGEIFS":
            let keep = try zip(try matching(from: 1), try list(0)).compactMap { $0 ? $1 : nil }
            return try total(keep, average: name == "AVERAGEIFS")
        case "SUMPRODUCT":
            var product: [Double]?
            for index in given.indices {
                let values = try list(index).map { if case .number(let n) = $0 { n } else { 0.0 } }
                if let before = product {
                    guard before.count == values.count else { throw Failure(words: "#VALUE!") }
                    product = zip(before, values).map(*)
                } else { product = values }
            }
            return try result(product?.reduce(0, +) ?? 0)
        case "IF":
            let yes = try truth(try value(0))
            if yes { return .value(try single(try operand(1))) }
            return given.count > 2 ? .value(try single(try operand(2))) : .value(.truth(false))
        case "IFS":
            for index in stride(from: 0, to: given.count - 1, by: 2) where try truth(try value(index)) { return .value(try value(index + 1)) }
            throw Failure(words: "#N/A")
        case "IFERROR", "IFNA":
            do { return .value(try value(0)) } catch is Failure { return .value(try value(1)) }
        case "AND", "OR":
            var all: [Bool] = []
            for argument in given { try each(try argument.get()) { if $0 != .blank { all.append(try truth($0)) } } }
            return .value(.truth(name == "AND" ? all.allSatisfy { $0 } : all.contains(true)))
        case "NOT": return .value(.truth(!(try truth(try value(0)))))
        case "ISBLANK": return .value(.truth(try single(try operand(0)) == .blank))
        case "ABS": return try result(abs(try number(0)))
        case "SQRT": return try result(try number(0).squareRoot())
        case "POWER": return try result(pow(try number(0), try number(1)))
        case "INT": return try result(try number(0).rounded(.down))
        case "MOD":
            let under = try number(1), over = try number(0)
            guard under != 0 else { throw Failure(words: "#DIV/0!") }
            return try result(over - under * (over / under).rounded(.down))
        case "ROUND": return try rounded(.toNearestOrAwayFromZero)
        case "ROUNDUP": return try rounded(.awayFromZero)
        case "ROUNDDOWN": return try rounded(.towardZero)
        case "TODAY", "NOW":
            let now = Date(), local = now.timeIntervalSince1970 + Double(TimeZone.current.secondsFromGMT(for: now))
            let serial = local / 86_400 + 25569
            return try result(name == "TODAY" ? serial.rounded(.down) : serial)
        case "CONCATENATE", "CONCAT":
            var made = ""
            for argument in given { try each(try argument.get()) { made += $0.words } }
            return .value(.words(made))
        case "LEN": return try result(Double(try value(0).words.count))
        case "UPPER": return .value(.words(try value(0).words.uppercased()))
        case "LOWER": return .value(.words(try value(0).words.lowercased()))
        case "TRIM": return .value(.words(try value(0).words.split(separator: " ").joined(separator: " ")))
        case "LEFT": return .value(.words(String(try value(0).words.prefix(max(0, Int(clamping: try number(1, 1)))))))
        case "RIGHT": return .value(.words(String(try value(0).words.suffix(max(0, Int(clamping: try number(1, 1)))))))
        case "VLOOKUP":
            let table = try area(1), wanted = try value(0), column = Int(clamping: try number(2)) - 1
            guard column >= 0, table.columns.lowerBound + column <= table.columns.upperBound else { throw Failure(words: "#REF!") }
            let near = given.count > 3 ? try truth(try value(3)) : true
            var found: Int?
            for row in clipped(table).rows {
                let key = try cell(table.sheet, row, table.columns.lowerBound)
                if key != .blank, Self.compare(key, wanted, near ? "<=" : "=") { found = row; if !near { break } } else if near, key != .blank { break }
            }
            guard let found else { throw Failure(words: "#N/A") }
            return .value(try cell(table.sheet, found, table.columns.lowerBound + column))
        case "XLOOKUP":
            let keys = try list(0 + 1), wanted = try value(0), answers = try list(2)
            guard given.count <= 4, keys.count == answers.count else { throw Unsupported() }
            if let index = keys.firstIndex(where: { $0 != .blank && Self.compare($0, wanted, "=") }) { return .value(answers[index]) }
            guard given.count == 4 else { throw Failure(words: "#N/A") }
            return .value(try value(3))
        case "MATCH":
            let kind = try number(2, 1), wanted = try value(0)
            guard kind >= 0 else { throw Unsupported() }
            var found: Int?
            for (index, key) in try list(1).enumerated() where key != .blank {
                if Self.compare(key, wanted, kind == 0 ? "=" : "<=") { found = index; if kind == 0 { break } } else if kind != 0 { break }
            }
            guard let found else { throw Failure(words: "#N/A") }
            return try result(Double(found + 1))
        case "INDEX":
            let table = try area(0)
            var row = Int(clamping: try number(1)), column = Int(clamping: try number(2, 0))
            if given.count < 3, table.rows.count == 1 { column = row; row = 1 }
            if column == 0, table.columns.count == 1 { column = 1 }
            guard row >= 1, column >= 1, row <= table.rows.count, column <= table.columns.count else { throw Unsupported() }
            return .value(try cell(table.sheet, table.rows.lowerBound + row - 1, table.columns.lowerBound + column - 1))
        default: throw Unsupported()
        }
    }

    private func total(_ values: [Value], average: Bool) throws -> Operand {
        let numbers = values.compactMap { if case .number(let n) = $0 { n } else { nil as Double? } }
        if average, numbers.isEmpty { throw Failure(words: "#DIV/0!") }
        let sum = numbers.reduce(0, +)
        return .value(.number(average ? sum / Double(numbers.count) : sum))
    }

    /// ">100", "<>Open", "Reorder" or "Rye*".
    private static func criterion(_ wanted: Value) -> (Value) -> Bool {
        guard case .words(let words) = wanted else { return { $0 != .blank && compare($0, wanted, "=") } }
        let sign = [">=", "<=", "<>", ">", "<", "="].first(where: words.hasPrefix) ?? "="
        let rest = words.hasPrefix(sign) ? String(words.dropFirst(sign.count)) : words
        let target: Value = Double(rest).map(Value.number) ?? .words(rest)
        if case .words = target, rest.contains("*") || rest.contains("?") {
            let pattern = "^" + NSRegularExpression.escapedPattern(for: rest).replacingOccurrences(of: "\\*", with: ".*")
                .replacingOccurrences(of: "\\?", with: ".") + "$"
            return { ($0.words.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil) == (sign != "<>") }
        }
        return { value in
            if value == .blank { return sign == "<>" ? rest != "" : sign == "=" && rest.isEmpty }
            // A number never matches words, except as "not equal".
            if case .number = value, case .words = target { return sign == "<>" }
            if case .words = value, case .number = target { return sign == "<>" }
            return compare(value, target, sign)
        }
    }
}
