// Composer dictation, the half that has no microphone.
//
// The app streams 16 kHz PCM to the server's `/api/personal/dictation`, which relays it to Wispr Free and answers
// once after stop. What lives here is the contract with the text field and with that answer, so it can be tested
// without a phone. The base is frozen when the mic goes on, and the answer lands as `base + " " + spoken`.
import Foundation

public enum Dictation {
    public static let path = "/api/personal/dictation"

    /// Combine already-typed composer text with the transcript.
    ///
    /// `base` is whatever was in the field when listening started, frozen for the session.
    public static func draft(base: String, transcript: String) -> String {
        let typed = base.trimmingCharacters(in: .whitespacesAndNewlines)
        let spoken = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
        if spoken.isEmpty { return typed }
        if typed.isEmpty { return spoken }
        return "\(typed) \(spoken)"
    }

    public enum Answer: Equatable, Sendable {
        case transcript(String)
        case refused(code: String, message: String)
    }

    /// The server's one message: `{"type":"transcript","text"}` or `{"type":"error","code","message"}`. Nil for
    /// anything else, which the stream treats as a broken connection.
    public static func answer(from text: String) -> Answer? {
        guard let object = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] else { return nil }
        switch object["type"] as? String {
        case "transcript":
            return (object["text"] as? String).map(Answer.transcript)
        case "error":
            guard let code = object["code"] as? String else { return nil }
            return .refused(code: code, message: object["message"] as? String ?? "")
        default:
            return nil
        }
    }

    /// What the composer shows for a refusal. Wispr Free's own words name a quota or a sign-in problem plainly.
    public static func refusalMessage(code: String, message: String) -> String {
        switch code {
        case "quota_exceeded": return "Wispr Free is out of words for this week."
        case "no_accounts", "accounts_signed_out": return "Wispr Free has no signed-in account."
        case "too_long": return "That recording is too long."
        default:
            let words = message.trimmingCharacters(in: .whitespacesAndNewlines)
            return words.isEmpty ? "Couldn't transcribe that." : words
        }
    }

    /// The handshake status of a socket the server turned down, as a message, or nil when it is a network failure.
    public static func handshakeRefusal(status: Int) -> String? {
        switch status {
        case 401, 403: return "The server didn't accept this phone. Pair it again."
        case 404: return "This server has no dictation. Update MausBot on it."
        case 503: return "Dictation isn't set up on the server."
        default: return nil
        }
    }
}
