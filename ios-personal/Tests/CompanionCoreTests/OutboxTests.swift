import XCTest
@testable import CompanionCore

final class OutboxTests: XCTestCase {
    private var root: URL!

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("outbox-\(UUID().uuidString)")
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    func testSavedMessagesComeBackOldestFirstWithTheirFiles() throws {
        let store = OutboxStore(root: root)
        let photo = PendingMessageAttachment(data: Data([1, 2, 3]), name: "a.jpg", mime: "image/jpeg", kind: .image)
        let newer = OutboxItem(
            connectionId: "c", destination: .bot(id: "b", threadId: "t"), text: "second", reply: nil,
            attachments: [.init(id: photo.id, name: "a.jpg", mime: "image/jpeg", isImage: true)],
            createdAt: Date(timeIntervalSince1970: 20)
        )
        let older = OutboxItem(
            connectionId: "c", destination: .room(id: "r", threadId: "t2"), text: "first",
            reply: ComposerReply(messageId: "m", author: "You", preview: "hi"), attachments: [],
            createdAt: Date(timeIntervalSince1970: 10)
        )
        try store.save(newer, attachments: [photo])
        try store.save(older, attachments: [])

        let loaded = store.load()
        XCTAssertEqual(loaded.map(\.text), ["first", "second"])
        XCTAssertEqual(loaded[0].destination.message, .room(id: "r", threadId: "t2"))
        XCTAssertEqual(store.attachments(of: loaded[1])?.first?.data, Data([1, 2, 3]))

        store.remove(newer.id)
        XCTAssertEqual(store.load().map(\.text), ["first"])
    }

    func testAMissingFileMeansTheMessageCannotBeSent() throws {
        let store = OutboxStore(root: root)
        let item = OutboxItem(
            connectionId: "c", destination: .bot(id: "b", threadId: "t"), text: "x", reply: nil,
            attachments: [.init(id: UUID(), name: "gone.pdf", mime: "application/pdf", isImage: false)]
        )
        try store.save(item, attachments: [])
        XCTAssertNil(store.attachments(of: item))
    }

    func testSendIdsPassTheServersFormat() {
        let id = OutboxItem(connectionId: "c", destination: .bot(id: "b", threadId: "t"), text: "x", reply: nil, attachments: []).id
        XCTAssertNotNil(id.range(of: "^[A-Za-z0-9_-]{16,80}$", options: .regularExpression))
    }

    func testRetriesBackOffToSixteenSeconds() {
        XCTAssertEqual((1...7).map(OutboxPolicy.delay(attempt:)), [1, 2, 4, 8, 16, 16, 16])
    }

    func testOnlyARefusalHandsTheMessageBack() {
        XCTAssertEqual(OutboxPolicy.failure(for: URLError(.networkConnectionLost)), .retry)
        XCTAssertEqual(OutboxPolicy.failure(for: APIError.transport("lost")), .retry)
        XCTAssertEqual(OutboxPolicy.failure(for: APIError.status(code: 502, message: nil)), .retry)
        XCTAssertEqual(OutboxPolicy.failure(for: APIError.status(code: 429, message: nil)), .retry)
        XCTAssertEqual(OutboxPolicy.failure(for: APIError.status(code: 401, message: nil)), .unauthorized)
        XCTAssertEqual(
            OutboxPolicy.failure(for: APIError.status(code: 409, message: "sendId already belongs to another message")),
            .reject("sendId already belongs to another message")
        )
    }
}
