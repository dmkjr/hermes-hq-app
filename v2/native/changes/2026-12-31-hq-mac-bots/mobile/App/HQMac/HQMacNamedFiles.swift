// The words of a reply that name a file of the chat, as the Mac's list has them: a link that opens the file.

import UIKit

nonisolated enum HQMacNamedFiles {
    /// Where the names stand in `text`: whole words, the longest name first, never inside another word or path.
    static func places(_ names: [String], in text: String) -> [(range: NSRange, name: String)] {
        let whole = text as NSString
        var found: [(range: NSRange, name: String)] = []
        for name in names.sorted(by: { $0.utf16.count > $1.utf16.count }) where !name.isEmpty {
            var from = 0
            while from < whole.length {
                let at = whole.range(of: name, options: .literal, range: NSRange(location: from, length: whole.length - from))
                guard at.location != NSNotFound else { break }
                from = NSMaxRange(at)
                let before = at.location > 0 ? whole.substring(with: NSRange(location: at.location - 1, length: 1)) : ""
                let after = from < whole.length ? whole.substring(with: NSRange(location: from, length: 1)) : ""
                let next = from + 1 < whole.length ? whole.substring(with: NSRange(location: from + 1, length: 1)) : ""
                guard !joins(before), !joins(after) || (after == "." && !joins(next)),
                      !found.contains(where: { NSIntersectionRange($0.range, at).length > 0 }) else { continue }
                found.append((at, name))
            }
        }
        return found
    }

    private static func joins(_ character: String) -> Bool {
        guard let c = character.first else { return false }
        return c.isASCII ? c.isLetter || c.isNumber || "_-./\\~@".contains(c) : false
    }

    static func link(_ names: [String], in shown: RenderedMarkdown, color: UIColor) -> RenderedMarkdown {
        guard !names.isEmpty else { return shown }
        var shown = shown
        shown.blocks = shown.blocks.map { block in
            switch block {
            case .text(let text): .text(linked(names, text, color))
            case .quote(let text, let alert): .quote(linked(names, text, color), alert: alert)
            default: block
            }
        }
        return shown
    }

    private static func linked(_ names: [String], _ text: NSAttributedString, _ color: UIColor) -> NSAttributedString {
        let places = places(names, in: text.string)
        guard !places.isEmpty else { return text }
        let out = NSMutableAttributedString(attributedString: text)
        for (range, name) in places {
            var taken = false
            text.enumerateAttribute(.chatLink, in: range) { value, _, stop in
                if value != nil { taken = true; stop.pointee = true }
            }
            guard !taken, let url = FileLinks.url(name) else { continue }
            out.removeAttribute(.chatCopy, range: range)
            out.addAttributes([.chatLink: url, .foregroundColor: color], range: range)
        }
        return out
    }
}
