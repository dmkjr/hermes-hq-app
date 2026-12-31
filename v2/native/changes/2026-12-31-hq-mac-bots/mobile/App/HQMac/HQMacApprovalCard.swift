// What a Bot on the person's Mac asks to do, above the message box. All of it can be read here, and nothing can be
// allowed before its end was on the screen.

import UIKit

/// What the card shows: a request, or what became of one the person did not want.
struct HQMacApprovalShown: Equatable {
    var approval: HQMacApproval
    var bot = ""
    var count = 1
    var busy = false
    /// Why the last answer did not count.
    var words: String?
    /// The person said no after it had been allowed somewhere else.
    var allowed: HQMacClosed?

    /// The same request stays the same card on a new connection, with what was read of it.
    var key: String { [approval.id, approval.revision ?? "", allowed == nil ? "" : "allowed"].joined(separator: "|") }
}

final class HQMacApprovalCard: UIView, UIScrollViewDelegate {
    enum Tap: Equatable { case answer(HQMacAnswer), stop, close }
    var onTap: ((HQMacApprovalShown, Tap) -> Void)?
    var onResize: (() -> Void)?

    private(set) var shown: HQMacApprovalShown?
    /// The end of the request was on the screen.
    private(set) var wasRead = false

    private let box = UIView()
    private let stack = UIStackView()
    private let head = UIStackView()
    private let icon = UIImageView()
    private let asker = UILabel()
    private let expiry = UILabel()
    private let scroll = UIScrollView()
    private let content = UIStackView()
    private let title = UILabel()
    private let reason = UILabel()
    private let paper = UIView()
    private let command = UILabel()
    private let folder = UILabel()
    private let notes = UILabel()
    private let hint = UILabel()
    private let words = UILabel()
    private let buttons = UIStackView()
    private var made: [(tap: Tap, button: UIButton)] = []
    private var scrollHeight: NSLayoutConstraint!
    private var ticker: Timer?
    private var settling: Task<Void, Never>?
    private var themeWatch: NSObjectProtocol?
    private var presentation = UUID().uuidString
    private var lastHeight: CGFloat = 0
    private var buttonsWidth: CGFloat = 0

    override init(frame: CGRect) {
        super.init(frame: frame)
        accessibilityIdentifier = "chat.mac-approval"
        for view in [box, stack, content, command] { view.translatesAutoresizingMaskIntoConstraints = false }
        box.layer.cornerCurve = .continuous
        box.clipsToBounds = true
        addSubview(box)
        stack.axis = .vertical
        stack.spacing = dp(10)
        stack.isLayoutMarginsRelativeArrangement = true
        stack.directionalLayoutMargins = NSDirectionalEdgeInsets(top: dp(12), leading: dp(12), bottom: dp(12), trailing: dp(12))
        box.addSubview(stack)

        icon.contentMode = .center
        icon.isAccessibilityElement = false
        icon.setContentHuggingPriority(.required, for: .horizontal)
        icon.setContentCompressionResistancePriority(.required, for: .horizontal)
        asker.numberOfLines = 2
        asker.accessibilityTraits = .header
        asker.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        expiry.textAlignment = .right
        expiry.setContentHuggingPriority(.required, for: .horizontal)
        expiry.setContentCompressionResistancePriority(.required, for: .horizontal)
        head.spacing = dp(8)
        head.alignment = .center
        for part in [icon, asker, expiry] as [UIView] { head.addArrangedSubview(part) }
        stack.addArrangedSubview(head)

        scroll.delegate = self
        scroll.alwaysBounceVertical = false
        scroll.accessibilityIdentifier = "chat.mac-approval.text"
        content.axis = .vertical
        content.spacing = dp(8)
        paper.layer.cornerCurve = .continuous
        paper.addSubview(command)
        // Every word counts here, so nothing is ever cut.
        for label in [title, reason, command, folder, notes, hint, words] { label.numberOfLines = 0 }
        command.lineBreakMode = .byCharWrapping
        command.accessibilityIdentifier = "chat.mac-approval.command"
        for part in [title, reason, paper, folder, notes] as [UIView] { content.addArrangedSubview(part) }
        scroll.addSubview(content)
        stack.addArrangedSubview(scroll)
        stack.addArrangedSubview(hint)
        words.accessibilityIdentifier = "chat.mac-approval.words"
        stack.addArrangedSubview(words)
        buttons.spacing = dp(8)
        buttons.distribution = .fillEqually
        stack.addArrangedSubview(buttons)

        scrollHeight = scroll.heightAnchor.constraint(equalToConstant: 0)
        let top = stack.topAnchor.constraint(equalTo: box.topAnchor), bottom = stack.bottomAnchor.constraint(equalTo: box.bottomAnchor)
        for edge in [top, bottom, scrollHeight!] { edge.priority = .init(999) }   // folded to nothing by the screen when it goes
        let page = scroll.contentLayoutGuide
        NSLayoutConstraint.activate([
            box.topAnchor.constraint(equalTo: topAnchor), box.bottomAnchor.constraint(equalTo: bottomAnchor),
            box.leadingAnchor.constraint(equalTo: leadingAnchor), box.trailingAnchor.constraint(equalTo: trailingAnchor),
            top, bottom, scrollHeight,
            stack.leadingAnchor.constraint(equalTo: box.leadingAnchor), stack.trailingAnchor.constraint(equalTo: box.trailingAnchor),
            content.topAnchor.constraint(equalTo: page.topAnchor), content.bottomAnchor.constraint(equalTo: page.bottomAnchor),
            content.leadingAnchor.constraint(equalTo: page.leadingAnchor), content.trailingAnchor.constraint(equalTo: page.trailingAnchor),
            content.widthAnchor.constraint(equalTo: scroll.frameLayoutGuide.widthAnchor),
            command.topAnchor.constraint(equalTo: paper.topAnchor, constant: dp(8)),
            command.bottomAnchor.constraint(equalTo: paper.bottomAnchor, constant: -dp(8)),
            command.leadingAnchor.constraint(equalTo: paper.leadingAnchor, constant: dp(10)),
            command.trailingAnchor.constraint(equalTo: paper.trailingAnchor, constant: -dp(10)),
            icon.widthAnchor.constraint(equalToConstant: dp(18)),
        ])
        registerForTraitChanges([UITraitUserInterfaceStyle.self, ThemeGenerationTrait.self]) { (card: HQMacApprovalCard, _) in card.applyLook() }
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (card: HQMacApprovalCard, _) in card.redraw() }
        themeWatch = NotificationCenter.default.addObserver(forName: Theme.didChange, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.redraw() }
        }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    isolated deinit {
        ticker?.invalidate()
        settling?.cancel()
        if let themeWatch { NotificationCenter.default.removeObserver(themeWatch) }
    }

    // MARK: State

    @discardableResult
    func update(_ next: HQMacApprovalShown?) -> Bool {
        guard next != shown else { return false }
        if next?.key != shown?.key {
            wasRead = false
            presentation = UUID().uuidString
            scroll.contentOffset = .zero
        }
        shown = next
        rebuild()
        syncTicker()
        setNeedsLayout()
        return true
    }

    private var spent: Bool { shown.map { $0.allowed == nil && !$0.approval.isOpen() } ?? true }

    private func redraw() {
        rebuild()
        setNeedsLayout()
        onResize?()
    }

    private func rebuild() {
        applyLook()
        guard let shown else { return }
        let a = shown.approval, category = traitCollection.preferredContentSizeCategory, over = shown.allowed
        icon.image = UIImage(systemName: over == nil ? "checkmark.shield" : "exclamationmark.triangle",
                             withConfiguration: UIImage.SymbolConfiguration(pointSize: MacIdiom.half(15), weight: .medium))
        icon.tintColor = ChatPalette.tint
        asker.font = HQFont.face(ofSize: HQFont.preferred(.subheadline).pointSize, weight: .semibold)
        asker.textColor = ChatPalette.label
        let name = shown.bot.isEmpty ? hqText("Your Bot") : shown.bot
        asker.text = over?.words ?? (shown.count > 1 ? String(format: hqText("%@ asks first (1 of %@)"), name, String(shown.count))
                                                     : String(format: hqText("%@ asks first"), name))
        expiry.font = PromptFonts.tabular(.footnote, category, cap: 24)
        expiry.textColor = ChatPalette.label2
        expiry.isHidden = over != nil

        set(title, over == nil ? hqText(a.title) : hqText("Your answer came after that. Stop the reply if you do not want it to go on."),
            HQFont.preferred(.subheadline), ChatPalette.label)
        // The Mac repeats the title or the description as the command when the request has none of its own. Only a whole
        // repeat is left out: a short command can be a part of any sentence.
        let repeated = over == nil && (a.command == a.title || a.command == a.reason)
        let line = repeated ? "" : a.command
        // Shown with their marks: what a Bot wrote never looks like HQ's own words. When it is all there is, it is no aside.
        let whole = repeated && a.command == a.reason
        set(reason, over == nil ? a.reason : "", HQFont.preferred(whole ? .subheadline : .footnote), whole ? ChatPalette.label : ChatPalette.label2)
        set(command, line, PromptFonts.mono(category), ChatPalette.label)
        paper.isHidden = line.isEmpty
        set(folder, over == nil && !a.folder.isEmpty ? String(format: hqText("In %@"), a.folder) : "", HQFont.preferred(.footnote), ChatPalette.label2)
        set(notes, over == nil ? a.notes.map(\.words).joined(separator: "\n") : "", HQFont.preferred(.footnote), ChatPalette.label2)
        set(hint, hqText("Read to the end to answer."), HQFont.preferred(.footnote), ChatPalette.label2)
        let unanswerable = over == nil && a.revision == nil ? hqText("This request cannot be answered here. Use your Mac.") : nil
        set(words, shown.words ?? unanswerable ?? "", HQFont.preferred(.footnote), ChatPalette.label)
        makeButtons(shown, category)
        refresh()
    }

    private func set(_ label: UILabel, _ text: String, _ font: UIFont, _ color: UIColor) {
        label.font = font
        label.textColor = color
        label.text = text
        label.isHidden = text.isEmpty
    }

    // MARK: Buttons

    private func makeButtons(_ shown: HQMacApprovalShown, _ category: UIContentSizeCategory) {
        let taps: [Tap] = shown.allowed != nil ? [.close, .stop]
            : [.answer(.deny)] + [.chat, .once].filter(shown.approval.choices.contains).map(Tap.answer)
        if made.map(\.tap) != taps {
            made.forEach { $0.button.removeFromSuperview() }
            made = taps.map { tap in
                let button = UIButton(type: .system).hqPad()
                button.accessibilityIdentifier = "chat.mac-approval.\(Self.id(tap))"
                button.addAction(UIAction { [weak self] _ in self?.tapped(tap) }, for: .primaryActionTriggered)
                #if targetEnvironment(macCatalyst)
                PointerEffects.button(button)
                #endif
                return (tap, button)
            }
        }
        let font = PromptFonts.button(category)
        let widths = taps.map { (Self.words($0) as NSString).size(withAttributes: [.font: font]).width + dp(24) }
        let room = bounds.width - dp(24) - buttons.spacing * CGFloat(taps.count - 1)
        // One row leaves the request its room above the keyboard, so the buttons share it by the length of their words.
        let stacked = category.isAccessibilityCategory || (bounds.width > 0 && widths.reduce(0, +) > room)
        buttons.axis = stacked ? .vertical : .horizontal
        buttons.distribution = stacked || (widths.max() ?? 0) * CGFloat(taps.count) <= room ? .fillEqually : .fillProportionally
        buttonsWidth = bounds.width
        let height = max(DeviceWord.isMac ? dp(30) : 44, ceil(font.lineHeight) + MacIdiom.pt(12))
        for (tap, button) in stacked ? made.reversed() : made {
            button.removeFromSuperview()
            button.configuration = config(tap, font: font)
            button.constraints.filter { $0.firstAttribute == .height && $0.secondItem == nil }.forEach { $0.isActive = false }
            button.heightAnchor.constraint(greaterThanOrEqualToConstant: height).isActive = true
            // No taller than its words need: with the keyboard down the buttons would take all the free room.
            let snug = button.heightAnchor.constraint(equalToConstant: height)
            snug.priority = .init(740)
            snug.isActive = true
            buttons.addArrangedSubview(button)
        }
    }

    private static func id(_ tap: Tap) -> String {
        switch tap {
        case .answer(let answer): answer.rawValue
        case .stop: "stop"
        case .close: "close"
        }
    }

    static func words(_ tap: Tap) -> String {
        switch tap {
        case .answer(.once): hqText("Allow")
        case .answer(.chat): hqText("Allow in This Chat")
        case .answer(.deny): hqText("Don’t Allow")
        case .stop: hqText("Stop")
        case .close: hqText("OK")
        }
    }

    private func config(_ tap: Tap, font: UIFont) -> UIButton.Configuration {
        var c = UIButton.Configuration.filled()
        let main = tap == .answer(.once) || tap == .stop
        c.baseBackgroundColor = main ? ChatPalette.tintFill : ChatPalette.fill2
        c.baseForegroundColor = main ? ChatPalette.onTintFill : ChatPalette.label
        if Theme.isDesktop {
            c.cornerStyle = .fixed
            c.background.cornerRadius = OCLook.radius(.control)
        } else {
            c.cornerStyle = .capsule
        }
        c.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: dp(6), bottom: 0, trailing: dp(6))
        c.title = Self.words(tap)
        c.titleLineBreakMode = .byWordWrapping
        c.titleAlignment = .center
        c.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attrs in
            var a = attrs
            a.font = font
            return a
        }
        return c
    }

    /// A tap that was meant for something else, just before the card came or moved, answers nothing.
    private var guardKey: String { presentation + ":" + (shown?.key ?? "") }

    func canTap(_ tap: Tap) -> Bool {
        guard let shown, !shown.busy, ApprovalTapGuard.ready(guardKey) else { return false }
        guard case .answer(let answer) = tap else { return shown.allowed != nil }
        return shown.allowed == nil && wasRead && !spent && shown.approval.offers(answer)
    }

    private func tapped(_ tap: Tap) {
        guard let shown, canTap(tap) else { return refresh() }
        onTap?(shown, tap)
    }

    private func refresh() {
        guard let shown else { return }
        for (tap, button) in made { button.isEnabled = canTap(tap) }
        hint.isHidden = wasRead || spent || shown.allowed != nil || shown.approval.revision == nil
        let left = shown.approval.expires.map { Int(($0 / 1000 - Date().timeIntervalSince1970).rounded(.up)) }
        expiry.text = left.map { $0 > 0 ? String(format: "%d:%02d", $0 / 60, $0 % 60) : hqText("Expired") }
        expiry.accessibilityLabel = left.map { $0 > 0 ? String(format: hqText("Expires in %@"), String(format: "%d:%02d", $0 / 60, $0 % 60)) : hqText("Expired") }
        head.alpha = shown.busy ? 0.6 : 1
    }

    // MARK: Reading

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let shown, bounds.width > 0, let window else { return }
        if bounds.width != buttonsWidth {
            makeButtons(shown, traitCollection.preferredContentSizeCategory)
            refresh()
        }
        let width = bounds.width - dp(24)
        let whole = content.systemLayoutSizeFitting(CGSize(width: width, height: 0), withHorizontalFittingPriority: .required,
                                                    verticalFittingPriority: .fittingSizeLevel).height
        // As tall as it needs, up to what is free above the message box: the bottom of the card stays where it is.
        let rest = [head, hint, words, buttons].filter { !$0.isHidden }.map {
            $0.systemLayoutSizeFitting(CGSize(width: width, height: 0), withHorizontalFittingPriority: .required,
                                       verticalFittingPriority: .fittingSizeLevel).height + stack.spacing
        }.reduce(dp(24), +)
        let free = convert(bounds, to: window).maxY - window.safeAreaInsets.top - dp(56) - rest
        let height = ceil(min(whole, max(dp(72), free)))
        if abs(scrollHeight.constant - height) > 0.5 {
            scrollHeight.constant = height
            super.layoutSubviews()
        }
        noteRead()
        settle()
        if abs(lastHeight - height) > 0.5 {
            lastHeight = height
            DispatchQueue.main.async { [weak self] in self?.onResize?() }
        }
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) { noteRead() }

    private func noteRead() {
        guard !wasRead, shown != nil, scroll.bounds.height > 1, scroll.contentSize.height > 0,
              scroll.contentOffset.y + scroll.bounds.height >= scroll.contentSize.height - 2 else { return }
        wasRead = true
        refresh()
        setNeedsLayout()
    }

    private func settle() {
        var moved = false
        for (tap, button) in made {
            moved = ApprovalTapGuard.observe(guardKey + Self.id(tap), rect: button.convert(button.bounds, to: nil)) || moved
        }
        if moved { ApprovalTapGuard.moved(guardKey) }
        ApprovalTapGuard.shown(guardKey)
        refresh()
        guard !ApprovalTapGuard.ready(guardKey) else { return }
        settling?.cancel()
        settling = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(620))
            guard !Task.isCancelled else { return }
            self?.refresh()
        }
    }

    // MARK: Look

    private func applyLook() {
        let look = Theme.isDesktop
        box.backgroundColor = UIColor { @Sendable traits in
            (look || traits.userInterfaceStyle == .dark ? ThemedColor.make(\.groupedCard) : ChatPalette.grouped).resolvedColor(with: traits)
        }
        box.layer.cornerRadius = look ? OCLook.radius(.card) : dp(DeviceWord.isMac ? 16 : 20)
        box.layer.borderWidth = look ? 1 : 0
        box.layer.borderColor = look ? ChatPalette.tint.withAlphaComponent(0.4).resolvedColor(with: traitCollection).cgColor : nil
        paper.backgroundColor = ChatPalette.page
        paper.layer.cornerRadius = look ? OCLook.radius(.small) : dp(10)
        let line = ChatPalette.separator.resolvedColor(with: traitCollection)
        paper.layer.borderColor = line.cgColor
        paper.layer.borderWidth = line.cgColor.alpha > 0 ? HQShape.pixel(traitCollection.displayScale) : 0
    }

    // MARK: Time left

    override func didMoveToWindow() {
        super.didMoveToWindow()
        presentation = UUID().uuidString
        syncTicker()
    }

    private func syncTicker() {
        let needed = window != nil && shown?.allowed == nil && shown != nil
        if needed, ticker == nil {
            let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.refresh() } }
            RunLoop.main.add(timer, forMode: .common)
            ticker = timer
        } else if !needed {
            ticker?.invalidate()
            ticker = nil
        }
    }
}
