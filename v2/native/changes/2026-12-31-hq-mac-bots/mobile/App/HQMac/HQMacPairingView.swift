// "Use Bots from my Mac": scan or paste the code, compare the number, done.

import PhotosUI
import SwiftUI

struct HQMacPairingView: View {
    @Bindable var model: HQMacPairing
    @Environment(\.openURL) private var openURL
    @State private var problem: String?
    @State private var scanning = false
    @State private var cameraOff = false
    @State private var photo: PhotosPickerItem?

    var body: some View {
        ScrollView {
            VStack(spacing: dp(24)) {
                switch model.phase {
                case .start: start
                case .replace: replace
                case .waiting(let number): waiting(number)
                case .failed(let words): failed(words)
                case .done: ProgressView().controlSize(.large).padding(.top, dp(80))
                }
            }
            .frame(maxWidth: dp(440))
            .padding(.horizontal, dp(24))
            .padding(.vertical, dp(24))
            .frame(maxWidth: .infinity)
        }
        .scrollBounceBehavior(.basedOnSize)
        .background(Color.hqPage.ignoresSafeArea())
        .animation(HQMotion.swiftUI(.snappy), value: model.phase)
        .onChange(of: photo) { _, item in
            guard let item else { return }
            photo = nil
            Task {
                let data = try? await item.loadTransferable(type: Data.self)
                read(await Task.detached { data.map(HQMacCode.read(image:)) ?? .failure(.notHQ) }.value)
            }
        }
    }

    // MARK: Start

    @ViewBuilder private var start: some View {
        heading(symbol: "desktopcomputer", "Use Bots from my Mac", "On your Mac, open HQ, then Settings, then Phones, and choose Add a Phone.")
        if scanning {
            #if !targetEnvironment(macCatalyst)
            HQMacScanner { text in
                if HQMacCode.isHQ(text), read(HQMacCode.read(text) ?? .failure(.notHQ)) { return true }
                if !HQMacCode.isHQ(text) { say(HQMacWords.notHQ) }
                return false
            }
            .frame(height: dp(320))
            .clipShape(RoundedRectangle(cornerRadius: HQShape.radius(20, .card), style: .continuous))
            .accessibilityLabel("Camera")
            .accessibilityHint("Point it at the code on your Mac.")
            #endif
        }
        if let problem { note(problem) }
        if cameraOff {
            note(hqText("Allow the camera in Settings, or paste the code."))
            wide("Open Settings", "gear", id: "hq-mac.settings", action: openSettings)
        }
        VStack(spacing: dp(12)) {
            if !scanning {
                Button { scan() } label: { wideLabel("Scan the Code", "qrcode.viewfinder") }
                    .hqGlassProminentButtonStyle()
                    .tint(Color.hqTint)
                    .controlSize(.large)
                    .accessibilityIdentifier("hq-mac.scan")
            }
            let picture = wideLabel("Choose a Picture of the Code", "photo.on.rectangle")
            PhotosPicker(selection: $photo, matching: .images) { picture }
                .hqGlassButtonStyle()
                .controlSize(.large)
                .accessibilityIdentifier("hq-mac.photo")
            // The system's own Paste, so nothing asks for permission.
            PasteButton(payloadType: String.self) { strings in
                Task { @MainActor in read(HQMacCode.read(strings.first ?? "") ?? .failure(.notHQ)) }
            }
            .buttonBorderShape(.capsule)
            .controlSize(.large)
            .tint(Color.hqTint)
            .accessibilityIdentifier("hq-mac.paste")
        }
    }

    private func scan() {
        problem = nil
        #if !targetEnvironment(macCatalyst)
        Task {
            switch await HQMacCamera.ask() {
            case .ready: scanning = true
            case .denied: cameraOff = true
            case .missing: say(hqText("The camera can’t scan here. Paste the code instead."))
            }
        }
        #endif
    }

    @discardableResult private func read(_ result: Result<HQMacCode, HQMacCode.Problem>) -> Bool {
        if let words = model.use(result) { say(words); return false }
        problem = nil
        scanning = false
        Haptics.play(.success)
        return true
    }

    private func say(_ words: String) {
        problem = words
        Haptics.play(.error)
        HQAnnounce.say(words, priority: .high, coalesce: true)
    }

    // MARK: After the code

    @ViewBuilder private var replace: some View {
        heading(symbol: "desktopcomputer", "Replace the connection to this Mac?", HQMacWords.fill("%@ is already in HQ. Your chats stay.", model.macName))
        VStack(spacing: dp(12)) {
            Button { model.pair() } label: { wideLabel("Replace", nil) }
                .hqGlassProminentButtonStyle()
                .tint(Color.hqTint)
                .controlSize(.large)
                .accessibilityIdentifier("hq-mac.replace")
            wide("Not Now", nil, id: "hq-mac.keep") { model.again() }
        }
    }

    @ViewBuilder private func waiting(_ number: String?) -> some View {
        if let number {
            heading(symbol: nil, "Does your Mac show this number?", "If it does, choose Allow on your Mac.")
            Text(verbatim: "\(number.prefix(3)) \(number.suffix(3))")
                .font(Font.hqSystem(size: 60, weight: .semibold).monospacedDigit())
                .foregroundStyle(Color.hqLabel)
                .lineLimit(1)
                .minimumScaleFactor(0.5)
                .accessibilityLabel(number.map(String.init).joined(separator: " "))
                .accessibilityIdentifier("hq-mac.number")
        } else {
            heading(symbol: "desktopcomputer", nil, nil)
        }
        HStack(spacing: dp(10)) {
            ProgressView()
            Text(HQMacWords.fill("Waiting for %@", model.macName)).font(Font.hq(.body)).foregroundStyle(Color.hqLabel2)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("hq-mac.waiting")
        if let trouble = model.trouble { note(trouble) }
        if model.needsSettings { wide("Open Settings", "gear", id: "hq-mac.settings", action: openSettings) }
    }

    @ViewBuilder private func failed(_ words: String) -> some View {
        heading(symbol: "exclamationmark.triangle", nil, words)
        Button { problem = nil; model.again() } label: { wideLabel("Use a New Code", nil) }
            .hqGlassProminentButtonStyle()
            .tint(Color.hqTint)
            .controlSize(.large)
            .accessibilityIdentifier("hq-mac.again")
    }

    // MARK: Parts

    private func openSettings() {
        if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
    }

    @ViewBuilder private func heading(symbol: String?, _ title: String?, _ text: String?) -> some View {
        VStack(spacing: dp(10)) {
            if let symbol {
                Image(systemName: symbol)
                    .font(Font.hqSystem(size: 48, weight: .medium))
                    .foregroundStyle(Color.hqTintText)
                    .padding(.bottom, dp(6))
                    .accessibilityHidden(true)
            }
            if let title {
                Text(hqText(title)).font(Font.hq(.title2, weight: .hqBold)).foregroundStyle(Color.hqLabel).accessibilityAddTraits(.isHeader)
            }
            if let text { Text(hqText(text)).font(Font.hq(.body)).foregroundStyle(Color.hqLabel2) }
        }
        .multilineTextAlignment(.center)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.top, dp(16))
    }

    private func note(_ words: String) -> some View {
        Text(words)
            .font(Font.hq(.subheadline))
            .foregroundStyle(Color.hqLabel2)
            .multilineTextAlignment(.center)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityIdentifier("hq-mac.note")
    }

    private func wideLabel(_ title: String, _ symbol: String?) -> some View {
        HStack(spacing: dp(8)) {
            if let symbol { Image(systemName: symbol).accessibilityHidden(true) }
            Text(hqText(title))
        }
        .font(Font.hq(.headline))
        .frame(maxWidth: .infinity)
    }

    private func wide(_ title: String, _ symbol: String?, id: String, action: @escaping () -> Void) -> some View {
        Button(action: action) { wideLabel(title, symbol) }
            .hqGlassButtonStyle()
            .controlSize(.large)
            .accessibilityIdentifier(id)
    }
}
