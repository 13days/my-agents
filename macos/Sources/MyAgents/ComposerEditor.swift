import SwiftUI

/// Keep paste local to this field. Text, selection, undo and IME composition
/// stay in the native text system. An image never submits a message.
struct ComposerEditor: NSViewRepresentable {
    @Binding var text: String
    @Binding var focused: Bool
    let style: ChatStyle
    let editable: Bool
    let pasteImages: ([ImageInput]) -> Void
    let handleKey: (KeyEquivalent, NSEvent.ModifierFlags) -> Bool
    let dropFiles: ([URL]) -> Bool

    final class Editor: NSTextView {
        var owner: ComposerEditor?

        override func draggingEntered(_ sender:NSDraggingInfo) -> NSDragOperation {
            if isEditable, sender.draggingPasteboard.availableType(from:[.fileURL]) != nil { return .copy }
            return super.draggingEntered(sender)
        }

        override func performDragOperation(_ sender:NSDraggingInfo) -> Bool {
            let board = sender.draggingPasteboard
            if isEditable, board.availableType(from:[.fileURL]) != nil {
                let urls = board.readObjects(forClasses:[NSURL.self],options:[.urlReadingFileURLsOnly:true]) as? [URL] ?? []
                return owner?.dropFiles(urls) ?? false
            }
            return super.performDragOperation(sender)
        }

        override func didChangeText() {
            super.didChangeText()
            if owner?.text != string { owner?.text = string }
        }

        override func becomeFirstResponder() -> Bool {
            guard super.becomeFirstResponder() else { return false }
            if owner?.focused == false { owner?.focused = true }
            return true
        }

        override func resignFirstResponder() -> Bool {
            guard super.resignFirstResponder() else { return false }
            if owner?.focused == true { owner?.focused = false }
            return true
        }

        override func keyDown(with event: NSEvent) {
            let key: KeyEquivalent?
            switch event.keyCode {
            case 36, 76: key = .return
            case 125: key = .downArrow
            case 126: key = .upArrow
            case 53: key = .escape
            case 48: key = .tab
            default: key = nil
            }
            let modifiers = event.modifierFlags.intersection([.command,.control,.option,.shift])
            if let key, !hasMarkedText(), owner?.handleKey(key,modifiers) == true { return }
            super.keyDown(with:event)
        }

        override func validateUserInterfaceItem(_ item: NSValidatedUserInterfaceItem) -> Bool {
            if item.action == #selector(paste(_:)), isEditable, ImageInput.canPaste(from:.general) { return true }
            return super.validateUserInterfaceItem(item)
        }

        override func paste(_ sender: Any?) {
            guard isEditable else { return }
            if !pastePictures(from:.general) { super.paste(sender) }
        }

        override func readSelection(from board: NSPasteboard) -> Bool {
            guard isEditable else { return false }
            return pastePictures(from:board) || super.readSelection(from:board)
        }

        private func pastePictures(from board: NSPasteboard) -> Bool {
            let inputs = ImageInput.read(board)
            guard !inputs.isEmpty, let owner else { return false }
            owner.pasteImages(inputs)
            return true
        }
    }

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSScrollView()
        scroll.drawsBackground = false
        scroll.hasVerticalScroller = true
        scroll.scrollerStyle = .overlay
        scroll.autohidesScrollers = true
        let field = Editor(frame:.zero)
        field.drawsBackground = false
        field.isRichText = false
        field.importsGraphics = false
        field.registerForDraggedTypes([.fileURL])
        field.allowsUndo = true
        field.isAutomaticQuoteSubstitutionEnabled = false
        field.isAutomaticDashSubstitutionEnabled = false
        field.isAutomaticTextReplacementEnabled = false
        field.isContinuousSpellCheckingEnabled = false
        field.isHorizontallyResizable = false
        field.isVerticallyResizable = true
        field.autoresizingMask = [.width]
        field.textContainerInset = .zero
        field.textContainer?.lineFragmentPadding = 0
        field.textContainer?.widthTracksTextView = true
        field.textContainer?.containerSize = NSSize(width:1,height:CGFloat.greatestFiniteMagnitude)
        scroll.documentView = field
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        guard let field = scroll.documentView as? Editor else { return }
        field.owner = self
        field.isEditable = editable
        let font: NSFont = style.mono ? .monospacedSystemFont(ofSize:style.size,weight:.regular)
                                      : .systemFont(ofSize:style.size)
        if field.font != font { field.font = font }
        let color = NSColor(style.ink)
        if field.textColor != color { field.textColor = color }
        if field.insertionPointColor != color { field.insertionPointColor = color }
        if !field.hasMarkedText(), field.string != text {
            field.string = text
            field.setSelectedRange(NSRange(location:(text as NSString).length,length:0))
            field.undoManager?.removeAllActions(withTarget:field)
        }
        if focused && editable && field.window?.firstResponder !== field {
            DispatchQueue.main.async { [weak field] in
                guard let field, let win = field.window, field.owner?.focused == true,
                      field.isEditable, win.firstResponder !== field else { return }
                win.makeFirstResponder(field)
            }
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView scroll: NSScrollView, context: Context) -> CGSize? {
        guard let width = proposal.width, width > 0, let field = scroll.documentView as? Editor,
              let container = field.textContainer, let manager = field.layoutManager, let font = field.font else { return nil }
        if field.frame.width != width { field.setFrameSize(NSSize(width:width,height:field.frame.height)) }
        manager.ensureLayout(for:container)
        let line = ceil(manager.defaultLineHeight(for:font))
        let content = max(manager.usedRect(for:container).maxY, manager.extraLineFragmentRect.maxY)
        return CGSize(width:width,height:min(line*10,max(line*2,ceil(content))))
    }

    static func dismantleNSView(_ scroll: NSScrollView, coordinator: ()) {
        (scroll.documentView as? Editor)?.owner = nil
    }
}
