import Foundation

/// A quoted message as one plain line: the desktop's `replySnippet`, without the markdown marks.
public enum ReplySnippet {
    public static func plain(_ text: String) -> String {
        let rules: [(String, String)] = [
            (#"\[([^\]\n]+)\]\([^)\s]+\)"#, "$1"),
            (#"(\*\*|__)(?=\S)([^\n]*?\S)\1"#, "$2"),
            (#"`([^`\n]+)`"#, "$1"),
            (#"(?m)^\s{0,3}(?:#{1,6}|>)\s+"#, ""),
            (#"\s+"#, " "),
        ]
        var clean = text
        for (pattern, template) in rules {
            clean = clean.replacingOccurrences(of: pattern, with: template, options: .regularExpression)
        }
        return clean.trimmingCharacters(in: .whitespaces)
    }
}
