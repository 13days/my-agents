import Foundation
import CryptoKit

/// Keep the target separate from editable text. Only the outgoing prompt carries
/// the excerpt, in the same plain-text format as Orca's native chat.
struct ReplyQuote: Equatable {
    let itemID: String
    let agent: String?
    let excerpt: String
    private static let own = "> Replying to my earlier message:"
    private static let prefix = "> Replying to the earlier message from "

    init(itemID: String, agent: String?, text: String) {
        self.itemID = itemID
        self.agent = agent
        let original = Self.parse(text)?.body ?? text
        var fence: String?
        let words = original.replacingOccurrences(of: "\r\n", with: "\n")
            .components(separatedBy: "\n").compactMap { line -> String? in
                let start = line.trimmed
                if let delimiter = fence {
                    if start.hasPrefix(delimiter) { fence = nil; return nil }
                    return line
                }
                if start.hasPrefix("~~~") || start.hasPrefix("```") {
                    fence = String(start.prefix(while: { $0 == start.first }))
                    return nil
                }
                return line.replacingOccurrences(of: #"^ {0,3}(#{1,6}\s+|>\s?|[-*+]\s+)"#, with:"", options:.regularExpression)
            }.joined(separator: "\n").trimmed.or(original.trimmed)
        excerpt = words.count > 500 ? String(words.prefix(499)).trimmed + "…" : words
    }

    private init(agent: String?, excerpt: String) {
        self.itemID = ""
        self.agent = agent
        self.excerpt = excerpt
    }

    var label: String { agent ?? "你" }
    var summary: String { excerpt.split(whereSeparator: \.isNewline).first.map(String.init) ?? "" }

    func wrap(_ text: String) -> String {
        let head = agent.map { Self.prefix + $0 + ":" } ?? Self.own
        let lines = excerpt.components(separatedBy: "\n").map { $0.trimmed.isEmpty ? ">" : "> " + $0 }
        return ([head] + lines).joined(separator: "\n") + (text.isEmpty ? "" : "\n\n" + text)
    }

    static func parse(_ text: String) -> (quote: ReplyQuote, body: String)? {
        guard text.hasPrefix("> Replying to ") else { return nil }
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: "\n")
        let head = lines[0]
        let author: String?
        if head == own { author = nil }
        else if head.hasPrefix(prefix), head.hasSuffix(":"), head.count > prefix.count + 1 {
            author = String(head.dropFirst(prefix.count).dropLast())
        } else { return nil }
        let quoted = lines.dropFirst().prefix(while: { $0.hasPrefix(">") })
        guard !quoted.isEmpty else { return nil }
        let excerpt = quoted.map { String($0.dropFirst($0.hasPrefix("> ") ? 2 : 1)) }.joined(separator:"\n")
        let rest = lines.dropFirst(quoted.count + 1)
        let body = rest.dropFirst(rest.first == "" ? 1 : 0).joined(separator:"\n")
        return (ReplyQuote(agent: author, excerpt: excerpt), body)
    }
}

enum ForkCommand: Equatable {
    case fork
    case side(String)
    static func parse(_ draft: String) -> Self? {
        let parts = draft.split(maxSplits: 1, whereSeparator: \.isWhitespace)
        switch parts.first {
        case "/fork" where parts.count == 1: return .fork
        case "/btw", "/side": return .side(parts.count == 2 ? String(parts[1]).trimmed : "")
        default: return nil
        }
    }
}

struct ForkPoint {
    let index: Int
    let timestamp: String
    let text: String

    // The service checks the original, merged transcript. Neither the visible
    // final answer nor a position relative to the loaded page identifies it.
    var digest: String { SHA256.hash(data: Data(text.utf8)).map { String(format:"%02x", $0) }.joined() }
    var payload: [String:Any] { ["index":index, "timestamp":timestamp, "digest":digest] }
}

struct SideDraft {
    let id = UUID()
    var pictures: [Picture] = []
    let point: ForkPoint
    let preview: String
    var text = ""
}

struct ForkOrigin {
    let sourceID: String
    let through: Int
}

extension ThreadState {
    var supportsFork: Bool { !isNew && ["claude","codex"].contains(row.engine) }

    func forkPoint(_ item: ChatMessage) -> ForkPoint? {
        guard supportsFork, let index = item.assistantIndex, index >= 0, !item.interrupted,
              !item.rawTimestamp.isEmpty, !item.text.trimmed.isEmpty,
              !(active && history.last?.id == item.id) else { return nil }
        return ForkPoint(index:index, timestamp:item.rawTimestamp, text:item.text)
    }

    var latestFork: ForkPoint? {
        for item in history.reversed() {
            if let point = forkPoint(item) { return point }
        }
        return nil
    }

    var prompt: String {
        let text = draft.trimmed
        return carriesReply ? reply?.wrap(text) ?? text : text
    }
    var carriesReply: Bool { !draft.trimmed.hasPrefix("/") || !pictures.isEmpty }
}

extension Panel {
    func fork(from source: SessionRow, at point: ForkPoint, title: String) async throws -> SessionRow {
        func valid(_ id: String) -> Bool { id.range(of: #"^[A-Za-z0-9_-]{8,100}$"#, options: .regularExpression) != nil }
        guard valid(source.id), ["claude","codex"].contains(source.engine) else {
            throw PanelError(message:"当前会话不支持原生分叉")
        }
        let result = try await json("sessions/\(source.id)/fork", method:"POST", body:[
            "forkAt":point.payload, "title":String(title.prefix(80))
        ])
        let id = result.string("sessionId")
        guard valid(id), id != source.id, result.string("sourceId") == source.id,
              result.flag("native"), result.flag("forked"), result.fields["started"] as? Bool == false,
              result.string("engine") == source.engine, !result.string("machineId").isEmpty else {
            throw PanelError(message:"未确认原生分叉，请在会话列表中核对")
        }
        return SessionRow(Record(["key":id, "engine":source.engine, "machineId":result.string("machineId"),
                                  "cwd":result.string("cwd").or(source.cwd), "name":result.string("title").or(title),
                                  "last":Date().timeIntervalSince1970 * 1000]))
    }
}
