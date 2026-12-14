import AVFoundation
import UIKit
import UniformTypeIdentifiers

// Table cells for the chat. Every frame comes from the precomputed `RowLayout` (no Auto Layout inside cells), and each
// cell's contentView is flipped back upright inside the inverted table.

@MainActor protocol ChatCellDelegate: AnyObject {
    /// A tool run, a thought, or your clamped message's Show More.
    func chatCellToggle(rowId: String)
    /// A code block's clamp toggle (block index inside the bubble).
    func chatCellToggleCode(rowId: String, block: Int)
    /// [files] A folded "N files changed" line was tapped: its card opens under it, or folds back.
    func chatCellToggleFiles(rowId: String)
    func chatCellOpenStep(rowId: String, index: Int)
    func chatCellOpen(url: URL)
    func chatCellOpenVideo(url: URL?, ref: MediaRef, startTime: CMTime?)
    func chatCellOpenPhoneResult(_ result: PhoneResultCard, sentAt: Date?)
    func chatCellOpenModelFallback(_ detail: ModelFallbackRow.Detail)
    func chatCellRunFallbackCommand(_ command: String)
    /// [transcript] A link held in a bubble or a link chip: its own menu (Open, Open in Safari, Copy Link, Share…), titled
    /// with the whole address (docs/spec/3x-transcript.md L492, L568); nil keeps the message's menu.
    func chatCellLinkMenu(url: URL, source: UIView) -> UIMenu?
    /// A long opened One Line card's "Show All N Steps": the reply's Steps sheet.
    func chatCellShowAllSteps(rowId: String)
    /// The thinking row tapped: the running turn's steps, in the Steps sheet.
    func chatCellShowLiveSteps()
    /// "Delivery Unconfirmed · Check" under your message.
    func chatCellCheckDelivery(rowId: String)
    /// The error card's ✕ and Details (spec 06 §5.6.1).
    func chatCellDismissError(rowId: String)
    func chatCellErrorDetails(rowId: String, details: String)
    /// "Stopped before <Bot> replied" › Retry and the error card's Retry: send that prompt again (spec 06 §5.6.1, §5.6.3).
    func chatCellRetry(rowId: String)
    /// [transcript] An error card's "Choose a Model".
    func chatCellChooseModel()
    /// MENUS (spec 1x §9): the hold menu for the message a bubble belongs to; nil keeps the cell's own Copy.
    func chatCellMenu(rowId: String, source: UIView) -> UIMenu?
    /// A folded row's hold menu (a delivery, a finished subagent or task, a tool row); nil: no menu.
    func chatCellRowMenu(rowId: String, source: UIView) -> UIMenu?
    /// MENUS: the latest reply's action row — whether it offers Regenerate, its More menu (nil: none), and Regenerate.
    var chatCellOffersRegenerate: Bool { get }
    func chatCellReplyMore(rowId: String, source: UIView) -> UIMenu?
    func chatCellRegenerate(rowId: String)
    /// [talk] Read Aloud on the latest reply's action row (docs/spec/3x-talk.md §7.1): nil where it is not offered.
    func chatCellReadAloud(rowId: String) -> ReadAloudCenter.Button?
    func chatCellToggleReadAloud(rowId: String)
    /// [transcript] A table's expand button: the Table sheet (docs/spec/3x-transcript.md §3.4).
    func chatCellOpenTable(_ table: MarkdownTable)
    /// [mermaid] A Mermaid diagram's expand tap: the Mermaid sheet with zoom and Copy PNG.
    func chatCellOpenMermaid(_ diagram: MermaidDiagram)
    /// Your Tapback badge tapped: it comes off (with Message Reactions on).
    func chatCellRemoveReaction(rowId: String)
    /// Swipe to Reply: whether a bot's bubble can be replied to here, and the reply begun (a quote over the composer).
    func chatCellCanReply(rowId: String) -> Bool
    func chatCellReply(rowId: String)
    /// [threads] A thread's row was tapped: its own chat opens.
    func chatCellOpenThread(key: String)
}

extension ChatCellDelegate {
    func chatCellToggleFiles(rowId: String) {}
    func chatCellOpenThread(key: String) {}
    func chatCellLinkMenu(url: URL, source: UIView) -> UIMenu? { nil }
    func chatCellShowAllSteps(rowId: String) {}
    func chatCellShowLiveSteps() {}
    func chatCellOpenTable(_ table: MarkdownTable) {}
    func chatCellOpenMermaid(_ diagram: MermaidDiagram) {}
    func chatCellOpenVideo(url: URL?, ref: MediaRef, startTime: CMTime?) {}
    func chatCellOpenPhoneResult(_ result: PhoneResultCard, sentAt: Date?) {}
    func chatCellOpenModelFallback(_ detail: ModelFallbackRow.Detail) {}
    func chatCellRunFallbackCommand(_ command: String) {}
    func chatCellRemoveReaction(rowId: String) {}
    func chatCellCanReply(rowId: String) -> Bool { false }
    func chatCellReply(rowId: String) {}
    func chatCellReadAloud(rowId: String) -> ReadAloudCenter.Button? { nil }
    func chatCellToggleReadAloud(rowId: String) {}
    func chatCellMenu(rowId: String, source: UIView) -> UIMenu? { nil }
    func chatCellRowMenu(rowId: String, source: UIView) -> UIMenu? { nil }
    var chatCellOffersRegenerate: Bool { false }
    func chatCellReplyMore(rowId: String, source: UIView) -> UIMenu? { nil }
    func chatCellRegenerate(rowId: String) {}
}

class ChatBaseCell: UITableViewCell {
    weak var delegate: ChatCellDelegate?
    var rowId = ""

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        selectionStyle = .none
        backgroundColor = .clear
        contentView.backgroundColor = .clear
        contentView.transform = CGAffineTransform(scaleX: 1, y: -1)
        clipsToBounds = false
        contentView.clipsToBounds = false
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    /// [backdrop] Theme › Chat Background: a frosted pill under a line drawn straight on the page (a day, a notice, a
    /// tool run), so the grey words stay readable on the picture. Made the first time a background is on; hidden
    /// without one, so a chat with no picture draws exactly as before. Frosted, not glass (owner, 2026-11-01: "more flat
    /// in some way. Just so it's not ALL glass", then "I like frosted the most"): the glass bubbles stand out and the
    /// lines between them stay flat. The system's thin material has no rim or shine, reads on a busy picture, and goes
    /// solid by itself under Reduce Transparency. The Mac takes the next material up: its thin one let "From Ivy · 2 more"
    /// fall to 4.46:1 over Sunset (5.05:1 now).
    private var backing: UIVisualEffectView?

    /// `rect` in the content view's space; nil hides the pill.
    func placeBacking(_ rect: CGRect?, radius: CGFloat) {
        guard let rect, !rect.isEmpty, Backdrop.chats.shows else {
            backing?.isHidden = true
            return
        }
        let pill = backing ?? {
            let made = UIVisualEffectView(effect: UIBlurEffect(style: DeviceWord.isMac ? .systemMaterial : .systemThinMaterial))
            made.isUserInteractionEnabled = false
            made.isAccessibilityElement = false
            made.clipsToBounds = true
            contentView.insertSubview(made, at: 0)
            backing = made
            return made
        }()
        pill.isHidden = false
        pill.frame = rect
        pill.cornerConfiguration = .corners(radius: .fixed(min(radius, rect.height / 2)))
        pill.contentView.backgroundColor = .clear
    }

    /// Whether the line has its pill (a press then shades the pill rather than the row's own highlight).
    var showsBacking: Bool { backing.map { !$0.isHidden } ?? false }
    /// The pill's frame in the content view's space while it shows (the pointer's fill takes its shape).
    var backingFrame: CGRect? { showsBacking ? backing?.frame : nil }

    /// [cards] A standalone card in the chat (expanded steps, changed files, diff preview, tasks, offers, errors):
    /// always uses the elevated card fill so it never blends into the page or a chat picture.
    static var contentCardFill: UIColor { ChatPalette.promptCard }

    /// [cards] Applies the standalone chat card's fill, corners and crisp border (`ChatPalette.promptCard` /
    /// `promptEdge`) so every card stands out as its own entity in every skin, look and appearance.
    func styleChatCard(_ view: UIView, radius: CGFloat = ChatMetrics.insetCardRadius) {
        view.backgroundColor = ChatPalette.promptCard
        view.layer.cornerRadius = radius
        view.layer.cornerCurve = .continuous
        let edge = ChatPalette.promptEdge.resolvedColor(with: traitCollection)
        view.layer.borderColor = edge.cgColor
        view.layer.borderWidth = edge.cgColor.alpha > 0 ? max(HQShape.pixel(traitCollection.displayScale), 1) : 0
    }

    /// A press on a line with a pill: the pill takes the row's press shade, so the pressed shape is the pill's.
    func pressBacking(_ on: Bool) {
        guard let backing else { return }
        if on {
            backing.contentView.backgroundColor = ChatPalette.fill4
        } else {
            UIView.animate(withDuration: HQMotion.fade) { backing.contentView.backgroundColor = .clear }   // motion-ok: colour only
        }
    }

    #if targetEnvironment(macCatalyst)
    /// [mac] The pointer over a line with a pill: the pill takes the list rows' hover fill (`MacHover.rowFill`).
    func hoverBacking(_ on: Bool) {
        backing?.contentView.backgroundColor = on ? MacHover.rowFill : .clear
    }

    /// [refine 2026-12-08] A clickable line drawn straight on the page (a folded "3 files changed", a tasks line)
    /// answers the Mac's pointer with its ink, never with a plate behind its words: `changed` is told as the pointer
    /// comes and goes and lifts the line's inks one step. Over a Chat Background the line's own frosted pill, already
    /// there, takes the hover tint as a work line's does. The scout gives `control` no fill of its own.
    func inkHover(_ control: UIControl, _ changed: @escaping (Bool) -> Void) {
        MacHover.drawsOwnHover(control)
        let hover = InkHover(cell: self, control: control, changed: changed)
        control.addGestureRecognizer(UIHoverGestureRecognizer(target: hover, action: #selector(InkHover.moved(_:))))
        objc_setAssociatedObject(control, &Self.inkHoverKey, hover, .OBJC_ASSOCIATION_RETAIN_NONATOMIC)
    }

    private static var inkHoverKey = 0

    @MainActor private final class InkHover: NSObject {
        weak var cell: ChatBaseCell?
        weak var control: UIControl?
        let changed: (Bool) -> Void
        var over = false

        init(cell: ChatBaseCell, control: UIControl, changed: @escaping (Bool) -> Void) {
            self.cell = cell
            self.control = control
            self.changed = changed
        }

        @objc func moved(_ recognizer: UIHoverGestureRecognizer) {
            let on = (recognizer.state == .began || recognizer.state == .changed) && control?.isEnabled == true
            guard on != over else { return }
            over = on
            if let cell, cell.showsBacking, control?.isTracking != true { cell.hoverBacking(on) }
            changed(on)
        }
    }
    #endif

    /// [refine 2026-12-08] A line's words one ink up, for the Mac's hover: label 2 to the primary label, label 3 to
    /// label 2. Other inks (a red, a green, the tint) stay.
    static func liftedInk(_ text: NSAttributedString) -> NSAttributedString {
        let out = NSMutableAttributedString(attributedString: text)
        out.enumerateAttribute(.foregroundColor, in: NSRange(location: 0, length: out.length)) { value, range, _ in
            guard let ink = value as? UIColor else { return }
            if ink == ChatPalette.label2 {
                out.addAttribute(.foregroundColor, value: ChatPalette.label, range: range)
            } else if ink == ChatPalette.label3 {
                out.addAttribute(.foregroundColor, value: ChatPalette.label2, range: range)
            }
        }
        return out
    }

    /// [m9/ipad] In a pane wider than the readable column (760 pt) the row's content is laid out for the column and
    /// sits centred in the pane; the cell still spans the pane, so the margins scroll the transcript too.
    override func layoutSubviews() {
        super.layoutSubviews()
        applyContentShift()
    }

    /// Swipe to Reply: how far the row's content is slid left of its place (0 at rest).
    var slideLeft: CGFloat = 0 { didSet { if slideLeft != oldValue { applyContentShift() } } }

    private func applyContentShift() {
        let x = slideLeft - ReadableColumn.fit(pane: bounds.width).margin
        if contentView.bounds.origin.x != x { contentView.bounds.origin.x = x }
    }

    func configure(_ row: ChatRow, layout: RowLayout) { rowId = row.id }

    // [talk] The reply being read aloud carries a 3 pt tint bar at its leading edge that pulses every 1.4 s (steady
    // under Reduce Motion). A decoration: it never changes the row's height (docs/spec/3x-talk.md §7.5).
    private var spokenBar: UIView?

    func setSpoken(_ spoken: Bool) {
        guard spoken != (spokenBar != nil) else { return }
        guard spoken else {
            spokenBar?.removeFromSuperview()
            spokenBar = nil
            return
        }
        let bar = UIView(frame: CGRect(x: dp(5), y: dp(2), width: dp(3), height: max(0, contentView.bounds.height - dp(4))))
        bar.autoresizingMask = [.flexibleHeight]
        bar.backgroundColor = tintColor
        bar.layer.cornerRadius = dp(2)
        bar.isUserInteractionEnabled = false
        bar.accessibilityIdentifier = "chat.spoken-bar"
        bar.isAccessibilityElement = true
        bar.accessibilityLabel = "Being read aloud"
        contentView.addSubview(bar)
        spokenBar = bar
        guard !HQMotion.reduced else { return }
        let pulse = CABasicAnimation(keyPath: "opacity")
        pulse.fromValue = 1
        pulse.toValue = 0.55
        pulse.duration = 0.7
        pulse.autoreverses = true
        pulse.repeatCount = .infinity
        pulse.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        pulse.preferredFrameRateRange = HQMotion.pulseFrameRate
        bar.layer.add(pulse, forKey: "pulse")
    }

    /// The table scrolled: a tall cell lets the text far from the screen give up its drawing.
    func updateWindowRect(in table: UITableView) {}

    override func prepareForReuse() {
        super.prepareForReuse()
        // A send lift hides the real row while its stand-in flies (ChatViewController, spec 06 §5.2).
        contentView.isHidden = false
        setSpoken(false)   // [talk]
    }
}

// MARK: - Bubble

final class BubbleShapeView: UIView {
    override class var layerClass: AnyClass { CAShapeLayer.self }
    var shapeLayer: CAShapeLayer { layer as! CAShapeLayer }
    private var suppressFillUpdate = false
    var fill: UIColor = ChatPalette.botBubble { didSet { if !suppressFillUpdate && fill !== oldValue && fill != oldValue { updateFill() } } }
    /// A reply's text bubble (not a tool card): the one High Contrast boxes in the Desktop Look.
    var isReply = false { didSet { if !suppressFillUpdate && isReply != oldValue { updateFill() } } }
    /// Sets both fill and reply flag in one pass so `updateFill()` never runs twice on cell reuse.
    func setFill(_ nextFill: UIColor, isReply nextReply: Bool) {
        let changed = (fill !== nextFill && fill != nextFill) || isReply != nextReply
        guard changed else { return }
        suppressFillUpdate = true
        fill = nextFill
        isReply = nextReply
        suppressFillUpdate = false
        updateFill()
    }
    /// The outline, from the row's layout. [glass-bubbles] Set here rather than on the layer: glass draws it without the
    /// tail.
    var key: BubbleShape.Key? { didSet { updatePath() } }   // every time: Bubble Corners may have changed the outline
    private var lastPathKey: BubbleShape.Key?
    private var lastPathGen: Int = -1
    /// [glass-bubbles] False for the send's flying stand-in: its reveal mask would cut the glass flat (it lands solid
    /// for the moment the real row takes over). [tinted-bubbles] The tint too: the stand-in is outside the chat's
    /// background.
    var allowsGlass = true { didSet { if allowsGlass != oldValue { updateFill() } } }
    /// [glass-bubbles] The Liquid Glass bubble (`GlassBubbles`), made on first use, and the Increase Contrast edge drawn
    /// over it.
    private var glass: UIVisualEffectView?
    private var glassTint: UIColor?
    /// [reply-backing] The glass's corners as last set (top left, top right, bottom left, bottom right).
    private var glassCorners: [CGFloat] = []
    private var edge: CAShapeLayer?
    private var drawsGlass = false
    /// [tinted-bubbles] The bubble's colour over its slice of the Chat Background's soft copy (`TintedBubbles`), made
    /// on first use, and the chat's background it lines up with.
    private var tint: TintedBubbleLayer?
    private var tintAspect = CGSize.zero
    private weak var tintAnchor: BackdropView?
    private var anchorLooked = false
    private var drawsTint = false
    /// [bubble-card] Chat Bubbles › Style › Card (owner 2026-11-15, beside Sessions on Soft Cards: "toggle between how
    /// it is now and exactly how the soft cards are"): a reply is Soft Cards' own surface, made on first use, standing
    /// on the chats' picture. It takes rounded corners only, so no tail, as glass.
    private var card: SoftCardSurface?
    private var drawsCard = false

    private let isStandIn: Bool

    init(standIn: Bool) {
        self.isStandIn = standIn
        super.init(frame: .zero)
        if standIn {
            allowsGlass = false
            return
        }
        registerForTraitChanges([UITraitUserInterfaceStyle.self, ThemeGenerationTrait.self, UITraitAccessibilityContrast.self, MacGlassCanvasTrait.self]) { (view: BubbleShapeView, _) in
            view.updateFill()
        }
        #if targetEnvironment(macCatalyst)
        // [mac-inside-glass] Window Transparency switched: the frosted reply card comes or goes.
        NotificationCenter.default.addObserver(self, selector: #selector(accessibilityChanged), name: MacGlassShell.transparencyDidChange, object: nil)
        #endif
        // [glass-bubbles] Reduce Transparency turns the glass back into the solid fill.
        NotificationCenter.default.addObserver(self, selector: #selector(accessibilityChanged), name: HQAccessibility.didChange, object: nil)
        // [tinted-bubbles] A Chat Background picked, removed or dimmed, or its picture made: the tint follows.
        NotificationCenter.default.addObserver(self, selector: #selector(backdropChanged), name: Backdrop.didChange, object: nil)
        NotificationCenter.default.addObserver(self, selector: #selector(backdropChanged), name: Backdrop.pictureReady, object: nil)
    }

    override convenience init(frame: CGRect) {
        self.init(standIn: false)
        self.frame = frame
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    @objc private func accessibilityChanged() { updateFill() }

    @objc private func backdropChanged() {
        guard drawsTint || drawsCard || ThemeTable.bubbleStyle == .tinted || ThemeTable.bubbleStyle == .card else { return }
        updateFill()
    }

    /// [bubble-card] Picked, a reply in the theme's own colour, and chats show a background (with none there is no
    /// picture for a card to soften: the bubble is solid).
    private var wantsCard: Bool {
        allowsGlass && !plainReply && ThemeTable.bubbleStyle == .card && fill == ChatPalette.botBubble && Backdrop.chats.showsPicture
    }

    private var wantsGlass: Bool { allowsGlass && GlassBubbles.applies && !plainReply }

    /// [plain-replies] A reply in the iOS look with Chat Bubbles › Reply Bubbles off: no bubble, as the Desktop Look's.
    private var plainReply: Bool { !Theme.isDesktop && HQShape.plainReplies && fill == ChatPalette.botBubble }

    /// [tinted-bubbles] Picked and possible, and the bubble stands in a chat (its background is found once it's in a
    /// window).
    private var wantsTint: Bool {
        guard allowsGlass, !plainReply, TintedBubbles.applies, window != nil else { return false }
        if !anchorLooked {
            anchorLooked = true
            tintAnchor = TintedBubbles.anchor(for: self)
        }
        return tintAnchor != nil
    }

    private func updatePath() {
        guard let key else {
            lastPathKey = nil
            shapeLayer.path = nil
            return
        }
        let gen = ThemeTable.generation
        if key == lastPathKey && gen == lastPathGen && shapeLayer.path != nil && !drawsGlass && !drawsCard && !drawsTint {
            return
        }
        lastPathKey = key
        lastPathGen = gen
        shapeLayer.path = BubbleShape.path(key)
        if drawsGlass { shapeGlass(key) }
        if drawsCard { placeCard() }
        if drawsTint {
            tint?.outline.path = shapeLayer.path
            edge?.path = shapeLayer.path
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        placeGlass()
        placeCard()
        edge?.frame = bounds
        if drawsTint {
            tint?.frame = bounds
            alignTint()
        }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        // [tinted-bubbles] A new place may have another chat's background behind it, or none.
        anchorLooked = false
        tintAnchor = nil
        if window != nil, drawsTint || ThemeTable.bubbleStyle == .tinted || ThemeTable.bubbleStyle == .card { updateFill() }
        placeGlass()   // [reply-backing] the screen it stands in
    }

    /// [tinted-bubbles] Lays the soft copy over the chat's background as it fills the chat, in this bubble's terms: the
    /// bubble shows the slice behind it.
    func alignTint() {
        guard drawsTint, let tint, let anchor = tintAnchor else { return }
        let rect = anchor.convert(TintedBubbles.fillRect(tintAspect, in: anchor.bounds), to: self)
        if tint.copy.frame != rect { tint.copy.frame = rect }
    }

    /// [tinted-bubbles] The bubble's own copy of the picture (its lightness, the picture's colours, as far as the words
    /// allow); nil if the picture isn't made yet (the bubble is solid until `Backdrop.pictureReady`).
    private func applyTint() -> Bool {
        guard let soft = TintedBubbles.soft(for: traitCollection) else { return false }
        let mine = fill == ChatPalette.meBubble
        let contrast = traitCollection.accessibilityContrast == .high || HQAccessibility.overrides.contrast
        guard let image = TintedBubbles.image(soft, picture: Backdrop.chats.picture(for: traitCollection), bubble: fill, mine: mine,
                                              increaseContrast: contrast, traits: traitCollection) else { return false }
        shapeLayer.fillColor = UIColor.clear.cgColor
        shapeLayer.lineWidth = 0
        shapeLayer.strokeColor = nil
        let layer = tint ?? {
            let made = TintedBubbleLayer()
            self.layer.insertSublayer(made, at: 0)
            tint = made
            return made
        }()
        layer.isHidden = false
        layer.frame = bounds
        layer.outline.path = shapeLayer.path
        if (layer.copy.contents as AnyObject?) !== image { layer.copy.contents = image }
        tintAspect = soft.aspect
        drawEdge(contrast: contrast, mine: mine, card: TintedBubbles.isDark(fill, traits: traitCollection))
        return true
    }

    /// [bubble-card] Soft Cards' surface under the reply's words, in the bubble's corners.
    private func applyCard() {
        shapeLayer.fillColor = UIColor.clear.cgColor
        shapeLayer.lineWidth = 0
        shapeLayer.strokeColor = nil
        let view = card ?? {
            let made = SoftCardSurface()
            made.backdrop = .chats
            insertSubview(made, at: 0)
            card = made
            return made
        }()
        view.isHidden = false
        placeCard()
        // The surface draws Soft Cards' own hairline; Increase Contrast adds the solid bubble's edge over it.
        if traitCollection.accessibilityContrast == .high || HQAccessibility.overrides.contrast {
            drawEdge(contrast: true, mine: false)
        } else {
            edge?.isHidden = true
        }
    }

    private func placeCard() {
        guard drawsCard, let card, let key else { return }
        if card.frame != bounds { card.frame = bounds }
        card.radius = GlassBubbles.corners(key).topLeft
    }

    /// [glass-bubbles] The glass in the outline's corners (glass takes rounded corners, not a path: the tail's corner
    /// rounds as a joined one), tinted with the bubble's colour at the time the trait collection resolves it.
    private func applyGlass() {
        shapeLayer.fillColor = UIColor.clear.cgColor
        shapeLayer.lineWidth = 0
        shapeLayer.strokeColor = nil
        let view = glass ?? {
            let made = UIVisualEffectView()
            made.isUserInteractionEnabled = false
            made.isAccessibilityElement = false
            made.frame = bounds
            insertSubview(made, at: 0)
            glass = made
            return made
        }()
        view.isHidden = false
        let mine = fill == ChatPalette.meBubble
        let contrast = traitCollection.accessibilityContrast == .high || HQAccessibility.overrides.contrast
        let isDark = traitCollection.userInterfaceStyle == .dark
        let ownTint = ThemeTable.withSet(generation: traitCollection[ThemeGenerationTrait.self]) { $0.tokens(dark: isDark).ownLook?.replyGlassTint }
        // [bubble-ink] Your words keep 4.5:1 over whatever shows through: the chat's picture, or the page.
        let tint = GlassBubbles.tint(fill.resolvedColor(with: traitCollection), mine: mine, increaseContrast: contrast,
                                     replyTint: ownTint.map { CGFloat($0) },
                                     ink: (mine ? ChatPalette.meText : ChatPalette.label).resolvedColor(with: traitCollection),
                                     page: HQPalette.page.resolvedColor(with: traitCollection), overPicture: Backdrop.chats.showsPicture)
        if tint != glassTint || view.effect == nil {
            glassTint = tint
            let effect = UIGlassEffect(style: .regular)
            effect.tintColor = tint
            view.effect = effect
        }

        if let key { shapeGlass(key) }
        drawEdge(contrast: contrast, mine: mine)
    }

    /// The line over glass or the tint: Increase Contrast's solid-bubble edge (spec 06 §1.2), else a skin's faint line
    /// round a reply (`replyLine`), else none.
    /// [tinted-dark] `card`: a dark tinted bubble, which is a soft card and takes Soft Cards' hairline where the skin
    /// draws no line of its own.
    private func drawEdge(contrast: Bool, mine: Bool, card: Bool = false) {
        let own = contrast ? (mine ? UIColor(white: 0, alpha: 0.32) : ChatPalette.label3).resolvedColor(with: traitCollection) : replyLine
        let cardLine = own == nil && card
        let colour = own ?? (card ? SoftCard.edge.resolvedColor(with: traitCollection) : nil)
        guard let colour else {
            edge?.isHidden = true
            return
        }
        let line = edge ?? {
            let made = CAShapeLayer()
            made.fillColor = nil
            layer.addSublayer(made)
            edge = made
            return made
        }()
        line.isHidden = false
        line.frame = bounds
        line.path = shapeLayer.path
        line.lineWidth = contrast ? HQShape.hairline : cardLine ? HQShape.line(1 / max(traitCollection.displayScale, 2)) : replyLineWidth   // [Mac AAA 2026-11-16] whole pixels on the Mac
        line.strokeColor = colour.cgColor
    }

    /// [rose-pine] The faint line a skin's own look draws round a reply (owner 2026-11-02: "the chat bubbles have like
    /// a little faint line around them"); nil for your messages and for every other skin.
    private var replyLine: UIColor? {
        guard fill == ChatPalette.botBubble else { return nil }
        let colour = ChatPalette.replyEdge.resolvedColor(with: traitCollection)
        return colour.cgColor.alpha > 0 ? colour : nil
    }
    /// Two device pixels: one (a code card's hairline) all but vanished against the glass's own rim.
    private var replyLineWidth: CGFloat { 2 * HQShape.pixel(traitCollection.displayScale) }

    /// [tinted-bubbles] Whether the tint draws; the chat lines it up on every scroll step while it does.
    private func setTinted(_ on: Bool) {
        if !on { tint?.isHidden = true }
        guard on != drawsTint else { return }
        drawsTint = on
        TintedBubbles.track(self, on)
    }

    private func shapeGlass(_ key: BubbleShape.Key) {
        guard glass != nil else { return }
        glassCorners = []   // the outline changed: set the corners again
        placeGlass()
        edge?.path = shapeLayer.path
    }

    /// [reply-backing] The glass over the whole bubble, or over a bubble taller than the screen only its part on screen
    /// (`GlassBubbles.slice`), square where it is cut off screen. The chat calls this on every scroll step.
    func placeGlass() {
        guard drawsGlass, let glass, let key else { return }
        let slice = GlassBubbles.slice(bubble: bounds, shown: window.map { $0.convert($0.bounds, to: self) })
        if glass.frame != slice.rect { glass.frame = slice.rect }
        let c = GlassBubbles.corners(key)
        let corners = [slice.cutTop ? 0 : c.topLeft, slice.cutTop ? 0 : c.topRight,
                       slice.cutBottom ? 0 : c.bottomLeft, slice.cutBottom ? 0 : c.bottomRight]
        guard corners != glassCorners else { return }
        glassCorners = corners
        glass.cornerConfiguration = .corners(topLeftRadius: .fixed(corners[0]), topRightRadius: .fixed(corners[1]),
                                             bottomLeftRadius: .fixed(corners[2]), bottomRightRadius: .fixed(corners[3]))
    }

    func updateFill() {
        // [glass-bubbles] Glass, or the solid fill below; a change between them redraws the outline (the tail).
        let glassy = wantsGlass
        if glassy != drawsGlass {
            drawsGlass = glassy
            GlassBubbles.track(self, glassy)
            updatePath()
        }
        if glassy {
            setTinted(false)
            if drawsCard { drawsCard = false }
            card?.isHidden = true
            applyGlass()
            return
        }
        glass?.isHidden = true
        edge?.isHidden = true
        // [bubble-card] Soft Cards' surface; a change redraws the outline (the tail).
        let cardy = wantsCard
        if cardy != drawsCard {
            drawsCard = cardy
            updatePath()
        }
        if cardy {
            setTinted(false)
            applyCard()
            return
        }
        card?.isHidden = true
        // [tinted-bubbles] Tinted, or the solid fill below while its picture is made.
        if wantsTint {
            setTinted(true)
            if applyTint() {
                alignTint()
                return
            }
        }
        setTinted(false)
        if plainReply {
            shapeLayer.fillColor = UIColor.clear.cgColor
            shapeLayer.lineWidth = 0
            shapeLayer.strokeColor = nil
            return
        }
        // [desktoplook] Replies have no bubble (text straight on the page); your message is a bordered box
        // (phone-ui-desktop.css:230-266). High Contrast boxes a reply too, softly: half the card's fill over the page
        // and an edge of the text at an eighth (owner, 2026-10-26: half, a third and a fifth were still too heavy,
        // and the full fill looked like the composer's field).
        if Theme.isDesktop {
            let mine = fill == ChatPalette.meBubble
            let boxedReply = isReply && !mine && !HQShape.plainReplies
            let plainReply = fill == ChatPalette.botBubble && !boxedReply
            let shown = fill.resolvedColor(with: traitCollection)
            shapeLayer.fillColor = plainReply ? UIColor.clear.cgColor
                : boxedReply ? shown.withAlphaComponent(shown.cgColor.alpha * 0.5).cgColor : shown.cgColor
            shapeLayer.lineWidth = mine || boxedReply ? 1 : 0
            if mine {
                shapeLayer.strokeColor = ChatPalette.meBorder.resolvedColor(with: traitCollection).cgColor
            } else if boxedReply {
                let ink = ChatPalette.label.resolvedColor(with: traitCollection)
                shapeLayer.strokeColor = ink.withAlphaComponent(ink.cgColor.alpha * 0.12).cgColor
            } else {
                shapeLayer.strokeColor = nil
            }
            return
        }
        let isBot = fill == ChatPalette.botBubble
        let isUser = fill == ChatPalette.meBubble
        let highContrast = traitCollection.accessibilityContrast == .high || HQAccessibility.overrides.contrast
        let themeSet = ThemeTable.set(generation: traitCollection[ThemeGenerationTrait.self])
        #if targetEnvironment(macCatalyst)
        // [mac-inside-glass] [type-mac-light] On Mac default/glass canvases, bot replies take a whisper-light fill with
        // no heavy box outline (Increase Contrast falls through below to keep its accessibility edge).
        // [portal] Not in Portal, under Nous or Hermes Portal alike: a boxed reply there is its `botBubble` token.
        let macDefaultBot = isBot && !highContrast && !themeSet.state.highContrast && (
            (traitCollection[MacGlassCanvasTrait.self] && MacGlassShell.clearCanvas(traitCollection))
            || themeSet.usesDefaultNeutrals
        )
        if macDefaultBot {
            shapeLayer.fillColor = MacGlassShell.replyFrostColor.resolvedColor(with: traitCollection).cgColor
            let edge = MacGlassShell.replyFrostEdge.resolvedColor(with: traitCollection)
            let showEdge = edge.cgColor.alpha > 0.001
            shapeLayer.lineWidth = showEdge ? HQShape.pixel(traitCollection.displayScale) : 0
            shapeLayer.strokeColor = showEdge ? edge.cgColor : nil
            return
        }
        #else
        // [type-mac-light] On iOS/iPad default skins at normal contrast, bot replies use the same whisper-light
        // borderless fill as Mac (Increase Contrast falls through below to keep its accessibility edge).
        // [portal] Not in Portal: a boxed reply there is its `botBubble` token.
        if isBot && !highContrast && !themeSet.state.highContrast && themeSet.usesDefaultNeutrals {
            shapeLayer.fillColor = ChatPalette.whisperBotBubble.resolvedColor(with: traitCollection).cgColor
            shapeLayer.lineWidth = 0
            shapeLayer.strokeColor = nil
            return
        }
        #endif
        shapeLayer.fillColor = fill.resolvedColor(with: traitCollection).cgColor
        if traitCollection.accessibilityContrast == .high || HQAccessibility.overrides.contrast {
            // Increase Contrast: bubbles gain an edge (spec 06 §1.2).
            shapeLayer.lineWidth = HQShape.hairline
            shapeLayer.strokeColor = (isUser
                ? UIColor(white: 0, alpha: 0.32) : ChatPalette.label3).resolvedColor(with: traitCollection).cgColor
        } else if let line = replyLine {
            shapeLayer.lineWidth = replyLineWidth
            shapeLayer.strokeColor = line.cgColor
        } else if isUser || isBot {
            #if targetEnvironment(macCatalyst)
            // [refine 2026-12-08] Mac: removed the 1 px white rim round your bubble (a lit edge on a solid shape adds
            // nothing). The reply bubble's style stays: a skin's whisper hairline (`MacGlassShell.replyFrostEdge`,
            // [type-mac-light]), a skin's own reply line (`replyLine`, above) and Increase Contrast's edge are
            // untouched.
            let botEdge = MacGlassShell.replyFrostEdge.resolvedColor(with: traitCollection)
            let showStroke = isBot && botEdge.cgColor.alpha > 0.001
            shapeLayer.lineWidth = showStroke ? HQShape.pixel(traitCollection.displayScale) : 0
            shapeLayer.strokeColor = showStroke ? botEdge.cgColor : nil
            #else
            let dark = traitCollection.userInterfaceStyle == .dark
            shapeLayer.lineWidth = HQShape.pixel(traitCollection.displayScale)
            let botEdge = ChatPalette.strokeTertiary.resolvedColor(with: traitCollection)
            shapeLayer.strokeColor = (isUser
                ? UIColor(white: 1, alpha: dark ? 0.11 : 0.15)
                : botEdge).cgColor
            #endif
        } else {
            shapeLayer.lineWidth = 0
            shapeLayer.strokeColor = nil
        }
    }
}

final class ChatBubbleCell: ChatBaseCell, UIContextMenuInteractionDelegate {
    static let reuse = "bubble"
    private let isStandIn: Bool
    private let bubble = SpokenLabelView()
    private let shape: BubbleShapeView
    private var blockViews: [BlockView] = []
    #if targetEnvironment(macCatalyst)
    /// [mac] Feel list B: the pointer is over a link in this message, so it is the pointing hand.
    private var pointerOnLink = false
    private var bubbleHovered = false
    #endif
    fileprivate var blockViewsOnShow: [BlockView] { blockViews.filter { !$0.isHidden } }
    private let timeLabel = UILabel()
    /// Sand `--sand-ts-peek`: quiet right-rail / hover-reveal timestamp outside clean bubbles.
    private let peekTimeLabel = UILabel()
    private var messageTime: String?
    private var peekTimeFontSize: CGFloat = 0
    private var peekTimeDirty = false
    private var baseBubbleFrame: CGRect = .zero
    private var peekProgress: CGFloat = 0
    private let showMore = UIControl()
    private let showMoreLabel = UILabel()
    /// [Mac AAA 2026-11-16] "Show More"'s words as drawn, for the Mac's hover (its target spans the bubble's foot).
    private let showMorePlate = UIView()
    private var copyText = ""
    private var mine = false
    /// What the spoken label is made from (set in configure); the label itself is built when asked for.
    private var spokenMarkdown = false
    private var spokenSpeaker: String?
    private var spokenCache: (source: String, markdown: Bool, speaker: String?, label: String)?
    #if DEBUG
    /// Tests: how many spoken labels were built.
    static var spokenBuilds = 0
    #endif
    /// [attachments] Photos and file rows inside the bubble (docs/spec/1x-attachments.md §7.3).
    let mediaView = BubbleMediaView()
    private var textElement: SpokenLabelElement?
    /// VOICE: the memo's audio message (spec 1x-voice §5), made on first use.
    private var memoView: MemoBubbleView?
    /// [groups] Another sender's name and face (docs/spec/3x-groups.md §7.12), made on first use.
    private var senderLabel: UILabel?
    private var senderFace: HeadView?

    /// [groups] The name in its bot's colour at 4.5:1 on the bubble, the face in the column beside the run's last bubble.
    private func configureSender(_ b: BubbleLayout, style: ChatStyle) {
        if let name = b.senderName {
            let label = senderLabel ?? {
                let made = UILabel()
                made.lineBreakMode = .byTruncatingTail
                made.isAccessibilityElement = false
                made.accessibilityIdentifier = "chat.sender.name"
                bubble.addSubview(made)
                senderLabel = made
                return made
            }()
            label.isHidden = false
            label.font = TextLayout.senderNameFont(style)
            label.text = name
            label.textColor = ChatSenderPalette.nameColor(hex: b.senderColorHex)
            label.frame = b.senderNameFrame
        } else {
            senderLabel?.isHidden = true
        }
        if let frame = b.faceFrame, let sender = b.faceSender {
            let face = senderFace ?? {
                let made = HeadView(side: TextLayout.senderFace)
                made.isUserInteractionEnabled = false
                made.isAccessibilityElement = false
                made.accessibilityIdentifier = "chat.sender.face"
                contentView.addSubview(made)
                senderFace = made
                return made
            }()
            face.isHidden = false
            face.frame = frame
            face.configure(raw: sender.head, profile: sender.profile)
        } else {
            senderFace?.isHidden = true
        }
    }

    private init(standIn: Bool, style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        self.isStandIn = standIn
        self.shape = BubbleShapeView(standIn: standIn)
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        bubble.clipsToBounds = false
        contentView.addSubview(bubble)
        bubble.addSubview(shape)
        bubble.addSubview(mediaView)                                                               // [attachments]
        timeLabel.adjustsFontForContentSizeCategory = false
        bubble.addSubview(timeLabel)
        guard !standIn else {
            isUserInteractionEnabled = false
            isAccessibilityElement = false
            accessibilityElementsHidden = true
            return
        }
        mediaView.delegateProvider = { [weak self] in self?.delegate as? ChatMediaCellDelegate }
        peekTimeLabel.adjustsFontForContentSizeCategory = false
        peekTimeLabel.isUserInteractionEnabled = false
        peekTimeLabel.isAccessibilityElement = false
        peekTimeLabel.textAlignment = .right
        peekTimeLabel.alpha = 0
        contentView.addSubview(peekTimeLabel)
        showMore.addTarget(self, action: #selector(showMoreTapped), for: .touchUpInside)
        showMore.isHidden = true
        showMore.isAccessibilityElement = false   // the bubble offers it as a custom action
        showMoreLabel.isUserInteractionEnabled = false
        showMorePlate.isUserInteractionEnabled = false
        showMorePlate.clipsToBounds = true
        showMore.addSubview(showMorePlate)
        showMore.addSubview(showMoreLabel)
        PointerEffects.surface(showMore, capsule: true, host: showMorePlate)
        bubble.addSubview(showMore)
        bubble.addInteraction(UIContextMenuInteraction(delegate: self))
        let tap = UITapGestureRecognizer(target: self, action: #selector(tapped(_:)))
        tap.cancelsTouchesInView = false
        bubble.addGestureRecognizer(tap)
        bubble.isAccessibilityElement = true
        #if !targetEnvironment(macCatalyst)
        // Swipe to Reply: the Mac has Reply in the hold menu instead.
        replyPan.addTarget(self, action: #selector(replyPanned(_:)))
        replyGate.cell = self
        replyPan.delegate = replyGate
        contentView.addGestureRecognizer(replyPan)
        #else
        // [mac] Drag across a message's text to select part of it; ⌘C or the menu's Copy takes it, ⌘A takes the whole
        // message (Mac audit #11, ChatTextSelection.swift).
        textSelector = ChatTextSelector(host: bubble, owner: self, surfaces: { [weak self] in self?.blockViewsOnShow ?? [] },
                                        color: { [weak self] in self?.selectionColor ?? .clear })
        textSelector?.canReceive = { [weak self] touch in self?.replyShouldReceive(touch) ?? false }
        bubble.addInteraction(UIPointerInteraction(delegate: self))
        bubble.addGestureRecognizer(UIHoverGestureRecognizer(target: self, action: #selector(linkHover(_:))))
        bubble.addInteraction(UIDragInteraction(delegate: self))   // [mac] #19: a selection, or the message, drags out
        #endif
    }

    override convenience init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        self.init(standIn: false, style: style, reuseIdentifier: reuseIdentifier)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func configure(_ row: ChatRow, layout: RowLayout) {
        super.configure(row, layout: layout)
        guard case .bubble(let b) = layout.content, case .bubble(let spec) = row.kind else { return }
        mine = b.mine
        copyText = b.copyText
        spokenMarkdown = spec.markdown
        spokenSpeaker = spec.speaker
        bubble.frame = b.frame
        baseBubbleFrame = b.frame
        bubble.alpha = b.dimmed ? 0.6 : 1
        shape.frame = bubble.bounds
        shape.setFill(b.mine ? ChatPalette.meBubble : ChatPalette.botBubble, isReply: !b.mine)
        shape.key = b.shape
        let phoneOnly = b.blocks.count == 1 && b.blocks.contains { if case .phoneProposal = $0.block { true } else { false } }
        shape.isHidden = b.mediaOnly || phoneOnly                                                               // [attachments] the photos are the bubble
        let style = ChatStyleCache.shared.style(for: traitCollection.preferredContentSizeCategory)
        mediaView.configure(b, messageId: row.messageId, style: style)                        // [attachments]
        // Blocks
        while blockViews.count < b.blocks.count {
            let v = BlockView()
            if !isStandIn {
                let index = blockViews.count
                v.onToggleCode = { [weak self] in
                    guard let self else { return }
                    self.delegate?.chatCellToggleCode(rowId: self.rowId, block: index)
                }
                v.onExpandTable = { [weak self] table in self?.delegate?.chatCellOpenTable(table) }   // [transcript] L309
                v.onExpandMermaid = { [weak self] diagram in self?.delegate?.chatCellOpenMermaid(diagram) }
                v.onOpenLink = { [weak self] url in self?.delegate?.chatCellOpen(url: url) }           // [transcript] link chip
                v.onOpenVideo = { [weak self] url, ref, time in self?.delegate?.chatCellOpenVideo(url: url, ref: ref, startTime: time) }
            }
            bubble.insertSubview(v, belowSubview: timeLabel)
            blockViews.append(v)
        }
        // A reply taller than the screen draws only the text near it: the screen's rect in the bubble, worked out for
        // this reply (a block view's rect from the reply it showed before culled a table's every cell, owner
        // 2026-11-17). The table's `willDisplay` and scrolling keep it current after this.
        let window: CGRect? = isStandIn ? nil : {
            var view = superview
            while let v = view, !(v is UITableView) { view = v.superview }
            guard let table = view as? UITableView, layout.height > table.bounds.height else { return nil }
            return table.convert(table.bounds, to: bubble)
        }()
        for (i, v) in blockViews.enumerated() {
            if i < b.blocks.count {
                v.isHidden = false
                v.configure(b.blocks[i], mine: b.mine, window: window, rowID: row.id, scope: row.scope)
                v.setStreaming(!isStandIn && spec.streaming && !b.mine, key: "\(row.id):\(i)")
            } else {
                v.isHidden = true
                v.setStreaming(false, key: "")
            }
        }
        if let time = b.timeText {
            timeLabel.isHidden = false          // [desktoplook] the layout leaves the time out where the look has none
            timeLabel.attributedText = NSAttributedString(string: time, attributes: [
                .font: style.time,
                // [attachments] over a photo-only bubble the time is white in its dim capsule
                .foregroundColor: b.timeCapsule != nil ? UIColor.white : (b.mine ? ChatPalette.meTime : ChatPalette.label2),
            ])
            timeLabel.frame = b.timeFrame
        } else {
            timeLabel.isHidden = true
        }
        if isStandIn {
            configureSender(b, style: style)
            configureMemo(b, row: row, speaker: spec.speaker)
            return
        }
        messageTime = (!spec.streaming && b.timeText == nil) ? spec.time.map(ChatRowBuilder.clock) : nil
        if messageTime != nil {
            peekTimeLabel.isHidden = false
            peekTimeFontSize = style.time.pointSize
            peekTimeDirty = true
            if peekTimeLabel.alpha > 0.001 || peekProgress > 0.001 {
                ensurePeekTimeReady()
                layoutPeekTime()
            }
        } else {
            peekTimeLabel.isHidden = true
            peekTimeLabel.alpha = 0
            peekTimeDirty = false
        }
        if let frame = b.showMoreFrame {
            showMore.isHidden = false
            showMore.frame = frame
            // Caption 2 semibold, 10 pt in, its line 5 pt above the bubble's bottom (beside the time).
            var showMoreLook: [NSAttributedString.Key: Any] = [
                .font: style.timeBold, .foregroundColor: b.mine ? ChatPalette.meTime : ChatPalette.tintText,
            ]
            // [a11y] Button Shapes: a text-only button is underlined, as the system does for its own plain buttons.
            if HQAccessibility.buttonShapes { showMoreLook[.underlineStyle] = NSUnderlineStyle.single.rawValue }
            showMoreLabel.attributedText = NSAttributedString(string: "Show More", attributes: showMoreLook)
            let lineH = style.timeLineHeight
            showMoreLabel.frame = CGRect(x: dp(10), y: frame.height - ChatMetrics.timeBottom - lineH, width: max(0, frame.width - dp(20)), height: lineH)
            let wordsW = min(showMoreLabel.frame.width, ceil(showMoreLabel.attributedText?.size().width ?? 0))
            showMorePlate.frame = CGRect(x: 10 - 6, y: showMoreLabel.frame.minY - dp(2), width: wordsW + 12, height: lineH + dp(4))
            showMorePlate.layer.cornerRadius = showMorePlate.frame.height / 2
        } else {
            showMore.isHidden = true
        }
        configureSender(b, style: style)   // [groups]
        // VoiceOver: "You said:" / "<Bot> said:" once per message (spec 03 §10), then the text.
        // [transcript] A reply is read as its words, not its Markdown (docs/spec/3x-transcript.md §9.1, L300).
        // [perf] Label, value (`Calendar`/`DateFormatter`), and custom actions (file link scans) are built lazily only
        // when an accessibility client or test asks, not on every scroll dequeue or streaming frame.
        bubble.spoken = { [weak self] in self?.spokenLabel() }
        let pending = spec.pending
        let valueDate = spec.time ?? spec.spokenTime
        let fallbackTimeText = b.timeText
        let valueBuilder: () -> String? = {
            pending ? "Sending" : valueDate.map(Self.spokenWhen) ?? fallbackTimeText
        }
        bubble.spokenValue = valueBuilder
        let hasShowMore = b.showMoreFrame != nil
        let capturedRowId = row.id
        let isStreaming = spec.streaming
        let actionsBuilder: () -> [UIAccessibilityCustomAction] = { [weak self] in
            guard let self else { return [] }
            let files = (isStreaming && !HQAccessibility.voiceOver) ? [] : self.fileActions(b)
            var actions: [UIAccessibilityCustomAction] = []
            if hasShowMore {
                actions.append(UIAccessibilityCustomAction(name: "Show More") { [weak self] _ in self?.showMoreTapped(); return true })
            }
            if self.delegate?.chatCellCanReply(rowId: capturedRowId) == true {
                actions.append(UIAccessibilityCustomAction(name: "Reply") { [weak self] _ in
                    guard let self else { return false }
                    self.delegate?.chatCellReply(rowId: self.rowId)
                    return true
                })
            }
            actions.append(contentsOf: files)
            actions.append(self.messageActionsAction())
            return actions
        }
        bubble.spokenActions = actionsBuilder
        // [attachments] one element per photo and file, then the words (spec §7.3)
        let controls = blockViews.filter { !$0.isHidden }.flatMap(\.accessibleControls)
        if mediaView.hasContent || !controls.isEmpty {
            bubble.isAccessibilityElement = false
            let media = mediaView.hasContent ? mediaView.accessibleViews : []
            // [transcript] A bubble with photos or files is a container, and a container's custom actions are never
            // offered: each element VoiceOver can land on carries "Message actions" itself.
            for view in media {
                let own = (view.accessibilityCustomActions ?? []).filter { $0.name != MessageActionsSheet.name }
                view.accessibilityCustomActions = own + [messageActionsAction()]
            }
            var elements: [Any] = media
            if !b.blocks.isEmpty {
                let element = textElement ?? SpokenLabelElement(accessibilityContainer: bubble)
                textElement = element
                element.spoken = { [weak self] in self?.spokenLabel() }
                element.spokenValue = valueBuilder
                element.spokenActions = actionsBuilder
                // A page card is its own button: the words leave its block out, or a touch on the card (VoiceOver's,
                // a UI test's) finds the words first. A card alone keeps the frame but comes after the card.
                let words = zip(b.blocks, blockViews).filter { !$1.showsStandaloneCard }.map(\.0.frame)
                element.accessibilityFrameInContainerSpace = (words.isEmpty ? b.blocks.map(\.frame) : words).reduce(CGRect.null) { $0.union($1) }
                if words.isEmpty {
                    elements += controls
                    if !phoneOnly { elements.append(element) }
                } else {
                    elements.append(element)
                    elements += controls
                }
            } else {
                elements += controls
            }
            bubble.accessibilityElements = elements
        } else {
            bubble.isAccessibilityElement = true
            bubble.accessibilityElements = nil
        }
        configureMemo(b, row: row, speaker: spec.speaker)   // VOICE
        #if targetEnvironment(macCatalyst)
        textSelector?.refresh()   // [mac] a selection in this row draws again on the new pieces
        #endif
    }

    /// A bubble's time for VoiceOver: the clock today, the day separator's words before that ("Yesterday 9:14 AM").
    static func spokenWhen(_ date: Date) -> String {
        Calendar.autoupdatingCurrent.isDateInToday(date) ? ChatRowBuilder.clock(date) : ChatRowBuilder.dayLabel(date, now: Date())
    }

    /// "Open day-trips.md" for each file a reply names (`FileLinks`), then "Open example.com" for each web link in its
    /// words: the taps VoiceOver can't make (the bubble is one element, so a link inside a sentence had no way in).
    private func fileActions(_ b: BubbleLayout) -> [UIAccessibilityCustomAction] {
        var seen = Set<URL>()
        var actions: [UIAccessibilityCustomAction] = []
        var web: [UIAccessibilityCustomAction] = []
        for placed in b.blocks {
            let text: NSAttributedString
            switch placed.block {
            case .text(let s), .quote(let s, _): text = s
            default: continue
            }
            text.enumerateAttribute(.chatLink, in: NSRange(location: 0, length: text.length)) { value, _, _ in
                guard let url = value as? URL, seen.insert(url).inserted else { return }
                if let proposal = PhoneProposal.parse(url) {   // [phone-calls] an agent's call proposal
                    actions.append(UIAccessibilityCustomAction(name: "Call \(proposal.name ?? phoneShown(proposal.to))") { [weak self] _ in
                        self?.delegate?.chatCellOpen(url: url)
                        return true
                    })
                    return
                }
                guard let path = FileLinks.path(fromLink: url) ?? MarkdownMedia.ref(fromLink: url)?.attachment.gatewayPath else {
                    guard ["http", "https"].contains(url.scheme?.lowercased() ?? "") else { return }
                    // Two links to one site are told apart by their address.
                    var site = url.host() ?? url.absoluteString
                    if web.contains(where: { $0.name == "Open \(site)" }) {
                        site = url.absoluteString.replacingOccurrences(of: #"^https?://"#, with: "", options: .regularExpression)
                    }
                    web.append(UIAccessibilityCustomAction(name: "Open \(site)") { [weak self] _ in
                        self?.delegate?.chatCellOpen(url: url)
                        return true
                    })
                    return
                }
                let name = FileLinks.place(path).name ?? (path as NSString).lastPathComponent
                actions.append(UIAccessibilityCustomAction(name: "Open \(name)") { [weak self] _ in
                    self?.delegate?.chatCellOpen(url: url)
                    return true
                })
            }
        }
        return actions + web
    }

    /// [transcript] "Message actions" opens the hold menu's items without the hold (docs/spec/3x-transcript.md §9.2,
    /// L366): VoiceOver's custom action, and Control-Return on a keyboard.
    private func messageActionsAction() -> UIAccessibilityCustomAction {
        UIAccessibilityCustomAction(name: MessageActionsSheet.name) { [weak self] _ in self?.openMessageActions() ?? false }
    }

    @discardableResult
    func openMessageActions() -> Bool {
        guard let menu = delegate?.chatCellMenu(rowId: rowId, source: bubble) else { return false }
        return MessageActionsSheet.present(menu, from: bubble)
    }

    /// The names of the custom actions on every element VoiceOver can land on in this bubble (tests and the DEBUG probe).
    var accessibilityActionNamesByElement: [[String]] {
        if bubble.isAccessibilityElement { return [(bubble.accessibilityCustomActions ?? []).map(\.name)] }
        return (bubble.accessibilityElements ?? []).map { ($0 as? NSObject)?.accessibilityCustomActions?.map(\.name) ?? [] }
    }

    /// The bubble's VoiceOver label, "<speaker> said: <words>", made from the current content (memoized on it).
    func spokenLabel() -> String {
        if let c = spokenCache, c.source == copyText, c.markdown == spokenMarkdown, c.speaker == spokenSpeaker { return c.label }
        #if DEBUG
        Self.spokenBuilds += 1
        #endif
        // [attachments] a reply's picture is read by its name, not its path (docs/spec/1x-attachments.md §7.5)
        // [phone-calls] a call proposal is read as the bubble draws it: "Call <number>. <goal>"
        let spoken = spokenMarkdown ? (mine ? UserMarkdown.spoken(copyText) : SpokenMarkdown.plain(MediaTags.forSpeech(PhoneProposal.spoken(copyText)))) : copyText
        let label = spokenSpeaker.map { "\($0) said: " + spoken } ?? spoken
        spokenCache = (copyText, spokenMarkdown, spokenSpeaker, label)
        return label
    }

    /// VOICE: a memo bubble draws its audio message; its parts are separate VoiceOver elements.
    private func configureMemo(_ b: BubbleLayout, row: ChatRow, speaker: String?) {
        guard let geometry = b.memo else {
            // (VoiceOver elements for a non-memo bubble were set above, with its photos and files.)
            memoView?.isHidden = true
            memoView?.reset()
            return
        }
        let view = memoView ?? {
            let made = MemoBubbleView()
            bubble.insertSubview(made, belowSubview: timeLabel)
            memoView = made
            return made
        }()
        view.isHidden = false
        view.frame = bubble.bounds
        view.onToggleMore = { [weak self] in
            guard let self else { return }
            self.delegate?.chatCellToggle(rowId: self.rowId)
        }
        view.configure(geometry, scope: row.scope, speaker: speaker)
        bubble.isAccessibilityElement = false
        bubble.accessibilityElements = [view]
        // [transcript] The memo's own elements carry "Message actions" too (the bubble is their container).
        for element in (view.accessibilityElements as? [NSObject]) ?? [view] {
            let own = (element.accessibilityCustomActions ?? []).filter { $0.name != MessageActionsSheet.name }
            element.accessibilityCustomActions = own + [messageActionsAction()]
        }
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        settleReply(animated: false)
        peekProgress = 0
        peekTimeLabel.alpha = 0
        #if targetEnvironment(macCatalyst)
        bubbleHovered = false
        #endif
        for v in blockViews { v.setStreaming(false, key: "") }
        mediaView.prepareForReuse()                                                                // [attachments]
        for v in blockViews { v.prepareForReuse() }
        timeLabel.alpha = 1
        #if targetEnvironment(macCatalyst)
        endSelection()
        #endif
    }

    /// [attachments] The link came back: failed photos in this bubble try again (spec 1x §7.4).
    func retryFailedMedia() { mediaView.retryFailedAfterReconnect() }

    override func updateWindowRect(in table: UITableView) {
        for v in blockViews where !v.isHidden {
            v.setWindowRect(table.convert(table.bounds, to: v))
        }
    }

    // MARK: Send lift (spec 06 §5.2)

    /// Where a bubble's text is drawn inside the row (its first block's visible text area), top-down row coordinates.
    static func textBox(_ b: BubbleLayout) -> CGRect? {
        guard let block = b.blocks.first else { return nil }
        return CGRect(x: b.frame.minX + block.frame.minX + block.textFrame.minX, y: b.frame.minY + block.frame.minY + block.textFrame.minY,
                      width: block.textFrame.width, height: block.textFrame.height)
    }

    /// The lift's stand-in: this row drawn upright, outside the table, in `host` above `sibling` (the composer). Added
    /// before it is configured, so its colours and fonts resolve with the screen's traits.
    static func liftStandIn(_ row: ChatRow, layout: RowLayout, width: CGFloat, host: UIView, above sibling: UIView) -> ChatBubbleCell {
        let cell = ChatBubbleCell(standIn: true, style: .default, reuseIdentifier: nil)
        cell.contentView.transform = .identity
        cell.frame = CGRect(x: 0, y: 0, width: width, height: layout.height)
        host.insertSubview(cell, aboveSubview: sibling)
        cell.contentView.frame = cell.bounds
        cell.configure(row, layout: layout)
        return cell
    }

    private var revealMask: CAShapeLayer?

    /// Clips the bubble to its box inset by `insets` (negative = beyond it), round 18; nil shows it whole. The bubble
    /// opens out from a tight shape around its text to its own (its tail and time included). Once all insets reach
    /// `<= 0`, the mask is removed immediately to eliminate offscreen GPU mask passes for the rest of the lift.
    func setReveal(_ insets: UIEdgeInsets?) {
        guard let insets, insets.top > 0.25 || insets.left > 0.25 || insets.bottom > 0.25 || insets.right > 0.25 else {
            if bubble.layer.mask != nil { bubble.layer.mask = nil }
            revealMask = nil
            return
        }
        let mask = revealMask ?? CAShapeLayer()
        revealMask = mask
        let rect = bubble.bounds.inset(by: insets)
        let r = max(0, min(ChatMetrics.bubbleRadius, rect.height / 2, rect.width / 2))
        CATransaction.begin(); CATransaction.setDisableActions(true)
        mask.frame = bubble.bounds
        mask.path = r > 0
            ? CGPath(roundedRect: rect, cornerWidth: r, cornerHeight: r, transform: nil)
            : CGPath(rect: rect, transform: nil)
        if bubble.layer.mask !== mask { bubble.layer.mask = mask }
        CATransaction.commit()
    }

    /// The bubble's box inside the row.
    var bubbleFrame: CGRect { bubble.frame }

    // MARK: Find in chat

    /// Marks the find query's occurrences in the bubble's text (nil clears them); `current` counts across its blocks.
    func setFind(_ highlight: ChatFindHighlight?) {
        var seen = 0
        for v in blockViews where !v.isHidden {
            let local = highlight?.current.map { $0 - seen }
            seen += v.setFind(highlight?.query, current: local.flatMap { $0 >= 0 ? $0 : nil })
        }
        for v in blockViews where v.isHidden { v.setFind(nil, current: nil) }
    }

    /// The current match's box in the row (top-down, the row's own coordinates), if this bubble holds it.
    func currentFindRect() -> CGRect? {
        for v in blockViews where !v.isHidden {
            if let rect = v.currentFindRect() { return v.convert(rect, to: contentView) }
        }
        return nil
    }

    @objc private func showMoreTapped() {
        Haptics.play(.selection)
        delegate?.chatCellToggle(rowId: rowId)
    }

    @objc private func tapped(_ gr: UITapGestureRecognizer) {
        #if targetEnvironment(macCatalyst)
        // A click puts a selection away (a click on this message's text makes it the one ⌘A selects).
        if let active = ChatTextSelector.active, active.hasSelection { active.clear(); return }
        #endif
        for v in blockViews where !v.isHidden {
            let p = gr.location(in: v)
            if v.bounds.contains(p), let url = v.link(at: p) {
                delegate?.chatCellOpen(url: url)
                return
            }
        }
        // Inline code and code cards copy with one tap (Telegram's monospace spans); a link above wins.
        for v in blockViews where !v.isHidden {
            let p = gr.location(in: v)
            if v.bounds.contains(p), let text = v.copyable(at: p) {
                ChatTapCopy.copy(text, from: v)
                return
            }
        }
        // [transcript] A tap on a table opens it on the Table page.
        for v in blockViews where !v.isHidden {
            if v.expandTableIfHit(gr.location(in: v)) { return }
        }
        #if targetEnvironment(macCatalyst)
        if onText(gr.location(in: bubble)) { textSelector?.focus() }   // [mac] #11: ⌘A now selects this message
        #endif
    }

    // MARK: [mac] Selecting text with the mouse

    #if targetEnvironment(macCatalyst)
    /// Mac audit 2026-11-02 #11: the drag, the spots and Copy (ChatTextSelection.swift).
    private var textSelector: ChatTextSelector?

    /// What is selected, as plain words; nil with nothing selected.
    var selectedText: String? { textSelector?.selectedText }

    /// The highlight: the theme's tint under a reply's words (as iOS's own selection), white under yours (your bubble
    /// is often the tint itself).
    private var selectionColor: UIColor { Self.selectionColor(mine: mine, desktopLook: ThemeTable.desktopLook) }

    /// In the Desktop Look your box is the skin's pale user colour, never the tint, so your words take the reply's
    /// highlight too: the white read as a grey, stuck selection there (Mac polish #74).
    static func selectionColor(mine: Bool, desktopLook: Bool) -> UIColor {
        // [paper-ink] Your words' own ink at 35 %: white on a tint bubble as before, dark on Paper's light box.
        mine && !desktopLook ? ChatPalette.meText.withAlphaComponent(0.32) : DesktopFrost.tint(ChatPalette.tint)
    }

    /// The point (bubble coordinates) is on the message's words.
    private func onText(_ point: CGPoint) -> Bool {
        visiblePieces().contains { $0.convert($0.bounds, to: bubble).contains(point) }
    }

    /// [mac] Stress test 2026-10-28 #19: the point (bubble coordinates) is on the selected words.
    private func inSelection(_ point: CGPoint) -> Bool { textSelector?.isOnSelection(point) ?? false }

    /// [mac] Stress test 2026-10-28 #19: what a drag out of the bubble carries, as in Messages and Mail: the selected
    /// words from a press on them, the whole message from a press off its text (the bubble's edge, its time). A press
    /// on unselected text selects instead (`ChatTextSelector`); photos and files drag on their own (`BubbleMediaView`).
    func dragInteraction(_ interaction: UIDragInteraction, itemsForBeginning session: UIDragSession) -> [UIDragItem] {
        let point = session.location(in: bubble)
        let text: String?
        if inSelection(point) {
            text = selectedText
        } else if onText(point) {
            text = nil
        } else {
            text = copyText.isEmpty ? nil : copyText
        }
        guard let text else { return [] }
        AppLog.trace("chatui", "message drag started (\(text.count) chars)")
        return [UIDragItem(itemProvider: NSItemProvider(object: text as NSString))]
    }

    private func visiblePieces() -> [TextDrawView] { blockViews.filter { !$0.isHidden }.flatMap(\.drawnPieces) }

    func endSelection() { textSelector?.clear() }

    #if DEBUG
    var debugIsReply: Bool { !mine && !visiblePieces().isEmpty }
    var debugSelector: ChatTextSelector? { textSelector }
    var debugBubble: UIView { bubble }
    var debugBlocks: [BlockView] { blockViewsOnShow }

    /// The Mac tour: selects from near the start of the text to partway through its last piece, as a drag would.
    func debugSelect() {
        let pieces = visiblePieces()
        guard let first = pieces.first, let last = pieces.last, let textSelector else { return }
        let from = first.convert(CGPoint(x: dp(2), y: dp(4)), to: bubble)
        let to = last.convert(CGPoint(x: last.bounds.width * 0.6, y: last.bounds.height - dp(4)), to: bubble)
        guard textSelector.begin(at: from) else { return }
        textSelector.move(to: to)
        if textSelector.hasSelection { becomeFirstResponder() }
    }
    #endif

    /// The cell holds the keyboard while its message has a selection or was the last clicked (for ⌘A).
    override var canBecomeFirstResponder: Bool { textSelector?.isActive ?? false }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(copy(_:)) { return selectedText != nil }
        if action == #selector(selectAll(_:)) { return textSelector?.isActive ?? false }
        return super.canPerformAction(action, withSender: sender)
    }

    override func copy(_ sender: Any?) { textSelector?.copySelection() }

    override func selectAll(_ sender: Any?) { textSelector?.selectAll() }

    override func resignFirstResponder() -> Bool {
        let resigned = super.resignFirstResponder()
        // The inline reply field must not lose its bar when it takes the keyboard from this cell.
        if resigned, SelectionQuoteBar.current == nil { textSelector?.clear(resign: false) }
        return resigned
    }
    #endif

    // MARK: Swipe to Reply

    private let replyPan = UIPanGestureRecognizer()
    /// The pan's own delegate: the cell is already its table's gesture delegate, and UIKit's super doesn't answer these.
    private let replyGate = ReplySwipeGate()
    /// The arrow at the screen edge that the row uncovers as it slides, made on first use. It sits in
    /// the cell (which stays put), not the sliding contentView, so it is always on screen.
    private var replyIcon: UIView?
    /// Active swipe direction for the current pull (`+1` right, `-1` left).
    private var replyDirection: CGFloat = 1
    /// Past the threshold: letting go begins the reply (the haptic marks each crossing).
    private var replyArmed = false
    private static let replyThreshold: CGFloat = 72
    private static let replyIconSide: CGFloat = MacIdiom.pt(34)

    /// The row slid `dx` (≥ 0) along `replyDirection`, finger for finger. It shifts the contentView's bounds, not its
    /// transform: the cell re-lays out its contentView's frame on every pass, which wipes out a transform translation.
    private func setReplyOffset(_ dx: CGFloat) {
        slideLeft = -dx * replyDirection
        guard let icon = replyIcon else { return }
        // Grows and slides in from the uncovered edge as the pull nears the threshold, then pops and fills once armed.
        let progress = min(1, dx / Self.replyThreshold)
        let scale = replyArmed ? 1.12 : 0.5 + 0.5 * progress
        icon.alpha = progress
        icon.transform = CGAffineTransform(scaleX: scale, y: -scale)
            .translatedBy(x: -replyDirection * (1 - progress) * 24, y: 0)
    }

    private func setReplyArmedLook(_ armed: Bool) {
        (replyIcon as? ReplyArrowView)?.armed = armed
    }

    private func settleReply(animated: Bool) {
        replyArmed = false
        guard slideLeft != 0 || replyIcon?.alpha ?? 0 > 0 else { return }
        let back = { self.setReplyOffset(0) }
        if animated && !HQMotion.reduced {
            UIView.animate(withDuration: 0.4, delay: 0, usingSpringWithDamping: 0.78, initialSpringVelocity: 0,
                           options: [.allowUserInteraction, .beginFromCurrentState], animations: back) { _ in
                self.setReplyArmedLook(false)
            }
        } else {
            back()
            setReplyArmedLook(false)
        }
    }

    /// The arrow at the uncovered edge, level with the finger (made on first use), at rest before the pull.
    private func placeReplyIcon(fingerY: CGFloat, direction: CGFloat) {
        replyDirection = direction
        let side = Self.replyIconSide
        let icon = replyIcon ?? {
            let made = ReplyArrowView(side: side)
            made.isAccessibilityElement = false
            made.accessibilityIdentifier = "chat.swipe-reply"
            // Under the sliding row, so the row uncovers it.
            insertSubview(made, belowSubview: contentView)
            replyIcon = made
            return made
        }()
        setReplyArmedLook(false)
        // At the uncovered edge, level with the finger but kept on the bubble (a tall reply may be mostly off
        // screen). The cell is flipped with its table, so the icon is flipped back (in setReplyOffset).
        icon.transform = .identity
        let frame = bubble.convert(bubble.bounds, to: self)
        let y = min(max(fingerY, frame.minY + side / 2), frame.maxY - side / 2)
        let x = direction < 0 ? bounds.width - max(safeAreaInsets.right, 0) - 20 - side : max(safeAreaInsets.left, 0) + 20
        icon.frame = CGRect(x: x, y: y - side / 2, width: side, height: side)
        replyArmed = false
        setReplyOffset(0)
    }

    #if DEBUG
    /// [glass-phone] Screenshots: the row held `pull` points along its reply swipe direction (armed past 72 pt).
    func debugHoldReplySwipe(pull: CGFloat) {
        placeReplyIcon(fingerY: bubble.convert(CGPoint(x: 0, y: bubble.bounds.midY), to: self).y,
                       direction: ReplySwipe.direction(mine: mine))
        replyArmed = pull >= Self.replyThreshold
        setReplyArmedLook(replyArmed)
        setReplyOffset(pull)
    }
    var debugIsMine: Bool { mine }
    #endif

    @objc private func replyPanned(_ gr: UIPanGestureRecognizer) {
        switch gr.state {
        case .began:
            let dir = ReplySwipe.activeDirection(mine: mine, velocityX: gr.velocity(in: self).x)
                ?? ReplySwipe.activeDirection(mine: mine, velocityX: gr.translation(in: self).x)
                ?? ReplySwipe.direction(mine: mine)
            placeReplyIcon(fingerY: gr.location(in: self).y, direction: dir)
        case .changed:
            // The whole row follows the thumb, all the way off the screen if it's pulled that far.
            let pull = ReplySwipe.pull(direction: replyDirection, translationX: gr.translation(in: self).x, width: bounds.width)
            let armed = pull >= Self.replyThreshold
            if armed != replyArmed {
                replyArmed = armed
                setReplyArmedLook(armed)
                if armed { Haptics.play(.medium) }
                if !HQMotion.reduced {
                    UIView.animate(withDuration: HQMotion.pane, delay: 0, usingSpringWithDamping: 0.55, initialSpringVelocity: 0,
                                   options: [.allowUserInteraction, .beginFromCurrentState]) { self.setReplyOffset(pull) }
                    break
                }
            }
            setReplyOffset(pull)
        case .ended:
            let reply = replyArmed
            settleReply(animated: true)
            if reply { delegate?.chatCellReply(rowId: rowId) }
        default:
            settleReply(animated: true)
        }
    }

    /// The enclosing navigation controller (so swipe-to-reply yields if an interactive Back pop is already active).
    private var owningNavigationController: UINavigationController? {
        var responder: UIResponder? = next
        while let current = responder {
            if let nav = current as? UINavigationController { return nav }
            if let vc = current as? UIViewController, let nav = vc.navigationController { return nav }
            responder = current.next
        }
        return nil
    }

    /// On the bubble only: blank transcript space keeps Back swipe and timestamp peek, vertical drags keep scrolling.
    fileprivate func replyShouldBegin() -> Bool {
        if let nav = owningNavigationController {
            let active: Set<UIGestureRecognizer.State> = [.began, .changed]
            if let pop = nav.interactivePopGestureRecognizer, active.contains(pop.state) { return false }
            if let contentPop = nav.interactiveContentPopGestureRecognizer, active.contains(contentPop.state) { return false }
        }
        let location = replyPan.location(in: self)
        let translation = replyPan.translation(in: self)
        return claimsReplySwipe(at: CGPoint(x: location.x - translation.x, y: location.y - translation.y),
                                velocity: replyPan.velocity(in: self))
    }

    /// Timestamp peek uses the same eligibility and hit region so the recognizers cannot claim the same drag.
    func claimsReplySwipe(at point: CGPoint, velocity: CGPoint) -> Bool {
        ReplySwipe.canBegin(mine: mine, velocity: velocity,
                            insideBubble: bubble.bounds.contains(convert(point, to: bubble)),
                            canReply: delegate?.chatCellCanReply(rowId: rowId) == true,
                            windowX: convert(point, to: window).x,
                            safeLeading: window?.safeAreaInsets.left ?? 0)
    }

    /// A code block or table that scrolls sideways keeps its own drag; the narrow leading strip belongs to edge Back.
    fileprivate func replyShouldReceive(_ touch: UITouch) -> Bool {
        #if !targetEnvironment(macCatalyst)
        if let window, touch.location(in: window).x <= window.safeAreaInsets.left + ReplySwipe.leadingEdgeMargin {
            return false
        }
        #endif
        guard bubble.bounds.contains(touch.location(in: bubble)) else { return false }
        var view = touch.view
        while let v = view, v !== contentView {
            if let scroll = v as? UIScrollView, scroll.contentSize.width > scroll.bounds.width + 1 { return false }
            if v is UISlider { return false }
            view = v.superview
        }
        return true
    }

    /// Yields to screen-edge gestures (interactive edge Back and the right-edge chats drawer),
    /// while letting eligible bubble swipes take precedence over full-width content Back swipe.
    fileprivate func replyShouldRequireFailure(of other: UIGestureRecognizer) -> Bool {
        if let nav = owningNavigationController {
            if other === nav.interactiveContentPopGestureRecognizer { return false }
            if other === nav.interactivePopGestureRecognizer { return true }
        }
        return other is UIScreenEdgePanGestureRecognizer
    }

    /// Takes precedence over full-width content Back swipe when a swipe starts on an eligible bubble.
    fileprivate func replyShouldBeRequiredToFail(by other: UIGestureRecognizer) -> Bool {
        guard let nav = owningNavigationController,
              other === nav.interactiveContentPopGestureRecognizer,
              other !== nav.interactivePopGestureRecognizer else { return false }
        return true
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
        // [transcript] A link or a link chip under the finger gets the link's own menu; anywhere else, the message's.
        for v in blockViews where !v.isHidden {
            let p = bubble.convert(location, to: v)
            if v.bounds.contains(p), let url = v.heldLink(at: p), let menu = delegate?.chatCellLinkMenu(url: url, source: bubble) {
                return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { _ in menu }
            }
        }
        #if targetEnvironment(macCatalyst)
        // [mac] With part of the message selected, Copy Selection takes that part, ahead of the message's own menu.
        if let selected = selectedText {
            let copy = UIAction(title: "Copy Selection", image: UIImage(systemName: "text.cursor")) { _ in
                UIPasteboard.general.string = selected
                Haptics.play(.success)
            }
            copy.accessibilityIdentifier = "selection.copy"
            let rest = delegate?.chatCellMenu(rowId: rowId, source: bubble)
            rest.map(ChatTextSelector.nameWholeCopy)   // its own Copy reads "Copy Message" beside it (Mac audit #11)
            return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { _ in
                UIMenu(children: [copy] + (rest.map { [UIMenu(options: .displayInline, children: $0.children)] } ?? []))
            }
        }
        #endif
        let text = copyText
        // MENUS (spec 1x §9): the whole message's menu (Copy, Share, Select Text, Show/Hide Steps) when the screen
        // offers one; otherwise Copy plus [activity] Show / Hide Steps on a reply (docs/spec/1x-activity.md §10.5).
        let menu = delegate?.chatCellMenu(rowId: rowId, source: bubble)
        var extra = mine || menu != nil ? [] : ((delegate as? ChatCellMenuExtending)?.chatCellMenuItems(rowId: rowId) ?? [])
        // [mac] Stress test 2026-10-28 #16: Swipe to Reply's menu twin in this short menu too (the Mac has no swipe).
        if menu == nil, delegate?.chatCellCanReply(rowId: rowId) == true {
            let id = rowId
            let reply = UIAction(title: "Reply", image: UIImage(systemName: "arrowshape.turn.up.left")) { [weak self] _ in
                self?.delegate?.chatCellReply(rowId: id)
            }
            reply.accessibilityIdentifier = "message.reply"
            extra.insert(reply, at: 0)
        }
        return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { _ in
            menu ?? UIMenu(children: [UIAction(title: "Copy", image: UIImage(systemName: "doc.on.doc")) { _ in
                UIPasteboard.general.string = text
                Haptics.play(.success)
            }] + extra)
        }
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration,
                                highlightPreviewForItemWithIdentifier identifier: any NSCopying) -> UITargetedPreview? {
        preview()
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configuration: UIContextMenuConfiguration,
                                dismissalPreviewForItemWithIdentifier identifier: any NSCopying) -> UITargetedPreview? {
        preview()
    }

    private func preview() -> UITargetedPreview {
        let params = UIPreviewParameters()
        params.backgroundColor = .clear
        if let path = shape.shapeLayer.path { params.visiblePath = UIBezierPath(cgPath: path) }
        return UITargetedPreview(view: bubble, parameters: params)
    }
}

/// Shared routing for reply and timestamp gestures: swipe right on any message (or left on your own) to quote it.
enum ReplySwipe {
    /// Leading strip reserved for iOS's interactive edge Back swipe before a bubble swipe can claim Reply.
    static let leadingEdgeMargin: CGFloat = 20

    static func direction(mine: Bool) -> CGFloat { 1 }

    /// Active direction (`+1` right, `-1` left) for a drag with horizontal velocity `velocityX`, or `nil` if unsupported.
    static func activeDirection(mine: Bool, velocityX: CGFloat) -> CGFloat? {
        if velocityX > 0 { return 1 }
        if mine && velocityX < 0 { return -1 }
        return nil
    }

    static func pull(direction: CGFloat, translationX: CGFloat, width: CGFloat) -> CGFloat {
        min(max(0, translationX * direction), width)
    }

    static func pull(mine: Bool, translationX: CGFloat, width: CGFloat) -> CGFloat {
        pull(direction: direction(mine: mine), translationX: translationX, width: width)
    }

    static func canBegin(mine: Bool, velocity: CGPoint, insideBubble: Bool, canReply: Bool,
                         windowX: CGFloat, safeLeading: CGFloat = 0) -> Bool {
        guard insideBubble && canReply && windowX > safeLeading + leadingEdgeMargin,
              activeDirection(mine: mine, velocityX: velocity.x) != nil else { return false }
        return abs(velocity.x) > abs(velocity.y) * 1.5
    }

    static func canPeek(velocity: CGPoint, claimsReply: Bool) -> Bool {
        !claimsReply && velocity.x < -40 && abs(velocity.x) > abs(velocity.y) * 1.6
    }
}

/// [glass-phone] Swipe to Reply's arrow: a small native glass circle like the house's other glass circles (the jump
/// button), untinted while pulling and the accent's tinted glass once armed (owner 2026-10-30: more Liquid Glass). The
/// cell fades and scales this holder, never the glass itself. The Desktop Look has no glass: there it is today's flat
/// circle (Fill 3, the accent once armed), drawn here, so ThemeChrome leaves the glass alone.
final class ReplyArrowView: UIView {
    private let glass = UIVisualEffectView()
    private let arrow = UIImageView(image: UIImage(systemName: "arrowshape.turn.up.left.fill",
                                                   withConfiguration: UIImage.SymbolConfiguration(textStyle: .subheadline, scale: .medium)))
    var armed = false { didSet { if armed != oldValue { applyLook() } } }

    init(side: CGFloat) {
        super.init(frame: CGRect(x: 0, y: 0, width: side, height: side))
        isUserInteractionEnabled = false
        DesktopLayout.keepOwnLook(glass)
        glass.cornerConfiguration = .capsule()
        addSubview(glass)
        arrow.contentMode = .center
        addSubview(arrow)
        layer.cornerRadius = side / 2
        applyLook()
        registerForTraitChanges([ThemeGenerationTrait.self]) { (view: ReplyArrowView, _) in view.applyLook() }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func layoutSubviews() {
        super.layoutSubviews()
        glass.frame = bounds
        arrow.frame = bounds
        layer.cornerRadius = bounds.width / 2
    }

    /// Whether the circle is glass now, and tinted (tests).
    var isGlass: Bool { glass.effect is UIGlassEffect }
    var glassTint: UIColor? { (glass.effect as? UIGlassEffect)?.tintColor }

    private func applyLook() {
        if Theme.isDesktop {
            if glass.effect != nil { glass.effect = nil }
            glass.isHidden = true
            backgroundColor = armed ? ChatPalette.tint : ChatPalette.fill3
        } else {
            // Not interactive: the arrow is never touched, the finger is on the row.
            let effect = UIGlassEffect(style: .regular)
            if armed { effect.tintColor = ChatPalette.tint }
            glass.isHidden = false
            glass.effect = effect
            backgroundColor = nil
        }
        arrow.tintColor = armed ? ChatPalette.onTint : ChatPalette.label2
    }
}

/// Swipe to Reply's gesture delegate, kept apart from the cell.
private final class ReplySwipeGate: NSObject, UIGestureRecognizerDelegate {
    weak var cell: ChatBubbleCell?

    func gestureRecognizerShouldBegin(_ gr: UIGestureRecognizer) -> Bool { cell?.replyShouldBegin() ?? false }

    func gestureRecognizer(_ gr: UIGestureRecognizer, shouldReceive touch: UITouch) -> Bool {
        cell?.replyShouldReceive(touch) ?? false
    }

    func gestureRecognizer(_ gr: UIGestureRecognizer, shouldRequireFailureOf other: UIGestureRecognizer) -> Bool {
        cell?.replyShouldRequireFailure(of: other) ?? false
    }

    func gestureRecognizer(_ gr: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
        cell?.replyShouldBeRequiredToFail(by: other) ?? false
    }
}

#if targetEnvironment(macCatalyst)
/// [mac] Stress test 2026-10-28 #19: `dragInteraction(_:itemsForBeginning:)` is with the selection code.
extension ChatBubbleCell: UIDragInteractionDelegate {}

/// [mac] An I-beam over a message's text says it can be selected.
extension ChatBubbleCell: UIPointerInteractionDelegate {
    func pointerInteraction(_ interaction: UIPointerInteraction, regionFor request: UIPointerRegionRequest,
                            defaultRegion: UIPointerRegion) -> UIPointerRegion? {
        guard let view = interaction.view else { return nil }
        if hasLink(at: request.location, in: view) { return nil }   // the hand, from `linkHover`
        return hasText(at: request.location, in: view).map { UIPointerRegion(rect: $0, identifier: "text") }
    }

    /// The frame of the piece of text under a point of `view`.
    private func hasText(at point: CGPoint, in view: UIView) -> CGRect? {
        for block in blockViewsOnShow {
            for piece in block.drawnPieces {
                let frame = piece.convert(piece.bounds, to: view)
                if frame.contains(point) { return frame }
            }
        }
        return nil
    }

    private func hasLink(at point: CGPoint, in view: UIView) -> Bool {
        blockViewsOnShow.contains { block in
            let p = view.convert(point, to: block)
            return block.bounds.contains(p) && block.link(at: p) != nil
        }
    }

    /// Feel list B (2026-11-13): a link in a reply showed the I-beam of the text round it, so nothing said it could be
    /// clicked. Over a link the pointer is the Mac's pointing hand (UIKit has no shape for it: AppKit's cursor, as the
    /// splitters set theirs); off it, the I-beam over text and the arrow elsewhere again.
    @objc fileprivate func linkHover(_ recognizer: UIHoverGestureRecognizer) {
        guard let view = recognizer.view else { return }
        let point = recognizer.location(in: view)
        let inside = recognizer.state == .began || recognizer.state == .changed
        let onLink = inside && hasLink(at: point, in: view)
        if onLink {
            if !pointerOnLink { MacWindow.cursor("pointingHandCursor") }
        } else if pointerOnLink {
            MacWindow.cursor(inside && hasText(at: point, in: view) != nil ? "IBeamCursor" : "arrowCursor")
        }
        pointerOnLink = onLink
        if inside != bubbleHovered {
            bubbleHovered = inside
            updateHoverTimestamp(show: inside)
        }
    }

    private func updateHoverTimestamp(show: Bool) {
        guard !peekTimeLabel.isHidden, messageTime != nil else { return }
        if show {
            ensurePeekTimeReady()
            layoutPeekTime()
        }
        let target: CGFloat = show ? 1 : 0
        HQMotion.ease(HQMotion.micro, snap: false) {
            self.peekTimeLabel.alpha = target
        }
    }

    func pointerInteraction(_ interaction: UIPointerInteraction, styleFor region: UIPointerRegion) -> UIPointerStyle? {
        UIPointerStyle(shape: .verticalBeam(length: HQFont.preferred(.body).lineHeight), constrainedAxes: [])
    }
}
#endif

extension ChatBubbleCell {
    fileprivate func ensurePeekTimeReady() {
        guard peekTimeDirty, let clock = messageTime else { return }
        peekTimeDirty = false
        peekTimeLabel.attributedText = NSAttributedString(string: clock, attributes: [
            .font: HQFont.digits(peekTimeFontSize, like: .caption2),
            .foregroundColor: ChatPalette.label3,
        ])
    }

    /// Positions the quiet outside-bubble timestamp pill (Mac hover beside the bubble; iOS right-edge peek rail).
    fileprivate func layoutPeekTime() {
        guard !peekTimeLabel.isHidden else { return }
        ensurePeekTimeReady()
        let size = peekTimeLabel.sizeThatFits(CGSize(width: 80, height: 24))
        let h = ceil(size.height)
        let w = ceil(size.width)
        let y = (baseBubbleFrame.maxY - h - dp(4)).rounded()
        #if targetEnvironment(macCatalyst)
        let gap: CGFloat = 8
        let x: CGFloat = mine
            ? max(4, baseBubbleFrame.minX - gap - w)
            : min(contentView.bounds.width - w - 4, baseBubbleFrame.maxX + gap)
        peekTimeLabel.textAlignment = mine ? .right : .left
        peekTimeLabel.frame = CGRect(x: x.rounded(), y: y, width: w, height: h)
        #else
        let railTrailing = max(12, ChatMetrics.sideInset - 2)
        let hiddenX = contentView.bounds.width + 6
        let shownX = contentView.bounds.width - railTrailing - w
        let x = hiddenX + (shownX - hiddenX) * peekProgress
        peekTimeLabel.textAlignment = .right
        peekTimeLabel.frame = CGRect(x: x.rounded(), y: y, width: w, height: h)
        #endif
    }

    /// iOS swipe-to-peek timestamp rail (`--sand-ts-peek`): `0` = hidden at rest, `1` = fully revealed on the right.
    func setTimestampPeek(_ progress: CGFloat, animated: Bool = false) {
        let clamped = max(0, min(1, progress))
        guard abs(clamped - peekProgress) > 0.001 || animated else { return }
        peekProgress = clamped
        if clamped > 0.001 { ensurePeekTimeReady() }
        let apply = {
            let maxShift = self.peekTimeLabel.isHidden ? 0 : (ceil(self.peekTimeLabel.sizeThatFits(CGSize(width: 80, height: 24)).width) + 12)
            let shift = self.mine ? -maxShift * clamped : 0
            self.bubble.frame = self.baseBubbleFrame.offsetBy(dx: shift, dy: 0)
            self.layoutPeekTime()
            self.peekTimeLabel.alpha = self.peekTimeLabel.isHidden ? 0 : clamped
        }
        if animated {
            HQMotion.ease(HQMotion.pane, snap: true, changes: apply)
        } else {
            apply()
        }
    }
}

// MARK: - Tool run / thought row

final class ChatToolCell: ChatBaseCell, UIContextMenuInteractionDelegate {
    static let reuse = "tool"
    private let rowButton = UIControl()
    /// [updates] A group's line as drawn (its marks, words and chevron): what its sheet hangs from on an iPad.
    var groupAnchor: UIView { rowButton }
    private let glyph = CAShapeLayer()
    /// A running tool's glyph: the desktop's `breathe` spinner in tertiary text (V:tool/fallback.tsx `statusGlyph`).
    private let spinner = GlyphSpinner(style: .breathe, color: ChatPalette.label3, size: HQFont.symbolSize(13, like: .footnote, cap: 22))
    private let chevron = CAShapeLayer()
    private let titleLabel = UILabel()
    private let metaLabel = UILabel()
    private let card = UIView()
    private var stepViews: [(UIControl, UILabel, UILabel, UIView, GlyphSpinner)] = []
    /// A long opened One Line card: "Show All N Steps" above its last steps, "Show Less" under them.
    private let showAllRow = UIControl(), showAllLabel = UILabel()
    private let showLessRow = UIControl(), showLessLabel = UILabel(), showLessRule = UIView()
    private var firstStep = 0
    private let thoughtText = TextDrawView()
    /// [botdm] The other bot's face on a bot-to-bot message row, in place of the glyph.
    private var face: HeadView?
    private var showsFace = false
    /// [updates] An update group's line: its marks (other bots' faces, glyphs) before its centred words.
    private var marks: [(view: UIView, shape: CAShapeLayer, head: HeadView?)] = []
    private var isGroup = false
    /// [refine 2026-12-08] A group line's words as laid out (their inks are in the string), for the Mac's hover ink.
    private var groupWords: NSAttributedString?
    private var metaIsError = false
    /// [updates] A soft caret after a group line's words when it opens: down while shut, up while open.
    private let caret = CAShapeLayer()
    private weak var linkTap: UITapGestureRecognizer?
    /// Reduce Motion stills the spinner and the shimmer: a still accent dot by the chevron marks a live row instead.
    private let liveDot = UIView()
    private var currentGlyph: ChatGlyph?
    private var currentGlyphSize: CGFloat = 0
    private var live = false

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        contentView.addSubview(rowButton)
        rowButton.layer.addSublayer(glyph)
        rowButton.layer.addSublayer(chevron)
        caret.fillColor = nil
        caret.lineWidth = 1.3
        caret.lineCap = .round
        caret.lineJoin = .round
        caret.isHidden = true
        rowButton.layer.addSublayer(caret)
        spinner.isHidden = true
        rowButton.addSubview(spinner)
        rowButton.layer.cornerRadius = dp(10)
        rowButton.layer.cornerCurve = .continuous
        glyph.fillColor = nil
        glyph.lineWidth = 1.6
        glyph.lineCap = .round
        glyph.lineJoin = .round
        chevron.fillColor = nil
        chevron.lineWidth = 1.6
        chevron.lineCap = .round
        chevron.lineJoin = .round
        titleLabel.textColor = ChatPalette.label2
        titleLabel.lineBreakMode = .byTruncatingTail
        rowButton.addSubview(titleLabel)
        metaLabel.textAlignment = .right
        rowButton.addSubview(metaLabel)
        rowButton.addTarget(self, action: #selector(toggle), for: .touchUpInside)
        rowButton.addTarget(self, action: #selector(pressDown), for: [.touchDown, .touchDragEnter])
        rowButton.addTarget(self, action: #selector(pressUp), for: [.touchUpInside, .touchUpOutside, .touchCancel, .touchDragExit])
        rowButton.isAccessibilityElement = true
        rowButton.accessibilityTraits = .button
        // Held: Copy, Read Aloud and Share on a delivery or a finished result; Copy Command / Copy Output on a step. The
        // row stays folded.
        rowButton.addInteraction(UIContextMenuInteraction(delegate: self))
        #if targetEnvironment(macCatalyst)
        // [refine 2026-12-08] Removed: the hover band as wide as the reply column (the whole chat column on a centred
        // group line) behind a few grey words (owner: "full width backgrounds behind bubbles that pop up"). The pointer
        // now lifts the line's ink (`applyHoverInk`); the scout gives the row no fill of its own.
        MacHover.drawsOwnHover(rowButton)
        rowButton.addGestureRecognizer(UIHoverGestureRecognizer(target: self, action: #selector(hovered(_:))))
        #endif
        styleChatCard(card)
        card.clipsToBounds = true
        contentView.addSubview(card)
        card.addSubview(thoughtText)
        // The opened words (a thought, a report, a /btw answer) are read like a bubble's; its links are the row's actions.
        thoughtText.isAccessibilityElement = true
        thoughtText.accessibilityTraits = .staticText
        thoughtText.accessibilityIdentifier = "chat.tool.opened"
        // An opened result's links (a report's or another bot's message) open like a bubble's.
        let links = UITapGestureRecognizer(target: self, action: #selector(linkTapped(_:)))
        links.cancelsTouchesInView = false
        // On the cell, as ChatLineCell's: UIKit asks the recognizer's own view, so gestureRecognizerShouldBegin below runs.
        addGestureRecognizer(links)
        linkTap = links
        liveDot.backgroundColor = ChatPalette.tint
        liveDot.layer.cornerRadius = dp(4)
        liveDot.isHidden = true
        liveDot.isUserInteractionEnabled = false
        rowButton.addSubview(liveDot)
        for (row, label, id) in [(showAllRow, showAllLabel, "chat.steps.show-all"), (showLessRow, showLessLabel, "chat.steps.show-less")] {
            label.textColor = ChatPalette.tintText
            label.lineBreakMode = .byTruncatingTail
            label.isUserInteractionEnabled = false
            row.addSubview(label)
            row.isAccessibilityElement = true
            row.accessibilityTraits = .button
            row.accessibilityIdentifier = id
            row.isHidden = true
            PointerEffects.surface(row, radius: HQShape.radius(8, .control))
            card.addSubview(row)
        }
        showLessRule.backgroundColor = ChatPalette.separator
        showLessRow.addSubview(showLessRule)
        showAllRow.addTarget(self, action: #selector(showAllSteps), for: .touchUpInside)
        showLessRow.addTarget(self, action: #selector(toggle), for: .touchUpInside)
        registerForTraitChanges([UITraitUserInterfaceStyle.self, ThemeGenerationTrait.self, UITraitAccessibilityContrast.self]) { (cell: ChatToolCell, _) in cell.updateColors() }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    /// [backdrop] On its pill over a chat background the row's words and glyph take the primary label and the chevron
    /// label 2 (label 2 / label 3 measured 2.9:1 and less on the dark glass pills; owner, 2026-11-01).
    private var onPill: Bool { Backdrop.chats.shows }

    /// [refine 2026-12-08] The Mac's pointer over the line: its words and glyph take the primary label and the chevron
    /// label 2, the inks the line already has on a pill. No fill is drawn.
    private var lifted: Bool { onPill || hovering }

    private func updateColors() {
        glyph.strokeColor = (lifted ? ChatPalette.label : ChatPalette.label2).resolvedColor(with: traitCollection).cgColor
        for mark in marks { mark.shape.strokeColor = glyph.strokeColor }
        chevron.strokeColor = (lifted ? ChatPalette.label2 : ChatPalette.label3).resolvedColor(with: traitCollection).cgColor
        caret.strokeColor = chevron.strokeColor
        styleChatCard(card)
    }

    override func configure(_ row: ChatRow, layout: RowLayout) {
        super.configure(row, layout: layout)
        guard case .tool(let t) = layout.content else { return }
        let style = ChatStyleCache.shared.style(for: traitCollection.preferredContentSizeCategory)
        rowButton.frame = t.rowFrame
        let h = t.rowFrame.height
        let g = style.toolGlyph
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        glyph.frame = CGRect(x: ChatMetrics.toolRowPadH, y: ((h - g) / 2).rounded(), width: g, height: g)
        // [botdm] Another bot's message: its face where the glyph goes, a little larger than the glyph.
        showsFace = t.face != nil
        if let sender = t.face {
            let side = (g + 4).rounded()
            let view = face ?? {
                let made = HeadView(side: side)
                made.isUserInteractionEnabled = false
                rowButton.addSubview(made)
                face = made
                return made
            }()
            view.isHidden = false
            view.frame = CGRect(x: glyph.frame.midX - side / 2, y: glyph.frame.midY - side / 2, width: side, height: side)
            view.configure(raw: sender.head, profile: sender.profile)
        } else {
            face?.isHidden = true
        }
        if currentGlyph != t.glyph || currentGlyphSize != g {
            glyph.path = t.glyph.path(size: g)
            currentGlyph = t.glyph
            currentGlyphSize = g
        }
        let c = style.toolChevron
        chevron.frame = CGRect(x: t.rowFrame.width - ChatMetrics.toolRowPadH - c, y: ((h - c) / 2).rounded(), width: c, height: c)
        // 5 × 10 in the 16-unit box (was lucide's 4 × 8: half a list's disclosure arrow, lost beside the row's words).
        chevron.path = SVGPath.parse(t.expanded ? "M3 5.5l5 5 5-5" : "M5.5 3l5 5-5 5").copy(using: [CGAffineTransform(scaleX: c / 16, y: c / 16)])
        updateColors()
        CATransaction.commit()
        titleLabel.font = style.tool
        titleLabel.textColor = lifted ? ChatPalette.label : ChatPalette.label2
        titleLabel.text = t.title
        metaLabel.font = style.toolMeta
        metaLabel.text = t.meta
        metaIsError = t.metaIsError
        metaLabel.textColor = t.metaIsError ? ChatPalette.red : lifted ? ChatPalette.label : ChatPalette.label2
        let metaW = t.meta.map { ceil(($0 as NSString).size(withAttributes: [.font: style.toolMeta]).width) } ?? 0
        let titleX = ChatMetrics.toolRowPadH + g + ChatMetrics.toolGap
        let metaX = chevron.frame.minX - dp(8) - metaW
        metaLabel.frame = CGRect(x: metaX, y: 0, width: metaW, height: h)
        titleLabel.frame = CGRect(x: titleX, y: 0, width: max(0, (t.meta == nil ? chevron.frame.minX - dp(8) : metaX - 8) - titleX), height: h)
        // [refine 2026-12-08] Mac, over a Chat Background: the line's frosted pill was as wide as the reply column
        // behind a short phrase, because the chevron sat at the column's far end. The meta and the chevron now follow
        // the words and the press area ends after the chevron, so the pill placed below hugs what is drawn. The
        // iPhone, and a line with no background, keep the chevron at the column's end.
        if DeviceWord.isMac, onPill, t.group == nil {
            let words = min(titleLabel.frame.width, ceil((t.title as NSString).size(withAttributes: [.font: style.tool]).width))
            // Reduce Motion's still dot (`setLive`) sits between the words and what follows them.
            let dotRoom = t.live && HQMotion.reduced ? 7 + dp(8) : 0
            var x = titleX + words + dotRoom + dp(8)
            titleLabel.frame.size.width = words
            if t.meta != nil {
                metaLabel.frame.origin.x = x
                x += metaW + dp(8)
            }
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            chevron.frame.origin.x = x
            CATransaction.commit()
            rowButton.frame.size.width = min(t.rowFrame.width, x + c + ChatMetrics.toolRowPadH)
        }
        spinner.frame = glyph.frame.insetBy(dx: -dp(2), dy: -dp(2))
        rowButton.accessibilityLabel = (t.spokenTitle ?? t.title) + (t.meta.map { ", " + $0 } ?? "")
        // A run of one opens its step sheet; longer runs open in place.
        rowButton.accessibilityValue = t.single ? nil : (t.expanded ? "Expanded" : "Collapsed")
        rowButton.accessibilityHint = t.single ? "Shows the step’s details" : nil
        isGroup = t.group != nil
        chevron.isHidden = isGroup
        rowButton.isEnabled = true
        rowButton.accessibilityTraits = .button
        if let group = t.group { layoutGroup(group, t: t, style: style) } else {
            groupWords = nil
            for mark in marks { mark.view.isHidden = true }
            caret.isHidden = true
        }
        // [backdrop] A capsule as tall as the words (as a day's or a notice's), centred in the row's 40 pt press area. A
        // press shades it (`pressDown`), not the taller row.
        let pillH = min(h, ceil(max(style.tool.lineHeight, g)) + MacIdiom.pt(8))
        placeBacking(rowButton.frame.insetBy(dx: 0, dy: ((h - pillH) / 2).rounded()), radius: pillH / 2)
        setLive(t.live)

        card.isHidden = !t.expanded
        if t.expanded {
            card.frame = t.cardFrame
            styleChatCard(card)
            if let tk = t.thoughtText {
                thoughtText.isHidden = false
                thoughtText.frame = t.thoughtFrame
                thoughtText.set(layout: tk)
                thoughtText.accessibilityLabel = tk.text.string
            } else {
                thoughtText.isHidden = true
            }
            configureSteps(t, style: style)
        }
        rowButton.accessibilityCustomActions = t.expanded ? t.thoughtText.flatMap { linkActions($0.text) } : nil
        PointerEffects.outlineDidLayout(rowButton)
    }

    /// [updates] The group's line: marks and words centred together in the row, the press area hugging them.
    /// [updates] What a group line shows in a row `width` wide: its marks (up to 3) and its words with the count.
    struct GroupLineFit {
        var shown: [UpdatesGroup.Mark]
        var text: NSAttributedString
        var side: CGFloat, spacing: CGFloat, pad: CGFloat
        var lead: CGFloat, room: CGFloat
        var caretW: CGFloat, caretGap: CGFloat, trail: CGFloat
    }

    static func fitGroup(_ group: UpdatesGroup, title: String, width: CGFloat, style: ChatStyle) -> GroupLineFit {
        let font = style.notice
        // [backdrop] On the pill over a chat background: the words in the primary label, the count in label 2.
        let ink = Backdrop.chats.shows ? ChatPalette.label : ChatPalette.label2
        let countInk = Backdrop.chats.shows ? ChatPalette.label2 : ChatPalette.label3
        let text = NSMutableAttributedString(string: title, attributes: [.font: font, .foregroundColor: ink])
        if let tail = group.tail {
            text.append(NSAttributedString(string: " · " + tail, attributes: [.font: font, .foregroundColor: countInk]))
        }
        let side = (style.toolGlyph - 2).rounded()
        var shown = Array(group.marks.prefix(3))
        let pad: CGFloat = 10, spacing: CGFloat = 4
        func leadWidth(_ n: Int) -> CGFloat { n == 0 ? 0 : CGFloat(n) * side + CGFloat(n - 1) * spacing + 6 }
        // [updates] The caret: about the footnote's cap height wide, half that high, 4 pt after the words (owner,
        // 2026-10-28: it should look like it opens, softly; a line that opens nothing has none).
        let caretW = group.opens ? max(7, font.capHeight.rounded()) : 0
        // A gap that grows with the type, so at large sizes the caret never touches the last letter (review 2026-10-28).
        let caretGap = max(5, (caretW * 0.5).rounded())
        let trail = group.opens ? caretGap + caretW : 0
        func room(_ n: Int) -> CGFloat { max(0, width - 2 * pad - leadWidth(n) - trail) }
        // [updates] Short of room (large text) the line keeps its count: first it shows one mark (the lead's) instead of
        // three, then " · 3 more" or " · 4 messages" becomes " · +3", and only then the count goes, before the words are
        // cut (review 2026-10-28: at XL "From Hermes" alone read as one message; "From Hermes · 1 m…").
        if group.tail != nil, shown.count > 1, ceil(text.size().width) > room(shown.count) { shown = Array(shown.prefix(1)) }
        let fits = room(shown.count)
        if group.tail != nil, ceil(text.size().width) > fits {
            let words = (title as NSString).length
            text.deleteCharacters(in: NSRange(location: words, length: text.length - words))
            let short = NSAttributedString(string: " · +\(group.count - 1)", attributes: [.font: font, .foregroundColor: countInk])
            let tried = NSMutableAttributedString(attributedString: text)
            tried.append(short)
            if ceil(tried.size().width) <= fits { text.append(short) }
        }
        return GroupLineFit(shown: shown, text: text, side: side, spacing: spacing, pad: pad, lead: leadWidth(shown.count),
                            room: fits, caretW: caretW, caretGap: caretGap, trail: trail)
    }

    /// [updates] The group's line: marks and words centred together in the row, the press area hugging them.
    private func layoutGroup(_ group: UpdatesGroup, t: ToolRowLayout, style: ChatStyle) {
        let font = style.notice
        let fit = Self.fitGroup(group, title: t.title, width: t.rowFrame.width, style: style)
        let text = fit.text, shown = fit.shown, side = fit.side, spacing = fit.spacing, pad = fit.pad
        let lead = fit.lead, room = fit.room, caretW = fit.caretW, caretGap = fit.caretGap, trail = fit.trail
        groupWords = text
        titleLabel.attributedText = hovering && !onPill ? Self.liftedInk(text) : text
        while marks.count < shown.count {
            let view = UIView()
            view.isUserInteractionEnabled = false
            let shape = CAShapeLayer()
            shape.fillColor = nil
            shape.lineWidth = 1.5
            shape.lineCap = .round
            shape.lineJoin = .round
            view.layer.addSublayer(shape)
            rowButton.addSubview(view)
            marks.append((view, shape, nil))
        }
        let textW = min(ceil(text.size().width), room)
        let contentW = lead + textW + trail
        let h = t.rowFrame.height
        rowButton.frame = CGRect(x: t.rowFrame.minX + ((t.rowFrame.width - contentW) / 2).rounded() - pad, y: t.rowFrame.minY,
                                 width: contentW + 2 * pad, height: h)
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        var x = pad
        for i in marks.indices {
            let view = marks[i].view
            guard i < shown.count else { view.isHidden = true; continue }
            view.isHidden = false
            view.frame = CGRect(x: x, y: ((h - side) / 2).rounded(), width: side, height: side)
            switch shown[i] {
            case .glyph(let g):
                marks[i].shape.isHidden = false
                marks[i].shape.frame = view.bounds
                marks[i].shape.path = g.path(size: side)
                marks[i].head?.isHidden = true
            case .face(let sender):
                marks[i].shape.isHidden = true
                let head = marks[i].head ?? {
                    let made = HeadView(side: side, mark: true)
                    made.isUserInteractionEnabled = false
                    view.addSubview(made)
                    marks[i].head = made
                    return made
                }()
                head.isHidden = false
                head.frame = view.bounds
                head.configure(raw: sender.head, profile: sender.profile)
            }
            x += side + spacing
        }
        caret.isHidden = !group.opens
        if group.opens {
            let caretH = (caretW * 0.5).rounded()
            // Centred on the words' capitals: the label centres its line box in the row.
            let capMid = (h - font.lineHeight) / 2 + font.ascender - font.capHeight / 2
            let path = UIBezierPath()
            if group.count > 1 || group.helperDetails {
                // A group opens its sheet: the caret turned to point right, as a step that opens its sheet has (the
                // same slot, size and stroke). Down would say it unfolds here, as a line of one does.
                caret.frame = CGRect(x: pad + lead + textW + caretGap + ((caretW - caretH) / 2).rounded(), y: (capMid - caretW / 2).rounded(),
                                     width: caretH, height: caretW)
                path.move(to: .zero)
                path.addLine(to: CGPoint(x: caretH, y: caretW / 2))
                path.addLine(to: CGPoint(x: 0, y: caretW))
            } else {
                caret.frame = CGRect(x: pad + lead + textW + caretGap, y: (capMid - caretH / 2).rounded(), width: caretW, height: caretH)
                let open = t.groupOpen
                path.move(to: CGPoint(x: 0, y: open ? caretH : 0))
                path.addLine(to: CGPoint(x: caretW / 2, y: open ? 0 : caretH))
                path.addLine(to: CGPoint(x: caretW, y: open ? caretH : 0))
            }
            caret.path = path.cgPath
        }
        CATransaction.commit()
        updateColors()
        titleLabel.frame = CGRect(x: pad + lead, y: 0, width: textW, height: h)
        rowButton.isEnabled = group.opens
        rowButton.accessibilityTraits = group.opens ? .button : .staticText
        // "4 updates: From Hermes, Delegated 1 task, To Hermes, To Hermes", or a single line's own words.
        rowButton.accessibilityLabel = group.count > 1 ? "\(group.count) updates: " + group.titles.joined(separator: ", ") : (t.spokenTitle ?? t.title)
        rowButton.accessibilityValue = group.opens && !t.single && group.count == 1 && !group.helperDetails ? (t.groupOpen ? "Expanded" : "Collapsed") : nil
        rowButton.accessibilityHint = !group.opens ? nil : t.single ? "Shows the step’s details"
            : group.helperDetails ? "Shows all helpers, reports and controls" : group.count > 1 ? "Shows them" : "Shows the message"
    }

    private func link(at gr: UIGestureRecognizer) -> URL? {
        guard !card.isHidden, !thoughtText.isHidden else { return nil }
        let p = gr.location(in: thoughtText)
        return thoughtText.bounds.insetBy(dx: -dp(6), dy: -dp(6)).contains(p) ? thoughtText.link(at: p) : nil
    }

    override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        if gestureRecognizer === linkTap { return link(at: gestureRecognizer) != nil }
        return super.gestureRecognizerShouldBegin(gestureRecognizer)
    }

    @objc private func linkTapped(_ gr: UITapGestureRecognizer) {
        guard let url = link(at: gr) else { return }
        delegate?.chatCellOpen(url: url)
    }

    /// Each link in the opened text as a VoiceOver action on the row ("Open example.com").
    private func linkActions(_ string: NSAttributedString) -> [UIAccessibilityCustomAction]? {
        var actions: [UIAccessibilityCustomAction] = []
        string.enumerateAttribute(.chatLink, in: NSRange(location: 0, length: string.length)) { value, _, _ in
            guard let url = value as? URL else { return }
            actions.append(UIAccessibilityCustomAction(name: "Open \(url.host() ?? url.absoluteString)") { [weak self] _ in
                self?.delegate?.chatCellOpen(url: url)
                return true
            })
        }
        return actions.isEmpty ? nil : actions
    }

    private func configureSteps(_ t: ToolRowLayout, style: ChatStyle) {
        while stepViews.count < t.steps.count {
            let control = UIControl()
            let title = UILabel(), meta = UILabel(), sep = UIView()
            title.textColor = ChatPalette.label
            title.lineBreakMode = .byTruncatingTail
            meta.textAlignment = .right
            sep.backgroundColor = ChatPalette.separator
            // The step still running: the row's `breathe` spinner at its trailing end (a fixed-width glyph, still
            // under Reduce Motion), in the place a failed step's "Failed" takes.
            let working = GlyphSpinner(style: .breathe, color: ChatPalette.label3, size: HQFont.symbolSize(13, like: .footnote, cap: 22))
            working.isHidden = true
            working.isAccessibilityElement = false
            control.addSubview(title); control.addSubview(meta); control.addSubview(sep); control.addSubview(working)
            control.tag = stepViews.count
            control.addTarget(self, action: #selector(openStep(_:)), for: .touchUpInside)
            control.isAccessibilityElement = true
            control.accessibilityTraits = .button
            PointerEffects.surface(control, radius: HQShape.radius(8, .control))
            card.addSubview(control)
            stepViews.append((control, title, meta, sep, working))
        }
        firstStep = t.firstStep
        let hairline = HQShape.pixel(traitCollection.displayScale)
        for (i, entry) in stepViews.enumerated() {
            let (control, title, meta, sep, working) = entry
            guard i < t.steps.count else { control.isHidden = true; working.isHidden = true; continue }
            let step = t.steps[i]
            control.isHidden = false
            control.frame = step.frame
            let spins = t.live && step.live && step.meta == nil
            let spinW = spins ? style.toolGlyph + 4 : 0
            working.isHidden = !spins
            working.frame = CGRect(x: step.frame.width - spinW, y: ((step.frame.height - spinW) / 2).rounded(), width: spinW, height: spinW)
            let metaW = step.meta.map { ceil(($0 as NSString).size(withAttributes: [.font: style.toolMeta]).width) } ?? spinW
            meta.font = style.toolMeta
            meta.text = step.meta
            meta.textColor = ChatPalette.red
            meta.frame = CGRect(x: step.frame.width - metaW, y: 0, width: metaW, height: step.frame.height)
            title.font = style.tool
            title.text = step.title
            // The running step reads as fully as the finished ones; its spinner marks it.
            title.textColor = ChatPalette.label
            title.frame = CGRect(x: 0, y: 0, width: step.frame.width - metaW - (metaW > 0 ? 8 : 0), height: step.frame.height)
            // [refine 2026-12-08] Mac: the card's fill and edge already group a short list of one-line steps, so the
            // hairline over every step is gone there. The one rule left sets "Show All N Steps" apart from the steps
            // under it (and "Show Less" keeps its own). The iPhone draws every rule as before.
            sep.isHidden = DeviceWord.isMac ? !(i == 0 && t.showAllFrame != nil) : i == 0 && t.showAllFrame == nil
            sep.frame = CGRect(x: 0, y: 0, width: step.frame.width, height: hairline)
            control.accessibilityLabel = step.title + (step.meta.map { ", " + $0 } ?? "")
        }
        configureStepFooters(t, style: style, hairline: hairline)
    }

    /// A long opened One Line card's "Show All N Steps" (the Steps sheet) and "Show Less" (closes the card), 44 pt rows
    /// in the card like its steps.
    private func configureStepFooters(_ t: ToolRowLayout, style: ChatStyle, hairline: CGFloat) {
        showAllRow.isHidden = t.showAllFrame == nil
        showLessRow.isHidden = t.showLessFrame == nil
        if let frame = t.showAllFrame {
            showAllRow.frame = frame
            showAllLabel.font = style.tool
            showAllLabel.text = "Show All \(t.stepCount) Steps"
            showAllLabel.frame = showAllRow.bounds
            showAllRow.accessibilityLabel = showAllLabel.text
        }
        if let frame = t.showLessFrame {
            showLessRow.frame = frame
            showLessLabel.font = style.tool
            showLessLabel.text = "Show Less"
            showLessLabel.frame = showLessRow.bounds
            showLessRule.frame = CGRect(x: 0, y: 0, width: frame.width, height: hairline)
            showLessRow.accessibilityLabel = "Show Less"
        }
    }

    @objc private func showAllSteps() { delegate?.chatCellShowAllSteps(rowId: rowId) }

    /// Running, as on the desktop: a tool's glyph gives way to the `breathe` spinner (a thought keeps its glyph; the
    /// desktop's thinking line has none to swap), and the title shimmers (V:message-parts.tsx:305, fallback.tsx:328).
    private func setLive(_ on: Bool) {
        live = on
        let spins = on && currentGlyph != .thinking
        // [updates] A group line ("1 helper working · 2 dispatched") is centred and leads with its own marks: the
        // spinner takes the lead mark's place, as it takes a tool's glyph. Left in the glyph's slot at the press area's
        // edge, it sat half under the mark (owner, 2026-11-18).
        // `layoutGroup` has just shown the marks it draws, so a hidden lead is one this line doesn't have.
        let lead = isGroup ? marks.first.map(\.view).flatMap { $0.isHidden ? nil : $0 } : nil
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        glyph.isHidden = spins || showsFace || isGroup
        if let lead {
            lead.isHidden = spins
            spinner.frame = CGRect(x: lead.frame.midX - spinner.frame.width / 2, y: lead.frame.midY - spinner.frame.height / 2,
                                   width: spinner.frame.width, height: spinner.frame.height).integral
        }
        CATransaction.commit()
        spinner.isHidden = !spins
        Shimmer.set(on, on: titleLabel, contentToken: titleLabel.text?.hashValue ?? 0)
        // Reduce Motion: the spinner is a still ⠿ and the title doesn't shimmer, so a live row (a thought's above all)
        // looked finished. A still accent dot before the chevron (or the meta) says it is still going; nothing moves.
        let still = on && HQMotion.reduced
        liveDot.isHidden = !still
        if still {
            let d: CGFloat = 7
            let end = (metaLabel.text?.isEmpty == false ? metaLabel.frame.minX : chevron.frame.minX) - dp(8)
            liveDot.frame = CGRect(x: end - d, y: ((rowButton.bounds.height - d) / 2).rounded(), width: d, height: d)
            titleLabel.frame.size.width = max(0, min(titleLabel.frame.width, liveDot.frame.minX - dp(8) - titleLabel.frame.minX))
        }
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        live = false
        liveDot.isHidden = true
        Shimmer.set(false, on: titleLabel)
        if hovering { hovering = false; rowButton.backgroundColor = .clear; applyHoverInk() }
    }

    @objc private func toggle() {
        Haptics.play(.selection)
        delegate?.chatCellToggle(rowId: rowId)
    }

    @objc private func openStep(_ sender: UIControl) { delegate?.chatCellOpenStep(rowId: rowId, index: firstStep + sender.tag) }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
        guard let menu = delegate?.chatCellRowMenu(rowId: rowId, source: rowButton) else { return nil }
        return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { _ in menu }
    }

    @objc private func pressDown() {
        if showsBacking { pressBacking(true) } else if !DeviceWord.isMac { rowButton.backgroundColor = ChatPalette.fill4 }
    }
    @objc private func pressUp() {
        if showsBacking { pressBacking(false) }
        UIView.animate(withDuration: HQMotion.fade) { self.rowButton.backgroundColor = self.restingFill }   // motion-ok: colour only
    }

    /// [mac] Stress test 2026-10-31: a step, a group line or a delivery is a button, but nothing under the pointer said
    /// so (the transcript is left out of `PointerEffects`).
    /// [refine 2026-12-08] The answer is ink, not a surface: the words go from label 2 to the primary label (a group
    /// line's count from label 3 to label 2) and the chevron a step up. Over a Chat Background the line's own frosted
    /// pill, which is already there and already carries the primary ink, takes the hover tint as before.
    private var hovering = false
    private var restingFill: UIColor { .clear }

    private func applyHoverInk() {
        if let groupWords {
            titleLabel.attributedText = hovering && !onPill ? Self.liftedInk(groupWords) : groupWords
        } else {
            titleLabel.textColor = lifted ? ChatPalette.label : ChatPalette.label2
            metaLabel.textColor = metaIsError ? ChatPalette.red : lifted ? ChatPalette.label : ChatPalette.label2
        }
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        updateColors()
        CATransaction.commit()
    }

    #if targetEnvironment(macCatalyst)
    @objc private func hovered(_ recognizer: UIHoverGestureRecognizer) {
        let over = (recognizer.state == .began || recognizer.state == .changed) && rowButton.isEnabled
        guard over != hovering else { return }
        hovering = over
        applyHoverInk()
        guard !rowButton.isTracking else { return }
        if showsBacking { hoverBacking(hovering) }
    }

    #endif
}

// MARK: - One line of text (day separator, notice, captions)

final class ChatLineCell: ChatBaseCell {
    static let reuse = "line"
    private let text = TextDrawView()
    /// The tappable line's target ("Delivery Unconfirmed · Check").
    private let tap = UIControl()
    /// "Stopped before <Bot> replied" › Retry.
    private let retry = RetryCapsule()
    /// [Mac AAA 2026-11-16] The tappable line's words as drawn, for the Mac's hover (its target is wider and taller).
    private let tapPlate = UIView()
    /// [openclaw-chat] The reply arrow before "Replying to …", made on first use.
    private var glyph: UIImageView?

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        tapPlate.isUserInteractionEnabled = false
        tapPlate.clipsToBounds = true
        tapPlate.layer.cornerCurve = .continuous
        contentView.addSubview(tapPlate)
        contentView.addSubview(text)
        tap.addTarget(self, action: #selector(tapped), for: .touchUpInside)
        tap.addTarget(self, action: #selector(pressed), for: [.touchDown, .touchDragEnter])
        tap.addTarget(self, action: #selector(released), for: [.touchUpInside, .touchUpOutside, .touchCancel, .touchDragExit])
        contentView.addSubview(tap)
        PointerEffects.surface(tap, capsule: true, host: tapPlate)
        retry.isHidden = true
        retry.addTarget(self, action: #selector(retryTapped), for: .touchUpInside)
        contentView.addSubview(retry)
        isAccessibilityElement = true
        // MENUS (spec 1x §8.4): web addresses in a slash command's output open like a bubble's links.
        let links = UITapGestureRecognizer(target: self, action: #selector(linkTapped(_:)))
        links.cancelsTouchesInView = false
        addGestureRecognizer(links)
        linkTap = links
    }

    private weak var linkTap: UITapGestureRecognizer?

    private func link(at gr: UIGestureRecognizer) -> URL? {
        let p = gr.location(in: text)
        return text.bounds.insetBy(dx: -dp(6), dy: -dp(6)).contains(p) ? text.link(at: p) : nil
    }

    override func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        if gestureRecognizer === linkTap { return link(at: gestureRecognizer) != nil }
        return super.gestureRecognizerShouldBegin(gestureRecognizer)
    }

    @objc private func linkTapped(_ gr: UITapGestureRecognizer) {
        guard let url = link(at: gr) else { return }
        delegate?.chatCellOpen(url: url)
    }

    /// Each link in the line as a VoiceOver action ("Open example.com").
    private func linkActions(_ string: NSAttributedString) -> [UIAccessibilityCustomAction]? {
        var actions: [UIAccessibilityCustomAction] = []
        string.enumerateAttribute(.chatLink, in: NSRange(location: 0, length: string.length)) { value, _, _ in
            guard let url = value as? URL else { return }
            actions.append(UIAccessibilityCustomAction(name: "Open \(url.host() ?? url.absoluteString)") { [weak self] _ in
                self?.delegate?.chatCellOpen(url: url)
                return true
            })
        }
        return actions.isEmpty ? nil : actions
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func configure(_ row: ChatRow, layout: RowLayout) {
        super.configure(row, layout: layout)
        guard case .line(let l) = layout.content else { return }
        text.frame = l.frame
        text.set(layout: l.text)
        text.alpha = 1
        // [openclaw-chat] "Replying to …" and the source line stand on the pill too, the arrow inside it.
        var words = Self.wordsFrame(l)
        if let frame = l.glyphFrame { words = words.union(frame) }
        placeBacking(words.insetBy(dx: -dp(8), dy: -dp(3)), radius: 12)
        text.traitOverrides[PillInkTrait.self] = showsBacking   // [backdrop] its grey words in strong ink on the pill
        configureGlyph(l.glyphFrame)
        accessibilityLabel = l.text.text.string
        if case .contextLine(let line) = row.kind { accessibilityLabel = line.words }
        accessibilityCustomActions = linkActions(l.text.text)
        if let capsule = l.retryFrame, let target = l.retryTap {
            retry.isHidden = false
            retry.configure(capsule: capsule, target: target)
            isAccessibilityElement = false
            text.isAccessibilityElement = true
            text.accessibilityLabel = l.text.text.string
            accessibilityElements = [text, retry]
        } else {
            retry.isHidden = true
            isAccessibilityElement = true
            accessibilityElements = nil
        }
        if let frame = l.tapFrame {
            tap.isHidden = false
            tap.frame = frame
            tapPlate.isHidden = false
            tapPlate.frame = Self.wordsFrame(l).insetBy(dx: -dp(8), dy: -dp(3))
            tapPlate.layer.cornerRadius = tapPlate.frame.height / 2
            accessibilityTraits = .button
            accessibilityHint = "Checks whether \(HostWord.phrase) got this message"
            accessibilityIdentifier = "chat.delivery-check"
        } else {
            tap.isHidden = true
            tapPlate.isHidden = true
            accessibilityTraits = .staticText
            accessibilityHint = nil
            accessibilityIdentifier = nil
        }
    }

    /// [openclaw-chat] The reply arrow at `frame`, in the line's own ink (strong on the pill); hidden without one.
    private func configureGlyph(_ frame: CGRect?) {
        guard let frame else {
            glyph?.isHidden = true
            return
        }
        let view = glyph ?? {
            let made = UIImageView()
            made.contentMode = .scaleAspectFit
            made.isAccessibilityElement = false
            contentView.addSubview(made)
            glyph = made
            return made
        }()
        view.isHidden = false
        view.frame = frame
        view.tintColor = showsBacking ? ChatPalette.label : ChatPalette.label2   // as `ChatPalette.lineInk` reads
        view.image = UIImage(systemName: "arrowshape.turn.up.left",
                             withConfiguration: UIImage.SymbolConfiguration(pointSize: frame.height * 0.8, weight: .medium))
    }

    /// [backdrop] Where the line's words are drawn: its frame spans the chat, and TextKit places them in it (centred,
    /// at the start or at the end).
    static func wordsFrame(_ l: LineLayout) -> CGRect {
        let used = l.text.manager.usedRect(for: l.text.container)
        return used.offsetBy(dx: l.frame.minX, dy: l.frame.minY).integral
    }

    override func accessibilityActivate() -> Bool {
        guard !tap.isHidden else { return false }
        tapped()
        return true
    }

    @objc private func tapped() {
        Haptics.play(.selection)
        delegate?.chatCellCheckDelivery(rowId: rowId)
    }

    // [Mac AAA 2026-11-16] On the Mac the press is the hover's deeper fill (`PointerEffects.dim`), not a fade.
    @objc private func pressed() { text.alpha = PointerEffects.dim(true, to: 0.5) }
    @objc private func released() { UIView.animate(withDuration: HQMotion.quick) { self.text.alpha = 1 } }   // motion-ok: opacity only

    @objc private func retryTapped() {
        Haptics.play(.light)
        delegate?.chatCellRetry(rowId: rowId)
    }
}

/// The Retry capsule: drawn at its capsule frame, touchable over its 44 pt target (spec 06 §5.6.3 DECISION).
final class RetryCapsule: UIControl {
    private let border = CAShapeLayer()
    private let glyph = UIImageView()
    private let label = UILabel()
    private var capsuleInSelf = CGRect.zero
    /// [Mac AAA 2026-11-16] The capsule as drawn, for the Mac's hover: the control's 44 pt target is bigger than it, so
    /// a fill of the control's own shape lit a box round the capsule (round 1's C-52).
    private let plate = UIView()

    override init(frame: CGRect) {
        super.init(frame: frame)
        plate.isUserInteractionEnabled = false
        plate.clipsToBounds = true
        addSubview(plate)
        PointerEffects.surface(self, capsule: true, host: plate)
        border.fillColor = nil
        border.lineWidth = HQShape.hairline
        layer.addSublayer(border)
        glyph.contentMode = .scaleAspectFit
        glyph.isUserInteractionEnabled = false
        addSubview(glyph)
        label.text = RetryCapsuleMetrics.title
        label.isUserInteractionEnabled = false
        addSubview(label)
        isAccessibilityElement = true
        accessibilityLabel = RetryCapsuleMetrics.title
        accessibilityTraits = .button
        accessibilityIdentifier = "chat.stopped-retry"
        registerForTraitChanges([UITraitUserInterfaceStyle.self, ThemeGenerationTrait.self]) { (view: RetryCapsule, _) in view.recolor() }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func configure(capsule: CGRect, target: CGRect) {
        frame = target
        capsuleInSelf = capsule.offsetBy(dx: -target.minX, dy: -target.minY)
        let style = ChatStyleCache.shared.style(for: traitCollection.preferredContentSizeCategory)
        label.font = RetryCapsuleMetrics.font(style)
        let g = RetryCapsuleMetrics.glyph(style)
        glyph.image = UIImage(systemName: "arrow.clockwise", withConfiguration: UIImage.SymbolConfiguration(pointSize: g * 0.8, weight: .semibold))
        glyph.frame = CGRect(x: capsuleInSelf.minX + RetryCapsuleMetrics.padH, y: capsuleInSelf.midY - g / 2, width: g, height: g)
        let labelX = glyph.frame.maxX + RetryCapsuleMetrics.gap
        label.frame = CGRect(x: labelX, y: capsuleInSelf.minY, width: max(0, capsuleInSelf.maxX - RetryCapsuleMetrics.padH - labelX + 1),
                             height: capsuleInSelf.height)
        border.path = UIBezierPath(roundedRect: capsuleInSelf.insetBy(dx: 0.5, dy: 0.5), cornerRadius: capsuleInSelf.height / 2).cgPath
        plate.frame = capsuleInSelf
        plate.layer.cornerRadius = capsuleInSelf.height / 2
        recolor()
    }

    private func recolor() {
        let accent = ChatPalette.tint.resolvedColor(with: traitCollection)
        border.strokeColor = accent.withAlphaComponent(0.32).cgColor
        glyph.tintColor = accent
        label.textColor = accent
    }

    // [Mac AAA 2026-11-16] The Mac's press is the hover's deeper fill (`PointerEffects.dim`), not a fade.
    override var isHighlighted: Bool { didSet { alpha = PointerEffects.dim(isHighlighted, to: 0.5) } }
}

// MARK: - Error card

final class ChatErrorCell: ChatBaseCell, UIContextMenuInteractionDelegate {
    static let reuse = "error"
    private let card = UIView()
    private let glyph = CAShapeLayer()
    private let title = TextDrawView()
    private let reason = TextDrawView()
    private let closeButton = UIButton(type: .system).hqPad()
    private let detailsButton = UIButton(type: .system).hqPad()
    /// The primary recovery (spec 06 §5.6.1): a capsule of tint 16 % over the cell colour, tint text, a 14 pt glyph.
    private let retryButton = UIButton(type: .system).hqPad()
    private var copyText = ""

    /// Tint at 16 % over the error card's fill so the Retry capsule always stands out on the card.
    nonisolated static let retryFill = UIColor { @Sendable traits in
        let tint = ChatPalette.tint.resolvedColor(with: traits)
        let cell = ChatPalette.promptCard.resolvedColor(with: traits)
        var (tr, tg, tb, ta): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        var (cr, cg, cb, ca): (CGFloat, CGFloat, CGFloat, CGFloat) = (0, 0, 0, 0)
        tint.getRed(&tr, green: &tg, blue: &tb, alpha: &ta)
        cell.getRed(&cr, green: &cg, blue: &cb, alpha: &ca)
        let k: CGFloat = 0.16
        return UIColor(red: cr + (tr - cr) * k, green: cg + (tg - cg) * k, blue: cb + (tb - cb) * k, alpha: 1)
    }

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        styleChatCard(card, radius: HQShape.radius(14, .surface))
        contentView.addSubview(card)
        glyph.fillColor = nil
        glyph.lineWidth = 1.8
        glyph.lineCap = .round
        glyph.path = ChatGlyph.error.path(size: 18)
        card.layer.addSublayer(glyph)
        card.addSubview(title)
        card.addSubview(reason)
        var close = UIButton.Configuration.plain()
        close.image = UIImage(systemName: "xmark", withConfiguration: UIImage.SymbolConfiguration(pointSize: MacIdiom.half(14), weight: .semibold))
        close.baseForegroundColor = ChatPalette.tintText
        closeButton.configuration = close
        closeButton.accessibilityLabel = "Close"
        closeButton.addTarget(self, action: #selector(dismissTapped), for: .touchUpInside)
        card.addSubview(closeButton)
        var details = UIButton.Configuration.plain()
        details.image = UIImage(systemName: "info.circle", withConfiguration: UIImage.SymbolConfiguration(pointSize: MacIdiom.half(14), weight: .regular))
        details.imagePadding = 6
        details.baseForegroundColor = ChatPalette.tintText
        details.contentInsets = NSDirectionalEdgeInsets(top: dp(10), leading: dp(12), bottom: dp(10), trailing: dp(12))
        details.titleLineBreakMode = .byTruncatingTail
        detailsButton.configuration = details
        detailsButton.addTarget(self, action: #selector(detailsTapped), for: .touchUpInside)
        detailsButton.accessibilityIdentifier = "chat.error-details"
        card.addSubview(detailsButton)
        var retry = UIButton.Configuration.plain()
        retry.image = UIImage(systemName: "arrow.clockwise", withConfiguration: UIImage.SymbolConfiguration(pointSize: MacIdiom.half(14), weight: .semibold))
        retry.imagePadding = 6
        retry.baseForegroundColor = ChatPalette.tintText
        retry.contentInsets = NSDirectionalEdgeInsets(top: dp(10), leading: dp(12), bottom: dp(10), trailing: dp(12))
        retry.background.backgroundColor = ChatErrorCell.retryFill
        retry.cornerStyle = .capsule
        retry.titleLineBreakMode = .byTruncatingTail
        retryButton.configuration = retry
        retryButton.isHidden = true
        retryButton.accessibilityIdentifier = "chat.error-retry"
        retryButton.addTarget(self, action: #selector(retryTapped), for: .touchUpInside)
        card.addSubview(retryButton)
        #if targetEnvironment(macCatalyst)
        // [Mac AAA 2026-11-16] The card's Close, Details and Retry answer the pointer (the transcript is left out of
        // `PointerEffects`' sweep); the icon-only Close names itself.
        PointerEffects.button(closeButton)
        PointerEffects.surface(detailsButton, pill: true)
        PointerEffects.button(retryButton)
        closeButton.toolTip = "Close"
        #endif
        card.addInteraction(UIContextMenuInteraction(delegate: self))
        card.isAccessibilityElement = false
        registerForTraitChanges([UITraitUserInterfaceStyle.self, ThemeGenerationTrait.self]) { (cell: ChatErrorCell, _) in
            cell.styleChatCard(cell.card, radius: HQShape.radius(14, .surface))
            cell.glyph.strokeColor = ChatPalette.alertRed.resolvedColor(with: cell.traitCollection).cgColor
        }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func configure(_ row: ChatRow, layout: RowLayout) {
        super.configure(row, layout: layout)
        guard case .error(let e) = layout.content else { return }
        card.frame = e.cardFrame
        styleChatCard(card, radius: HQShape.radius(14, .surface))
        CATransaction.begin(); CATransaction.setDisableActions(true)
        glyph.frame = e.glyphFrame
        glyph.strokeColor = ChatPalette.alertRed.resolvedColor(with: traitCollection).cgColor
        CATransaction.commit()
        title.frame = e.titleFrame
        title.set(layout: e.title)
        reason.frame = e.reasonFrame
        reason.set(layout: e.reason)
        copyText = e.copyText
        closeButton.frame = e.closeFrame
        detailsButton.frame = e.detailsFrame
        let font = ChatStyleCache.shared.style(for: traitCollection.preferredContentSizeCategory).errorBody
        // The icons grow with the words beside them (14 pt beside 15 pt Subheadline at the default size).
        let icon = (font.pointSize * 14 / 15).rounded()
        var close = closeButton.configuration
        close?.image = UIImage(systemName: "xmark", withConfiguration: UIImage.SymbolConfiguration(pointSize: icon, weight: .semibold))
        closeButton.configuration = close
        var details = detailsButton.configuration
        details?.attributedTitle = AttributedString("Details", attributes: AttributeContainer([.font: font]))
        details?.image = UIImage(systemName: "info.circle", withConfiguration: UIImage.SymbolConfiguration(pointSize: icon, weight: .regular))
        detailsButton.configuration = details
        if let frame = e.retryFrame {
            retryButton.isHidden = false
            retryButton.frame = frame
            var retry = retryButton.configuration
            retry?.attributedTitle = AttributedString(e.chooseModel ? "Choose a Model" : RetryCapsuleMetrics.title, attributes: AttributeContainer([.font: font]))
            retry?.image = e.chooseModel ? nil : UIImage(systemName: "arrow.clockwise", withConfiguration: UIImage.SymbolConfiguration(pointSize: icon, weight: .semibold))
            retryButton.configuration = retry
            retryButton.accessibilityLabel = e.chooseModel ? "Choose a Model" : nil
            chooseModel = e.chooseModel
        } else {
            retryButton.isHidden = true
        }
        title.isAccessibilityElement = true
        title.accessibilityLabel = e.title.text.string + ". " + e.reason.text.string
        title.accessibilityTraits = .staticText
    }

    @objc private func dismissTapped() { delegate?.chatCellDismissError(rowId: rowId) }
    @objc private func detailsTapped() { delegate?.chatCellErrorDetails(rowId: rowId, details: copyText) }
    private var chooseModel = false
    @objc private func retryTapped() {
        Haptics.play(.light)
        if chooseModel { delegate?.chatCellChooseModel(); return }
        delegate?.chatCellRetry(rowId: rowId)
    }

    func contextMenuInteraction(_ interaction: UIContextMenuInteraction, configurationForMenuAtLocation location: CGPoint) -> UIContextMenuConfiguration? {
        let text = copyText
        return UIContextMenuConfiguration(identifier: nil, previewProvider: nil) { _ in
            UIMenu(children: [UIAction(title: "Copy Details", image: UIImage(systemName: "doc.on.doc")) { _ in
                UIPasteboard.general.string = text
                Haptics.play(.success)
            }])
        }
    }
}

// MARK: - Waiting capsule (spec 06 §3.4)

/// [thinking] The bot's face, a 40×24 capsule in the bot bubble's colour with three typing dots, then "Ivy is thinking…"
/// in Footnote label-2 (owner, 2026-10-27; it was the desktop's dither square and "Waiting for <model>"). A timer joins
/// beside the words, and after 60 s with no step running they become "Ivy is still thinking…" / "still working…"
/// (`WaitingRow.longLabel`; owner, 2026-10-29: the desktop's "No reply yet" looked like a failure while the bot worked).
final class ChatWaitingCell: ChatBaseCell {
    static let reuse = "waiting"
    /// The typing dots: each brightens in turn, 0.2 s apart, every 1.2 s. Still (all at 60 %) under Reduce Motion.
    private let capsule = UIView()
    private let dots: [UIView] = (0..<3).map { _ in UIView() }
    private let label = UILabel()
    /// [thinking] How long it has waited, "· 0:12", from 10 s on (a quick reply never shows a counter), in the line's
    /// size and the quieter grey, steady-width digits (owner, 2026-10-27: the small blue "1s" read as a link).
    private let timerLabel = UILabel()
    private var timerShown = false
    private var waitLabel = ""
    private var longLabel: String?
    private var doing = false
    /// The room the words and the timer share (the layout's text width).
    private var room: CGFloat = 0
    private var since = Date()
    private var timer: Timer?
    private var visibilityObserver: NSObjectProtocol?
    /// [groups] A room's typing row: the label as it is, the member's face in the face column.
    private var plain = false
    private var face: HeadView?
    /// [thinking] The chat's own bot, leading the dots.
    private var botFace: HeadView?
    /// A tap opens the turn's steps (`WaitingRow.opensSteps`).
    private lazy var stepsTap = UITapGestureRecognizer(target: self, action: #selector(showSteps))

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        capsule.backgroundColor = ChatPalette.botBubble
        capsule.layer.cornerCurve = .continuous
        contentView.addSubview(capsule)
        for dot in dots {
            dot.backgroundColor = ChatPalette.label2
            dot.layer.cornerRadius = dp(4)
            capsule.addSubview(dot)
        }
        label.textColor = ChatPalette.label2
        label.lineBreakMode = .byTruncatingTail
        contentView.addSubview(label)
        timerLabel.textColor = ChatPalette.label3
        timerLabel.alpha = 0
        contentView.addSubview(timerLabel)
        isAccessibilityElement = true
        accessibilityTraits = .updatesFrequently
        contentView.addGestureRecognizer(stepsTap)
        #if targetEnvironment(macCatalyst)
        contentView.addInteraction(stepsTip)
        #endif
        visibilityObserver = NotificationCenter.default.addObserver(forName: AppVisibility.didChange, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.syncRunning() }
        }
    }

    isolated deinit {
        if let visibilityObserver { NotificationCenter.default.removeObserver(visibilityObserver) }
        timer?.invalidate()
    }

    override var isHidden: Bool {
        didSet {
            if isHidden != oldValue { syncRunning() }
        }
    }

    /// Whether the elapsed-time repeating timer is currently running (tests).
    var isTimerRunning: Bool { timer != nil }

    /// Stops timers, dot animations, and shimmer when the cell leaves the screen, is hidden inside a thread row, or
    /// is returned to the reuse pool.
    func stop() {
        timer?.invalidate()
        timer = nil
        for dot in dots { dot.layer.removeAnimation(forKey: "typing") }
        Shimmer.set(false, on: label)
    }

    override func prepareForReuse() {
        super.prepareForReuse()
        stop()
    }

    #if targetEnvironment(macCatalyst)
    /// [mac] Stress test 2026-10-31: nothing under the pointer said the thinking row opens its steps.
    private let stepsTip = UIToolTipInteraction(defaultToolTip: "Show Steps")
    #endif

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    @objc private func showSteps() {
        Haptics.play(.selection)
        delegate?.chatCellShowLiveSteps()
    }

    override func accessibilityActivate() -> Bool {
        guard stepsTap.isEnabled else { return false }
        showSteps()
        return true
    }

    override func configure(_ row: ChatRow, layout: RowLayout) {
        super.configure(row, layout: layout)
        guard case .waiting(let w) = layout.content, case .waiting(let spec) = row.kind else { return }
        stepsTap.isEnabled = spec.opensSteps && !spec.plain
        #if targetEnvironment(macCatalyst)
        stepsTip.isEnabled = stepsTap.isEnabled   // [mac] 2026-10-31: the pointer's word for the click
        #endif
        accessibilityTraits = stepsTap.isEnabled ? [.updatesFrequently, .button] : .updatesFrequently
        accessibilityHint = stepsTap.isEnabled ? "Shows every step" : nil
        // [backdrop] On a picture the pill keeps the bubbles' column: what it holds moves in by its inset, and the words
        // leave room for its far end.
        let inset = Backdrop.chats.shows ? Self.pillInset : 0
        capsule.frame = w.capsule.offsetBy(dx: inset, dy: 0)
        capsule.layer.cornerRadius = w.capsule.height / 2
        // On the pill the dots stand on the pill in the words' ink, with no grey capsule of their own (owner, 2026-11-01:
        // the solid capsule inside the glass "looks cheap"), 12 pt in from its round end and 11 pt before the words.
        // [refine 2026-12-08] Mac: no grey capsule behind the three dots on a plain page either. The dots and the
        // words read without a plate (the same "looks cheap" call, applied off the pill too). The dots keep their
        // place, so nothing in the row moves. The iPhone keeps its capsule.
        capsule.backgroundColor = inset > 0 || DeviceWord.isMac ? .clear : ChatPalette.botBubble
        let side: CGFloat = 6, spacing: CGFloat = 5
        var x = inset > 0 ? 12 - inset : ((w.capsule.width - (3 * side + 2 * spacing)) / 2).rounded()
        for dot in dots {
            dot.backgroundColor = inset > 0 ? ChatPalette.label : ChatPalette.label2
            dot.frame = CGRect(x: x, y: ((w.capsule.height - side) / 2).rounded(), width: side, height: side)
            x += side + spacing
        }
        let notice = ChatStyleCache.shared.style(for: traitCollection.preferredContentSizeCategory).notice
        label.font = notice
        timerLabel.font = HQFont.monoDigitFace(ofSize: notice.pointSize)
        label.frame = w.textFrame.offsetBy(dx: inset, dy: 0)
        room = max(0, w.textFrame.width - (inset > 0 ? inset + Self.pillTrail : 0))
        waitLabel = spec.label
        longLabel = spec.longLabel
        doing = spec.doing                                                                       // [toolnow]
        since = spec.since
        plain = spec.plain                                                                         // [groups]
        if let sender = spec.sender {
            let view = face ?? {
                let made = HeadView(side: TextLayout.senderFace)
                made.isUserInteractionEnabled = false
                contentView.addSubview(made)
                face = made
                return made
            }()
            view.isHidden = false
            view.frame = CGRect(x: ChatMetrics.sideInset, y: w.capsule.midY - TextLayout.senderFace / 2,
                                width: TextLayout.senderFace, height: TextLayout.senderFace)
            view.configure(raw: sender.head, profile: sender.profile)
        } else {
            face?.isHidden = true
        }
        if let frame = w.face, let bot = spec.bot {                                               // [thinking]
            let view = botFace ?? {
                let made = HeadView(side: WaitingLayout.face)
                made.isUserInteractionEnabled = false
                contentView.addSubview(made)
                botFace = made
                return made
            }()
            view.isHidden = false
            view.frame = frame.offsetBy(dx: inset, dy: 0)
            view.configure(raw: bot.head, profile: bot.profile)
        } else {
            botFace?.isHidden = true
        }
        accessibilityIdentifier = plain ? "chat.typing" : "chat.waiting"
        tick(force: true)
        syncRunning()
    }

    /// `turnStatusCopy(label, elapsed)`: what VoiceOver hears.
    static func words(label: String, long: String? = nil, elapsed: TimeInterval, doing: Bool = false) -> String {
        let seconds = max(0, Int(elapsed))
        let text = line(label: label, long: long, seconds: seconds, doing: doing)
        if seconds >= 10 { return text + String(format: " · %d:%02d", seconds / 60, seconds % 60) }
        return text
    }

    /// The words before the timer: `long` takes over at 60 s unless a step is running.
    static func line(label: String, long: String?, seconds: Int, doing: Bool) -> String {
        seconds >= 60 && !doing ? (long ?? label) : label
    }

    /// The counter beside the line: nothing for the first 10 s, then "· 0:12", "· 1:05" (one format, so the width
    /// never jumps at a minute), the same clock VoiceOver reads (`words`).
    static func elapsed(_ seconds: Int) -> String {
        seconds < 10 ? "" : String(format: "· %d:%02d", seconds / 60, seconds % 60)
    }

    private func tick(force: Bool = false) {
        let seconds = max(0, Int(Date().timeIntervalSince(since)))
        let text = plain ? waitLabel : Self.line(label: waitLabel, long: longLabel, seconds: seconds, doing: doing)
        let time = plain ? "" : Self.elapsed(seconds)
        // [toolnow] A long step's words end in "…" before the timer, which always shows whole (owner, 2026-10-28: the
        // step ran under the timer and off the row).
        let reserve: CGFloat = time.isEmpty ? 0 : ceil((time as NSString).size(withAttributes: [.font: timerLabel.font as Any]).width) + dp(5)
        if label.text != text || force || (time.isEmpty != (timerLabel.text ?? "").isEmpty) {
            label.text = text
            let natural = ceil(label.sizeThatFits(CGSize(width: CGFloat.greatestFiniteMagnitude, height: label.frame.height)).width)
            label.frame.size.width = max(0, min(room - reserve, natural))
            Shimmer.set(window != nil && !isHidden && AppVisibility.shared.isVisible, on: label, contentToken: text.hashValue)                      // the desktop's waiting hint shimmers (V:thread/status.tsx:55)
        }
        if timerLabel.text != time || force {
            timerLabel.text = time
            timerLabel.sizeToFit()
        }
        timerLabel.frame.origin = CGPoint(x: label.frame.maxX + dp(5), y: (label.frame.midY - timerLabel.frame.height / 2).rounded())
        let show = !time.isEmpty
        var widened = false
        if show != timerShown || force {
            let fade = show && !timerShown && !force && !HQMotion.reduced
            timerShown = show
            if fade {
                widened = true
                // The pill widens as the timer fades in.
                UIView.animate(withDuration: HQMotion.move) {                                // HQMotion.reduced checked above
                    self.timerLabel.alpha = 1
                    self.placePill(force: false)
                }
            } else {
                timerLabel.alpha = show ? 1 : 0
            }
        }
        if !widened { placePill(force: force) }
        accessibilityLabel = plain ? waitLabel : Self.words(label: waitLabel, long: longLabel, elapsed: Date().timeIntervalSince(since), doing: doing)
    }

    /// [backdrop] On a chat background, one frosted pill (glass until 2026-11-01) holds the dots, the words and the timer (owner, 2026-11-01: "with a
    /// background, the tool calls at the bottom are hard to read"), 3 pt round where the dots' capsule sits.
    /// It follows the words as the step changes. On it the words and the timer take the primary label: the page's label-2
    /// and label-3 measured 3.9:1 and less on dark glass over a picture, and 80–85 % ink still 4.1–4.2:1 (spec 06 §8 asks
    /// 4.5:1).
    private static let pillInset: CGFloat = 3, pillTrail: CGFloat = 10
    private var pillRect: CGRect?
    private func placePill(force: Bool) {
        let lead = (botFace.flatMap { $0.isHidden ? nil : $0.frame.minX } ?? capsule.frame.minX) - Self.pillInset
        let trail = (timerShown ? timerLabel.frame.maxX : label.frame.maxX) + Self.pillTrail
        let h = max(capsule.frame.height, ceil(label.font.lineHeight)) + MacIdiom.pt(2) * Self.pillInset
        let rect = CGRect(x: lead, y: (capsule.frame.midY - h / 2).rounded(), width: trail - lead, height: h)
        guard force || rect != pillRect else { return }
        pillRect = rect
        placeBacking(rect, radius: h / 2)
        label.textColor = showsBacking ? ChatPalette.label : ChatPalette.label2
        timerLabel.textColor = showsBacking ? ChatPalette.label : ChatPalette.label3
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        syncRunning()
    }

    private func syncRunning() {
        guard window != nil, !isHidden, AppVisibility.shared.isVisible else {
            stop()
            return
        }
        animate()
        if !waitLabel.isEmpty {
            Shimmer.set(true, on: label, contentToken: (label.text ?? waitLabel).hashValue)
        }
        if timer == nil {
            let timer = Timer(timeInterval: 1, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.tick() } }
            timer.tolerance = 0.25
            RunLoop.main.add(timer, forMode: .common)
            self.timer = timer
            tick(force: false)
        }
    }

    /// The dots brighten in turn on one shared clock, so a re-used cell doesn't restart the wave.
    private func animate() {
        guard !HQMotion.reduced, AppVisibility.shared.isVisible else {
            for dot in dots { dot.layer.removeAnimation(forKey: "typing"); dot.alpha = 0.6 }
            return
        }
        let period: CFTimeInterval = 1.2
        for (index, dot) in dots.enumerated() where dot.layer.animation(forKey: "typing") == nil {
            dot.alpha = 1
            let wave = CAKeyframeAnimation(keyPath: "opacity")   // HQMotion.reduced checked above
            wave.values = [0.3, 1, 0.3, 0.3]
            wave.keyTimes = [0, 0.25, 0.5, 1]
            wave.timingFunctions = [CAMediaTimingFunction(name: .easeInEaseOut), CAMediaTimingFunction(name: .easeInEaseOut),
                                    CAMediaTimingFunction(name: .linear)]
            wave.duration = period
            wave.repeatCount = .infinity
            wave.timeOffset = fmod(CACurrentMediaTime() - Double(index) * 0.2 + period, period)
            wave.isRemovedOnCompletion = false
            wave.preferredFrameRateRange = HQMotion.pulseFrameRate
            dot.layer.add(wave, forKey: "typing")
        }
    }
}

// MARK: - Action row (latest reply)

/// Under the latest settled reply (spec 06 §2.5; S:ui-chat/composer.tsx CHT-05): Copy · Regenerate · More, 44 pt circles
/// with 20 pt glyphs in label-2 and a Fill 3 press fill; Copy's glyph turns into a check for 1.5 s after copying. More
/// holds what didn't fit (Share, Select Text, Branch in New Chat). [talk] Read Aloud sits second, as on the web: Copy ·
/// Read Aloud · Regenerate · More (docs/spec/3x-talk.md §7.1).
final class ChatActionsCell: ChatBaseCell {
    static let reuse = "actions"
    private let readButton = UIButton(type: .custom).hqPad()
    private let readSpinner = UIActivityIndicatorView(style: .medium)
    private var readState: ReadAloudCenter.Button?
    private let copyButton = UIButton(type: .custom).hqPad()
    private let regenerateButton = UIButton(type: .custom).hqPad()
    private let moreButton = UIButton(type: .custom).hqPad()
    private var copyText = ""
    private var restore: DispatchWorkItem?
    /// [transcript] How long the turn took, at the trailing edge (docs/spec/3x-transcript.md §6.6).
    private let durationLabel = UILabel()
    private var buttonsMaxX: CGFloat = 0
    private var buttonsMidY: CGFloat = 0

    override init(style: UITableViewCell.CellStyle, reuseIdentifier: String?) {
        super.init(style: style, reuseIdentifier: reuseIdentifier)
        durationLabel.textColor = ChatPalette.label2
        durationLabel.textAlignment = .right
        durationLabel.isAccessibilityElement = true
        durationLabel.accessibilityIdentifier = "chat.turn-duration"
        durationLabel.isHidden = true
        contentView.addSubview(durationLabel)
        for (button, label, id) in [(copyButton, "Copy", "chat.copy-reply"), (readButton, "Read Aloud", "chat.read-reply"),
                                    (regenerateButton, "Regenerate", "chat.regenerate-reply"), (moreButton, "More", "chat.reply-more")] {
            button.layer.cornerRadius = dp(22)
            button.tintColor = ChatPalette.label2
            button.accessibilityLabel = label
            button.accessibilityIdentifier = id
            // [a11y] The icons keep their size at the accessibility text sizes; a hold shows one large, named.
            button.showsLargeContentViewer = true
            button.largeContentTitle = label
            button.scalesLargeContentImage = true
            button.addInteraction(UILargeContentViewerInteraction())
            button.addTarget(self, action: #selector(pressed(_:)), for: [.touchDown, .touchDragEnter])
            button.addTarget(self, action: #selector(released(_:)), for: [.touchUpInside, .touchUpOutside, .touchCancel, .touchDragExit])
            contentView.addSubview(button)
        }
        setGlyph("doc.on.doc")
        regenerateButton.setImage(glyph("arrow.clockwise"), for: .normal)
        moreButton.setImage(glyph("ellipsis"), for: .normal)
        copyButton.addTarget(self, action: #selector(copyTapped), for: .touchUpInside)
        regenerateButton.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            Haptics.play(.selection)
            self.delegate?.chatCellRegenerate(rowId: self.rowId)
        }, for: .touchUpInside)
        moreButton.showsMenuAsPrimaryAction = true
        // [talk]
        readSpinner.hidesWhenStopped = true
        readSpinner.isUserInteractionEnabled = false
        readButton.addSubview(readSpinner)
        readButton.addAction(UIAction { [weak self] _ in
            guard let self else { return }
            self.delegate?.chatCellToggleReadAloud(rowId: self.rowId)
        }, for: .touchUpInside)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    /// [talk] The button's three looks: the speaker glyph; a spinner while the audio is fetched; a tinted Stop that
    /// pulses while this reply is being read.
    func refreshReadAloud() {
        let state = delegate?.chatCellReadAloud(rowId: rowId)
        readButton.isHidden = state == nil
        guard let state, state != readState else { readState = state; return }
        readState = state
        readButton.accessibilityLabel = state.label
        readButton.largeContentTitle = state.label
        readButton.layer.removeAnimation(forKey: "pulse")
        switch state {
        case .idle:
            readSpinner.stopAnimating()
            readButton.tintColor = ChatPalette.label2
            readButton.setImage(glyph("speaker.wave.2"), for: .normal)
        case .preparing:
            readButton.setImage(nil, for: .normal)
            readSpinner.startAnimating()
        case .speaking:
            readSpinner.stopAnimating()
            readButton.tintColor = ChatPalette.tint
            readButton.setImage(glyph("stop.circle"), for: .normal)   // the outline the hold menu uses, at the row's weight
            guard !HQMotion.reduced else { break }
            let pulse = CABasicAnimation(keyPath: "opacity")
            pulse.fromValue = 1
            pulse.toValue = 0.55
            pulse.duration = 0.7
            pulse.autoreverses = true
            pulse.repeatCount = .infinity
            pulse.preferredFrameRateRange = HQMotion.pulseFrameRate
            readButton.layer.add(pulse, forKey: "pulse")
        }
    }

    /// [a11y] 17 pt at the standard sizes; grows with the text up to 26 pt, which still sits inside the 44 pt circle
    /// (stress round 2: the icons stayed small under 40 pt message text).
    static func glyphPointSize(for category: UIContentSizeCategory) -> CGFloat {
        // [ui-sizing 2026-11-09] × UI Scale too (iPhone and iPad): at 150 % they stayed 17 pt under 25 pt words.
        let scaled = UIFontMetrics(forTextStyle: .body).scaledValue(for: 17, compatibleWith: UITraitCollection(preferredContentSizeCategory: category))
            * HQFont.glyphScale
        return min(dp(26), max(dp(17), scaled.rounded()))
    }

    private func glyph(_ name: String) -> UIImage? {
        let size = Self.glyphPointSize(for: traitCollection.preferredContentSizeCategory)
        return UIImage(systemName: name, withConfiguration: UIImage.SymbolConfiguration(pointSize: size, weight: .regular))
    }

    override func configure(_ row: ChatRow, layout: RowLayout) {
        super.configure(row, layout: layout)
        guard case .actions(let a) = layout.content, case .actions(let spec) = row.kind else { return }
        copyButton.frame = a.copyFrame
        copyText = spec.copyText
        restore?.cancel()
        setGlyph("doc.on.doc")
        copyButton.accessibilityLabel = "Copy"   // a reused row isn't "Copied"
        // [talk] Read Aloud takes the second place; the others move one 48 pt step along.
        readState = nil
        readButton.setImage(nil, for: .normal)
        readButton.frame = a.copyFrame.offsetBy(dx: dp(48), dy: 0)
        readSpinner.center = CGPoint(x: dp(22), y: dp(22))
        refreshReadAloud()
        let step: CGFloat = readButton.isHidden ? 0 : 48
        regenerateButton.setImage(glyph("arrow.clockwise"), for: .normal)   // [a11y] at the current text size
        moreButton.setImage(glyph("ellipsis"), for: .normal)
        // MENUS: Regenerate and More beside Copy, when the chat offers them.
        let regenerate = delegate?.chatCellOffersRegenerate ?? false
        regenerateButton.isHidden = !regenerate
        regenerateButton.frame = a.copyFrame.offsetBy(dx: dp(48) + step, dy: 0)
        let more = UIMenu(children: [UIDeferredMenuElement.uncached { [weak self] completion in
            guard let self, let menu = self.delegate?.chatCellReplyMore(rowId: self.rowId, source: self.moreButton) else { completion([]); return }
            completion(menu.children)
        }])
        moreButton.menu = more
        moreButton.isHidden = !regenerate
        moreButton.frame = a.copyFrame.offsetBy(dx: (regenerate ? dp(96) : dp(48)) + step, dy: 0)
        // [transcript] The duration mark.
        buttonsMaxX = (regenerate ? moreButton.frame : readButton.isHidden ? copyButton.frame : readButton.frame).maxX
        buttonsMidY = a.copyFrame.midY
        durationLabel.text = spec.duration
        durationLabel.accessibilityLabel = spec.durationSpoken
        durationLabel.font = HQFont.face(ofSize: min(HQFont.preferred(.caption1, compatibleWith: traitCollection).pointSize, 20))
        placeDuration()
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        placeDuration()
    }

    /// At the trailing edge, level with the buttons; left out when the row is too narrow for the buttons and the mark.
    private func placeDuration() {
        guard let text = durationLabel.text, !text.isEmpty else { durationLabel.isHidden = true; return }
        let size = durationLabel.sizeThatFits(CGSize(width: dp(200), height: dp(44)))
        let column = bounds.width - 2 * ReadableColumn.fit(pane: bounds.width).margin   // [m9/ipad] the readable column
        let x = column - ChatMetrics.sideInset - dp(6) - size.width
        durationLabel.isHidden = x < buttonsMaxX + 12
        durationLabel.frame = CGRect(x: x, y: buttonsMidY - size.height / 2, width: size.width, height: size.height).integral
    }

    private func setGlyph(_ name: String) {
        copyButton.setImage(glyph(name), for: .normal)
    }

    @objc private func pressed(_ sender: UIButton) { sender.backgroundColor = ChatPalette.fill3 }
    @objc private func released(_ sender: UIButton) { UIView.animate(withDuration: HQMotion.quick) { sender.backgroundColor = .clear } }   // motion-ok: colour only

    @objc private func copyTapped() {
        ChatTapCopy.writePlainText(copyText)
        Haptics.play(.success)
        ChatTapCopy.acknowledge(over: self, localCheck: true)
        copyButton.hqBlurMorph { [weak self] in self?.setGlyph("checkmark") }
        copyButton.accessibilityLabel = "Copied"
        restore?.cancel()
        let work = DispatchWorkItem { [weak self] in
            self?.copyButton.hqBlurMorph { [weak self] in self?.setGlyph("doc.on.doc") }
            self?.copyButton.accessibilityLabel = "Copy"
        }
        restore = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5, execute: work)
    }
}

/// One tap on code copies it: the pasteboard, a success tap, the "Copied" toast and, on a card, its check.
enum ChatTapCopy {
    /// On Mac Catalyst, assigning .string can also publish a URL for text starting with "Subject:".
    /// Mail editors may prefer that percent-encoded URL over the original text.
    static func writePlainText(_ text: String, to pasteboard: UIPasteboard = .general) {
        pasteboard.setData(Data(text.utf8), forPasteboardType: UTType.utf8PlainText.identifier)
    }

    static func copy(_ text: String, from block: BlockView) {
        writePlainText(text)
        Haptics.play(.success)
        acknowledge(over: block, localCheck: block.showCopied())
    }

    /// During Undo, keep feedback beside the copied content wherever it has a visible Copy button.
    static func acknowledge(over view: UIView, localCheck: Bool) {
        if localCheck, HQToast.recovery(in: view) != nil {
            HQAnnounce.say("Copied")
        } else {
            HQToast.copied(over: view)
        }
    }
}

/// [perf] A bubble whose VoiceOver label, value, and custom actions are built lazily when an accessibility client
/// reads them, not when the cell is configured.
final class SpokenLabelView: UIView {
    var spoken: (() -> String?)?
    var spokenValue: (() -> String?)?
    var spokenActions: (() -> [UIAccessibilityCustomAction])?

    override var accessibilityLabel: String? {
        get { spoken?() ?? super.accessibilityLabel }
        set { super.accessibilityLabel = newValue }
    }

    override var accessibilityValue: String? {
        get { spokenValue?() ?? super.accessibilityValue }
        set { spokenValue = nil; super.accessibilityValue = newValue }
    }

    override var accessibilityCustomActions: [UIAccessibilityCustomAction]? {
        get { spokenActions?() ?? super.accessibilityCustomActions }
        set { spokenActions = nil; super.accessibilityCustomActions = newValue }
    }
}

/// The words of a bubble with photos or controls, labelled the same lazy way (`SpokenLabelView`).
final class SpokenLabelElement: UIAccessibilityElement {
    var spoken: (() -> String?)?
    var spokenValue: (() -> String?)?
    var spokenActions: (() -> [UIAccessibilityCustomAction])?

    override var accessibilityLabel: String? {
        get { spoken?() ?? super.accessibilityLabel }
        set { super.accessibilityLabel = newValue }
    }

    override var accessibilityValue: String? {
        get { spokenValue?() ?? super.accessibilityValue }
        set { spokenValue = nil; super.accessibilityValue = newValue }
    }

    override var accessibilityCustomActions: [UIAccessibilityCustomAction]? {
        get { spokenActions?() ?? super.accessibilityCustomActions }
        set { spokenActions = nil; super.accessibilityCustomActions = newValue }
    }
}

/// [glass-bubbles] Chat bubbles as Liquid Glass (Theme › Chat Bubbles › Glass, the iOS look; owner 2026-11-01). The
/// glass carries the skin's own bubble colour, so a plain page still shows that skin's bubble and a Chat Background shows
/// through it: replies at 55 %, yours at 85 % (white text keeps 4.5:1 on its colour), both at 90 % under Increase
/// Contrast. Untinted glass was tried first: clear glass failed 4.5:1 over a busy picture, and plain glass drew every skin's
/// replies the same white. Cards of rows (changed files, an opened run) stay solid (spec 06 §8 rule 5).
nonisolated enum GlassBubbles {
    static let replyTint: CGFloat = 0.55
    static let ownTint: CGFloat = 0.85
    static let contrastTint: CGFloat = 0.9

    /// [mac] Offered on the Mac too (owner 2026-11-09: "Can you do Liquid Glass on mac?"). It was left out after Catalyst
    /// drew the glass without its tint (2026-11-01, macOS 27 Debug build: your messages came out the replies' grey); on
    /// macOS 27.0.1 the tint draws (your messages blue at 85 %, the replies the skin's grey), so the Mac has the same three
    /// styles. A second tint laid inside the glass, as the sidebar's panel has, drew them twice as strong.
    static var offered: Bool { true }
    /// Glass is on (and the look is the iOS one), and Reduce Transparency is off.
    static var applies: Bool { offered && ThemeTable.glassBubbles && !HQAccessibility.reduceTransparency }

    /// `replyTint`: a skin's own share for replies (`SkinOwnLook.replyGlassTint`) instead of `replyTint`.
    /// [bubble-ink] `ink`: the words drawn on your message. Its colour is moved away from them (`ThemeMath.seeThrough`)
    /// until they read at 4.5:1 (7:1 under Increase Contrast, as far as it goes) over whatever can show through: on a
    /// Chat Background any part of a picture, so both white and black; on the plain page, the page. A slate, sky-blue or
    /// green message over a light photo measured 3.5:1 on screen, as the arithmetic says. A reply is left as it is: at
    /// its lighter share the glass's own frosting carries it (5.1:1 at worst on screen, where the arithmetic said 3.6).
    /// nil `ink`: the colour as it is.
    static func tint(_ colour: UIColor, mine: Bool, increaseContrast: Bool, replyTint ownReply: CGFloat? = nil,
                     ink: UIColor? = nil, page: UIColor? = nil, overPicture: Bool = false) -> UIColor {
        let alpha = increaseContrast ? contrastTint : mine ? ownTint : ownReply ?? replyTint
        let share = colour.cgColor.alpha * alpha
        guard mine, let ink else { return colour.withAlphaComponent(share) }
        let ground = page.map(rgba) ?? .white
        let behind: [RGBA] = overPicture ? [.white, .black] : [ground]
        let fill = ThemeMath.seeThrough(rgba(colour), alpha: Double(share), ink: rgba(ink), behind: behind,
                                        ratio: increaseContrast ? 7 : 4.5)
        return fill.alpha(Double(share)).uiColor
    }

    private static func rgba(_ colour: UIColor) -> RGBA {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        colour.getRed(&r, green: &g, blue: &b, alpha: &a)
        return RGBA(unit: Double(r), Double(g), Double(b), Double(a))
    }

    /// The outline's corners in screen terms (`BubbleShape`): outer corners match Theme › Bubble Corners, and
    /// consecutive grouped messages tighten their shared speaking-side corners to Sand's `6 pt`.
    static func corners(_ key: BubbleShape.Key) -> (topLeft: CGFloat, topRight: CGFloat, bottomLeft: CGFloat, bottomRight: CGFloat) {
        let round = min(ChatMetrics.bubbleRadius, min(key.width, key.height) / 2)
        guard round >= 12, key.joinsAbove || key.joinsBelow else { return (round, round, round, round) }
        let inner = min(6, round)
        let tl = (!key.mine && key.joinsAbove) ? inner : round
        let tr = (key.mine && key.joinsAbove) ? inner : round
        let bl = (!key.mine && key.joinsBelow) ? inner : round
        let br = (key.mine && key.joinsBelow) ? inner : round
        return (tl, tr, bl, br)
    }

    // MARK: [reply-backing] Tall bubbles

    // Tester 2026-11-09, Glass bubbles over a Chat Background: "When I scroll sometimes the background for the
    // reply just vanishes and it shows just the chat background", never in a screenshot or recording (Tinted and Solid
    // were fine). The glass was the whole bubble: a long reply's is several screens tall, and the phone at times left
    // it out while scrolling; captures, drawn apart from the screen, still had it. The simulator never dropped it. A
    // bubble taller than the screen now has glass only on its part on screen and `sliceMargin` past each edge, square
    // where it is cut, so the cut's corners and rim are never seen; a shorter one keeps its glass whole, as before.

    /// How far past the screen's edges a tall bubble's glass reaches: a row that moves before the next realign (a cell
    /// laid out after the table) still has its glass under it, and the cut stays off screen.
    static let sliceMargin: CGFloat = MacIdiom.pt(64)

    /// The part of a bubble its glass covers, in the bubble's terms, and whether it is cut off at the top or bottom.
    struct Slice: Equatable {
        var rect: CGRect
        var cutTop: Bool
        var cutBottom: Bool
    }

    /// `bubble` whole when it is no taller than `shown` (the window in the bubble's terms; nil: not in one), else its
    /// rows on screen and `sliceMargin` either side.
    static func slice(bubble: CGRect, shown: CGRect?) -> Slice {
        guard let shown, bubble.height > shown.height else { return Slice(rect: bubble, cutTop: false, cutBottom: false) }
        let top = max(bubble.minY, shown.minY - sliceMargin)
        let bottom = min(bubble.maxY, shown.maxY + sliceMargin)
        guard bottom > top else {
            // Off screen: nothing to draw.
            let y = min(max(top, bubble.minY), bubble.maxY)
            return Slice(rect: CGRect(x: bubble.minX, y: y, width: bubble.width, height: 0), cutTop: true, cutBottom: true)
        }
        return Slice(rect: CGRect(x: bubble.minX, y: top, width: bubble.width, height: bottom - top),
                     cutTop: top > bubble.minY, cutBottom: bottom < bubble.maxY)
    }

    /// Bubbles drawing glass now: every scroll step places a tall one's glass again.
    @MainActor private static let live = NSHashTable<BubbleShapeView>.weakObjects()

    @MainActor static func track(_ bubble: BubbleShapeView, _ on: Bool) {
        if on { live.add(bubble) } else { live.remove(bubble) }
    }

    /// The chat table laid out (a scroll step, a row moved): every glass bubble on the screen places its glass again.
    @MainActor static func realign() {
        guard live.count > 0 else { return }
        for bubble in live.allObjects where bubble.window != nil { bubble.placeGlass() }
    }
}
