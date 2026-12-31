// Above the message box of a Bot with full access while this device may not use such Bots: why, and the way to allow it.

import UIKit

final class HQMacFullCard: UIView {
    var onAllow: (() -> Void)?
    private let words = UILabel()
    private let button = UIButton(type: .system)
    private let row = UIStackView()

    static var text: String { HQMacWords.fill("This %@ may not use Bots with full access.", DeviceWord.name) }

    init() {
        super.init(frame: .zero)
        accessibilityIdentifier = "chat.mac-full"
        layer.cornerCurve = .continuous
        words.numberOfLines = 0
        words.adjustsFontForContentSizeCategory = true
        words.accessibilityIdentifier = "chat.mac-full.words"
        button.accessibilityIdentifier = "chat.mac-full.allow"
        button.addAction(UIAction { [weak self] _ in self?.onAllow?() }, for: .primaryActionTriggered)
        button.setContentHuggingPriority(.required, for: .horizontal)
        button.setContentCompressionResistancePriority(.required, for: .horizontal)
        row.addArrangedSubview(words)
        row.addArrangedSubview(button)
        row.translatesAutoresizingMaskIntoConstraints = false
        addSubview(row)
        let top = row.topAnchor.constraint(equalTo: topAnchor, constant: dp(10))
        let bottom = row.bottomAnchor.constraint(equalTo: bottomAnchor, constant: -dp(10))
        for edge in [top, bottom] { edge.priority = .init(999) }   // folded to nothing by the screen when it goes
        NSLayoutConstraint.activate([top, bottom,
                                     row.leadingAnchor.constraint(equalTo: leadingAnchor, constant: dp(14)),
                                     row.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -dp(10)),
                                     button.heightAnchor.constraint(greaterThanOrEqualToConstant: DeviceWord.isMac ? dp(30) : 44)])
        registerForTraitChanges([UITraitUserInterfaceStyle.self, ThemeGenerationTrait.self,
                                 UITraitPreferredContentSizeCategory.self]) { (card: HQMacFullCard, _) in card.applyLook() }
        applyLook()
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    private func applyLook() {
        let look = Theme.isDesktop, large = traitCollection.preferredContentSizeCategory.isAccessibilityCategory
        row.axis = large ? .vertical : .horizontal
        row.alignment = large ? .leading : .center
        row.spacing = dp(large ? 6 : 10)
        backgroundColor = UIColor { @Sendable traits in
            (look || traits.userInterfaceStyle == .dark ? ThemedColor.make(\.groupedCard) : ChatPalette.grouped).resolvedColor(with: traits)
        }
        layer.cornerRadius = look ? OCLook.radius(.card) : dp(DeviceWord.isMac ? 16 : 20)
        words.text = Self.text
        words.font = HQFont.preferred(.subheadline)
        words.textColor = ChatPalette.label
        var c = UIButton.Configuration.filled()
        c.baseBackgroundColor = ChatPalette.tintFill
        c.baseForegroundColor = ChatPalette.onTintFill
        c.cornerStyle = look ? .fixed : .capsule
        if look { c.background.cornerRadius = OCLook.radius(.control) }
        c.contentInsets = NSDirectionalEdgeInsets(top: 0, leading: dp(14), bottom: 0, trailing: dp(14))
        c.title = hqText("Allow…")
        let font = PromptFonts.button(traitCollection.preferredContentSizeCategory)
        c.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attrs in
            var a = attrs
            a.font = font
            return a
        }
        button.configuration = c
    }
}
