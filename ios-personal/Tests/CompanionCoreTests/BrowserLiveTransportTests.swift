import Foundation
import XCTest
@testable import CompanionCore

private final class BrowserTransportStub: URLProtocol {
    static var status = 200
    static var body = ""
    static var finish = true
    static var timeout: TimeInterval = 0
    static var url: URL?
    static var posted: [String: Any]?
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.timeout = request.timeoutInterval
        Self.url = request.url
        if let body = request.httpBody ?? request.httpBodyStream.map(Self.read) {
            Self.posted = try? JSONSerialization.jsonObject(with: body) as? [String: Any]
        }
        let response = HTTPURLResponse(url: request.url!, statusCode: Self.status,
            httpVersion: "HTTP/1.1", headerFields: ["Content-Type": "text/event-stream"])!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(Self.body.utf8))
        if Self.finish { client?.urlProtocolDidFinishLoading(self) }
    }
    override func stopLoading() {}

    private static func read(_ stream: InputStream) -> Data {
        stream.open()
        defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 4096)
        while stream.hasBytesAvailable {
            let count = stream.read(&buffer, maxLength: buffer.count)
            if count <= 0 { break }
            data.append(buffer, count: count)
        }
        return data
    }
}

final class BrowserLiveTransportTests: XCTestCase {
    private var session: URLSession!
    override func setUp() {
        BrowserTransportStub.status = 200
        BrowserTransportStub.body = ""
        BrowserTransportStub.finish = true
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [BrowserTransportStub.self]
        session = URLSession(configuration: configuration)
    }
    override func tearDown() { session.invalidateAndCancel() }
    private func client() -> BrowserLiveClient {
        BrowserLiveClient(connection: Connection(name: "Synthetic computer", host: "127.0.0.1", port: 1), token: "fixture", session: session)
    }

    func testRealByteStreamUsesFiniteIdleTimeoutAndPreservesControlOwnership() async throws {
        BrowserTransportStub.body = "event: ready\ndata: {\"viewerId\":\"fixture\"}\n\n"
            + "event: control\ndata: {\"controlling\":true,\"owned\":false,\"held\":false}\n\n"
        var messages: [BrowserLiveMessage] = []
        for try await message in client().live(botId: "fixture") { messages.append(message) }
        XCTAssertEqual(BrowserTransportStub.timeout, 90)
        XCTAssertEqual(messages, [.ready(viewerId: "fixture"), .control(controlling: true, held: false, owned: false)])
    }

    /// The view a phone reopens replaces the one that dropped, rather than
    /// count against the two views a browser allows.
    func testAReopenedViewNamesTheOneItReplaces() async throws {
        BrowserTransportStub.body = "event: ready\ndata: {\"viewerId\":\"next\"}\n\n"
        for try await _ in client().live(botId: "fixture", resume: "dropped") {}
        XCTAssertEqual(URLComponents(url: try XCTUnwrap(BrowserTransportStub.url), resolvingAgainstBaseURL: false)?.queryItems,
                       [URLQueryItem(name: "resume", value: "dropped")])
    }

    /// A tap is three events and goes as one request.
    func testSeveralInputsGoAsOneBatch() async throws {
        BrowserTransportStub.body = "{}"
        let press = BrowserInputBody(type: "input_mouse", eventType: "mousePressed", x: 1, y: 2, button: "left", clickCount: 1, modifiers: 0, deltaX: 0, deltaY: 0)
        let text = BrowserInputBody(type: "input_keyboard", eventType: "char", text: "a")
        try await client().send(botId: "fixture", viewerId: "v", inputs: [press, text])
        let posted = try XCTUnwrap(BrowserTransportStub.posted)
        XCTAssertEqual(posted["type"] as? String, "input_batch")
        XCTAssertEqual(posted["viewerId"] as? String, "v")
        let events = try XCTUnwrap(posted["events"] as? [[String: Any]])
        XCTAssertEqual(events.map { $0["eventType"] as? String }, ["mousePressed", "char"])
        XCTAssertNil(events[1]["x"], "an event carries only its own fields")

        try await client().send(botId: "fixture", viewerId: "v", inputs: [text])
        XCTAssertEqual(BrowserTransportStub.posted?["type"] as? String, "input_keyboard")
    }

    func testRefusalBodyThatNeverClosesStillReportsTheStatus() async {
        BrowserTransportStub.status = 403
        BrowserTransportStub.body = "{"
        BrowserTransportStub.finish = false
        let started = Date()
        do {
            for try await _ in client().live(botId: "fixture") { XCTFail("refusal yielded a frame") }
            XCTFail("expected refusal")
        } catch let error as APIError {
            guard case let .status(code, _) = error else { return XCTFail("\(error)") }
            XCTAssertEqual(code, 403)
        } catch { XCTFail("\(error)") }
        XCTAssertLessThan(Date().timeIntervalSince(started), 5)
    }

    func testOversizeUnterminatedEventStopsTheTransport() async {
        BrowserTransportStub.body = "data: " + String(repeating: "a", count: 4 * 1024 * 1024)
        do {
            for try await _ in client().live(botId: "fixture") { XCTFail("oversize event yielded a frame") }
            XCTFail("expected size refusal")
        } catch let error as APIError {
            XCTAssertTrue(error.localizedDescription.contains("too large"))
        } catch { XCTFail("\(error)") }
    }

    func testFrameAcknowledgementsCoalesceAndStopOnTeardown() async {
        let began = expectation(description: "first acknowledgement began")
        let latest = expectation(description: "latest acknowledgement sent")
        let cancelled = expectation(description: "in-flight acknowledgement cancelled")
        let queue = BrowserFrameAcks { sequence in
            if sequence == 1 {
                began.fulfill()
                try await Task.sleep(nanoseconds: 100_000_000)
            } else {
                XCTAssertEqual(sequence, 100)
                latest.fulfill()
                do { try await Task.sleep(nanoseconds: 10_000_000_000) }
                catch { cancelled.fulfill(); throw error }
            }
        }
        await queue.enqueue(1)
        await fulfillment(of: [began], timeout: 1)
        for sequence in 2...100 { await queue.enqueue(sequence) }
        await fulfillment(of: [latest], timeout: 1)
        await queue.stop()
        await fulfillment(of: [cancelled], timeout: 1)
        await queue.enqueue(101)
    }
}
