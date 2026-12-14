import AVFoundation
import UIKit

/// Draws one piece of laid-out text (TextKit 1, the same layout `TextLayout` measured with). Redraws only when its
/// text or width changes, so streaming redraws just the block that grew.
final class TextDrawView: UIView {
    private(set) var textKit: TextKitLayout?
    private var text: NSAttributedString?
    private var width: CGFloat?
    /// Goes up whenever the drawing changes (the shimmer's glow re-snapshots the text only then).
    private(set) var drawGeneration = 0

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        backgroundColor = .clear
        contentMode = .topLeft
        isUserInteractionEnabled = false
        layer.drawsAsynchronously = false
        registerForTraitChanges([UITraitUserInterfaceStyle.self, ThemeGenerationTrait.self, PillInkTrait.self]) { (view: TextDrawView, _) in
            view.drawGeneration += 1
            view.setNeedsDisplay()
        }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func set(_ text: NSAttributedString?, width: CGFloat?) {
        if let text, let current = self.text, width == self.width {
            if text === current { return }
            // A re-rendered but identical string (a part that stopped changing, rendered again after an eviction):
            // keep the layout and the drawing.
            if text.length == current.length && text.isEqual(to: current) { return }
        }
        findInk = nil
        self.text = text
        self.width = width
        selection = nil
        textKit = text.map { TextKitPool.layout($0, width: width) }
        drawGeneration += 1
        setNeedsDisplay()
    }

    func set(layout: TextKitLayout?) {
        if layout === textKit { return }
        selection = nil
        findInk = nil
        textKit = layout
        text = layout?.text
        width = nil
        drawGeneration += 1
        setNeedsDisplay()
    }

    /// MENUS (Find in chat): ranges marked over the text — every match, the current one in its own colour.
    var findHighlights: [FindMark] = [] { didSet { if findHighlights != oldValue { drawGeneration += 1; setNeedsDisplay() } } }

    nonisolated struct FindMark: Hashable {
        var range: NSRange
        var current: Bool
    }

    /// [mac] What the mouse selected in this piece, drawn under the text in `selectionColor`.
    var selection: NSRange? { didSet { if selection != oldValue { drawGeneration += 1; setNeedsDisplay() } } }
    var selectionColor = DesktopFrost.tint(ChatPalette.tint)   // the theme's colour, as iOS's own selection

    override func draw(_ rect: CGRect) {
        if let textKit, let selection {
            selectionColor.setFill()
            for box in textKit.rects(for: selection) { UIBezierPath(rect: box).fill() }
        }
        textKit?.draw(at: .zero)
        // [theme review C1] Find marks go over the text on solid fills, and the matched words redraw on them in
        // `ChatFindHighlight.matchInk`, so they read whatever the bubble's own ink is.
        if let textKit, !findHighlights.isEmpty, let context = UIGraphicsGetCurrentContext() {
            let clip = UIBezierPath()
            for mark in findHighlights {
                (mark.current ? ChatFindHighlight.currentColor : ChatFindHighlight.matchColor).setFill()
                for box in textKit.rects(for: mark.range) {
                    let path = UIBezierPath(roundedRect: box.insetBy(dx: -dp(1.5), dy: 0), cornerRadius: dp(4))
                    path.fill()
                    if mark.current {
                        ChatFindHighlight.matchInk.setStroke()
                        path.lineWidth = 1
                        path.stroke()
                    }
                    clip.append(path)
                }
            }
            context.saveGState()
            clip.addClip()
            findInkLayout(textKit).drawGlyphs(at: .zero)
            context.restoreGState()
        }
    }

    /// The same text laid out at the same width with every character in the find ink (only its glyphs are drawn,
    /// clipped to the marks). Kept until the text changes.
    private var findInk: (source: TextKitLayout, layout: TextKitLayout)?
    private func findInkLayout(_ source: TextKitLayout) -> TextKitLayout {
        if let findInk, findInk.source === source { return findInk.layout }
        let inked = NSMutableAttributedString(attributedString: source.text)
        let all = NSRange(location: 0, length: inked.length)
        inked.addAttribute(.foregroundColor, value: ChatFindHighlight.matchInk, range: all)
        inked.removeAttribute(.backgroundColor, range: all)
        let layout = TextKitLayout(inked, width: source.container.size.width)
        findInk = (source, layout)
        return layout
    }

    func link(at point: CGPoint) -> URL? { textKit?.link(at: point) }
    func copyable(at point: CGPoint) -> String? { textKit?.copyable(at: point) }
}

/// One markdown block inside a bubble: prose, quote, code card or table. Its text is drawn in pieces (see
/// `TextPiece`), and only the pieces near the screen get a view, so a 30,000-character reply draws what shows.
final class BlockView: UIView, UIScrollViewDelegate {
    private let scroll = UIScrollView()
    private let content = UIView()
    private let grid = TableGridView()
    private var pieceViews: [Int: TextDrawView] = [:]
    private var spareViews: [TextDrawView] = []
    private var orderedPieces = true
    private var lastVisible: (indices: Range<Int>, x: CGFloat, width: CGFloat)?
    private var pieces: [TextPiece] = []
    private var hasLinks = false
    private var copyGlyphDone = false
    private var layoutWidth: CGFloat?
    /// [mac] Mac audit #11: each piece's selected range (by piece index) and its colour, kept while a piece has no view
    /// (scrolled far off, or not drawn yet) so the highlight is there again when it comes back.
    private var selectionMarks: [Int: NSRange] = [:]
    private var selectionTint: UIColor = DesktopFrost.tint(ChatPalette.tint)
    /// The screen's visible rect in this view's coordinates (nil = everything counts as visible).
    private var windowRect: CGRect?
    private let label = UILabel()
    private let copyButton = UIButton(type: .system).hqPad()
    private let bar = UIView()
    private let alertIcon = UIImageView()
    private let fadeView = GradientView()
    private let toggleButton = UIButton(type: .system).hqPad()
    private let bottomMask = CAGradientLayer()
    private var block: MarkdownBlock?
    private var scrollRow: (scope: String, id: String)?

    private func savedOffset(for next: MarkdownBlock, rowID: String?, scope: String) -> CGPoint {
        guard let rowID, let scrollRow, rowID == scrollRow.id, scope == scrollRow.scope else { return .zero }
        switch (block, next) {
        case let (.code(_, old, _, _)?, .code(_, new, _, _)) where old == new:
            return scroll.contentOffset
        case let (.table(old)?, .table(new)) where old.plain == new.plain:
            return scroll.contentOffset
        default:
            return .zero
        }
    }
    private var copyText = ""
    private var copyResetWork: DispatchWorkItem?
    /// The code clamp's toggle (spec 06 §2.6).
    var onToggleCode: (() -> Void)?
    /// [transcript] The table's expand button (docs/spec/3x-transcript.md §3.4, L309).
    var onExpandTable: ((MarkdownTable) -> Void)?
    /// [mermaid] Opens the expanded Mermaid diagram sheet with zoom and Copy PNG.
    var onExpandMermaid: ((MermaidDiagram) -> Void)?
    /// [transcript] A link chip's tap (§3.7).
    var onOpenLink: ((URL) -> Void)?
    /// Expanding an inline video card to the native full player (with optional cached URL and current timestamp).
    var onOpenVideo: ((URL?, MediaRef, CMTime?) -> Void)?
    private var chip: LinkChipView?
    /// A page card (`PageCardView`): a bot's HTML page pictured, opened live on a tap.
    private var pageCard: PageCardView?
    /// A rich inline video card (`VideoCardView`): plays inline in the bubble or expands to the native full player.
    private var videoCard: VideoCardView?
    private var phoneCard: PhoneChatCardControl?
    private var mermaidCard: MermaidCardView?
    /// [transcript] A table card's footer: its size and Expand, a button the width of the card.
    private let expandButton = TableFooterControl()
    /// [transcript] A wide table's edges fade where columns go on past them.
    private let edgeFade = CAGradientLayer()
    /// [portal] The line round a table's grid alone, its footer left outside it: the desktop's 1 px ink 10 % border
    /// on 6 pt corners (markdown-table.tsx:157; measured). Over the scroll view, whose mask would fade it.
    private let tableEdge = UIView()
    /// [transcript] The table's Expand button and a link chip, for the bubble's accessibility container: a bubble that
    /// is one element would hide them from VoiceOver.
    var accessibleControls: [UIView] {
        var views: [UIView] = []
        if !expandButton.isHidden, expandButton.isEnabled { views.append(expandButton) }
        if let chip, !chip.isHidden { views.append(chip) }
        if let pageCard, !pageCard.isHidden { views.append(pageCard) }
        if let videoCard, !videoCard.isHidden { views.append(videoCard) }
        if let phoneCard, !phoneCard.isHidden { views.append(phoneCard) }
        if let mermaidCard, !mermaidCard.isHidden { views.append(mermaidCard) }
        return views
    }
    /// Whether this block is a card (a page, a video, a call, a diagram, a link chip): the card is its own element, not
    /// part of the bubble's words.
    var showsStandaloneCard: Bool {
        pageCard?.isHidden == false || videoCard?.isHidden == false || phoneCard?.isHidden == false || mermaidCard?.isHidden == false || chip?.isHidden == false
    }

    override init(frame: CGRect) {
        super.init(frame: frame)
        clipsToBounds = false
        scroll.showsHorizontalScrollIndicator = false
        scroll.showsVerticalScrollIndicator = false
        scroll.alwaysBounceHorizontal = false
        scroll.alwaysBounceVertical = false
        scroll.scrollsToTop = false
        scroll.clipsToBounds = true
        scroll.contentInsetAdjustmentBehavior = .never
        scroll.delegate = self
        addSubview(scroll)
        scroll.addSubview(content)
        grid.isHidden = true
        content.addSubview(grid)
        label.font = HQFont.scaled(12, weight: .medium, like: .caption1, cap: 20)
        label.adjustsFontForContentSizeCategory = true   // [a11y] follows a live text-size change
        label.textColor = ChatPalette.label2
        label.lineBreakMode = .byTruncatingTail
        addSubview(label)
        var config = UIButton.Configuration.plain()
        config.image = UIImage(systemName: "doc.on.doc", withConfiguration: UIImage.SymbolConfiguration(pointSize: MacIdiom.half(12), weight: .regular))
        config.baseForegroundColor = ChatPalette.label2
        copyButton.configuration = config
        copyButton.accessibilityLabel = "Copy Code"
        copyButton.addTarget(self, action: #selector(copyCode), for: .touchUpInside)
        addSubview(copyButton)
        expandButton.accessibilityLabel = "Expand table"
        expandButton.accessibilityIdentifier = "chat.table.expand"
        expandButton.isHidden = true
        expandButton.addTarget(self, action: #selector(expandTable), for: .primaryActionTriggered)
        edgeFade.startPoint = CGPoint(x: 0, y: 0.5)
        edgeFade.endPoint = CGPoint(x: 1, y: 0.5)
        tableEdge.isUserInteractionEnabled = false
        tableEdge.isHidden = true
        tableEdge.layer.cornerCurve = .continuous
        addSubview(tableEdge)
        addSubview(expandButton)
        bar.backgroundColor = ChatPalette.label3
        bar.layer.cornerRadius = 2
        addSubview(bar)
        alertIcon.contentMode = .scaleAspectFit
        addSubview(alertIcon)
        fadeView.isUserInteractionEnabled = false
        fadeView.color = ChatPalette.codeFillOnBubble
        addSubview(fadeView)
        var toggle = UIButton.Configuration.plain()
        toggle.baseForegroundColor = ChatPalette.label2
        toggleButton.configuration = toggle
        toggleButton.addTarget(self, action: #selector(toggleCode), for: .touchUpInside)
        addSubview(toggleButton)
        #if targetEnvironment(macCatalyst)
        // [Mac AAA 2026-11-16] The transcript is left out of `PointerEffects`' sweep, so a code card's Copy and its
        // Show All toggle and a table's Expand footer looked dead under the pointer: each answers it now, and the two
        // icon buttons name themselves when the pointer rests on them.
        // [refine 2026-12-08] Removed the footer's hover strip (`PointerEffects.surface(expandButton)`): it ran the
        // table's full width, which can be the chat column's. The footer answers the pointer with its ink now
        // (`TableFooterControl`).
        PointerEffects.button(copyButton)
        PointerEffects.button(toggleButton)
        addGestureRecognizer(UIHoverGestureRecognizer(target: self, action: #selector(cardHover(_:))))   // [portal] `restyleCopy`
        copyButton.toolTip = "Copy Code"
        #endif
        bottomMask.colors = [UIColor.black.cgColor, UIColor.black.cgColor, UIColor.clear.cgColor]
        registerForTraitChanges([UITraitUserInterfaceStyle.self, ThemeGenerationTrait.self]) { (view: BlockView, _) in
            if !view.tableEdge.isHidden {
                view.tableEdge.layer.borderColor = ChatPalette.strokeTertiary.resolvedColor(with: view.traitCollection).cgColor
            }
            if view.desktopOutlined || view.bubbleOutlined {
                view.outlineForDesktop()
            } else if view.layer.borderWidth > 0 {
                view.layer.borderColor = ChatPalette.separator.resolvedColor(with: view.traitCollection).cgColor
            }
        }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    /// The table's footer is shorter than 44 pt at the default text size, so its touch area stands a few points past
    /// the card's bottom: a touch there still reaches it instead of falling through to the bubble.
    /// [portal] So does a code card's Copy, whose 44 pt stands past the top of the card (and both edges of a one-line one).
    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        super.point(inside: point, with: event) || (!expandButton.isHidden && expandButton.frame.contains(point))
            || (quietCopy && !copyButton.isHidden && copyButton.frame.contains(point))
    }

    /// [portal] Copy drawn as the desktop's: quiet, and on the Mac shown only while the pointer is over the card or
    /// the control has focus (`opacity-0 group-hover/code:opacity-100 focus-visible:opacity-100`,
    /// shiki-highlighter.tsx:258). A touch screen has no hover, so there it stays, in the tertiary ink. The control
    /// itself is always there: only its glyph's ink changes, so VoiceOver and the keyboard still reach it.
    private var quietCopy = false
    private var cardHovered = false
    private func restyleCopy() {
        var ink = ChatPalette.label2
        if quietCopy {
            #if targetEnvironment(macCatalyst)
            ink = cardHovered || copyButton.isFocused || copyGlyphDone ? ChatPalette.label2 : .clear
            #else
            ink = ChatPalette.label3
            #endif
        }
        guard copyButton.configuration?.baseForegroundColor != ink else { return }
        copyButton.configuration?.baseForegroundColor = ink
    }
    override func didUpdateFocus(in context: UIFocusUpdateContext, with coordinator: UIFocusAnimationCoordinator) {
        super.didUpdateFocus(in: context, with: coordinator)
        if quietCopy { restyleCopy() }
        if expandButton.corner { expandButton.cornerShown = cardHovered || expandButton.isFocused }
    }
    #if targetEnvironment(macCatalyst)
    @objc private func cardHover(_ hover: UIHoverGestureRecognizer) {
        let over = hover.state == .began || hover.state == .changed
        guard over != cardHovered else { return }
        cardHovered = over
        restyleCopy()
        expandButton.cornerShown = over || expandButton.isFocused
    }
    #endif

    /// Code cards that have had their streaming entrance, by row and block.
    private static var entered = Set<String>()

    /// [motion] A code card in a reply still streaming, as on the desktop (V:styles.css:2093 `[data-streaming='true']`):
    /// it arrives from 0.375 rem lower at 74 % opacity over 180 ms on cubic-bezier(0.16, 1, 0.3, 1), then glows, its
    /// 1 pt ring and soft shadow in the accent going 6 %→12 % and 5 %→10 % and back every 1.8 s, easing in and out.
    /// Reduce Motion: no entrance, and the glow holds at its resting 10 % / 8 %. The glow goes when the reply settles.
    func setStreaming(_ on: Bool, key: String) {
        guard case .code? = block, on else {
            guard layer.animation(forKey: "glow") != nil || layer.shadowOpacity > 0 else { return }
            layer.removeAnimation(forKey: "glow")
            layer.borderWidth = 0
            layer.shadowOpacity = 0
            outlineForDesktop()
            return
        }
        #if targetEnvironment(macCatalyst)
        // [refine 2026-12-08] Mac: removed the accent ring and the pulsing accent glow under a streaming code card. They
        // said nothing the arriving code and the thinking row do not. The card keeps its one short entrance.
        guard !HQMotion.decorativeStill, AppVisibility.shared.isVisible else { return }
        enterOnce(key)
        #else
        let ring = HQPalette.tint.resolvedColor(with: traitCollection)
        layer.shadowColor = ring.cgColor
        layer.shadowPath = UIBezierPath(roundedRect: bounds, cornerRadius: layer.cornerRadius).cgPath
        layer.borderWidth = HQShape.hairline
        layer.borderColor = ring.withAlphaComponent(0.1).cgColor
        layer.shadowOpacity = 0.08
        layer.shadowOffset = CGSize(width: 0, height: dp(10))
        layer.shadowRadius = dp(14)
        guard !HQMotion.decorativeStill, AppVisibility.shared.isVisible else { layer.removeAnimation(forKey: "glow"); return }
        enterOnce(key)
        guard layer.animation(forKey: "glow") == nil else { return }
        func step(_ key: String, _ from: Any, _ to: Any) -> CABasicAnimation {
            let a = CABasicAnimation(keyPath: key)   // motion-ok: inside the Reduce Motion guard above
            a.fromValue = from
            a.toValue = to
            return a
        }
        // Keep shadowRadius constant (14 pt) so Core Animation reuses the cached shadow blur mask instead of
        // re-rasterizing a Gaussian blur every frame while pulsing border color & shadow opacity at 30 Hz.
        let glow = CAAnimationGroup()
        glow.animations = [step("borderColor", ring.withAlphaComponent(0.06).cgColor, ring.withAlphaComponent(0.12).cgColor),
                           step("shadowOpacity", 0.05, 0.1)]
        glow.duration = 1.8
        glow.autoreverses = true
        glow.repeatCount = .infinity
        glow.timingFunction = CAMediaTimingFunction(name: .easeInEaseOut)
        glow.preferredFrameRateRange = HQMotion.pulseFrameRate
        glow.beginTime = CACurrentMediaTime() + 0.18
        glow.fillMode = .backwards
        layer.add(glow, forKey: "glow")
        #endif
    }

    /// The streaming code card's entrance, once per row and block: up 6 pt from 74 % over 180 ms.
    private func enterOnce(_ key: String) {
        if Self.entered.insert(key).inserted {
            let rise = CABasicAnimation(keyPath: "transform.translation.y")   // motion-ok: callers check `HQMotion.decorativeStill`
            rise.fromValue = 6
            rise.toValue = 0
            let fade = CABasicAnimation(keyPath: "opacity")
            fade.fromValue = 0.74
            fade.toValue = 1
            let enter = CAAnimationGroup()
            enter.animations = [rise, fade]
            enter.duration = 0.18
            enter.timingFunction = CAMediaTimingFunction(controlPoints: 0.16, 1, 0.3, 1)
            layer.add(enter, forKey: "enter")
        }
    }

    /// [mac] Stress test 2026-10-31: in the Desktop Look a code, table or link card is the editor colour on a page a
    /// shade away (14,15,18 on 13,16,22), so no card showed and a long code line simply stopped mid-word. These cards
    /// keep the look's quiet outline, as the composer and your boxes do.
    private var desktopOutlined = false
    /// [mac] Stress test 2026-10-31 #16: in the iOS look the same cards were a 4 % shade off the bot's bubble with no
    /// edge. They take the hairline an alert quote has (the bubble's own idiom); your tinted bubble's cards stand out
    /// already and keep none.
    private var bubbleOutlined = false

    private func outlineForDesktop() {
        if bubbleOutlined {
            #if targetEnvironment(macCatalyst)
            // [refine 2026-12-08] Mac, iOS look: a card inside a reply is its fill alone. Removed the drop shadow
            // (`HQElevation` `.inline`) and, in light on the default skin with no Chat Background, the 1 px rim too:
            // fill or rim, not both. In dark the card's fill is the reply bubble's own tone (the code and its Copy
            // button floated in the bubble with no card), and on a skin or over a picture it may be; there the rim
            // stays as the card's one edge. Increase Contrast drew no rim here before and draws none now.
            HQElevation.clear(self)
            let high = traitCollection.accessibilityContrast == .high || HQAccessibility.overrides.contrast
            let plainGround = traitCollection.userInterfaceStyle != .dark
                && ThemeTable.set(generation: traitCollection[ThemeGenerationTrait.self]).usesDefaultNeutrals && !Backdrop.chats.shows
            if high || plainGround {
                layer.borderWidth = 0
            } else {
                layer.borderWidth = HQShape.pixel(traitCollection.displayScale)
                layer.borderColor = ChatPalette.strokeSecondary.resolvedColor(with: traitCollection).cgColor
            }
            #else
            HQElevation.apply(.inline, to: self, radius: layer.cornerRadius, rim: ChatPalette.strokeSecondary)
            #endif
        } else {
            HQElevation.clear(self)
        }
        guard desktopOutlined else { return }
        HQElevation.clear(self)
        layer.borderWidth = HQShape.hairline
        layer.borderColor = ChatPalette.strokeSecondary.resolvedColor(with: traitCollection).cgColor
    }

    /// A standalone block keeps its own corners. In a reply bubble the smaller inset bounds the curve.
    private func blockRadius(mine: Bool) -> CGFloat {
        guard !mine, !Theme.isDesktop, !HQShape.plainReplies else { return ChatMetrics.codeRadius }
        return HQShape.concentric(outer: ChatMetrics.bubbleRadius, inset: min(ChatMetrics.bubblePadH, ChatMetrics.bubblePadV))
    }

    /// `window`: the screen's visible rect in the bubble's coordinates, for a reply taller than the screen (nil: every
    /// piece draws). Owner 2026-11-17: a table showed its grid with no words in it. Its view had last drawn a long
    /// table in a reply read far down, and kept that reply's visible rect, so every cell of the new table was culled
    /// as off screen until the chat scrolled; the rect is set afresh for each block now.
    func configure(_ placed: PlacedBlock, mine: Bool, window: CGRect? = nil, rowID: String? = nil, scope: String = "") {
        let offset = savedOffset(for: placed.block, rowID: rowID, scope: scope)
        scrollRow = rowID.map { (scope, $0) }
        desktopOutlined = false
        bubbleOutlined = false
        block = placed.block
        frame = placed.frame
        windowRect = window?.offsetBy(dx: -placed.frame.minX, dy: -placed.frame.minY)
        // [portal] The desktop's code card and table (`PortalTranscript.plainBlocks`): no line round a code card, a
        // table's line round its grid alone.
        let portalBlocks = ChatMetrics.portalBlocks
        // The system's Increase Contrast alone (High Contrast is `plainBlocks`' own gate) keeps the look's outline:
        // a 2 % / 5 % ink fill with no line is about 1.05:1 on the stage.
        let strongContrast = traitCollection.accessibilityContrast == .high || HQAccessibility.overrides.contrast
        let isCard: Bool
        var showsLabel = false, showsCopy = false, showsBar = false, showsAlert = false
        switch placed.block {
        case .text:
            isCard = false
            backgroundColor = .clear
        case .quote(_, let alert):
            if let alert {
                isCard = true
                let tone = alertColor(alert.title, mine: mine)
                backgroundColor = HQSemanticTint.fill(tone)
                layer.borderWidth = HQShape.pixel(traitCollection.displayScale)
                layer.borderColor = HQSemanticTint.border(tone).resolvedColor(with: traitCollection).cgColor
                layer.cornerRadius = HQShape.radius(10, .surface)
                showsLabel = true
                showsAlert = true
                label.text = alert.title
                label.font = HQFont.scaled(13, weight: .semibold, like: .footnote, cap: 22)
                label.adjustsFontForContentSizeCategory = true   // [a11y] follows a live text-size change
                label.textColor = tone
                alertIcon.image = UIImage(systemName: alert.symbol, withConfiguration: UIImage.SymbolConfiguration(pointSize: MacIdiom.half(12), weight: .semibold))
                alertIcon.tintColor = tone
            } else {
                isCard = false
                backgroundColor = .clear
                showsBar = true
            }
        case .code(let lang, let code, _, _):
            isCard = true
            backgroundColor = ChatPalette.codeFill
            layer.cornerRadius = blockRadius(mine: mine)
            layer.borderWidth = 0
            desktopOutlined = Theme.isDesktop && (!portalBlocks || strongContrast)
            bubbleOutlined = !Theme.isDesktop && !mine
            showsCopy = true
            // [portal] No language line: the desktop's card has no header (code-card.tsx:5-10).
            showsLabel = lang != nil && !portalBlocks
            label.text = lang
            label.font = HQFont.scaled(12, weight: .medium, like: .caption1, cap: 20)
            label.adjustsFontForContentSizeCategory = true   // [a11y] follows a live text-size change
            label.textColor = ChatPalette.label2   // [a11y] words to read: secondary ink, not the 36 % tertiary
            quietCopy = portalBlocks && !strongContrast   // the system's Increase Contrast keeps Copy in sight
            copyText = code
        case .table(let table):
            isCard = true
            backgroundColor = ChatPalette.tableFill
            layer.cornerRadius = blockRadius(mine: mine)
            layer.borderWidth = 0
            desktopOutlined = Theme.isDesktop && (!portalBlocks || strongContrast)
            bubbleOutlined = !Theme.isDesktop && !mine
            copyText = table.plain
        case .linkChip:
            isCard = true
            backgroundColor = ChatPalette.fill4
            layer.cornerRadius = HQShape.radius(12, .surface)   // [mac] 2026-10-31: the look's corners, as the other cards
            layer.borderWidth = 0
            desktopOutlined = Theme.isDesktop
            bubbleOutlined = !Theme.isDesktop && !mine
        case .pageCard, .videoCard:
            isCard = true
            backgroundColor = ChatPalette.fill4
            layer.cornerRadius = HQShape.radius(12, .surface)
            layer.borderWidth = 0
            desktopOutlined = Theme.isDesktop
            bubbleOutlined = !Theme.isDesktop && !mine
        case .mermaid(let diagram):
            isCard = true
            backgroundColor = ChatPalette.codeFill
            layer.cornerRadius = blockRadius(mine: mine)
            layer.borderWidth = 0
            desktopOutlined = Theme.isDesktop
            bubbleOutlined = !Theme.isDesktop && !mine
            copyText = diagram.source
        case .phoneProposal, .spacer, .media:                     // [attachments] a media block draws in the bubble's media view
            isCard = false
            backgroundColor = .clear
        }
        if case .linkChip(let url) = placed.block {
            let view = chip ?? {
                let made = LinkChipView()
                made.onOpen = { [weak self] url in self?.onOpenLink?(url) }
                addSubview(made)
                chip = made
                return made
            }()
            view.isHidden = false
            view.frame = CGRect(origin: .zero, size: placed.frame.size)
            view.configure(url, style: ChatStyleCache.shared.style(for: traitCollection.preferredContentSizeCategory))
        } else if let chip {
            chip.isHidden = true
            chip.reset()
        }
        if case .pageCard(let ref) = placed.block {
            let view = pageCard ?? {
                let made = PageCardView()
                made.onOpen = { [weak self] ref in
                    if let url = MarkdownMedia.linkURL(ref) { self?.onOpenLink?(url) }
                }
                addSubview(made)
                pageCard = made
                return made
            }()
            view.isHidden = false
            view.frame = CGRect(origin: .zero, size: placed.frame.size)
            view.configure(ref, context: placed.pageContext, style: ChatStyleCache.shared.style(for: traitCollection.preferredContentSizeCategory),
                           folded: placed.pageFolded, building: placed.pageBuilding)
        } else if let pageCard {
            pageCard.isHidden = true
            pageCard.reset()
        }
        if case .videoCard(let ref) = placed.block {
            let view = videoCard ?? {
                let made = VideoCardView()
                made.onExpand = { [weak self] url, ref, time in
                    self?.onOpenVideo?(url, ref, time)
                }
                addSubview(made)
                videoCard = made
                return made
            }()
            view.isHidden = false
            view.frame = CGRect(origin: .zero, size: placed.frame.size)
            view.configure(ref, context: placed.pageContext, style: ChatStyleCache.shared.style(for: traitCollection.preferredContentSizeCategory),
                           building: placed.pageBuilding)
        } else if let videoCard {
            videoCard.isHidden = true
            videoCard.reset()
        }
        if case .phoneProposal(let url, let proposal) = placed.block {
            let view = phoneCard ?? {
                let made = PhoneChatCardControl()
                addSubview(made)
                phoneCard = made
                return made
            }()
            view.isHidden = false
            view.frame = CGRect(origin: .zero, size: placed.frame.size)
            view.configure(.proposal(proposal), style: ChatStyleCache.shared.style(for: traitCollection.preferredContentSizeCategory))
            view.open = { [weak self] in self?.onOpenLink?(url) }
        } else {
            phoneCard?.isHidden = true
        }
        if case .mermaid(let diagram) = placed.block {
            let view = mermaidCard ?? {
                let made = MermaidCardView()
                made.onExpand = { [weak self] d in self?.onExpandMermaid?(d) }
                addSubview(made)
                mermaidCard = made
                return made
            }()
            view.isHidden = false
            view.frame = CGRect(origin: .zero, size: placed.frame.size)
            view.configure(diagram, size: placed.frame.size)
        } else if let mermaidCard {
            mermaidCard.isHidden = true
            mermaidCard.reset()
        }
        if !isCard { layer.cornerRadius = 0; layer.borderWidth = 0 }
        outlineForDesktop()
        // [attachments] a media block's photos and file rows take the touches (the media view under this one)
        if case .media = placed.block { isUserInteractionEnabled = false } else { isUserInteractionEnabled = true }
        layer.cornerCurve = .continuous
        let isMermaid: Bool = if case .mermaid = placed.block { true } else { false }
        clipsToBounds = placed.codeOpen != nil || placed.grid != nil || isMermaid
        if let g = placed.grid {
            grid.isHidden = false
            grid.frame = CGRect(origin: .zero, size: g.size)
            grid.grid = g
        } else {
            grid.isHidden = true
        }
        label.isHidden = !showsLabel
        copyButton.isHidden = !showsCopy
        let isTable: Bool = if case .table = placed.block { true } else { false }
        expandButton.isHidden = !isTable
        expandButton.quiet = portalBlocks
        grid.headRuleOnly = portalBlocks
        bar.isHidden = !showsBar
        alertIcon.isHidden = !showsAlert
        if showsCopy && copyGlyphDone { setCopyGlyph(done: false) }

        let tf = placed.textFrame
        let contentSize = CGSize(width: max(tf.width, placed.contentWidth), height: max(tf.height, placed.contentHeight))
        if case .table = placed.block {
            // A table scrolls in its whole card, edge to edge.
            scroll.frame = CGRect(x: 0, y: tf.minY, width: placed.frame.width, height: tf.height)
            content.frame = CGRect(x: tf.minX, y: 0, width: placed.contentWidth, height: tf.height)
            scroll.contentSize = CGSize(width: placed.contentWidth + 2 * tf.minX, height: tf.height)
        } else {
            scroll.frame = tf
            content.frame = CGRect(origin: .zero, size: contentSize)
            scroll.contentSize = contentSize
        }
        let edged = portalBlocks && isTable
        tableEdge.isHidden = !edged
        scroll.layer.cornerCurve = .continuous
        scroll.layer.cornerRadius = edged ? ChatMetrics.codeRadius : 0
        if edged {
            tableEdge.frame = scroll.frame
            tableEdge.layer.cornerRadius = ChatMetrics.codeRadius
            tableEdge.layer.borderWidth = HQShape.hairline
            tableEdge.layer.borderColor = ChatPalette.strokeTertiary.resolvedColor(with: traitCollection).cgColor
        }
        // Sideways for wide tables and unwrapped code; up and down inside an opened code clamp.
        scroll.isScrollEnabled = placed.contentWidth > tf.width + 0.5 || (placed.codeOpen == true && placed.contentHeight > tf.height + 0.5)
        scroll.showsHorizontalScrollIndicator = false
        scroll.showsVerticalScrollIndicator = false
        scroll.contentOffset = CGPoint(x: max(0, min(offset.x, scroll.contentSize.width - scroll.bounds.width)),
                                       y: placed.codeOpen == true ? max(0, min(offset.y, scroll.contentSize.height - scroll.bounds.height)) : 0)
        setPieces(placed.pieces, width: placed.layoutWidth)

        // The code clamp: a fade over the code area's bottom and a 44 pt chevron toggle at its trailing end.
        if let open = placed.codeOpen {
            configureCodeToggle(placed, open: open)
        } else {
            fadeView.isHidden = true
            toggleButton.isHidden = true
        }
        // Your clamped message: its last visible line fades out.
        if placed.fadesBottom, tf.height > 0 {
            let fade = min(tf.height, ChatStyleCache.shared.style(for: traitCollection.preferredContentSizeCategory).bodyLineHeight)
            CATransaction.begin(); CATransaction.setDisableActions(true)
            bottomMask.frame = CGRect(origin: .zero, size: placed.frame.size)
            let start = Double(max(0, tf.height - fade) / max(1, placed.frame.height))
            bottomMask.locations = [0, NSNumber(value: start), NSNumber(value: Double(tf.height / max(1, placed.frame.height)))]
            CATransaction.commit()
            layer.mask = bottomMask
        } else if layer.mask != nil {
            layer.mask = nil
        }

        if showsLabel {
            if showsAlert {
                alertIcon.frame = CGRect(x: dp(10), y: dp(10), width: dp(14), height: dp(16))
                label.frame = CGRect(x: dp(30), y: dp(10), width: bounds.width - dp(40), height: ceil(label.font.lineHeight))
            } else {
                label.frame = CGRect(x: dp(14), y: 0, width: max(0, bounds.width - dp(72)), height: ChatMetrics.codeStrip)
            }
        }
        if showsCopy {
            // [portal] In the corner as the desktop's: its 20 px control 6 px under the card's top
            // (`top-1.5 h-5`, shiki-highlighter.tsx:258), so its middle is 16 pt down. The 44 pt touch area stands
            // past a short card's edges (`point(inside:)`), and the code ends short of it (`TextLayout`).
            let top: CGFloat = quietCopy ? (ChatMetrics.portalPoints(16) - dp(44) / 2).rounded() : 0
            copyButton.frame = CGRect(x: bounds.width - dp(4) - dp(44), y: top, width: dp(44), height: dp(44))
        }
        if !showsCopy { quietCopy = false }
        restyleCopy()
        if case .table(let table) = placed.block {
            // Under the grid, the card's width; its touch area at least 44 pt tall, reaching past the card's bottom.
            let footer = placed.frame.height - tf.maxY
            // [portal] No footer under a table that shows whole (`TextLayout`): Expand is then the control alone in
            // the head's trailing corner, where a code card's Copy stands, so the Table page and VoiceOver's
            // "Expand table" keep their way in.
            let corner = footer < 1
            expandButton.corner = corner
            expandButton.configure(rows: table.rows.count, columns: table.columnCount, footerHeight: footer)
            expandButton.frame = corner
                ? CGRect(x: bounds.width - dp(4) - dp(44), y: (ChatMetrics.portalPoints(16) - dp(44) / 2).rounded(), width: dp(44), height: dp(44))
                : CGRect(x: 0, y: tf.maxY, width: bounds.width, height: max(44, footer))
            expandButton.isHidden = false
            expandButton.cornerShown = cardHovered || expandButton.isFocused
        }
        updateEdgeFade()
        if showsBar {
            // [portal] The desktop's rule: square, ink 14 %, as tall as the quote's lines (`PortalTranscript.quoteRule`).
            let portal = ThemeTable.portalDesktop
            bar.backgroundColor = ChatMetrics.portalBlocks ? ChatPalette.strokeSecondary : ChatPalette.label3   // High Contrast keeps the ink
            bar.layer.cornerRadius = portal ? 0 : 2
            let body = ChatStyleCache.shared.style(for: traitCollection.preferredContentSizeCategory).body.pointSize
            bar.frame = portal ? CGRect(x: 0, y: 0, width: PortalTranscript.quoteRule(bodySize: body), height: bounds.height)
                               : CGRect(x: 0, y: dp(2), width: dp(2), height: max(0, bounds.height - dp(4)))
        }
    }

    // MARK: Pieces

    private var cachedDrawnPieces: [TextDrawView]?

    private func setPieces(_ new: [TextPiece], width: CGFloat?) {
        let old = pieces
        let oldWidth = layoutWidth
        let same = new.count == old.count && width == oldWidth && zip(new, old).allSatisfy { $0.text === $1.text && $0.frame == $1.frame && $0.wrap == $1.wrap }
        pieces = new
        hasLinks = new.contains(where: \.hasLink)
        layoutWidth = width
        if !same {
            lastVisible = nil
            orderedPieces = zip(new, new.dropFirst()).allSatisfy {
                $0.frame.minY <= $1.frame.minY && $0.frame.maxY <= $1.frame.maxY
            }
            findMarks = [:]
            selectionMarks = [:]   // [mac] the cell's selection draws again on the new pieces (`ChatTextSelector.refresh`)
            cachedDrawnPieces = nil
            if width == oldWidth {
                // Streaming deltas typically append to the last piece only: preserve unchanged earlier pieces'
                // rasterized TextDrawViews so CoreText never re-draws already-finished paragraphs, and update
                // active tail pieces in place instead of parking/clearing contents and immediately unparking.
                let shared = min(old.count, new.count)
                for (i, view) in pieceViews {
                    if i < shared {
                        let piece = new[i]
                        if old[i].frame == piece.frame, old[i].wrap == piece.wrap,
                           old[i].text === piece.text || old[i].text.isEqual(to: piece.text) {
                            view.findHighlights = []
                            view.selection = nil
                            continue
                        }
                        view.frame = piece.frame
                        view.set(piece.text, width: piece.wrap ?? width)
                        view.findHighlights = []
                        view.selection = nil
                        continue
                    }
                    park(view)
                    pieceViews[i] = nil
                }
            } else {
                for (_, view) in pieceViews { park(view) }
                pieceViews.removeAll()
            }
        }
        updateVisiblePieces()
    }

    private func configureCodeToggle(_ placed: PlacedBlock, open: Bool) {
        let caption = HQFont.preferred(.caption2)
        // Keep the mobile count on the opaque half of the fade when Larger Text increases its height.
        let fadeHeight = DeviceWord.isMac ? ChatMetrics.codeFade : max(ChatMetrics.codeFade, ceil(caption.lineHeight + MacIdiom.pt(2)) * 2)
        let fade = min(placed.textFrame.height, fadeHeight)
        fadeView.isHidden = open
        fadeView.frame = CGRect(x: 0, y: bounds.height - fade, width: bounds.width, height: fade)

        var remaining: String?
        if !open, let first = placed.pieces.first, first.text.length > 0, let bottom = placed.pieces.last?.frame.maxY,
           let paragraph = first.text.attribute(.paragraphStyle, at: 0, effectiveRange: nil) as? NSParagraphStyle,
           paragraph.maximumLineHeight > 0 {
            let readableHeight = placed.textFrame.height - fade / 2
            var hidden = Int(ceil(max(0, bottom - readableHeight) / paragraph.maximumLineHeight))
            if case .code(_, _, _, let lines) = placed.block, !ChatRenderOptions.codeBlocksWrap {
                hidden = max(hidden, lines - Int(max(0, readableHeight - first.frame.minY) / paragraph.maximumLineHeight))
            }
            if hidden > 0 { remaining = "\(hidden) more \(hidden == 1 ? "line" : "lines")" }
        }
        var config = toggleButton.configuration ?? .plain()
        let height: CGFloat = DeviceWord.isMac || open ? 44 : max(44, ceil(caption.lineHeight) + MacIdiom.pt(12))
        let topInset: CGFloat = DeviceWord.isMac ? dp(20) : max(0, height - max(26, ceil(caption.lineHeight) + MacIdiom.pt(2)))
        config.contentInsets = NSDirectionalEdgeInsets(top: open ? 0 : topInset, leading: 0, bottom: 0, trailing: 0)
        config.image = UIImage(systemName: open ? "chevron.up" : "chevron.down",
                               withConfiguration: UIImage.SymbolConfiguration(pointSize: MacIdiom.half(12), weight: .semibold))
        #if !targetEnvironment(macCatalyst)
        config.title = remaining
        config.imagePlacement = .trailing
        config.imagePadding = remaining == nil ? 0 : 4
        config.titleTextAttributesTransformer = UIConfigurationTextAttributesTransformer { attributes in
            var attributes = attributes
            attributes.font = caption
            return attributes
        }
        #endif
        toggleButton.configuration = config
        toggleButton.isHidden = false
        toggleButton.accessibilityLabel = open ? "Show Less Code" : remaining.map { "Show \($0)" } ?? "Show All Code"
        #if targetEnvironment(macCatalyst)
        toggleButton.toolTip = toggleButton.accessibilityLabel
        let width: CGFloat = dp(44)
        #else
        let width = min(max(44, ceil(toggleButton.intrinsicContentSize.width) + dp(8)), max(0, bounds.width - dp(4)))
        #endif
        toggleButton.frame = CGRect(x: bounds.width - dp(4) - width, y: bounds.height - height, width: width, height: height)
    }

    // MARK: Find in chat

    /// Each piece's matches (by piece index), drawn by its view while it has one.
    private var findMarks: [Int: [TextDrawView.FindMark]] = [:]

    /// Marks every occurrence of `query` in this block's text; the `current`-th (counted across its pieces) in the
    /// current colour. Returns how many occurrences the block holds (the bubble counts across its blocks).
    @discardableResult
    func setFind(_ query: String?, current: Int?) -> Int {
        var marks: [Int: [TextDrawView.FindMark]] = [:]
        var count = 0
        if let query, !ChatFind.normalized(query).isEmpty {
            for (i, piece) in pieces.enumerated() {
                // [transcript] A flag in inline code is drawn with word joiners (L307): the search looks past them.
                let ranges = InlineCodeText.findRanges(of: query, in: piece.text.string)
                guard !ranges.isEmpty else { continue }
                marks[i] = ranges.map { range in
                    defer { count += 1 }
                    return TextDrawView.FindMark(range: range, current: count == current)
                }
            }
        }
        findMarks = marks
        for (i, view) in pieceViews { view.findHighlights = marks[i] ?? [] }
        return count
    }

    /// Where the current match sits in this view's coordinates (nil when it isn't in this block).
    func currentFindRect() -> CGRect? {
        for (i, marks) in findMarks {
            guard let mark = marks.first(where: \.current), pieces.indices.contains(i) else { continue }
            let piece = pieces[i]
            let layout = pieceViews[i]?.textKit ?? TextKitPool.layout(piece.text, width: piece.wrap ?? layoutWidth)
            guard let box = layout.rects(for: mark.range).first else { return nil }
            let match = box.offsetBy(dx: piece.frame.minX, dy: piece.frame.minY)
            if case .code? = block, scroll.contentSize.width > scroll.bounds.width, scroll.bounds.width > 0 {
                let margin: CGFloat = dp(4)
                var x = scroll.contentOffset.x
                if match.minX < scroll.bounds.minX + margin || match.width + 2 * margin > scroll.bounds.width {
                    x = match.minX - margin
                } else if match.maxX > scroll.bounds.maxX - margin {
                    x = match.maxX + margin - scroll.bounds.width
                }
                x = min(max(0, x), scroll.contentSize.width - scroll.bounds.width)
                if x != scroll.contentOffset.x { scroll.contentOffset.x = x }
            }
            return content.convert(match, to: self)
        }
        return nil
    }

    /// The screen's visible area in this view's coordinates. Pieces far from it give up their views and drawings.
    func setWindowRect(_ rect: CGRect?) {
        windowRect = rect
        if pieces.count > 1 { updateVisiblePieces() }
    }

    private func updateVisiblePieces() {
        var region = scroll.bounds.insetBy(dx: 0, dy: -dp(600))
        if let windowRect {
            let inContent = convert(windowRect, to: content).insetBy(dx: 0, dy: -dp(600))
            region = region.intersection(inContent)
        }
        // Stacked pieces have monotone starts and ends. A table with uneven cells uses the general path.
        var candidates = pieces.indices
        if orderedPieces && pieces.count > 1 {
            func boundary(_ test: (CGRect) -> Bool) -> Int {
                var low = 0, high = pieces.count
                while low < high {
                    let mid = (low + high) / 2
                    if test(pieces[mid].frame) { high = mid } else { low = mid + 1 }
                }
                return low
            }
            if region.isEmpty { candidates = 0..<0 }
            else {
                let first = boundary { $0.maxY > region.minY }
                let end = boundary { $0.minY >= region.maxY }
                candidates = first..<max(first, end)
            }
            if let last = lastVisible, last.indices == candidates, last.x == region.minX, last.width == region.width { return }
            lastVisible = (candidates, region.minX, region.width)
        }
        for (i, view) in pieceViews where !candidates.contains(i) {
            park(view)
            pieceViews[i] = nil
            cachedDrawnPieces = nil
        }
        for i in candidates {
            let piece = pieces[i]
            let wanted = pieces.count == 1 || piece.frame.intersects(region)
            if wanted, pieceViews[i] == nil {
                let view = spareViews.popLast() ?? TextDrawView()
                if view.superview !== content { content.addSubview(view) }
                view.isHidden = false
                view.frame = piece.frame
                view.set(piece.text, width: piece.wrap ?? layoutWidth)
                view.findHighlights = findMarks[i] ?? []
                view.selectionColor = selectionTint
                view.selection = selectionMarks[i]   // after `set`, which drops a selection
                if view.layer.contents == nil { view.setNeedsDisplay() }
                pieceViews[i] = view
                cachedDrawnPieces = nil
            } else if !wanted, let view = pieceViews[i] {
                park(view)
                pieceViews[i] = nil
                cachedDrawnPieces = nil
            }
        }
    }

    private func park(_ view: TextDrawView) {
        view.findHighlights = []
        view.selection = nil
        view.isHidden = true
        view.layer.contents = nil
        view.set(nil, width: nil)
        if spareViews.count < 4 { spareViews.append(view) }
        else { view.removeFromSuperview() }
    }

    func scrollViewDidScroll(_ scrollView: UIScrollView) {
        if pieces.count > 1 { updateVisiblePieces() }
        updateEdgeFade()
    }

    /// A table wider than its card fades out over 28 pt at an edge with more columns past it (the trailing one at
    /// first, the leading one once scrolled), so a column cut by the edge reads as going on, not as cut off.
    /// [mac] Stress test 2026-10-31: unwrapped code wider than its card too; its line stopped mid-letter at the edge,
    /// beside the copy button, and read as cut off.
    private func updateEdgeFade() {
        let fades: Bool = switch block { case .table?, .code?: true; default: false }
        guard fades, scroll.contentSize.width > scroll.bounds.width + 0.5 else {
            if scroll.layer.mask != nil { scroll.layer.mask = nil }
            return
        }
        let width = max(1, scroll.bounds.width)
        let x = scroll.contentOffset.x
        // [Mac UI check 2026-11-13] V9: code's fade is longer than a table's (a cut column already reads as going on);
        // over 28 pt a long line still read as simply cut at the card's edge.
        let reach: CGFloat = { if case .code? = block { return 48 } else { return 28 } }()
        let fade = min(reach, width / 4) / width
        let before: CGFloat = x > 0.5 ? 1 : 0
        let after: CGFloat = x < scroll.contentSize.width - scroll.bounds.width - 0.5 ? 1 : 0
        let solid = UIColor.black.cgColor
        CATransaction.begin(); CATransaction.setDisableActions(true)
        edgeFade.frame = scroll.bounds   // the mask sits in the scroll's bounds, which move as it scrolls
        edgeFade.colors = [UIColor.black.withAlphaComponent(1 - before).cgColor, solid, solid,
                           UIColor.black.withAlphaComponent(1 - after).cgColor]
        edgeFade.locations = [0, NSNumber(value: Double(fade)), NSNumber(value: Double(1 - fade)), 1]
        CATransaction.commit()
        if scroll.layer.mask !== edgeFade { scroll.layer.mask = edgeFade }
    }

    // MARK: Actions

    /// [theme review H1] An alert's title and icon: the theme's own green, orange, red and tint text (a purple for
    /// Important), each made readable (4.5:1) on the alert card over a reply's bubble; in your own bubble, your text's
    /// ink (a blue Note title on the blue bubble could not be read).
    private func alertColor(_ title: String, mine: Bool) -> UIColor {
        if mine { return ChatPalette.meText }
        let seed: UIColor
        switch title {
        case "Tip": seed = ChatPalette.green
        case "Important": seed = .systemPurple
        case "Warning": seed = ChatPalette.orange
        case "Caution": seed = ChatPalette.red
        default: seed = Theme.inkIcons != nil ? ChatPalette.tint : ChatPalette.tintText   // [paper-ink] Note in an ink skin's ink
        }
        return UIColor { @Sendable traits in
            func rgba(_ colour: UIColor) -> RGBA {
                var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
                colour.resolvedColor(with: traits).getRed(&r, green: &g, blue: &b, alpha: &a)
                return RGBA(unit: Double(r), Double(g), Double(b), Double(a))
            }
            let page = rgba(ChatPalette.page).over(.white)
            let card = rgba(ChatPalette.fill4).over(rgba(ChatPalette.botBubble).over(page))
            return ThemeMath.readable(rgba(seed), text: rgba(ChatPalette.label), on: card).uiColor
        }
    }

    private func setCopyGlyph(done: Bool, animated: Bool = false) {
        copyGlyphDone = done
        let apply = {
            var config = self.copyButton.configuration
            config?.image = UIImage(systemName: done ? "checkmark" : "doc.on.doc",
                                    withConfiguration: UIImage.SymbolConfiguration(pointSize: MacIdiom.half(12), weight: .regular))
            self.copyButton.configuration = config
            self.restyleCopy()
        }
        if animated { copyButton.hqBlurMorph(changes: apply) } else { apply() }
    }

    @objc private func expandTable() {
        guard case .table(let table)? = block else { return }
        onExpandTable?(table)
    }

    /// [transcript] A tap on a table's cells opens the Table page too (a link or inline code under the tap wins: the
    /// bubble asks those first).
    func expandTableIfHit(_ point: CGPoint) -> Bool {
        guard case .table(let table)? = block, !table.rows.isEmpty, !isHidden, bounds.contains(point) else { return false }
        expandTable()
        return true
    }

    @objc private func copyCode() {
        ChatTapCopy.writePlainText(copyText)
        Haptics.play(.success)
        setCopyGlyph(done: true)
        copyResetWork?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.setCopyGlyph(done: false) }
        copyResetWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5, execute: work)
    }

    @objc private func toggleCode() {
        Haptics.play(.selection)
        onToggleCode?()
    }

    /// A link under a point in this block's coordinates.
    func link(at point: CGPoint) -> URL? {
        guard hasLinks else { return nil }
        for (i, view) in pieceViews where !view.isHidden && i < pieces.count && pieces[i].hasLink {
            let p = convert(point, to: view)
            if view.bounds.insetBy(dx: -dp(6), dy: -dp(6)).contains(p), let url = view.link(at: p) { return url }
        }
        return nil
    }

    /// [transcript] The link a hold at this point is on: the link chip's page, or a link in the text.
    func heldLink(at point: CGPoint) -> URL? {
        if let chip, !chip.isHidden, chip.frame.contains(point), let url = chip.url { return url }
        // [pins] A held page card or video card: its own menu (Open, Pin, Share…, Save As…, Copy Path), not the message's.
        if let pageCard, !pageCard.isHidden, pageCard.frame.contains(point), let url = pageCard.link { return url }
        if let videoCard, !videoCard.isHidden, videoCard.frame.contains(point), let url = videoCard.link { return url }
        return link(at: point)
    }

    func prepareForReuse() {
        videoCard?.reset()
        if pieces.count > 1 {
            for view in pieceViews.values { park(view) }
            pieceViews.removeAll()
            cachedDrawnPieces = nil
            lastVisible = nil
            pieces.removeAll()
            block = nil
            copyText = ""
            findMarks.removeAll()
            selectionMarks.removeAll()
        }
    }

    /// What one tap here copies: the inline code under the point, or a whole code card (Telegram copies a code block
    /// on a tap; the card's own buttons keep their taps).
    func copyable(at point: CGPoint) -> String? {
        if case .code? = block, bounds.contains(point), !copyText.isEmpty { return copyText }
        for (_, view) in pieceViews where !view.isHidden {
            let p = convert(point, to: view)
            if view.bounds.insetBy(dx: -dp(6), dy: -dp(6)).contains(p), let text = view.copyable(at: p) { return text }
        }
        return nil
    }

    /// The code card's Copy glyph turns into a check, as when its button is pressed.
    func showCopied() -> Bool {
        guard case .code? = block else { return false }
        setCopyGlyph(done: true, animated: true)
        copyResetWork?.cancel()
        let work = DispatchWorkItem { [weak self] in self?.setCopyGlyph(done: false, animated: true) }
        copyResetWork = work
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5, execute: work)
        return !copyButton.isHidden
    }

    /// [mac] The text pieces on screen in reading order, for selecting with the mouse.
    var drawnPieces: [TextDrawView] {
        if let cached = cachedDrawnPieces { return cached }
        let sorted = pieceViews.sorted { $0.key < $1.key }.map(\.value).filter { !$0.isHidden && $0.textKit != nil }
        cachedDrawnPieces = sorted
        return sorted
    }

    /// The text views' texts for prefetching layouts.
    var pieceTexts: [TextPiece] { pieces }

    // MARK: [mac] Selecting with the mouse (Mac audit #11, ChatTextSelection.swift)

    /// Draws `marks` (each piece's selected range, by piece index) under the text in `color`; empty clears it.
    func showSelection(_ marks: [Int: NSRange], color: UIColor) {
        selectionTint = color
        guard marks != selectionMarks else { return }
        selectionMarks = marks
        for (i, view) in pieceViews {
            view.selectionColor = color
            view.selection = marks[i]
        }
    }

    /// The caret position nearest a point in this view's coordinates: the nearest piece, then its nearest character.
    /// Nil for a block without text (a link chip, a page card).
    func selectionSpot(at point: CGPoint) -> (piece: Int, offset: Int)? {
        let p = convert(point, to: content)
        guard let i = SelectionGeometry.nearest(p, in: pieces.map(\.frame)) else { return nil }
        let piece = pieces[i]
        let layout = pieceViews[i]?.textKit ?? TextKitPool.layout(piece.text, width: piece.wrap ?? layoutWidth)
        return (i, layout.insertionIndex(at: CGPoint(x: p.x - piece.frame.minX, y: p.y - piece.frame.minY)))
    }

    /// Where the block's text is drawn, in its own coordinates (null for a block without text), cut to what shows of
    /// a clamped code card.
    var selectionTextBounds: CGRect {
        let text = pieces.reduce(CGRect.null) { $0.union($1.frame) }
        return text.isNull ? text : content.convert(text, to: self).intersection(scroll.frame)
    }

    /// The actual highlighted glyph bounds, including selections spanning wrapped lines.
    var selectedTextRect: CGRect { selectedTextRects.reduce(CGRect.null) { $0.union($1) } }
    var selectedTextRects: [CGRect] {
        var result: [CGRect] = []
        for (i, range) in selectionMarks where pieces.indices.contains(i) {
            let piece = pieces[i]
            let layout = pieceViews[i]?.textKit ?? TextKitPool.layout(piece.text, width: piece.wrap ?? layoutWidth)
            for rect in layout.rects(for: range) {
                result.append(content.convert(rect.offsetBy(dx: piece.frame.minX, dy: piece.frame.minY), to: self))
            }
        }
        return result
    }

    /// Whether a point in this view's coordinates is on its selected words.
    func isOnSelection(_ point: CGPoint) -> Bool {
        let p = convert(point, to: content)
        for (i, range) in selectionMarks where pieces.indices.contains(i) {
            let piece = pieces[i]
            let layout = pieceViews[i]?.textKit ?? TextKitPool.layout(piece.text, width: piece.wrap ?? layoutWidth)
            let local = CGPoint(x: p.x - piece.frame.minX, y: p.y - piece.frame.minY)
            if layout.rects(for: range).contains(where: { $0.insetBy(dx: -dp(2), dy: -dp(2)).contains(local) }) { return true }
        }
        return false
    }

    #if DEBUG
    /// MacShots: the ranges marked, by piece, and the ranges the piece views draw.
    var debugSelectionMarks: [Int: NSRange] { selectionMarks }
    var debugDrawnSelections: [Int: NSRange] { pieceViews.compactMapValues(\.selection) }
    #endif
}

/// A vertical fade from clear to `color` (the code clamp's bottom), solid over its lower half, resolved for the
/// current appearance.
final class GradientView: UIView {
    override class var layerClass: AnyClass { CAGradientLayer.self }
    var color: UIColor = .clear { didSet { apply() } }

    override init(frame: CGRect) {
        super.init(frame: frame)
        registerForTraitChanges([UITraitUserInterfaceStyle.self, ThemeGenerationTrait.self]) { (view: GradientView, _) in view.apply() }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    private func apply() {
        let resolved = color.resolvedColor(with: traitCollection)
        let gradient = layer as! CAGradientLayer
        gradient.colors = [resolved.withAlphaComponent(0).cgColor, resolved.cgColor, resolved.cgColor]
        gradient.locations = [0, 0.55, 1]
    }
}

/// [transcript] The table card's footer: a hairline over "7 rows · 4 columns" and, at the trailing end, "⤢ Expand" in
/// the tint. The whole row is the button (owner 2026-10-29: the old glyph on the header row sat on the cells' words).
/// The row count goes when the card is too narrow for both. A button, so its tap wins over the bubble's own tap.
final class TableFooterControl: UIButton {
    private let rule = UIView()
    private let count = UILabel()
    private let glyph = UIImageView()
    private let word = UILabel()
    private var footerHeight: CGFloat = 36
    /// [portal] Under the desktop's table, which ends at its last row: no line over the footer, the count in the
    /// tertiary ink and "Expand" in the secondary, not the accent.
    var quiet = false { didSet { if quiet != oldValue { applyInk() } } }
    /// [portal] The control alone, with no footer: its glyph in the corner of a table that shows whole
    /// (`PortalTranscript.tableExpand`). On the Mac it is drawn only while `cornerShown` (the pointer over the table,
    /// the keyboard's focus, Increase Contrast), as a code card's Copy; on a touch screen always, in the tertiary ink.
    /// The control is there either way, for VoiceOver and the keyboard.
    var corner = false { didSet { if corner != oldValue { applyInk(); setNeedsLayout() } } }
    var cornerShown = false { didSet { if cornerShown != oldValue { applyInk() } } }

    private func applyInk() {
        rule.isHidden = quiet || corner
        count.textColor = restInk
        word.textColor = quiet ? ChatPalette.label2 : ChatPalette.tintText
        glyph.tintColor = word.textColor
        guard corner else { return }
        #if targetEnvironment(macCatalyst)
        let strong = traitCollection.accessibilityContrast == .high || HQAccessibility.overrides.contrast
        glyph.tintColor = cornerShown || strong ? ChatPalette.label2 : .clear
        #else
        glyph.tintColor = ChatPalette.label3
        #endif
    }
    private var restInk: UIColor { quiet ? ChatPalette.label3 : ChatPalette.label2 }

    override init(frame: CGRect) {
        super.init(frame: frame)
        hqPad()   // [mac-idiom] the app draws this button itself
        isAccessibilityElement = true
        accessibilityTraits = .button
        rule.backgroundColor = ChatPalette.separator
        rule.isUserInteractionEnabled = false
        addSubview(rule)
        for label in [count, word] {
            label.adjustsFontForContentSizeCategory = true   // [a11y] follows a live text-size change
            label.isUserInteractionEnabled = false
            addSubview(label)
        }
        count.font = HQFont.scaled(12, weight: .regular, like: .caption1, cap: 20)
        count.textColor = ChatPalette.label2
        word.font = HQFont.scaled(12, weight: .semibold, like: .caption1, cap: 20)
        word.textColor = ChatPalette.tintText
        word.text = "Expand"
        glyph.tintColor = ChatPalette.tintText
        glyph.contentMode = .center
        glyph.isUserInteractionEnabled = false
        addSubview(glyph)
        setGlyph()
        registerForTraitChanges([UITraitPreferredContentSizeCategory.self]) { (view: TableFooterControl, _) in view.setGlyph() }
        #if targetEnvironment(macCatalyst)
        // [refine 2026-12-08] No strip across the table's foot under the pointer: the row count goes from label 2 to
        // the primary label instead, and a press dims "Expand". The scout gives the footer no fill of its own.
        MacHover.drawsOwnHover(self)
        addGestureRecognizer(UIHoverGestureRecognizer(target: self, action: #selector(hovered(_:))))
        #endif
    }

    #if targetEnvironment(macCatalyst)
    @objc private func hovered(_ recognizer: UIHoverGestureRecognizer) {
        let over = (recognizer.state == .began || recognizer.state == .changed) && isEnabled
        count.textColor = over ? ChatPalette.label : restInk
    }
    #endif

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    private var long = "", short = ""
    /// A table still arriving shows its header before any row: its footer stays (so nothing jumps when the rows come)
    /// but says nothing and expands nothing until the first row ("0 rows · Expand" opened an empty table: Mac polish #75).
    private var hasRows = true

    func configure(rows: Int, columns: Int, footerHeight: CGFloat) {
        self.footerHeight = footerHeight
        short = "\(rows) \(rows == 1 ? "row" : "rows")"
        long = "\(short) · \(columns) \(columns == 1 ? "column" : "columns")"
        accessibilityValue = long.replacingOccurrences(of: " · ", with: ", ")
        hasRows = rows > 0
        isEnabled = hasRows
        isAccessibilityElement = hasRows
        word.isHidden = !hasRows || corner
        glyph.isHidden = !hasRows
        setNeedsLayout()
    }

    override var isHighlighted: Bool {
        didSet {
            if corner {   // the glyph's own press: a fill would be a 44 pt square on the head
                glyph.alpha = isHighlighted ? 0.55 : 1
                backgroundColor = .clear
                return
            }
            #if targetEnvironment(macCatalyst)
            // [refine 2026-12-08] The press is ink too (the hover's fill, which used to deepen here, is gone).
            word.alpha = isHighlighted ? 0.55 : 1
            glyph.alpha = word.alpha
            #else
            backgroundColor = isHighlighted ? ChatPalette.fill3 : .clear
            #endif
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if corner {
            let size = glyph.image?.size ?? .zero
            glyph.frame = CGRect(x: ((bounds.width - size.width) / 2).rounded(), y: ((bounds.height - size.height) / 2).rounded(),
                                 width: ceil(size.width), height: ceil(size.height))
            count.isHidden = true
            return
        }
        let hairline = HQShape.pixel(traitCollection.displayScale)
        rule.frame = CGRect(x: 0, y: 0, width: bounds.width, height: hairline)
        // [Mac AAA 2026-11-16] The cells' own inset: "7 rows" stood 2 pt right of the column of names above it.
        let pad = ChatMetrics.tableCellPadH
        let mid = (footerHeight / 2).rounded()
        let wordSize = word.sizeThatFits(CGSize(width: bounds.width, height: footerHeight))
        let glyphSize = glyph.image?.size ?? .zero
        let wordX = bounds.width - pad - ceil(wordSize.width)
        word.frame = CGRect(x: wordX, y: mid - ceil(wordSize.height) / 2, width: ceil(wordSize.width), height: ceil(wordSize.height))
        glyph.frame = CGRect(x: wordX - 5 - ceil(glyphSize.width), y: mid - ceil(glyphSize.height) / 2,
                             width: ceil(glyphSize.width), height: ceil(glyphSize.height))
        // "7 rows · 4 columns", or "7 rows" on a narrow card, or nothing.
        let room = glyph.frame.minX - 12 - pad
        count.text = long
        if ceil(count.sizeThatFits(CGSize(width: bounds.width, height: footerHeight)).width) > room { count.text = short }
        let countSize = count.sizeThatFits(CGSize(width: bounds.width, height: footerHeight))
        count.isHidden = !hasRows || ceil(countSize.width) > room
        count.frame = CGRect(x: pad, y: mid - ceil(countSize.height) / 2, width: max(0, room), height: ceil(countSize.height))
    }

    private func setGlyph() {
        glyph.image = UIImage(systemName: "arrow.up.left.and.arrow.down.right",
                              withConfiguration: UIImage.SymbolConfiguration(font: word.font, scale: .small))
        setNeedsLayout()
    }
}

/// A table's header band and row lines (spec 03 §9.5: the header row muted), drawn under its cells.
final class TableGridView: UIView {
    var grid: TableGrid? { didSet { if grid != oldValue { setNeedsDisplay() } } }
    /// [portal] One line, under the head, and none between the rows, as the desktop's table measures (ink 10 % under
    /// a 33 px head, then 32 px rows with nothing between them; styles.css:2473-2475).
    var headRuleOnly = false { didSet { if headRuleOnly != oldValue { setNeedsDisplay() } } }

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        backgroundColor = .clear
        isUserInteractionEnabled = false
        contentMode = .redraw
        registerForTraitChanges([UITraitUserInterfaceStyle.self, ThemeGenerationTrait.self]) { (view: TableGridView, _) in view.setNeedsDisplay() }
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func draw(_ rect: CGRect) {
        guard let grid, grid.rows.count >= 2, let ctx = UIGraphicsGetCurrentContext() else { return }
        let width = bounds.width
        ChatPalette.tableHead.resolvedColor(with: traitCollection).setFill()
        ctx.fill(CGRect(x: 0, y: grid.rows[0], width: width, height: grid.rows[1] - grid.rows[0]))
        let scale = traitCollection.displayScale
        ChatPalette.separator.resolvedColor(with: traitCollection).setFill()
        for y in grid.rows.dropFirst().dropLast().prefix(headRuleOnly ? 1 : .max) {
            // [mac-polish-1209] One whole screen pixel on the Mac (was a two-row half-strength band at 1x).
            ctx.fill(HQShape.rule(x: 0, y: y, width: width, scale: scale, in: self))
        }
    }
}


#if DEBUG
extension TextDrawView {
    /// [a11y] UI tests: the font the first run of this view's text is really drawn with, and the text's natural width.
    var debugFirstFont: UIFont? {
        guard let text, text.length > 0 else { return nil }
        return text.attribute(.font, at: 0, effectiveRange: nil) as? UIFont
    }
    var debugTextLength: Int { text?.length ?? 0 }
    var debugNaturalWidth: CGFloat {
        guard let text else { return 0 }
        return ceil(text.boundingRect(with: CGSize(width: CGFloat.greatestFiniteMagnitude, height: .greatestFiniteMagnitude),
                                      options: [.usesLineFragmentOrigin], context: nil).width)
    }
}
#endif
