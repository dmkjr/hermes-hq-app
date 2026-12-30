import UIKit

/// The workbook's tabs, as a strip of capsules at the bottom of the page.
final class SheetTabs: UIView {
    var picked: ((Int) -> Void)?
    private let back = UIVisualEffectView(effect: UIGlassEffect(style: .regular))
    private let scroll = UIScrollView()
    private let row = UIStackView()
    private var buttons: [UIButton] = []
    private var selected = 0

    init() {
        super.init(frame: .zero)
        accessibilityIdentifier = "sheet.tabs"
        back.translatesAutoresizingMaskIntoConstraints = false
        back.cornerConfiguration = .capsule()
        back.clipsToBounds = true
        addSubview(back)
        scroll.showsHorizontalScrollIndicator = false
        scroll.translatesAutoresizingMaskIntoConstraints = false
        back.contentView.addSubview(scroll)
        row.spacing = 2
        row.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(row)
        let hug = back.widthAnchor.constraint(equalTo: row.widthAnchor, constant: 8)
        hug.priority = .fittingSizeLevel   // a long strip scrolls: never squeeze its names
        NSLayoutConstraint.activate([
            back.topAnchor.constraint(equalTo: topAnchor),
            back.bottomAnchor.constraint(equalTo: bottomAnchor),
            back.centerXAnchor.constraint(equalTo: centerXAnchor),
            back.widthAnchor.constraint(lessThanOrEqualTo: widthAnchor),
            hug,
            scroll.topAnchor.constraint(equalTo: back.topAnchor),
            scroll.bottomAnchor.constraint(equalTo: back.bottomAnchor),
            scroll.leadingAnchor.constraint(equalTo: back.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: back.trailingAnchor),
            row.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 4),
            row.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -4),
            row.leadingAnchor.constraint(equalTo: scroll.contentLayoutGuide.leadingAnchor, constant: 4),
            row.trailingAnchor.constraint(equalTo: scroll.contentLayoutGuide.trailingAnchor, constant: -4),
            row.heightAnchor.constraint(equalTo: scroll.frameLayoutGuide.heightAnchor, constant: -8),
        ])
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func show(_ names: [String], selected: Int) {
        buttons.forEach { $0.removeFromSuperview() }
        buttons = names.enumerated().map { index, name in
            let button = UIButton(configuration: .plain(), primaryAction: UIAction { [weak self] _ in
                guard let self, self.selected != index else { return }
                Haptics.play(.selection)
                self.picked?(index)
            })
            button.titleLabel?.numberOfLines = 1
            button.accessibilityIdentifier = "sheet.tab.\(index)"
            button.accessibilityLabel = name
            button.heightAnchor.constraint(greaterThanOrEqualToConstant: 36).isActive = true
            button.configurationUpdateHandler = { [weak self] button in
                let isOn = self?.selected == index
                var look = UIButton.Configuration.plain()
                look.cornerStyle = .capsule
                look.contentInsets = NSDirectionalEdgeInsets(top: 8, leading: 14, bottom: 8, trailing: 14)
                look.background.backgroundColor = isOn ? ChatPalette.tintFill : .clear
                look.baseForegroundColor = isOn ? ChatPalette.onTintFill : ChatPalette.label
                look.titleLineBreakMode = .byTruncatingTail
                look.attributedTitle = AttributedString(name, attributes: AttributeContainer([
                    .font: HQFont.scaled(14, weight: isOn ? .semibold : .medium, like: .footnote),
                ]))
                button.configuration = look
                button.accessibilityTraits = isOn ? [.button, .selected] : .button
            }
            button.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)
            button.widthAnchor.constraint(lessThanOrEqualToConstant: 240).isActive = true
            row.addArrangedSubview(button)
            return button
        }
        select(selected)
    }

    func select(_ index: Int) {
        selected = index
        buttons.forEach { $0.setNeedsUpdateConfiguration() }
        setNeedsLayout()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard buttons.indices.contains(selected) else { return }
        back.layoutIfNeeded()
        let frame = buttons[selected].convert(buttons[selected].bounds, to: scroll).insetBy(dx: -36, dy: 0)
        scroll.scrollRectToVisible(frame, animated: window != nil && !HQAccessibility.current.reduceMotion)
    }
}

/// All of the picked cell: what it is, what it says, and the formula behind it.
final class SheetCellCard: UIView {
    var close: (() -> Void)?
    var showRow: (() -> Void)?
    private let back = UIVisualEffectView(effect: UIGlassEffect(style: .regular))
    private let name = UILabel(), value = UITextView(), formula = UILabel()
    private var valueHeight: NSLayoutConstraint!
    private var rowButton: UIButton!

    init() {
        super.init(frame: .zero)
        accessibilityIdentifier = "sheet.card"
        back.translatesAutoresizingMaskIntoConstraints = false
        back.cornerConfiguration = .corners(radius: .fixed(22))
        addSubview(back)

        name.font = HQFont.preferred(.footnote)
        name.textColor = ChatPalette.label2
        name.adjustsFontForContentSizeCategory = true
        name.numberOfLines = 2
        name.accessibilityIdentifier = "sheet.card.name"
        value.font = HQFont.scaled(19, weight: .semibold, like: .body)
        value.textColor = ChatPalette.label
        value.backgroundColor = .clear
        value.isEditable = false
        value.textContainerInset = .zero
        value.textContainer.lineFragmentPadding = 0
        value.accessibilityIdentifier = "sheet.card.value"
        formula.font = UIFontMetrics(forTextStyle: .footnote).scaledFont(for: .monospacedSystemFont(ofSize: 13, weight: .regular))
        formula.textColor = ChatPalette.label2
        formula.adjustsFontForContentSizeCategory = true
        formula.numberOfLines = 2
        formula.accessibilityIdentifier = "sheet.card.formula"

        func button(_ symbol: String, _ label: String, _ id: String, _ run: @escaping () -> Void) -> UIButton {
            var look = UIButton.Configuration.plain()
            look.image = UIImage(systemName: symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: 15, weight: .medium))
            look.baseForegroundColor = ChatPalette.label2
            look.contentInsets = .zero
            let button = UIButton(configuration: look, primaryAction: UIAction { _ in run() })
            button.accessibilityLabel = hqText(label)
            button.accessibilityIdentifier = id
            button.widthAnchor.constraint(equalToConstant: 40).isActive = true
            button.heightAnchor.constraint(equalToConstant: 40).isActive = true
            return button
        }
        rowButton = button("list.bullet.rectangle", "Show Row", "sheet.card.row") { [weak self] in self?.showRow?() }
        let copy = button("doc.on.doc", "Copy", "sheet.card.copy") { [weak self] in
            guard let self else { return }
            UIPasteboard.general.string = self.value.text
            HQToast.show(hqText("Copied"), over: self, lift: self.superview.map { $0.bounds.height + 8 } ?? 0)
        }
        let shut = button("xmark", "Close", "sheet.card.close") { [weak self] in self?.close?() }
        let buttons = UIStackView(arrangedSubviews: [rowButton, copy, shut])
        let words = UIStackView(arrangedSubviews: [name, value, formula])
        words.axis = .vertical
        words.spacing = 3
        let all = UIStackView(arrangedSubviews: [words, buttons])
        all.alignment = .top
        all.spacing = 8
        all.translatesAutoresizingMaskIntoConstraints = false
        back.contentView.addSubview(all)
        valueHeight = value.heightAnchor.constraint(equalToConstant: 24)
        NSLayoutConstraint.activate([
            back.topAnchor.constraint(equalTo: topAnchor),
            back.bottomAnchor.constraint(equalTo: bottomAnchor),
            back.leadingAnchor.constraint(equalTo: leadingAnchor),
            back.trailingAnchor.constraint(equalTo: trailingAnchor),
            all.topAnchor.constraint(equalTo: back.topAnchor, constant: 12),
            all.bottomAnchor.constraint(equalTo: back.bottomAnchor, constant: -12),
            all.leadingAnchor.constraint(equalTo: back.leadingAnchor, constant: 16),
            all.trailingAnchor.constraint(equalTo: back.trailingAnchor, constant: -8),
            valueHeight,
        ])
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func show(name words: String, reference: String, text: String, formula code: String?, hasRow: Bool) {
        name.text = words.isEmpty ? reference : words + " · " + reference
        // A number is read at a glance. A long note reads as a message does.
        value.font = text.count > 60 ? HQFont.preferred(.body) : HQFont.scaled(19, weight: .semibold, like: .body)
        value.text = text
        value.contentOffset = .zero
        formula.text = code.map { $0.hasPrefix("=") ? $0 : "=" + $0 }
        formula.isHidden = code == nil
        rowButton.isHidden = !hasRow
        setNeedsLayout()
        layoutIfNeeded()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        back.layoutIfNeeded()
        guard value.bounds.width > 0 else { return }
        let whole = value.sizeThatFits(CGSize(width: value.bounds.width, height: .greatestFiniteMagnitude)).height
        // About six lines, then it scrolls.
        let most = (value.font?.lineHeight ?? 22) * 6, tall = ceil(min(whole, most))
        if abs(valueHeight.constant - tall) > 0.5 { valueHeight.constant = tall }
        value.isScrollEnabled = whole > most
    }
}
