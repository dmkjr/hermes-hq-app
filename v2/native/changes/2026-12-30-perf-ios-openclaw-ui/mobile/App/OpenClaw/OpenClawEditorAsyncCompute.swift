// Fast structural JSON5 tree diff, UTF-8 memmem occurrence count, zero-alloc text stats, and async Markdown preview (I-16 / OC-4).

import CoreFoundation
import Darwin
import Foundation
import SwiftUI

enum OpenClawEditorCompute {
    nonisolated struct RawDiffEntry: Sendable, Hashable {
        var path: String
        var old: String?
        var new: String?
    }

    /// Counts non-overlapping UTF-8 occurrences of `needle` in `haystack` with zero intermediate allocations.
    nonisolated static func countOccurrences(of needle: String, in haystack: String) -> Int {
        guard !needle.isEmpty, !haystack.isEmpty else { return 0 }
        var haystackCopy = haystack
        var needleCopy = needle
        return haystackCopy.withUTF8 { hBuf in
            needleCopy.withUTF8 { nBuf in
                guard let hBase = hBuf.baseAddress, let nBase = nBuf.baseAddress else { return 0 }
                let hLen = hBuf.count
                let nLen = nBuf.count
                guard nLen > 0, hLen >= nLen else { return 0 }
                var count = 0
                var offset = 0
                while offset <= hLen - nLen {
                    guard let found = memmem(hBase.advanced(by: offset), hLen - offset, nBase, nLen) else {
                        break
                    }
                    count += 1
                    offset = hBase.distance(to: found.assumingMemoryBound(to: UInt8.self)) + nLen
                }
                return count
            }
        }
    }

    /// Single-pass line, word, and character count with zero intermediate array allocations.
    nonisolated static func textStats(_ text: String) -> (lines: Int, words: Int, chars: Int) {
        if text.isEmpty { return (1, 0, 0) }
        var lines = 1
        var words = 0
        var inWord = false
        for scalar in text.unicodeScalars {
            if scalar == "\n" { lines += 1 }
            if scalar.properties.isWhitespace {
                inWord = false
            } else if !inWord {
                inWord = true
                words += 1
            }
        }
        return (lines, words, text.count)
    }

    /// Parses a JSON5 string into Foundation objects (`NSDictionary`, `NSArray`, `NSString`, `NSNumber`, `NSNull`).
    nonisolated static func parseJSON5Root(_ text: String) -> AnyObject? {
        guard let data = text.data(using: .utf8),
              let root = try? JSONSerialization.jsonObject(with: data, options: [.json5Allowed, .fragmentsAllowed]) else {
            return nil
        }
        return root as AnyObject
    }

    /// Structural JSON5 tree diff that skips unchanged leaves and subtrees without flattening or quoting the whole document.
    /// Produces the exact same dotted-path `[RawDiffEntry]` output as `diffFlattened(old: flattenJSON5(a), new: flattenJSON5(b))`.
    nonisolated static func diffJSON5Trees(old: AnyObject, new: AnyObject) -> [RawDiffEntry] {
        var out: [RawDiffEntry] = []
        diffNodes(old, new, path: "", into: &out)
        if out.count > 1 {
            out.sort { $0.path < $1.path }
        }
        return out
    }

    /// Fast JSON5 leaf flattener that formats primitive leaves directly without invoking `JSONSerialization.data` per leaf.
    nonisolated static func flattenJSON5(_ text: String) -> [String: String]? {
        guard let root = parseJSON5Root(text) else { return nil }
        var out: [String: String] = [:]
        walk(root, path: "", into: &out)
        return out
    }

    nonisolated static func diffFlattened(old: [String: String], new: [String: String]) -> [RawDiffEntry] {
        var changed: [RawDiffEntry] = []
        for (path, before) in old {
            let after = new[path]
            if before != after {
                changed.append(RawDiffEntry(path: path, old: before, new: after))
            }
        }
        for (path, after) in new where old[path] == nil {
            changed.append(RawDiffEntry(path: path, old: nil, new: after))
        }
        changed.sort { $0.path < $1.path }
        return changed
    }

    @concurrent
    static func flattenJSON5Async(_ text: String) async -> [String: String]? {
        flattenJSON5(text)
    }

    @concurrent
    static func diffJSON5Async(originalFlattened: [String: String]?, rawText: String) async -> [RawDiffEntry]? {
        guard let old = originalFlattened, let new = flattenJSON5(rawText) else { return nil }
        return diffFlattened(old: old, new: new)
    }

    @concurrent
    static func renderMarkdown(_ text: String) async -> AttributedString {
        (try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)))
            ?? AttributedString(text)
    }

    // MARK: - Structural Tree Diff Internals

    private nonisolated static func joinPath(_ prefix: String, _ segment: String) -> String {
        prefix.isEmpty ? segment : "\(prefix).\(segment)"
    }

    private nonisolated static func isContainerArray(_ arr: NSArray) -> Bool {
        let count = arr.count
        guard count > 0 else { return false }
        for i in 0..<count {
            let elem = arr.object(at: i)
            if elem is NSDictionary || elem is NSArray { return true }
        }
        return false
    }

    private nonisolated static func isContainerNode(_ node: AnyObject) -> Bool {
        if let d = node as? NSDictionary { return d.count > 0 }
        if let a = node as? NSArray { return isContainerArray(a) }
        return false
    }

    /// Strict leaf equality avoiding Objective-C `NSNumber` bool-vs-int (`true == 1`, `false == 0`) collisions.
    private nonisolated static func isStrictEqualLeaf(_ a: AnyObject, _ b: AnyObject) -> Bool {
        if a === b { return true }
        if let sa = a as? NSString, let sb = b as? NSString {
            return sa.isEqual(sb)
        }
        if let na = a as? NSNumber, let nb = b as? NSNumber {
            let boolType = CFBooleanGetTypeID()
            if (CFGetTypeID(na) == boolType) != (CFGetTypeID(nb) == boolType) {
                return false
            }
            return na.isEqual(to: nb)
        }
        if a is NSNull && b is NSNull {
            return true
        }
        if let da = a as? NSDictionary, let db = b as? NSDictionary {
            return da.count == 0 && db.count == 0
        }
        if let aa = a as? NSArray, let ab = b as? NSArray {
            if aa.count == 0 && ab.count == 0 { return true }
            if aa.count == ab.count && !isContainerArray(aa) && !isContainerArray(ab) {
                for i in 0..<aa.count {
                    if !isStrictEqualLeaf(aa.object(at: i) as AnyObject, ab.object(at: i) as AnyObject) {
                        return false
                    }
                }
                return true
            }
        }
        return false
    }

    private nonisolated static func diffNodes(_ old: AnyObject, _ new: AnyObject, path: String, into out: inout [RawDiffEntry]) {
        if old === new { return }

        // Case A: both are non-empty dictionaries
        if let od = old as? NSDictionary, let nd = new as? NSDictionary, od.count > 0, nd.count > 0 {
            var matched = 0
            od.enumerateKeysAndObjects { key, ovObj, _ in
                let ov = ovObj as AnyObject
                if let nvObj = nd.object(forKey: key) {
                    matched += 1
                    let nv = nvObj as AnyObject
                    if isStrictEqualLeaf(ov, nv) { return }
                    let keyStr = (key as? String) ?? "\(key)"
                    diffNodes(ov, nv, path: joinPath(path, keyStr), into: &out)
                } else {
                    let keyStr = (key as? String) ?? "\(key)"
                    collectLeaves(ov, path: joinPath(path, keyStr), isAdded: false, into: &out)
                }
            }
            if matched < nd.count {
                nd.enumerateKeysAndObjects { key, nvObj, _ in
                    if od.object(forKey: key) == nil {
                        let keyStr = (key as? String) ?? "\(key)"
                        collectLeaves(nvObj as AnyObject, path: joinPath(path, keyStr), isAdded: true, into: &out)
                    }
                }
            }
            return
        }

        // Case B: both are container arrays (arrays containing at least one dict or array)
        if let oa = old as? NSArray, let na = new as? NSArray, isContainerArray(oa), isContainerArray(na) {
            let maxCount = Swift.max(oa.count, na.count)
            for i in 0..<maxCount {
                if i < oa.count && i < na.count {
                    let ov = oa.object(at: i) as AnyObject
                    let nv = na.object(at: i) as AnyObject
                    if isStrictEqualLeaf(ov, nv) { continue }
                    diffNodes(ov, nv, path: joinPath(path, "\(i)"), into: &out)
                } else if i < oa.count {
                    collectLeaves(oa.object(at: i) as AnyObject, path: joinPath(path, "\(i)"), isAdded: false, into: &out)
                } else {
                    collectLeaves(na.object(at: i) as AnyObject, path: joinPath(path, "\(i)"), isAdded: true, into: &out)
                }
            }
            return
        }

        // Case C: container vs leaf, or dictionary vs container array — flatten only this mismatched subtree
        if isContainerNode(old) || isContainerNode(new) {
            var oldFlat: [String: String] = [:]
            var newFlat: [String: String] = [:]
            walk(old, path: path, into: &oldFlat)
            walk(new, path: path, into: &newFlat)
            out.append(contentsOf: diffFlattened(old: oldFlat, new: newFlat))
            return
        }

        // Case D: both are leaves
        if isStrictEqualLeaf(old, new) { return }
        let oldStr = serializeLeaf(old)
        let newStr = serializeLeaf(new)
        if oldStr != newStr {
            out.append(RawDiffEntry(path: path.isEmpty ? "(root)" : path, old: oldStr, new: newStr))
        }
    }

    private nonisolated static func collectLeaves(_ node: AnyObject, path: String, isAdded: Bool, into out: inout [RawDiffEntry]) {
        if let dict = node as? NSDictionary, dict.count > 0 {
            dict.enumerateKeysAndObjects { key, val, _ in
                let keyStr = (key as? String) ?? "\(key)"
                collectLeaves(val as AnyObject, path: joinPath(path, keyStr), isAdded: isAdded, into: &out)
            }
            return
        }
        if let arr = node as? NSArray, isContainerArray(arr) {
            for i in 0..<arr.count {
                collectLeaves(arr.object(at: i) as AnyObject, path: joinPath(path, "\(i)"), isAdded: isAdded, into: &out)
            }
            return
        }
        let leaf = serializeLeaf(node)
        let key = path.isEmpty ? "(root)" : path
        if isAdded {
            out.append(RawDiffEntry(path: key, old: nil, new: leaf))
        } else {
            out.append(RawDiffEntry(path: key, old: leaf, new: nil))
        }
    }

    private nonisolated static func walk(_ node: Any, path: String, into out: inout [String: String]) {
        if let dict = node as? NSDictionary, dict.count > 0 {
            dict.enumerateKeysAndObjects { key, value, _ in
                let keyStr = (key as? String) ?? "\(key)"
                walk(value, path: joinPath(path, keyStr), into: &out)
            }
            return
        }
        if let arr = node as? NSArray, isContainerArray(arr) {
            for i in 0..<arr.count {
                walk(arr.object(at: i), path: joinPath(path, "\(i)"), into: &out)
            }
            return
        }
        out[path.isEmpty ? "(root)" : path] = serializeLeaf(node)
    }

    private nonisolated static func serializeLeaf(_ node: Any) -> String {
        if node is NSNull { return "null" }
        if let s = node as? String {
            return quoteJSONString(s)
        }
        if let num = node as? NSNumber {
            if CFGetTypeID(num) == CFBooleanGetTypeID() {
                return num.boolValue ? "true" : "false"
            }
            return num.stringValue
        }
        if let list = node as? NSArray {
            if list.count == 0 { return "[]" }
            var parts: [String] = []
            parts.reserveCapacity(list.count)
            for i in 0..<list.count {
                parts.append(serializeLeaf(list.object(at: i)))
            }
            return "[" + parts.joined(separator: ",") + "]"
        }
        if let dict = node as? NSDictionary, dict.count == 0 {
            return "{}"
        }
        if let data = try? JSONSerialization.data(withJSONObject: node, options: [.fragmentsAllowed, .sortedKeys, .withoutEscapingSlashes]) {
            return String(decoding: data, as: UTF8.self)
        }
        return "\(node)"
    }

    private nonisolated static func quoteJSONString(_ s: String) -> String {
        var out = "\""
        out.reserveCapacity(s.count + 2)
        for ch in s {
            switch ch {
            case "\"": out.append("\\\"")
            case "\\": out.append("\\\\")
            case "\n": out.append("\\n")
            case "\r": out.append("\\r")
            case "\t": out.append("\\t")
            default:
                if let ascii = ch.asciiValue, ascii < 0x20 {
                    out.append(String(format: "\\u%04x", ascii))
                } else {
                    out.append(ch)
                }
            }
        }
        out.append("\"")
        return out
    }
}
