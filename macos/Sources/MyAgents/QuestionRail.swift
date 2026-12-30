import SwiftUI

struct QuestionRail: View {
    @Environment(\.chatStyle) private var style
    let questions: [Question]
    let active: Int
    let available: CGSize
    let searchSignal: Bool
    let searchHint: String
    let select: (Question) -> Void

    @State private var preview: Int?
    @State private var hoveringTicks = true
    @State private var searching = false
    @State private var query = ""
    @State private var dismissTask: Task<Void, Never>?
    @FocusState private var focused: Bool

    private var results: [Question] {
        let words = query.split(whereSeparator: \.isWhitespace)
        return questions.filter { item in words.allSatisfy { item.text.localizedCaseInsensitiveContains(String($0)) } }
    }

    var body: some View {
        let offset = questions.lastIndex { $0.id <= active } ?? 0
        let ticks = Question.ticks(count: questions.count, height: available.height - 50, active: offset)
        let highlight = preview ?? (questions.indices.contains(offset) ? questions[offset].id : nil)
        HStack(spacing: 0) {
            if searching || preview != nil {
                panel
                    .frame(width: min(396, max(180, available.width - 58)))
                    .background(style.lifted, in: RoundedRectangle(cornerRadius: 13))
                    .overlay(RoundedRectangle(cornerRadius: 13).strokeBorder(style.outline.opacity(0.8)))
                    .compositingGroup()
                    .shadow(color: .black.opacity(style.dark ? 0.32 : 0.13), radius: 16, y: 6)
                    .padding(.trailing, 7)
            }
            VStack(spacing: 5) {
                Button { startSearch() } label: {
                    Image(systemName: "magnifyingglass").font(.system(size: 12))
                        .frame(width: 26, height: 24).contentShape(Rectangle())
                }.buttonStyle(.plain).help(searchHint)
                    .accessibilityLabel("查找本次对话中的提问")
                Text("\(questions.count)").font(.system(size: 10.5)).monospacedDigit()
                VStack(spacing: 0) {
                    ForEach(ticks, id: \.self) { i in
                        let entry = questions[i]
                        let current = highlight == entry.id
                        Button { pick(entry) } label: {
                            Capsule()
                                .fill(current ? style.strong : style.muted.opacity(i % 5 == 0 ? 0.74 : 0.45))
                                .frame(width: current ? 19 : i % 5 == 0 ? 14 : 10, height: 2)
                                .frame(width: 32, height: 11).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("第 \(i + 1) 条提问，\(entry.text.prefix(60))")
                        .onHover { over in
                            if over && !searching { preview = entry.id }
                        }
                    }
                }
                Text("\((questions.firstIndex { $0.id == highlight } ?? offset) + 1)")
                    .font(.system(size: 10.5)).monospacedDigit()
            }.foregroundStyle(style.faint)
                .frame(width: 35)
                .contentShape(Rectangle())
                .onHover { over in
                    if over && preview == nil && !searching && questions.indices.contains(offset) { preview = questions[offset].id }
                }
        }
        .contentShape(Rectangle())
        .opacity(available.width >= 512 || searching ? 1 : 0)
        .allowsHitTesting(available.width >= 512 || searching)
        .onHover { over in
            dismissTask?.cancel()
            if !over && !searching {
                dismissTask = Task {
                    try? await Task.sleep(for: .milliseconds(180))
                    if !Task.isCancelled { preview = nil }
                }
            }
        }
        .onChange(of: searchSignal) { startSearch() }
        .onDisappear { dismissTask?.cancel() }
    }

    private var panel: some View {
        let items = results
        return VStack(spacing: 6) {
            if searching {
                HStack {
                    Image(systemName: "magnifyingglass").foregroundStyle(style.faint)
                    TextField("查找提问", text: $query).textFieldStyle(.plain).focused($focused)
                        .onExitCommand { close() }
                        .onSubmit {
                            if let hit = items.first(where: { $0.id == preview }) ?? items.first { pick(hit) }
                        }
                    Text("\(items.count)").monospacedDigit().foregroundStyle(style.faint)
                    Button { close() } label: { Image(systemName:"xmark.circle.fill") }.buttonStyle(.plain)
                }.padding(8).background(style.canvas, in: RoundedRectangle(cornerRadius: 8))
                .onMoveCommand { direction in
                    guard !items.isEmpty, direction == .up || direction == .down else { return }
                    let i = items.firstIndex(where: { $0.id == preview }) ?? 0
                    preview = items[min(items.count - 1, max(0, i + (direction == .up ? -1 : 1)))].id
                    hoveringTicks = true
                }
            }
            if items.isEmpty {
                Text("没有匹配的提问").foregroundStyle(style.muted).padding(16)
            } else {
                ScrollViewReader { list in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 1) {
                            ForEach(items) { entry in
                                let hot = entry.id == preview
                                Button { pick(entry) } label: {
                                    Text(verbatim: entry.text)
                                        .font(style.font(12.5, weight: hot ? .medium : .regular))
                                        .foregroundStyle(hot ? style.strong : style.muted)
                                        .lineLimit(hot ? 3 : 1)
                                        .multilineTextAlignment(.leading).lineSpacing(3)
                                        .frame(maxWidth: .infinity, minHeight: 19, alignment: .leading)
                                        .padding(.horizontal, 10).padding(.vertical, 6)
                                        .background(hot ? style.chip : .clear, in: RoundedRectangle(cornerRadius: 7))
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain).id(entry.id)
                                .onHover { over in if over { preview = entry.id } }
                            }
                        }
                    }
                    .frame(height: min(CGFloat(items.count) * 32 + 34, max(86, min(288, available.height - 86))))
                    .onAppear { if let preview { list.scrollTo(preview, anchor: .center) } }
                    .onChange(of: query) {
                        preview = results.first?.id
                        if let preview { list.scrollTo(preview, anchor: .top) }
                    }
                    .onChange(of: preview) {
                        if let preview, hoveringTicks { list.scrollTo(preview, anchor: .center) }
                    }
                }
            }
        }
        .padding(7)
        .onHover { over in hoveringTicks = !over }
    }

    private func startSearch() {
        dismissTask?.cancel()
        searching = true
        preview = preview ?? questions.last(where: { $0.id <= active })?.id ?? questions.first?.id
        focused = true
    }

    private func close() {
        dismissTask?.cancel()
        focused = false
        searching = false
        query = ""
        preview = nil
        hoveringTicks = true
    }

    private func pick(_ entry: Question) {
        close()
        select(entry)
    }
}
