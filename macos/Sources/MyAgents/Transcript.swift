import SwiftUI

struct Transcript: View {
    let store: Workspace
    let chat: ThreadState
    let column: ChatColumn
    @Environment(\.chatStyle) private var style
    @State private var recent: [Question] = []
    @State private var outline: [Question] = []
    @State private var indexed: String?
    @State private var reading: ThreadState?
    @State private var highlighted: Int?
    @State private var scroll = TranscriptViewport()
    @State private var navigation: Task<Void, Never>?
    @State private var jumping = false
    @State private var restored = false
    @State private var restoringPage = false
    @State private var cachedStart: Int?
    @State private var indexError = ""
    @State private var retry = 0

    private var displayed: ThreadState { reading ?? chat }
    private var foregroundActive: Bool { chat.active && !store.isBackgroundOnly(chat.row) }

    private var unreadReady: Bool {
        guard let since = chat.openReplySince else { return false }
        guard !foregroundActive, chat.lastLoaded >= since, !chat.history.isEmpty else { return false }
        // A tail containing only assistant rows needs the rail's prompt index.
        return chat.before == 0 || chat.history.contains(where: \.user) || indexed == indexKey
    }

    private var questions: [Question] {
        guard !outline.isEmpty else { return recent }
        return outline + recent.filter { $0.id > (outline.last?.id ?? -1) }
    }

    private var indexKey: String {
        [chat.row.id, chat.history.last(where: { $0.user })?.id ?? "", String(chat.sending), String(chat.history.isEmpty), String(retry)].joined(separator: ":")
    }

    var body: some View {
        let entries = questions
        GeometryReader { area in
            TranscriptScrollView(viewport: scroll, column: column, style: style, rows: rows(),
                                 earlier: earlierPage)
            .opacity(restoringPage ? 0 : 1)
            .overlay(alignment: .trailing) {
                if !entries.isEmpty {
                    ViewportRail(viewport: scroll, questions: entries,
                                 override: highlighted,
                                 available: area.size, searchSignal: chat.findSignal,
                                 searchHint: store.shortcuts.hint("查找本次对话中的提问",.questions)) { entry in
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
                LatestButton(viewport: scroll, reading: reading != nil) { latest(scroll) }
            }
            .overlay(alignment: .top) {
                if !indexError.isEmpty {
                    Button(indexError + " · 重试") { retry += 1 }
                        .buttonStyle(.bordered).padding(.top, 6)
                }
            }
            .onAppear {
                chat.refreshGate = scroll
                cachedStart = chat.history.isEmpty ? nil : chat.before
                restorePosition()
            }
            .onReceive(NotificationCenter.default.publisher(for:NSApplication.didBecomeActiveNotification)) { _ in
                guard chat.row.running, !chat.sending else { return }
                Task {
                    guard store.isOpen(chat) else { return }
                    await store.load(chat)
                }
            }
            .onChange(of: chat.history.isEmpty) { _, empty in
                if !empty { restorePosition() }
            }
            .onChange(of: unreadReady) { _, ready in
                if ready { revealUnreadReply() }
            }
            .onChange(of: chat.messageID) { _, id in
                if chat.sending && !id.isEmpty { latest(scroll) }
            }
            .onChange(of: chat.jumpToReply) { _, id in
                guard let id else { return }
                chat.jumpToReply = nil
                if displayed.history.contains(where: { $0.id == id }) {
                    scroll.scrollTo(id, anchor:.center)
                } else {
                    chat.error = "引用的消息未在当前页面中，请加载对应的历史记录"
                }
            }
        }
        .sheet(isPresented:Binding(get:{chat.searchingMessages},set:{chat.searchingMessages = $0})) {
            MessageFinder(panel:store.panel,chat:chat) { hit in jump(to:hit,scroll:scroll) }
        }
        .onChange(of: chat.before) { old, start in
            if outline.isEmpty { recent = Question.loaded(in: chat) }
            // Revalidation can move the whole tail past the cached reading
            // position. Recover that bounded window, without jumping to the end.
            if cachedStart == old, start > old, reading == nil, !jumping, !chat.sending,
               let saved = store.positions[chat.row.id],
               (old..<start).contains(saved.message.index),
               !chat.history.isEmpty {
                restored = false
                restorePosition()
            }
            cachedStart = nil
        }
        .onChange(of: chat.loading) { _, loading in if !loading { cachedStart = nil } }
        .task(id:chat.summaryTarget) {
            if let target = chat.summaryTarget { await chat.watchSummaries(target,panel:store.panel) }
        }
        .task(id: indexKey) {
            let key = indexKey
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
                guard !Task.isCancelled else { return }
                outline = []
                indexError = "提问索引暂未同步"
            }
            indexed = key
        }
        .onDisappear {
            navigation?.cancel()
            if chat.refreshGate === scroll {
                if store.isOpen(chat) { store.rememberReadingPosition(chat) }
                chat.refreshGate = nil
            }
        }
    }

    // Reading progress changes independently of transcript content.
    private struct LatestButton: View {
        @ObservedObject var viewport: TranscriptViewport
        let reading: Bool
        let action: () -> Void
        @Environment(\.chatStyle) private var style

        var body: some View {
            let shown = reading || viewport.showJump
            Button(action: action) {
                Image(systemName: "arrow.down").frame(width: 29, height: 29)
                    .background(style.lifted, in: Circle()).overlay(Circle().stroke(style.outline))
            }
            .buttonStyle(.plain)
            .padding(.trailing, 38).padding(.bottom, 10)
            .help("回到最新消息")
            .opacity(shown ? 1 : 0).disabled(!shown).allowsHitTesting(shown).accessibilityHidden(!shown)
        }
    }

    private struct ViewportRail: View {
        @ObservedObject var viewport: TranscriptViewport
        let questions: [Question]
        let override: Int?
        let available: CGSize
        let searchSignal: Bool
        let searchHint: String
        let select: (Question) -> Void

        var body: some View {
            QuestionRail(questions: questions, active: override ?? viewport.index,
                         available: available, searchSignal: searchSignal, searchHint: searchHint, select: select)
        }
    }

    private var earlierPage: EarlierPage? {
        let source = displayed
        guard source.before > 0, !source.history.isEmpty else { return nil }
        return EarlierPage(source: source, loading: source.loading, before: source.before) {
            guard displayed === source, store.isOpen(chat) else { return }
            await store.load(source, earlier: true)
            if source !== chat && !source.error.isEmpty { chat.error = source.error }
        }
    }

    private func rows() -> [TranscriptRow] {
        let source = displayed
        let lastAnswer = source.history.last(where: { !$0.user })?.id
        let liveID = reading == nil && foregroundActive ? chat.history.last?.id : nil
        var rows: [TranscriptRow] = []
        for (index,item) in source.history.enumerated() {
            let current = item.id == liveID && !item.user
            let position = item.id.hasPrefix("history-") ? Int(item.id.dropFirst(8)) ?? Int.max : Int.max
            let latest = item.id == lastAnswer
            let selected = highlighted == source.before + index
            let snapshot = current || position == Int.max ? nil : TranscriptRow.Snapshot(
                generation: item.generation, text: item.text, latest: latest, highlighted: selected)
            let message = ReadingPosition.Message(index:source.before+index, user:item.user,
                                                  timestamp:current ? "" : item.rawTimestamp)
            rows.append(TranscriptRow(id: item.id, estimate: item.user ? 72 : 260,
                                      position: position, snapshot: snapshot, message:message) {
                MessageView(store: store, chat: chat, item: item, live: current, viewport: scroll,
                            latest: latest, historySource: source, contentWidth: column.transcriptWidth) {
                    scroll.scrollTo(item.id, anchor: .top)
                }
                .background(selected ? style.accent.opacity(0.08) : .clear,
                            in: RoundedRectangle(cornerRadius: 9))
            })
        }
        if reading != nil {
            rows.append(TranscriptRow(id: "later", estimate: 24) {
                HStack {
                    Button("继续向后阅读") { later(scroll) }.disabled(jumping)
                    Button("回到最新消息") { latest(scroll) }
                }.controlSize(.small)
            })
        }
        return rows
    }

    private func restorePosition() {
        guard !restored, !chat.history.isEmpty else { return }
        if chat.openReplySince != nil {
            if unreadReady { revealUnreadReply() }
            return
        }
        restored = true
        let session = chat.row.id
        guard let saved = store.positions[session] else {
            scroll.scrollTo("last",anchor:.bottom)
            return
        }
        let index = saved.message.index
        let local = index - chat.before
        if chat.history.indices.contains(local), saved.message.matches(chat.history[local]) {
            scroll.scrollTo(chat.history[local].id, anchor:.top, saved:saved)
            return
        }
        guard index < chat.before else { latest(scroll); return }
        // Restore an older page without loading the intervening tool history
        // or replacing the live thread that keeps receiving events.
        jumping = true
        restoringPage = true
        // Keep the anchor pending even if the reader switches away before
        // the bounded history request returns.
        scroll.scrollTo("history-\(index)",anchor:.top,saved:saved)
        navigation = Task { @MainActor in
            defer { if !Task.isCancelled { jumping = false; restoringPage = false } }
            do {
                let end = min(index + 9,chat.before + chat.history.count)
                let page = try await store.panel.transcriptWindow(session:session,before:end,limit:16)
                try Task.checkCancellation()
                guard store.isOpen(chat), chat.row.id == session else { return }
                let i = index - page.offset
                guard page.messages.indices.contains(i), saved.message.matches(page.messages[i]) else {
                    scroll.scrollTo("last",anchor:.bottom)
                    return
                }
                let snapshot = ThreadState(chat.row)
                snapshot.before = page.offset
                snapshot.history = page.messages
                reading = snapshot
            } catch {
                if !Task.isCancelled { scroll.scrollTo("last",anchor:.bottom) }
            }
        }
    }

    private func revealUnreadReply() {
        guard let since = chat.openReplySince else { return }
        chat.openReplySince = nil
        restored = true
        cachedStart = nil
        guard !scroll.movedSince(since), let item = chat.history.last,
              !item.user, !item.interrupted, !item.text.trimmed.isEmpty else { return }
        navigation?.cancel()
        restoringPage = false
        reading = nil
        jumping = false
        highlighted = nil
        if let question = chat.history.last(where: \.user) {
            scroll.scrollTo(question.id, anchor:.top, topInset:16)
        } else if let question = outline.last, question.id < chat.before {
            jump(to:question, scroll:scroll, unreadSince:since)
        } else {
            scroll.scrollTo(item.id, anchor:.top)
        }
    }

    private func latest(_ scroll: TranscriptViewport) {
        chat.openReplySince = nil
        navigation?.cancel()
        cachedStart = nil
        restoringPage = false
        reading = nil
        jumping = false
        highlighted = nil
        scroll.scrollTo("last", anchor: .bottom)
    }

    private func jump(to question: Question, scroll: TranscriptViewport, unreadSince: Date? = nil) {
        chat.openReplySince = nil
        navigation?.cancel()
        restoringPage = false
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
                    if let since = unreadSince, scroll.movedSince(since) { return }
                    let snapshot = ThreadState(chat.row)
                    snapshot.before = page.offset
                    snapshot.history = page.messages
                    reading = snapshot
                    anchor = "history-\(question.id)"
                }
                if question.user { scroll.index = question.id }
                else { scroll.disclosure(for:anchor).expanded = true }
                if unreadSince == nil { highlighted = question.id }
                await Task.yield()
                try Task.checkCancellation()
                scroll.scrollTo(anchor, anchor: .top, topInset: unreadSince == nil ? 0 : 16)
                jumping = false
                if unreadSince != nil { return }
                try await Task.sleep(for: .milliseconds(1200))
                highlighted = nil
            } catch {
                if !Task.isCancelled, unreadSince == nil { chat.error = error.localizedDescription; retry += 1 }
            }
        }
    }

    private func later(_ scroll: TranscriptViewport) {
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

private struct MessagePictures: View {
    let panel: Panel
    let session: String
    let item: ChatMessage
    let width: CGFloat
    let preview: (Picture) -> Void
    @State private var images: [Picture] = []
    @State private var failure = ""
    @State private var retry = 0

    var body: some View {
        Group {
            if !images.isEmpty {
                ViewThatFits(in: .horizontal) {
                    strip.fixedSize(horizontal:true,vertical:false)
                    ScrollView(.horizontal) { strip }
                }
            } else if !failure.isEmpty {
                Button("图片读取失败，重试", systemImage:"arrow.clockwise") { retry += 1 }
                    .help(failure)
            } else {
                RoundedRectangle(cornerRadius:10).fill(.secondary.opacity(0.08))
                    .frame(width:min(210,width)).overlay { ProgressView().controlSize(.small) }
                    .accessibilityLabel("正在加载图片")
            }
        }
        .frame(height:154)
        .frame(maxWidth:width,alignment:item.user ? .trailing : .leading)
        .task(id:retry) {
            guard images.isEmpty else { return }
            failure = ""
            do {
                let loaded = try await panel.transcriptImages.load(item,session:session,panel:panel)
                try Task.checkCancellation()
                images = loaded
            } catch {
                if !Task.isCancelled { failure = error.localizedDescription }
            }
        }
    }

    private var strip: some View {
        HStack(spacing:8) {
            ForEach(images) { image in
                if let thumb = image.thumbnail {
                    Button { preview(image) } label: {
                        Image(decorative:thumb, scale:2).resizable().scaledToFit()
                            .frame(width:min(210,width,154 * CGFloat(thumb.width) / CGFloat(max(1,thumb.height))))
                            .clipShape(RoundedRectangle(cornerRadius:10))
                    }.buttonStyle(.plain).accessibilityLabel("查看大图")
                }
            }
        }
    }
}

/// The tab stop must outlive the controls it reveals. Swapping the focused
/// placeholder for a new toolbar repeatedly transfers focus in AppKit.
private struct MessageControls<Content:View>: View {
    let visible:Bool
    let alignment:Alignment
    @ViewBuilder let content: () -> Content
    @FocusState private var focused:Bool
    @FocusState private var actionFocused:Bool

    var body: some View {
        Color.clear.frame(height:24).focusable().focused($focused)
            .accessibilityLabel("消息操作")
            .overlay(alignment:alignment) {
                if visible || focused || actionFocused { content().focused($actionFocused) }
            }
    }
}

struct MessageView: View {
    let store: Workspace
    let chat: ThreadState
    let item: ChatMessage
    let live: Bool
    let viewport: TranscriptViewport
    var latest = false
    var historySource: ThreadState? = nil
    let contentWidth: CGFloat
    let scrollToStart: () -> Void
    @Environment(\.chatStyle) private var style
    @State private var fetching = false
    @State private var preview: Picture?
    @State private var fileError = ""
    @State private var hovering = false
    @State private var hoverTask: Task<Void, Never>?
    @Environment(\.accessibilityVoiceOverEnabled) private var voiceOver

    var body: some View {
        let engine = store.engine(chat.row.engine)
        let turn = item.user ? ReplyTurn(answer: item.text) : item.presentation(engine: engine.id, live: live)
        let reveal = hovering || voiceOver
        VStack(alignment: item.user ? .trailing : .leading, spacing: item.user ? 2 : 8) {
            if !item.user {
                TurnProcess(item: item, turn: turn, live: live, fetching: fetching, fetch: fetch, disclosure: viewport.disclosure(for: item.id),
                            promptTime: live ? chat.history.last(where: { $0.user })?.timestamp : nil,
                            progress: live ? chat.progressText : "", width: contentWidth)
            }
            if item.hasDeferredImage || !item.images.isEmpty {
                MessagePictures(panel:store.panel,session:chat.row.id,item:item,width:contentWidth) { preview = $0 }
                    .id(item.detail.string("key").or(item.images.first?.id.uuidString ?? item.id))
            }
            if item.user {
                if !item.displayText.isEmpty {
                    let parsed = ReplyQuote.parse(item.displayText)
                    VStack(alignment:.leading, spacing:6) {
                        if let parsed { QuoteSummary(quote:parsed.quote) }
                        let text = parsed?.body ?? item.displayText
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
                        Button("复制消息") { copyMessage(item.displayText) }
                        Button("引用") { store.quote(item.displayText,item:item,in:chat) }
                    }
                }
                MessageControls(visible:reveal,alignment:.trailing) {
                    HStack(spacing: 4) {
                        if !item.text.isEmpty {
                            CopyButton(text: item.text)
                            Button { store.quote(item.text,item:item,in:chat) } label: { Image(systemName:"arrowshape.turn.up.left") }
                                .help("引用").accessibilityLabel("引用")
                        }
                        MessageTime(item: item)
                    }.buttonStyle(QuietButton(compact:true)).font(.system(size:12)).foregroundStyle(style.faint)
                        .frame(height:24)
                }
            } else {
                let body = turn.bodyText(expanded:viewport.disclosure(for:item.id).expanded)
                if !body.isEmpty {
                    MarkdownText(text:body, width:contentWidth).equatable()
                        .contextMenu {
                            Button("复制答复") { copyMessage(turn.visibleText) }
                            Button("引用") { store.quote(turn.visibleText,item:item,in:chat) }
                            if let point = chat.forkPoint(item), !live {
                                Divider()
                                Button("从此分叉") { store.startFork(chat,at:point) }
                                Button("旁支提问") { store.askBeside(chat,at:point,preview:turn.visibleText) }
                            }
                        }
                }
                if !item.work.isEmpty {
                    ReplyWorkView(items:item.work, active:store.activeTaskIDs(chat.row),
                                  streaming:live && chat.sending && !chat.awaitingReceipt && store.connected,
                                  disclosure:viewport.disclosure(for:item.id))
                }
                if item.interrupted { Label("已中断", systemImage: "stop.circle").font(.callout).foregroundStyle(style.muted) }
                if !live {
                    let busy = chat.pendingFork != nil && chat.pendingFork == item.assistantIndex
                    let actions = ReplyActions(store:store,chat:chat,engine:engine,item:item,answer:turn.visibleText,
                                               compact:!latest,scrollToStart:scrollToStart)
                    if latest { actions }
                    else { MessageControls(visible:reveal || busy,alignment:.leading) { actions } }
                }
                if let origin = store.origins[chat.row.id], item.assistantIndex == origin.through {
                    ForkDivider(store:store, origin:origin).padding(.vertical,8)
                }
            }
        }
        .frame(maxWidth:.infinity,alignment:item.user ? .trailing : .leading)
        .contentShape(Rectangle())
        .onHover { over in
            hoverTask?.cancel()
            // Avoid mounting and removing a toolbar under a stationary pointer
            // on every row boundary during a swipe.
            if over && viewport.scrolling {
                hoverTask = Task { @MainActor in
                    repeat {
                        do { try await Task.sleep(for: .milliseconds(80)) } catch { return }
                    } while viewport.scrolling
                    hovering = true
                }
            } else { hovering = over }
        }
        .onDisappear { hoverTask?.cancel() }
        .environment(\.markdownFiles,chat.row.machine == "local" ? MarkdownFiles(directory:chat.row.cwd) { fileError = $0 } : nil)
        .alert("无法打开文件",isPresented:Binding(get:{ !fileError.isEmpty },set:{ if !$0 { fileError = "" } })) {
            Button("关闭",role:.cancel) {}
        } message: { Text(verbatim:fileError) }
        .sheet(item:$preview) { PicturePreview(image:$0) }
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

struct PicturePreview: View {
    let image: Picture
    @State private var original = false
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        VStack(spacing:12) {
            if let picture = NSImage(data:image.data) {
                Group {
                    if original {
                        ScrollView([.horizontal,.vertical]) { Image(nsImage:picture).fixedSize() }
                    } else {
                        Image(nsImage:picture).resizable().scaledToFit()
                    }
                }.frame(maxWidth:.infinity,maxHeight:.infinity)
                HStack {
                    Button(original ? "适应窗口" : "原始大小") { original.toggle() }
                    Button("复制图片") {
                        NSPasteboard.general.clearContents()
                        NSPasteboard.general.writeObjects([picture])
                    }
                    Spacer()
                    Button("关闭") { dismiss() }.keyboardShortcut(.cancelAction)
                }
            } else {
                Text("无法显示这张图片")
                Button("关闭") { dismiss() }.keyboardShortcut(.cancelAction)
            }
        }.padding().frame(width:740,height:500)
    }
}

struct ToolDetail: View {
    @Environment(\.chatStyle) private var style
    let tool: Invocation
    let report: ReplyWork?
    let fetching: Bool
    let fetch: () -> Void

    let details: Bool
    let toggle: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            Button(action: toggle) {
                HStack(alignment: .firstTextBaseline, spacing: 7) {
                    let failed = tool.state == "error" || report?.state == .failed || report?.state == .timedOut
                    Image(systemName:failed ? "xmark.circle" : tool.state == "done" ? "checkmark" : "clock")
                        .foregroundStyle(failed ? style.danger : style.muted)
                    Text(verbatim: tool.name).font(.system(size: 12, weight: .medium, design: .monospaced))
                    if let report { Text(report.state.label).foregroundStyle(report.state.color(style)) }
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
                if let report { WorkDetails(item:report,status:report.state,showCommand:false) }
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
                MarkdownProse(paragraphs:[.init(text:text,literal:true)],style:style)
                    .fixedSize(horizontal:true, vertical:true)
                    .padding(12)
            }
        }.background(style.code, in: RoundedRectangle(cornerRadius: 9))
            .overlay(RoundedRectangle(cornerRadius: 9).strokeBorder(style.outline.opacity(0.7)))
    }
}

struct MarkdownText: View, Equatable {
    let text: String
    var width: CGFloat? = nil
    @State private var selection = MarkdownSelection()

    static func == (lhs: Self, rhs: Self) -> Bool { lhs.text == rhs.text && lhs.width == rhs.width }

    private enum Section: Equatable {
        case prose([MarkdownProse.Paragraph])
        case code(String,String)
        case table(MarkdownTable)
        case quote(String)
        case rule
    }

    // Only blocks with their own decoration or horizontal scrolling need a
    // separate view. Keep headings, paragraphs and lists together.
    private var sections: [Section] {
        var result: [Section] = []
        var prose: [MarkdownProse.Paragraph] = []
        func flush() {
            if !prose.isEmpty { result.append(.prose(prose)); prose = [] }
        }
        for block in MarkdownBlock.parse(text) {
            switch block {
            case .text(let text): prose.append(.init(text:text))
            case .heading(let level,let title): prose.append(.init(text:title,level:level))
            case .list(let items):
                for (index,item) in items.enumerated() {
                    prose.append(.init(text:item.body,marker:item.marker,indent:item.indent,gap:index == 0 ? 13 : 6))
                }
            case .code(let language,let code): flush(); result.append(.code(language,code))
            case .quote(let text): flush(); result.append(.quote(text))
            case .table(let table): flush(); result.append(.table(table))
            case .rule: flush(); result.append(.rule)
            }
        }
        flush()
        return result
    }

    var body: some View {
        let parts = sections
        VStack(alignment:.leading, spacing:13) {
            ForEach(parts.indices, id:\.self) { index in
                SectionView(section:parts[index], width:width).equatable()
            }
        }.environment(\.markdownSelection,selection)
    }

    private struct SectionView: View, Equatable {
        static func == (lhs: Self, rhs: Self) -> Bool { lhs.section == rhs.section && lhs.width == rhs.width }
        @Environment(\.chatStyle) private var style
        let section: Section
        let width: CGFloat?

        var body: some View {
            switch section {
            case .prose(let paragraphs):
                MarkdownProse(paragraphs:paragraphs,style:style).fixedSize(horizontal:false,vertical:true)
            case .quote(let text):
                MarkdownProse(paragraphs:[.init(text:text,quote:true)],style:style)
                    .fixedSize(horizontal:false,vertical:true)
                    .padding(.leading,12)
                    .overlay(alignment:.leading) { Capsule().fill(style.accent.opacity(0.6)).frame(width:3).allowsHitTesting(false) }
            case .rule:
                style.line.frame(height:1)
            case .code(let language,let text):
                CodeBlock(text:text,title:language.or("代码"))
            case .table(let table):
                MarkdownTableView(table:table,width:width)
            }
        }
    }
}

private struct MarkdownTableView: View {
    @Environment(\.chatStyle) private var style
    let table: MarkdownTable
    let width: CGFloat?
    @State private var available: CGFloat = 0

    var body: some View {
        let viewport = width ?? available
        let widths = table.widths(available: viewport, pointSize: style.tableSize, monospaced: style.mono)
        let total = widths.reduce(0, +)
        let border = RoundedRectangle(cornerRadius: 7, style: .continuous)
        let grid = NativeMarkdownTable(table: table, widths: widths, style: style).equatable()
            .frame(width: total)
        Group {
            if total > viewport + 0.5 {
                ScrollView(.horizontal) { grid }
                    .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                grid
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .onGeometryChange(for: CGFloat.self) { width ?? $0.size.width } action: { measured in
            if width == nil { available = measured }
        }
        .clipShape(border)
        .overlay(border.strokeBorder(style.line).allowsHitTesting(false))
    }
}
