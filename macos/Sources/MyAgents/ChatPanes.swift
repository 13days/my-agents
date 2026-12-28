import SwiftUI

struct ConversationTabs: View {
    let store: Workspace
    @Environment(\.chatStyle) private var style

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView(.horizontal) {
                HStack(spacing:4) {
                    ForEach(store.tabs,id:\.self) { id in
                        if let row = store.rows.first(where: { $0.id == id }) {
                            let selected = store.selected.row.id == id
                            HStack(spacing:3) {
                                Button { store.select(row) } label: {
                                    HStack(spacing:6) {
                                        Image(systemName:store.engine(row.engine).symbol).foregroundStyle(style.engineColor(row.engine))
                                        Text(row.title).lineLimit(1).frame(maxWidth:156,alignment:.leading)
                                            .foregroundStyle(selected ? style.ink : style.muted)
                                        if row.running { RunningRing() }
                                    }.contentShape(Rectangle())
                                }.buttonStyle(.plain).help(row.title)
                                Button { store.closeTab(id) } label: { Image(systemName:"xmark").font(.system(size:10)) }
                                    .buttonStyle(QuietButton(compact:true)).help("关闭标签，保留会话和任务")
                            }
                            .padding(.leading,9).padding(.trailing,2).frame(height:27)
                            .background(selected ? style.chip : .clear,in:RoundedRectangle(cornerRadius:8))
                            .id(id)
                        }
                    }
                    Button { store.compose() } label: { Image(systemName:"plus") }
                        .buttonStyle(QuietButton()).help("新建对话")
                }.padding(.horizontal,10)
            }
            .scrollIndicators(.hidden)
            .onChange(of:store.selected.row.id,initial:true) { _, id in proxy.scrollTo(id) }
        }
        .font(.system(size:12)).frame(height:36).background(style.header)
    }
}

struct SideHeader: View {
    let store: Workspace
    let chat: ThreadState
    @Environment(\.chatStyle) private var style

    var body: some View {
        HStack(spacing:8) {
            ForkGlyph().foregroundStyle(style.accent)
            Text("旁支").fontWeight(.medium)
            Text(chat.row.title).lineLimit(1).foregroundStyle(style.muted)
            Spacer(minLength:0)
            Button { chat.findSignal.toggle() } label: { Image(systemName:"magnifyingglass") }
                .help("查找这条旁支的提问")
            SideButtons(store:store)
        }.font(.system(size:13)).buttonStyle(QuietButton())
            .padding(.horizontal,12).frame(height:48).background(style.header)
            .overlay(alignment:.bottom) { style.line.frame(height:1) }
    }
}

struct PaneSwitch: View {
    let store: Workspace
    @Environment(\.chatStyle) private var style
    var body: some View {
        HStack {
            if let side = store.side {
                Button("主对话") { store.focus(store.selected) }
                    .background(!store.sideFocused ? style.selected : .clear,in: RoundedRectangle(cornerRadius:6))
                Button("旁支") { store.focus(side) }
                    .background(store.sideFocused ? style.selected : .clear,in: RoundedRectangle(cornerRadius:6))
                Spacer()
                SideButtons(store:store)
            }
        }.buttonStyle(QuietButton()).padding(.horizontal,12).frame(height:34).background(style.header)
    }
}

private struct SideButtons: View {
    let store: Workspace
    var body: some View {
        Button { store.promoteSide() } label: { Image(systemName:"arrow.up.left.and.arrow.down.right") }
            .help("在主标签打开旁支")
        Button { store.closeSide() } label: { Image(systemName:"xmark") }
            .help("关闭旁支窗格，保留会话和任务")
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
