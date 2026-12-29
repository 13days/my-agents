import Foundation

@main struct LiveInputChecks {
    @MainActor static func wait(_ predicate: () -> Bool) async throws {
        for _ in 0..<800 {
            if predicate() { return }
            try await Task.sleep(for:.milliseconds(25))
        }
        throw PanelError(message:"Timed out")
    }
    @MainActor static func main() async throws {
        guard CommandLine.arguments.count == 4, let port = Int(CommandLine.arguments[1]) else { throw PanelError(message:"Missing test arguments") }
        let work = CommandLine.arguments[2], mode = CommandLine.arguments[3]
        let engine = mode == "insert" ? "claude" : "codex"
        let panel = Panel(endpoint:Endpoint(port:port))
        let ws = Workspace(panel:panel)
        let chat = ws.selected
        chat.row.cwd = work
        chat.row.engine = engine
        chat.draft = "test-primary"
        ws.ready = true; ws.connected = true
        ws.submit(chat)
        try await wait { chat.stop != nil || !chat.sending }
        guard chat.stop != nil, chat.sending else { throw PanelError(message:"Could not start") }
        try await panel.json("wait-model")
        let original = chat.messageID
        chat.draft = "test-followup"
        guard ws.canSubmit(chat) else { throw PanelError(message:"Blocked") }
        ws.submit(chat,steer:mode == "steer")
        try await wait { !chat.submittingFollowup }
        if mode == "promote" {
            guard let item=chat.followups.first,let target=chat.stop else { throw PanelError(message:"Missing queue") }
            await ws.prioritize(item.id,in:chat,target:target)
        }
        try await panel.json("release-model")
        try await wait { !chat.sending }
        try await wait { !ws.loading && !chat.loading }
        let humans = chat.history.filter(\.user).map(\.text)
        print(mode,"messages",humans.count,"current changed",chat.messageID != original,"finished",chat.finished,"error",!chat.error.isEmpty,"queued",chat.followups.count,"last reply",chat.history.last?.text == "answer-followup")
        guard humans == ["test-primary","test-followup"], chat.finished, chat.followups.isEmpty, chat.error.isEmpty,
              chat.messageID != original, chat.history.last?.text == "answer-followup" else {
            throw PanelError(message:"Missing or duplicate live follow-up")
        }
    }
}
