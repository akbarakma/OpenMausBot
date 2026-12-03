import Foundation

/// Upstream's hand-off rows: the ask and, later, its result.
public struct RoomRequest: Codable, Hashable, Sendable {
    public var id: String?
    public var phase: String?
}

/// A message the person sent straight to a bot through another surface.
public struct SentDirectly: Codable, Hashable, Sendable {
    public var name: String?
    public var room: String?
}

/// The first line of an automation's post in a bot's chat (`WireMessage.automation`).
public struct AutomationLine: Codable, Hashable, Sendable {
    public var runId: String?
    public var name: String
    /// schedule, webhook, app, wait or manual. Raw, so a new trigger still decodes.
    public var trigger: String?
    public var executionThreadId: String?
    public var scheduledFor: Double?
    public var needsYou: Bool?
    public var failed: Bool?
    public var partial: Bool?
    public var quiet: Bool?
    public var copyOf: String?

    public init(name: String, trigger: String? = nil, executionThreadId: String? = nil, scheduledFor: Double? = nil,
                needsYou: Bool? = nil, failed: Bool? = nil, partial: Bool? = nil, quiet: Bool? = nil, copyOf: String? = nil) {
        self.name = name
        self.trigger = trigger
        self.executionThreadId = executionThreadId
        self.scheduledFor = scheduledFor
        self.needsYou = needsYou
        self.failed = failed
        self.partial = partial
        self.quiet = quiet
        self.copyOf = copyOf
    }
}

public enum AutomationTone: Sendable {
    case failed, asking
}

extension AutomationLine {
    /// Whether the post failed or still waits on the person. A question
    /// the person answered after the post no longer waits.
    public func tone(card: OptionCard?, answeredLater: Bool) -> AutomationTone? {
        if failed == true { return .failed }
        guard needsYou == true else { return nil }
        if let card { return card.isPending ? .asking : nil }
        return copyOf != nil || !answeredLater ? .asking : nil
    }

    /// "didn't finish", "partly done" or "needs you" after the name and time.
    public func status(_ tone: AutomationTone?) -> String? {
        if partial == true { return "partly done" }
        switch tone {
        case .failed: return "didn't finish"
        case .asking: return "needs you"
        case nil: return nil
        }
    }

    public var symbol: String {
        switch trigger {
        case "schedule": "clock"
        case "webhook": "link"
        case "app": "powerplug"
        case "wait": "hourglass"
        case "manual": "play"
        default: "bolt"
        }
    }
}

/// A check-back's quiet line (`WireMessage.checkBack`), patched as it moves on.
public struct CheckBackLine: Codable, Hashable, Sendable {
    public var id: String
    public var dueAt: Double
    /// pending, started, cancelled, dropped or failed.
    public var status: String
    public var note: String?
    public var startedAt: Double?
    public var why: String?

    public init(id: String, dueAt: Double, status: String, note: String? = nil, startedAt: Double? = nil, why: String? = nil) {
        self.id = id
        self.dueAt = dueAt
        self.status = status
        self.note = note
        self.startedAt = startedAt
        self.why = why
    }

    public var isPending: Bool { status == "pending" }

    /// "Will check back Fri 09:00", or the time alone when it is today.
    public func text(now: Date = Date(), calendar: Calendar = .current, locale: Locale = .current) -> String {
        switch status {
        case "pending": return "Will check back \(Self.when(dueAt, now: now, calendar: calendar, locale: locale))"
        case "started": return "Checked back \(Self.when(startedAt ?? dueAt, now: now, calendar: calendar, locale: locale))"
        case "failed": return "Couldn't check back \(Self.when(dueAt, now: now, calendar: calendar, locale: locale))"
        default: return "Check-back cancelled"
        }
    }

    static func when(_ at: Double, now: Date, calendar: Calendar, locale: Locale) -> String {
        let date = Date(timeIntervalSince1970: at / 1000)
        let clock = date.formatted(Date.FormatStyle(locale: locale, calendar: calendar).hour().minute())
        if calendar.isDate(date, inSameDayAs: now) { return clock }
        let week: TimeInterval = 6 * 24 * 60 * 60
        var day = Date.FormatStyle(locale: locale, calendar: calendar).weekday(.abbreviated)
        if abs(date.timeIntervalSince(now)) >= week { day = day.day().month(.abbreviated) }
        return "\(date.formatted(day)) \(clock)"
    }
}

/// One line of two bots' exchange, from `GET /api/bots/<a>/exchange/<b>`.
public struct ExchangeLine: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var at: Double
    public var botId: String
    public var text: String
    /// working, failed or cancelled while the reply is not in.
    public var status: String?

    public init(id: String, at: Double, botId: String, text: String, status: String? = nil) {
        self.id = id
        self.at = at
        self.botId = botId
        self.text = text
        self.status = status
    }

    public var date: Date { Date(timeIntervalSince1970: at / 1000) }
    public var isReply: Bool { id.hasSuffix(":reply") }
}

public struct ExchangePage: Codable, Sendable {
    public var lines: [ExchangeLine]
}

/// What a hand-off row in a bot's Main Chat stands for.
public enum OneChatRow: Hashable, Sendable {
    /// Two bots messaged each other; `sent` when this chat's bot did the asking or replying.
    case exchange(ownId: String, peerId: String, sent: Bool)
    case sideJob(ownId: String, threadId: String, title: String, ended: Bool, outcome: SideJobOutcome)

    public enum SideJobOutcome: Hashable, Sendable {
        case finished, failed, stopped
    }

    /// The asking bot's chat has upstream's sent and result rows, naming the
    /// other bot's thread. The answering bot's chat has the server's "Message
    /// from" and "Replied to" rows, naming its own hidden thread that the
    /// asking bot opened. A side job's rows name a hidden thread the bot
    /// opened on itself.
    public static func of(_ message: Message, threadId: String, bots: [Bot]) -> OneChatRow? {
        guard let ref = message.threadRef, message.sentDirectly == nil else { return nil }
        func holds(_ bot: Bot) -> Bool {
            bot.threadId == threadId || bot.mainThreadId == threadId || bot.tasks?.contains { $0.threadId == threadId } == true
        }
        guard let own = bots.first(where: holds) else { return nil }
        let known = Set(bots.map(\.id))
        if ref.botId == own.id {
            let opener = own.tasks?.first { $0.threadId == ref.threadId }?.openedBy?.botId
            if opener == own.id {
                let name = message.tool?.name ?? ""
                let outcome: SideJobOutcome = message.tool?.ok != false ? .finished
                    : name.hasPrefix("#\(ref.title) — cancelled:") ? .stopped : .failed
                return .sideJob(ownId: own.id, threadId: ref.threadId, title: ref.title,
                                ended: message.roomRequest?.phase == "result", outcome: outcome)
            }
            guard let opener, known.contains(opener) else { return nil }
            return .exchange(ownId: own.id, peerId: opener, sent: message.tool?.name.hasPrefix("Replied to ") == true)
        }
        guard known.contains(ref.botId) else { return nil }
        if message.roomRequest?.phase == "result" { return .exchange(ownId: own.id, peerId: ref.botId, sent: false) }
        return message.from?.botId == own.id ? .exchange(ownId: own.id, peerId: ref.botId, sent: true) : nil
    }

    /// A side job's start row: the desktop draws nothing for it.
    public var isHidden: Bool {
        if case let .sideJob(_, _, _, ended, _) = self { return !ended }
        return false
    }
}

/// A row a bot's Main Chat leaves out: a quiet automation run, a change that
/// applied without asking, a check-back, a side job, or the prompt an
/// automation started a turn with.
public func movedToActivity(_ message: Message, threadId: String, bots: [Bot]) -> Bool {
    guard bots.contains(where: { $0.threadId == threadId || $0.mainThreadId == threadId }) else { return false }
    if message.automation?.quiet == true || message.checkBack != nil { return true }
    if message.role == .user, message.automated == true, message.peerAsk == nil { return true }
    if let card = message.card, card.autoApplied == true, card.answered == "allow", card.held == nil { return true }
    if case .sideJob = OneChatRow.of(message, threadId: threadId, bots: bots) { return true }
    return false
}

extension CompanionState {
    /// The lines a chat's roster row and update pill read from, so a line
    /// the chat leaves to Activity never becomes its preview.
    func chatLines(forThread threadId: String) -> [Message] {
        visibleTranscript(forThread: threadId).filter { !movedToActivity($0, threadId: threadId, bots: bots) }
    }
}
