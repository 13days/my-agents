import SwiftUI
import AppKit

final class AppDelegate: NSObject, NSApplicationDelegate {
    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        NSApp.activate()
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
}

#if !WINDOW_CHECKS
@main
#endif
struct MyAgentsApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var store = Workspace()
    @AppStorage("appearance") private var appearance = "system"
    @AppStorage("dockUnread") private var dockUnread = false

    var body: some Scene {
        Window("My Agents", id: "workspace") {
            MainWindow(store: store)
                .onChange(of: dockUnread ? store.unread.count : 0, initial:true) { _, count in
                    NSApp.dockTile.badgeLabel = count > 0 ? String(count) : nil
                }
                .onReceive(NotificationCenter.default.publisher(for:NSApplication.didResignActiveNotification)) { _ in
                    store.leaveConversation()
                }
                .onReceive(NotificationCenter.default.publisher(for:NSApplication.didBecomeActiveNotification)) { _ in
                    store.viewConversation(store.activeChat)
                }
                .preferredColorScheme(appearance == "system" ? nil : appearance == "dark" ? .dark : .light)
                .task { await store.start() }
        }
        .defaultSize(width: 1170, height: 800)
        .windowStyle(.hiddenTitleBar)
        .commands { ChatCommands(store:store) }
        Settings {
            SettingsTabs(store:store)
                .preferredColorScheme(appearance == "system" ? nil : appearance == "dark" ? .dark : .light)
        }
    }
}

struct SettingsTabs: View {
    let store: Workspace
    @AppStorage("dockUnread") private var dockUnread = false
    var body: some View {
        TabView {
            Form {
                Section("聊天外观") {
                    LabeledContent("智能体打开方式") { Label("聊天", systemImage: "bubble.left") }
                    ReadingSettings()
                }
                Section("客户端与本机服务") {
                    Toggle("在程序坞显示未读会话数",isOn:$dockUnread)
                    LabeledContent("客户端版本", value: ClientVersion.current.details).textSelection(.enabled)
                    LabeledContent("本机面板", value: store.panel.endpoint.base.absoluteString)
                    LabeledContent("服务提交", value: store.build.or("未连接"))
                    LabeledContent("连接状态", value: store.connected ? "已连接" : "未连接")
                    HStack {
                        Button("重新连接") { Task { await store.reload() } }
                        Button("打开面板设置") { NSWorkspace.shared.open(store.panel.endpoint.base) }
                    }
                    Text("客户端与网页共用本机服务。退出客户端后，运行中的任务仍会继续。")
                        .foregroundStyle(.secondary).font(.callout)
                }
            }.formStyle(.grouped)
            .tabItem { Label("通用",systemImage:"gearshape") }
            ShortcutSettings(map:store.shortcuts)
                .tabItem { Label("快捷键",systemImage:"keyboard") }
        }
        .frame(width:590, height:590)
    }
}

struct MainWindow: View {
    @Bindable var store: Workspace
    @Environment(\.colorScheme) private var scheme
    @AppStorage("proseSize") private var size = 14
    @AppStorage("monospaced") private var mono = true
    @AppStorage("columnWidth") private var width = "wide"
    @AppStorage("transparentBackground") private var transparent = false
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @State private var sidebar = true

    var body: some View {
        let style = ChatStyle(dark: scheme == .dark, points: size, mono: mono, width: width,
                              transparent: transparent && !reduceTransparency)
        let chat = store.selected
        HSplitView {
            if sidebar {
                Library(store: store)
                    .frame(minWidth: 232, idealWidth: 264, maxWidth: 286)
                    .ignoresSafeArea(.container, edges: .top)
            }
            GeometryReader { area in
                if let side = store.side, area.size.width >= 856 {
                    HSplitView {
                        ChatPane(store:store,chat:chat,sidebar:$sidebar).frame(minWidth:420)
                        ChatPane(store:store,chat:side,sidebar:$sidebar).frame(minWidth:420)
                    }
                } else {
                    ChatPane(store:store,chat:store.activeChat,sidebar:$sidebar, compact:store.side != nil)
                }
            }
            .frame(minWidth: 450)
            .background(style.pane)
            .ignoresSafeArea(.container, edges: .top)
        }
        .ignoresSafeArea(.container, edges: .top)
        .frame(minWidth: 820, minHeight: 560)
        .background(style.pane)
        .background(WindowBackground(style:style).ignoresSafeArea())
        .foregroundStyle(style.ink)
        .tint(style.accent)
        .environment(\.chatStyle, style)
        .navigationTitle(chat.isNew ? "My Agents" : chat.row.title)
        .onChange(of: store.focusSearch) { sidebar = true }
        .sheet(isPresented:$store.showingSwitcher) { SessionSwitcher(store:store) }
        .sheet(item:$store.renaming) { row in
            RenameSheet(store:store, row:row)
        }
        .background(CommandScope(store:store))
    }
}

@MainActor @ViewBuilder
func rowActions(_ row: SessionRow, _ store: Workspace) -> some View {
    Button(row.pin > 0 ? "取消置顶" : "置顶", systemImage: "pin") {
        Task { await store.update(row, action: "pin", value: row.pin == 0) }
    }.keyboardShortcut(store.shortcuts.primary(.pin))
    Button(row.favorite ? "取消收藏" : "收藏", systemImage: "star") {
        Task { await store.update(row, action: "favorite", value: !row.favorite) }
    }.keyboardShortcut(store.shortcuts.primary(.favorite))
    Button("重命名…", systemImage: "pencil") { store.rename(row) }
        .keyboardShortcut(store.shortcuts.primary(.rename))
    if !row.projectScope.path.isEmpty {
        Button("只看此项目",systemImage:"line.3.horizontal.decrease.circle") {
            store.search = ""; store.filter = "全部"; store.engineFilter = ""; store.projectFilter = row.projectScope
        }
    }
    if store.side?.row.id == row.id {
        Button("移到主窗格",systemImage:"arrow.up.left.and.arrow.down.right") { store.promoteSide() }
    } else if store.selected.row.id != row.id {
        Button("在右侧打开",systemImage:"rectangle.split.2x1") { store.select(row,beside:true) }
    }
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

private struct ChatPane: View {
    let store: Workspace
    let chat: ThreadState
    @Binding var sidebar: Bool
    var compact = false
    @Environment(\.chatStyle) private var style
    @State private var stopTarget: StopTarget?

    var body: some View {
        GeometryReader { pane in
            let welcome = chat.isNew && chat.history.isEmpty
            let column = ChatColumn(viewport: pane.size.width, limit: style.column, welcome: welcome)
            VStack(spacing: 0) {
                if store.side === chat && !compact {
                    SideHeader(store:store,chat:chat)
                } else {
                    WindowHeader(store:store,chat:chat,sidebar:$sidebar)
                }
                if !store.failure.isEmpty {
                    Notice(text: store.failure, button: "重连") { Task { await store.reload() } }
                }
                if welcome {
                    Spacer(minLength: 18)
                    Welcome(store: store, chat: chat)
                    Spacer().frame(height: 18)
                } else {
                    Transcript(store: store, chat: chat, column: column).id(ObjectIdentifier(chat))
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
                    .chatColumn(column)
                    .padding(.top, welcome ? 0 : 8).padding(.bottom, welcome ? 0 : 8)
                if welcome {
                    QuickFolders(store: store, chat: chat).chatColumn(column)
                    Spacer(minLength: 20)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .id(ObjectIdentifier(chat))
        .background(style.pane)
        .simultaneousGesture(TapGesture().onEnded {
            if !compact { store.viewConversation(chat) }
        })
        .alert("停止当前任务？", isPresented: Binding(get: {stopTarget != nil}, set: { if !$0 { stopTarget = nil } })) {
            Button("取消", role: .cancel) {}
            Button("停止", role: .destructive) {
                if let target = stopTarget {
                    Task { await store.stop(target, in: chat) }
                }
            }
        } message: { Text("会中断该对话正在执行的任务。已完成的操作不会撤销。") }
    }

}
