import SwiftUI

struct SideHeader: View {
    let store: Workspace
    let chat: ThreadState
    @Environment(\.chatStyle) private var style

    var body: some View {
        HStack(spacing:8) {
            if store.origins[chat.row.id] != nil {
                ForkGlyph().foregroundStyle(style.accent)
                Text("旁支").fontWeight(.medium)
            } else {
                Image(systemName:store.engine(chat.row.engine).symbol).foregroundStyle(style.engineColor(chat.row.engine))
            }
            Text(chat.row.title).lineLimit(1).foregroundStyle(style.muted)
                .conversationTitle(chat.row,store:store)
            Spacer(minLength:0)
            Button { chat.findSignal.toggle() } label: { Image(systemName:"magnifyingglass") }
                .help(store.shortcuts.hint("查找当前对话中的提问",.questions))
            SideButtons(store:store)
        }.font(.system(size:13)).buttonStyle(QuietButton())
            .padding(.horizontal,12).frame(height:48).background(style.header)
            .overlay(alignment:.bottom) { style.line.frame(height:1) }
    }
}

struct SideButtons: View {
    let store: Workspace
    var body: some View {
        Button { store.promoteSide() } label: { Image(systemName:"arrow.up.left.and.arrow.down.right") }
            .help("移到主窗格")
        Button { store.closeSide() } label: { Image(systemName:"xmark") }
            .help("关闭右侧窗格，保留会话和任务")
    }
}

struct ForkDivider: View {
    let store: Workspace
    let origin: ForkOrigin
    @Environment(\.chatStyle) private var style
    var body: some View {
        let source = store.rows.first { $0.id == origin.sourceID }
        HStack(spacing:12) {
            style.line.frame(minWidth:24,maxWidth:.infinity).frame(height:1)
            Button { if let source { store.select(source) } } label: {
                HStack(spacing:6) {
                    ForkGlyph()
                    Text("分叉自").fixedSize()
                    Text(source?.title ?? "原会话").fontWeight(.semibold).lineLimit(1)
                    if source != nil { Image(systemName:"chevron.right").font(.caption2) }
                }.font(.system(size:12)).padding(.horizontal,10).padding(.vertical,5)
                    .background(style.bubble,in:Capsule()).overlay(Capsule().strokeBorder(style.outline))
            }.buttonStyle(.plain).disabled(source == nil).help("打开原对话")
            style.line.frame(minWidth:24,maxWidth:.infinity).frame(height:1)
        }.foregroundStyle(style.muted).padding(.vertical,8)
    }
}
