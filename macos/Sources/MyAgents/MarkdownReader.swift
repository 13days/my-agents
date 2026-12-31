import SwiftUI

/// All parts of one reply share a selection. Use window coordinates because
/// code and wide tables can be inside separate horizontal scroll views.
@MainActor final class MarkdownSelection {
    let readers = NSHashTable<MarkdownReader>.weakObjects()
    private weak var owner: MarkdownReader?

    func clear() {
        guard let owner else { return }
        self.owner = nil
        for view in readers.allObjects where view !== owner && view.selectedRange().length > 0 {
            view.setSelectedRange(NSRange(location:0,length:0))
        }
    }

    func extend(from source:MarkdownReader, to point:NSPoint) {
        guard readers.count > 1, let window = source.window else { return }
        let frame = source.convert(source.bounds,to:nil)
        if point.y >= frame.minY && point.y <= frame.maxY {
            clear()
            return
        }
        owner = source
        for view in readers.allObjects where view !== source && view.window === window {
            let location = view.convert(point,from:nil)
            let length = view.textStorage?.length ?? 0
            let index: Int
            if location.y <= view.bounds.minY { index = 0 }
            else if location.y >= view.bounds.maxY { index = length }
            else { index = min(length,view.characterIndexForInsertion(at:location)) }
            let below = view.convert(view.bounds,to:nil).midY < frame.midY
            let range = below ? NSRange(location:0,length:index) : NSRange(location:index,length:length-index)
            if range != view.selectedRange() { view.setSelectedRange(range) }
        }
    }

    func selectAll(from source:MarkdownReader) {
        owner = source
        for view in readers.allObjects where view.window === source.window {
            view.setSelectedRange(NSRange(location:0,length:view.textStorage?.length ?? 0))
        }
    }

    func spans(_ source:MarkdownReader) -> Bool {
        owner === source && readers.allObjects.contains {
            $0 !== source && $0.window === source.window && $0.selectedRange().length > 0
        }
    }

    func text(from source:MarkdownReader) -> NSAttributedString? {
        guard owner === source else { return nil }
        let views = readers.allObjects.filter { $0.window === source.window && $0.selectedRange().length > 0 }
            .sorted { $0.convert($0.bounds,to:nil).midY > $1.convert($1.bounds,to:nil).midY }
        guard views.contains(where: { $0 !== source }) else { return nil }
        let result = NSMutableAttributedString()
        for view in views {
            if result.length > 0 && !result.string.hasSuffix("\n") {
                result.append(NSAttributedString(string:"\n"))
            }
            result.append(view.attributedString().attributedSubstring(from:view.selectedRange()))
        }
        return result
    }
}

private struct MarkdownSelectionKey: EnvironmentKey {
    static let defaultValue: MarkdownSelection? = nil
}

extension EnvironmentValues {
    var markdownSelection: MarkdownSelection? {
        get { self[MarkdownSelectionKey.self] }
        set { self[MarkdownSelectionKey.self] = newValue }
    }
}

// AppKit dims text in every view except the first responder. Keep the
// system highlight for all pieces of a single active selection.
private final class MarkdownLayout: NSLayoutManager {
    override func fillBackgroundRectArray(_ rects:UnsafePointer<NSRect>, count:Int,
                                          forCharacterRange range:NSRange, color:NSColor) {
        guard color == .unemphasizedSelectedContentBackgroundColor || color == .unemphasizedSelectedTextBackgroundColor,
              let reader = firstTextView as? MarkdownReader, let group = reader.group,
              let window = reader.window, window.isKeyWindow,
              let source = window.firstResponder as? MarkdownReader, source.group === group else {
            return super.fillBackgroundRectArray(rects,count:count,forCharacterRange:range,color:color)
        }
        NSGraphicsContext.saveGraphicsState()
        NSColor.selectedTextBackgroundColor.setFill()
        super.fillBackgroundRectArray(rects,count:count,forCharacterRange:range,color:.selectedTextBackgroundColor)
        NSGraphicsContext.restoreGraphicsState()
    }
}

/// Keep the cursor, selection and click target on the same TextKit glyphs.
class MarkdownReader: NSTextView {
    private var openLink: OpenURLAction?
    private(set) var files: MarkdownFiles?

    // A cached paragraph or table may now belong to another host or directory.
    func updateLinks(_ environment: EnvironmentValues) -> Bool {
        let changed = files?.directory != environment.markdownFiles?.directory
        files = environment.markdownFiles
        openLink = environment.openURL
        group = environment.markdownSelection
        return changed
    }

    weak var group: MarkdownSelection? {
        didSet {
            guard oldValue !== group else { return }
            oldValue?.readers.remove(self)
            group?.readers.add(self)
        }
    }

    // A single TextKit view handles its own selection. With several views,
    // NSTextView may start a private tracking loop constrained to one block.
    // Track only ordinary left drags here. Word/paragraph clicks, keyboard
    // selection and modifier clicks keep their AppKit behavior.
    private var drag: (start:NSPoint, anchor:Int, moved:Bool)?
    private var edgeScroll: Task<Void,Never>?

    override func mouseDown(with event:NSEvent) {
        group?.clear()
        edgeScroll?.cancel()
        drag = nil
        guard let group, group.readers.count > 1, event.clickCount == 1,
              event.modifierFlags.intersection([.shift,.command,.option,.control]).isEmpty,
              window?.makeFirstResponder(self) == true else { return super.mouseDown(with:event) }
        let point = event.locationInWindow
        let anchor = characterIndexForInsertion(at:convert(point,from:nil))
        drag = (point,anchor,false)
        setSelectedRange(NSRange(location:anchor,length:0))
    }

    override func mouseDragged(with event:NSEvent) {
        guard let drag else { return super.mouseDragged(with:event) }
        let p = event.locationInWindow
        guard drag.moved || hypot(p.x-drag.start.x,p.y-drag.start.y) >= 2 else { return }
        self.drag?.moved = true
        edgeScroll?.cancel()
        guard updateDrag(event) else { return }
        // A stationary pointer outside the clip view sends no further events.
        edgeScroll = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for:.milliseconds(32)) } catch { return }
                guard self?.updateDrag(event) == true else { return }
            }
        }
    }

    private func updateDrag(_ event:NSEvent) -> Bool {
        guard let drag, window != nil else { return false }
        var scrolled = autoscroll(with:event)
        // Horizontal code/table scrollers don't handle the vertical edge.
        if let inner = enclosingScrollView, !inner.hasVerticalScroller,
           let document = inner.superview?.enclosingScrollView?.documentView {
            scrolled = document.autoscroll(with:event) || scrolled
        }
        extend(to:event.locationInWindow,anchor:drag.anchor)
        return scrolled
    }

    private func extend(to point:NSPoint, anchor:Int) {
        let p = convert(point,from:nil)
        let length = textStorage?.length ?? 0
        let start = min(anchor,length)
        let end = p.y < 0 ? 0 : p.y >= bounds.height ? length : min(length,characterIndexForInsertion(at:p))
        let range = NSRange(location:min(start,end),length:abs(start-end))
        if range != selectedRange() { setSelectedRange(range) }
        group?.extend(from:self,to:point)
    }

    override func mouseUp(with event:NSEvent) {
        guard let drag else { return super.mouseUp(with:event) }
        edgeScroll?.cancel()
        self.drag = nil
        if drag.moved {
            extend(to:event.locationInWindow,anchor:drag.anchor)
        } else if let layout = layoutManager, let container = textContainer, layout.numberOfGlyphs > 0 {
            let local = convert(drag.start,from:nil)
            let point = NSPoint(x:local.x-textContainerOrigin.x,y:local.y-textContainerOrigin.y)
            let glyph = layout.glyphIndex(for:point,in:container)
            guard glyph < layout.numberOfGlyphs,
                  layout.boundingRect(forGlyphRange:NSRange(location:glyph,length:1),in:container).contains(point) else { return }
            let index = layout.characterIndexForGlyph(at:glyph)
            if let url = textStorage?.attribute(.link,at:index,effectiveRange:nil) as? URL {
                clicked(onLink:url,at:index)
            }
        }
    }

    override func resignFirstResponder() -> Bool {
        guard super.resignFirstResponder() else { return false }
        edgeScroll?.cancel()
        drag = nil
        group?.clear()
        return true
    }

    override func selectAll(_ sender:Any?) {
        guard let group, group.readers.count > 1 else { return super.selectAll(sender) }
        group.selectAll(from:self)
    }

    override func validateUserInterfaceItem(_ item:NSValidatedUserInterfaceItem) -> Bool {
        if item.action == #selector(copy(_:)), group?.spans(self) == true { return true }
        return super.validateUserInterfaceItem(item)
    }

    override func copy(_ sender:Any?) {
        guard group?.spans(self) == true else { return super.copy(sender) }
        _ = writeSelection(to:.general,types:writablePasteboardTypes)
    }

    override func writeSelection(to pboard:NSPasteboard, types:[NSPasteboard.PasteboardType]) -> Bool {
        guard let span = group?.text(from:self) else { return super.writeSelection(to:pboard,types:types) }
        pboard.clearContents()
        if types == [.string] { return pboard.setString(span.string,forType:.string) }
        return pboard.writeObjects([span])
    }

    func configure() {
        textContainer?.replaceLayoutManager(MarkdownLayout())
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
        MarkdownWebLinks.valid(url)
    }

    override func clicked(onLink link: Any, at charIndex: Int) {
        guard let url = link as? URL, let openLink else { return }
        if Self.allowed(url) { openLink(url); return }
        guard let files, url.isFileURL, files.target(url) == url,
              let storage = textStorage, (0..<storage.length).contains(charIndex),
              storage.attribute(.link,at:charIndex,effectiveRange:nil) as? URL == url else { return }
        files.open(url,using:openLink)
    }

    override func scrollWheel(with event: NSEvent) {
        // Hand off the original wheel event, including trackpad momentum.
        nextResponder?.scrollWheel(with:event)
    }
}

struct MarkdownFormat {
    let style: ChatStyle
    let pointSize: CGFloat
    var header = false
    var quote = false
    var table = false
    var files: MarkdownFiles?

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

    @MainActor func render(_ source: String) -> NSMutableAttributedString {
        guard let parsed = Self.parse(source) else {
            let plain = NSMutableAttributedString(string:source,attributes:basic)
            MarkdownWebLinks.mark(plain)
            return plain
        }
        let result = NSMutableAttributedString()
        let base = basic
        var protected = IndexSet()
        let hasWebURL = source.contains("://")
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
            let value = String(parsed[run.range].characters)
            // Foundation may split a bare URL across runs or include the next
            // sentence. Re-detect those on the whole rendered text. Keep explicit
            // Markdown destinations (including labels that look like URLs) intact.
            let automatic = hasWebURL && run.link != nil && value.contains("://") &&
                !source.contains("[\(value)]") && run.link == URL(string:value)
            if !automatic, let url = run.link {
                if MarkdownReader.allowed(url) { attributes[.link] = url }
                else if let file = files?.target(url) {
                    attributes[.link] = file
                    attributes[.toolTip] = file.pathExtension.lowercased() == "zip" ? "在访达中显示 \(file.path)" : file.path
                }
            }
            let offset = result.length
            result.append(NSAttributedString(string:value,attributes:attributes))
            if hasWebURL && (code || (run.link != nil && !automatic)) {
                protected.insert(integersIn:offset..<result.length)
            }
        }
        if hasWebURL { MarkdownWebLinks.mark(result,excluding:protected) }
        return result
    }
}
