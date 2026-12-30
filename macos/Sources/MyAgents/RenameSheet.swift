import SwiftUI

struct RenameSheet: View {
    let store: Workspace
    let row: SessionRow
    @State private var name: String
    @State private var submitted = false
    @FocusState private var focused: Bool
    @Environment(\.dismiss) private var dismiss

    init(store:Workspace, row:SessionRow) {
        self.store = store
        self.row = row
        _name = State(initialValue:row.title)
    }

    private var title: String { name.trimmingCharacters(in:.whitespacesAndNewlines) }
    private var valid: Bool { (1...80).contains(title.utf16.count) }

    private func save() {
        guard valid, !submitted else { return }
        submitted = true
        let value = title
        dismiss()
        if value != row.title {
            Task { await store.update(row,action:"rename",value:value) }
        }
    }

    var body: some View {
        VStack(alignment:.leading, spacing:14) {
            Text("重命名会话").font(.headline)
            TextField("会话标题",text:$name)
                .textFieldStyle(.roundedBorder)
                .focused($focused)
                .onSubmit(save)
            HStack {
                Text("\(title.utf16.count) / 80").monospacedDigit().font(.callout)
                    .foregroundStyle(valid ? Color.secondary : .red)
                Spacer()
                Button("取消",role:.cancel) { dismiss() }.keyboardShortcut(.cancelAction)
                Button("保存",action:save).keyboardShortcut(.defaultAction).disabled(!valid || submitted)
            }
        }
        .padding(22).frame(width:410)
        .onAppear { focused = true }
    }
}

/// Only the text is a rename target. Don't delay sidebar selection while
/// waiting for a possible second click, or zoom the window on a title click.
struct ConversationTitleTarget: NSViewRepresentable {
    let select: () -> Void
    let rename: () -> Void
    let hint: String

    final class Target: NSView {
        var owner: ConversationTitleTarget?
        override func hitTest(_ point:NSPoint) -> NSView? {
            if let event = NSApp.currentEvent, event.type == .rightMouseDown ||
                (event.type == .leftMouseDown && event.modifierFlags.contains(.control)) { return nil }
            return super.hitTest(point)
        }
        override func mouseDown(with event:NSEvent) {
            if event.clickCount == 2 { owner?.rename() }
            else if event.clickCount == 1 { owner?.select() }
        }
    }

    func makeNSView(context:Context) -> Target { Target() }
    func updateNSView(_ view:Target, context:Context) {
        view.owner = self
        view.toolTip = hint
    }
}

extension View {
    @ViewBuilder func conversationTitle(_ row:SessionRow, store:Workspace) -> some View {
        if !row.id.isEmpty {
            self.overlay {
                ConversationTitleTarget(select:{ store.select(row) }, rename:{ store.rename(row) },
                    hint:row.title + "\n" + store.shortcuts.hint("双击重命名",.rename))
            }.accessibilityAction(named:"重命名") { store.rename(row) }
        } else {
            self
        }
    }
}
