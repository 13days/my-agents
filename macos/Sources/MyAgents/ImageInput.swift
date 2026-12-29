import AppKit
import ImageIO
import UniformTypeIdentifiers

enum ImageInput: Sendable {
    case bytes(Data)
    case file(URL)

    private static let formats = [UTType.png, .jpeg, .gif, .webP, .heic, .tiff]
    private static let types = formats.map { NSPasteboard.PasteboardType($0.identifier) }

    static func supportedFile(_ url:URL) -> Bool {
        guard url.isFileURL, !url.hasDirectoryPath, let type = UTType(filenameExtension:url.pathExtension) else { return false }
        return formats.contains(type)
    }

    @MainActor static func canPaste(from board: NSPasteboard) -> Bool {
        board.availableType(from: types + [.fileURL]) != nil
    }

    @MainActor static func read(_ board: NSPasteboard) -> [ImageInput] {
        // macOS often offers PNG and TIFF for the same screenshot. Pick
        // exactly one representation per item, in clipboard order.
        var result: [ImageInput] = []
        for item in board.pasteboardItems ?? [] {
            if let name = item.string(forType:.fileURL), let url = URL(string:name), url.isFileURL,
               supportedFile(url) {
                result.append(.file(url))
            } else if let type = item.availableType(from:types), let data = item.data(forType:type) {
                result.append(.bytes(data))
            }
            if result.count > 20 { break }
        }
        return result
    }

    nonisolated func picture() throws -> Picture {
        let data: Data
        switch self {
        case .file(let url): data = try Data(contentsOf:url,options:.mappedIfSafe)
        case .bytes(let value): data = value
        }
        let limit = 5 * 1024 * 1024
        guard let source = CGImageSourceCreateWithData(data as CFData,nil),
              let identifier = CGImageSourceGetType(source) as String?,
              let type = UTType(identifier), CGImageSourceGetCount(source) > 0 else {
            throw PanelError(message:"无法读取图片，请重新复制或选择文件")
        }
        if [.png,.jpeg,.gif,.webP].contains(type), data.count <= limit, let mime = type.preferredMIMEType {
            return Picture(mime:mime,data:data)
        }
        let count = CGImageSourceGetCount(source)
        guard count == 1 || type == .tiff || type == .heic else {
            throw PanelError(message:"动图不能超过 5 MB")
        }
        // NSImage can export 1x and 2x representations in a single TIFF.
        func pixels(_ index: Int) -> Double {
            let info = CGImageSourceCopyPropertiesAtIndex(source,index,nil) as? [CFString:Any]
            return (info?[kCGImagePropertyPixelWidth] as? Double ?? 0)
                * (info?[kCGImagePropertyPixelHeight] as? Double ?? 0)
        }
        let index = (0..<min(count, 8)).max(by: { pixels($0) < pixels($1) }) ?? 0
        // Convert TIFF and large Retina screenshots before they reach the UI.
        // Prefer lossless PNG. For large photos, reduce resolution and use JPEG.
        for (size, format) in [(4096, UTType.png), (3072, .jpeg), (2048, .jpeg), (1280, .jpeg)] {
            let options: [CFString:Any] = [kCGImageSourceCreateThumbnailFromImageAlways:true,
                kCGImageSourceCreateThumbnailWithTransform:true, kCGImageSourceThumbnailMaxPixelSize:size]
            let bytes = NSMutableData()
            guard let image = CGImageSourceCreateThumbnailAtIndex(source,index,options as CFDictionary),
                  let writer = CGImageDestinationCreateWithData(bytes,format.identifier as CFString,1,nil) else { break }
            CGImageDestinationAddImage(writer,image,[kCGImageDestinationLossyCompressionQuality:0.86] as CFDictionary)
            if CGImageDestinationFinalize(writer), bytes.length <= limit, let mime = format.preferredMIMEType {
                return Picture(mime:mime,data:bytes as Data)
            }
        }
        throw PanelError(message:"图片处理失败，请使用 5 MB 以内的图片")
    }
}

// Decode only thumbnails near the viewport. The panel supplies an opaque
// payload key, which changes if the transcript or the image is replaced.
actor TranscriptImages {
    private final class Album {
        let images: [Picture]
        init(_ images: [Picture]) { self.images = images }
    }
    private let albums = NSCache<NSString, Album>()
    private var pending: [String:Task<[Picture],Error>] = [:]

    init() {
        albums.countLimit = 20
        albums.totalCostLimit = 24 * 1024 * 1024
    }

    private func thumbnails(_ images: [Picture]) throws -> [Picture] {
        guard !images.isEmpty else { throw PanelError(message:"未找到图片") }
        return try images.map { picture in
            try Task.checkCancellation()
            return try autoreleasepool {
                var result = picture
                let options: [CFString:Any] = [kCGImageSourceCreateThumbnailFromImageAlways:true,
                    kCGImageSourceCreateThumbnailWithTransform:true, kCGImageSourceThumbnailMaxPixelSize:480,
                    kCGImageSourceShouldCacheImmediately:true]
                guard let source = CGImageSourceCreateWithData(picture.data as CFData, nil),
                      let thumb = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
                    throw PanelError(message:"图片数据不完整")
                }
                result.thumbnail = thumb
                return result
            }
        }
    }

    func load(_ item: ChatMessage, session: String, panel: Panel) async throws -> [Picture] {
        guard item.hasDeferredImage else { return try thumbnails(item.images) }
        let key = item.detail.string("key"), before = item.detail.integer("before")
        guard !key.isEmpty, before > 0 else { throw PanelError(message:"未找到图片位置") }
        let id = "\(session):\(before):\(key)"
        while true {
            try Task.checkCancellation()
            if let cached = albums.object(forKey:id as NSString) { return cached.images }
            if let request = pending[id] { return try await request.value }
            guard pending.count >= 2, let first = pending.values.first else { break }
            _ = await first.result
        }
        let request = Task<[Picture],Error> {
            defer { pending[id] = nil }
            let query = ["source":"transcript","view":"chat-detail","before":String(before),"limit":"1"]
            guard let page = try await panel.chatPage(session:session,query:query), page.start == before-1,
                  let message = page.messages.first, message.detail.string("key") == key else {
                throw PanelError(message:"图片所在的消息已变化，请刷新对话")
            }
            let images = try thumbnails(message.images)
            let cost = images.reduce(0) { total, image in
                total + image.data.count + (image.thumbnail.map { $0.bytesPerRow * $0.height } ?? 0)
            }
            albums.setObject(Album(images), forKey:id as NSString,cost:cost)
            return images
        }
        pending[id] = request
        return try await request.value
    }
}

private actor PictureLoader {
    static let shared = PictureLoader()
    func load(_ inputs: [ImageInput], remaining: Int) throws -> [Picture] {
        var left = remaining
        return try inputs.map { input in
            try autoreleasepool {
                var picture = try input.picture()
                left -= picture.data.count
                guard left >= 0 else { throw PanelError(message:"每条消息的图片合计不能超过 20 MB") }
                let options: [CFString:Any] = [kCGImageSourceCreateThumbnailFromImageAlways:true,
                    kCGImageSourceCreateThumbnailWithTransform:true, kCGImageSourceThumbnailMaxPixelSize:144,
                    kCGImageSourceShouldCacheImmediately:true]
                guard let source = CGImageSourceCreateWithData(picture.data as CFData, nil),
                      let thumb = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
                    throw PanelError(message:"图片数据不完整，请重新复制或选择文件")
                }
                picture.thumbnail = thumb
                return picture
            }
        }
    }
}

extension Workspace {
    func dropFiles(_ urls:[URL], into chat:ThreadState) -> Bool {
        guard isOpen(chat), !urls.isEmpty, chat.pendingFork == nil, !chat.importingPictures,
              urls.allSatisfy({ $0.isFileURL && $0.host?.isEmpty != false && !$0.path.contains(where:\.isNewline) }) else { return false }
        let pictures = urls.filter(ImageInput.supportedFile)
        let references = urls.filter { !ImageInput.supportedFile($0) }
        if !references.isEmpty && chat.row.machine != "local" {
            chat.error = "远程会话无法读取本机路径，请拖入图片或引用远程路径"
            return false
        }
        if !references.isEmpty {
            let paths = references.map { "@\"" + $0.path.replacingOccurrences(of:"\"",with:"\\\"") + "\"" }.joined(separator:" ")
            let draft = chat.sideDraft?.text ?? chat.draft
            let updated = draft + (draft.isEmpty ? "" : " ") + paths + " "
            if chat.sideDraft != nil { chat.sideDraft?.text = updated } else { chat.draft = updated }
        }
        importPictures(pictures.map(ImageInput.file),into:chat)
        focus(chat)
        return true
    }

    func importPictures(_ inputs:[ImageInput], into chat:ThreadState) {
        guard !inputs.isEmpty, chat.pendingFork == nil else { return }
        guard !chat.importingPictures else { chat.error = "正在处理上一批图片，请稍后再粘贴"; return }
        let side = chat.sideDraft?.id
        let message = "每条消息最多 20 张图片，合计不超过 20 MB"
        guard chat.draftPictures.count + inputs.count <= 20 else { chat.error = message; return }
        chat.importingPictures = true
        Task {
            defer { chat.importingPictures = false }
            do {
                let used = chat.draftPictures.reduce(0, { $0 + $1.data.count })
                let pictures = try await PictureLoader.shared.load(inputs, remaining:20 * 1024 * 1024 - used)
                guard chat.sideDraft?.id == side else { return }
                let all = chat.draftPictures + pictures
                guard all.count <= 20, all.reduce(0, { $0 + $1.data.count }) <= 20 * 1024 * 1024 else {
                    chat.error = message
                    return
                }
                chat.draftPictures = all
                if activeChat === chat { focus(chat) }
            } catch {
                if chat.sideDraft?.id == side { chat.error = error.localizedDescription }
            }
        }
    }
}
