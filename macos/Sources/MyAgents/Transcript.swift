import SwiftUI

private struct ReadingPosition: PreferenceKey {
    static let defaultValue: Int? = nil
    static func reduce(value: inout Int?, nextValue: () -> Int?) {
        if let position = nextValue() { value = position }
    }
}

struct Transcript: View {
    let store: Workspace
    let chat: ThreadState
    let column: ChatColumn
    @Environment(\.chatStyle) private var style
    @State private var follow = true
    @State private var showJump = false
    @State private var recent: [Question] = []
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
        guard !outline.isEmpty else { return recent }
        return outline + recent.filter { $0.id > (outline.last?.id ?? -1) }
    }

    private var indexKey: String {
        [chat.row.id, chat.history.last(where: { $0.user })?.id ?? "", String(chat.sending), String(chat.before), String(chat.history.count), String(retry)].joined(separator: ":")
    }

    var body: some View {
        let entries = questions
        ScrollViewReader { scroll in
            GeometryReader { area in
                ScrollView {
                    history(scroll, area.size)
                        .background(ScrollObserver(following:$follow, showJump:$showJump))
                }
                .coordinateSpace(name: "thread")
                .onPreferenceChange(ReadingPosition.self) { position in
                    if let position, position != currentPosition { currentPosition = position }
                }
                .overlay(alignment: .trailing) {
                    if !entries.isEmpty {
                        QuestionRail(questions: entries, active: highlighted ?? (follow && reading == nil ? Int.max : currentPosition),
                                     available: area.size, searchSignal: chat.findSignal) { entry in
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
                    if showJump || reading != nil {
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
                .onAppear { scroll.scrollTo("last",anchor:.bottom) }
                .onChange(of: chat.history.last?.id) { old, _ in
                    if chat.sending && !chat.finished { latest(scroll) }
                    else if old == nil && !older && reading == nil { scroll.scrollTo("last",anchor:.bottom) }
                }
                .onChange(of: chat.jumpToReply) { _, id in
                    guard let id else { return }
                    chat.jumpToReply = nil
                    if displayed.history.contains(where: { $0.id == id }) {
                        follow = false
                        scroll.scrollTo(id, anchor:.center)
                    } else {
                        chat.error = "引用的消息未在当前页面中，请加载对应的历史记录"
                    }
                }
            }
        }
        .task(id: indexKey) {
            recent = Question.loaded(in: chat)
            guard !chat.isNew, !chat.history.isEmpty, !chat.sending, chat.before > 0 else {
                if chat.before == 0 { outline = [] }
                return
            }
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

    private func history(_ scroll: ScrollViewProxy, _ size: CGSize) -> some View {
        let source = displayed
        let lastAnswer = source.history.last(where: { !$0.user })?.id
        let liveID = reading == nil && chat.active ? chat.history.last?.id : nil
        return LazyVStack(spacing: 16) {
            if source.before > 0 {
                Button(source.loading ? "加载中…" : "加载更早的消息") {
                    let anchor = source.history.first?.id
                    older = true
                    Task {
                        await store.load(source, earlier: true)
                        await Task.yield()
                        if let anchor, displayed === source { follow = false; scroll.scrollTo(anchor,anchor:.top) }
                        older = false
                    }
                }.buttonStyle(.plain).font(.callout).foregroundStyle(style.muted).disabled(source.loading)
            }
            ForEach(source.history) { item in
                let current = item.id == liveID && !item.user
                let position = item.id.hasPrefix("history-") ? Int(item.id.dropFirst(8)) ?? Int.max : Int.max
                MessageView(store: store, chat: chat, item: item, live: current,
                            latest: item.id == lastAnswer, historySource: source, contentWidth: column.transcriptWidth) {
                    follow = false
                    scroll.scrollTo(item.id, anchor: .top)
                }
                .background(GeometryReader { geo in
                    let rect = geo.frame(in:.named("thread"))
                    let y = size.height * 0.12
                    Color.clear.preference(key: ReadingPosition.self, value: rect.minY <= y && rect.maxY + 16 > y ? position : nil)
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
            Color.clear.frame(height: 16).id("last")
        }
        .chatColumn(column, transcript:true)
        .padding(.top, 40)
        .frame(minHeight: size.height, alignment: .top)
    }

    private func latest(_ scroll: ScrollViewProxy) {
        navigation?.cancel()
        reading = nil; jumping = false; highlighted = nil; follow = true; showJump = false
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
                    guard chat.row.id == session, store.isOpen(chat) else { return }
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
    var latest = false
    var historySource: ThreadState? = nil
    let contentWidth: CGFloat
    let scrollToStart: () -> Void
    @Environment(\.chatStyle) private var style
    @State private var fetching = false
    @State private var preview: Picture?
    @State private var hovering = false
    @FocusState private var controlsFocused: Bool
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver

    var body: some View {
        let engine = store.engine(chat.row.engine)
        let turn = item.user ? ReplyTurn(answer: item.text) : item.presentation(engine: engine.id, live: live)
        let reveal = hovering || controlsFocused || voiceOver
        VStack(alignment: item.user ? .trailing : .leading, spacing: item.user ? 2 : 8) {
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
                    let parsed = ReplyQuote.parse(item.text)
                    VStack(alignment:.leading, spacing:6) {
                        if let parsed { QuoteSummary(quote:parsed.quote) }
                        let text = parsed?.body ?? item.text
                        if !text.isEmpty {
                            Text(verbatim:text).textSelection(.enabled).font(style.prose).lineSpacing(style.lineSpacing)
                                .foregroundStyle(style.strong)
                        }
                    }
                    .padding(.horizontal, 14).padding(.vertical, 10)
                    .background(style.bubble, in: RoundedRectangle(cornerRadius: 12))
                    .overlay(RoundedRectangle(cornerRadius: 12).strokeBorder(style.outline.opacity(0.72)))
                    .frame(maxWidth:contentWidth * 0.8,alignment:.trailing)
                    .contextMenu {
                        Button("复制消息") { copyMessage(item.text) }
                        Button("引用") { store.quote(item.text,item:item,in:chat) }
                    }
                }
                if reveal {
                    HStack(spacing: 4) {
                        if !item.text.isEmpty {
                            CopyButton(text: item.text)
                            Button { store.quote(item.text,item:item,in:chat) } label: { Image(systemName:"arrowshape.turn.up.left") }
                                .help("引用").accessibilityLabel("引用")
                        }
                        MessageTime(item: item)
                    }.buttonStyle(QuietButton(compact:true)).font(.system(size:12)).foregroundStyle(style.faint)
                        .frame(height:24).focused($controlsFocused)
                } else {
                    Color.clear.frame(height:24).focusable().focused($controlsFocused)
                }
            } else {
                if !turn.answer.isEmpty {
                    MarkdownText(text: turn.answer, width: contentWidth).equatable()
                        .contextMenu {
                            Button("复制答复") { copyMessage(turn.answer) }
                            Button("引用") { store.quote(turn.answer,item:item,in:chat) }
                            if let point = chat.forkPoint(item), !live {
                                Divider()
                                Button("从此分叉") { store.startFork(chat,at:point) }
                                Button("旁支提问") { store.askBeside(chat,at:point,preview:turn.answer) }
                            }
                        }
                }
                if item.interrupted { Label("已中断", systemImage: "stop.circle").font(.callout).foregroundStyle(style.muted) }
                if !live {
                    let busy = chat.pendingFork != nil && chat.pendingFork == item.assistantIndex
                    // Keep one stable row for historical controls, including in split view.
                    if latest || reveal || busy {
                        ReplyActions(store:store, chat:chat, engine:engine, item:item, answer:turn.answer,
                                     compact: !latest, scrollToStart:scrollToStart)
                            .focused($controlsFocused)
                    } else {
                        Color.clear.frame(height:24).focusable().focused($controlsFocused)
                    }
                }
                if let origin = store.origins[chat.row.id], item.assistantIndex == origin.through {
                    ForkDivider(store:store, origin:origin).padding(.vertical,8)
                }
            }
        }
        .frame(maxWidth:.infinity,alignment:item.user ? .trailing : .leading)
        .contentShape(Rectangle())
        .onHover { over in hovering = over }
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

func copyMessage(_ text: String) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(text, forType:.string)
}

struct CopyButton: View {
    let text: String
    var hint = "复制"
    @State private var copied = false
    var body: some View {
        Button {
            copyMessage(text)
            copied = true
            Task { try? await Task.sleep(for:.seconds(1.5)); copied = false }
        } label: { Image(systemName: copied ? "checkmark" : "doc.on.doc") }
        .help(copied ? "已复制" : hint).accessibilityLabel(copied ? "已复制" : hint)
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
                CopyButton(text:text).buttonStyle(.plain)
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
    var width: CGFloat? = nil
    var body: some View {
        let blocks = MarkdownBlock.parse(text)
        VStack(alignment: .leading, spacing: 13) {
            ForEach(blocks.indices, id: \.self) { index in
                MarkdownBlockView(block: blocks[index], width:width).equatable()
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
    static func == (lhs: Self, rhs: Self) -> Bool { lhs.block == rhs.block && lhs.width == rhs.width }
    @Environment(\.chatStyle) private var style
    let block: MarkdownBlock
    let width: CGFloat?

    var body: some View {
        switch block {
        case .text(let text):
            inlineText(text,style).font(style.prose)
                .lineSpacing(style.lineSpacing).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
        case .list(let items):
            VStack(alignment: .leading, spacing: 6) {
                ForEach(items.indices, id: \.self) { i in
                    let entry = items[i]
                    HStack(alignment:.firstTextBaseline, spacing:6) {
                        Text(entry.marker).frame(minWidth:15, alignment:.trailing)
                        inlineText(entry.body,style).lineSpacing(style.lineSpacing)
                            .fixedSize(horizontal:false,vertical:true)
                    }.padding(.leading, CGFloat(entry.indent) * 18)
                }
            }.font(style.prose).textSelection(.enabled)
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
            MarkdownTableView(table: table, width:width)
        }
    }
}

private struct MarkdownTableView: View {
    @Environment(\.chatStyle) private var style
    let table: MarkdownTable
    let width: CGFloat?
    @State private var available: CGFloat = 0

    var body: some View {
        let widths = table.widths(available: width ?? available, pointSize: style.tableSize, monospaced: style.mono)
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
        .background {
            if width == nil {
                GeometryReader { proxy in
                    Color.clear.onChange(of: proxy.size.width, initial: true) { _, measured in available = measured }
                }
            }
        }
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
