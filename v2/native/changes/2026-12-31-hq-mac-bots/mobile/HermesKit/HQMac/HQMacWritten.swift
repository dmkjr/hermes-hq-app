// A file a Bot on the person's own Mac wrote: what it wrote, and whether the file was new.

import Foundation

nonisolated extension HQMac {
    /// The Mac's own words for a file that was not there before ("Created plan.md (1 KB)."). Other computers never say them.
    static func made(_ call: ToolCall) -> Bool {
        guard call.name == "write_file", call.state == .done, let said = call.summary else { return false }
        return said.hasPrefix("Created ") && said.hasSuffix(").")
    }

    /// The text a step wrote into a file.
    static func written(_ call: ToolCall, input: String?) -> String? {
        guard call.name == "write_file" || call.name == "Write" else { return nil }
        for source in [input, call.argsText] {
            if let source, let text = ToolArgs.parse(source)["content"]?.nonEmptyString { return text }
        }
        return nil
    }
}
