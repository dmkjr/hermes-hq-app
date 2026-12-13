// [m9/composer] A new line typed inside a list carries the list on, as in Notes and most chat apps: under "- milk" it
// starts "- ", under "3. Ship it" it starts "4. ", and a checklist line starts "- [ ] ". A new line on an item with
// nothing after its marker ends the list instead: the marker goes and the line is left empty. Pure and unit tested in
// Tests/Composer.

import Foundation

nonisolated enum ListContinuation {
    /// Replace `range` (UTF-16, as `UITextView` counts) with `text`; the cursor lands after the inserted text.
    struct Edit: Equatable, Sendable {
        let range: NSRange
        let text: String
    }

    // indent, bullet | number + delimiter, the space after the marker, an optional checkbox
    private static let marker = try! NSRegularExpression(pattern: #"^([ \t]*)(?:([-*+•])|(\d{1,9})([.)]))([ \t]+)(\[[ xX]\][ \t]+)?"#)

    /// The edit a new line makes over `selection`, or nil for a plain line break (the line isn't a list item, or the
    /// cursor sits inside its marker).
    static func newline(text: String, selection: NSRange) -> Edit? {
        let ns = text as NSString
        let start = min(max(selection.location, 0), ns.length)
        let end = min(max(NSMaxRange(selection), start), ns.length)
        let before = ns.range(of: "\n", options: .backwards, range: NSRange(location: 0, length: start))
        let lineStart = before.location == NSNotFound ? 0 : NSMaxRange(before)
        let after = ns.range(of: "\n", range: NSRange(location: end, length: ns.length - end))
        let lineEnd = after.location == NSNotFound ? ns.length : after.location
        let line = ns.substring(with: NSRange(location: lineStart, length: lineEnd - lineStart))
        guard let match = marker.firstMatch(in: line, range: NSRange(location: 0, length: (line as NSString).length)) else { return nil }
        let markerEnd = lineStart + match.range.length
        guard start >= markerEnd else { return nil }

        let l = line as NSString
        func group(_ i: Int) -> String {
            let r = match.range(at: i)
            return r.location == NSNotFound ? "" : l.substring(with: r)
        }
        let blank: (NSRange) -> Bool = { ns.substring(with: $0).trimmingCharacters(in: .whitespaces).isEmpty }
        // Nothing on the item but its marker: the list ends here.
        if blank(NSRange(location: markerEnd, length: start - markerEnd)), blank(NSRange(location: end, length: lineEnd - end)) {
            return Edit(range: NSRange(location: lineStart, length: lineEnd - lineStart), text: "")
        }
        var next = group(2)
        if next.isEmpty {
            guard let n = Int(group(3)) else { return nil }
            next = "\(n + 1)\(group(4))"
        }
        let checkbox = group(6).isEmpty ? "" : "[ ] "
        return Edit(range: NSRange(location: start, length: end - start), text: "\n\(group(1))\(next) \(checkbox)")
    }
}
