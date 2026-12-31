import SwiftUI

private struct MarkdownFilesKey: EnvironmentKey {
    static let defaultValue: MarkdownFiles? = nil
}

extension EnvironmentValues {
    var markdownFiles: MarkdownFiles? {
        get { self[MarkdownFilesKey.self] }
        set { self[MarkdownFilesKey.self] = newValue }
    }
}

/// Only a local conversation supplies a directory. Rendering a model's link
/// must not probe the disk, open a network share or launch an application.
struct MarkdownFiles {
    let directory: String
    let report: @MainActor (String) -> Void

    private static let documents: Set<String> = [
        "mp4","m4v","mov","webm","mp3","m4a","wav","aac","flac",
        "jpg","jpeg","png","gif","heic","webp","pdf","txt","md","markdown",
        "html","htm","csv","json","srt","vtt","docx","pptx","xlsx","zip"
    ]

    func target(_ link: URL) -> URL? {
        guard link.scheme == nil || link.isFileURL,
              link.host() == nil, link.user() == nil, link.password() == nil, link.port == nil,
              !link.absoluteString.hasPrefix("//"), link.query == nil,
              !link.path().localizedCaseInsensitiveContains("%2f"),
              let path = link.path().removingPercentEncoding, !path.isEmpty,
              !path.hasPrefix("//"), !path.hasSuffix("/"), !path.contains("\\"),
              path.rangeOfCharacter(from:.controlCharacters) == nil,
              !link.isFileURL || path.hasPrefix("/") else { return nil }
        let home = NSHomeDirectory()
        let full: String
        if path.hasPrefix("/") { full = path }
        else if path.hasPrefix("~/") { full = home + path.dropFirst() }
        else {
            guard directory.hasPrefix("/") else { return nil }
            full = directory + "/" + path
        }
        let parts = full.split(separator:"/").filter { $0 != "." }
        guard !parts.contains(where:{ $0.hasPrefix(".") }) else { return nil }
        let file = URL(filePath:"/" + parts.joined(separator:"/"),directoryHint:.notDirectory)
        guard Self.documents.contains(file.pathExtension.lowercased()),
              Self.contains(file, in:home) || Self.contains(file, in:directory) else { return nil }
        return file
    }

    private static func contains(_ file:URL, in root:String) -> Bool {
        guard root.hasPrefix("/"), !root.hasPrefix("//"), root != "/" else { return false }
        return file.path.hasPrefix(root.hasSuffix("/") ? root : root + "/")
    }

    enum Action: Equatable { case open(URL), reveal(URL), unavailable }

    // Check the resolved path and permissions only at click time. Never pass a script,
    // app bundle or archive to Launch Services as an ordinary document.
    static func action(for file:URL, directory:String) -> Action {
        let resolved = file.resolvingSymlinksInPath()
        if !contains(resolved,in:NSHomeDirectory()) {
            guard directory.hasPrefix("/"), !directory.hasPrefix("//"),
                  contains(resolved,in:URL(filePath:directory,directoryHint:.isDirectory).resolvingSymlinksInPath().path)
            else { return .unavailable }
        }
        guard !resolved.pathComponents.contains(where: { $0.hasPrefix(".") }),
              resolved.pathExtension == file.pathExtension,
              documents.contains(resolved.pathExtension.lowercased()),
              let info = try? resolved.resourceValues(forKeys:[.isRegularFileKey,.isReadableKey,.isExecutableKey,
                                                               .isAliasFileKey,.volumeIsLocalKey]),
              info.isRegularFile == true, info.isReadable == true, info.volumeIsLocal == true,
              info.isExecutable == false, info.isAliasFile != true else { return .unavailable }
        return resolved.pathExtension.lowercased() == "zip" ? .reveal(resolved) : .open(resolved)
    }

    @MainActor func open(_ file:URL, using openURL:OpenURLAction) {
        Task {
            let action = await Task.detached(priority:.userInitiated) { [directory] in
                Self.action(for:file,directory:directory)
            }.value
            switch action {
            case .open(let url):
                openURL(url) { success in
                    if !success { report("无法打开文件，请检查默认应用和访问权限。\n\(url.path)") }
                }
            case .reveal(let url):
                NSWorkspace.shared.activateFileViewerSelecting([url])
            case .unavailable:
                report("文件不存在或无法安全打开，请在访达中核对路径和权限。\n\(file.path)")
            }
        }
    }
}
