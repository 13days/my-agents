import SwiftUI

private struct RowOffsets: PreferenceKey {
    static let defaultValue: [Int:CGFloat] = [:]
    static func reduce(value: inout [Int:CGFloat], nextValue: () -> [Int:CGFloat]) {
        value.merge(nextValue(), uniquingKeysWith: { _, new in new })
    }
}

struct Transcript: View {
    let store: Workspace
    let chat: ThreadState
    @Environment(\.chatStyle) private var style
    @State private var follow = true
    @State private var older = false
    @State private var outline: [Question] = []
    @State private var reading: ThreadState?
    @State private var highlighted: Int?
    @State private var currentPosition = Int.max
    @State private var navigation: Task<Void, Never>?
    @State private var jumping = false
    @State private var indexError = ""
    @State private var retry = 0

    private var displayed: ThreadState { reading ?? chat }

    private var questions: [Question] {
        let recent = Question.loaded(in: chat)
        guard !outline.isEmpty else { return recent }
        return outline + recent.filter { $0.id > (outline.last?.id ?? -1) }
    }

    private var indexKey: String {
        [chat.row.id, chat.history.last(where: { $0.user })?.id ?? "", String(chat.sending), String(chat.history.isEmpty), String(retry)].joined(separator: ":")
    }

    var body: some View {
        let entries = questions
        ScrollViewReader { scroll in
            GeometryReader { area in
                ScrollView {
                    history(scroll, area.size, hasRail: !entries.isEmpty)
                }
                .defaultScrollAnchor(.bottom)
                .coordinateSpace(name: "thread")
                .onPreferenceChange(RowOffsets.self) { offsets in
                    let visible = offsets.filter { $0.value <= area.size.height * 0.12 }
                    if let index = visible.keys.max() ?? offsets.keys.min() { currentPosition = index }
                }
                .overlay(alignment: .trailing) {
                    if !entries.isEmpty {
                        QuestionRail(questions: entries, active: highlighted ?? (follow && reading == nil ? Int.max : currentPosition),
                                     available: area.size, searchSignal: store.findInChat) { entry in
                            jump(to: entry, scroll: scroll)
                        }
                    }
                }
                .overlay {
                    if jumping || (displayed.history.isEmpty && displayed.loading) {
                        ProgressView().controlSize(.small)
                    } else if displayed.history.isEmpty {
                        ContentUnavailableView("暂无消息",systemImage:"text.bubble")
                    }
                }
                .overlay(alignment: .bottomTrailing) {
                    if !follow || reading != nil {
                        Button { latest(scroll) } label: {
                            Image(systemName:"arrow.down").frame(width:29,height:29)
                                .background(style.lifted,in:Circle()).overlay(Circle().stroke(style.outline))
                        }.buttonStyle(.plain).padding(.trailing, 38).padding(.bottom, 10).help("回到最新消息")
                    }
                }
                .overlay(alignment: .top) {
                    if !indexError.isEmpty {
                        Button(indexError + " · 重试") { retry += 1 }
                            .buttonStyle(.bordered).padding(.top, 6)
                    }
                }
                .onChange(of: area.size.height) { scrollIfFollowing(scroll) }
                .onAppear { scroll.scrollTo("last",anchor:.bottom) }
                .onChange(of: chat.history.last?.id) { old, _ in
                    if chat.sending && !chat.finished { latest(scroll) }
                    else if old == nil && !older && reading == nil { scroll.scrollTo("last",anchor:.bottom) }
                    else { scrollIfFollowing(scroll) }
                }
                .onChange(of: chat.history.last?.text.utf8.count) { scrollIfFollowing(scroll) }
                .onChange(of: chat.history.last?.tools.count) { scrollIfFollowing(scroll) }
                .onChange(of: chat.active) { scrollIfFollowing(scroll) }
            }
        }
        .task(id: indexKey) {
            guard !chat.isNew, !chat.history.isEmpty, !chat.sending else { return }
            indexError = ""
            do {
                let result = try await store.panel.questions(session: chat.row.id)
                try Task.checkCancellation()
                outline = result
            } catch {
                if !Task.isCancelled { indexError = "提问索引暂未同步" }
            }
        }
        .onDisappear { navigation?.cancel() }
    }

    private func history(_ scroll: ScrollViewProxy, _ size: CGSize, hasRail: Bool) -> some View {
        let source = displayed
        let right: CGFloat = hasRail ? 40 : 24
        let width = min(style.column, max(0, size.width - 24 - right))
        return LazyVStack(spacing: 19) {
            if source.before > 0 {
                Button(source.loading ? "加载中…" : "加载更早的消息") {
                    let anchor = source.history.first?.id
                    older = true
                    Task {
                        await store.load(source, earlier: true)
                        await Task.yield()
                        if let anchor, displayed === source { scroll.scrollTo(anchor,anchor:.top) }
                        older = false
                    }
                }.buttonStyle(.plain).font(.callout).foregroundStyle(style.muted).disabled(source.loading)
            }
            ForEach(source.history) { item in
                let current = reading == nil && chat.active && item.id == chat.history.last?.id && !item.user
                let position = item.id.hasPrefix("history-") ? Int(item.id.dropFirst(8)) ?? Int.max : Int.max
                MessageView(store: store, chat: chat, item: item, live: current,
                            historySource: source, userWidth: width * 0.8) {
                    scroll.scrollTo(item.id, anchor: .top)
                }
                .background(GeometryReader { geo in
                    Color.clear.preference(key: RowOffsets.self, value: [position:geo.frame(in:.named("thread")).minY])
                })
                .background(highlighted == position && item.user ? style.accent.opacity(0.08) : .clear,
                            in: RoundedRectangle(cornerRadius: 9))
                .id(item.id)
            }
            if reading != nil {
                HStack {
                    Button("继续向后阅读") { later(scroll) }.disabled(jumping)
                    Button("回到最新消息") { latest(scroll) }
                }.controlSize(.small)
            }
            Color.clear.frame(height: 1).id("last")
                .background(GeometryReader { geo in
                    Color.clear.onChange(of: geo.frame(in: .named("thread")).minY, initial: true) { _, y in
                        if !jumping && !older { follow = y < size.height + 90 }
                    }
                })
        }
        .frame(maxWidth: style.column)
        .padding(.leading,24).padding(.trailing,right).padding(.top,28)
        .frame(maxWidth:.infinity, minHeight:size.height, alignment:.top)
    }

    private func scrollIfFollowing(_ scroll: ScrollViewProxy) {
        if follow && !older && !jumping && reading == nil { scroll.scrollTo("last",anchor:.bottom) }
    }

    private func latest(_ scroll: ScrollViewProxy) {
        navigation?.cancel()
        reading = nil; jumping = false; highlighted = nil; follow = true
        Task { @MainActor in
            await Task.yield()
            if reading == nil && follow { scroll.scrollTo("last", anchor: .bottom) }
        }
    }

    private func jump(to question: Question, scroll: ScrollViewProxy) {
        navigation?.cancel()
        let session = chat.row.id
        jumping = true
        navigation = Task { @MainActor in
            defer { if !Task.isCancelled { jumping = false } }
            do {
                let index = question.id - chat.before
                let anchor: String
                if chat.history.indices.contains(index) && question.matches(chat.history[index]) {
                    reading = nil
                    anchor = chat.history[index].id
                } else {
                    let page = try await store.panel.transcriptWindow(session: session, before: question.id + 10,
                                                                     limit: 14, target: question)
                    try Task.checkCancellation()
                    guard chat.row.id == session, store.selected === chat else { return }
                    let snapshot = ThreadState(chat.row)
                    snapshot.before = page.offset
                    snapshot.history = page.messages
                    reading = snapshot
                    anchor = "history-\(question.id)"
                }
                follow = false
                currentPosition = question.id
                highlighted = question.id
                await Task.yield()
                try Task.checkCancellation()
                scroll.scrollTo(anchor, anchor: .top)
                jumping = false
                try await Task.sleep(for: .milliseconds(1200))
                highlighted = nil
            } catch {
                if !Task.isCancelled { chat.error = error.localizedDescription; retry += 1 }
            }
        }
    }

    private func later(_ scroll: ScrollViewProxy) {
        guard let reading else { return }
        let start = reading.before + reading.history.count
        guard start < chat.before + chat.history.count else { latest(scroll); return }
        navigation?.cancel()
        jumping = true
        navigation = Task { @MainActor in
            defer { if !Task.isCancelled { jumping = false } }
            do {
                let end = min(start + 12, chat.before + chat.history.count)
                let page = try await store.panel.transcriptWindow(session: chat.row.id, before: end, limit: end - start)
                try Task.checkCancellation()
                guard self.reading === reading else { return }
                guard page.offset == start else { throw PanelError(message: "原消息位置已变化，请刷新后再定位") }
                reading.history.append(contentsOf: page.messages)
                await Task.yield()
                if !Task.isCancelled { scroll.scrollTo("history-\(start)", anchor: .top) }
            } catch {
                if !Task.isCancelled { chat.error = error.localizedDescription }
            }
        }
    }
}

struct MessageView: View {
    let store: Workspace
    let chat: ThreadState
    let item: ChatMessage
    let live: Bool
    var historySource: ThreadState? = nil
    var userWidth: CGFloat = .infinity
    let scrollToStart: () -> Void
    @Environment(\.chatStyle) private var style
    @State private var fetching = false
    @State private var preview: Picture?

    var body: some View {
        let engine = store.engine(chat.row.engine)
        let turn = item.user ? ReplyTurn(answer: item.text) : item.presentation(engine: engine.id, live: live)
        VStack(alignment: item.user ? .trailing : .leading, spacing: item.user ? 5 : 11) {
            if !item.user {
                TurnProcess(item: item, turn: turn, live: live, fetching: fetching, fetch: fetch,
                            promptTime: live ? chat.history.last(where: { $0.user })?.timestamp : nil)
            }
            if item.hasDeferredImage {
                Button(fetching ? "正在读取…" : "显示图片", systemImage: "photo", action: fetch).disabled(fetching)
            }
            if !item.images.isEmpty {
                ScrollView(.horizontal) {
                    HStack {
                        ForEach(item.images) { image in
                            if let picture = NSImage(data: image.data) {
                                Button { preview = image } label: {
                                    Image(nsImage: picture).resizable().scaledToFit().frame(maxWidth: 210, maxHeight: 154)
                                        .clipShape(RoundedRectangle(cornerRadius: 10))
                                }.buttonStyle(.plain)
                            }
                        }
                    }
                }
            }
            if item.user {
                if !item.text.isEmpty {
                    Text(verbatim: item.text).textSelection(.enabled).font(style.prose).lineSpacing(style.lineSpacing)
                        .foregroundStyle(style.strong)
                        .padding(.horizontal, 14).padding(.vertical, 10)
                        .background(style.bubble, in: RoundedRectangle(cornerRadius: 12))
                        .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(style.outline.opacity(0.72)))
                        .frame(maxWidth: userWidth, alignment: .trailing)
                }
                HStack(spacing: 9) {
                    if !item.text.isEmpty { CopyButton(text: item.text) }
                    Text(item.time).monospacedDigit()
                }.font(.system(size:11.5)).foregroundStyle(style.faint).padding(.trailing, 3)
            } else {
                if !turn.answer.isEmpty {
                    MarkdownText(text: turn.answer).equatable()
                }
                if item.interrupted { Label("已中断", systemImage: "stop.circle").font(.callout).foregroundStyle(style.muted) }
                if !live {
                    ReplyActions(engine: engine, item: item, answer: turn.answer, scrollToStart: scrollToStart) {
                        let quote = turn.answer.components(separatedBy: "\n").map { "> " + $0 }.joined(separator: "\n")
                        chat.draft = quote + "\n\n" + chat.draft
                        store.focusInput += 1
                    }
                }
            }
        }
        .frame(maxWidth:.infinity,alignment:item.user ? .trailing : .leading)
        .sheet(item:$preview) { image in
            VStack {
                if let picture = NSImage(data: image.data) {
                    Image(nsImage: picture).resizable().scaledToFit().frame(maxWidth:820,maxHeight:580)
                }
                Button("关闭") { preview = nil }.keyboardShortcut(.cancelAction)
            }.padding()
        }
    }

    func fetch() {
        fetching = true
        Task {
            let source = historySource ?? chat
            await store.expand(item, in: source)
            if source !== chat && !source.error.isEmpty { chat.error = source.error }
            fetching = false
        }
    }
}

struct ToolDetail: View {
    @Environment(\.chatStyle) private var style
    let tool: Invocation
    let fetching: Bool
    let fetch: () -> Void

    let details: Bool
    let toggle: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            Button(action: toggle) {
                HStack(alignment: .firstTextBaseline, spacing: 7) {
                    Image(systemName: tool.state == "error" ? "xmark.circle" : tool.state == "done" ? "checkmark" : "clock")
                        .foregroundStyle(tool.state == "error" ? style.danger : style.muted)
                    Text(verbatim: tool.name).font(.system(size: 12, weight: .medium, design: .monospaced))
                    if !tool.label.isEmpty {
                        Text(verbatim: tool.label).lineLimit(details ? nil : 1)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 0)
                    Image(systemName: details ? "chevron.up" : "chevron.down").font(.caption)
                }.font(.callout).foregroundStyle(style.muted)
                    .frame(minHeight: 20).contentShape(Rectangle())
            }.buttonStyle(.plain).help(details ? "收起调用详情" : "查看脚本、参数和输出")
            if details {
                if !tool.script.isEmpty {
                    CodeBlock(text: tool.script, title: tool.name)
                    if !tool.input.isEmpty && tool.input != tool.script {
                        DisclosureGroup("完整输入参数") {
                            CodeBlock(text: tool.input, title: "输入")
                        }.font(.callout).foregroundStyle(style.muted)
                    }
                } else if !tool.input.isEmpty {
                    CodeBlock(text: tool.input, title: "输入")
                }
                if tool.deferred {
                    Button(fetching ? "读取中…" : "加载工具输出", action: fetch).disabled(fetching)
                } else if !tool.output.isEmpty { CodeBlock(text: tool.output, title: "输出") }
            }
        }
    }
}

struct CopyButton: View {
    @Environment(\.chatStyle) private var style
    let text: String
    var hint = "复制"
    @State private var copied = false
    var body: some View {
        Button {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text,forType:.string)
            copied = true
            Task { try? await Task.sleep(for:.seconds(1.2)); copied = false }
        } label: { Image(systemName: copied ? "checkmark" : "doc.on.doc").foregroundStyle(style.muted) }
        .buttonStyle(.plain).help(hint).accessibilityLabel(hint)
    }
}

struct CodeBlock: View {
    @Environment(\.chatStyle) private var style
    let text: String
    let title: String
    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 7) {
                Image(systemName: "chevron.left.forwardslash.chevron.right")
                Text(title).lineLimit(1)
                Spacer()
                CopyButton(text:text)
            }.font(.system(size: 11.5, weight: .medium)).foregroundStyle(style.muted)
                .padding(.horizontal, 12).frame(height: 33)
            style.line.frame(height: 1)
            ScrollView(.horizontal) {
                Text(verbatim: text).font(.system(size: style.size - 1, design: .monospaced)).lineSpacing(style.lineSpacing)
                    .textSelection(.enabled).fixedSize(horizontal:true, vertical:true)
                    .padding(12)
            }
        }.background(style.code, in: RoundedRectangle(cornerRadius: 9))
            .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(style.outline.opacity(0.7)))
    }
}

struct MarkdownText: View, Equatable {
    let text: String
    var body: some View {
        let blocks = MarkdownBlock.parse(text)
        VStack(alignment: .leading, spacing: 12) {
            ForEach(blocks.indices, id: \.self) { index in
                MarkdownBlockView(block: blocks[index]).equatable()
            }
        }.environment(\.openURL, OpenURLAction { url in
            ["https", "http"].contains(url.scheme?.lowercased() ?? "") ? .systemAction : .discarded
        })
    }
}

private func inlineText(_ text: String, _ style: ChatStyle) -> Text {
    guard var formatted = try? AttributedString(markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))
    else { return Text(verbatim: text) }
    for run in formatted.runs {
        if run.inlinePresentationIntent?.contains(.code) == true {
            formatted[run.range].font = .system(size: style.size - 1, design: .monospaced)
            formatted[run.range].backgroundColor = style.chip
        }
        if run.link != nil {
            formatted[run.range].foregroundColor = style.accent
            formatted[run.range].underlineStyle = .single
        } else if run.inlinePresentationIntent?.contains(.stronglyEmphasized) == true {
            formatted[run.range].foregroundColor = style.strong
        }
    }
    return Text(formatted)
}

private struct MarkdownBlockView: View, Equatable {
    static func == (lhs: Self, rhs: Self) -> Bool { lhs.block == rhs.block }
    @Environment(\.chatStyle) private var style
    let block: MarkdownBlock

    var body: some View {
        switch block {
        case .text(let text):
            let content = text
                .replacingOccurrences(of: #"(?m)^- "#,with:"• ",options:.regularExpression)
            inlineText(content,style).font(style.prose)
                .lineSpacing(style.lineSpacing).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        case .heading(let level, let text):
            inlineText(text,style).font(style.font(style.size + (level == 1 ? 4 : level == 2 ? 2 : 1), weight: .semibold))
                .foregroundStyle(style.strong).padding(.top, 4)
                .textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                .accessibilityAddTraits(.isHeader)
        case .quote(let text):
            inlineText(text,style).font(style.prose).lineSpacing(style.lineSpacing).foregroundStyle(style.muted)
                .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                .padding(.leading, 12)
                .overlay(alignment: .leading) { Capsule().fill(style.accent.opacity(0.6)).frame(width: 3) }
        case .rule:
            style.line.frame(height: 1)
        case .code(let language, let text):
            CodeBlock(text: text, title: language.or("代码"))
        case .table(let table):
            MarkdownTableView(table: table)
        }
    }
}

private struct MarkdownTableView: View {
    @Environment(\.chatStyle) private var style
    let table: MarkdownTable
    @State private var available: CGFloat = 0

    var body: some View {
        let widths = table.widths(available: available, pointSize: style.tableSize, monospaced: style.mono)
        let border = RoundedRectangle(cornerRadius: 7, style: .continuous)
        ScrollView(.horizontal) {
            VStack(spacing: 0) {
                row(table.header, widths, header: true)
                    .background(style.code)
                ForEach(table.rows.indices, id: \.self) { index in
                    style.line.frame(height: 1)
                    row(table.rows[index], widths, header: false)
                        .background(style.canvas)
                }
            }
            .frame(width: widths.reduce(0, +))
        }
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(GeometryReader { proxy in
            Color.clear.onChange(of: proxy.size.width, initial: true) { _, width in available = width }
        })
        .clipShape(border)
        .overlay(border.strokeBorder(style.line).allowsHitTesting(false))
        .textSelection(.enabled)
    }

    private func row(_ cells: [String], _ widths: [CGFloat], header: Bool) -> some View {
        HStack(alignment: .top, spacing: 0) {
            ForEach(widths.indices, id: \.self) { i in
                let alignment = table.alignments[i]
                let text = cells.indices.contains(i) ? cells[i] : ""
                inlineText(text.replacingOccurrences(of: #"(?i)<br\s*/?>"#, with: "\n", options: .regularExpression),style)
                    .font(style.font(style.tableSize, weight: header ? .semibold : .regular))
                    .foregroundStyle(header ? style.strong : style.ink)
                    .lineSpacing(3)
                    .multilineTextAlignment(alignment == .right ? .trailing : alignment == .center ? .center : .leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                    .frame(width: widths[i], alignment: alignment == .right ? .trailing : alignment == .center ? .center : .leading)
                    .frame(maxHeight: .infinity, alignment: .top)
                    .overlay(alignment: .leading) {
                        if i > 0 { style.line.frame(width: 1) }
                    }
                    .accessibilityLabel(header ? text : table.header[i])
                    .accessibilityValue(header ? "" : text)
                    .accessibilityAddTraits(header ? .isHeader : [])
            }
        }
        .fixedSize(horizontal: false, vertical: true)
    }
}
