import UIKit

/// Keep even a workbook with many sheets on one line. All names are available in the menu.
final class SheetTabs: UIStackView {
    var picked: ((Int) -> Void)?
    var ask: (() -> Void)?
    private var names: [String] = []
    let current = UIButton(type: .system)
    let question = UIButton(type: .system)

    init() {
        super.init(frame: .zero)
        accessibilityIdentifier = "sheet.tabs"
        alignment = .center
        spacing = 8
        isLayoutMarginsRelativeArrangement = true
        directionalLayoutMargins = NSDirectionalEdgeInsets(top: 5, leading: 14, bottom: 5, trailing: 14)
        current.accessibilityIdentifier = "sheet.current"
        current.showsMenuAsPrimaryAction = true
        current.contentHorizontalAlignment = .leading
        addArrangedSubview(current)
        addArrangedSubview(UIView())
        question.isHidden = true
        question.accessibilityIdentifier = "artifact.ask.toggle"
        question.addAction(UIAction { [weak self] _ in self?.ask?() }, for: .primaryActionTriggered)
        addArrangedSubview(question)
        // Both names can be long. Keep each action reachable in compact width.
        for button in [current, question] {
            let height = button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
            height.priority = .defaultHigh
            height.isActive = true
            button.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        }
        question.setContentCompressionResistancePriority(UILayoutPriority(251), for: .horizontal)
        question.widthAnchor.constraint(lessThanOrEqualTo: widthAnchor, multiplier: 0.53).isActive = true
    }

    required init(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func configureQuestion(_ bot: String?) {
        let title = String(ArtifactAskBar.placeholderText(for: bot).dropLast())
        var config = UIButton.Configuration.tinted()
        config.baseBackgroundColor = ChatPalette.label2
        config.baseForegroundColor = ChatPalette.label
        config.cornerStyle = .capsule
        config.image = UIImage(systemName: "ellipsis.message")
        config.imagePadding = 7
        config.titleLineBreakMode = .byTruncatingTail
        config.attributedTitle = AttributedString(title, attributes: AttributeContainer([.font: HQFont.scaled(15, weight: .medium, like: .subheadline)]))
        question.configuration = config
        question.accessibilityLabel = title
    }

    func show(_ names: [String], selected: Int) {
        self.names = names
        select(selected)
    }

    func select(_ index: Int) {
        guard names.indices.contains(index) else { return }
        var config = UIButton.Configuration.plain()
        config.baseForegroundColor = ChatPalette.label
        config.image = UIImage(systemName: "square.3.layers.3d")
        config.imagePadding = 8
        config.titleLineBreakMode = .byTruncatingTail
        config.contentInsets = NSDirectionalEdgeInsets(top: 4, leading: 4, bottom: 4, trailing: 0)
        config.attributedTitle = AttributedString(names[index], attributes: AttributeContainer([.font: HQFont.scaled(15, weight: .semibold, like: .subheadline)]))
        config.indicator = names.count > 1 ? .popup : .none
        current.configuration = config
        current.accessibilityLabel = names[index]
        current.isUserInteractionEnabled = names.count > 1
        current.menu = names.count > 1 ? UIMenu(children: names.enumerated().map { i, name in
            let action = UIAction(title: name, state: index == i ? .on : .off) { [weak self] _ in
                guard index != i else { return }
                Haptics.play(.selection)
                self?.picked?(i)
            }
            action.accessibilityIdentifier = "sheet.tab.\(i)"
            return action
        }) : nil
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
        formula.font = HQFont.mono(13, like: .footnote)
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
        // Leave room for the keyboard in compact height. A shortened value can still scroll.
        valueHeight.priority = UILayoutPriority(749)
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
        value.isScrollEnabled = whole > value.bounds.height + 0.5
    }
}
