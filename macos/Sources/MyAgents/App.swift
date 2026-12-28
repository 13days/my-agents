import SwiftUI
import AppKit

extension Color {
    static let iris = Color(red: 0.36, green: 0.36, blue: 0.88)
    static let surface = Color(nsColor: .textBackgroundColor)
}

extension Engine {
    var tint: Color {
        switch id {
        case "claude": return Color(red: 0.85, green: 0.44, blue: 0.26)
        case "codex": return .teal
        default: return .iris
        }
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        NSApp.activate()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

@main
struct MyAgentsApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var store = Workspace()
    @AppStorage("appearance") private var appearance = "system"

    var body: some Scene {
        Window("My Agents", id: "workspace") {
            MainWindow(store: store)
                .preferredColorScheme(appearance == "system" ? nil : appearance == "dark" ? .dark : .light)
                .task { await store.start() }
        }
        .defaultSize(width: 1170, height: 800)
        .windowToolbarStyle(.unified)
        .commands {
            CommandGroup(replacing: .newItem) {
                Button("新建对话") { store.compose() }.keyboardShortcut("n")
                Button("选择项目…") { store.compose(); store.directoryPicker(store.selected) }.keyboardShortcut("o")
            }
            CommandGroup(after: .toolbar) {
                Button("搜索会话") { store.focusSearch.toggle() }.keyboardShortcut("k")
                Button("刷新") { Task { await store.reload() } }.keyboardShortcut("r")
                Divider()
                Button("在浏览器中打开面板") { NSWorkspace.shared.open(store.panel.endpoint.base) }
            }
        }
        Settings {
            Form {
                Picker("外观", selection: $appearance) {
                    Text("跟随系统").tag("system")
                    Text("浅色").tag("light")
                    Text("深色").tag("dark")
                }.pickerStyle(.segmented)
                LabeledContent("本机面板", value: store.panel.endpoint.base.absoluteString)
                LabeledContent("服务版本", value: store.build.or("未连接"))
                LabeledContent("连接状态", value: store.connected ? "已连接" : "未连接")
                HStack {
                    Button("重新连接") { Task { await store.reload() } }
                    Button("打开面板设置") { NSWorkspace.shared.open(store.panel.endpoint.base) }
                }
                Text("客户端与网页共用本机服务。退出客户端后，运行中的任务仍会继续。")
                    .foregroundStyle(.secondary).font(.callout)
            }.formStyle(.grouped).frame(width: 440, height: 302)
        }
    }
}

struct MainWindow: View {
    @Bindable var store: Workspace
    @State private var visibility: NavigationSplitViewVisibility = .all
    @State private var rename: SessionRow?
    @State private var name = ""
    @State private var stopTarget: StopTarget?

    var body: some View {
        NavigationSplitView(columnVisibility: $visibility) {
            Library(store: store, rename: edit)
                .navigationSplitViewColumnWidth(min: 250, ideal: 285, max: 400)
        } detail: {
            let chat = store.selected
            VStack(spacing: 0) {
                if !store.failure.isEmpty {
                    Notice(text: store.failure, button: "重连") { Task { await store.reload() } }
                }
                if chat.isNew && chat.history.isEmpty {
                    Spacer(minLength: 18)
                    Welcome(store: store, chat: chat)
                    Spacer().frame(height: 25)
                } else {
                    Transcript(store: store, chat: chat).id(ObjectIdentifier(chat))
                }
                if !chat.error.isEmpty {
                    Notice(text: chat.error, button: chat.awaitingReceipt ? "核对回执" : "关闭") {
                        if chat.awaitingReceipt { Task { await store.checkReceipt(chat) } }
                        else { chat.error = "" }
                    }
                }
                if let approval = chat.permission { PermissionBar(store: store, chat: chat, permission: approval) }
                Composer(store: store, chat: chat, stop: { stopTarget = $0 })
                    .id(ObjectIdentifier(chat))
                    .frame(maxWidth: chat.isNew ? 700 : 900)
                    .padding(.horizontal, 26).padding(.bottom, chat.isNew ? 0 : 18)
                if chat.isNew && chat.history.isEmpty {
                    QuickFolders(store: store, chat: chat)
                    Spacer(minLength: 20)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(Color.surface)
            .navigationTitle(chat.isNew ? "My Agents" : chat.row.title)
            .navigationSubtitle(chat.isNew ? "" : [store.engine(chat.row.engine).label,chat.row.folder,chat.row.branch].filter { !$0.isEmpty }.joined(separator: "  ·  "))
            .toolbar {
                ToolbarItemGroup(placement: .primaryAction) {
                    if !chat.isNew {
                        Button { Task { await store.update(chat.row, action: "favorite", value: !chat.row.favorite) } } label: {
                            Image(systemName: chat.row.favorite ? "star.fill" : "star")
                                .foregroundStyle(chat.row.favorite ? Color.orange : .secondary)
                        }.help("收藏对话")
                    }
                    Button { Task { await store.reload() } } label: {
                        Image(systemName: "arrow.clockwise")
                    }.help("刷新 ⌘R").disabled(store.loading)
                    Menu {
                        if !chat.isNew {
                            rowActions(chat.row, store, edit)
                            Divider()
                        }
                        Button("在浏览器中打开") {
                            var url = store.panel.endpoint.base
                            if !chat.isNew { url.append(path: "sessions/\(chat.row.id)") }
                            NSWorkspace.shared.open(url)
                        }
                        SettingsLink { Text("设置…") }
                    } label: { Image(systemName: "ellipsis.circle") }
                    .menuIndicator(.hidden)
                }
            }
        }
        .frame(minWidth: 820, minHeight: 560)
        .tint(.iris)
        .onChange(of: store.focusSearch) { visibility = .all }
        .alert("重命名对话", isPresented: Binding(get: {rename != nil}, set: { if !$0 { rename = nil } })) {
            TextField("标题", text: $name)
            Button("取消", role: .cancel) {}
            Button("保存") {
                if let item = rename {
                    let title = name.trimmed
                    Task { await store.update(item, action: "rename", value: title) }
                }
            }.disabled(name.trimmed.isEmpty)
        }
        .alert("停止当前任务？", isPresented: Binding(get: {stopTarget != nil}, set: { if !$0 { stopTarget = nil } })) {
            Button("取消", role: .cancel) {}
            Button("停止", role: .destructive) {
                if let target = stopTarget {
                    let chat = store.selected
                    Task { await store.stop(target, in: chat) }
                }
            }
        } message: { Text("会中断该对话正在执行的任务。已完成的操作不会撤销。") }
    }

    func edit(_ row: SessionRow) { name = row.title; rename = row }
}

@MainActor @ViewBuilder
func rowActions(_ row: SessionRow, _ store: Workspace, _ edit: @escaping (SessionRow) -> Void) -> some View {
    Button(row.pin > 0 ? "取消置顶" : "置顶", systemImage: "pin") {
        Task { await store.update(row, action: "pin", value: row.pin == 0) }
    }
    Button(row.favorite ? "取消收藏" : "收藏", systemImage: "star") {
        Task { await store.update(row, action: "favorite", value: !row.favorite) }
    }
    Button("重命名…", systemImage: "pencil") { edit(row) }
    if row.machine == "local" && !row.cwd.isEmpty {
        Button("在此项目新建对话", systemImage: "square.and.pencil") { store.compose(in: row.cwd) }
        Button("在访达中打开", systemImage: "folder") { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: row.cwd)]) }
    }
}

struct Notice: View {
    let text: String
    let button: String
    let action: () -> Void
    var body: some View {
        HStack {
            Image(systemName: "exclamationmark.triangle").foregroundStyle(.orange)
            Text(text).lineLimit(3).textSelection(.enabled)
            Spacer()
            Button(button, action: action)
        }.font(.callout).padding(10).background(.orange.opacity(0.09))
    }
}

struct Library: View {
    @Bindable var store: Workspace
    var rename: (SessionRow) -> Void
    @FocusState var searching: Bool

    var body: some View {
        VStack(spacing: 12) {
            HStack(spacing: 8) {
                Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 32,height: 32)
                Text("My Agents").font(.system(size: 17, weight: .semibold))
                Spacer()
                Button { store.compose() } label: { Image(systemName: "square.and.pencil").font(.title3) }
                    .buttonStyle(.plain).help("新建对话 ⌘N")
            }.padding(.top, 6)
            HStack {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("搜索会话或项目", text: $store.search).textFieldStyle(.plain).focused($searching)
                if !store.search.isEmpty {
                    Button { store.search = "" } label: { Image(systemName: "xmark.circle.fill") }.buttonStyle(.plain)
                } else { Text("⌘K").font(.caption).foregroundStyle(.secondary) }
            }.padding(.horizontal,10).frame(height:32)
                .background(.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 9))
            HStack(spacing: 3) {
                ForEach(["全部","运行中","收藏"], id: \.self) { filter in
                    let active = filter == store.filter
                    Button { store.filter = filter } label: {
                        Text(filter).font(.callout.weight(active ? .semibold : .regular))
                            .frame(maxWidth: .infinity).frame(height: 25)
                            .foregroundStyle(active ? Color.primary : Color.secondary)
                            .background(active ? Color(nsColor: .controlBackgroundColor) : .clear,
                                        in: RoundedRectangle(cornerRadius: 7))
                            .contentShape(Rectangle())
                    }.buttonStyle(.plain).accessibilityAddTraits(active ? .isSelected : [])
                }
            }.padding(3).background(.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 9))
            let rows = store.filtered
            if rows.isEmpty {
                Spacer()
                if store.loading { ProgressView().controlSize(.small) }
                else { Text(store.search.isEmpty ? "暂无会话" : "没有匹配的会话").foregroundStyle(.secondary) }
                Spacer()
            } else {
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 3) {
                        ForEach(rows) { row in
                            if row.id == rows.first?.id || (row.pin == 0 && rows.first(where: { $0.pin == 0 })?.id == row.id) {
                                Text(row.pin > 0 ? "置顶" : "最近对话").font(.caption.weight(.medium))
                                    .foregroundStyle(.secondary).padding(.leading, 8).padding(.vertical, 5)
                            }
                            LibraryRow(row: row, engine: store.engine(row.engine), selected: row.id == store.selected.row.id) {
                                store.select(row)
                            }
                            .contextMenu { rowActions(row, store, rename) }
                        }
                    }
                }.scrollIndicators(.hidden)
            }
            Divider()
            HStack(spacing: 7) {
                Circle().fill(store.connected ? Color.green : store.loading ? Color.orange : .secondary).frame(width:7,height:7)
                Text(store.connected ? "本机已连接" : store.loading ? "正在连接" : "未连接")
                Spacer()
                if store.loading { ProgressView().controlSize(.mini) }
                Text("\(store.rows.filter(\.running).count) 个运行中").monospacedDigit()
                SettingsLink { Image(systemName: "gearshape") }.buttonStyle(.plain)
            }.font(.callout).foregroundStyle(.secondary).padding(.bottom, 14)
        }.padding(.horizontal, 13)
        .onChange(of: store.focusSearch) { searching = true }
    }
}

struct LibraryRow: View {
    let row: SessionRow
    let engine: Engine
    let selected: Bool
    let action: () -> Void
    @State private var hover = false
    var body: some View {
        Button(action: action) {
            HStack(alignment: .top, spacing: 9) {
                Image(systemName: engine.symbol).font(.system(size: 13,weight: .medium))
                    .foregroundStyle(engine.tint).frame(width: 17,height: 19)
                VStack(alignment: .leading, spacing: 5) {
                    HStack(spacing: 5) {
                        Text(row.title).font(.system(size: 13,weight: selected ? .semibold : .medium))
                            .lineLimit(1).truncationMode(.tail)
                        Spacer(minLength: 1)
                        if row.running { Circle().fill(.green).frame(width: 7,height: 7).help("运行中") }
                    }
                    HStack(spacing: 4) {
                        if row.favorite { Image(systemName: "star.fill").foregroundStyle(.orange) }
                        Text(row.folder).lineLimit(1).truncationMode(.middle)
                        Spacer()
                        if row.last > 0 {
                            let date = Date(timeIntervalSince1970: row.last / 1000)
                            Text(date, format: Calendar.current.isDateInToday(date) ? .dateTime.hour().minute() : .dateTime.month(.defaultDigits).day())
                                .monospacedDigit()
                        }
                    }.font(.caption).foregroundStyle(.secondary)
                }
            }.padding(.horizontal, 9).padding(.vertical, 8)
                .background(selected ? Color.iris.opacity(0.15) : Color.primary.opacity(hover ? 0.055 : 0),
                            in: RoundedRectangle(cornerRadius: 9))
                .contentShape(Rectangle())
        }.buttonStyle(.plain).onHover { hover = $0 }.help(row.title)
    }
}
