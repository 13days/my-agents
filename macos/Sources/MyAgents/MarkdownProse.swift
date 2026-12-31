import SwiftUI

/// Keep related paragraphs in one text storage. TextKit handles native
/// selection, wrapped links and keyboard navigation within that storage.
struct MarkdownProse: NSViewRepresentable, Equatable {
    struct Paragraph: Equatable {
        let text: String
        var level = 0
        var quote = false
        var marker = ""
        var indent = 0
        var gap: CGFloat = 13
        var literal = false
    }

    let paragraphs: [Paragraph]
    let style: ChatStyle

    final class Reader: MarkdownReader {
        var rendered: MarkdownProse?
        var offsets: [Int] = []
    }

    func makeNSView(context: Context) -> Reader {
        let view = Reader(frame:.zero)
        view.configure()
        return view
    }

    func updateNSView(_ view: Reader, context: Context) {
        if view.updateLinks(context.environment) { view.rendered = nil }
        guard let storage = view.textStorage else { return }

        // A streamed delta usually changes only the last paragraph. Keep
        // existing runs and TextKit layout up to the first changed character.
        var keep = 0
        if let old = view.rendered, old.style == style {
            while keep < min(paragraphs.count,old.paragraphs.count) && paragraphs[keep] == old.paragraphs[keep] {
                keep += 1
            }
            if keep == paragraphs.count && keep == old.paragraphs.count { return }
        } else {
            view.applyLinkStyle(style)
        }
        let start = keep == view.offsets.count ? storage.length : view.offsets[keep]
        view.offsets.removeLast(view.offsets.count-keep)
        view.rendered = self
        let selection = view.selectedRange()
        let selected = selection.length > 0 && NSMaxRange(selection) > start ?
            (storage.string as NSString).substring(with:selection) : nil

        storage.beginEditing()
        if storage.length > start {
            storage.deleteCharacters(in:NSRange(location:start,length:storage.length-start))
        }
        for paragraph in paragraphs.dropFirst(keep) {
            view.offsets.append(storage.length)
            append(paragraph,to:storage,files:view.files)
        }
        storage.endEditing()
        if let selected, NSMaxRange(selection) <= storage.length,
           (storage.string as NSString).substring(with:selection) == selected {
            view.setSelectedRange(selection)
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView view: Reader, context: Context) -> NSSize? {
        guard let container = view.textContainer, let layout = view.layoutManager else { return nil }
        let code = paragraphs.first?.literal == true
        let width = code ? CGFloat.greatestFiniteMagnitude :
            proposal.width.flatMap { $0.isFinite ? $0 : nil } ?? ceil(view.attributedString().size().width)
        guard width > 0 else { return .zero }
        if container.containerSize.width != width {
            container.containerSize = NSSize(width:width,height:CGFloat.greatestFiniteMagnitude)
        }
        layout.ensureLayout(for:container)
        let used = layout.usedRect(for:container)
        return NSSize(width:code ? ceil(used.width) : width,height:ceil(used.height))
    }

    private func append(_ item:Paragraph, to output:NSMutableAttributedString, files:MarkdownFiles?) {
        let level = item.level
        let size = style.size + (level == 0 ? 0 : level == 1 ? 4 : level == 2 ? 2 : 1)
        let format = MarkdownFormat(style:style, pointSize:size, header:level > 0, quote:item.quote, files:files)
        let paragraph = NSMutableParagraphStyle()
        paragraph.headerLevel = level
        paragraph.lineSpacing = level == 0 ? style.lineSpacing : 0
        if output.length > 0 {
            // End the preceding paragraph without extending a trailing link.
            let previous = output.attribute(.paragraphStyle,at:output.length-1,effectiveRange:nil) as? NSParagraphStyle
            paragraph.paragraphSpacingBefore = max(0,item.gap - (previous?.lineSpacing ?? 0))
            var attributes = format.basic
            attributes[.paragraphStyle] = previous
            output.append(NSAttributedString(string:"\n",attributes:attributes))
        }
        if level > 0 { paragraph.paragraphSpacingBefore += 4 }
        let start = output.length
        if !item.marker.isEmpty {
            let indent = CGFloat(item.indent) * 18
            let marker = NSAttributedString(string:item.marker,attributes:format.basic)
            let width = ceil(marker.size().width)
            paragraph.firstLineHeadIndent = indent + max(0,15-width)
            paragraph.headIndent = indent + max(15,width) + 6
            paragraph.tabStops = [NSTextTab(textAlignment:.left,location:paragraph.headIndent)]
            output.append(marker)
            output.append(NSAttributedString(string:"\t",attributes:format.basic))
        }
        if item.literal {
            let font = NSFont.monospacedSystemFont(ofSize:style.size-1,weight:.regular)
            output.append(NSAttributedString(string:item.text,attributes:[.font:font,.foregroundColor:NSColor(style.ink)]))
        } else if let parsed = MarkdownFormat.parse(item.text) {
            output.append(format.render(parsed))
        } else {
            output.append(NSAttributedString(string:item.text,attributes:format.basic))
        }
        let range = NSRange(location:start,length:output.length-start)
        output.addAttribute(.paragraphStyle,value:paragraph,range:range)
        // Only the first line after a blank gets the inter-block margin.
        if paragraph.paragraphSpacingBefore > 0 && item.text.contains("\n") {
            let end = NSMaxRange((output.string as NSString).paragraphRange(for:NSRange(location:start,length:0)))
            if end < output.length {
                let next = paragraph.mutableCopy() as! NSMutableParagraphStyle
                next.paragraphSpacingBefore = 0
                output.addAttribute(.paragraphStyle,value:next,range:NSRange(location:end,length:output.length-end))
            }
        }
    }
}
