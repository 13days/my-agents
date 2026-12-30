import SwiftUI

private struct DragRegion: NSViewRepresentable {
    final class Region: NSView {
        override func mouseDown(with event: NSEvent) {
            if event.clickCount == 2 { window?.performZoom(nil) }
            else { window?.performDrag(with: event) }
        }
    }
    func makeNSView(context: Context) -> Region { Region() }
    func updateNSView(_ view: Region, context: Context) {}
}

struct WindowHeader: View {
    let store: Workspace
    let chat: ThreadState
    @Binding var sidebar: Bool
    @Environment(\.chatStyle) private var style
    @State private var appearance = false

    var body: some View {
        HStack(spacing: 5) {
            Button { sidebar.toggle() } label: {
                Image(systemName: "sidebar.left").font(.system(size: 15))
            }.help("切换侧栏").accessibilityLabel("切换侧栏")
            if !sidebar {
                Button { store.compose() } label: { Image(systemName: "square.and.pencil") }
                    .help(store.shortcuts.hint("新建会话", .newChat))
            }
            HStack(spacing: 7) {
                if !chat.isNew {
                    Image(systemName: store.engine(chat.row.engine).symbol)
                        .foregroundStyle(style.engineColor(chat.row.engine))
                }
                Text(chat.isNew ? "新对话" : chat.row.title).lineLimit(1)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(style.ink)
                    .conversationTitle(chat.row, store:store)
            }
            .padding(.leading, 6)
            .layoutPriority(1)
            Spacer(minLength: 12)
            if store.side === chat {
                SideButtons(store:store)
            } else if !chat.isNew {
                Button { Task { await store.update(chat.row, action: "favorite", value: !chat.row.favorite) } } label: {
                    Image(systemName: chat.row.favorite ? "star.fill" : "star")
                        .foregroundStyle(chat.row.favorite ? Color.orange : style.muted)
                }.help(chat.row.favorite ? "取消收藏" : "收藏对话")
            }
            Button { Task { await store.reload() } } label: {
                Image(systemName: "arrow.clockwise")
            }.disabled(store.loading).help(store.shortcuts.hint("刷新",.refresh))
            Button { appearance.toggle() } label: { Image(systemName: "textformat.size") }
                .help("聊天外观").accessibilityLabel("聊天外观")
                .popover(isPresented: $appearance, arrowEdge: .bottom) {
                    Form { ReadingSettings() }.formStyle(.grouped)
                        .frame(width: 350, height: 336).buttonStyle(.automatic)
                }
            Menu {
                Button("快速打开会话…") { store.showingSwitcher = true }
                Button("后退到上次浏览的会话") { store.travel(.previous) }.disabled(!store.canTravel(.previous))
                Button("前进") { store.travel(.next) }.disabled(!store.canTravel(.next))
                Divider()
                if !chat.isNew {
                    rowActions(chat.row, store)
                    Button("查找本次对话中的提问") { chat.findSignal.toggle() }
                    Button("搜索提问和回复…") { chat.searchingMessages = true }
                    Button(chat.exporting ? "正在导出…" : "导出对话为 Markdown…") { store.exportMarkdown(chat) }
                        .disabled(chat.active || chat.exporting)
                    Divider()
                }
                Button("在浏览器中打开") {
                    var url = store.panel.endpoint.base
                    if !chat.isNew { url.append(path: "sessions/\(chat.row.id)") }
                    NSWorkspace.shared.open(url)
                }
                SettingsLink { Text("设置…") }
            } label: {
                Image(systemName: "ellipsis").foregroundStyle(style.muted).frame(width: 26, height: 26)
            }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().help("更多")
        }
        .buttonStyle(QuietButton())
        .padding(.leading, sidebar ? 12 : 86).padding(.trailing, 12)
        .frame(height: 48)
        .background(DragRegion())
        .background(style.header)
        .overlay(alignment: .bottom) { style.line.frame(height: 1) }
    }
}

struct ClientVersion {
    static let current = ClientVersion(info: Bundle.main.infoDictionary ?? [:])
    let label: String
    let details: String

    init(info: [String:Any]) {
        let version = (info["CFBundleShortVersionString"] as? String)?.trimmed ?? ""
        let build = (info["CFBundleVersion"] as? String)?.trimmed ?? ""
        label = version.isEmpty ? "开发版" : "v\(version)"
        details = version.or("开发版") + (build.isEmpty ? "" : "（构建 \(build)）")
    }
}

struct LibraryTitle: View {
    @Environment(\.chatStyle) private var style
    var version: ClientVersion = .current

    var body: some View {
        let title = Text("My Agents").font(.system(size:14,weight:.semibold)).foregroundStyle(style.ink)
        let number = Text(verbatim:version.label).font(.system(size:11)).monospacedDigit().foregroundStyle(style.muted)
        ViewThatFits(in:.horizontal) {
            HStack(alignment:.firstTextBaseline,spacing:6) { title; number }.fixedSize()
            VStack(alignment:.leading,spacing:1) { title; number }.fixedSize()
        }
        .help("客户端版本 \(version.details)")
        .accessibilityElement(children:.ignore)
        .accessibilityLabel("My Agents，客户端版本 \(version.details)")
    }
}

struct Library: View {
    @Bindable var store: Workspace
    @Environment(\.chatStyle) private var style
    @FocusState private var searching: Bool

    var body: some View {
        let rows = store.filtered
        let running = store.scopedRows.filter(\.running).count
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                LibraryTitle()
                Spacer(minLength: 4)
                Button { store.compose() } label: { Image(systemName: "square.and.pencil").font(.system(size: 15)) }
                    .buttonStyle(QuietButton()).help(store.shortcuts.hint("新建会话",.newChat)).accessibilityLabel("新建对话")
            }
            .padding(.leading, 88).padding(.trailing, 10).frame(height: 48)
            .background(DragRegion())

            HStack(spacing: 7) {
                Image(systemName: "magnifyingglass").foregroundStyle(style.faint)
                TextField("", text: $store.search, prompt: Text("搜索会话或项目").foregroundColor(style.faint))
                    .textFieldStyle(.plain).focused($searching).accessibilityLabel("搜索会话或项目")
                    .onExitCommand { store.search = ""; searching = false }
                if store.search.isEmpty {
                    Text(store.shortcuts[.search].first?.label ?? "").font(.system(size: 11)).foregroundStyle(style.faint)
                } else {
                    Button { store.search = "" } label: { Image(systemName: "xmark.circle.fill") }
                        .buttonStyle(.plain).foregroundStyle(style.muted).help("清除搜索")
                }
            }
            .font(.system(size: 12.5))
            .padding(.horizontal, 10).frame(height: 31)
            .background(style.hover, in: RoundedRectangle(cornerRadius: 7))
            .overlay(RoundedRectangle(cornerRadius: 7).strokeBorder(searching ? style.accent : style.line))
            .padding(.horizontal, 12).padding(.top, 4)
            HStack(spacing: 4) {
                ForEach(["全部", "运行中", "收藏"], id: \.self) { filter in
                    let selected = store.filter == filter
                    Button { store.filter = filter } label: {
                        HStack(spacing: 4) {
                            Text(filter)
                            if filter == "运行中" && running > 0 {
                                Text("\(running)").monospacedDigit().foregroundStyle(style.accent)
                            }
                        }.font(.system(size: 12, weight: selected ? .semibold : .regular))
                            .foregroundStyle(selected ? style.ink : style.muted)
                            .padding(.horizontal, 8).frame(height: 33)
                            .overlay(alignment:.bottom) {
                                if selected { Capsule().fill(style.accent).frame(height: 2) }
                            }
                            .contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityAddTraits(selected ? .isSelected : [])
                }
                Spacer(minLength: 0)
                scopeMenu
            }
            .padding(.horizontal, 11).padding(.top, 6)
            .background(alignment: .bottom) { style.line.frame(height: 1) }
            if store.projectFilter != nil || !store.engineFilter.isEmpty {
                HStack {
                    Text(verbatim:[store.projectFilter?.label,store.engineFilter.isEmpty ? nil : store.engine(store.engineFilter).label]
                        .compactMap{$0}.joined(separator:" · ")).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength:4)
                    Button { store.projectFilter = nil; store.engineFilter = "" } label: {
                        Image(systemName:"xmark.circle.fill")
                    }.buttonStyle(.plain).help("清除项目和引擎筛选")
                }.font(.caption).foregroundStyle(style.accent).padding(.horizontal,17).padding(.top,8)
            }
            if rows.isEmpty {
                Spacer()
                if store.loading { ProgressView().controlSize(.small) }
                else { Text(store.search.isEmpty ? "暂无会话" : "没有匹配的会话").foregroundStyle(style.muted) }
                Spacer()
            } else {
                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(alignment: .leading, spacing: 2) {
                            section(.pinned, symbol: "pin", rows: rows.filter { $0.group == .pinned })
                            section(.recent, symbol: "clock", rows: rows.filter { $0.group == .recent })
                        }.padding(.horizontal, 8).padding(.bottom, 10)
                    }
                    .scrollIndicators(.automatic)
                    .onChange(of: store.activeChat.row.id, initial: true) { _, id in
                        if !id.isEmpty { proxy.scrollTo(id) }
                    }
                }
            }
            style.line.frame(height: 1)
            HStack(spacing: 8) {
                Circle().fill(store.connected ? style.good : store.loading ? .orange : style.danger)
                    .frame(width: 7,height: 7)
                Text(store.connected ? "本机已连接" : store.loading ? "正在连接" : "未连接")
                    .font(.system(size: 12)).foregroundStyle(style.muted)
                Spacer()
                if store.loading { ProgressView().controlSize(.mini) }
                SettingsLink { Image(systemName: "gearshape").font(.system(size: 14)) }
                    .buttonStyle(QuietButton()).help("设置 ⌘,")
            }.padding(.leading, 18).padding(.trailing, 10).frame(height: 42)
        }
        .frame(maxHeight: .infinity).background(style.sidebar)
        .onChange(of: store.focusSearch) { searching = true }
    }

    private var scopeMenu: some View {
        Menu {
            Button("打开未读回复（\(store.unread.count)）") { store.showUnread() }.disabled(store.unread.isEmpty)
            Button("全部标为已读") { store.markAllRead() }.disabled(store.unread.isEmpty)
            Divider()
            Picker("项目",selection:$store.projectFilter) {
                Text("所有项目").tag(ProjectScope?.none)
                ForEach(store.scopes,id:\.self) { project in
                    Text(verbatim:project.path + (project.machine == "local" ? "" : " · " + project.machine))
                        .tag(Optional(project))
                }
            }.pickerStyle(.menu)
            Picker("智能体",selection:$store.engineFilter) {
                Text("所有智能体").tag("")
                ForEach(Set(store.rows.map(\.engine)).sorted(),id:\.self) { id in
                    Text(verbatim:store.engine(id).label).tag(id)
                }
            }.pickerStyle(.inline)
        } label: {
            Image(systemName:"line.3.horizontal.decrease.circle").font(.system(size:14))
                .foregroundStyle(store.projectFilter == nil && store.engineFilter.isEmpty ? style.muted : style.accent)
        }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize()
            .help("按项目或智能体筛选").accessibilityLabel("按项目或智能体筛选")
    }

    @ViewBuilder private func section(_ group: SessionGroup, symbol: String, rows: [SessionRow]) -> some View {
        if !rows.isEmpty {
            let closed = store.folded.contains(group)
            Button {
                if closed { store.folded.remove(group) } else { store.folded.insert(group) }
            } label: {
                HStack(spacing: 7) {
                    Image(systemName: symbol).font(.system(size: 10))
                    Text(group.rawValue)
                    Text("\(rows.count)").monospacedDigit().fontWeight(.regular)
                    Spacer()
                    Image(systemName: closed ? "chevron.right" : "chevron.down").font(.system(size: 9))
                }.foregroundStyle(style.faint).font(.system(size: 11.5, weight: .medium))
                    .padding(.horizontal, 10).frame(height: 30).contentShape(Rectangle())
            }.buttonStyle(.plain).padding(.top, 7)
            if !closed {
                ForEach(rows) { row in
                    LibraryRow(store:store, row:row).id(row.id)
                }
            }
        }
    }
}

struct LibraryRow: View {
    let store: Workspace
    let row: SessionRow
    @State private var hover = false
    @Environment(\.chatStyle) private var style

    var body: some View {
        // Lazy sections can retain their rows across focus changes. Observe
        // the active session here so the old and new rows update together.
        let row = store.rows.first(where: { $0.id == self.row.id }) ?? self.row
        let selected = row.id == store.activeChat.row.id
        let unread = store.unread.contains(row.id)
        let engine = store.engine(row.engine)
        Button { store.select(row) } label: {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: engine.symbol).font(.system(size: 12.5, weight: .medium))
                    .foregroundStyle(style.engineColor(row.engine)).frame(width: 16, height: 17)
                    .help(engine.label)
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 5) {
                        Text(row.title).font(.system(size: 13, weight: selected ? .semibold : .regular))
                            .foregroundStyle(selected ? style.strong : style.ink).lineLimit(1)
                            .conversationTitle(row,store:store)
                        Spacer(minLength: 0)
                        if row.running {
                            SessionRunningIndicator(backgroundOnly:store.isBackgroundOnly(row),unread:unread)
                        } else if unread {
                            Circle().fill(style.accent).frame(width:7,height:7)
                                .frame(width:14,height:14)
                                .help("有新回复").accessibilityLabel("有新回复")
                        }
                    }
                    HStack(spacing: 4) {
                        Image(systemName: row.favorite ? "star.fill" : "folder")
                            .foregroundStyle(row.favorite ? .orange : style.faint)
                            .font(.system(size: 10))
                        Text(row.folder).lineLimit(1).truncationMode(.middle)
                        Spacer()
                        if row.last > 0 {
                            let date = Date(timeIntervalSince1970: row.last / 1000)
                            Text(date, format: Calendar.current.isDateInToday(date) ? .dateTime.hour().minute() : .dateTime.month(.defaultDigits).day())
                                .monospacedDigit()
                        }
                    }.font(.system(size: 11)).foregroundStyle(selected ? style.muted : style.faint)
                }
            }
            .padding(.horizontal, 10).padding(.vertical, 7)
            .background(selected ? style.selected : hover ? style.hover : .clear, in: RoundedRectangle(cornerRadius: 7))
            .overlay(alignment: .leading) {
                if selected { Capsule().fill(style.accent).frame(width: 2, height: 24) }
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain).onHover { hover = $0 }.help(row.title)
        .contextMenu {
            rowActions(row, store)
        }
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

struct SessionRunningIndicator: View {
    @Environment(\.chatStyle) private var style
    let backgroundOnly: Bool
    let unread: Bool

    var body: some View {
        let label = (backgroundOnly ? "主流程已结束，后台任务运行中" : "运行中") + (unread ? "，有未读回复" : "")
        HStack(spacing:3) {
            if backgroundOnly {
                Image(systemName:"bolt.fill")
                    .font(.system(size:12,weight:.medium))
                    .foregroundStyle(style.color(0xF0BD58,0x995900))
                    .frame(width:11,height:14)
            }
            RunningRing(label:label)
        }
        .fixedSize()
        .accessibilityElement(children:.ignore).accessibilityLabel(label).help(label)
    }
}

struct RunningRing: View {
    @Environment(\.chatStyle) private var style
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var tint: Color? = nil
    var label = "运行中"

    var body: some View {
        RingLayer(color: NSColor(tint ?? style.accent), animate: !reduceMotion)
            .frame(width:14,height:14)
            .accessibilityElement().accessibilityLabel(label).help(label)
    }
}

/// Only the foreground arc moves. The compositor keeps its phase through
/// window updates and scrolling, without invalidating the SwiftUI hierarchy.
private struct RingLayer: NSViewRepresentable {
    let color: NSColor
    let animate: Bool

    final class Ring: NSView {
        private let track = CAShapeLayer()
        private let arc = CAShapeLayer()
        private var spinning = false

        override init(frame:NSRect) {
            super.init(frame:frame)
            wantsLayer = true
            for stroke in [track,arc] {
                stroke.frame = CGRect(x:0,y:0,width:14,height:14)
                stroke.path = CGPath(ellipseIn:CGRect(x:1,y:1,width:12,height:12),transform:nil)
                stroke.lineWidth = 1.6
                stroke.lineCap = .round
                stroke.fillColor = nil
                layer?.addSublayer(stroke)
            }
            track.opacity = 0.23
            arc.strokeEnd = 0.67
        }

        required init?(coder: NSCoder) { nil }
        override func hitTest(_ point:NSPoint) -> NSView? { nil }

        func configure(_ color:NSColor, animate:Bool) {
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            track.strokeColor = color.cgColor
            arc.strokeColor = color.cgColor
            CATransaction.commit()
            spinning = animate
            sync()
        }

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            sync()
        }

        private func sync() {
            guard spinning, window != nil else {
                arc.removeAnimation(forKey:"spin")
                return
            }
            guard arc.animation(forKey:"spin") == nil else { return }
            let animation = CABasicAnimation(keyPath:"transform.rotation.z")
            animation.fromValue = 0
            animation.toValue = -2 * Double.pi
            animation.duration = 1
            animation.repeatCount = .infinity
            animation.timingFunction = CAMediaTimingFunction(name:.linear)
            animation.preferredFrameRateRange = CAFrameRateRange(minimum:60, maximum:120, preferred:120)
            arc.add(animation,forKey:"spin")
        }
    }

    func makeNSView(context:Context) -> Ring { Ring(frame:NSRect(x:0,y:0,width:14,height:14)) }
    func updateNSView(_ view:Ring, context:Context) { view.configure(color,animate:animate) }
}
