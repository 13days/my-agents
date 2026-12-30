import SwiftUI

struct SessionSwitcher: View {
    let store: Workspace
    @Environment(\.dismiss) private var dismiss
    @Environment(\.chatStyle) private var style
    @State private var query = ""
    @State private var cursor = 0
    @FocusState private var editing:Bool

    private func choose(_ row:SessionRow, beside:Bool = false) {
        dismiss()
        store.select(row,beside:beside)
    }

    var body: some View {
        let results = store.quickMatches(query)
        VStack(spacing:0) {
            HStack(spacing:10) {
                Image(systemName:"magnifyingglass").foregroundStyle(.secondary)
                TextField("快速打开会话，搜索标题、路径、分支或引擎",text:$query)
                    .textFieldStyle(.plain).font(.system(size:15)).focused($editing)
                    .onSubmit { if results.indices.contains(cursor) { choose(results[cursor]) } }
                    .onChange(of:query) { cursor = 0 }
                Button("取消") { dismiss() }.keyboardShortcut(.cancelAction)
            }.padding(16)
            Divider()
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing:2) {
                        ForEach(Array(results.enumerated()),id:\.element.id) { index,row in
                            HStack(spacing:6) {
                                Button { choose(row) } label: {
                                    HStack(spacing:12) {
                                        Image(systemName:store.engine(row.engine).symbol).foregroundStyle(style.engineColor(row.engine)).frame(width:18)
                                        VStack(alignment:.leading,spacing:4) {
                                            Text(verbatim:row.title).fontWeight(.medium).lineLimit(1)
                                            Text(verbatim:[row.folder,row.branch].filter{!$0.isEmpty}.joined(separator:"  ·  "))
                                                .font(.caption).foregroundStyle(.secondary).lineLimit(1)
                                        }
                                        Spacer()
                                        if row.running {
                                            SessionRunningIndicator(backgroundOnly:store.isBackgroundOnly(row),
                                                                    unread:store.unread.contains(row.id))
                                        }
                                    }.contentShape(Rectangle())
                                }.buttonStyle(.plain)
                                if store.selected.row.id != row.id {
                                    Button { choose(row,beside:true) } label: { Image(systemName:"rectangle.split.2x1") }
                                        .buttonStyle(QuietButton()).help("在右侧打开").accessibilityLabel("在右侧打开")
                                }
                            }.padding(.horizontal,12).frame(height:50)
                                .background(cursor == index ? style.selected : .clear, in:RoundedRectangle(cornerRadius:8))
                                .id(index)
                        }
                    }.padding(8)
                }.overlay { if results.isEmpty { Text("没有匹配的会话").foregroundStyle(.secondary) } }
                .onChange(of:cursor) { _,i in proxy.scrollTo(i) }
                .onChange(of:query) { proxy.scrollTo(0) }
            }
            Divider()
            HStack {
                Text(query.isEmpty ? "最近访问" : "匹配 \(results.count) 条")
                Spacer()
                Text("↑ ↓ 选择    ↩ 打开    Esc 关闭")
            }.font(.caption).foregroundStyle(.secondary).padding(.horizontal,16).frame(height:34)
        }
        .frame(width:560,height:435)
        .onAppear { editing = true }
        .onKeyPress(.upArrow) { cursor = max(0,cursor-1); return .handled }
        .onKeyPress(.downArrow) { cursor = min(max(0,results.count-1),cursor+1); return .handled }
    }
}
