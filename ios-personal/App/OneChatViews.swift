import CompanionCore
import SwiftUI

/// A hand-off row as the chat draws it, with the other bot's face when there is one.
struct OneChatDisplay: Equatable {
    let row: OneChatRow
    let peer: Bot?

    init(row: OneChatRow, bots: [Bot]) {
        self.row = row
        if case let .exchange(_, peerId, _) = row, var peer = bots.first(where: { $0.id == peerId }) {
            // Only the face is drawn; dropping the rest keeps the row from redrawing on every task update.
            peer.tasks = nil
            peer.messages = nil
            self.peer = peer
        } else {
            self.peer = nil
        }
    }
}

/// What a centered line opens over the chat.
enum WorkSheet: Identifiable, Equatable {
    case exchange(a: String, b: String)
    case thread(ThreadRef)

    var id: String {
        switch self {
        case let .exchange(a, b): "exchange.\(a).\(b)"
        case let .thread(ref): "thread.\(ref.threadId)"
        }
    }
}

/// The one-line shape every centered chat line shares. A line that opens
/// something gets a soft fill, so it reads as tappable without hover.
private struct CenteredLine: ViewModifier {
    var tappable = false

    func body(content: Content) -> some View {
        content
            .font(.system(size: 13))
            .foregroundStyle(Color.secondary)
            .lineLimit(1)
            .padding(.horizontal, 10)
            .frame(minHeight: 28)
            .background {
                if tappable { RoundedRectangle(cornerRadius: 9, style: .continuous).fill(Color.primary.opacity(0.06)) }
            }
    }
}

private extension View {
    func centeredLine(tappable: Bool = false) -> some View { modifier(CenteredLine(tappable: tappable)) }
}

struct OneChatLineView: View {
    let display: OneChatDisplay
    let actions: TranscriptActions

    var body: some View {
        line.frame(maxWidth: .infinity)
    }

    @ViewBuilder private var line: some View {
        switch display.row {
        case let .exchange(ownId, _, sent):
            if let peer = display.peer {
                exchangeLine(ownId: ownId, peer: peer, sent: sent)
            }
        case let .sideJob(ownId, threadId, title, _, outcome):
            sideJobLine(ThreadRef(botId: ownId, threadId: threadId, title: title), outcome: outcome)
        }
    }
}

extension OneChatLineView {
    private func exchangeLine(ownId: String, peer: Bot, sent: Bool) -> some View {
        let open: () -> Void = { actions.openWork(.exchange(a: ownId, b: peer.id)) }
        return Button(action: open) {
            HStack(spacing: 5) {
                Text(verbatim: sent ? "Messaged" : "Message from")
                BotAvatarView(bot: peer, size: 16)
                Text(verbatim: peer.name)
                    .fontWeight(.semibold)
                    .foregroundStyle(Color.primary)
            }
            .centeredLine(tappable: true)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(Text(verbatim: "Open the exchange with \(peer.name)"))
        .accessibilityIdentifier("exchange-line-\(peer.id)")
    }
}

extension OneChatLineView {
    private func sideJobLine(_ ref: ThreadRef, outcome: OneChatRow.SideJobOutcome) -> some View {
        let label = outcome == .failed ? "Side job failed" : outcome == .stopped ? "Side job stopped" : "Side job finished"
        let tint: Color = outcome == .failed ? .red : .secondary
        let open: () -> Void = { actions.openWork(.thread(ref)) }
        return Button(action: open) {
            HStack(spacing: 5) {
                Text(verbatim: label).foregroundStyle(tint)
                Text(verbatim: "·")
                Text(verbatim: ref.title)
                    .fontWeight(.semibold)
                    .foregroundStyle(outcome == .failed ? Color.red : Color.primary)
            }
            .centeredLine(tappable: true)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("side-job-line-\(ref.threadId)")
    }
}

struct CheckBackLineView: View {
    let line: CheckBackLine
    let actions: TranscriptActions
    @State private var cancelling = false
    @State private var failed = false

    var body: some View {
        HStack(spacing: 5) {
            Image(systemName: "clock")
                .font(.system(size: 12))
            Text(verbatim: line.text())
                .foregroundStyle(line.status == "failed" ? Color.red : Color.secondary)
            if line.isPending {
                Text(verbatim: "·")
                Button("Cancel") {
                    cancelling = true
                    failed = false
                    Task {
                        failed = !(await actions.cancelCheckBack(line))
                        cancelling = false
                    }
                }
                .fontWeight(.semibold)
                .foregroundStyle(Color.accentColor)
                .disabled(cancelling)
                .frame(minHeight: 44)
                .contentShape(Rectangle())
                if failed {
                    Text("Couldn't cancel")
                        .foregroundStyle(Color.red)
                }
            }
        }
        .centeredLine()
        .frame(maxWidth: .infinity)
        .accessibilityIdentifier("check-back-\(line.status)")
    }
}

/// An automation post's first line: what started it, its name and time, and
/// how it ended. It opens the run when the phone holds the run's thread.
struct AutomationHeadView: View {
    let line: AutomationLine
    let at: Date
    let tone: AutomationTone?
    let run: ThreadRef?
    let actions: TranscriptActions
    var inBubble = false

    private var statusColor: Color {
        line.partial == true || tone == .asking ? .orange : tone == .failed ? .red : .secondary
    }

    var body: some View {
        let label = HStack(spacing: 5) {
            Image(systemName: line.symbol)
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(tone == nil && line.partial != true ? Color.secondary : statusColor)
            Text(verbatim: line.name)
                .fontWeight(.semibold)
            Text(verbatim: "·")
            Text(line.scheduledFor.map { Date(timeIntervalSince1970: $0 / 1000) } ?? at, style: .time)
            if let status = line.status(tone) {
                Text(verbatim: "·")
                Text(verbatim: status).foregroundStyle(statusColor)
            } else if line.quiet == true {
                Text(verbatim: "·")
                Text("Nothing new")
            }
        }
        .font(.system(size: 12))
        .foregroundStyle(Color.secondary)
        .lineLimit(1)
        // Inside a bubble the tap area grows past the label instead of padding the bubble's top.
        .frame(minHeight: inBubble ? nil : run == nil ? 20 : 32)
        .contentShape(Rectangle().inset(by: inBubble ? -10 : 0))

        if let run {
            Button { actions.openWork(.thread(run)) } label: { label }
                .buttonStyle(.plain)
                .accessibilityLabel("Open the \(line.name) run")
        } else {
            label
        }
    }
}

extension AutomationTone {
    var edge: Color { self == .failed ? .red : .orange }
}

// MARK: - Sheets

/// Two bots' messages to each other, as one conversation. It reloads while
/// either bot works, so a reply lands while the sheet is open.
struct ExchangeSheet: View {
    let a: String
    let b: String
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    @AppStorage(PrefKey.chatBackdrop) private var chatBackdropRaw = ChatBackdrop.fallback.rawValue
    @State private var lines: [ExchangeLine]?
    @State private var atBottom = true
    @State private var failed = false

    private var botA: Bot? { session.state.bot(a) }
    private var botB: Bot? { session.state.bot(b) }

    /// Changes whenever either bot's conversations move.
    private var refreshKey: String {
        [botA, botB].map { bot in
            let newest = bot?.tasks?.map(\.listStamp).max() ?? 0
            return "\(newest)|\(bot?.busy == true)"
        }.joined(separator: "/")
    }

    var body: some View {
        NavigationStack {
            content
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(ChatBackdrop.screenFill(stored: chatBackdropRaw, scheme: colorScheme).ignoresSafeArea())
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .principal) { header }
                    ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } }
                }
        }
        .task(id: refreshKey) { await load() }
    }

    private var header: some View {
        HStack(spacing: 6) {
            if let botA { BotAvatarView(bot: botA, size: 22) }
            Text(verbatim: botA?.name ?? "")
            Image(systemName: "arrow.left.arrow.right")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(Color.secondary)
            if let botB { BotAvatarView(bot: botB, size: 22) }
            Text(verbatim: botB?.name ?? "")
        }
        .font(.system(size: 15, weight: .semibold))
        .lineLimit(1)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var content: some View {
        if let lines, !lines.isEmpty {
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(alignment: .leading, spacing: 12) {
                        ForEach(Array(lines.enumerated()), id: \.element.id) { index, line in
                            if index == 0 || !Calendar.current.isDate(line.date, inSameDayAs: lines[index - 1].date) {
                                Text(RelativeStamp.day(line.date))
                                    .font(.system(size: 12, weight: .medium))
                                    .foregroundStyle(Color.secondary)
                                    .frame(maxWidth: .infinity)
                                    .padding(.top, 4)
                            }
                            row(line).id(line.id)
                        }
                    }
                    .padding(.horizontal, 14)
                    .padding(.vertical, 12)
                }
                .onScrollGeometryChange(for: Bool.self) { geometry in
                    geometry.contentOffset.y + geometry.containerSize.height >= geometry.contentSize.height - 48
                } action: { _, near in atBottom = near }
                .onAppear { proxy.scrollTo(lines.last?.id, anchor: .bottom) }
                .onValueChange(of: lines.last?.id) { id in if atBottom { proxy.scrollTo(id, anchor: .bottom) } }
            }
        } else if lines != nil {
            Text("These bots have not messaged each other yet.")
                .font(.system(size: 15))
                .foregroundStyle(Color.secondary)
                .multilineTextAlignment(.center)
                .padding(32)
        } else if failed {
            VStack(spacing: 12) {
                Text("Couldn't load the exchange.")
                    .foregroundStyle(Color.secondary)
                Button("Retry") { Task { await load() } }
            }
        } else {
            ProgressView()
        }
    }

    private func row(_ line: ExchangeLine) -> some View {
        let bot = line.botId == a ? botA : botB
        return HStack(alignment: .top, spacing: 8) {
            if let bot { BotAvatarView(bot: bot, size: 26) } else { Color.clear.frame(width: 26, height: 26) }
            VStack(alignment: .leading, spacing: 3) {
                Text(verbatim: bot?.name ?? "")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(MausPalette.color(bot?.color ?? "blue"))
                    .padding(.leading, 4)
                Group {
                    if line.text.isEmpty {
                        Text(line.status == "failed" ? "Did not finish." : line.status == "cancelled" ? "Stopped before it answered." : "Working on it…")
                            .italic()
                            .foregroundStyle(Color.secondary)
                    } else {
                        MarkdownText(source: line.text)
                            .foregroundStyle(Color.primary)
                    }
                }
                .font(.system(size: 15))
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(BubbleColor.theirs))
                if line.isReply, !line.text.isEmpty {
                    Text(line.date, style: .time)
                        .font(.system(size: 11))
                        .foregroundStyle(Color.secondary)
                        .padding(.leading, 4)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.trailing, 24)
        }
    }

    private func load() async {
        guard let fetched = await session.exchange(between: a, and: b) else {
            if lines == nil { failed = true }
            return
        }
        failed = false
        lines = fetched
    }
}

/// A side job or an automation run, read-only: what was asked and what the bot said.
struct WorkThreadSheet: View {
    let ref: ThreadRef
    @Environment(\.myBubble) private var myBubble
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    @AppStorage(PrefKey.chatBackdrop) private var chatBackdropRaw = ChatBackdrop.fallback.rawValue
    @State private var messages: [Message]?

    var body: some View {
        NavigationStack {
            Group {
                if let messages {
                    let shown = messages.filter { $0.kind == .text && !($0.text ?? "").isEmpty }
                    if shown.isEmpty {
                        Text("Nothing to show yet.")
                            .foregroundStyle(Color.secondary)
                    } else {
                        ScrollView {
                            LazyVStack(spacing: 10) {
                                ForEach(shown) { message in bubble(message) }
                            }
                            .padding(.horizontal, 14)
                            .padding(.vertical, 12)
                        }
                    }
                } else {
                    ProgressView()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(ChatBackdrop.screenFill(stored: chatBackdropRaw, scheme: colorScheme).ignoresSafeArea())
            .navigationTitle(ref.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }
        .task { messages = await session.threadMessages(ref.threadId) ?? [] }
    }

    private func bubble(_ message: Message) -> some View {
        let mine = message.role == .user
        return HStack {
            if mine { Spacer(minLength: 48) }
            MarkdownText(source: message.text ?? "")
                .font(.system(size: 15))
                .foregroundStyle(mine ? myBubble.ink : Color.primary)
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(RoundedRectangle(cornerRadius: 16, style: .continuous).fill(mine ? myBubble.fill : BubbleColor.theirs))
            if !mine { Spacer(minLength: 48) }
        }
    }
}
