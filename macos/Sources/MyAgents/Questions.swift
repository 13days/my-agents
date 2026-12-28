import Foundation

/// The index is a position in the full transcript, including intervening
/// assistant rows. Text isn't an identifier: repeated follow-ups are common.
struct Question: Identifiable, Equatable {
    let id: Int
    let text: String
    let sent: Date?

    init(index: Int, text: String, sent: Date?) {
        id = index
        self.text = text.split(whereSeparator: \.isWhitespace).joined(separator: " ").or("图片消息")
        self.sent = sent
    }

    @MainActor static func loaded(in chat: ThreadState) -> [Question] {
        chat.history.enumerated().compactMap { i, message in
            guard message.user else { return nil }
            return Question(index: chat.before + i, text: message.text, sent: message.timestamp)
        }
    }

    func matches(_ item: ChatMessage) -> Bool {
        guard item.user else { return false }
        if let sent, let date = item.timestamp { return abs(date.timeIntervalSince(sent)) < 0.001 }
        return text == Self(index: id, text: item.text, sent: nil).text
    }

    static func ticks(count: Int, height: CGFloat, active: Int) -> [Int] {
        let n = min(20, max(3, Int(height * 0.7 / 11)))
        guard count > n else { return Array(0..<max(0,count)) }
        var ticks = (0..<n).map { Int((Double($0) * Double(count - 1) / Double(n - 1)).rounded()) }
        if active > 0, active < count - 1, !ticks.contains(active),
           let nearest = (1..<(n-1)).min(by: { abs(ticks[$0] - active) < abs(ticks[$1] - active) }) {
            ticks[nearest] = active
        }
        return ticks
    }
}

extension Panel {
    func questions(session: String) async throws -> [Question] {
        var before: Int?
        var entries: [Question] = []
        repeat {
            try Task.checkCancellation()
            var query = ["source":"transcript", "view":"inputs", "limit":"160"]
            if let before { query["before"] = String(before) }
            let page = try await json("sessions/\(session)/messages", query)
            let start = page.integer("historyBefore")
            guard start >= 0, start < (before ?? Int.max), page.fields["inputs"] != nil else {
                throw PanelError(message: "提问索引不完整，请重新加载")
            }
            for entry in page.list("inputs").reversed() {
                guard let position = entry.fields["index"] as? Int, position >= start,
                      position < (before ?? Int.max), position < (entries.last?.id ?? Int.max) else {
                    throw PanelError(message: "会话位置已变化，请刷新")
                }
                entries.append(Question(index: position, text: entry.string("text"),
                                        sent: ChatMessage.date(entry.string("timestamp"))))
            }
            before = start
        } while before != 0
        return entries.reversed()
    }

    /// Fetch a bounded window near an older prompt. Don't replace the active
    /// stream, or fetch every tool result between the prompt and the latest row.
    func transcriptWindow(session: String, before: Int, limit: Int, target: Question? = nil) async throws
        -> (offset: Int, messages: [ChatMessage]) {
        let data = try await json("sessions/\(session)/messages", [
            "source":"transcript", "view":"chat", "before":String(before), "limit":String(limit)])
        let offset = data.integer("historyBefore")
        let messages = data.list("messages").enumerated().map { ChatMessage($0.element, index: offset + $0.offset) }
        guard data.string("id") == session, !data.flag("checkpoint"), !messages.isEmpty,
              offset >= 0, offset + messages.count <= before else {
            throw PanelError(message: "暂时无法读取这部分历史")
        }
        if let target {
            let index = target.id - offset
            guard messages.indices.contains(index), target.matches(messages[index]) else {
                throw PanelError(message: "原消息位置已变化，请刷新后再定位")
            }
        }
        return (offset, messages)
    }
}
