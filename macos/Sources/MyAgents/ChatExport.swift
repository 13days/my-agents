import AppKit
import UniformTypeIdentifiers

extension Panel {
    // Only visible user messages and final responses. Never export raw tool
    // results, reasoning, hidden metadata, account routing or image bytes.
    func exportText(session:String,engine:String,title:String) async throws -> String {
        var pages = [String](), before:Int?, revision:String?
        repeat {
            try Task.checkCancellation()
            var query = ["source":"transcript","view":"chat","limit":"36"]
            if let before { query["before"] = String(before) }
            guard let page = try await chatPage(session:session,query:query),
                  !page.revision.isEmpty, revision == nil || page.revision == revision,
                  !page.messages.isEmpty, before == nil || page.start + page.messages.count == before else {
                throw PanelError(message:"记录尚未同步或正在变化，请稍后重新导出")
            }
            revision = page.revision
            let entries = page.messages.compactMap { message -> String? in
                if message.user {
                    let count = max(message.attachmentCount,message.images.count)
                    let note = count == 0 ? "" : "（\(count) 张图片未导出）\n\n"
                    return "## 提问\n\n" + note + message.displayText
                }
                if message.interrupted { return "## 回复\n\n（已中断）" }
                let reply = message.presentation(engine:engine, live:false).answer.trimmed
                return reply.isEmpty ? nil : "## 回复\n\n"+reply
            }
            pages.append(entries.joined(separator:"\n\n"))
            before = page.start
        } while before != 0
        let heading = title.split(whereSeparator:\.isNewline).joined(separator:" ")
        return "# "+heading+"\n\n"+pages.reversed().joined(separator:"\n\n")+"\n"
    }
}

extension Workspace {
    func exportMarkdown(_ chat:ThreadState) {
        guard !chat.isNew, !chat.active, !chat.exporting else { return }
        let row = chat.row
        let save = NSSavePanel()
        save.nameFieldStringValue = "会话记录.md"
        save.allowedContentTypes = [UTType(filenameExtension:"md") ?? .plainText]
        save.message = "导出完整对话中的提问和最终回复。图片、工具详情和运行过程不包含在内。"
        guard save.runModal() == .OK, let url = save.url, chat.row.id == row.id, !chat.active else { return }
        chat.exporting = true
        Task {
            defer { chat.exporting = false }
            do {
                let text = try await panel.exportText(session:row.id,engine:row.engine,title:row.title)
                guard !chat.active, chat.row.id == row.id, chat.row.machine == row.machine else {
                    throw PanelError(message:"会话状态已变化，未导出")
                }
                try await Task.detached(priority:.utility) {
                    try text.write(to:url,atomically:true,encoding:.utf8)
                }.value
                NSWorkspace.shared.activateFileViewerSelecting([url])
            } catch { chat.error = "导出失败 · " + error.localizedDescription }
        }
    }
}
