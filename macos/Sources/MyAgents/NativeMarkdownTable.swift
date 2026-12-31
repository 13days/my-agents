import SwiftUI

/// One selectable TextKit layout per table. A SwiftUI view per cell made
/// entering a long reply especially expensive on a large Retina viewport.
struct NativeMarkdownTable: NSViewRepresentable, Equatable {
    let table: MarkdownTable
    let widths: [CGFloat]
    let style: ChatStyle

    final class Reader: MarkdownReader {
        var rendered: NativeMarkdownTable?
        var measured: CGFloat = 0
    }

    func makeNSView(context: Context) -> Reader {
        let view = Reader(frame:.zero)
        view.configure()
        return view
    }

    func updateNSView(_ view: Reader, context: Context) {
        if view.updateLinks(context.environment) { view.rendered = nil }
        guard self != view.rendered, let container = view.textContainer, let layout = view.layoutManager else { return }
        view.rendered = self
        view.applyLinkStyle(style)
        container.containerSize = NSSize(width: widths.reduce(0, +), height: CGFloat.greatestFiniteMagnitude)
        view.textStorage?.setAttributedString(document(files:view.files))
        layout.ensureLayout(for: container)
        // Each cell needs a terminating paragraph, including an empty last
        // cell. The editor's trailing caret line is outside the table.
        let lastLine = layout.extraLineFragmentRect
        view.measured = ceil(lastLine.isEmpty ? layout.usedRect(for: container).maxY : lastLine.minY)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView view: Reader, context: Context) -> NSSize? {
        NSSize(width: widths.reduce(0, +), height: view.measured)
    }

    private func cellText(_ raw: String, header: Bool, files: MarkdownFiles?) -> NSMutableAttributedString {
        // A line separator stays inside the cell. A paragraph break can start
        // another TextKit table block.
        let text = raw.contains("<") ? raw.replacingOccurrences(of: #"(?i)<br\s*/?>"#, with: "\u{2028}", options: .regularExpression) : raw
        let format = MarkdownFormat(style:style, pointSize:style.tableSize, header:header, table:true, files:files)
        guard let parsed = MarkdownFormat.parse(text) else {
            return NSMutableAttributedString(string:text, attributes:format.basic)
        }
        return format.render(parsed)
    }

    func document(files: MarkdownFiles? = nil) -> NSAttributedString {
        let output = NSMutableAttributedString()
        let grid = NSTextTable()
        grid.numberOfColumns = widths.count
        grid.layoutAlgorithm = .fixedLayoutAlgorithm
        grid.collapsesBorders = true
        grid.setContentWidth(100, type: .percentageValueType)
        let total = widths.reduce(0, +)
        let newline = NSAttributedString(string:"\n", attributes:[
            .font: MarkdownFormat(style:style, pointSize:style.tableSize, table:true).font()
        ])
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
                let value = cellText(cells.indices.contains(col) ? cells[col] : "", header: r == 0, files:files)
                value.append(newline)
                value.addAttribute(.paragraphStyle, value: paragraph, range: NSRange(location: 0, length: value.length))
                output.append(value)
            }
        }
        return output
    }
}
