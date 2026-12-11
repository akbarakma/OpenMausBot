// The parts of the chat's preferences that are logic rather than screen:
// how much of a bot's working-out the transcript shows, and what sits on
// the composer's chip row.
//
// These live in the core, away from SwiftUI, because they are the pieces
// worth testing — the views that read them are wiring.
import Foundation

/// How much of a bot's activity the transcript shows.
public enum ActivityDetail: String, CaseIterable, Codable, Sendable {
    /// Every chip, as the harness sent them.
    case full
    /// Consecutive chips fold into one summary; failures never fold.
    case reduced
    /// No activity chips at all.
    case hidden

    /// What a phone starts with until the reader chooses: the phone should
    /// read like a normal chat (Omkar, 2026-10-03), and the desktop likewise
    /// hides tool calls until they are switched on. A stored choice wins.
    public static let phoneDefault: ActivityDetail = .hidden

    public var label: String {
        switch self {
        case .full: "Full"
        case .reduced: "Reduced"
        case .hidden: "Hidden"
        }
    }

    public var caption: String {
        switch self {
        case .full: "Every step a bot takes."
        case .reduced: "Steps fold into one line. Failures always show."
        case .hidden: "No activity, only messages."
        }
    }
}

/// When the island plays a bot's face on opening a chat.
public enum IslandIntro: String, CaseIterable, Codable, Sendable {
    case always
    /// The first time each bot is opened, then never again for that bot.
    case oncePerBot
    case never

    public var label: String {
        switch self {
        case .always: "Always"
        case .oncePerBot: "First time per bot"
        case .never: "Never"
        }
    }
}

/// One chip on the composer's quick-reply row.
public struct QuickReply: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var title: String
    public var prompt: String
    public var icon: String

    public init(id: String = UUID().uuidString, title: String, prompt: String, icon: String) {
        self.id = id
        self.title = title
        self.prompt = prompt
        self.icon = icon
    }

    /// Four starter chips, offered by the editor's reset.
    public static let defaults: [QuickReply] = [
        QuickReply(id: "default.diff", title: "Show diff", prompt: "Show latest git diff", icon: "arrow.triangle.pull"),
        QuickReply(id: "default.tests", title: "Run tests", prompt: "Run all automated tests", icon: "checkmark.seal"),
        QuickReply(id: "default.explain", title: "Explain steps", prompt: "Explain the changes in detail", icon: "text.bubble"),
        QuickReply(id: "default.next", title: "What's next?", prompt: "What should we do next?", icon: "sparkles"),
    ]

    /// Icons offered by the editor. Small on purpose: a full symbol browser
    /// is a different feature, and twelve covers what a chip is ever for.
    public static let iconChoices = [
        "sparkles", "arrow.triangle.pull", "checkmark.seal", "text.bubble",
        "hammer", "ladybug", "doc.text", "terminal",
        "paperplane", "magnifyingglass", "clock.arrow.circlepath", "list.bullet",
    ]

    public static func encode(_ replies: [QuickReply]) -> String {
        guard let data = try? JSONEncoder().encode(replies) else { return "" }
        return String(decoding: data, as: UTF8.self)
    }

    /// A store never written, or one that cannot be read, holds no chips,
    /// so the row stays hidden until the person adds one.
    public static func decode(_ json: String) -> [QuickReply] {
        guard let data = json.data(using: .utf8),
              let decoded = try? JSONDecoder().decode([QuickReply].self, from: data) else { return [] }
        let ids = decoded.map { $0.id.trimmingCharacters(in: .whitespacesAndNewlines) }
        guard ids.allSatisfy({ !$0.isEmpty }), Set(ids).count == ids.count else { return [] }
        return decoded
    }
}

/// What a completed turn folds away before its answer, which stays outside.
public struct AssistantTurnFold: Hashable, Sendable {
    public let turnId: String
    public let messages: [Message]
    public let elapsed: Double

    public var label: String {
        guard elapsed >= 1_000 else { return "Worked" }
        let seconds = Int(elapsed / 1_000)
        let duration = seconds < 60 ? "\(seconds)s" : "\(seconds / 60)m \(String(format: "%02d", seconds % 60))s"
        return "Worked for \(duration)"
    }
}

/// A transcript entry: a message, a run of tools, or completed narration.
public enum TranscriptRow: Identifiable, Hashable, Sendable {
    case message(Message)
    case activityRun([Message])
    case assistantTurn(AssistantTurnFold)

    /// The message a row answers for — its first, which is the one whose
    /// time and sender the transcript reads.
    public var head: Message {
        switch self {
        case let .message(message): message
        case let .activityRun(items): items[0]
        case let .assistantTurn(turn): turn.messages[0]
        }
    }

    public var id: String {
        switch self {
        case let .message(message): message.id
        case let .activityRun(items): "run.\(items[0].id)"
        case let .assistantTurn(turn): "turn.\(turn.turnId)"
        }
    }

    public var at: Double { head.at }
    /// The last timestamp covered by this row. Date separators compare the
    /// next row with this value so a folded run cannot manufacture a gap.
    public var endAt: Double {
        switch self {
        case let .message(message): message.at
        case let .activityRun(items): items.last?.at ?? head.at
        case let .assistantTurn(turn): turn.messages.last?.at ?? head.at
        }
    }
    public var role: Message.Role { head.role }
    public var kind: Message.Kind { head.kind }
    public var senderName: String? { head.from?.name }
}

/// The one line a roster row shows under a chat's name.
///
/// Folded by the same rule as the transcript, and for the same reason: a
/// reader who has turned activity off has said they do not want to see tool
/// calls, and the roster is where they see the most of them — one per chat,
/// on the screen they spend the most time on. Reading the preview off the
/// raw last message made "Hidden" mean "hidden in one place".
public func rosterPreview(_ messages: [Message], detail: ActivityDetail) -> String {
    // The digest is a row in the chat now, as a chip, but never the line
    // under a chat's name: it follows every reply, so it would be the
    // preview of every chat and say nothing about any of them.
    let messages = messages.filter { $0.kind != .digest }
    if let reacted = reactionPreview(messages) { return reacted }
    guard let last = transcriptRows(messages, detail: detail).last else { return "" }
    switch last {
    case let .message(message):
        return previewText(of: message)
    case let .activityRun(items):
        let running = items.contains { $0.tool?.ok == nil }
        return "\(running ? "Running" : "Ran") \(items.count) steps"
    case let .assistantTurn(turn):
        return turn.label
    }
}

/// "Mira reacted 👍 to “okay thanks”", while someone else's reaction to the
/// person's newest line is the last thing that happened besides steps.
func reactionPreview(_ messages: [Message]) -> String? {
    guard let newest = messages.last(where: { $0.kind != .activity && $0.kind != .screen }),
          newest.role == .user, let text = newest.text, !text.isEmpty,
          let reaction = (newest.reactions ?? []).filter({ $0.by != "user" && $0.name != nil })
            .max(by: { ($0.at ?? 0) < ($1.at ?? 0) }),
          let name = reaction.name else { return nil }
    let line = text.split(whereSeparator: \.isNewline).joined(separator: " ")
    let excerpt = line.count > 60 ? String(line.prefix(59)) + "…" : line
    return "\(name) reacted \(reaction.emoji) to “\(excerpt)”"
}

/// What a single message reads as in a roster row.
func previewText(of message: Message) -> String {
    switch message.kind {
    case .text:
        if let task = message.webhookContent?.task { return task }
        if let text = message.text, !text.isEmpty { return text }
        // A bot that only sent a file says so by its name.
        return message.attachedFiles.first?.name ?? ""
    // a pending card's question is the preview, in its short form; the
    // roster row already says "waiting on you" beside it
    case .options:
        guard let card = message.card else { return "" }
        return card.isPending ? card.previewLine : card.headline
    case .secret:
        return message.secret?.label ?? message.text ?? "Credential required"
    case .activity: return message.tool?.label ?? ""
    case .screen: return "Screenshot"
    case .digest: return ""
    case .compaction: return message.compaction?.chipText ?? message.text ?? ""
    case .routineRun: return message.routineRun?.previewLine ?? message.text ?? ""
    case .unknown: return message.text ?? ""
    }
}

/// Rows the harness writes about a turn rather than in it: tool chips and,
/// since Phase 0, the digest and compaction receipts. Hidden together,
/// because a reader who turned activity off does not want the summary of
/// exactly those calls either.
/// A status row the server writes while a turn runs ("notice: Qwen hit a
/// rate limit and is retrying"). It tells the reader what the bot is doing,
/// so, like desktop's statusActivity, it is never hidden or folded with the
/// tool chips.
public func isStatusNotice(_ message: Message) -> Bool {
    message.kind == .activity && (message.tool?.name.hasPrefix("notice:") ?? false)
}

/// A turn that failed is stored as an activity row named "error: <what went
/// wrong>" (shared/failed-turn.ts on the computer). The cause without that
/// marker; nil for any other row. The chip and the roster preview both read
/// it here, so neither shows the marker.
public func failedTurnCause(_ name: String) -> String? {
    guard name.hasPrefix("error:") else { return nil }
    return name.dropFirst("error:".count).trimmingCharacters(in: .whitespaces)
}

/// A failed turn's row. Like a status notice it is never hidden: it is the
/// only sign the bot did not answer, and desktop always shows it too.
public func isFailedTurn(_ message: Message) -> Bool {
    message.kind == .activity && message.tool.flatMap { failedTurnCause($0.name) } != nil
}

extension ToolActivity {
    /// What the chip and the roster say: a failed turn's cause, or the step.
    public var label: String { failedTurnCause(name) ?? name }
}

/// A row the desktop draws as one centered line in a bot's chat: a side job,
/// two bots' exchange, or a check-back. Like a status notice it is never
/// hidden or folded into a run of tool chips.
public func isOneChatLine(_ message: Message) -> Bool {
    message.kind == .activity && (message.threadRef != nil || message.checkBack != nil)
}

func isFinishedToolStep(_ message: Message) -> Bool {
    guard message.kind == .activity, let tool = message.tool, tool.ok == true,
          message.comm == nil, !isOneChatLine(message), failedTurnCause(tool.name) == nil
    else { return false }
    return !["recovery:", "notice:", "stopped:"].contains { tool.name.hasPrefix($0) }
}

public func isActivityReceipt(_ message: Message) -> Bool {
    switch message.kind {
    case .activity, .digest, .compaction: return true
    default: return false
    }
}

/// The messages a bot has written so far in the turn it is still working on,
/// before any of them is known to be its answer.
public struct LiveNarration: Equatable, Sendable {
    /// Rows the transcript leaves out while the turn runs.
    public let hiddenIds: Set<String>

    public static let none = LiveNarration(hiddenIds: [])
}

/// At Hidden, a working bot's in-between messages ("Let me check the logs")
/// stay out of the transcript; the typing bubble alone says it is working.
///
/// Only the turn answering the latest message, only while the bot works, and
/// only until the server marks the turn's final reply: then the transcript
/// shows the turn as at every other level. A turn that ends
/// without that mark (an older desktop, a crash) is no longer busy, so its
/// messages show as bubbles and nothing it said is lost.
public func liveNarration(_ messages: [Message], busy: Bool, detail: ActivityDetail) -> LiveNarration {
    guard busy, detail == .hidden else { return .none }
    let lastUser = messages.lastIndex { $0.role == .user }
    let recent = messages[(lastUser.map { $0 + 1 } ?? 0)...]
    let said = recent.filter { $0.role == .bot && $0.kind == .text && !($0.turnId ?? "").isEmpty }
    guard let turn = said.last?.turnId else { return .none }
    let narration = said.filter { $0.turnId == turn }
    guard !narration.contains(where: { $0.turnTerminal == true }) else { return .none }
    return LiveNarration(hiddenIds: Set(narration.map(\.id)))
}

/// Folds a transcript to the requested level of detail.
///
/// A failed step is never folded away: the reason to turn activity down is
/// the successful noise, and losing the one chip that says something went
/// wrong would make `reduced` a worse default than `full`.
///
/// A digest is a row of its own, drawn as a chip: never folded into a run
/// of the tool chips it summarises, never counted as one of their steps,
/// and gone with them when activity is hidden.
///
/// A finished turn folds behind "Worked for": in a group, the members'
/// narration (`foldsNarration`); in a bot chat, only its finished tool steps
/// at Reduced, while Hidden and Full fold nothing.
public func transcriptRows(_ messages: [Message], detail: ActivityDetail, foldsNarration: Bool = true) -> [TranscriptRow] {
    func folded(_ message: Message) -> Bool {
        if foldsNarration { return message.role == .bot && message.kind == .text }
        return detail == .reduced && isFinishedToolStep(message)
    }
    // Fold only explicitly completed turns; never guess that the last reply
    // is final on an older server or while the bot is still working.
    var pending: [String: [Message]] = [:]
    var startedAt: [String: Double] = [:]
    var lastUserAt: Double?
    var folds: [String: AssistantTurnFold] = [:]
    var hiddenIDs = Set<String>()
    for message in messages {
        if message.role == .user { lastUserAt = message.at }
        guard let turnID = message.turnId, !turnID.isEmpty else { continue }
        if startedAt[turnID] == nil { startedAt[turnID] = lastUserAt ?? message.at }
        if message.role == .bot, message.kind == .text, message.turnTerminal == true {
            guard let items = pending.removeValue(forKey: turnID), !items.isEmpty else { continue }
            folds[items[0].id] = AssistantTurnFold(
                turnId: turnID, messages: items,
                elapsed: max(0, message.at - (startedAt[turnID] ?? items[0].at))
            )
            hiddenIDs.formUnion(items.map(\.id))
        } else if folded(message) {
            pending[turnID, default: []].append(message)
        }
    }

    var rows: [TranscriptRow] = []
    var run: [Message] = []

    // A run of one is not worth a summary — emit the chip itself.
    func flush() {
        if run.count > 1 {
            rows.append(.activityRun(run))
        } else {
            rows.append(contentsOf: run.map(TranscriptRow.message))
        }
        run.removeAll()
    }

    for message in messages {
        if let turn = folds[message.id] {
            flush()
            rows.append(.assistantTurn(turn))
            continue
        }
        if hiddenIDs.contains(message.id) { continue }
        if detail != .full, message.card?.leavesTranscriptWhenSettled == true { continue }
        if detail == .hidden && isActivityReceipt(message) && !isStatusNotice(message) && !isFailedTurn(message)
            && !isOneChatLine(message) { continue }
        // A turn that touched nothing leaves a digest with nothing to show;
        // an empty row would still cost the transcript a gap.
        if message.kind == .digest && DigestSummary(text: message.text ?? "").isEmpty { continue }
        if detail != .reduced {
            rows.append(.message(message))
            continue
        }
        guard message.kind == .activity else {
            flush()
            rows.append(.message(message))
            continue
        }
        if message.tool?.ok == false || isStatusNotice(message) || isOneChatLine(message) {
            flush()
            rows.append(.message(message))
            continue
        }
        run.append(message)
    }
    flush()
    return rows
}
