// [m9/composer] Shift-Return inside a list carries it on (ListContinuation).

import Foundation
import Testing
@testable import HermesHQNative

struct ListContinuationTests {
    /// The field after a new line at the end of `text` (or at `at`).
    private func enter(_ text: String, at: Int? = nil) -> String {
        let ns = text as NSString
        let caret = at ?? ns.length
        guard let edit = ListContinuation.newline(text: text, selection: NSRange(location: caret, length: 0)) else {
            return ns.replacingCharacters(in: NSRange(location: caret, length: 0), with: "\n")
        }
        return ns.replacingCharacters(in: edit.range, with: edit.text)
    }

    @Test func bulletsCarryOn() {
        #expect(enter("- milk") == "- milk\n- ")
        #expect(enter("* milk") == "* milk\n* ")
        #expect(enter("+ milk") == "+ milk\n+ ")
        #expect(enter("• milk") == "• milk\n• ")
    }

    @Test func numbersCount() {
        #expect(enter("1. Plan") == "1. Plan\n2. ")
        #expect(enter("9) Plan") == "9) Plan\n10) ")
        #expect(enter("Intro\n3. Ship it") == "Intro\n3. Ship it\n4. ")
    }

    @Test func indentAndChecklistsCarryOn() {
        #expect(enter("- a\n  - b") == "- a\n  - b\n  - ")
        #expect(enter("- [x] done") == "- [x] done\n- [ ] ")
        #expect(enter("1. [ ] one") == "1. [ ] one\n2. [ ] ")
    }

    @Test func anEmptyItemEndsTheList() {
        #expect(enter("- milk\n- ") == "- milk\n")
        #expect(enter("1. a\n2. ") == "1. a\n")
        #expect(enter("- [x] a\n- [ ] ") == "- [x] a\n")
        #expect(enter("  - ") == "")
    }

    @Test func aSplitItemTakesTheRestOfTheLine() {
        #expect(enter("- milkeggs", at: 6) == "- milk\n- eggs")
        #expect(enter("1. a\n2. bc", at: 9) == "1. a\n2. b\n3. c")
    }

    @Test func emojiCountInUTF16() {
        #expect(enter("- 🚀 launch") == "- 🚀 launch\n- ")
        #expect(enter("- 🚀🚀", at: 4) == "- 🚀\n- 🚀")
    }

    @Test func plainLinesAndMarkersAreLeftAlone() {
        #expect(ListContinuation.newline(text: "Hello", selection: NSRange(location: 5, length: 0)) == nil)
        #expect(ListContinuation.newline(text: "-milk", selection: NSRange(location: 5, length: 0)) == nil)
        #expect(ListContinuation.newline(text: "1.5 litres", selection: NSRange(location: 10, length: 0)) == nil)
        #expect(ListContinuation.newline(text: "- milk", selection: NSRange(location: 1, length: 0)) == nil)
        #expect(ListContinuation.newline(text: "", selection: NSRange(location: 0, length: 0)) == nil)
    }

    @Test func aSelectionIsReplaced() {
        let edit = ListContinuation.newline(text: "- milk and eggs", selection: NSRange(location: 6, length: 9))
        #expect(edit == ListContinuation.Edit(range: NSRange(location: 6, length: 9), text: "\n- "))
    }
}
