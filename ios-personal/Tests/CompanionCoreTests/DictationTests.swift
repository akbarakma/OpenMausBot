// Composer dictation: how typed text and the server's transcript share a field, and how its one answer reads.
import XCTest
@testable import CompanionCore

final class DictationTests: XCTestCase {
    func testEmptyComposerTakesTheTranscript() {
        XCTAssertEqual(Dictation.draft(base: "", transcript: "hello"), "hello")
    }

    func testEmptyTranscriptLeavesTheBase() {
        // The first callback has not arrived yet. Wiping the field in that
        // window would look like the mic deleted what you had typed.
        XCTAssertEqual(Dictation.draft(base: "please look", transcript: ""), "please look")
        XCTAssertEqual(Dictation.draft(base: "please look", transcript: "   "), "please look")
    }

    func testSpokenTextAppendsAfterTypedText() {
        XCTAssertEqual(Dictation.draft(base: "please", transcript: "look at the logs"), "please look at the logs")
    }

    func testWhitespaceAroundEitherSideIsTrimmed() {
        XCTAssertEqual(Dictation.draft(base: "  please  ", transcript: "  look  "), "please look")
    }

    /// The contract ChatView has to keep: the base is the text at the
    /// moment listening started, not the live draft. Re-joining against
    /// that frozen base is how a later partial replaces an earlier one
    /// instead of concatenating onto it.
    func testALaterPartialReplacesAnEarlierOne() {
        let base = "please"
        XCTAssertEqual(Dictation.draft(base: base, transcript: "look"), "please look")
        XCTAssertEqual(Dictation.draft(base: base, transcript: "look at the logs"), "please look at the logs")
    }

    func testBothEmptyStaysEmpty() {
        XCTAssertEqual(Dictation.draft(base: "", transcript: ""), "")
        XCTAssertEqual(Dictation.draft(base: "  ", transcript: "\n"), "")
    }

    // MARK: - The server's answer

    func testATranscriptAnswerCarriesItsText() {
        XCTAssertEqual(Dictation.answer(from: #"{"type":"transcript","text":"ask claude"}"#), .transcript("ask claude"))
    }

    func testAnErrorAnswerIsARefusal() {
        XCTAssertEqual(
            Dictation.answer(from: #"{"type":"error","code":"quota_exceeded","message":"Every account is at its weekly limit"}"#),
            .refused(code: "quota_exceeded", message: "Every account is at its weekly limit")
        )
    }

    func testAnUnreadableAnswerIsNotAnAnswer() {
        XCTAssertNil(Dictation.answer(from: "nope"))
        XCTAssertNil(Dictation.answer(from: #"{"type":"transcript"}"#))
        XCTAssertNil(Dictation.answer(from: #"{"type":"progress"}"#))
    }

    func testARefusalNamesWisprFreesProblemPlainly() {
        XCTAssertEqual(Dictation.refusalMessage(code: "quota_exceeded", message: "x"), "Wispr Free is out of words for this week.")
        XCTAssertEqual(Dictation.refusalMessage(code: "upstream_error", message: "Wispr failed"), "Wispr failed")
        XCTAssertEqual(Dictation.refusalMessage(code: "upstream_error", message: " "), "Couldn't transcribe that.")
    }

    func testOnlyAServerRefusalIsReportedAsOne() {
        XCTAssertNotNil(Dictation.handshakeRefusal(status: 503))
        XCTAssertNotNil(Dictation.handshakeRefusal(status: 401))
        XCTAssertNil(Dictation.handshakeRefusal(status: 502))
    }

    // MARK: - The socket request

    func testTheSocketIsSignedAndUsesTheWebSocketScheme() throws {
        let client = CompanionClient(connection: Connection(name: "Mac", host: "127.0.0.1", port: 8810), token: "t0k")
        let request = try client.dictationRequest()
        XCTAssertEqual(request.url?.absoluteString, "ws://127.0.0.1:8810/api/personal/dictation")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer t0k")
        XCTAssertGreaterThanOrEqual(request.timeoutInterval, 25 * 60)
    }
}
