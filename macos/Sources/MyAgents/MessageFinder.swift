import SwiftUI

struct MessageFinder: View {
    let panel: Panel
    let chat: ThreadState
    let choose: (Question) -> Void
    @Environment(\.dismiss) private var dismiss
    @FocusState private var focused: Bool
    @State private var query = ""
    @State private var scope = MessageScope.all
    @State private var matches: [Question] = []
    @State private var busy = false
    @State private var failure = ""

    private func show(_ item:Question) {
        dismiss()
        choose(item)
    }

    var body: some View {
        VStack(spacing:0) {
            HStack(spacing:10) {
                Image(systemName:"magnifyingglass")
                TextField("搜索本次对话中的正文",text:$query)
                    .focused($focused).textFieldStyle(.plain).font(.system(size:15))
                    .onSubmit { if let first = matches.first { show(first) } }
                Picker("范围",selection:$scope) {
                    ForEach(MessageScope.allCases,id:\.self) { Text($0.rawValue).tag($0) }
                }.pickerStyle(.segmented).labelsHidden().fixedSize()
                Button("关闭") { dismiss() }.keyboardShortcut(.cancelAction)
            }.padding(16)
            Divider()
            ScrollView {
                LazyVStack(spacing:2) {
                    ForEach(matches) { hit in
                        Button { show(hit) } label: {
                            VStack(alignment:.leading,spacing:5) {
                                HStack {
                                    Text(hit.user ? "提问" : "回复").foregroundStyle(Color.accentColor)
                                    if let date = hit.sent { Text(date,format:.dateTime.month().day().hour().minute()) }
                                    Spacer()
                                    Text("#\(hit.id+1)").monospacedDigit()
                                }.font(.caption).foregroundStyle(.secondary)
                                Text(verbatim:hit.text).lineLimit(3).multilineTextAlignment(.leading)
                            }.padding(10).contentShape(Rectangle())
                        }.buttonStyle(.plain)
                        Divider()
                    }
                }.padding(.horizontal,10)
            }.overlay {
                if matches.isEmpty && !busy {
                    Text(query.trimmed.isEmpty ? "多个关键词用空格分隔" : "没有匹配的消息").foregroundStyle(.secondary)
                }
            }
            Divider()
            HStack {
                if busy { ProgressView().controlSize(.small) }
                Text(failure.isEmpty ? "找到 \(matches.count) 条" : failure)
                Spacer()
                Text("点击结果定位原文")
            }.font(.callout).foregroundStyle(.secondary).padding(12)
        }
        .frame(width:600,height:430)
        .onAppear { focused = true }
        .task(id:[query,scope.rawValue,chat.row.id]) {
            failure = ""; matches.removeAll()
            let terms = query.split(whereSeparator:\.isWhitespace).map(String.init)
            busy = !terms.isEmpty
            guard busy else { return }
            defer { if !Task.isCancelled { busy = false } }
            do {
                try await Task.sleep(for:.milliseconds(240))
                try await panel.findMessages(session:chat.row.id,recent:chat.history,before:chat.before,terms:terms,scope:scope) {
                    if !Task.isCancelled { matches.append(contentsOf:$0) }
                }
            } catch {
                if !Task.isCancelled { failure = error.localizedDescription }
            }
        }
    }
}
