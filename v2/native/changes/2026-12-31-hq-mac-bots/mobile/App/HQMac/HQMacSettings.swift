// Settings for an account on the person's own Mac: what works on this device alone.

import SwiftUI

@MainActor enum HQMacSettings {
    /// What Settings search leaves out for these Bots, as the pages do.
    static let hidden: Set<String> = ["app:show-task-progress", "app:shortcut-default-bot"]

    static func rows(_ entries: [SettingsSearchEntry], for account: GatewayAccount?) -> [SettingsSearchEntry] {
        guard account?.isHQ == true else { return entries }
        return entries.filter { !hidden.contains($0.id) } + [
            SettingsSearchEntry(id: "app:hq-voice", label: hqText("Voice"), context: hqText("App preferences"),
                                keywords: ["talk", "dictate", "dictation", "live words", "read replies aloud", "read aloud", "voice memo", "microphone",
                                           "mic button", "speech", "word fixes", "language", "send on release"],
                                target: .root("config:voice"), isPage: true),
        ]
    }
}

/// Settings › Voice for these Bots: hearing and reading aloud both happen on this device, so there is nothing to choose
/// for the Mac.
struct HQMacVoicePage: View {
    let router: SettingsRouter
    @State private var readReplies = TalkController.readsRepliesAloud
    @State private var voice = PhoneVoicePreference.automatic
    @State private var liveWords = LiveWords.isOn
    @State private var readiness = LiveWords.readiness
    @State private var language = LiveWords.language ?? ""
    @State private var languages = LiveWordsEngine.choices(preferred: Locale.preferredLanguages, keyboards: LiveWords.keyboardLanguages)
    @State private var fixes = WordFixes.all.count
    @State private var micMode = MicButtonMode.chosen
    @State private var sendOnRelease = MemoController.shared.sendOnRelease

    static func make(router: SettingsRouter) -> UIViewController {
        SettingsPageController(title: hqText("Voice"), HQMacVoicePage(router: router))
    }

    var body: some View {
        List { Group {
            aloud
            words
            microphone
            Section {
                ValueRow(title: hqText("How Voice Works"), value: nil) {
                    guard let presenter = router.presenter else { return }
                    TalkIntroSheet.present(.info, name: hqText("your Bot"), from: presenter)
                }
                .accessibilityIdentifier("voice.settings.how")
            } header: { HQSectionLabel { Text(hqText("Help")) } }
        }.hqMacSettingsRowInsets() }
        .settingsList().hqMacSettingsRows()
        .contentMargins(.top, MacInset.top(otherwise: 0), for: .scrollContent)
        .task {
            let candidates = await PhoneVoiceList.load()
            voice = PhoneVoicePreference.label(PhoneVoicePreference.current(), candidates: candidates)
        }
        .task {
            let offered = await LiveWordsEngine.offeredLocales()
            let mine = LiveWordsEngine.choices(preferred: Locale.preferredLanguages, keyboards: LiveWords.keyboardLanguages)
            languages = LiveWordsEngine.allChoices(mine: mine, offered: offered)
        }
        .onReceive(NotificationCenter.default.publisher(for: PhoneVoicePreference.changed)) { _ in
            voice = PhoneVoicePreference.label(PhoneVoicePreference.current(), candidates: PhoneVoiceList.ifRead() ?? [])
        }
        .onReceive(NotificationCenter.default.publisher(for: TalkController.readRepliesAloudChanged)) { _ in readReplies = TalkController.readsRepliesAloud }
        .onReceive(NotificationCenter.default.publisher(for: LiveWords.readinessChanged)) { _ in readiness = LiveWords.readiness }
        .onReceive(NotificationCenter.default.publisher(for: WordFixes.changed)) { _ in fixes = WordFixes.all.count }
        .onReceive(NotificationCenter.default.publisher(for: MicButtonMode.didChange)) { _ in micMode = MicButtonMode.chosen }
        .accessibilityIdentifier("hq-mac.voice")
    }

    private var aloud: some View {
        Section {
            SwitchRow(title: hqText("Read Replies Aloud"), isOn: Binding(get: { readReplies }, set: { on in
                Haptics.play(.selection)
                readReplies = on
                TalkController.readsRepliesAloud = on
            }))
            .accessibilityIdentifier("voice.settings.read-replies")
            ValueRow(title: hqText("Voice"), value: voice) { router.push(PhoneVoicePage.title, PhoneVoicePage()) }
                .accessibilityIdentifier("voice.settings.phone-voice")
        } header: { HQSectionLabel { Text(hqText("Read Aloud")) } } footer: { HQSectionFooter {
            Text(HQMacWords.fill("Reads each new reply in the chat on screen. Talk always reads its replies. The voice is this %@’s own.", DeviceWord.name))
        } }
    }

    private var words: some View {
        Section {
            SwitchRow(title: hqText("Live Words"), isOn: Binding(get: { liveWords }, set: { on in
                Haptics.play(.selection)
                liveWords = on
                UserDefaults.standard.set(on, forKey: LiveWords.settingKey)
                LiveWords.prepare()
            }))
            .accessibilityIdentifier("voice.settings.live-words")
            if liveWords {
                Picker(hqText("Language"), selection: Binding(get: { language }, set: { tag in
                    Haptics.play(.selection)
                    language = tag
                    LiveWords.setLanguage(tag.isEmpty ? nil : tag)
                })) {
                    ForEach(tags, id: \.self) { Text(name(of: $0)).tag($0) }
                }
                .hqMenuPicker()
                .accessibilityIdentifier("voice.settings.words-language")
            }
            ValueRow(title: VoiceSettingsCatalog.wordFixesTitle, value: VoiceSettingsCatalog.wordFixesValue(fixes)) {
                router.push(VoiceSettingsCatalog.wordFixesTitle, WordFixesPage(router: router))
            }
            .accessibilityIdentifier("voice.settings.word-fixes")
        } header: { HQSectionLabel { Text(hqText("Live Words")) } } footer: { HQSectionFooter {
            Text(note).accessibilityIdentifier("voice.settings.live-words-note")
        } }
    }

    private var microphone: some View {
        Section {
            Picker(VoiceSettingsCatalog.micButtonTitle, selection: Binding(get: { micMode }, set: { mode in
                Haptics.play(.selection)
                micMode = mode
                MicButtonMode.chosen = mode
            })) {
                ForEach(MicButtonMode.allCases, id: \.self) { Text(VoiceSettingsCatalog.micButtonChoice($0)).tag($0) }
            }
            .hqMenuPicker()
            .accessibilityIdentifier("voice.settings.mic-button")
            SwitchRow(title: VoiceSettingsCatalog.sendOnReleaseTitle, isOn: Binding(get: { sendOnRelease }, set: { on in
                Haptics.play(.selection)
                sendOnRelease = on
                UserDefaults.standard.set(on, forKey: MemoController.sendOnReleaseKey)
            }))
            .accessibilityIdentifier("voice.settings.send-on-release")
        } header: { HQSectionLabel { Text(hqText("Microphone")) } } footer: { HQSectionFooter {
            Text(VoiceSettingsCatalog.micNote(mode: micMode, sendOnRelease: sendOnRelease))
        } }
    }

    private var note: String {
        guard liveWords else { return hqText("Talk and Dictate need Live Words. A voice memo is sent as a recording.") }
        switch readiness {
        case .unavailable: return HQMacWords.fill("This %@ can’t turn speech into words in this language.", DeviceWord.name)
        case .downloading: return hqText("The speech model is downloading. Talk and Dictate work when it is done.")
        default: return HQMacWords.fill("This %@ writes down what you say. Your voice never leaves it.", DeviceWord.name)
        }
    }

    private var tags: [String] {
        let tags = [""] + languages.map(\.id)
        return tags.contains(language) ? tags : tags + [language]
    }

    private func name(of tag: String) -> String {
        guard tag.isEmpty else { return languages.first { $0.id == tag }?.name ?? Locale.current.localizedString(forIdentifier: tag) ?? tag }
        return VoiceSettingsCatalog.wordsLanguageAutomatic(
            LiveWordsEngine.automaticName(preferred: Locale.preferredLanguages, keyboards: LiveWords.keyboardLanguages, current: .current))
    }
}
