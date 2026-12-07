import Foundation

/// A message the composer let go of that the computer has not yet accepted.
/// `id` is the send id: every retry carries it, and the server keeps one
/// message per send id, so a retry never posts twice.
public struct OutboxItem: Codable, Equatable, Identifiable, Sendable {
    public struct Attachment: Codable, Hashable, Sendable {
        public var id: UUID
        public var name: String
        public var mime: String
        public var isImage: Bool

        public init(id: UUID, name: String, mime: String, isImage: Bool) {
            self.id = id
            self.name = name
            self.mime = mime
            self.isImage = isImage
        }
    }

    public enum Destination: Codable, Hashable, Sendable {
        case bot(id: String, threadId: String)
        case room(id: String, threadId: String)

        public var threadId: String {
            switch self {
            case let .bot(_, threadId), let .room(_, threadId): threadId
            }
        }

        public var message: MessageDestination {
            switch self {
            case let .bot(id, threadId): .bot(id: id, threadId: threadId)
            case let .room(id, threadId): .room(id: id, threadId: threadId)
            }
        }

        public init(_ destination: MessageDestination) {
            switch destination {
            case let .bot(id, threadId): self = .bot(id: id, threadId: threadId)
            case let .room(id, threadId): self = .room(id: id, threadId: threadId)
            }
        }
    }

    public let id: String
    public let connectionId: String
    public let destination: Destination
    public let text: String
    public let reply: ComposerReply?
    public let attachments: [Attachment]
    public let createdAt: Date

    public var threadId: String { destination.threadId }

    public init(
        id: String = UUID().uuidString,
        connectionId: String,
        destination: MessageDestination,
        text: String,
        reply: ComposerReply?,
        attachments: [Attachment],
        createdAt: Date = Date()
    ) {
        self.id = id
        self.connectionId = connectionId
        self.destination = Destination(destination)
        self.text = text
        self.reply = reply
        self.attachments = attachments
        self.createdAt = createdAt
    }
}

/// The outbox on disk: one folder per message, holding `item.json` and the
/// attachment bytes, so a message survives the app being killed.
public struct OutboxStore: Sendable {
    public let root: URL

    public init(root: URL) {
        self.root = root
    }

    /// Oldest first, the order they were sent in.
    public func load() -> [OutboxItem] {
        let names = (try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? []
        return names.compactMap { name -> OutboxItem? in
            let url = root.appendingPathComponent(name).appendingPathComponent("item.json")
            guard let data = try? Data(contentsOf: url) else { return nil }
            return try? JSONDecoder().decode(OutboxItem.self, from: data)
        }
        .sorted { $0.createdAt < $1.createdAt }
    }

    /// Attachment bytes go first and the manifest last, so a crash between
    /// the writes leaves a folder `load()` skips rather than a half message.
    public func save(_ item: OutboxItem, attachments: [PendingMessageAttachment]) throws {
        let folder = folderURL(item.id)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        for attachment in attachments {
            try attachment.data.write(to: folder.appendingPathComponent(attachment.id.uuidString), options: .atomic)
        }
        try JSONEncoder().encode(item).write(to: folder.appendingPathComponent("item.json"), options: .atomic)
    }

    /// Nil when a file went missing: the caller treats that message as rejected.
    public func attachments(of item: OutboxItem) -> [PendingMessageAttachment]? {
        var loaded: [PendingMessageAttachment] = []
        for attachment in item.attachments {
            let url = folderURL(item.id).appendingPathComponent(attachment.id.uuidString)
            guard let data = try? Data(contentsOf: url) else { return nil }
            loaded.append(PendingMessageAttachment(
                id: attachment.id, data: data, name: attachment.name, mime: attachment.mime,
                kind: attachment.isImage ? .image : .file
            ))
        }
        return loaded
    }

    public func remove(_ id: String) {
        try? FileManager.default.removeItem(at: folderURL(id))
    }

    private func folderURL(_ id: String) -> URL {
        root.appendingPathComponent(id, isDirectory: true)
    }
}

public enum OutboxPolicy {
    public enum Failure: Equatable, Sendable {
        /// The network or the computer had a moment: try again later.
        case retry
        /// The pairing stopped working: wait for it to be fixed.
        case unauthorized
        /// The computer refused this message: hand it back with the reason.
        case reject(String)
    }

    /// Seconds before retry number `attempt` (1-based): 1, 2, 4, 8, 16, then 16.
    public static func delay(attempt: Int) -> Int {
        1 << min(max(attempt - 1, 0), 4)
    }

    /// The unsent bubble says it is waiting after this long.
    public static let waitingNoticeAfter: TimeInterval = 10

    public static func failure(for error: Error) -> Failure {
        if let api = error as? APIError {
            switch api {
            case let .status(code, _):
                if code == 401 { return .unauthorized }
                if code == 408 || code == 425 || code == 429 || code >= 500 { return .retry }
                return .reject(api.localizedDescription)
            case .transport:
                return .retry
            case .badURL:
                return .reject(api.localizedDescription)
            }
        }
        if error is AttachmentPolicyError { return .reject(error.localizedDescription) }
        return .retry
    }
}
