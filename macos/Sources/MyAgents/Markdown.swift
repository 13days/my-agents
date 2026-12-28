import AppKit

// Identify blocks before applying inline formatting. The original message is
// kept intact for copying and for the next partial response.
enum MarkdownBlock: Equatable {
    struct ListItem: Equatable {
        let marker: String
        let body: String
        let indent: Int

        static func read(_ source: String) -> Self? {
            let line = source.drop(while: { $0 == " " || $0 == "\t" })
            guard let first = line.first, "-*+0123456789".contains(first) else { return nil }
            let token = line.prefix(while: { !$0.isWhitespace })
            let ordered = token.count > 1 && (token.last == "." || token.last == ")") && token.dropLast().allSatisfy(\.isNumber)
            guard token.count < line.count, ordered || ["-", "*", "+"].contains(token) else { return nil }
            return Self(marker: ordered ? String(token) : "•", body: String(line.dropFirst(token.count)).trimmed,
                        indent:min(6,source.distance(from: source.startIndex,to: line.startIndex)/2))
        }
    }
    case list([ListItem])
    case text(String)
    case heading(Int, String)
    case quote(String)
    case rule
    case code(String, String)
    case table(MarkdownTable)

    static func parse(_ text: String) -> [Self] {
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        var blocks: [Self] = []
        var i = 0, start = 0
        func flush() {
            if start < i {
                let body = lines[start..<i].joined(separator: "\n").trimmed
                if !body.isEmpty { blocks.append(.text(body)) }
            }
        }
        while i < lines.count {
            let line = lines[i].drop(while: { $0 == " " || $0 == "\t" })
            let depth = line.prefix(while: { $0 == "#" }).count
            if line.isEmpty {
                flush()
                i += 1
                start = i
            } else if (1...6).contains(depth), line.dropFirst(depth).first == " " {
                flush()
                blocks.append(.heading(depth, String(line.dropFirst(depth)).trimmed))
                i += 1
                start = i
            } else if line.hasPrefix("> ") || line == ">" {
                flush()
                var quoted: [String] = []
                while i < lines.count {
                    let part = lines[i].trimmed
                    guard part.hasPrefix("> ") || part == ">" else { break }
                    quoted.append(String(part.dropFirst(2)))
                    i += 1
                }
                blocks.append(.quote(quoted.joined(separator: "\n")))
                start = i
            } else if let first = ListItem.read(lines[i]) {
                flush()
                var list = [first]
                i += 1
                while i < lines.count, let next = ListItem.read(lines[i]) {
                    list.append(next)
                    i += 1
                }
                blocks.append(.list(list))
                start = i
            } else if start == i && ["---","***","___"].contains(line) {
                blocks.append(.rule)
                i += 1
                start = i
            } else if line.hasPrefix("```") || line.hasPrefix("~~~") {
                flush()
                let fence = line.prefix(while: { $0 == line.first })
                let language = String(line.dropFirst(fence.count)).trimmed
                i += 1
                let first = i
                while i < lines.count {
                    let candidate = lines[i].trimmed
                    if candidate.hasPrefix(fence) && candidate.allSatisfy({ $0 == fence.first }) { break }
                    i += 1
                }
                blocks.append(.code(language, lines[first..<i].joined(separator: "\n")))
                if i < lines.count { i += 1 }
                start = i
            } else if i + 1 < lines.count, line.contains("|"), lines[i+1].contains("-"),
                      var table = MarkdownTable(header: lines[i], separator: lines[i+1]) {
                flush()
                i += 2
                while i < lines.count, table.append(lines[i]) { i += 1 }
                blocks.append(.table(table))
                start = i
            } else {
                i += 1
            }
        }
        flush()
        return blocks
    }
}

struct MarkdownTable: Equatable {
    enum Column: Equatable { case left, center, right }
    let header: [String]
    let alignments: [Column]
    private(set) var rows: [[String]] = []

    init?(header: String, separator: String) {
        guard let rules = Self.cells(separator), let labels = Self.cells(header),
              labels.count == rules.count, !labels.isEmpty else { return nil }
        var alignment: [Column] = []
        for rule in rules {
            var dashes = rule[...]
            if dashes.first == ":" { dashes.removeFirst() }
            if dashes.last == ":" { dashes.removeLast() }
            guard !dashes.isEmpty, dashes.allSatisfy({ $0 == "-" }) else { return nil }
            alignment.append(rule.last == ":" ? (rule.first == ":" ? .center : .right) : .left)
        }
        self.header = labels
        self.alignments = alignment
    }

    mutating func append(_ line: String) -> Bool {
        guard let row = Self.cells(line), !row.isEmpty, row.count <= header.count else { return false }
        rows.append(row)
        return true
    }

    // Outer pipes are optional. Only unescaped pipes outside code spans
    // delimit cells. Keep the inner Markdown for the native inline renderer.
    private static func cells(_ line: String) -> [String]? {
        guard line.contains("|") else { return nil }
        let text = line.trimmed
        var result: [String] = []
        var cell = ""
        var rest = text[...]
        var ticks = 0
        while let c = rest.popFirst() {
            if c == "\\", let next = rest.first, next == "|" || next == "\\" || next == "`" {
                if next != "|" { cell.append(c) }
                cell.append(next)
                rest.removeFirst()
            } else if c == "`" {
                let more = rest.prefix(while: { $0 == "`" })
                let size = more.count + 1
                if ticks == 0 { ticks = size }
                else if size == ticks { ticks = 0 }
                cell.append(c)
                cell.append(contentsOf: more)
                rest = rest.dropFirst(more.count)
            } else if c == "|" && ticks == 0 {
                result.append(cell.trimmed)
                cell = ""
            } else {
                cell.append(c)
            }
        }
        guard !result.isEmpty else { return nil }
        if text.first == "|" { result.removeFirst() }
        if !cell.isEmpty { result.append(cell.trimmed) }
        return result
    }

    // Short labels retain their natural width. Long prose receives the extra
    // room and wraps. If even the minimums don't fit, scroll only this table.
    func widths(available: CGFloat, pointSize: CGFloat = 13, monospaced: Bool = true) -> [CGFloat] {
        let font = monospaced ? NSFont.monospacedSystemFont(ofSize: pointSize, weight: .regular) : NSFont.systemFont(ofSize: pointSize)
        func measure(_ value: String) -> CGFloat {
            let sample = String(value.prefix(100)) as NSString
            return min(520, ceil(sample.size(withAttributes: [.font:font]).width) + 30)
        }
        var ideal = header.map(measure)
        for row in rows {
            for i in row.indices where ideal[i] < 520 { ideal[i] = max(ideal[i], measure(row[i])) }
        }
        let minimum = ideal.map { min(168, max(92, $0)) }
        let extra = max(0, available - minimum.reduce(0, +))
        let weights = ideal.map { max(1, $0 - 120) }
        let total = weights.reduce(0, +)
        return minimum.indices.map { minimum[$0] + extra * weights[$0] / total }
    }
}
