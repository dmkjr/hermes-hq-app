// Off-main JSON syntax colorizer and lazy Transferable log export for OpenClaw Debug & Logs (I-16 / OC-1).

import Foundation
import SwiftUI
import UniformTypeIdentifiers

/// Lazy Transferable log file export: avoids joining 2,000 log lines synchronously inside `OpenClawLogStreamView.body`.
nonisolated struct OpenClawLazyLogExport: Transferable, Sendable {
    var filename: String = "openclaw-gateway-logs.txt"
    var buildText: @Sendable () async -> String

    static var transferRepresentation: some TransferRepresentation {
        DataRepresentation(exportedContentType: .plainText) { item in
            let text = await item.buildText()
            return Data(text.utf8)
        }
    }
}

enum OpenClawDebugJSONColorizer {
    nonisolated struct Palette: Sendable {
        var key: Color
        var punct: Color
        var literal: Color
        var number: Color
        var text: Color
    }

    @MainActor
    static var defaultPalette: Palette {
        Palette(
            key: Color.hqGreen,
            punct: Color.hqLabel2,
            literal: OCColor.accentText,
            number: Color(uiColor: SyntaxPalette.constant),
            text: Color.hqLabel
        )
    }

    nonisolated static func lineCount(of text: String) -> Int {
        guard !text.isEmpty else { return 0 }
        var count = 1
        for b in text.utf8 where b == 0x0A { count += 1 }
        return count
    }

    /// Syntax-colors up to `maxLines` of pretty-printed JSON off `@MainActor`.
    @concurrent
    static func colorize(_ text: String, maxLines: Int, palette: Palette) async -> AttributedString {
        guard !text.isEmpty else { return AttributedString() }
        let lines = text.split(separator: "\n", maxSplits: maxLines, omittingEmptySubsequences: false).prefix(maxLines)
        var out = AttributedString()
        var first = true

        for line in lines {
            if !first { out.append(AttributedString("\n")) }
            first = false
            var value = line
            let start = line.firstIndex(where: { $0 != " " }) ?? line.endIndex
            if start < line.endIndex, line[start] == "\"", let colon = line.range(of: "\": ") {
                var keyPiece = AttributedString(String(line[..<colon.lowerBound]) + "\"")
                keyPiece.swiftUI.foregroundColor = palette.key
                out.append(keyPiece)
                var sepPiece = AttributedString(": ")
                sepPiece.swiftUI.foregroundColor = palette.punct
                out.append(sepPiece)
                value = line[colon.upperBound...]
            }
            let token = value.trimmingCharacters(in: CharacterSet(charactersIn: " ,"))
            let ink: Color
            if token == "true" || token == "false" || token == "null" {
                ink = palette.literal
            } else if Double(token) != nil {
                ink = palette.number
            } else {
                ink = palette.text
            }
            var valPiece = AttributedString(String(value))
            valPiece.swiftUI.foregroundColor = ink
            out.append(valPiece)
        }
        return out
    }
}
