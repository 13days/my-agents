import SwiftUI

/// Keep the cursor, selection and click target on the same TextKit glyphs.
class MarkdownReader: NSTextView {
    var openLink: OpenURLAction?

    func configure() {
        isEditable = false
        isSelectable = true
        drawsBackground = false
        wantsLayer = true
        layerContentsRedrawPolicy = .onSetNeedsDisplay
        textContainerInset = .zero
        textContainer?.lineFragmentPadding = 0
        textContainer?.widthTracksTextView = false
        isVerticallyResizable = false
        isHorizontallyResizable = false
        setContentCompressionResistancePriority(.defaultLow, for:.horizontal)
    }

    func applyLinkStyle(_ style: ChatStyle) {
        linkTextAttributes = [
            .foregroundColor: NSColor(style.accent),
            .underlineStyle: NSUnderlineStyle.single.rawValue,
            .cursor: NSCursor.pointingHand
        ]
    }

    static func allowed(_ url: URL) -> Bool {
        ["https","http"].contains(url.scheme?.lowercased() ?? "")
    }

    override func clicked(onLink link: Any, at charIndex: Int) {
        if let url = link as? URL, Self.allowed(url) { openLink?(url) }
    }

    override func scrollWheel(with event: NSEvent) {
        // Hand off the original wheel event, including trackpad momentum.
        nextResponder?.scrollWheel(with:event)
    }
}

struct MarkdownFormat: Equatable {
    let style: ChatStyle
    let pointSize: CGFloat
    var header = false
    var quote = false
    var table = false

    static func parse(_ text:String) -> AttributedString? {
        guard text.contains(where: { "*_~`[]<>!\\&".contains($0) }) else { return nil }
        return try? AttributedString(markdown:text, options:.init(interpretedSyntax:.inlineOnlyPreservingWhitespace))
    }

    func font(strong:Bool = false, code:Bool = false) -> NSFont {
        let size = code ? style.size - 1 : pointSize
        let light = !table && !code && style.dark && style.mono && size >= 14
        let weight: NSFont.Weight = header || strong ? .semibold : light ? .light : .regular
        return style.mono || code ? .monospacedSystemFont(ofSize:size,weight:weight) : .systemFont(ofSize:size,weight:weight)
    }

    var basic: [NSAttributedString.Key:Any] {
        [.font:font(), .foregroundColor:NSColor(header ? style.strong : quote ? style.muted : style.ink)]
    }

    @MainActor func render(_ parsed: AttributedString) -> NSMutableAttributedString {
        let result = NSMutableAttributedString()
        let base = basic
        for run in parsed.runs {
            var attributes = base
            let intent = run.inlinePresentationIntent ?? []
            let code = intent.contains(.code)
            let strong = intent.contains(.stronglyEmphasized)
            var face = font(strong:strong, code:code)
            if intent.contains(.emphasized) { face = NSFontManager.shared.convert(face, toHaveTrait:.italicFontMask) }
            attributes[.font] = face
            if strong { attributes[.foregroundColor] = NSColor(style.strong) }
            if code && !table { attributes[.backgroundColor] = NSColor(style.chip) }
            if intent.contains(.strikethrough) { attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
            if let url = run.link, MarkdownReader.allowed(url) { attributes[.link] = url }
            result.append(NSAttributedString(string:String(parsed[run.range].characters),attributes:attributes))
        }
        return result
    }
}

/// Only paragraphs containing links need a native text view. Other prose stays in SwiftUI.
struct LinkedParagraph: NSViewRepresentable {
    let parsed: AttributedString
    let format: MarkdownFormat

    final class Reader: MarkdownReader {
        var rendered: LinkedParagraph?
    }

    func makeNSView(context: Context) -> Reader {
        let view = Reader(frame:.zero)
        view.configure()
        return view
    }

    func updateNSView(_ view: Reader, context: Context) {
        view.openLink = context.environment.openURL
        guard view.rendered?.format != format || view.rendered?.parsed != parsed else { return }
        view.rendered = self
        view.applyLinkStyle(format.style)
        let text = format.render(parsed)
        let paragraph = NSMutableParagraphStyle()
        paragraph.lineSpacing = format.header ? 0 : format.style.lineSpacing
        text.addAttribute(.paragraphStyle,value:paragraph,range:NSRange(location:0,length:text.length))
        view.textStorage?.setAttributedString(text)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView view: Reader, context: Context) -> NSSize? {
        guard let container = view.textContainer, let layout = view.layoutManager else { return nil }
        let width = proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? ceil(view.attributedString().size().width)
        guard width > 0 else { return .zero }
        container.containerSize = NSSize(width:width,height:CGFloat.greatestFiniteMagnitude)
        layout.ensureLayout(for:container)
        return NSSize(width:width,height:ceil(layout.usedRect(for:container).height))
    }
}
