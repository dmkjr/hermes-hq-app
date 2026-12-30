import Foundation

/// A stored number as its cell shows it, from the cell's format code: "$#,##0;[Red]($#,##0)", "0.0%", "mmm d, yyyy",
/// "#,##0.0,,\"M\"".
nonisolated enum SheetNumberFormat {
    static let builtIn: [Int: String] = [
        1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 5: "$#,##0;($#,##0)", 6: "$#,##0;[Red]($#,##0)", 7: "$#,##0.00;($#,##0.00)",
        8: "$#,##0.00;[Red]($#,##0.00)", 9: "0%", 10: "0.00%", 11: "0.00E+00", 12: "# ?/?", 13: "# ??/??", 14: "m/d/yyyy",
        15: "d-mmm-yy", 16: "d-mmm", 17: "mmm-yy", 18: "h:mm AM/PM", 19: "h:mm:ss AM/PM", 20: "h:mm", 21: "h:mm:ss",
        22: "m/d/yyyy h:mm", 37: "#,##0;(#,##0)", 38: "#,##0;[Red](#,##0)", 39: "#,##0.00;(#,##0.00)",
        40: "#,##0.00;[Red](#,##0.00)", 41: "#,##0;(#,##0);\"-\"", 42: "$#,##0;($#,##0);\"-\"", 43: "#,##0.00;(#,##0.00);\"-\"",
        44: "$#,##0.00;($#,##0.00);\"-\"", 45: "mm:ss", 46: "[h]:mm:ss", 47: "mm:ss", 48: "0.0E+0", 49: "@",
    ]

    static func code(_ id: Int) -> String? {
        builtIn[id] ?? ((27...36).contains(id) || (50...58).contains(id) ? "yyyy/m/d" : nil)
    }

    private enum Piece: Equatable { case literal(String), mark(Character), elapsed(Character) }
    private struct Section { var pieces: [Piece] = []; var ink: SheetColor?; var test: ((Double) -> Bool)? }

    static func text(_ number: Double, code: String?, from1904: Bool = false) -> (text: String, ink: SheetColor?) {
        guard number.isFinite else { return ("#NUM!", nil) }
        guard let code, !code.isEmpty, code != "@", code.lowercased() != "general" else { return (general(number), nil) }
        let sections = split(code)
        guard let first = sections.first else { return (general(number), nil) }
        var section = first, value = number, signed = number < 0
        if let tested = sections.first(where: { $0.test?(number) == true }) {
            section = tested
        } else if first.test != nil {
            section = sections.last { $0.test == nil } ?? first
        } else if number < 0, sections.count > 1 {
            // A negative section writes its own sign, or its brackets.
            section = sections[1]; value = -number; signed = false
        } else if number == 0, sections.count > 2 {
            section = sections[2]
        }
        if isDate(section) {
            guard number >= 0 else { return (general(number), section.ink) }
            return (date(number, section.pieces, from1904: from1904), section.ink)
        }
        return (digits(value, section.pieces, signed: signed), section.ink)
    }

    /// Whether a code writes a date or a time.
    static func isDate(_ code: String?) -> Bool { code.map { split($0).first.map(isDate) ?? false } ?? false }

    private static func isDate(_ section: Section) -> Bool {
        section.pieces.contains { piece in
            switch piece {
            case .elapsed: return true
            case .mark(let c): return "ydhs".contains(Character(c.lowercased())) || c == "m" || c == "M"
            case .literal: return false
            }
        }
    }

    private static func split(_ code: String) -> [Section] {
        var sections = [Section()], characters = Array(code), at = 0
        let lower = code.lowercased()
        if lower.contains("general") { characters = Array(code.replacingOccurrences(of: "general", with: "G", options: .caseInsensitive)) }
        func literal(_ words: String) {
            if case .literal(let before)? = sections[sections.count - 1].pieces.last {
                sections[sections.count - 1].pieces[sections[sections.count - 1].pieces.count - 1] = .literal(before + words)
            } else {
                sections[sections.count - 1].pieces.append(.literal(words))
            }
        }
        while at < characters.count {
            let c = characters[at]
            at += 1
            switch c {
            case ";": sections.append(Section())
            case "\"":
                var words = ""
                while at < characters.count, characters[at] != "\"" { words.append(characters[at]); at += 1 }
                at += 1
                literal(words)
            case "\\": if at < characters.count { literal(String(characters[at])); at += 1 }
            case "_", "*": at += 1   // room for a character, or a fill: neither helps on a phone
            case "[":
                var words = ""
                while at < characters.count, characters[at] != "]" { words.append(characters[at]); at += 1 }
                at += 1
                let low = words.lowercased()
                if words.hasPrefix("$") { literal(String(words.dropFirst().prefix { $0 != "-" })) }
                else if let ink = colors[low] { sections[sections.count - 1].ink = ink }
                else if let test = condition(words) { sections[sections.count - 1].test = test }
                else if let unit = low.first, "hms".contains(unit), low.allSatisfy({ $0 == unit }) { sections[sections.count - 1].pieces.append(.elapsed(unit)) }
            case "0", "#", "?", ".", ",", "%", "E", "e", "y", "Y", "m", "M", "d", "D", "h", "H", "s", "S", "/", "@", "G":
                sections[sections.count - 1].pieces.append(.mark(c))
            case "A", "a":
                let rest = String(characters[(at - 1)...]).lowercased()
                if rest.hasPrefix("am/pm") { sections[sections.count - 1].pieces.append(.mark("A")); at += 4 }
                else if rest.hasPrefix("a/p") { sections[sections.count - 1].pieces.append(.mark("A")); at += 2 }
                else { literal(String(c)) }
            default: literal(String(c))
            }
        }
        return sections
    }

    private static let colors: [String: SheetColor] = [
        "red": SheetColor(red: 0.84, green: 0.1, blue: 0.1), "blue": SheetColor(red: 0.1, green: 0.3, blue: 0.85),   // token-ok: workbook RGB color
        "green": SheetColor(red: 0.05, green: 0.5, blue: 0.2), "black": .black, "white": .white,   // token-ok: workbook RGB color
        "yellow": SheetColor(red: 0.75, green: 0.6, blue: 0), "cyan": SheetColor(red: 0, green: 0.55, blue: 0.65),   // token-ok: workbook RGB color
        "magenta": SheetColor(red: 0.75, green: 0.1, blue: 0.65),   // token-ok: workbook RGB color
    ]

    private static func condition(_ words: String) -> ((Double) -> Bool)? {
        guard let sign = [">=", "<=", "<>", ">", "<", "="].first(where: words.hasPrefix), let limit = Double(words.dropFirst(sign.count)) else { return nil }
        switch sign {
        case ">=": return { $0 >= limit }
        case "<=": return { $0 <= limit }
        case "<>": return { $0 != limit }
        case ">": return { $0 > limit }
        case "<": return { $0 < limit }
        default: return { $0 == limit }
        }
    }

    /// A number with no format: whole when it is, else its digits without a float's noise.
    static func general(_ number: Double) -> String {
        if number == number.rounded(), abs(number) < 1e15 { return String(Int64(number)) }
        return String(format: "%.10g", number)
    }

    private static func digits(_ number: Double, _ pieces: [Piece], signed: Bool) -> String {
        let marks = pieces.compactMap { if case .mark(let c) = $0 { c } else { nil as Character? } }
        guard marks.contains(where: { "0#?".contains($0) }) else {
            // Only words ("-" for zero), or General with words round it.
            return pieces.map { piece in
                switch piece {
                case .literal(let words): return words
                case .mark("G"): return general(number)
                case .mark(let c): return String(c)
                case .elapsed: return ""
                }
            }.joined()
        }
        if marks.contains("/") { return fraction(number, signed: signed) }
        let last = marks.lastIndex { "0#?".contains($0) } ?? 0
        let scale = marks[(last + 1)...].prefix { $0 == "," }.count
        var value = abs(number) / pow(1000, Double(scale))
        value *= pow(100, Double(marks.count { $0 == "%" }))
        let exponent = marks.firstIndex { $0 == "E" || $0 == "e" }
        let body = exponent.map { Array(marks[..<$0]) } ?? marks
        let dot = body.firstIndex(of: ".")
        let after = dot.map { body[(body.index(after: $0))...].filter { "0#?".contains($0) } } ?? []
        let before = (dot.map { Array(body[..<$0]) } ?? body)
        let least = after.lastIndex(of: "0").map { $0 + 1 } ?? 0
        let whole = before.count { $0 == "0" }
        let grouped = before.dropLast(scale > 0 && dot == nil ? scale : 0).contains(",")
        var shown: String
        if exponent != nil {
            shown = String(format: "%.\(min(after.count, 12))E", value)
        } else {
            shown = String(format: "%.\(min(after.count, 12))f", value)
            var parts = shown.split(separator: ".", omittingEmptySubsequences: false).map(String.init)
            if parts.count > 1 {
                while parts[1].count > least, parts[1].hasSuffix("0") { parts[1].removeLast() }
            }
            if parts[0].count < whole { parts[0] = String(repeating: "0", count: whole - parts[0].count) + parts[0] }
            if whole == 0, parts[0] == "0", parts.count > 1, !parts[1].isEmpty { parts[0] = "" }
            if grouped {
                var made = "", count = 0
                for digit in parts[0].reversed() {
                    if count > 0, count % 3 == 0 { made.append(",") }
                    made.append(digit)
                    count += 1
                }
                parts[0] = String(made.reversed())
            }
            shown = parts.count > 1 && !parts[1].isEmpty ? parts[0] + "." + parts[1] : parts[0]
        }
        // A rounded-away amount carries no sign: "-0" reads as a mistake.
        let nothing = !shown.contains { "123456789".contains($0) }
        var made = signed && !nothing ? "-" : "", placed = false
        for piece in pieces {
            switch piece {
            case .literal(let words): made += words
            case .mark("%"): made += "%"
            case .mark(let c) where "0#?.,Ee".contains(c): if !placed { made += shown; placed = true }
            default: break
            }
        }
        // "+" belongs to the exponent, not after it.
        if exponent != nil, made.hasSuffix("+") { made.removeLast() }
        return made
    }

    private static func fraction(_ number: Double, signed: Bool) -> String {
        let value = abs(number)
        var whole = value.rounded(.down), best = (0.0, 1.0), error = Double.infinity
        for under in 1...99 {
            let over = ((value - whole) * Double(under)).rounded()
            let miss = abs(value - whole - over / Double(under))
            if miss < error - 1e-9 { best = (over, Double(under)); error = miss }
        }
        if best.0 == best.1 { whole += 1; best = (0, 1) }
        let part = best.0 == 0 ? "" : "\(Int(best.0))/\(Int(best.1))"
        let made = whole == 0 && !part.isEmpty ? part : part.isEmpty ? general(whole) : general(whole) + " " + part
        return (signed ? "-" : "") + made
    }

    private static let monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"]
    private static let dayNames = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]

    private static func date(_ serial: Double, _ pieces: [Piece], from1904: Bool) -> String {
        var days = from1904 ? serial + 1462 : serial
        // Excel counts a February 29, 1900 that never was.
        if !from1904, days < 60 { days += 1 }
        let seconds = ((days - 25569) * 86_400).rounded()
        guard abs(seconds) < 1e13 else { return general(serial) }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = .gmt
        let parts = calendar.dateComponents([.year, .month, .day, .weekday, .hour, .minute, .second], from: Date(timeIntervalSince1970: seconds))
        let year = parts.year ?? 0, month = parts.month ?? 1, day = parts.day ?? 1, hour = parts.hour ?? 0
        let minute = parts.minute ?? 0, second = parts.second ?? 0
        let noon = pieces.contains(.mark("A"))
        func padded(_ n: Int, _ width: Int) -> String { width > 1 ? String(format: "%02d", n) : String(n) }
        var made = "", at = 0, clock = false
        func nextIsSeconds(_ from: Int) -> Bool {
            for piece in pieces[from...] {
                if case .mark(let c) = piece { return c == "s" || c == "S" }
                if case .elapsed(let c) = piece { return c == "s" }
            }
            return false
        }
        while at < pieces.count {
            switch pieces[at] {
            case .literal(let words): made += words; at += 1
            case .elapsed(let unit):
                let total = (serial * 86_400).rounded()
                made += general((total / (unit == "h" ? 3600 : unit == "m" ? 60 : 1)).rounded(.down)); clock = true; at += 1
            case .mark(let c):
                var count = 0
                while at < pieces.count, case .mark(let next) = pieces[at], next.lowercased() == c.lowercased() { count += 1; at += 1 }
                switch c.lowercased() {
                case "y": made += count <= 2 ? String(format: "%02d", year % 100) : String(year)
                case "d":
                    let name = dayNames[max(0, min(6, (parts.weekday ?? 1) - 1))]
                    made += count >= 4 ? name : count == 3 ? String(name.prefix(3)) : padded(day, count)
                    clock = false
                case "h": made += padded(noon ? (hour % 12 == 0 ? 12 : hour % 12) : hour, count); clock = true
                case "s": made += padded(second, count); clock = false
                case "m":
                    if (clock && count <= 2) || nextIsSeconds(at) { made += padded(minute, count); clock = false }
                    else { made += count >= 4 ? monthNames[month - 1] : count == 3 ? String(monthNames[month - 1].prefix(3)) : padded(month, count) }
                case "a": made += hour < 12 ? "AM" : "PM"
                case "0": break   // parts of a second
                case ".": if at < pieces.count, pieces[at] == .mark("0") { break }; made += "."
                default: made += String(repeating: String(c), count: count)
                }
            }
        }
        return made
    }
}
