import SwiftUI

/// One selectable TextKit layout per table. A SwiftUI view per cell made
/// entering a long reply especially expensive on a large Retina viewport.
struct NativeMarkdownTable: NSViewRepresentable, Equatable {
    let table: MarkdownTable
    let widths: [CGFloat]
    let style: ChatStyle

    final class Reader: NSTextView {
        var rendered: NativeMarkdownTable?
        var measured: CGFloat = 0

        override func scrollWheel(with event: NSEvent) {
            // Text is never an independently scrolling editor. Pass wheel
            // events through, including the trackpad's momentum phase.
            nextResponder?.scrollWheel(with: event)
        }

        override func clicked(onLink link: Any, at charIndex: Int) {
            if let url = link as? URL, Self.allowed(url) { NSWorkspace.shared.open(url) }
        }

        static func allowed(_ url: URL) -> Bool {
            ["https", "http"].contains(url.scheme?.lowercased() ?? "")
        }
    }

    func makeNSView(context: Context) -> Reader {
        let view = Reader(frame: .zero)
        view.isEditable = false
        view.isSelectable = true
        view.drawsBackground = false
        view.wantsLayer = true
        view.layerContentsRedrawPolicy = .onSetNeedsDisplay
        view.textContainerInset = .zero
        view.textContainer?.lineFragmentPadding = 0
        view.textContainer?.widthTracksTextView = false
        view.isVerticallyResizable = false
        view.isHorizontallyResizable = false
        view.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return view
    }

    func updateNSView(_ view: Reader, context: Context) {
        guard self != view.rendered, let container = view.textContainer, let layout = view.layoutManager else { return }
        view.rendered = self
        view.linkTextAttributes = [
            .foregroundColor: NSColor(style.accent),
            .underlineStyle: NSUnderlineStyle.single.rawValue,
            .cursor: NSCursor.pointingHand
        ]
        container.containerSize = NSSize(width: widths.reduce(0, +), height: CGFloat.greatestFiniteMagnitude)
        view.textStorage?.setAttributedString(document())
        layout.ensureLayout(for: container)
        // Each cell needs a terminating paragraph, including an empty last
        // cell. The editor's trailing caret line is outside the table.
        let lastLine = layout.extraLineFragmentRect
        view.measured = ceil(lastLine.isEmpty ? layout.usedRect(for: container).maxY : lastLine.minY)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView view: Reader, context: Context) -> NSSize? {
        NSSize(width: widths.reduce(0, +), height: view.measured)
    }

    private func font(bold: Bool, code: Bool = false) -> NSFont {
        let size = code ? style.size - 1 : style.tableSize
        let weight: NSFont.Weight = bold ? .semibold : .regular
        return style.mono || code ? .monospacedSystemFont(ofSize: size, weight: weight)
                                  : .systemFont(ofSize: size, weight: weight)
    }

    private func cellText(_ raw: String, header: Bool) -> NSMutableAttributedString {
        // A line separator stays inside the cell. A paragraph break can start
        // another TextKit table block.
        let text = raw.contains("<") ? raw.replacingOccurrences(of: #"(?i)<br\s*/?>"#, with: "\u{2028}", options: .regularExpression) : raw
        let basic: [NSAttributedString.Key: Any] = [.font: font(bold: header), .foregroundColor: NSColor(header ? style.strong : style.ink)]
        guard text.contains(where: { "*_~`[]<>!\\&".contains($0) }),
              let parsed = try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
        else { return NSMutableAttributedString(string: text, attributes: basic) }
        let result = NSMutableAttributedString()
        for run in parsed.runs {
            var attributes = basic
            let intent = run.inlinePresentationIntent ?? []
            let code = intent.contains(.code)
            let strong = intent.contains(.stronglyEmphasized)
            var face = font(bold: strong || header, code: code)
            if intent.contains(.emphasized) { face = NSFontManager.shared.convert(face, toHaveTrait: .italicFontMask) }
            attributes[.font] = face
            if strong { attributes[.foregroundColor] = NSColor(style.strong) }
            if intent.contains(.strikethrough) { attributes[.strikethroughStyle] = NSUnderlineStyle.single.rawValue }
            if let url = run.link, Reader.allowed(url) { attributes[.link] = url }
            result.append(NSAttributedString(string: String(parsed[run.range].characters), attributes: attributes))
        }
        return result
    }

    func document() -> NSAttributedString {
        let output = NSMutableAttributedString()
        let grid = NSTextTable()
        grid.numberOfColumns = widths.count
        grid.layoutAlgorithm = .fixedLayoutAlgorithm
        grid.collapsesBorders = true
        grid.setContentWidth(100, type: .percentageValueType)
        let total = widths.reduce(0, +)
        for r in 0...table.rows.count {
            let cells = r == 0 ? table.header : table.rows[r - 1]
            for col in widths.indices {
                let cell = NSTextTableBlock(table: grid, startingRow: r, rowSpan: 1, startingColumn: col, columnSpan: 1)
                cell.setContentWidth(100 * widths[col] / total, type: .percentageValueType)
                cell.setWidth(8, type: .absoluteValueType, for: .padding)
                cell.setWidth(1, type: .absoluteValueType, for: .border)
                cell.setBorderColor(NSColor(style.line))
                if r == 0 { cell.backgroundColor = NSColor(style.code) }
                let paragraph = NSMutableParagraphStyle()
                paragraph.textBlocks = [cell]
                paragraph.lineSpacing = 3
                switch table.alignments[col] {
                case .left: paragraph.alignment = .left
                case .right: paragraph.alignment = .right
                case .center: paragraph.alignment = .center
                }
                let value = cellText(cells.indices.contains(col) ? cells[col] : "", header: r == 0)
                value.append(NSAttributedString(string: "\n", attributes: [.font: font(bold: false)]))
                value.addAttribute(.paragraphStyle, value: paragraph, range: NSRange(location: 0, length: value.length))
                output.append(value)
            }
        }
        return output
    }
}
