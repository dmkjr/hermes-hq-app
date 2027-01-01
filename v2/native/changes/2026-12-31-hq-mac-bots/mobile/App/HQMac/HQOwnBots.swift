// The one switch for Bots that run in HQ on the person's Mac. Off: no way to add one, and their code is refused.
// A Mac saved earlier keeps working. Assembly enables it by default unless built with HQ_OWN_BOTS=0 (`v2/scripts/workspace.py`).

nonisolated enum HQOwnBots {
    #if DEBUG || targetEnvironment(simulator)
    static let on = true
    #else
    static let on = false
    #endif
}
