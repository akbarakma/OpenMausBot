import XCTest
@testable import CompanionCore

final class OneChatTests: XCTestCase {
    func testAskingBotSeesMessagedAndTheResultAsMessageFrom() {
        let bots = [bot("mira", main: "mira-main"), bot("kara", main: "kara-main")]
        let ref = ThreadRef(botId: "kara", threadId: "kara-job", title: "Calendar")
        let ask = row(ref: ref, from: "mira", phase: "request")
        let result = row(ref: ref, phase: "result")

        XCTAssertEqual(OneChatRow.of(ask, threadId: "mira-main", bots: bots), .exchange(ownId: "mira", peerId: "kara", sent: true))
        XCTAssertEqual(OneChatRow.of(result, threadId: "mira-main", bots: bots), .exchange(ownId: "mira", peerId: "kara", sent: false))
    }

    func testAnsweringBotSeesMessageFromAndRepliedTo() {
        var kara = bot("kara", main: "kara-main")
        kara.tasks = [task("kara-job", openedBy: "mira")]
        let bots = [bot("mira", main: "mira-main"), kara]
        let ref = ThreadRef(botId: "kara", threadId: "kara-job", title: "Calendar")

        XCTAssertEqual(
            OneChatRow.of(row(ref: ref, tool: "Message from Mira: free Friday?"), threadId: "kara-main", bots: bots),
            .exchange(ownId: "kara", peerId: "mira", sent: false))
        XCTAssertEqual(
            OneChatRow.of(row(ref: ref, tool: "Replied to Mira: after 13:00"), threadId: "kara-main", bots: bots),
            .exchange(ownId: "kara", peerId: "mira", sent: true))
    }

    func testSideJobShowsOnlyItsEndAndReadsFailedOrStopped() {
        var mira = bot("mira", main: "mira-main")
        mira.tasks = [task("job", openedBy: "mira")]
        let ref = ThreadRef(botId: "mira", threadId: "job", title: "Draft invoice")

        let start = OneChatRow.of(row(ref: ref, phase: "request"), threadId: "mira-main", bots: [mira])
        XCTAssertEqual(start?.isHidden, true)
        XCTAssertEqual(
            OneChatRow.of(row(ref: ref, phase: "result", tool: "#Draft invoice replied", ok: true), threadId: "mira-main", bots: [mira]),
            .sideJob(ownId: "mira", threadId: "job", title: "Draft invoice", ended: true, outcome: .finished))
        XCTAssertEqual(
            OneChatRow.of(row(ref: ref, phase: "result", tool: "#Draft invoice — cancelled: by you", ok: false), threadId: "mira-main", bots: [mira]),
            .sideJob(ownId: "mira", threadId: "job", title: "Draft invoice", ended: true, outcome: .stopped))
        XCTAssertEqual(
            OneChatRow.of(row(ref: ref, phase: "result", tool: "#Draft invoice failed", ok: false), threadId: "mira-main", bots: [mira]),
            .sideJob(ownId: "mira", threadId: "job", title: "Draft invoice", ended: true, outcome: .failed))
    }

    func testAnUnknownPeerOrADirectSendIsNoLine() {
        let bots = [bot("mira", main: "mira-main")]
        let ref = ThreadRef(botId: "gone", threadId: "x", title: "X")
        XCTAssertNil(OneChatRow.of(row(ref: ref, phase: "result"), threadId: "mira-main", bots: bots))
        var direct = row(ref: ThreadRef(botId: "mira", threadId: "mira-main", title: "Main"), phase: "result")
        direct.sentDirectly = SentDirectly(name: "Akbar")
        XCTAssertNil(OneChatRow.of(direct, threadId: "mira-main", bots: bots))
    }

    func testOneChatLinesStayVisibleWhenActivityIsHidden() {
        let ref = ThreadRef(botId: "kara", threadId: "k", title: "K")
        var checkBack = row(ref: nil, tool: "check back")
        checkBack.checkBack = CheckBackLine(id: "c1", dueAt: 1, status: "pending")
        let exchange = row(ref: ref, phase: "result")
        let rows = transcriptRows([exchange, checkBack, row(ref: nil, tool: "Read file")], detail: .hidden)
        XCTAssertEqual(rows.map(\.id), [exchange.id, checkBack.id])
        XCTAssertEqual(transcriptRows([exchange, checkBack], detail: .reduced).count, 2)
    }

    func testAutomationToneFailsAsksAndSettlesOnceAnswered() {
        XCTAssertEqual(AutomationLine(name: "Sync", failed: true).tone(card: nil, answeredLater: false), .failed)
        let asks = AutomationLine(name: "Digest", needsYou: true)
        XCTAssertEqual(asks.tone(card: nil, answeredLater: false), .asking)
        XCTAssertNil(asks.tone(card: nil, answeredLater: true))
        XCTAssertNil(AutomationLine(name: "Sweep", quiet: true).tone(card: nil, answeredLater: false))
        XCTAssertEqual(asks.status(.asking), "needs you")
    }

    func testCheckBackReadsTheTimeAloneTodayAndTheWeekdayLater() {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Jakarta")!
        let locale = Locale(identifier: "en_GB")
        let now = calendar.date(from: DateComponents(year: 2026, month: 12, day: 2, hour: 10))!
        let today = calendar.date(from: DateComponents(year: 2026, month: 12, day: 2, hour: 14, minute: 25))!
        let friday = calendar.date(from: DateComponents(year: 2026, month: 12, day: 4, hour: 9))!

        XCTAssertEqual(CheckBackLine(id: "a", dueAt: today.timeIntervalSince1970 * 1000, status: "pending")
            .text(now: now, calendar: calendar, locale: locale), "Will check back 14:25")
        XCTAssertEqual(CheckBackLine(id: "b", dueAt: friday.timeIntervalSince1970 * 1000, status: "pending")
            .text(now: now, calendar: calendar, locale: locale), "Will check back Fri 09:00")
        XCTAssertEqual(CheckBackLine(id: "c", dueAt: 1, status: "cancelled").text(), "Check-back cancelled")
    }

    func testMessageDecodesTheOneChatFields() throws {
        let json = """
        {"id":"m","role":"bot","kind":"text","at":1,"text":"Nothing new",
         "automation":{"routineId":"r","runId":"x","name":"Sweep","trigger":"schedule","executionThreadId":"t","scheduledFor":5,"quiet":true},
         "roomRequest":{"id":"q","phase":"result"},"checkBack":{"id":"c","dueAt":9,"status":"pending","note":"n"}}
        """
        let message = try JSONDecoder().decode(Message.self, from: Data(json.utf8))
        XCTAssertEqual(message.automation?.quiet, true)
        XCTAssertEqual(message.roomRequest?.phase, "result")
        XCTAssertEqual(message.checkBack?.status, "pending")
    }

    func testMainChatLeavesQuietRunsChangesCheckBacksAndSideJobsToActivity() throws {
        var mira = bot("mira", main: "mira-main")
        mira.tasks = [task("job", openedBy: "mira"), task("pair", openedBy: "kara")]
        let bots = [mira, bot("kara", main: "kara-main")]
        let moved = { (message: Message) in movedToActivity(message, threadId: "mira-main", bots: bots) }

        let quiet = try JSONDecoder().decode(Message.self, from: Data("""
        {"id":"q","role":"bot","kind":"text","at":1,"text":"Nothing new","automation":{"name":"Sweep","quiet":true}}
        """.utf8))
        let applied = try JSONDecoder().decode(Message.self, from: Data("""
        {"id":"a","role":"bot","kind":"options","at":1,"card":{"title":"Skill updated","subtitle":"","options":[],"answered":"allow","autoApplied":true}}
        """.utf8))
        var asked = applied
        asked.card?.autoApplied = nil
        var checkBack = row(ref: nil)
        checkBack.checkBack = CheckBackLine(id: "c", dueAt: 9, status: "pending")
        let job = ThreadRef(botId: "mira", threadId: "job", title: "Draft invoice")
        let exchange = row(ref: ThreadRef(botId: "mira", threadId: "pair", title: "@kara"), tool: "Message from Kara")
        let waitPrompt = try JSONDecoder().decode(Message.self, from: Data("""
        {"id":"w","role":"user","kind":"text","at":1,"text":"[Wait finished: the build] Deploy it.","automated":true}
        """.utf8))
        let chiefNotice = try JSONDecoder().decode(Message.self, from: Data("""
        {"id":"n","role":"user","kind":"text","at":1,"text":"Kara's run failed","automated":true,"peerAsk":{"botId":"kara","name":"Kara"}}
        """.utf8))

        XCTAssertTrue(moved(quiet))
        XCTAssertTrue(moved(applied))
        XCTAssertTrue(moved(checkBack))
        XCTAssertTrue(moved(row(ref: job, phase: "request")))
        XCTAssertTrue(moved(row(ref: job, phase: "result", tool: "#Draft invoice replied")))
        XCTAssertFalse(moved(asked))
        XCTAssertFalse(moved(exchange))
        XCTAssertTrue(moved(waitPrompt))
        XCTAssertFalse(moved(chiefNotice))
        XCTAssertFalse(movedToActivity(applied, threadId: "job", bots: bots))
    }

    func testARowMovedToActivityIsNeverTheChatsPreview() {
        var state = CompanionState()
        state.bots = [bot("mira", main: "mira-main")]
        var answer = Message(id: "a", role: .bot, kind: .text, at: 1)
        answer.text = "Booked Friday"
        var checkBack = row(ref: nil)
        checkBack.checkBack = CheckBackLine(id: "c", dueAt: 9, status: "pending")
        state.messages["mira-main"] = [answer, checkBack]

        XCTAssertEqual(RosterPreviewCache().preview(forThread: "mira-main", in: state, detail: .full), "Booked Friday")
    }

    private func bot(_ id: String, main: String) -> Bot {
        Bot(
            id: id, threadId: main, name: id.capitalized, title: "", description: "", notifications: true,
            color: "green", unread: false, modelSelection: ModelSelection(instanceId: "e", model: "m"), createdAt: 1,
            mainThreadId: main
        )
    }

    private func task(_ id: String, openedBy: String) -> BotTask {
        var task = BotTask(threadId: id, title: id, createdAt: 1)
        task.openedBy = ThreadOpener(botId: openedBy, name: openedBy.capitalized, at: 1)
        return task
    }

    private func row(ref: ThreadRef?, from: String? = nil, phase: String? = nil, tool: String = "step", ok: Bool = true) -> Message {
        var message = Message(id: "m-\(ref?.botId ?? "nil")-\(tool)-\(phase ?? "")", role: .bot, kind: .activity, at: 1)
        message.threadRef = ref
        message.tool = ToolActivity(name: tool, ok: ok)
        message.from = from.map { Sender(botId: $0, name: $0, color: "green") }
        message.roomRequest = phase.map { RoomRequest(id: "q", phase: $0) }
        return message
    }
}
