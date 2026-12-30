import SwiftUI

extension Workspace {
    func acceptsKey(_ action:ChatCommand, in window:NSWindow) -> Bool {
        guard window.attachedSheet == nil, canPerform(action) else { return false }
        if let input = window.firstResponder as? NSTextView, input.hasMarkedText() { return false }
        // A sidebar or transcript search must never submit a hidden draft.
        return action.group != .input || window.firstResponder is ComposerEditor.Editor
    }

    func canPerform(_ action:ChatCommand) -> Bool {
        let chat = activeChat
        guard renaming == nil, !showingSwitcher, !chat.searchingMessages else { return false }
        switch action {
        case .export: return !chat.isNew && !chat.active && !chat.exporting
        case .rename, .questions, .find: return !chat.isNew
        case .pin, .favorite: return !chat.isNew && connected
        case .unread, .readAll: return !unread.isEmpty
        case .back: return canTravel(.previous)
        case .forward: return canTravel(.next)
        case .switchPane, .closePane: return side != nil
        case .send: return canSubmit(chat)
        case .steer: return chat.active && chat.sideDraft == nil && canSubmit(chat)
        case .refresh: return !loading
        default: return true
        }
    }

    func perform(_ action:ChatCommand) {
        guard canPerform(action) else { return }
        let chat = activeChat
        let row = chat.row
        switch action {
        case .quickOpen: showingSwitcher = true
        case .newChat: compose()
        case .chooseProject: compose(); directoryPicker(selected)
        case .rename: rename(row)
        case .pin: Task { await update(row,action:"pin",value:row.pin == 0) }
        case .favorite: Task { await update(row,action:"favorite",value:!row.favorite) }
        case .export: exportMarkdown(chat)
        case .previous: cycle(.previous)
        case .next: cycle(.next)
        case .unread: showUnread()
        case .readAll: markAllRead()
        case .back: travel(.previous)
        case .forward: travel(.next)
        case .switchPane: switchPane()
        case .closePane: closeSide()
        case .search: focusSearch.toggle()
        case .questions: chat.findSignal.toggle()
        case .find: chat.searchingMessages = true
        case .send: submit(chat)
        case .steer: submit(chat,steer:chat.canSteer)
        case .refresh: Task { await reload() }
        case .web: NSWorkspace.shared.open(panel.endpoint.base)
        }
    }
}

/// Commands need a value that changes with focus as well as the contents
/// of the observable workspace. Never expose a draft to another scene.
struct ChatMenuState: FocusedValueKey, Equatable {
    typealias Value = ChatMenuState
    let bindings: [ChatCommand:KeyChord]
    let enabled: Set<ChatCommand>
    @MainActor init(_ store:Workspace) {
        bindings = store.shortcuts.menu
        enabled = Set(ChatCommand.allCases.filter { store.canPerform($0) })
    }
}

extension FocusedValues {
    var chatMenu: ChatMenuState? {
        get { self[ChatMenuState.self] }
        set { self[ChatMenuState.self] = newValue }
    }
}

struct ChatCommands: Commands {
    let store: Workspace
    @FocusedValue(\.chatMenu) private var state

    private func item(_ action:ChatCommand) -> some View {
        let suffix = [ChatCommand.quickOpen,.chooseProject,.rename,.find,.export].contains(action) ? "…" : ""
        return Button(action.title + suffix) {
            guard let window = store.shortcuts.window, NSApp.keyWindow === window,
                  store.acceptsKey(action,in:window) else { return }
            store.perform(action)
        }
        .keyboardShortcut(state?.bindings[action]?.shortcut)
        .disabled(state?.enabled.contains(action) != true)
    }

    var body: some Commands {
        CommandGroup(replacing:.printItem) { item(.quickOpen) }
        CommandGroup(replacing:.newItem) {
            item(.newChat)
            item(.export)
            item(.chooseProject)
            Divider()
            item(.rename)
            item(.pin)
            item(.favorite)
            Divider()
            item(.previous)
            item(.next)
        }
        CommandGroup(after:.toolbar) {
            item(.unread)
            item(.readAll)
            Divider()
            item(.back)
            item(.forward)
            item(.switchPane)
            item(.closePane)
            Divider()
            item(.search)
            item(.questions)
            item(.find)
            Divider()
            item(.send)
            item(.steer)
            item(.refresh)
            item(.web)
        }
    }
}

/// Only this small view needs to observe changes to command availability
/// when editing a draft. Keep the sidebar and transcript out of that path.
struct CommandScope: View {
    let store: Workspace
    var body: some View {
        WorkspaceKeys(store:store)
            .focusedSceneValue(\.chatMenu, ChatMenuState(store))
    }
}

/// Both bindings use the same workspace responder, including function keys
/// that don't have a modifier. The main menu displays the primary binding.
struct WorkspaceKeys: NSViewRepresentable {
    let store: Workspace

    final class Receiver: NSView {
        weak var store: Workspace?
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            if let window { store?.shortcuts.window = window }
        }
        override func hitTest(_ point: NSPoint) -> NSView? { nil }
        override func performKeyEquivalent(with event: NSEvent) -> Bool {
            guard let store, let window, event.window == nil || event.window === window,
                  KeyChord.isShortcutEvent(event),
                  let key = KeyChord(event:event),
                  let action = store.shortcuts.owner(of:key),
                  store.acceptsKey(action,in:window) else { return false }
            if !event.isARepeat { store.perform(action) }
            return true
        }
    }

    func makeNSView(context: Context) -> Receiver {
        let view = Receiver()
        view.store = store
        return view
    }
    func updateNSView(_ view: Receiver, context: Context) { view.store = store }
}
