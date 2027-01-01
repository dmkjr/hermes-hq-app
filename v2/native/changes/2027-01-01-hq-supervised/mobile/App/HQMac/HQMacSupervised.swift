// The existing approval card and device unlock own the decision on both iPhone and iPad.
extension HQMacApproval {
    var reviewNotes: String {
        var lines = notes.map(\.words)
        if supervised {
            lines.append(hqText("Use your Mac for sign-in, file selection and window changes. Stop the reply here to end control."))
        }
        return lines.joined(separator: "\n")
    }
}
