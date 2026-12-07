import CryptoKit
import Foundation

/// Photos and files a chat already downloaded, kept on disk so scrolling
/// back or reopening the app does not fetch them again. A message's file
/// never changes once sent, so an entry never goes stale; the oldest-used
/// ones go when the folder passes `capacity`.
public struct MediaDiskCache: Sendable {
    public let root: URL
    public let capacity: Int

    public init(root: URL, capacity: Int) {
        self.root = root
        self.capacity = capacity
    }

    public func file(for key: String) -> DownloadedFile? {
        let base = url(key)
        guard let data = try? Data(contentsOf: base.appendingPathExtension("bin")),
              let metaData = try? Data(contentsOf: base.appendingPathExtension("json")),
              let meta = try? JSONDecoder().decode(Meta.self, from: metaData) else { return nil }
        try? FileManager.default.setAttributes(
            [.modificationDate: Date()], ofItemAtPath: base.appendingPathExtension("bin").path
        )
        return DownloadedFile(data: data, filename: meta.filename, contentType: meta.contentType)
    }

    public func store(_ file: DownloadedFile, for key: String) {
        guard file.data.count <= capacity else { return }
        let base = url(key)
        do {
            try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
            try file.data.write(to: base.appendingPathExtension("bin"), options: .atomic)
            let meta = Meta(filename: file.filename, contentType: file.contentType)
            try JSONEncoder().encode(meta).write(to: base.appendingPathExtension("json"), options: .atomic)
        } catch {
            return
        }
        trim()
    }

    /// Least recently used first, until the photos fit in `capacity`.
    func trim() {
        let keys: [URLResourceKey] = [.contentModificationDateKey, .fileSizeKey]
        let files = (try? FileManager.default.contentsOfDirectory(
            at: root, includingPropertiesForKeys: keys
        ))?.filter { $0.pathExtension == "bin" } ?? []
        let entries = files.compactMap { url -> (url: URL, used: Date, size: Int)? in
            guard let values = try? url.resourceValues(forKeys: Set(keys)) else { return nil }
            return (url, values.contentModificationDate ?? .distantPast, values.fileSize ?? 0)
        }
        var total = entries.reduce(0) { $0 + $1.size }
        for entry in entries.sorted(by: { $0.used < $1.used }) where total > capacity {
            try? FileManager.default.removeItem(at: entry.url)
            try? FileManager.default.removeItem(at: entry.url.deletingPathExtension().appendingPathExtension("json"))
            total -= entry.size
        }
    }

    private func url(_ key: String) -> URL {
        let name = SHA256.hash(data: Data(key.utf8)).map { String(format: "%02x", $0) }.joined()
        return root.appendingPathComponent(name)
    }

    private struct Meta: Codable {
        var filename: String
        var contentType: String
    }
}
