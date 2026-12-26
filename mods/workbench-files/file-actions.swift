// Native macOS file/clipboard bridge. Build instructions: FILE-ACTIONS.md.
import AppKit
import Darwin
import Foundation
import PDFKit
import ImageIO

struct ActionError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
    init(_ message: String) { self.message = message }
}

let fm = FileManager.default
func url(_ path: String) throws -> URL {
    guard path.hasPrefix("/"), !path.contains("\0") else { throw ActionError("Expected an absolute file path.") }
    return URL(fileURLWithPath: path).standardizedFileURL
}
func identity(_ path: String) throws -> String {
    var info = stat()
    guard lstat(path, &info) == 0 else { throw ActionError(String(cString: strerror(errno))) }
    return "\(info.st_dev):\(info.st_ino):\(info.st_mode & S_IFMT)"
}
func exists(_ path: String) -> Bool { (try? identity(path)) != nil }
func verify(_ path: String, _ expected: String?) throws {
    let actual = try identity(path)
    if let expected, expected != actual { throw ActionError("This item changed since the menu opened. Open its menu again.") }
}
func clipboard(_ board: NSPasteboard) -> [String] {
    let objects = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) ?? []
    return objects.compactMap { ($0 as? URL)?.path }
}
func renameExclusive(_ source: URL, _ destination: URL) throws {
    guard renamex_np(source.path, destination.path, UInt32(RENAME_EXCL)) == 0 else {
        throw ActionError(errno == EEXIST ? "An item with that name already exists." : String(cString: strerror(errno)))
    }
}
func copyName(_ source: URL, _ number: Int) -> String {
    let attributes = try? fm.attributesOfItem(atPath: source.path)
    let folder = attributes?[.type] as? FileAttributeType == .typeDirectory
    let ext = folder ? "" : source.pathExtension
    let stem = ext.isEmpty ? source.lastPathComponent : source.deletingPathExtension().lastPathComponent
    return stem + (number == 1 ? " copy" : " copy \(number)") + (ext.isEmpty ? "" : "." + ext)
}
func copyItem(_ source: URL, into directory: URL, duplicate: Bool) throws -> URL {
    try verify(source.path, nil)
    var isDir: ObjCBool = false
    guard fm.fileExists(atPath: directory.path, isDirectory: &isDir), isDir.boolValue else {
        throw ActionError("The destination folder is no longer available.")
    }
    let attributes = try fm.attributesOfItem(atPath: source.path)
    if attributes[.type] as? FileAttributeType == .typeDirectory {
        let realSource = source.resolvingSymlinksInPath().path
        let realDestination = directory.resolvingSymlinksInPath().path
        guard realDestination != realSource, !realDestination.hasPrefix(realSource + "/") else {
            throw ActionError("A folder cannot be copied inside itself.")
        }
    }
    // Stage a complete copy before publishing it. FileManager preserves symlinks,
    // permissions and macOS metadata; RENAME_EXCL never overwrites a racing file.
    let staging = directory.appendingPathComponent(".herdr-copy-" + UUID().uuidString)
    defer { if exists(staging.path) { try? fm.removeItem(at: staging) } }
    try fm.copyItem(at: source, to: staging)
    var number = duplicate ? 1 : 0
    for _ in 0..<10000 {
        let name = number == 0 ? source.lastPathComponent : copyName(source, number)
        let destination = directory.appendingPathComponent(name)
        if renamex_np(staging.path, destination.path, UInt32(RENAME_EXCL)) == 0 { return destination }
        guard errno == EEXIST else { throw ActionError(String(cString: strerror(errno))) }
        number += 1
    }
    throw ActionError("Could not find an available copy name.")
}

// Only the displayed page/frame is rasterized. Herdr's image loader reads from
// its own home, so return a disposable PNG rather than copying the source PDF.
func preview(_ request: [String: Any]) throws -> [String: Any] {
    let file = try url(request["path"] as? String ?? "")
    let home = try url(request["home"] as? String ?? "")
    let size = 3072
    var page = 1, pages = 1
    let bitmap: NSBitmapImageRep
    if file.pathExtension.lowercased() == "pdf" {
        guard let pdf = PDFDocument(url: file) else { throw ActionError("Cannot open this PDF.") }
        guard !pdf.isLocked else { throw ActionError("This PDF requires a password. Open it in Preview.") }
        pages = pdf.pageCount
        page = min(pages, max(1, request["page"] as? Int ?? 1))
        guard page > 0, let item = pdf.page(at: page - 1) else { throw ActionError("PDF page unavailable.") }
        let bounds = item.bounds(for: .cropBox)
        guard bounds.width > 0, bounds.height > 0 else { throw ActionError("Invalid PDF page size.") }
        let scale = CGFloat(size) / max(bounds.width, bounds.height)
        let target = NSSize(width: max(1,bounds.width * scale), height: max(1,bounds.height * scale))
        let thumbnail = item.thumbnail(of: target, for: .cropBox)
        guard let cg = thumbnail.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
            throw ActionError("Could not render this PDF page.")
        }
        bitmap = NSBitmapImageRep(cgImage: cg)
    } else {
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: size]
        guard let source = CGImageSourceCreateWithURL(file as CFURL, nil),
              let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else {
            throw ActionError("Could not decode this image.")
        }
        bitmap = NSBitmapImageRep(cgImage: cg)
    }
    let relative = "data/workbench-editor/previews/\(UUID().uuidString).png"
    let target = home.appendingPathComponent(relative)
    try fm.createDirectory(at: target.deletingLastPathComponent(), withIntermediateDirectories: true,
                           attributes: [.posixPermissions: 0o700])
    guard let data = bitmap.representation(using: .png, properties: [:]) else { throw ActionError("Preview unavailable.") }
    try data.write(to: target, options: .withoutOverwriting)
    return ["path": relative, "width": bitmap.pixelsWide, "height": bitmap.pixelsHigh, "page": page, "pages": pages]
}

func perform(_ request: [String: Any]) throws -> [String: Any] {
    let action = request["action"] as? String ?? ""
    if action == "preview" { return try preview(request) }
    if action == "trashFiles", let files = request["files"] as? [[String: String]] {
        // Commit rows may represent submodules or stale paths. Never trash a directory
        // or follow a replaced parent symlink outside the selected checkout.
        let targets = try files.map { file -> (URL, String) in
            let root = try url(file["root"] ?? "").resolvingSymlinksInPath()
            let relative = file["path"] ?? ""
            let parts = relative.components(separatedBy: "/")
            guard !parts.contains(where: { ["", ".", "..", ".git"].contains($0.lowercased()) }), !relative.contains("\0") else {
                throw ActionError("Invalid checkout path: \(relative)")
            }
            let target = root.appendingPathComponent(relative, isDirectory: false)
            let parent = target.deletingLastPathComponent()
            var info = stat()
            guard parent.resolvingSymlinksInPath().path == parent.path,
                  lstat(target.path, &info) == 0, [S_IFREG, S_IFLNK].contains(info.st_mode & S_IFMT) else {
                throw ActionError("Cannot move \(relative) to Trash. Refresh the file list.")
            }
            return (target, try identity(target.path))
        }
        for (target, token) in targets {
            try verify(target.path, token)
            try fm.trashItem(at: target, resultingItemURL: nil)
        }
        return ["count": targets.count]
    }
    // A named board lets integration tests exercise clipboard round trips without
    // replacing the person's general clipboard. The mod always uses general.
    let board = (request["pasteboard"] as? String).map { NSPasteboard(name: .init($0)) } ?? .general
    if action == "clipboard" { return ["paths": clipboard(board), "change": board.changeCount] }
    if ["selection-info", "selection-copy", "selection-delete"].contains(action) {
        guard let paths = request["paths"] as? [String], !paths.isEmpty else { throw ActionError("No files selected.") }
        let targets = try paths.map(url)
        guard !targets.contains(where: { $0.path == "/" }) else { throw ActionError("Invalid selection.") }
        let tokens = try targets.map { try identity($0.path) }
        if action != "selection-info" || request["tokens"] != nil {
            guard request["tokens"] as? [String] == tokens else {
                throw ActionError("The selection changed. Open the menu again.")
            }
        }
        if action == "selection-info" { return ["tokens": tokens] }
        if action == "selection-copy" {
            board.clearContents()
            guard board.writeObjects(targets.map { $0 as NSURL }) else { throw ActionError("Could not copy the selection.") }
            return ["change": board.changeCount]
        }
        var completed: [String] = [], errors: [String] = []
        for (index, target) in targets.enumerated() {
            do {
                try verify(target.path, tokens[index])
                try fm.trashItem(at: target, resultingItemURL: nil)
                completed.append(paths[index])
            } catch { errors.append("\(target.lastPathComponent): \(error.localizedDescription)") }
        }
        return ["paths": completed, "errors": errors]
    }
    let path = try url(request["path"] as? String ?? "")
    try verify(path.path, request["token"] as? String)
    switch action {
    case "info":
        var isDir: ObjCBool = false
        _ = fm.fileExists(atPath: path.path, isDirectory: &isDir)
        return ["path": path.path, "token": try identity(path.path), "directory": isDir.boolValue,
                "paths": clipboard(board), "change": board.changeCount]
    case "rename", "new-file", "new-folder":
        let name = request["name"] as? String ?? ""
        guard !name.isEmpty, name != ".", name != "..", !name.contains("/"), !name.contains(":"), !name.contains("\0") else {
            throw ActionError("Enter a filename without / or :.")
        }
        if action != "rename" {
            let child = path.appendingPathComponent(name, isDirectory: action == "new-folder")
            if action == "new-folder" {
                try fm.createDirectory(at: child, withIntermediateDirectories: false)
            } else {
                try Data().write(to: child, options: .withoutOverwriting)
            }
            return ["path": child.path]
        }
        let destination = path.deletingLastPathComponent().appendingPathComponent(name)
        if destination.path == path.path { return ["path": path.path] }
        if exists(destination.path), try identity(destination.path) == identity(path.path),
           !(try fm.contentsOfDirectory(atPath: path.deletingLastPathComponent().path)).contains(name) {
            // Case-only rename on a case-insensitive volume. Reserve both moves,
            // including rollback, rather than replacing any existing destination.
            let temporary = path.deletingLastPathComponent().appendingPathComponent(".herdr-rename-" + UUID().uuidString)
            try renameExclusive(path, temporary)
            do { try renameExclusive(temporary, destination) }
            catch {
                do { try renameExclusive(temporary, path) }
                catch { throw ActionError("Rename interrupted. The original item is at \(temporary.path).") }
                throw error
            }
        } else { try renameExclusive(path, destination) }
        return ["path": destination.path]
    case "duplicate":
        return ["path": try copyItem(path, into: path.deletingLastPathComponent(), duplicate: true).path]
    case "delete":
        var result: NSURL?
        try fm.trashItem(at: path, resultingItemURL: &result)
        return ["path": path.path, "trash": result?.path ?? ""]
    case "copy":
        board.clearContents()
        guard board.writeObjects([path as NSURL]) else { throw ActionError("Could not copy the file to the clipboard.") }
        return ["paths": [path.path], "change": board.changeCount]
    case "paste":
        guard request["change"] as? Int == board.changeCount else { throw ActionError("The clipboard changed. Open the menu again.") }
        let paths = clipboard(board)
        guard !paths.isEmpty else { throw ActionError("The clipboard contains no files.") }
        var completed: [String] = [], errors: [String] = []
        for source in paths {
            do { completed.append(try copyItem(url(source), into: path, duplicate: false).path) }
            catch { errors.append("\(URL(fileURLWithPath: source).lastPathComponent): \(error.localizedDescription)") }
        }
        return ["paths": completed, "errors": errors]
    default: throw ActionError("Unknown file action.")
    }
}

do {
    let args = CommandLine.arguments
    let data: Data
    if args.count == 3, args[1] == "--selection" {
        data = try Data(contentsOf: url(args[2]))
    } else if args.count == 2 {
        data = Data(args[1].utf8)
    } else { throw ActionError("Expected one JSON request argument.") }
    guard let request = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
        throw ActionError("Expected one JSON request argument.")
    }
    let result = try perform(request)
    let output = try JSONSerialization.data(withJSONObject: result, options: [.sortedKeys])
    print(String(decoding: output, as: UTF8.self))
} catch {
    let data = try! JSONSerialization.data(withJSONObject: ["error": error.localizedDescription])
    print(String(decoding: data, as: UTF8.self))
    exit(1)
}
