import UIKit

/// The active cell stays in view while the user pans or zooms. Tap its contents for the full card.
final class SheetFormulaBar: UIStackView {
    var inspect: (() -> Void)?
    var resize: ((CGFloat) -> Void)?
    private let address = UILabel()
    private let value = UIButton(type: .system)
    private let less = UIButton(type: .system), reset = UIButton(type: .system), more = UIButton(type: .system)
    private var zoom: CGFloat = 1

    init() {
        super.init(frame: .zero)
        accessibilityIdentifier = "sheet.formula"
        alignment = .center
        isLayoutMarginsRelativeArrangement = true
        directionalLayoutMargins = NSDirectionalEdgeInsets(top: 0, leading: 14, bottom: 0, trailing: 6)
        address.accessibilityIdentifier = "sheet.address"
        address.font = HQFont.scaled(14, weight: .semibold, like: .footnote)
        address.adjustsFontForContentSizeCategory = true
        address.textColor = ChatPalette.tintText
        address.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)
        addArrangedSubview(address)
        setCustomSpacing(12, after: address)
        let divider = UIView()
        divider.backgroundColor = ChatPalette.separator
        divider.widthAnchor.constraint(equalToConstant: HQShape.hairline).isActive = true
        divider.heightAnchor.constraint(equalToConstant: 18).isActive = true
        addArrangedSubview(divider)
        setCustomSpacing(10, after: divider)

        value.accessibilityIdentifier = "sheet.value"
        value.setImage(UIImage(systemName: "function", withConfiguration: UIImage.SymbolConfiguration(pointSize: 14)), for: .normal)
        value.tintColor = ChatPalette.label2
        value.setTitleColor(ChatPalette.label, for: .normal)
        value.contentHorizontalAlignment = .leading
        value.titleLabel?.font = HQFont.scaled(14, like: .subheadline)
        value.titleLabel?.adjustsFontForContentSizeCategory = true
        value.titleLabel?.lineBreakMode = .byTruncatingTail
        value.setContentHuggingPriority(UILayoutPriority(240), for: .horizontal)
        value.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        value.addAction(UIAction { [weak self] _ in self?.inspect?() }, for: .primaryActionTriggered)
        addArrangedSubview(value)
        for (button, id, title, image, delta) in [(less, "out", "Zoom Out", "minus", -1), (reset, "reset", "Actual Size", "", 0), (more, "in", "Zoom In", "plus", 1)] {
            button.accessibilityIdentifier = "sheet.zoom." + id
            button.accessibilityLabel = hqText(title)
            button.tintColor = ChatPalette.label
            if !image.isEmpty { button.setImage(UIImage(systemName: image, withConfiguration: UIImage.SymbolConfiguration(pointSize: 14)), for: .normal) }
            button.titleLabel?.font = HQFont.scaled(13, weight: .medium, like: .footnote)
            button.titleLabel?.adjustsFontForContentSizeCategory = true
            button.addAction(UIAction { [weak self] _ in
                guard let self else { return }
                self.resize?(delta == 0 ? 1 : (self.zoom * 10).rounded() / 10 + CGFloat(delta) / 10)
            }, for: .primaryActionTriggered)
            if button === reset {
                button.widthAnchor.constraint(greaterThanOrEqualToConstant: 44).isActive = true
            } else {
                button.widthAnchor.constraint(equalToConstant: 44).isActive = true
            }
            addArrangedSubview(button)
        }
        for button in [value, less, reset, more] {
            let height = button.heightAnchor.constraint(greaterThanOrEqualToConstant: 44)
            height.priority = .defaultHigh
            height.isActive = true
        }
        showZoom(1)
    }

    required init(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func show(_ reference: String, cell: SheetCell?) {
        address.text = reference
        let text = cell?.formula.map { $0.hasPrefix("=") ? $0 : "=" + $0 } ?? cell?.text ?? ""
        value.setTitle("  " + text, for: .normal)
        value.accessibilityLabel = text
        value.isEnabled = cell != nil
    }

    func showZoom(_ zoom: CGFloat) {
        self.zoom = zoom
        let percent = "\(Int((zoom * 100).rounded()))%"
        reset.setTitle(percent, for: .normal)
        reset.accessibilityValue = percent
        less.isEnabled = zoom > 0.45
        more.isEnabled = zoom < 2.5
    }
}
