// One conversation: the transcript, the approval cards, and the composer.
//
// The transcript is whatever the harness folded — settled text, tool chips,
// option cards, screenshots. This renders those and nothing else; it does
// not re-derive anything from provider events, because the server already
// did that and having two folds is how two clients start disagreeing.
import SwiftUI
import CompanionCore
import PhotosUI
import UniformTypeIdentifiers
import ImageIO
// Unconditional, because the uses below are: `Color(uiColor:)` and
// `UIImage(data:)` are reached on every path through this file. A
// `canImport` guard around the import alone does not make the file portable
// — it only moves the failure from "no such module" to "no such type", and
// hides that this view is iOS-only behind something that looks like it
// isn't. The App target is iOS; CompanionCore is where the portable half
// lives.
import UIKit
import AVFoundation

struct ChatView: View {
    let chat: Chat
    @State private var selectedThreadId: String
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.colorScheme) private var colorScheme
    @AppStorage(PrefKey.chatBackdrop) private var chatBackdropRaw = ChatBackdrop.fallback.rawValue
    @State private var scrollBox = TranscriptScrollBox()
    @State private var loadingEarlier = false
    @State private var draftSave: Task<Void, Never>?
    /// The composer's text. Held, not observed: a keystroke redraws the
    /// composer (`DraftReader`) and leaves this body and the transcript be.
    @State private var composerDraft = ComposerDraft()
    /// Where the transcript rows' taps go (see `TranscriptRouter`).
    @State private var router = TranscriptRouter()
    /// The last render's reading of the thread, reused while it is unchanged.
    @State private var snapshotMemo = TranscriptMemo()
    @State private var revealedMessageId: String?
    /// What scrolling and the keyboard report, kept by reference so none of
    /// it redraws this screen (see `TranscriptReading`).
    @State private var reading = TranscriptReading()
    @State private var showingTasks = false
    @State private var showingBrowser = false
    @State private var showingPlus = false
    @State private var showingProfile = false
    /// Threads lives in the bot's settings; the thread list opens once that
    /// sheet has gone, since one sheet cannot present while another closes.
    @State private var showCommandHUD = false
    @State private var shareFile: ShareFile?
    @State private var shownWork: WorkSheet?
    @State private var showingPhotoPicker = false
    @State private var showingFileImporter = false
    @State private var selectedPhotos: [PhotosPickerItem] = []
    @State private var attachments: [PendingMessageAttachment] = []
    private struct ComposerSnapshot {
        var text = ""
        var attachments: [PendingMessageAttachment] = []
        var error: String?
        var reply: ComposerReply?
    }

    private struct ActiveReply: Equatable {
        var threadId: String
        var reply: ComposerReply
    }
    @State private var threadDrafts: [String: ComposerSnapshot] = [:]
    @State private var preparingAttachments = false
    @State private var sendingMessage = false
    @State private var steering = false
    @State private var attachmentError: String?
    @State private var replyingTo: ActiveReply?
    @State private var openingFileName: String?
    @State private var fileOpenError: String?
    @State private var filePreview: FilePreviewItem?
    @State private var fileDownloadTask: Task<Void, Never>?
    @State private var fileDownloadRequestID: UUID?
    @State private var threadOpenTask: Task<Void, Never>?
    @State private var loadError: String?
    @FocusState private var composerFocused: Bool
    @StateObject private var dictation = SpeechDictation()
    /// The opening beat: the island grows with the bot's face in it, then
    /// shrinks away as the face settles into the header. `facePhase` is 1
    /// with the face in the island, 0 with it home in the header.
    @State private var islandExpanded = false
    @State private var faceMidX: CGFloat = 0
    @State private var headerMidX: CGFloat = 0
    @State private var headerFadeSolid: CGFloat = 0.5
    @State private var islandVisible = false
    @State private var facePhase: CGFloat = 0
    /// VoiceOver has heard "… is typing" for this turn.
    @State private var typingAnnounced = false
    /// Bumped by a send: the transcript goes to its end, wherever the
    /// reader had scrolled.
    @State private var sendJumps = 0
    /// The composer's own height: its bar and whatever sits above it.
    @State private var composerSize: CGFloat?
    @State private var keyboardUp = false
    /// With the keyboard down the composer dips into the home indicator's
    /// safe area, keeping its bar 24pt off the screen edge the way Messages
    /// does.
    private var composerDip: CGFloat { keyboardUp ? 0 : max(0, Self.homeIndicatorInset - 16) }
    /// How far the floating composer reaches up into the transcript, which
    /// keeps that much clear above its end. Worked out from the composer's
    /// height, not measured edge to edge: both edges move with the keyboard,
    /// one after the other, and between the two readings the gap collapsed
    /// and cut the transcript's slide short.
    private var composerHeight: CGFloat {
        composerSize.map { max(0, $0 - composerDip) } ?? 76
    }

    @AppStorage(PrefKey.islandIntro) private var islandIntro = IslandIntro.oncePerBot.rawValue
    @AppStorage(PrefKey.islandSeen) private var islandSeen = ""
    @AppStorage(PrefKey.activityDetail) private var activityDetail = ActivityDetail.phoneDefault.rawValue
    @AppStorage(PrefKey.quickReplies) private var quickReplies = ""

    init(chat: Chat) {
        self.chat = chat
        _selectedThreadId = State(initialValue: chat.threadId)
    }

    /// The live bubble's scroll target. A constant because there is at most
    /// one per chat and it has no message id to borrow.
    static let liveBubbleId = "companion.live"
    /// The last thing in the transcript, after any live bubble: where Jump to
    /// latest lands, and the edge measured to decide whether to offer it.
    static let transcriptEndId = "companion.end"
    /// How far the end may sit below the screen before the pill appears — a
    /// small overscroll or a half-hidden last line is not scrollback.
    static let jumpToLatestThreshold: CGFloat = 160
    /// How close to the end a scroll must come to rest for the transcript to
    /// follow new messages again: at the end, give or take a line.
    static let followSlack: CGFloat = 24

    /// The live chat record, so busy/unread stay current as frames land.
    private var current: Chat {
        switch chat {
        case let .bot(bot):
            if let view = session.state.bot(bot.id)?.projected(forThread: selectedThreadId) { return .bot(view) }
            // Keep the exact target until a removed thread dismisses. Never
            // briefly fall back to a sibling while the view is closing.
            var removed = bot
            removed.threadId = selectedThreadId
            removed.busy = false
            return .bot(removed)
        case let .room(room):
            return session.state.rooms.first { $0.id == room.id }.map(Chat.room) ?? chat
        }
    }

    /// Bot selection is local to this screen; another device's navigation
    /// must not move a draft, approval, or Stop action to a different thread.
    private var threadId: String { current.threadId }

    private var selectedThreadWasRemoved: Bool {
        guard case let .bot(bot) = chat else { return false }
        guard let live = session.state.bot(bot.id) else { return true }
        return live.tasks.map { !$0.contains { $0.threadId == selectedThreadId } } ?? false
    }

    /// A task changes a bot's thread, but it does not make it a new bot.
    /// Intro history follows the chat itself so switching tasks cannot replay
    /// a once-per-bot greeting.
    private var islandIntroID: String {
        switch current {
        case let .bot(bot): "bot.\(bot.id)"
        case let .room(room): "room.\(room.id)"
        }
    }

    private var messages: [Message] {
        session.state.visibleTranscript(forThread: threadId)
    }

    /// The composer's text, for ChatView's own actions (send, switch
    /// threads, dictation). Reading it here does not observe it.
    private var draft: String {
        get { composerDraft.text }
        nonmutating set { composerDraft.text = newValue }
    }

    private var chatFill: Color {
        ChatBackdrop.screenFill(stored: chatBackdropRaw, scheme: colorScheme)
    }

    /// The transcript as the reader has asked to see it: every chip, folded
    /// runs, or none at all.
    private var detail: ActivityDetail { ActivityDetail(rawValue: activityDetail) ?? .phoneDefault }

    /// One render's reading of this thread. The session's branch walk ran
    /// once per caller before (the rows, the live narration twice, the
    /// status line, the approval check): now once, shared by all of them.
    private struct TranscriptSnapshot {
        /// The visible branch the rows were folded from.
        let messages: [Message]
        let rows: [TranscriptRow]
        let versions: [String?: [Message]]
        /// At Hidden, what a working bot has said so far in this turn: left
        /// out of the transcript while it works.
        let live: LiveNarration
        let hasPendingApproval: Bool
    }

    /// Reused while the thread, its messages, the bot's busy flag and the
    /// Activity setting are unchanged — which is every publish about another
    /// thread. Reuse is the point, not just the saved work: the rows are
    /// then the same arrays as last time, so each row's values are identical
    /// to the last render's (see `TranscriptRouter`).
    private var transcriptSnapshot: TranscriptSnapshot {
        let messages = self.messages
        let all = session.state.transcript(forThread: threadId)
        let busy = current.busy
        let detail = detail
        let key = TranscriptMemo.Key(threadId: threadId, busy: busy, detail: detail)
        if let reused = snapshotMemo.snapshot(for: key, messages: messages, all: all) { return reused }
        let live = liveNarration(messages, busy: busy, detail: detail)
        let bots = session.state.bots
        let shown = messages.filter { message in
            !live.hiddenIds.contains(message.id)
                && OneChatRow.of(message, threadId: threadId, bots: bots)?.isHidden != true
                && !movedToActivity(message, threadId: threadId, bots: bots)
        }
        let snapshot = TranscriptSnapshot(
            messages: messages,
            rows: transcriptRows(shown, detail: detail, foldsNarration: !current.isBot),
            versions: session.state.userMessageVersions(inThread: threadId),
            live: live,
            hasPendingApproval: messages.contains { $0.card?.isPending == true }
        )
        snapshotMemo.remember(snapshot, for: key, messages: messages, all: all)
        return snapshot
    }

    /// The last `TranscriptSnapshot` and what it was read from. A cache held
    /// by reference: filling it is not a change anything should redraw for.
    private final class TranscriptMemo {
        struct Key: Equatable {
            let threadId: String
            let busy: Bool
            let detail: ActivityDetail
        }

        private var key: Key?
        private var messages: [Message] = []
        private var all: [Message] = []
        private var snapshot: TranscriptSnapshot?

        /// An unforked thread's branch is its stored array, so while nothing
        /// arrives in it these compare by identity, not message by message.
        func snapshot(for key: Key, messages: [Message], all: [Message]) -> TranscriptSnapshot? {
            guard key == self.key, messages == self.messages, all == self.all else { return nil }
            return snapshot
        }

        func remember(_ snapshot: TranscriptSnapshot, for key: Key, messages: [Message], all: [Message]) {
            self.key = key
            self.messages = messages
            self.all = all
            self.snapshot = snapshot
        }
    }

    private var rows: [TranscriptRow] { transcriptSnapshot.rows }

    /// The transcript ends with the typing bubble: busy, not waiting on you,
    /// and the last row on screen is not a finished reply (`TurnTail`). A
    /// stream bubble takes the slot instead where the detail level shows one.
    private func showsTyping(_ snapshot: TranscriptSnapshot) -> Bool {
        let streaming = !(session.state.streaming[threadId] ?? "").isEmpty
            || !(session.state.reasoning[threadId] ?? "").isEmpty
        return current.showsTyping(messages: snapshot.messages, hiddenIds: snapshot.live.hiddenIds, streaming: streaming)
    }

    /// The composer's chip row, as edited in Settings.
    private var storedChips: [ActionChipItem] { StoredChips.chips(quickReplies) }

    /// Unread elsewhere — what the back pill's badge counts, like Messages.
    private var unreadElsewhere: Int {
        let mine = current.unread ? 1 : 0
        return max(0, session.state.unreadCount - mine)
    }

    var body: some View {
        // Read the transcript once for this render. Pagination changes the
        // array as a unit; repeatedly reaching through ObservableObject for
        // every row only recomputes the same value.
        let snapshot = transcriptSnapshot
        // The composer floats over the transcript so the messages scroll
        // under its glass. Not `.safeAreaInset`: that sized itself to its
        // content and left a short transcript's composer mid-screen. The
        // transcript reserves the composer's measured height above its end
        // instead, so the newest message rests just above the glass.
        ZStack(alignment: .bottom) {
            ScrollViewReader { proxy in
                transcriptScrollView(proxy: proxy, snapshot: snapshot)
            }
            .id(threadId)
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            composer(snapshot)
                .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { composerSize = $0 }
                .padding(.bottom, -composerDip)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
        .background { chatFill.ignoresSafeArea() }
        .environment(\.myBubble, MyBubble.of(current))
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in
            keyboardMoves()
            withAnimation(Self.keyboardSpring) { keyboardUp = true }
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in
            keyboardMoves()
            keyboardUp = false
        }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in keyboardSettled() }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidHideNotification)) { _ in keyboardSettled() }
        .overlay(alignment: .bottom) { plusSheet }
        .overlay(alignment: .bottomTrailing) { busyFleetFixtureBadge }
        .toolbar(.hidden, for: .navigationBar)
        .navigationBarBackButtonHidden(true)
        // Hiding the bar above also disarms the system edge-swipe back
        // gesture, which is wired to the bar's navigation controller.
        // Re-arm it so a rightward swipe from the left edge pops back to
        // Home, the way the rest of iOS behaves.
        .background(SwipeBackBridge())
        .navigationDestination(isPresented: $showingBrowser) {
            if case let .bot(bot) = current, let client = session.browserLiveClient() {
                BrowserControlView(bot: bot, client: client)
            } else {
                VStack(spacing: 12) {
                    Text("Browser unavailable").font(.headline)
                    Text("The active connection is no longer available.")
                }
                .padding()
            }
        }
        .task(id: threadId) { await enterThread() }
        .onValueChange(of: selectedThreadWasRemoved) { removed in
            if removed { dismiss() }
        }
        .onValueChange(of: session.state.hasLoadedPage(forThread: threadId)) { loaded in
            reloadIfPageDropped(loaded)
        }
        .onValueChange(of: current.unread) { unread in markReadIfNeeded(unread) }
        .onValueChangePair(of: threadId) { previous, next in
            switchThread(from: previous, to: next)
            takeRefusedSends()
        }
        .onValueChange(of: session.connection?.id) { _ in
            steering = false
            cancelThreadOpen()
            if !session.state.hasLoadedPage(forThread: threadId) {
                let requestedThread = threadId
                Task { await load(requestedThread) }
            }
        }
        .onValueChange(of: heldSends.first?.queueId) { _ in steering = false }
        .onValueChange(of: current.busy) { busy in
            if !busy {
                steering = false
                typingAnnounced = false
            }
        }
        .onValueChange(of: threadId) { _ in
            steering = false
            typingAnnounced = false
        }
        .task(id: steering) { await expireSteering() }
        .onAppear {
            restoreDraft(threadId)
            takeRefusedSends()
        }
        .onValueChange(of: session.outboxRefusals) { _ in takeRefusedSends() }
        .onDisappear {
            draftSave?.cancel()
            persistDraft(threadId)
            dictation.stop()
            resetFilePreview()
            cancelThreadOpen()
            session.redraws.end(.scroll)
            session.redraws.end(.keyboard)
        }
        .onValueChange(of: scenePhase) { phase in
            if phase != .active {
                dictation.stop()
                draftSave?.cancel()
                persistDraft(threadId)
            }
        }
        .onValueChange(of: attachments.map(\.id)) { _ in persistDraft(threadId) }
        .onValueChange(of: replyingTo) { _ in persistDraft(threadId) }
        .onValueChange(of: session.state.hasMore[threadId]) { _ in resolveStoredReply() }
        .onValueChange(of: showingBrowser) { shown in
            if shown { dictation.stop() }
        }
        .onValueChange(of: showingTasks) { shown in
            if shown { dictation.stop() }
        }
        .onValueChange(of: showingProfile) { shown in
            if shown { dictation.stop() }
        }
        .onValueChange(of: showingPlus) { shown in
            if shown { dictation.stop() }
        }
        .onReceive(NotificationCenter.default.publisher(for: AVAudioSession.interruptionNotification)) { note in
            stopDictation(ifInterruptedBy: note)
        }
        .onValueChange(of: dictation.transcript) { spoken in
            // Always join against the text frozen at capture start. A newer
            // partial then replaces the older partial instead of duplicating it.
            draft = Dictation.draft(base: dictation.base, transcript: spoken)
        }
        .onValueChange(of: dictation.isListening) { listening in
            if listening { composerFocused = false }
        }
        .sheet(isPresented: $showingTasks) {
            if current.supportsTasks {
                TaskManagerView(chat: current) { selectedThreadId = $0 }
            }
        }
        .sheet(isPresented: $showingProfile) {
            if case let .bot(bot) = current {
                AgentProfileView(bot: bot)
            }
        }
        .sheet(item: $shownWork) { work in
            switch work {
            case let .exchange(a, b): ExchangeSheet(a: a, b: b).presentationDetents([.large]).presentationSizing(.page)
            case let .thread(ref): WorkThreadSheet(ref: ref)
            }
        }
        .sheet(item: $shareFile) { file in
            ActivityShareSheet(items: [file.url])
        }
        .photosPicker(
            isPresented: $showingPhotoPicker,
            selection: $selectedPhotos,
            maxSelectionCount: max(1, AttachmentPolicy.maximumItems - attachments.count),
            matching: .images,
            preferredItemEncoding: .current
        )
        .onValueChange(of: selectedPhotos) { items in
            guard !items.isEmpty else { return }
            Task { await importPhotos(items) }
        }
        .fileImporter(
            isPresented: $showingFileImporter,
            allowedContentTypes: [.content],
            allowsMultipleSelection: true,
            onCompletion: importFiles
        )
        .fullScreenCover(item: $filePreview) { preview in
            FilePreviewView(item: preview) {
                filePreview = nil
            }
        }
    }

    // MARK: - Transcript

    /// The transcript: its rows, the live tail, the header and face that
    /// float over it, and the scrolling that keeps the newest message in view.
    private func transcriptScrollView(proxy: ScrollViewProxy, snapshot: TranscriptSnapshot) -> some View {
        let transcript = snapshot.rows
        let actions = transcriptActions(proxy)
        return ScrollView {
            transcriptColumn(proxy: proxy, snapshot: snapshot, actions: actions)
        }
        .scrollContentBackground(.hidden)
        // The header lives in the scroll view's top safe area: the
        // transcript starts below it and scrolls under its glass. An
        // inset rather than a content margin, because
        // `.defaultScrollAnchor(.bottom)` anchored unreliably against a
        // margin and opened chats mid-way.
        .safeAreaInset(edge: .top, spacing: 0) { headerBar }
        .overlay(alignment: .top) { floatingFace }
        .overlay { emptyTranscript(snapshot) }
        // Reading scrollback — one tap back to the end, streaming or
        // not, the same pill the desktop chat offers.
        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY } action: { bottom in
            reading.viewportBottom = bottom
        }
        .onChange(of: composerHeight) { followComposer(proxy) }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardDidShowNotification)) { _ in
            settleAboveKeyboard(proxy)
        }
        .overlay(alignment: .bottom) {
            JumpToLatestPill(reading: reading) {
                reading.readerDetached = false
                withAnimation { proxy.scrollTo(Self.transcriptEndId, anchor: .bottom) }
            }
            .padding(.bottom, composerHeight)
        }
        .task { await playIslandIntro() }
        // A conversation grows from the bottom: a transcript shorter
        // than the screen rests at the bottom, and opening a chat
        // starts on the newest message rather than the oldest.
        .scrollAnchorCompat(.bottom)
        // Tapping the transcript puts the keyboard away. The composer
        // is a sibling of this scroll view rather than inside it, so
        // nothing else here drops its focus — until this, the only way
        // back to the whole conversation was to leave the chat.
        // Simultaneous, not `.onTapGesture`: a tap that lands on a
        // link, a card button or a selected word still reaches the row
        // that owns it, and only also closes the keyboard.
        .simultaneousGesture(TapGesture().onEnded {
            if composerFocused { composerFocused = false }
        })
        // And a drag down over the transcript pushes it away, the way
        // it does in Mail and Messages.
        .scrollDismissesKeyboard(.interactively)
        .modifier(FollowsLatest(
            proxy: proxy,
            lastRowId: transcript.last?.id,
            streamLength: session.state.streaming[threadId]?.count ?? 0,
            // Read from the last layout, before this update's rows are
            // laid out: a tall new row that pushes the end off screen is
            // the transcript growing, not the reader leaving.
            follows: !reading.readerDetached && !reading.showsJumpToLatest,
            typing: showsTyping(snapshot),
            sendJumps: sendJumps,
            reduceMotion: reduceMotion
        ))
        // Neither of the above is enough on its own when the newest
        // message holds a table or a code block. Their horizontal
        // scroll views throw off the height the anchor measures on
        // the first pass, so the chat opened a table's height short
        // of the end; and the `initial` scroll above runs before
        // there is anything to scroll. One more scroll once the first
        // layout has settled lands on the end — again when the page
        // arrives from the computer, which can be after the push,
        // unless the reader has already scrolled away to read.
        .task(id: "\(threadId)|\(session.state.hasLoadedPage(forThread: threadId))") {
            await settleOnEnd(proxy)
        }
        // iOS 18 says when the reader starts and stops scrolling; below
        // that the transcript stops following only once its end is out of
        // view (`showsJumpToLatest`).
        .onUserScrollCompat { scrolling in readerScroll(scrolling) }
        .task(id: session.focusedMessageId) { revealFocusedMessage(proxy, in: transcript) }
    }

    /// The rows, then whatever is live, then the end marker.
    private func transcriptColumn(
        proxy: ScrollViewProxy, snapshot: TranscriptSnapshot, actions: TranscriptActions
    ) -> some View {
        let transcript = snapshot.rows
        let shared = RowShared(
            context: rowContext,
            today: RosterDay.today,
            pendingEditId: session.state.pendingEdits[threadId]?.placeholderId,
            versions: snapshot.versions,
            actions: actions,
            bots: session.state.bots
        )
        // VStack, not LazyVStack. A lazy stack does not know how
        // tall it is until its rows have been built, so
        // `.defaultScrollAnchor(.bottom)` anchors against an
        // estimate and the chat opens somewhere in the middle of
        // the conversation. Building all of it up front makes the
        // height exact and the anchor land on the newest message.
        // A thread holds 50 messages until you ask for more, so
        // there is nothing here worth being lazy about. Each row is
        // `.equatable()` on the values it draws: a publish or a
        // keystroke that changes none of them does not redraw it. And
        // each is a view graph of its own (`IsolatedRow`), so fifty of
        // them do not slow every scrolled frame.
        return VStack(alignment: .leading, spacing: 6) {
            if session.state.hasMore[threadId] == true {
                loadEarlierButton()
            }

            ForEach(Array(transcript.enumerated()), id: \.element.id) { index, row in
                PeekSlide(
                    model: scrollBox.model,
                    date: row.head.date,
                    messageIds: rowMessageIds(row)
                ) {
                    IsolatedRow(content: rowView(row, at: index, in: transcript, shared: shared))
                        .equatable()
                }
                .id(row.id)
            }

            unsentTail(snapshot)
            liveTail(snapshot)
            Color.clear.frame(height: composerHeight)
            // The last thing in the scroll view, with no padding under it. A
            // scroll view at its very bottom stays there as the keyboard
            // opens and closes, in step with it. Resting 12pt short it did
            // not, and each way of scrolling it by hand ran ahead of the
            // keyboard or trailed it by up to 50pt (iOS 26.5 and 27.2).
            transcriptEnd
        }
        .padding(.horizontal, 16)
        .padding(.top, 12)
        .frame(maxWidth: CompanionLayout.chatWidth, alignment: .leading)
        .frame(maxWidth: .infinity)
        .background {
            TranscriptScrollBridge(model: scrollBox.model) { commitSwipeReply($0) }
        }
    }

    private func loadEarlierButton() -> some View {
        Button {
            guard !loadingEarlier else { return }
            scrollBox.model.captureHold()
            loadingEarlier = true
            let requested = threadId
            Task {
                await session.loadOlder(threadId: requested)
                scrollBox.model.finishHold()
                loadingEarlier = false
                resolveStoredReply()
            }
        } label: {
            if loadingEarlier {
                ProgressView()
            } else {
                Text("Load earlier messages")
            }
        }
        .font(.footnote)
        .frame(maxWidth: .infinity)
        .padding(.vertical, 8)
        .disabled(loadingEarlier)
        .accessibilityIdentifier("load-earlier")
    }

    /// What every row of one render shares.
    private struct RowShared {
        let context: TranscriptRowContext
        let today: Date
        let pendingEditId: String?
        let versions: [String?: [Message]]
        let actions: TranscriptActions
        let bots: [Bot]
    }

    /// The chat-wide values the rows draw from, read once per render
    /// rather than once per row.
    private var rowContext: TranscriptRowContext {
        let chat = current
        var bot: Bot?
        if case let .bot(value) = chat { bot = value }
        let connection = session.connection
        return TranscriptRowContext(
            threadId: chat.threadId,
            name: chat.name,
            color: chat.color,
            botId: bot?.id,
            busy: bot?.busy == true,
            editPending: session.state.pendingEdits[chat.threadId] != nil,
            claudeInstanceId: bot?.currentTaskModelSelection.instanceId,
            credentials: CredentialAccess(
                connectionId: connection?.id,
                pairedForSecrets: connection.map { $0.secretPublicKey != nil && $0.companionDeviceId != nil } ?? false,
                transportProtected: session.phoneCredentialTransportIsProtected,
                status: session.status,
                resetGeneration: session.credentialEntryResetGeneration
            )
        )
    }

    /// One row as plain values. The per-row lookups that used to happen in
    /// the row's own body (its pending edit, its routine's thread) happen
    /// here, once, so the row never reads the session.
    private func rowView(
        _ row: TranscriptRow, at index: Int, in transcript: [TranscriptRow], shared: RowShared
    ) -> TranscriptRowView {
        var versions: [Message] = []
        var routineRun: ThreadRef?
        var revealed: String?
        var quoted: Message?
        var oneChat: OneChatDisplay?
        var automationRun: ThreadRef?
        var answeredLater = false
        switch row {
        case let .message(message):
            if message.role == .user, message.kind == .text { versions = shared.versions[message.parentId] ?? [] }
            quoted = message.replyToId.flatMap(shared.actions.quoted)
            if message.kind == .routineRun, let card = message.routineRun {
                routineRun = session.state.routineExecutionRef(for: card)
            }
            if message.kind == .activity, let line = OneChatRow.of(message, threadId: shared.context.threadId, bots: shared.bots) {
                oneChat = OneChatDisplay(row: line, bots: shared.bots)
            }
            if let line = message.automation {
                if let run = line.executionThreadId,
                   let owner = shared.bots.first(where: { $0.tasks?.contains { $0.threadId == run } == true }) {
                    automationRun = ThreadRef(botId: owner.id, threadId: run, title: line.name)
                }
                answeredLater = transcript[(index + 1)...].contains { $0.head.role == .user }
            }
        case let .assistantTurn(turn):
            if let id = revealedMessageId, turn.messages.contains(where: { $0.id == id }) { revealed = id }
        case .activityRun:
            break
        }
        return TranscriptRowView(
            row: row,
            stamp: startsANewStretch(at: index, in: transcript) ? row.head.date : nil,
            today: shared.today,
            endsRun: endsRun(at: index, in: transcript),
            versions: versions,
            isPendingEdit: shared.pendingEditId == row.id,
            routineRun: routineRun,
            quoted: quoted,
            oneChat: oneChat,
            automationRun: automationRun,
            answeredLater: answeredLater,
            context: shared.context,
            revealedMessageId: revealed,
            actions: shared.actions
        )
    }

    /// What the rows may ask of this screen: a value that is the same from
    /// render to render. Binding the router here, rather than when the
    /// transcript appears, means it is bound before any row's own `onAppear`
    /// asks something of it; the router is a plain reference, so binding it
    /// redraws nothing.
    private func transcriptActions(_ proxy: ScrollViewProxy) -> TranscriptActions {
        router.bind(liveChat: { current }, navigate: { navigate($0, proxy: proxy) })
        return TranscriptActions(threadId: threadId, session: session, router: router)
    }

    private func navigate(_ request: TranscriptNavigation, proxy: ScrollViewProxy) {
        switch request {
        case let .thread(ref):
            openThread(ref)
        case let .file(path, messageId):
            openFile(path: path, messageId: messageId)
        case .refusedLink:
            fileOpenError = "This link can't be opened securely."
        case let .reveal(messageId):
            proxy.scrollTo(messageId, anchor: .center)
        case let .reply(message, author):
            replyingTo = ActiveReply(
                threadId: threadId,
                reply: ComposerReply(
                    messageId: message.id,
                    author: author,
                    preview: MessagePresentations.of(message).visibleText
                )
            )
            composerFocused = true
        case let .quote(messageId):
            reveal(messageId, proxy, in: transcriptSnapshot.rows)
        case let .work(sheet):
            shownWork = sheet
        }
    }

    /// Your messages the computer has not taken yet, after the settled ones.
    @ViewBuilder private func unsentTail(_ snapshot: TranscriptSnapshot) -> some View {
        ForEach(session.unsent(inThread: threadId, messages: snapshot.messages)) { entry in
            UnsentBubble(entry: entry, sending: session.isSending(entry.id)) {
                if let returned = session.takeBack(entry.id) { restoreReturned(returned) }
            }
            .id("unsent-\(entry.id)")
        }
    }

    /// The reply as it is typed. It sits after the last settled message and
    /// disappears the moment the real one arrives — the store clears it on
    /// the same frame that appends the message, so there is never a beat
    /// where both are on screen.
    /// At Hidden the words stay hidden; the typing bubble says the bot is
    /// still on it.
    @ViewBuilder private func liveTail(_ snapshot: TranscriptSnapshot) -> some View {
        if current.busy, detail != .hidden, let live = session.state.streaming[threadId], !live.isEmpty {
            StreamingBubble(text: live, reasoning: nil, color: current.color)
                .id(Self.liveBubbleId)
        } else if current.busy, activityDetail != ActivityDetail.hidden.rawValue,
                  let thinking = session.state.reasoning[threadId], !thinking.isEmpty {
            // Only while there is no answer yet. Once tokens
            // of the reply exist, the reasoning is behind us
            // and showing both is just noise.
            StreamingBubble(text: nil, reasoning: thinking, color: current.color)
                .id(Self.liveBubbleId)
        } else if showsTyping(snapshot) {
            TypingIndicatorView(name: current.name)
                .id(Self.liveBubbleId)
                .onAppear(perform: announceTyping)
        }
    }

    /// VoiceOver hears "Pepper is typing" once a turn, when the bubble first
    /// appears. It comes and goes between steps, and saying it every time
    /// would be noise.
    private func announceTyping() {
        guard !typingAnnounced else { return }
        typingAnnounced = true
        guard UIAccessibility.isVoiceOverRunning else { return }
        UIAccessibility.post(notification: .announcement, argument: String(localized: "\(current.name) is typing"))
    }

    private var transcriptEnd: some View {
        Color.clear
            .frame(height: 1)
            .id(Self.transcriptEndId)
            // Only a change of answer touches state: this
            // fires on every scrolled frame.
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY } action: { end in
                noteTranscriptEnd(end)
            }
            .accessibilityHidden(true)
    }

    private func noteTranscriptEnd(_ end: CGFloat) {
        reading.endGap = end - reading.viewportBottom
        updateJumpToLatest()
    }

    /// While the keyboard slides, the end of a transcript that is following
    /// it dips out of view for a few frames. That is not the reader leaving,
    /// so the pill waits for the keyboard to settle.
    private func updateJumpToLatest() {
        let offered = reading.endGap > Self.jumpToLatestThreshold && !(reading.keyboardMoving && !reading.readerDetached)
        if offered != reading.showsJumpToLatest {
            withAnimation(reduceMotion ? nil : .easeOut(duration: 0.18)) { reading.showsJumpToLatest = offered }
        }
    }

    /// The composer grew or shrank under a reader at the end: a draft
    /// gained a line, a reply quote or an attachment came or went. Not for
    /// the keyboard, which the scroll view follows on its own.
    private func followComposer(_ proxy: ScrollViewProxy) {
        guard !reading.readerDetached, !reading.keyboardMoving else { return }
        withAnimation(keyboardUp ? Self.keyboardSpring : nil) {
            proxy.scrollTo(Self.transcriptEndId, anchor: .bottom)
        }
    }

    /// The keyboard has come to rest. A reader a few points short of the end
    /// is not pinned to it by the scroll view, and would be left with the
    /// newest message under the keyboard.
    private func settleAboveKeyboard(_ proxy: ScrollViewProxy) {
        guard !reading.readerDetached, reading.endGap > 1 else { return }
        withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
            proxy.scrollTo(Self.transcriptEndId, anchor: .bottom)
        }
    }

    private func keyboardMoves() {
        reading.keyboardMoving = true
        session.redraws.begin(.keyboard)
    }

    private func keyboardSettled() {
        reading.keyboardMoving = false
        session.redraws.end(.keyboard)
        updateJumpToLatest()
    }

    /// The reader started scrolling (`true`), or the scroll came to rest.
    /// Starting detaches the transcript from the end, so a reply streaming
    /// in cannot pull the page out from under their finger; coming to rest
    /// at the end attaches it again.
    private func readerScroll(_ scrolling: Bool) {
        if scrolling {
            reading.readerScrolled = true
            reading.readerDetached = true
            session.redraws.begin(.scroll)
        } else {
            if reading.endGap <= Self.followSlack { reading.readerDetached = false }
            session.redraws.end(.scroll)
        }
    }

    /// The opening beat's face: it grows in the island, then glides into
    /// the header pill's face seat and hands over to the face drawn there.
    @ViewBuilder private var floatingFace: some View {
        if islandVisible {
            let topInset = IslandGeometry.topInset
            let islandSide: CGFloat = 220
            // centred in the part of the square the hardware island does not cover
            let islandFaceCentre = IslandGeometry.top + IslandGeometry.size.height + (islandSide - IslandGeometry.size.height) / 2
            let headerFaceCentre = topInset + Self.headerTopPadding + Self.headerControlSize / 2
            let faceSize = Self.headerFaceSize + (132 - Self.headerFaceSize) * facePhase
            let faceCentre = headerFaceCentre + (islandFaceCentre - headerFaceCentre) * facePhase
            ZStack(alignment: .top) {
                IslandShell(expanded: islandExpanded, expandedSize: CGSize(width: islandSide, height: islandSide)) {
                    Color.clear
                }
                ChatAvatarView(chat: current, size: faceSize)
                    .offset(x: headerFaceOffset * (1 - facePhase), y: faceCentre - faceSize / 2)
            }
            .frame(maxWidth: .infinity, alignment: .top)
            .ignoresSafeArea(edges: .top)
            .allowsHitTesting(false)
        }
    }

    /// Loading, a failed load and an empty thread each say so, instead of
    /// one blank screen for all three.
    @ViewBuilder private func emptyTranscript(_ snapshot: TranscriptSnapshot) -> some View {
        if snapshot.rows.isEmpty, session.state.streaming[threadId] == nil, !showsTyping(snapshot) {
            VStack(spacing: 10) {
                if let loadError {
                    Text("Couldn't load messages")
                        .font(.system(size: 17, weight: .semibold))
                    Text(loadError)
                        .font(.system(size: 15))
                        .foregroundStyle(Color.secondary)
                    Button("Retry") {
                        let requestedThread = threadId
                        Task { await load(requestedThread) }
                    }
                    .buttonStyle(.borderedProminent)
                    .buttonBorderShape(.capsule)
                    .padding(.top, 4)
                } else if !session.state.hasLoadedPage(forThread: threadId) {
                    ProgressView()
                    Text("Loading messages…")
                        .font(.system(size: 15))
                        .foregroundStyle(Color.secondary)
                } else {
                    ChatAvatarView(chat: current, size: 56)
                    Text("No messages yet")
                        .font(.system(size: 17, weight: .semibold))
                    Text(current.busy ? "\(current.name) is working on it." : "Say hi to \(current.name).")
                        .font(.system(size: 15))
                        .foregroundStyle(Color.secondary)
                }
            }
            .multilineTextAlignment(.center)
            .padding(.horizontal, 32)
            .padding(.bottom, composerHeight)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("transcript-empty-state")
        }
    }

    /// grow, hold a beat, shrink — the face rides along
    private func playIslandIntro() async {
        guard CompanionLayout.supportsIslandPresentation, !reduceMotion else { return }
        // The intro is a greeting, and a greeting repeated every
        // time you open a chat stops being one.
        let intro = IslandIntro(rawValue: islandIntro) ?? .oncePerBot
        switch intro {
        case .never:
            return
        case .oncePerBot:
            guard !IslandSeen.contains(islandIntroID, in: islandSeen) else { return }
            islandSeen = IslandSeen.adding(islandIntroID, to: islandSeen)
        case .always:
            break
        }
        islandVisible = true
        try? await Task.sleep(for: .milliseconds(40))
        withAnimation(.spring(response: 0.5, dampingFraction: 0.8)) { islandExpanded = true; facePhase = 1 }
        try? await Task.sleep(for: .milliseconds(1000))
        withAnimation(.spring(response: 0.55, dampingFraction: 0.82)) { islandExpanded = false; facePhase = 0 }
        try? await Task.sleep(for: .milliseconds(600))
        islandVisible = false
    }

    /// One more scroll to the end once the first layout has settled, unless
    /// the reader has already scrolled away.
    private func settleOnEnd(_ proxy: ScrollViewProxy) async {
        try? await Task.sleep(for: .milliseconds(50))
        guard !Task.isCancelled, !reading.readerScrolled, !rows.isEmpty else { return }
        proxy.scrollTo(Self.transcriptEndId, anchor: .bottom)
    }

    private func revealFocusedMessage(_ proxy: ScrollViewProxy, in transcript: [TranscriptRow]) {
        guard let messageId = session.focusedMessageId,
              messages.contains(where: { $0.id == messageId })
        else { return }
        reveal(messageId, proxy, in: transcript)
        session.consumeFocus(messageId)
    }

    private func reveal(_ messageId: String, _ proxy: ScrollViewProxy, in transcript: [TranscriptRow]) {
        // A fold opens only when this id changes, so a repeat request
        // clears it for one turn of the run loop first.
        if revealedMessageId == messageId {
            revealedMessageId = nil
            Task { reveal(messageId, proxy, in: transcript) }
            return
        }
        revealedMessageId = messageId
        // Materialize the lazy folded row first. Its target bubble
        // scrolls itself into view once expansion has laid it out.
        let folded = transcript.first { row in
            if case let .assistantTurn(turn) = row {
                return turn.messages.contains { $0.id == messageId }
            }
            return false
        }
        proxy.scrollTo(folded?.id ?? messageId, anchor: .center)
    }

    // MARK: - Thread lifecycle

    /// Opening a chat: load it, and mark it read.
    private func enterThread() async {
        if selectedThreadWasRemoved { dismiss(); return }
        let openedChat = current
        loadError = nil
        await load(openedChat.threadId)
        resolveStoredReply()
        // opening a chat is what marks it read, exactly as on the desktop
        if openedChat.unread { await session.markRead(openedChat) }
#if DEBUG
        // `-open-plus`: the + sheet up, for the screenshot harness
        if ProcessInfo.processInfo.arguments.contains("-open-plus") { showingPlus = true }
        // Profile parity screenshots without automating a tap through the
        // animated island/header transition.
        if ProcessInfo.processInfo.arguments.contains("-open-profile") { showingProfile = true }
        // `-chat-typing-preview`: the turn starts a beat after the chat
        // opens, so the typing bubble arrives with no new message to follow.
        if ProcessInfo.processInfo.arguments.contains("-chat-typing-preview"), !openedChat.busy {
            try? await Task.sleep(for: .milliseconds(1500))
            if !Task.isCancelled { session.setPreviewTurn(busy: true, threadId: openedChat.threadId) }
        }
#endif
    }

    private func reloadIfPageDropped(_ loaded: Bool) {
        let requestedThread = threadId
        if !loaded { Task { await load(requestedThread) } }
    }

    /// A failure shows in the chat, where Retry is, and clears once a load
    /// of the thread on screen succeeds.
    private func load(_ requestedThread: String) async {
        do {
            try await session.loadThreadIfNeeded(requestedThread)
            if requestedThread == threadId { loadError = nil }
        } catch {
            if !Task.isCancelled, requestedThread == threadId { loadError = error.localizedDescription }
        }
    }

    /// A message can arrive while this chat is already on screen. The
    /// opening task will not run again, so clear that new unread bit here
    /// rather than leaving a badge on an open conversation.
    private func markReadIfNeeded(_ unread: Bool) {
        let readChat = current
        if unread { Task { await session.markRead(readChat) } }
    }

    private func rowMessageIds(_ row: TranscriptRow) -> Set<String> {
        switch row {
        case let .message(message): [message.id]
        case let .activityRun(items): Set(items.map(\.id))
        case let .assistantTurn(turn): Set(turn.messages.map(\.id))
        }
    }

    private func commitSwipeReply(_ id: String) {
        guard let message = messages.first(where: { $0.id == id }) else { return }
        let preview = MessagePresentations.of(message).visibleText
        guard message.kind == .text, !preview.isEmpty else { return }
        let author = message.role == .user ? String(localized: "You") : (message.from?.name ?? current.name)
        replyingTo = ActiveReply(
            threadId: threadId,
            reply: ComposerReply(messageId: message.id, author: author, preview: preview)
        )
        composerFocused = true
    }

    private func scheduleDraftSave() {
        let thread = threadId
        draftSave?.cancel()
        draftSave = Task {
            try? await Task.sleep(for: .milliseconds(400))
            guard !Task.isCancelled else { return }
            persistDraft(thread)
        }
    }

    private func persistDraft(_ thread: String) {
        let record: ComposerDraftRecord
        if thread == threadId {
            record = ComposerDraftRecord(
                text: draft,
                reply: replyingTo?.threadId == thread ? replyingTo?.reply : nil,
                attachments: attachments
            )
        } else if let snapshot = threadDrafts[thread] {
            record = ComposerDraftRecord(text: snapshot.text, reply: snapshot.reply, attachments: snapshot.attachments)
        } else {
            return
        }
        try? PhoneDrafts.store.save(threadId: thread, record: record)
        NotificationCenter.default.post(name: PhoneDrafts.saved, object: nil)
    }

    private func restoreDraft(_ thread: String) {
        guard let stored = PhoneDrafts.store.load(threadId: thread) else { return }
        showDraft(text: stored.text, attachments: stored.attachments, reply: stored.reply, error: nil, threadId: thread)
    }

    private func showDraft(
        text: String, attachments: [PendingMessageAttachment], reply: ComposerReply?, error: String?, threadId: String
    ) {
        draft = text
        self.attachments = attachments
        attachmentError = error
        if let reply {
            replyingTo = ActiveReply(threadId: threadId, reply: reply)
        } else {
            replyingTo = nil
        }
    }

    private func resolveStoredReply() {
        guard session.state.hasLoadedPage(forThread: threadId),
              let current = replyingTo, current.threadId == threadId else { return }
        let ids = Set(messages.map(\.id))
        let hasMore = session.state.hasMore[threadId] == true
        guard ComposerDraftReply.kept(current.reply, messageIds: ids, hasMore: hasMore) == nil else { return }
        replyingTo = nil
        persistDraft(threadId)
    }

    /// The local task picker changed threads: park this one's draft, bring
    /// back the next one's, and drop what belonged to the old thread.
    private func switchThread(from previous: String, to next: String) {
        dictation.stop()
        draftSave?.cancel()
        let previousReply = replyingTo?.threadId == previous ? replyingTo?.reply : nil
        threadDrafts[previous] = ComposerSnapshot(
            text: draft, attachments: attachments, error: attachmentError, reply: previousReply
        )
        persistDraft(previous)
        if let restored = threadDrafts.removeValue(forKey: next) {
            showDraft(
                text: restored.text, attachments: restored.attachments,
                reply: restored.reply, error: restored.error, threadId: next
            )
        } else if let stored = PhoneDrafts.store.load(threadId: next) {
            showDraft(text: stored.text, attachments: stored.attachments, reply: stored.reply, error: nil, threadId: next)
        } else {
            showDraft(text: "", attachments: [], reply: nil, error: nil, threadId: next)
        }
        selectedPhotos = []
        showCommandHUD = false
        showingPlus = false
        reading.readerScrolled = false
        // The next thread opens on its newest message; the pill comes back
        // once its own end is measured below the screen.
        reading.readerDetached = false
        reading.showsJumpToLatest = false
        // The scroll view that began it goes away with the old thread.
        session.redraws.end(.scroll)
        // A download started in the previous task must not open a sheet (or
        // surface its error) in the new one when the network reply arrives late.
        resetFilePreview()
        cancelThreadOpen()
    }

    private func expireSteering() async {
        guard steering else { return }
        try? await Task.sleep(for: .seconds(20))
        if !Task.isCancelled { steering = false }
    }

    private func stopDictation(ifInterruptedBy note: Notification) {
        let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey]
        let value = (raw as? NSNumber)?.uintValue ?? (raw as? UInt)
        if value == AVAudioSession.InterruptionType.began.rawValue {
            dictation.finish()
        }
    }

    @ViewBuilder private var busyFleetFixtureBadge: some View {
#if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-busy-fleet-preview") {
            VStack(alignment: .trailing, spacing: 0) {
                Text("Offline busy-fleet fixture")
                    .font(.caption2)
                    .accessibilityIdentifier("busy-fleet-progress")
                    .accessibilityValue(session.state.cursor ?? "0")
                // Message rows drawn so far: ResponsivenessUITests checks
                // that typing and other threads' tokens add none.
                Text(verbatim: "rows \(TranscriptRedrawProbe.rows)")
                    .font(.caption2)
                    .accessibilityIdentifier("transcript-row-redraws")
                    .accessibilityValue(String(TranscriptRedrawProbe.rows))
            }
            .allowsHitTesting(false)
        }
#endif
    }

    // MARK: - Header

    static let headerFaceSize: CGFloat = 36
    static let headerControlSize: CGFloat = 50
    static let headerTopPadding: CGFloat = 12

    /// Back on the left with the rest-of-app unread count, the chat's face
    /// and name in the middle, and the browser (a room: its threads) on the
    /// right. The transcript scrolls beneath it.
    private var headerBar: some View {
        // One glass container: the three controls sample the transcript
        // under them in a single pass instead of three.
        GlassGroup(spacing: 0) {
            ZStack {
                HStack(alignment: .top) {
                    backButton
                    Spacer(minLength: 4)
                    headerTrailingButton
                }
                identityPill
                    .padding(.horizontal, Self.headerControlSize + 12)
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, Self.headerTopPadding)
        .padding(.bottom, 8)
        .frame(maxWidth: CompanionLayout.headerWidth)
        .frame(maxWidth: .infinity)
        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).midX } action: { headerMidX = $0 }
        // A fade, not a blur: solid behind the clock so text never collides
        // with it, then clear by the pills' bottom edge so a bubble under the
        // header only dims at the very top.
        .onGeometryChange(for: CGFloat.self) { proxy in
            let top = proxy.safeAreaInsets.top
            return top / max(top + proxy.size.height, 1)
        } action: { headerFadeSolid = $0 }
        .background(
            LinearGradient(
                stops: [
                    .init(color: chatFill, location: 0),
                    .init(color: chatFill, location: headerFadeSolid),
                    .init(color: chatFill.opacity(0), location: 1),
                ],
                startPoint: .top, endPoint: .bottom
            )
            .ignoresSafeArea(edges: .top)
            .allowsHitTesting(false)
        )
    }

    private var backButton: some View {
        Button { dismiss() } label: {
            HStack(spacing: 4) {
                Image(systemName: "chevron.left")
                    .font(.system(size: 19, weight: .semibold))
                if unreadElsewhere > 0 {
                    Text("\(unreadElsewhere)")
                        .font(.system(size: 13, weight: .semibold))
                        .padding(.horizontal, 7)
                        .frame(minWidth: 22, minHeight: 22)
                        .background(Capsule().fill(Color.secondary.opacity(0.22)))
                }
            }
            .foregroundStyle(Color.primary)
            .padding(.leading, 12)
            .padding(.trailing, unreadElsewhere > 0 ? 8 : 12)
            // At least as wide as it is tall: a circle alone, a pill
            // once the unread count joins it.
            .frame(minWidth: Self.headerControlSize, minHeight: Self.headerControlSize)
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .glassCapsule()
        .accessibilityLabel("Back")
    }

    /// The chat's face and name. A bot's opens its settings, where its
    /// threads are too.
    @ViewBuilder private var identityPill: some View {
        let label = HStack(spacing: 8) {
            ChatAvatarView(chat: current, size: Self.headerFaceSize)
                .opacity(islandVisible ? 0 : 1)
                .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).midX } action: { faceMidX = $0 }
            Text(current.name)
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(Color.primary)
                .lineLimit(1)
        }
        .padding(.leading, 7)
        .padding(.trailing, 18)
        .frame(height: Self.headerControlSize)
        .contentShape(Capsule())
        if case .bot = current {
            Button { showingProfile = true } label: { label }
                .buttonStyle(.plain)
                .glassCapsule()
                .accessibilityLabel("Open \(current.name) settings")
                .accessibilityValue(Text(verbatim: current.threadTitle))
                .accessibilityHint("Model, profile, notifications and voice")
                .accessibilityIdentifier("header-profile")
        } else if case let .room(room) = current {
            label
                .glassCapsule(interactive: false)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(room.name), \(room.memberIds.count) bots")
                .accessibilityIdentifier("header-room")
        }
    }

    @ViewBuilder private var headerTrailingButton: some View {
        if case .bot = current {
            GlassButton(systemImage: "safari", size: Self.headerControlSize, weight: .medium) {
                showingBrowser = true
            }
            .accessibilityLabel("Open \(current.name)'s browser")
            .accessibilityIdentifier("header-browser")
        } else if current.supportsTasks {
            GlassButton(systemImage: "square.stack", size: Self.headerControlSize, weight: .medium) {
                showingTasks = true
            }
            .accessibilityLabel("Threads")
            .accessibilityValue(Text(verbatim: current.threadTitle))
            .accessibilityIdentifier("header-threads")
        } else {
            Color.clear.frame(width: Self.headerControlSize, height: Self.headerControlSize)
        }
    }

    /// How far the header pill's face sits from the screen's centre line,
    /// where the island's face starts its glide.
    private var headerFaceOffset: CGFloat { faceMidX - headerMidX }

    // MARK: - The + sheet

    /// What the composer's + opens: a glass sheet of the things you can do
    /// here, each with a line saying what it does. Rises above the composer;
    /// tapping anywhere else, or the × the + became, puts it away.
    @ViewBuilder
    private var plusSheet: some View {
        if showingPlus {
            ZStack(alignment: .bottom) {
                Color.black.opacity(0.35)
                    .ignoresSafeArea()
                    .onTapGesture { withAnimation(.snappy(duration: 0.28)) { showingPlus = false } }

                VStack(spacing: 0) {
                    ForEach(plusActions) { action in
                        Button {
                            withAnimation(.snappy(duration: 0.28)) { showingPlus = false }
                            action.run()
                        } label: {
                            HStack(spacing: 16) {
                                Image(systemName: action.systemImage)
                                    .font(.system(size: 20, weight: .medium))
                                    .foregroundStyle(action.destructive ? Color.red : Color.primary)
                                    .frame(width: 44, height: 44)
                                    .background(Circle().fill(Color.primary.opacity(0.10)))
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(action.title)
                                        .font(.system(size: 19, weight: .medium))
                                        .foregroundStyle(action.destructive ? Color.red : Color.primary)
                                    Text(action.subtitle)
                                        .font(.system(size: 13))
                                        .foregroundStyle(Color.secondary)
                                }
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 18)
                            .frame(height: 64)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(action.disabled)
                        .opacity(action.disabled ? 0.45 : 1)
                    }
                }
                .padding(.vertical, 10)
                .frame(maxWidth: CompanionLayout.chatWidth, alignment: .leading)
                .glassSheet(cornerRadius: 30)
                .padding(.horizontal, 12)
                .padding(.bottom, composerHeight + 6)
                .frame(maxWidth: .infinity)
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            .transition(.opacity)
        }
    }

    private struct PlusAction: Identifiable {
        let id: String
        let systemImage: String
        let title: LocalizedStringKey
        let subtitle: LocalizedStringKey
        var destructive = false
        var disabled = false
        let run: () -> Void
    }

    private var plusActions: [PlusAction] {
        let canAddAttachment = attachments.count < AttachmentPolicy.maximumItems
            && !preparingAttachments && !sendingMessage
        var out: [PlusAction] = [
            PlusAction(
                id: "photos", systemImage: "photo.on.rectangle", title: "Photo Library",
                subtitle: "Add a photo to this message", disabled: !canAddAttachment
            ) { showingPhotoPicker = true },
            PlusAction(
                id: "files", systemImage: "paperclip", title: "Choose File",
                subtitle: "Add a document from Files", disabled: !canAddAttachment
            ) { showingFileImporter = true },
        ]
        if case let .bot(bot) = current {
            out.append(PlusAction(
                id: "settings", systemImage: "gearshape", title: "Bot settings",
                subtitle: "Model, profile, voice and notifications"
            ) { showingProfile = true })
            out.append(PlusAction(
                id: "browser", systemImage: "safari", title: "Open browser",
                subtitle: "Drive \(bot.name)'s browser"
            ) { showingBrowser = true })
        }
        if case let .room(room) = current, room.dm != true {
            out.append(PlusAction(
                id: "task", systemImage: "plus.square.on.square", title: "New thread",
                subtitle: "Start a fresh conversation in \(room.name)",
                disabled: current.busy || hasPendingApproval
            ) { Task { await session.createTask(for: room, title: nil) } })
            out.append(PlusAction(
                id: "tasks", systemImage: "square.stack", title: "Threads",
                subtitle: "Switch, rename or remove one"
            ) { showingTasks = true })
        }
        out.append(PlusAction(
            id: "share", systemImage: "doc.plaintext", title: "Share transcript",
            subtitle: "This thread as Markdown"
        ) {
            Task {
                if let url = await session.export(threadId: current.threadId, format: "markdown") {
                    shareFile = ShareFile(url: url)
                }
            }
        })
        out.append(PlusAction(
            id: "share-json", systemImage: "curlybraces", title: "Share as JSON",
            subtitle: "Structured transcript data"
        ) {
            Task {
                if let url = await session.export(threadId: current.threadId, format: "json") {
                    shareFile = ShareFile(url: url)
                }
            }
        })
        if current.busy, case let .bot(bot) = current {
            out.append(PlusAction(
                id: "stop", systemImage: "stop.fill", title: "Interrupt",
                subtitle: "Stop the current turn", destructive: true
            ) { Task { await session.interrupt(bot: bot) } })
        }
        return out
    }

    /// True when this message opens a fresh stretch of conversation — the
    /// first one, or one that follows a gap of half an hour or more.
    private func startsANewStretch(at index: Int, in rows: [TranscriptRow]) -> Bool {
        guard index > 0 else { return true }
        return rows[index].at - rows[index - 1].endAt > 30 * 60 * 1000
    }

    /// True when the next message is from someone else (or there is none),
    /// which is where a run of bubbles gets its tail — one per run, like
    /// every messaging app, rather than one per bubble.
    private func endsRun(at index: Int, in rows: [TranscriptRow]) -> Bool {
        guard index + 1 < rows.count else { return true }
        let this = rows[index], next = rows[index + 1]
        if this.role != next.role { return true }
        if this.senderName != next.senderName { return true }
        // a card or a tool chip between two texts breaks the run visually
        return next.kind != .text
    }

    private func canSend(_ typed: String) -> Bool {
        (!typed.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty)
            && !preparingAttachments && !sendingMessage
    }

    /// Messages the harness is holding for this thread. They sit above the
    /// composer rather than pretending to be part of the transcript: the
    /// turn that is still running owns the transcript's tail, and these
    /// words have not been said yet.
    private var heldSends: [QueuedSend] {
        session.state.pendingQueued[threadId] ?? []
    }

    private var hasPendingApproval: Bool {
        messages.contains { $0.card?.isPending == true }
    }

    /// Who the @ being typed can tag, filtered by what follows it. Empty
    /// while no tag is being typed, which is what keeps the picker closed.
    private func mentionChoices(_ typed: String) -> [MentionChoice] {
        ComposerMention.choices(for: typed, pool: ComposerMention.pool(for: current, bots: session.state.bots))
    }

    private var engineCanSteer: Bool {
        guard case let .bot(bot) = current else { return false }
        return attachments.isEmpty && session.steeringInstanceIds.contains(bot.modelSelection.instanceId)
    }

    /// The one open question a typed line answers. A bot blocked on its
    /// question never reads a line steered into its turn, so while exactly
    /// one question waits (and nothing is attached) Send answers it instead.
    private var composerQuestion: ComposerQuestion.Target? {
        guard replyingTo?.threadId != threadId else { return nil }
        return ComposerQuestion.target(in: messages, chatName: current.name, hasAttachments: !attachments.isEmpty)
    }

    private var composerPrompt: String {
        if sendingMessage { return "Sending…" }
        if dictation.isListening { return "Listening…" }
        if dictation.isTranscribing { return "Writing…" }
        if let asker = composerQuestion?.asker { return String(localized: "Answer \(asker)…") }
        if current.busy { return engineCanSteer ? "Sends into this turn" : "Sends after this turn" }
        return "Ask \(current.name)"
    }

    private func steerQueued(pendingApproval: Bool) -> (() -> Void)? {
        guard current.busy, !pendingApproval, case let .bot(bot) = current else { return nil }
        return {
            steering = true
            dictation.stop()
            Haptics.impact(.medium)
            Task { await session.interrupt(bot: bot) }
        }
    }

    private func submit(_ explicitText: String? = nil) {
        // This also cancels an in-flight permission prompt before it can
        // open the microphone after the message has already been sent.
        dictation.stop()
        let draftAtSend = draft
        let text = (explicitText ?? draftAtSend).trimmingCharacters(in: .whitespacesAndNewlines)
        let outgoingAttachments = attachments
        let chatAtSend = current
        // Only the typed line answers; a chip or a command is its own ask.
        let question = explicitText == nil ? composerQuestion : nil
        let replyAtSend = replyingTo.flatMap { $0.threadId == chatAtSend.threadId ? $0.reply : nil }
        guard !text.isEmpty || !outgoingAttachments.isEmpty,
              !preparingAttachments,
              !sendingMessage
        else { return }
        attachmentError = nil
        showCommandHUD = false
        showingPlus = false
        // Sending is the one time the transcript goes to its end even when
        // the reader had scrolled back: the message lands there.
        reading.readerDetached = false
        sendJumps &+= 1
        guard let question, !text.isEmpty else {
            guard session.enqueue(text: text, attachments: outgoingAttachments, to: chatAtSend, reply: replyAtSend) else {
                attachmentError = session.actionError ?? "Couldn't send this message. Try again."
                session.actionError = nil
                return
            }
            clearSent(draftAtSend: draftAtSend, attachments: outgoingAttachments, reply: replyAtSend)
            return
        }
        // An answer to an open question waits for the card's reply before it clears.
        sendingMessage = true
        Task {
            let sent: Bool
            switch await session.answer(chat: chatAtSend, card: question.card, inWords: question.answer(text)) {
            case .answered:
                sent = true
            case .gone:
                // The question closed before the line reached it: say
                // it as an ordinary message rather than lose it.
                sent = session.enqueue(text: text, attachments: [], to: chatAtSend, reply: replyAtSend)
            case let .failed(failure):
                // Keep the words in the field, with the reason under it.
                session.actionError = failure
                sent = false
            }
            sendingMessage = false
            guard sent else {
                let failure = session.actionError ?? "Couldn't send this message. Try again."
                if threadId == chatAtSend.threadId { attachmentError = failure }
                else { threadDrafts[chatAtSend.threadId]?.error = failure }
                session.actionError = nil
                return
            }
            if threadId != chatAtSend.threadId {
                if threadDrafts[chatAtSend.threadId]?.text == draftAtSend { threadDrafts[chatAtSend.threadId]?.text = "" }
                if threadDrafts[chatAtSend.threadId]?.reply?.messageId == replyAtSend?.messageId {
                    threadDrafts[chatAtSend.threadId]?.reply = nil
                }
                persistDraft(chatAtSend.threadId)
                return
            }
            clearSent(draftAtSend: draftAtSend, attachments: [], reply: replyAtSend)
        }
    }

    /// HUD commands expand `/diff` into a longer prompt. Compare with what
    /// was in the field at tap time, not the expanded text, so the command
    /// clears without erasing a newer edit.
    private func clearSent(draftAtSend: String, attachments sent: [PendingMessageAttachment], reply: ComposerReply?) {
        if draft == draftAtSend { draft = "" }
        if let reply, replyingTo?.reply.messageId == reply.messageId { replyingTo = nil }
        if attachments.map(\.id) == sent.map(\.id) { attachments = [] }
        draftSave?.cancel()
        persistDraft(threadId)
        SoundEffects.playSent()
        Haptics.impact(.medium)
    }

    /// Words the outbox handed back, by "Cancel and edit" or a refusal: they
    /// lead the composer and anything typed since stays below them.
    private func restoreReturned(_ returned: Session.ReturnedSend) {
        if !returned.text.isEmpty {
            draft = draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                ? returned.text : "\(returned.text)\n\n\(draft)"
        }
        let room = AttachmentPolicy.maximumItems - attachments.count
        attachments.append(contentsOf: returned.attachments.prefix(max(room, 0)))
        if replyingTo == nil, let reply = returned.reply {
            replyingTo = ActiveReply(threadId: threadId, reply: reply)
        }
        if let refusal = returned.refusal { attachmentError = refusal }
        composerFocused = returned.refusal == nil
        persistDraft(threadId)
    }

    private func takeRefusedSends() {
        for returned in session.takeRefused(inThread: threadId) { restoreReturned(returned) }
    }

    private func importPhotos(_ items: [PhotosPickerItem]) async {
        guard !preparingAttachments, !sendingMessage else { return }
        let importingThread = threadId
        let existingAttachments = attachments
        let available = AttachmentPolicy.maximumItems - existingAttachments.count
        guard items.count <= available else {
            selectedPhotos = []
            attachmentError = "Send up to \(AttachmentPolicy.maximumItems) items at a time."
            return
        }

        preparingAttachments = true
        attachmentError = nil
        defer {
            preparingAttachments = false
            selectedPhotos = []
        }

        do {
            var imported: [PendingMessageAttachment] = []
            for (index, item) in items.enumerated() {
                guard let raw = try await item.loadTransferable(type: Data.self) else {
                    throw AttachmentImportError.unreadable("that photo")
                }
                let actualType = CGImageSourceCreateWithData(raw as CFData, nil)
                    .flatMap(CGImageSourceGetType)
                    .flatMap { UTType($0 as String) }
                let actualMime = actualType?.preferredMIMEType
                    .map(AttachmentPolicy.normalizedMIME)

                let data: Data
                let mime: String
                let fileExtension: String
                if let actualMime, AttachmentPolicy.imageMIMETypes.contains(actualMime) {
                    data = raw
                    mime = actualMime
                    fileExtension = actualType?.preferredFilenameExtension ?? "jpg"
                } else if let image = UIImage(data: raw),
                          let jpeg = image.jpegData(compressionQuality: 0.9) {
                    data = jpeg
                    mime = "image/jpeg"
                    fileExtension = "jpg"
                } else {
                    throw AttachmentImportError.unsupported("that photo")
                }

                let candidate = PendingMessageAttachment(
                    id: UUID(),
                    data: data,
                    name: items.count == 1 ? "Photo.\(fileExtension)" : "Photo \(index + 1).\(fileExtension)",
                    mime: mime,
                    kind: .image
                )
                try AttachmentPolicy.validate(existingAttachments + imported + [candidate])
                imported.append(candidate)
            }
            if threadId == importingThread { attachments.append(contentsOf: imported) }
            else { threadDrafts[importingThread, default: ComposerSnapshot()].attachments.append(contentsOf: imported) }
            persistDraft(importingThread)
            Haptics.selection()
        } catch {
            if threadId == importingThread { attachmentError = error.localizedDescription }
            else { threadDrafts[importingThread]?.error = error.localizedDescription }
        }
    }

    private func importFiles(_ result: Result<[URL], Error>) {
        guard case let .success(urls) = result else {
            if case let .failure(error) = result { attachmentError = error.localizedDescription }
            return
        }
        guard !urls.isEmpty else { return }
        Task { await importFiles(urls) }
    }

    private func importFiles(_ urls: [URL]) async {
        guard !preparingAttachments, !sendingMessage else { return }
        let importingThread = threadId
        let existingAttachments = attachments
        let available = AttachmentPolicy.maximumItems - existingAttachments.count
        guard urls.count <= available else {
            attachmentError = "Send up to \(AttachmentPolicy.maximumItems) items at a time."
            return
        }

        preparingAttachments = true
        attachmentError = nil
        defer { preparingAttachments = false }

        do {
            var imported: [PendingMessageAttachment] = []
            for url in urls {
                let usedBytes = (existingAttachments + imported).reduce(0) { $0 + $1.data.count }
                let remainingBytes = max(0, AttachmentPolicy.maximumTotalBytes - usedBytes)
                let candidate = try await Task.detached(priority: .userInitiated) {
                    try Self.readImportedFile(url, remainingBytes: remainingBytes)
                }.value
                try AttachmentPolicy.validate(existingAttachments + imported + [candidate])
                imported.append(candidate)
            }
            if threadId == importingThread { attachments.append(contentsOf: imported) }
            else { threadDrafts[importingThread, default: ComposerSnapshot()].attachments.append(contentsOf: imported) }
            persistDraft(importingThread)
            Haptics.selection()
        } catch {
            if threadId == importingThread { attachmentError = error.localizedDescription }
            else { threadDrafts[importingThread]?.error = error.localizedDescription }
        }
    }

    nonisolated private static func readImportedFile(
        _ url: URL,
        remainingBytes: Int
    ) throws -> PendingMessageAttachment {
        let accessed = url.startAccessingSecurityScopedResource()
        defer { if accessed { url.stopAccessingSecurityScopedResource() } }

        let values = try url.resourceValues(
            forKeys: [.contentTypeKey, .isRegularFileKey, .fileSizeKey]
        )
        guard values.isRegularFile != false else {
            throw AttachmentImportError.unreadable(url.lastPathComponent)
        }
        let name = url.lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { throw AttachmentImportError.unreadable("that file") }
        let inferred = values.contentType ?? UTType(filenameExtension: url.pathExtension)
        let mime = AttachmentPolicy.normalizedMIME(
            inferred?.preferredMIMEType ?? "application/octet-stream"
        )
        guard let kind = AttachmentPolicy.kind(forMIME: mime) else {
            throw AttachmentImportError.unsupported(name)
        }
        let itemLimit = kind == .image
            ? AttachmentPolicy.maximumImageBytes
            : AttachmentPolicy.maximumFileBytes
        let readLimit = min(itemLimit, remainingBytes)
        if let fileSize = values.fileSize, fileSize > readLimit {
            throw AttachmentImportError.tooLarge(name, readLimit)
        }
        // Some document providers do not report a size. Never let that turn
        // into an unbounded read of a provider-controlled file: read one byte
        // past the remaining allowance and reject it before it can become a
        // large in-memory draft.
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        let data = try handle.read(upToCount: readLimit + 1) ?? Data()
        guard data.count <= readLimit else {
            throw AttachmentImportError.tooLarge(name, readLimit)
        }
        return PendingMessageAttachment(
            id: UUID(), data: data, name: name, mime: mime, kind: kind
        )
    }

    /// A chip that opened a thread on this bot switches this screen in
    /// place; one that opened a thread on a teammate pushes that chat.
    private func openThread(_ ref: ThreadRef) {
        cancelThreadOpen()
        let shownBotId: String? = current.isBot ? current.id : nil
        threadOpenTask = Task {
            let openedThreadId = await session.openThread(ref, shownBotId: shownBotId)
            guard !Task.isCancelled else { return }
            threadOpenTask = nil
            if let openedThreadId { selectedThreadId = openedThreadId }
        }
    }

    private func cancelThreadOpen() {
        threadOpenTask?.cancel()
        threadOpenTask = nil
    }

    /// A link in a message to a file on the computer: download it into a
    /// preview. (Which links are files is `TranscriptActions.openLink`.)
    private func openFile(path: String, messageId: String) {
        fileDownloadTask?.cancel()
        let requestID = UUID()
        fileDownloadRequestID = requestID
        let requestedThreadID = threadId
        fileOpenError = nil
        let name = URL(fileURLWithPath: path).lastPathComponent
        openingFileName = name.isEmpty ? "file" : name
        let task = Task {
            let downloaded = await session.downloadFile(
                threadId: requestedThreadID,
                messageId: messageId,
                path: path
            )
            if let downloaded, let preview = FilePreviewItem(downloaded: downloaded) {
                // Own the temporary file before checking cancellation so an
                // old link tap cannot strand it between Session and the sheet.
                guard !Task.isCancelled, fileDownloadRequestID == requestID else {
                    preview.cleanUp()
                    return
                }
                openingFileName = nil
                filePreview?.cleanUp()
                filePreview = preview
                fileDownloadRequestID = nil
                fileDownloadTask = nil
                return
            }
            guard !Task.isCancelled, fileDownloadRequestID == requestID else { return }
            openingFileName = nil
            fileDownloadRequestID = nil
            fileDownloadTask = nil
            guard downloaded != nil else {
                fileOpenError = session.actionError ?? "Couldn't open that file. Try again."
                session.actionError = nil
                return
            }
            fileOpenError = "The downloaded file couldn't be previewed."
        }
        fileDownloadTask = task
    }

    /// End the preview lifecycle owned by the task that just left the screen.
    private func resetFilePreview() {
        fileDownloadTask?.cancel()
        fileDownloadTask = nil
        fileDownloadRequestID = nil
        openingFileName = nil
        fileOpenError = nil
        filePreview?.cleanUp()
        filePreview = nil
    }

    // MARK: - Composer

    /// Pull a held send back into the composer to tweak or extend it. The
    /// computer drops it from the queue first; only a confirmed removal hands
    /// the words back, so a send that already joined the turn is never resent.
    private func editQueued(_ send: QueuedSend) {
        let targetThread = threadId
        let chat = current
        Task {
            guard await session.cancelQueued(send, threadId: targetThread, in: chat) else { return }
            if threadId == targetThread {
                draft = send.editDraft(keeping: draft)
                composerFocused = true
                persistDraft(targetThread)
            } else {
                // The person switched tasks while the cancel was in flight.
                var snapshot = threadDrafts[targetThread] ?? ComposerSnapshot()
                snapshot.text = send.editDraft(keeping: snapshot.text)
                threadDrafts[targetThread] = snapshot
                persistDraft(targetThread)
            }
        }
    }

    /// A round + and a glass pill with dictation and send inside it.
    ///
    /// Drawn inside `DraftReader`, the one view that observes the draft: a
    /// keystroke redraws the composer, not this screen and its transcript.
    private func composer(_ snapshot: TranscriptSnapshot) -> some View {
        DraftReader(draft: composerDraft) { text in
            composerStack(text, snapshot: snapshot)
        }
    }

    private func composerStack(_ text: Binding<String>, snapshot: TranscriptSnapshot) -> some View {
        let typed = text.wrappedValue
        return VStack(spacing: 6) {
            let mentions = composerFocused && !showCommandHUD && !dictation.isListening ? mentionChoices(typed) : []
            if !mentions.isEmpty {
                MentionPicker(choices: mentions, bots: session.state.bots) { choice in
                    Haptics.selection()
                    if let completed = ComposerMention.complete(draft, with: choice) { draft = completed }
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            if !heldSends.isEmpty {
                QueuedSendList(
                    sends: heldSends, steer: steerQueued(pendingApproval: snapshot.hasPendingApproval),
                    steering: steering, edit: editQueued
                ) { send in
                    Task { await session.cancelQueued(send, threadId: threadId, in: current) }
                }
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }

            composerNotices

            composerSuggestions(text, pendingApproval: snapshot.hasPendingApproval)

            if !attachments.isEmpty {
                attachmentStrip
            }

            composerBar(text)
        }
        .padding(.horizontal, 12)
        .padding(.top, 6)
        .padding(.bottom, 8)
        .frame(maxWidth: CompanionLayout.chatWidth)
        .frame(maxWidth: .infinity)
    }

    /// Progress and errors above the field: preparing or sending, a file
    /// opening, a failed send or attachment, a dictation failure.
    @ViewBuilder private var composerNotices: some View {
        if preparingAttachments || sendingMessage {
            HStack(spacing: 8) {
                ProgressView()
                    .controlSize(.small)
                Text(preparingAttachments ? "Preparing attachments…" : "Sending…")
                    .font(.system(size: 13, weight: .medium))
            }
            .foregroundStyle(Color.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 4)
            .accessibilityElement(children: .combine)
        }

        if let openingFileName {
            HStack(spacing: 8) {
                ProgressView()
                    .controlSize(.small)
                Text("Opening \(openingFileName)…")
                    .font(.system(size: 13, weight: .medium))
                    .lineLimit(1)
            }
            .foregroundStyle(Color.secondary)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, 4)
            .accessibilityElement(children: .combine)
        }

        if let error = fileOpenError ?? attachmentError {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: "exclamationmark.triangle.fill")
                    .foregroundStyle(Color.orange)
                Text(error)
                    .font(.system(size: 13))
                    .foregroundStyle(Color.primary)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 4)
                Button("Dismiss") {
                    fileOpenError = nil
                    attachmentError = nil
                }
                .font(.system(size: 13, weight: .semibold))
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: 12))
            .accessibilityElement(children: .combine)
        }

        if let error = dictation.error {
            Text(error)
                .font(.system(size: 13))
                .foregroundStyle(.orange)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 4)
        }
    }

    /// The slash-command HUD while one is being typed, else the Settings
    /// chips while there is nothing to say yet.
    @ViewBuilder
    private func composerSuggestions(_ text: Binding<String>, pendingApproval: Bool) -> some View {
        if showCommandHUD {
            CommandSkillHUDView(
                text: text,
                isVisible: $showCommandHUD,
                commands: CommandSkillHUDView.defaultCommands.filter {
                    current.isBot
                        ? $0.id != "tasks"
                        : $0.id != "browser" && (current.supportsTasks || $0.id != "tasks")
                },
                accentColor: MausPalette.color(current.color)
            ) { command in
                switch command.id {
                case "browser":
                    draft = ""
                    showingBrowser = true
                case "tasks":
                    draft = ""
                    showingTasks = true
                default: submit(command.command)
                }
            }
            .transition(.move(edge: .bottom).combined(with: .opacity))
        } else if text.wrappedValue.isEmpty && attachments.isEmpty && !current.busy
                    && !pendingApproval && !storedChips.isEmpty {
            PredictiveActionChipsView(chips: storedChips, accentColor: MausPalette.color(current.color)) { chip in
                submit(chip.prompt)
            }
            .transition(.opacity)
        }
    }

    private var attachmentStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(attachments) { attachment in
                    PendingAttachmentChip(attachment: attachment) {
                        guard !preparingAttachments, !sendingMessage else { return }
                        attachments.removeAll { $0.id == attachment.id }
                        attachmentError = nil
                    }
                }
            }
            .padding(.horizontal, 2)
        }
        .scrollClipDisabledCompat()
        .transition(.move(edge: .bottom).combined(with: .opacity))
    }

    /// One glass capsule: +, the field, the mic, then one round button. It stops a running turn while the field is
    /// empty and sends once there is something to send, as the desktop's Simple composer does.
    private func composerBar(_ text: Binding<String>) -> some View {
        let tone = MyBubble.of(current)
        let sendable = canSend(text.wrappedValue)
        return VStack(spacing: 6) {
            if let reply = replyingTo, reply.threadId == threadId {
                ComposerReplyStrip(
                    author: reply.reply.author, text: reply.reply.preview, tint: MausPalette.color(current.color),
                    jump: { TranscriptActions(threadId: threadId, session: session, router: router).showQuoted(reply.reply.messageId) },
                    cancel: { replyingTo = nil }
                )
                .accessibilityIdentifier("composer-reply")
                .transition(.move(edge: .bottom).combined(with: .opacity))
            }
            HStack(alignment: .bottom, spacing: 6) {
                plusButton
                composerField(text)
                dictationButton
                if current.canStop && !sendable {
                    stopButton(tone)
                } else {
                    sendButton(canSend: sendable, tone: tone)
                }
            }
        }
        .animation(.easeOut(duration: 0.2), value: replyingTo?.reply.messageId)
        .padding(.horizontal, 8)
        .padding(.vertical, 8)
        .frame(minHeight: Self.composerBarHeight)
        // Keeps its 26pt corners as the draft grows, the way Messages
        // does. A true Capsule would round to half the height, and a
        // five-line draft became a giant pill.
        .glassSheet(cornerRadius: Self.composerBarHeight / 2)
    }

    static let composerBarHeight: CGFloat = 52
    /// UIKit's keyboard curve, so what moves with the keyboard lands with it.
    static let keyboardSpring = Animation.interpolatingSpring(mass: 3, stiffness: 1000, damping: 500, initialVelocity: 0)
    @MainActor static var homeIndicatorInset: CGFloat {
        UIApplication.shared.connectedScenes.lazy.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first?.safeAreaInsets.bottom ?? 0
    }
    static let composerButtonSize: CGFloat = 36

    private var plusButton: some View {
        Button {
            dictation.stop()
            composerFocused = false
            withAnimation(.snappy(duration: 0.28)) { showingPlus.toggle() }
        } label: {
            Image(systemName: "plus")
                .font(.system(size: 18, weight: .medium))
                .foregroundStyle(showingPlus ? Color(uiColor: .systemBackground) : Color.primary)
                .rotationEffect(.degrees(showingPlus ? 45 : 0))
                .frame(width: Self.composerButtonSize, height: Self.composerButtonSize)
                .background(Circle().fill(showingPlus ? Color.primary : Color.secondary.opacity(0.16)))
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .disabled(preparingAttachments || sendingMessage)
        .accessibilityLabel(showingPlus ? "Close" : "More")
    }

    private func composerField(_ text: Binding<String>) -> some View {
        TextField(
            composerPrompt,
            text: text,
            axis: .vertical
        )
            .lineLimit(1...5)
            .font(.system(size: ChatText.size))
            .padding(.vertical, 7)
            .padding(.leading, 4)
            .focused($composerFocused)
            .accessibilityIdentifier("message-input")
            // Partial transcripts rebuild from a frozen base;
            // prevent competing edits without dimming the text.
            .allowsHitTesting(
                !dictation.isBusy && !preparingAttachments && !sendingMessage
            )
            .onValueChange(of: text.wrappedValue) { value in
                withAnimation(.easeInOut(duration: 0.15)) {
                    showCommandHUD = value.hasPrefix("/")
                }
                scheduleDraftSave()
            }
            // The software keyboard's Return inserts a newline,
            // like Messages; only the arrow button sends. A
            // hardware Return still sends, Shift-Return breaks
            // the line. onKeyPress never sees the software
            // keyboard, so this cannot turn its Return into a send.
            .onHardwareReturn { submit() }
    }

    private func stopButton(_ tone: MyBubble) -> some View {
        Button {
            Haptics.selection()
            Task { await session.interrupt(current) }
        } label: {
            Image(systemName: "stop.fill")
                .font(.system(size: 12, weight: .bold))
                .foregroundStyle(tone.buttonInk)
                .frame(width: Self.composerButtonSize, height: Self.composerButtonSize)
                .background(Circle().fill(tone.button))
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Stop the current turn")
        .accessibilityIdentifier("composer-stop")
        .transition(.scale.combined(with: .opacity))
    }

    private var dictationButton: some View {
        let listening = dictation.isListening
        let transcribing = dictation.isTranscribing
        let fill: Color = listening ? Color.red.opacity(0.2) : Color.secondary.opacity(0.16)
        return Button {
            composerFocused = false
            dictation.toggle(capturing: draft) { session.dictationRequest() }
        } label: {
            Group {
                if transcribing {
                    ProgressView().controlSize(.small)
                } else {
                    Image(systemName: listening ? "mic.fill" : "mic")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(listening ? Color.red : Color.primary)
                }
            }
            .frame(width: Self.composerButtonSize, height: Self.composerButtonSize)
            .background(Circle().fill(fill))
            .pulseCompat(isActive: listening)
        }
        .buttonStyle(.plain)
        .disabled(preparingAttachments || sendingMessage || transcribing)
        .accessibilityLabel(transcribing ? "Transcribing" : listening ? "Send dictation" : "Start dictation")
    }

    private func sendButton(canSend: Bool, tone: MyBubble) -> some View {
        Button { submit() } label: {
            Image(systemName: "arrow.up")
                .font(.system(size: 15, weight: .bold))
                .foregroundStyle(tone.buttonInk)
                .frame(width: Self.composerButtonSize, height: Self.composerButtonSize)
                .background(Circle().fill(tone.button))
                .opacity(canSend ? 1 : 0.35)
        }
        .buttonStyle(.plain)
        .disabled(!canSend)
        .animation(.easeOut(duration: 0.15), value: canSend)
        .accessibilityLabel(composerQuestion != nil
            ? "Submit answer"
            : current.busy
            ? engineCanSteer ? "Send into the running turn" : "Queue this message for when the turn finishes"
            : "Send message")
    }
}

/// The composer's text, by reference. ChatView keeps it in `@State`, which
/// holds an object without observing it, so ChatView's actions can read and
/// set the draft while only `DraftReader` redraws when it changes.
@MainActor
final class ComposerDraft: ObservableObject {
    @Published var text = ""
}

/// Draws `content` from the composer's draft, and is the only view that
/// redraws on a keystroke. Before, the draft was ChatView's own state, so
/// every keystroke re-ran ChatView's body: the branch walk, the folded rows
/// and a fresh row for every message in the transcript.
private struct DraftReader<Content: View>: View {
    @ObservedObject var draft: ComposerDraft
    let content: (Binding<String>) -> Content

    init(draft: ComposerDraft, @ViewBuilder content: @escaping (Binding<String>) -> Content) {
        self.draft = draft
        self.content = content
    }

    var body: some View { content($draft.text) }
}

/// The Settings chip row, decoded once per edit of the setting rather than
/// twice on every render of the composer.
@MainActor
private enum StoredChips {
    private static var memo: (raw: String, chips: [ActionChipItem])?

    static func chips(_ raw: String) -> [ActionChipItem] {
        if let memo, memo.raw == raw { return memo.chips }
        let chips = QuickReply.decode(raw).map {
            ActionChipItem(id: $0.id, title: $0.title, icon: $0.icon, prompt: $0.prompt)
        }
        memo = (raw, chips)
        return chips
    }
}

/// What the transcript's scrolling and the keyboard report as they happen.
///
/// A reference held in `@State`, which ChatView does not observe: these
/// change on every scrolled frame, at each drag and several times per
/// keyboard move, and one redraw of ChatView outlasts a frame (14 ms against
/// 8.3 on an iPhone 16 Pro Max, Nov 2026). Only the pill draws from it.
private final class TranscriptReading: ObservableObject {
    /// How far the transcript's end sits below the bottom of the screen, as
    /// of the last scrolled frame. Tracked from two edges rather than a
    /// scroll offset, because iOS 16 has no scroll-position API.
    var endGap: CGFloat = 0
    var viewportBottom: CGFloat = 0
    var keyboardMoving = false
    /// The reader has dragged this thread's transcript since it opened.
    var readerScrolled = false
    /// The reader scrolled the transcript themselves and has not come back to
    /// its end: nothing scrolls it for them meanwhile. Known from the scroll
    /// phase (iOS 18); below that, only from the end being out of view.
    var readerDetached = false
    /// Reading scrollback: the end of the transcript is below the screen, so
    /// the Jump to latest pill is offered.
    @Published var showsJumpToLatest = false
}

private struct JumpToLatestPill: View {
    @ObservedObject var reading: TranscriptReading
    let jump: () -> Void

    var body: some View {
        if reading.showsJumpToLatest {
            Button(action: jump) {
                Label("Jump to latest", systemImage: "arrow.down")
                    .font(.footnote.weight(.medium))
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .background(.regularMaterial, in: Capsule())
                    .overlay(Capsule().strokeBorder(Color.primary.opacity(0.08)))
                    .shadow(color: .black.opacity(0.12), radius: 8, y: 2)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Jump to latest messages")
            .padding(.bottom, 10)
            .transition(.opacity.combined(with: .scale(scale: 0.9)))
        }
    }
}

/// Keeps the newest message in view while the reader is at the end, and
/// leaves them where they are once they have scrolled back to read.
///
/// Before, every new row (animated) and every batch of a streaming reply
/// scrolled to the bottom unconditionally, so a reader scrolled up to
/// re-read something was pulled back down twenty times a second.
private struct FollowsLatest: ViewModifier {
    let proxy: ScrollViewProxy
    let lastRowId: String?
    let streamLength: Int
    /// The reader was at the end as of the last layout, so before this
    /// update's rows were laid out.
    let follows: Bool
    /// The typing bubble is showing (`ChatView.showsTyping`).
    let typing: Bool
    let sendJumps: Int
    let reduceMotion: Bool
    /// The opening scroll has happened. Per thread: the transcript's scroll
    /// view, and so this, is rebuilt when the thread changes.
    @State private var landed = false

    func body(content: Content) -> some View {
        content
            // `initial: true` is what opens the chat on the newest
            // message where `scrollAnchorCompat` cannot (iOS 16). On 17 the
            // anchor has already put us there and this is a no-op. After
            // that, a new row is followed only from the end.
            // The end, not the last message: the typing bubble sits under
            // the message that started it, and landing on the message left
            // the bubble below the composer, where nobody saw it.
            .onValueChange(of: lastRowId, initial: true) { last in
                guard last != nil, follows || !landed else { return }
                landed = true
                withAnimation { proxy.scrollTo(ChatView.transcriptEndId, anchor: .bottom) }
            }
            // The bubble also comes and goes with no new message to follow:
            // the turn is accepted a frame after your message lands, a tool
            // step starts after a reply. Bring it into view then, unless you
            // are up in the scrollback reading.
            .onValueChange(of: typing) { shown in
                guard shown, follows else { return }
                withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) {
                    proxy.scrollTo(ChatView.transcriptEndId, anchor: .bottom)
                }
            }
            // Follow the text as it arrives. Keyed on length rather than
            // the string so this fires once per delta batch, and without
            // animation — animating every token turns a smooth stream
            // into a stutter, because each scroll interrupts the last.
            // To the end, not the bubble: the composer floats over the last
            // of the transcript, and the bubble's own bottom is under it.
            .onValueChange(of: streamLength) { length in
                guard length > 0, follows else { return }
                proxy.scrollTo(ChatView.transcriptEndId, anchor: .bottom)
            }
            .onValueChange(of: sendJumps) { _ in
                proxy.scrollTo(ChatView.transcriptEndId, anchor: .bottom)
            }
    }
}

/// One message: its bubble or card, and what hangs off it (call label,
/// reactions, version switcher, the long-press menu).
///
/// Drawn from plain values and compared by them. It reads nothing from the
/// session while drawing (the per-row lookups are done by ChatView, once
/// per render, and passed in), and it asks for things through `actions`.
struct MessageRow: View, Equatable {
    let message: Message
    var versions: [Message] = []
    /// Last bubble of a run from the same side: the one that gets the tail.
    var endsRun = true
    /// The stand-in for an edit the computer has not answered yet. It has no
    /// server identity, so nothing may react to it or edit it again.
    var isPendingEdit = false
    /// Where a routine card's Open run goes: the same route an "Opened
    /// thread" chip takes, so the run lands on screen without joining the
    /// thread list. Nil (the run was deleted, or the phone holds no bot
    /// owning it) means no button.
    var routineRun: ThreadRef? = nil
    /// The message this one replies to, when the phone holds it.
    var quoted: Message? = nil
    var oneChat: OneChatDisplay? = nil
    var automationRun: ThreadRef? = nil
    var answeredLater = false
    let context: TranscriptRowContext
    let actions: TranscriptActions
    @State private var editingText = ""
    @State private var showingEdit = false
    /// The text being selected, and the sheet's presentation in one value.
    @State private var selecting: SelectableText?
    /// A digest chip's parts, and its sheet's presentation.
    @State private var digest: DigestSummary?

    /// Everything the row draws, its own state aside.
    static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.message == rhs.message && lhs.versions == rhs.versions && lhs.endsRun == rhs.endsRun
            && lhs.isPendingEdit == rhs.isPendingEdit && lhs.routineRun == rhs.routineRun
            && lhs.quoted == rhs.quoted && lhs.oneChat == rhs.oneChat && lhs.automationRun == rhs.automationRun
            && lhs.answeredLater == rhs.answeredLater && lhs.context == rhs.context && lhs.actions == rhs.actions
    }

    var body: some View {
#if DEBUG
        let _ = TranscriptRedrawProbe.noteRow()
#endif
        // Transport tags contain paths on the paired computer. They belong
        // in attachment cards, never on the clipboard or in the
        // text-selection UI. Parsed once per message: MessagePresentation.
        let presentation = MessagePresentations.of(message)
        VStack(alignment: message.role == .user ? .trailing : .leading, spacing: 6) {
            content(presentation)

            if message.isViaCall {
                // spoken on a Live call and transcribed; the label says why
                // the wording may read a little off
                Label("via call", systemImage: "phone")
                    .font(.system(size: 12))
                    .foregroundStyle(Color.secondary)
                    .accessibilityIdentifier("via-call-\(message.id)")
            }

            if let comm = message.comm {
                // the chip already says what happened ("Posted in Standup");
                // a linked chip is not always a message sent to someone
                Label(message.tool?.name ?? "Messaged \(comm.withName)", systemImage: "arrow.up.right.bubble")
                    .font(.system(size: 12))
                    .foregroundStyle(Color.secondary)
            }

            if let reactions = message.reactions, !reactions.isEmpty {
                reactionButtons(reactions)
            }

            if versions.count > 1, let index = versions.firstIndex(where: { $0.id == message.id }), context.isBot {
                versionSwitcher(at: index)
            }
        }
        .background {
            if !isPendingEdit, message.kind == .text, !presentation.visibleText.isEmpty {
                PeekAnchor(messageId: message.id)
            }
        }
        .contextMenu { menu(presentation) }
        .alert("Edit and retry", isPresented: $showingEdit) {
            TextField("Message", text: $editingText)
            Button("Cancel", role: .cancel) {}
            if context.isBot {
                Button("Send") {
                    let text = editingText.trimmingCharacters(in: .whitespacesAndNewlines)
                    guard !text.isEmpty else { return }
                    Task { await actions.edit(message, text: text) }
                }
            }
        } message: {
            Text("This creates a new version and continues from there.")
        }
        .sheet(item: $selecting) { SelectableTextSheet(text: $0.text) }
        .sheet(item: $digest) { DigestSheet(summary: $0) }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("message-\(message.id)")
    }

    private func reactionButtons(_ reactions: [Reaction]) -> some View {
        HStack(spacing: 6) {
            ForEach(reactionGroups(reactions), id: \.emoji) { group in
                Button("\(group.emoji) \(group.count)") {
                    Haptics.selection()
                    Task { await actions.react(to: message, emoji: group.emoji) }
                }
                .font(.system(size: 13))
                .buttonStyle(.bordered)
                .buttonBorderShape(.capsule)
                .tint(group.mine ? Color.accentColor : Color.secondary)
                .contextMenu {
                    ForEach(group.names, id: \.self) { Text("\($0) reacted \(group.emoji)") }
                }
            }
        }
    }

    private func versionSwitcher(at index: Int) -> some View {
        HStack(spacing: 8) {
            Button {
                Task { await actions.switchVersion(to: versions[index - 1]) }
            } label: { Image(systemName: "chevron.left") }
            .disabled(index == 0 || context.busy)
            Text("\(index + 1) of \(versions.count)")
            Button {
                Task { await actions.switchVersion(to: versions[index + 1]) }
            } label: { Image(systemName: "chevron.right") }
            .disabled(index + 1 >= versions.count || context.busy)
        }
        .font(.system(size: 12, weight: .medium))
        .foregroundStyle(Color.secondary)
    }

    @ViewBuilder
    private func menu(_ presentation: MessagePresentation) -> some View {
        let visibleText = presentation.visibleText
        if !isPendingEdit, message.kind == .text, !visibleText.isEmpty {
            Button("Reply", systemImage: "arrowshape.turn.up.left") {
                actions.reply(to: message, author: author(of: message))
            }
        }
        if !visibleText.isEmpty {
            Button("Copy", systemImage: "doc.on.doc") {
                PlatformBridge.copyToPasteboard(visibleText)
            }
        }
        // Copy above takes the whole reply. Selection happens in a sheet
        // because long-press on the bubble already opens this menu.
        if !visibleText.isEmpty {
            Button("Select Text", systemImage: "selection.pin.in.out") {
                selecting = SelectableText(text: visibleText)
            }
        }
        // An attachment edit cannot faithfully reconstruct the upload.
        // Hiding this action is safer than silently dropping the file or
        // sending its computer-local transport path back as prose.
        if message.role == .user,
           message.kind == .text,
           presentation.webhook == nil,
           presentation.attached.attachments.isEmpty,
           !isPendingEdit,
           context.isBot {
            Divider()
            Button("Edit and retry", systemImage: "pencil") {
                editingText = message.text ?? ""
                showingEdit = true
            }
            .disabled(context.busy || context.editPending)
        }
    }

    @ViewBuilder
    private func content(_ presentation: MessagePresentation) -> some View {
        switch message.kind {
        case .text:
            if let automation = message.automation {
                automationPost(automation, presentation)
            } else {
                bubble(presentation)
            }
        case .options:
            // A structured ask draws its own card: its answers are the
            // model's questions, not an allow/deny a tap could stand for.
            if message.card?.questions.isEmpty == false {
                QuestionCardView(message: message, context: context, actions: actions)
            } else {
                CardView(message: message, context: context, actions: actions)
            }
        case .secret:
            if let secret = message.secret {
                CredentialRequestCardView(message: message, secret: secret, context: context, actions: actions)
            } else if let text = message.text, !text.isEmpty {
                bubble(presentation)
            }
        case .activity:
            if let oneChat {
                OneChatLineView(display: oneChat, actions: actions)
            } else if let checkBack = message.checkBack {
                CheckBackLineView(line: checkBack, actions: actions)
            } else {
                activityChip
            }
        case .compaction:
            ReceiptChip(icon: "square.3.layers.3d", label: message.compaction?.chipText ?? message.text ?? "") {
                selecting = SelectableText(text: message.compaction?.summary ?? message.text ?? "")
            }
        case .screen:
            ScreenShot(message: message, actions: actions)
        case .digest:
            // Not a bubble: a chip saying the turn did something, opening
            // onto what. `transcriptRows` already dropped the ones with
            // nothing to say, and all of them when activity is hidden.
            let summary = DigestSummary(text: message.text ?? "")
            if !summary.isEmpty {
                ReceiptChip(icon: "checklist", label: summary.chipLabel, hint: "Shows what this turn did") {
                    digest = summary
                }
            }
        case .routineRun:
            if let card = message.routineRun {
                RoutineRunCardView(
                    card: card,
                    at: message.date,
                    tint: MausPalette.color(context.color),
                    openRun: routineRun.map { ref in { actions.openThread(ref) } }
                )
            } else if let text = message.text, !text.isEmpty {
                // A computer that sent the kind without its card: the text
                // is written for exactly this reader.
                bubble(presentation)
            }
        case .unknown:
            // A message kind from a newer computer. Almost everything the
            // harness sends carries `text`, so showing it is usually the
            // whole message and always better than a gap in the transcript.
            // When there is nothing to show, show nothing — a placeholder
            // saying "unsupported" is a worse gap than the gap.
            if let text = message.text, !text.isEmpty {
                bubble(presentation)
            }
        }
    }

    private func author(of message: Message) -> String {
        message.role == .user ? String(localized: "You") : (message.from?.name ?? context.name)
    }

    @ViewBuilder private var activityChip: some View {
        ActivityChip(
            tool: message.tool, threadRef: message.threadRef, openThread: actions.openThread,
            outputIsProse: message.isTeammateReport
        )
        // A turn that failed because Claude Code is too old for the
        // model: offer to run the updater for the engine this thread uses.
        if message.tool?.claudeUpdate == true, let instanceId = context.claudeInstanceId {
            ClaudeUpdateCard(instanceId: instanceId, tint: MausPalette.color(context.color), actions: actions)
        }
    }

    /// An automation's post: its first line, then what it said with a red or
    /// amber edge when it failed or still needs the person. A quiet run is the line alone.
    @ViewBuilder
    private func automationPost(_ line: AutomationLine, _ presentation: MessagePresentation) -> some View {
        let tone = line.tone(card: message.card, answeredLater: answeredLater)
        let head = AutomationHeadView(line: line, at: message.date, tone: tone, run: automationRun, actions: actions, inBubble: line.quiet != true)
        if line.quiet == true {
            head.padding(.leading, 4)
        } else {
            HStack(alignment: .top, spacing: 6) {
                if let tone {
                    Capsule().fill(tone.edge).frame(width: 3)
                }
                TextBubble(message: message, presentation: presentation, context: context, tailed: endsRun, actions: actions, head: head)
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func bubble(_ presentation: MessagePresentation) -> TextBubble {
        TextBubble(message: message, presentation: presentation, context: context, tailed: endsRun, actions: actions, quote: quote)
    }

    private var quote: TextBubble.Quote? {
        quoted.map { quoted in
            TextBubble.Quote(id: quoted.id, author: author(of: quoted), text: MessagePresentations.of(quoted).visibleText)
        }
    }

    private func reactionGroups(_ reactions: [Reaction]) -> [(emoji: String, count: Int, mine: Bool, names: [String])] {
        Dictionary(grouping: reactions, by: \.emoji)
            .map { group in
                (emoji: group.key, count: group.value.count, mine: group.value.contains { $0.by == "user" },
                 names: group.value.map { $0.by == "user" ? "You" : $0.name ?? "Someone" })
            }
            .sorted { $0.emoji < $1.emoji }
    }
}

private struct ShareFile: Identifiable {
    let url: URL
    var id: String { url.path }
}

/// The message a sent one answers, drawn inside its bubble: a darker inset with a bar, the author and two plain lines.
struct BubbleQuote: View {
    @Environment(\.myBubble) private var myBubble
    let author: String
    let text: String
    let mine: Bool
    let tint: Color

    var body: some View {
        let ink = mine ? myBubble.ink : tint
        VStack(alignment: .leading, spacing: 1) {
            Text(verbatim: author)
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(ink)
                .lineLimit(1)
            Text(verbatim: ReplySnippet.plain(text))
                .font(.system(size: 14))
                .foregroundStyle(mine ? myBubble.ink.opacity(0.82) : Color.secondary)
                .lineLimit(2)
                .multilineTextAlignment(.leading)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.leading, 11)
        .padding(.trailing, 10)
        .padding(.vertical, 6)
        .background(alignment: .leading) { Rectangle().fill(ink).frame(width: 3) }
        .background(mine ? Color.black.opacity(0.18) : Color.primary.opacity(0.07))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    }
}

/// The message you are answering, inside the composer above the field.
struct ComposerReplyStrip: View {
    let author: String
    let text: String
    let tint: Color
    let jump: () -> Void
    let cancel: () -> Void

    var body: some View {
        HStack(spacing: 0) {
            Button(action: jump) {
                VStack(alignment: .leading, spacing: 1) {
                    Text("Replying to \(author)")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(tint)
                        .lineLimit(1)
                    Text(verbatim: ReplySnippet.plain(text))
                        .font(.system(size: 14))
                        .foregroundStyle(Color.secondary)
                        .lineLimit(1)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.leading, 12)
                .padding(.vertical, 7)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityHint("Shows the message")
            Button(action: cancel) {
                Image(systemName: "xmark")
                    .font(.system(size: 12, weight: .semibold))
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(Color.secondary)
            .accessibilityLabel("Cancel reply")
        }
        .background(alignment: .leading) { Rectangle().fill(tint).frame(width: 3) }
        .background(Color.primary.opacity(0.07))
        .clipShape(RoundedRectangle(cornerRadius: 18, style: .continuous))
    }
}

/// A message's text on its way to the selection sheet.
struct SelectableText: Identifiable {
    let id = UUID()
    let text: String
}

private struct ActivityShareSheet: UIViewControllerRepresentable {
    let items: [Any]

    func makeUIViewController(context: Context) -> UIActivityViewController {
        UIActivityViewController(activityItems: items, applicationActivities: nil)
    }

    func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}

struct TextBubble: View {
    @Environment(\.myBubble) private var myBubble
    let message: Message
    /// What the text shows once its wrappers are off, worked out once per
    /// message by `MessageRow`.
    let presentation: MessagePresentation
    let context: TranscriptRowContext
    var tailed = true
    let actions: TranscriptActions
    var head: AutomationHeadView?
    var quote: Quote?

    struct Quote {
        let id: String
        let author: String
        let text: String
    }

    var body: some View {
        let mine = message.role == .user
        let customCard = presentation.patch != nil
        // rooms attribute each line to the member who said it
        let speaker = message.from
        // No face beside the bubble: the bot's face is in the header, and in
        // a room the name line says who spoke. The bubble sits at the edge.
        HStack(alignment: .bottom, spacing: 0) {
            if mine { Spacer(minLength: 56) }

            VStack(alignment: .leading, spacing: 4) {
                if let head { head }
                if let quote {
                    Button { actions.showQuoted(quote.id) } label: {
                        BubbleQuote(author: quote.author, text: quote.text, mine: mine, tint: MausPalette.color(context.color))
                    }
                    .buttonStyle(.plain)
                    .padding(.horizontal, -6)
                    .padding(.top, -4)
                    .padding(.bottom, 2)
                    .accessibilityIdentifier("reply-quote-\(message.id)")
                }
                if let speaker, !mine {
                    Text(speaker.name)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(MausPalette.color(speaker.color))
                }
                ForEach(message.voiceNotes) { note in
                    VoiceNoteBubble(note: note, tint: MausPalette.color(context.color), actions: actions)
                }
                ForEach(message.generatedImages, id: \.path) { attachment in
                    TranscriptAttachmentView(
                        attachment: attachment, messageId: message.id, actions: actions,
                        foreground: mine ? myBubble.ink : .primary
                    )
                }
                // Documents, audio and video a bot sent with attach_file. The
                // card opens the full-screen viewer, which plays video.
                ForEach(message.attachedFiles, id: \.path) { attachment in
                    TranscriptAttachmentView(
                        attachment: attachment, messageId: message.id, actions: actions,
                        foreground: mine ? myBubble.ink : .primary
                    )
                }
                words(mine: mine)
                if mine, message.steered == true {
                    Text("sent mid-turn")
                        .font(.system(size: 11))
                        .foregroundStyle(myBubble.ink.opacity(0.72))
                }
            }
            .padding(.horizontal, customCard ? 0 : 16)
            .padding(.vertical, customCard ? 0 : 12)
            .background(
                Group {
                    if !customCard {
                        SpeechBubble(tail: tailed ? (mine ? .trailing : .leading) : .none)
                            .fill(mine ? myBubble.fill : BubbleColor.theirs)
                    }
                }
            )
            // leave room for the tail below, so the next row does not sit on it
            .padding(.bottom, !customCard && tailed ? SpeechBubble.tailDrop() : 0)

            if !mine { Spacer(minLength: 44) }
        }
    }

    /// Bots get markdown, you do not — the same split the desktop makes.
    /// Markdown you did not intend is worse than markdown you did: a
    /// message about `**` should show the asterisks.
    @ViewBuilder
    private func words(mine: Bool) -> some View {
        if let patch = presentation.patch {
            GitPRDiffCardView(filename: patch.filename, diffText: patch.diff)
        } else if let webhook = presentation.webhook {
            WebhookMessageBody(content: webhook)
        } else if mine {
            let shared = presentation.attached
            ForEach(Array(shared.attachments.enumerated()), id: \.offset) { _, attachment in
                TranscriptAttachmentView(attachment: attachment, messageId: message.id, actions: actions, foreground: myBubble.ink)
            }
            if !shared.text.isEmpty {
                Text(shared.text)
                    .font(.system(size: ChatText.size))
                    .lineSpacing(ChatText.lineSpacing)
                    .foregroundStyle(myBubble.ink)
                    .textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
            }
        } else {
            MarkdownText(
                source: message.text ?? "",
                scrollIdentifier: "message-\(message.id)-scroll"
            ) { url in
                actions.openLink(url, messageId: message.id)
            }
                .lineSpacing(ChatText.lineSpacing)
                .foregroundStyle(Color.primary)
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
        }
    }
}

/// A tool the bot ran. Deliberately quiet — these are the bulk of a busy
/// transcript and they are context, not content.
struct ActivityChip: View {
    let tool: ToolActivity?
    /// The thread this chip opened, when it opened one.
    var threadRef: ThreadRef? = nil
    var openThread: ((ThreadRef) -> Void)? = nil
    /// The output is a teammate's report, not a tool log.
    var outputIsProse = false

    var body: some View {
        if let tool {
            // Only a teammate's report expands. Ordinary tool chips also
            // carry raw output, and that log stays on the computer's side.
            let output = outputIsProse ? tool.expandableOutput : nil
            let receipt = SkillExecutionReceiptView(
                skillName: tool.label,
                status: tool.ok.map { $0 ? "success" : "error" } ?? "running",
                output: output ?? "",
                outputIsProse: outputIsProse
            )
            .padding(.leading, 2)

            if output != nil, let threadRef, let openThread {
                // The receipt's own button expands the report now, so the
                // thread gets a link of its own beneath it rather than
                // taking over the whole chip.
                VStack(alignment: .leading, spacing: 4) {
                    receipt
                    Button {
                        Haptics.selection()
                        openThread(threadRef)
                    } label: {
                        HStack(spacing: 4) {
                            Text("Open thread")
                            Image(systemName: "arrow.right")
                                .font(.system(size: 10, weight: .semibold))
                        }
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(.secondary)
                        .padding(.leading, 8)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Open thread \(threadRef.title)")
                }
            } else if let threadRef, let openThread {
                // The receipt's own button has nothing to expand here, so the
                // whole chip is the link to the thread it names.
                Button {
                    Haptics.selection()
                    openThread(threadRef)
                } label: {
                    receipt.allowsHitTesting(false)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(tool.label)
                .accessibilityHint("Opens the thread")
            } else {
                receipt
            }
        }
    }
}

/// A quiet capsule under a reply for the harness's receipts (the work
/// digest, a compaction record): one line, and the full text on tap.
struct ReceiptChip: View {
    let icon: String
    let label: String
    var hint = "Shows the full text"
    var open: (() -> Void)? = nil

    var body: some View {
        if !label.isEmpty {
            Button {
                Haptics.selection()
                open?()
            } label: {
                HStack(spacing: 6) {
                    Image(systemName: icon)
                        .font(.system(size: 11, weight: .medium))
                    Text(label)
                        .font(.system(size: 12))
                        .lineLimit(1)
                }
                .foregroundStyle(.secondary)
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(Capsule().strokeBorder(.quaternary))
                .padding(.leading, 2)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(label)
            .accessibilityHint(hint)
        }
    }
}

/// A credential entered here is encrypted for the exact computer whose
/// public key was pinned by the pairing QR. Password AutoFill remains
/// provider-neutral: Apple Passwords works without another subscription,
/// while 1Password, Bitwarden and other enabled providers work as usual.
struct CredentialRequestCardView: View {
    let message: Message
    let secret: SecretRequestCardData
    /// The chat, and where this phone stands for secrets (`credentials`):
    /// values, so the card redraws when they change rather than whenever
    /// the session publishes.
    let context: TranscriptRowContext
    let actions: TranscriptActions
    @Environment(\.scenePhase) private var scenePhase
    @State private var value = ""
    @State private var fieldID = UUID()
    @State private var preparedSubmission: PreparedPhoneCredential?
    @State private var submissionTask: Task<Void, Never>?
    @State private var activeSubmissionID: UUID?
    @State private var submitting = false
    @State private var submitted = false
    @State private var submissionError: String?

    private struct RequestIdentity: Equatable {
        let connectionID: String?
        let botID: String?
        let threadID: String
        let messageID: String
        let target: String?
        let requestKey: String?
    }

    private var tint: Color { MausPalette.color(message.from?.color ?? context.color) }
    private var requester: String { message.from?.name ?? context.name }
    private var label: String { visible(secret.label) ?? "API credential" }
    private var accessibilityStatus: Text {
        if secret.provided == true {
            return secret.resumed == true
            ? Text("Saved securely. The task resumed.")
            : Text("Saved securely on your computer.")
        }
        if secret.dismissed == true { return Text("Not provided.") }
        if submitted { return Text("Encrypted and sent to your computer.") }
        if canEnterOnPhone { return Text("Enter it securely on this phone.") }
        if !hasSecurePairing { return Text("Pair again by QR code, or finish on your computer.") }
        return Text("Use secure phone access or Tailscale, or finish on your computer.")
    }

    private func visible(_ value: String?) -> String? {
        let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return trimmed.isEmpty ? nil : trimmed
    }

    private var helpURL: URL? {
        guard let raw = secret.helpUrl,
              let url = URL(string: raw),
              url.scheme?.lowercased() == "https",
              url.host != nil,
              url.user == nil,
              url.password == nil
        else { return nil }
        return url
    }

    private var hasSecurePairing: Bool {
        guard secret.isPending,
              visible(secret.target) != nil,
              visible(secret.requestKey) != nil
        else { return false }
        return context.credentials.pairedForSecrets
    }

    private var hasProtectedTransport: Bool {
        context.credentials.transportProtected
    }

    private var canEnterOnPhone: Bool { hasSecurePairing && hasProtectedTransport }

    private var placeholder: String { visible(secret.placeholder) ?? label }

    private var canSubmit: Bool {
        guard canEnterOnPhone, !submitting, !submitted else { return false }
        return preparedSubmission != nil
            || !value.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    private var requestIdentity: RequestIdentity {
        // A bot chat's own bot; in a room, the member who asked.
        let botID = context.isBot ? context.botId : message.from?.botId
        return RequestIdentity(
            connectionID: context.credentials.connectionId,
            botID: botID,
            threadID: context.threadId,
            messageID: message.id,
            target: secret.target,
            requestKey: secret.requestKey
        )
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            heading

            if let description = visible(secret.description) {
                Text(description)
                    .font(.system(size: 14.5))
                    .foregroundStyle(Color.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            outcome

            if let submissionError = visible(submissionError) {
                Label(submissionError, systemImage: "exclamationmark.triangle.fill")
                    .font(.system(size: 12.5))
                    .foregroundStyle(.red)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let error = visible(secret.error) {
                Label(error, systemImage: "exclamationmark.triangle.fill")
                    .font(.system(size: 12.5))
                    .foregroundStyle(.orange)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if let helpURL {
                Link(destination: helpURL) {
                    Label("Where to get this key", systemImage: "arrow.up.right")
                        .font(.system(size: 13, weight: .medium))
                }
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .fill(Color.secondary.opacity(0.09))
        )
        .overlay {
            RoundedRectangle(cornerRadius: 22, style: .continuous)
                .strokeBorder(secret.isPending ? tint.opacity(0.65) : Color.clear, lineWidth: 1.25)
        }
        .accessibilityElement(children: canEnterOnPhone ? .contain : .combine)
        .accessibilityLabel("\(label). \(accessibilityStatus)")
        .onAppear {
            preparedSubmission = actions.preparedCredential(message: message, secret: secret)
        }
        .onValueChange(of: requestIdentity) { _ in resetForNewRequest() }
        .onValueChange(of: context.credentials.resetGeneration) { _ in
            suspendSensitiveEntry()
        }
        .onValueChange(of: context.credentials.status) { status in
            if status != .live { suspendSensitiveEntry() }
        }
        .onValueChange(of: scenePhase) { phase in
            // Password AutoFill and its Face ID sheet temporarily make the
            // scene inactive. Removing the SecureField at that point breaks
            // the very fill operation the user requested. A true background
            // transition (including locking the phone) still scrubs it.
            if phase == .background { suspendSensitiveEntry() }
        }
        .onDisappear {
            // The async request owns only ciphertext and is safe to finish.
            // Its envelope stays in Session so returning to this card can
            // retry the exact same operation after an ambiguous response.
            clearPlaintext()
            submissionError = nil
        }
    }

    private var heading: some View {
        HStack(alignment: .top, spacing: 11) {
            Image(systemName: "key.fill")
                .font(.system(size: 17, weight: .semibold))
                .foregroundStyle(tint)
                .frame(width: 38, height: 38)
                .background(tint.opacity(0.13), in: RoundedRectangle(cornerRadius: 11, style: .continuous))

            VStack(alignment: .leading, spacing: 3) {
                Text(label)
                    .font(.system(size: 16, weight: .semibold))
                Text("Requested by \(requester)")
                    .font(.system(size: 12.5))
                    .foregroundStyle(Color.secondary)
            }
            Spacer(minLength: 0)
        }
    }

    /// Where the request stands: answered, declined, waiting on this phone,
    /// or waiting on a connection this phone does not have.
    @ViewBuilder private var outcome: some View {
        if secret.provided == true {
            providedStatus
        } else if secret.dismissed == true {
            Label("Not provided", systemImage: "xmark.circle")
                .foregroundStyle(Color.secondary)
        } else if submitted {
            Label("Encrypted and saved on your computer", systemImage: "checkmark.shield.fill")
                .foregroundStyle(.green)
        } else if canEnterOnPhone {
            phoneEntry
        } else if !hasSecurePairing {
            pairAgainNotice
        } else {
            secureConnectionNotice
        }
    }

    private var providedStatus: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label(
                secret.resumed == true ? "Saved securely. The task resumed." : "Saved securely on your computer.",
                systemImage: "checkmark.shield.fill"
            )
            .foregroundStyle(.green)

            if secret.resumed != true, let preparedSubmission {
                Button(action: { send(preparedSubmission) }) {
                    HStack(spacing: 7) {
                        if submitting { ProgressView() }
                        Image(systemName: "arrow.clockwise")
                        Text(submitting ? "Resuming…" : "Try resuming the task")
                    }
                    .font(.system(size: 13, weight: .semibold))
                }
                .disabled(submitting || !hasProtectedTransport)
            }
        }
    }

    private var phoneEntry: some View {
        VStack(alignment: .leading, spacing: 5) {
            Label("Enter securely on this phone", systemImage: "lock.shield.fill")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(tint)

            if preparedSubmission == nil {
                secureField
            } else {
                preparedNotice
            }

            submitButton

            if preparedSubmission != nil, !submitting, submissionError != nil {
                Button("Enter a different value") {
                    discardPreparedSubmission()
                }
                .font(.system(size: 13, weight: .medium))
            }

            Text("Use Apple Passwords, 1Password, Bitwarden, or paste. The value is encrypted for your computer and never added to chat.")
                .font(.system(size: 13))
                .foregroundStyle(Color.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tint.opacity(0.08), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
    }

    private var secureField: some View {
        SecureField(placeholder, text: $value)
            .id(fieldID)
            .textContentType(.password)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .privacySensitive()
            .disabled(submitting)
            .submitLabel(.done)
            .onSubmit { submit() }
            .padding(.horizontal, 12)
            .frame(minHeight: 44)
            .background(
                Color.secondary.opacity(0.1),
                in: RoundedRectangle(cornerRadius: 11, style: .continuous)
            )
            .accessibilityLabel(label)
    }

    private var preparedNotice: some View {
        Label(
            submitting ? "Encrypted and saving…" : "Encrypted and ready to retry",
            systemImage: "lock.fill"
        )
        .font(.system(size: 13))
        .foregroundStyle(Color.secondary)
        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        .padding(.horizontal, 12)
        .background(
            Color.secondary.opacity(0.1),
            in: RoundedRectangle(cornerRadius: 11, style: .continuous)
        )
    }

    private var submitButton: some View {
        Button(action: submit) {
            HStack(spacing: 7) {
                if submitting { ProgressView().tint(.white) }
                Image(systemName: "lock.fill")
                Text(
                    submitting
                        ? "Saving securely…"
                        : preparedSubmission == nil ? "Save securely" : "Try again securely"
                )
            }
            .font(.system(size: 14, weight: .semibold))
            .frame(maxWidth: .infinity, minHeight: 42)
        }
        .buttonStyle(.borderedProminent)
        .tint(tint)
        .disabled(!canSubmit)
    }

    private var pairAgainNotice: some View {
        VStack(alignment: .leading, spacing: 5) {
            Label("Pair again to enter here", systemImage: "qrcode")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(tint)
            Text("This pairing predates secure phone entry. Scan a fresh QR from OpenMausBot, or finish this request on your computer.")
                .font(.system(size: 13))
                .foregroundStyle(Color.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tint.opacity(0.08), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
    }

    private var secureConnectionNotice: some View {
        VStack(alignment: .leading, spacing: 5) {
            Label("Secure connection required", systemImage: "lock.shield.fill")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(tint)
            Text("Switch to Secure phone access (HTTPS) or Tailscale, then try again. You can still finish this request on your computer.")
                .font(.system(size: 13))
                .foregroundStyle(Color.secondary)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tint.opacity(0.08), in: RoundedRectangle(cornerRadius: 13, style: .continuous))
    }

    /// A different request landed in this card: start clean, with whatever
    /// envelope the session already holds for it.
    private func resetForNewRequest() {
        resetSensitiveState(clearPrepared: true)
        preparedSubmission = actions.preparedCredential(message: message, secret: secret)
        submitted = false
    }

    private func submit() {
        guard canSubmit else { return }
        submissionError = nil
        if let preparedSubmission {
            send(preparedSubmission)
            return
        }

        do {
            // Encryption happens synchronously. No task closure ever captures
            // the cleartext, and the native field is replaced immediately.
            let prepared = try actions.prepareCredential(
                value,
                message: message,
                secret: secret
            )
            clearPlaintext()
            preparedSubmission = prepared
            send(prepared)
        } catch {
            clearPlaintext()
            submissionError = error.localizedDescription
            Haptics.notification(.error)
        }
    }

    private func send(_ prepared: PreparedPhoneCredential) {
        submissionTask?.cancel()
        let submissionID = UUID()
        activeSubmissionID = submissionID
        submissionError = nil
        submitting = true

        submissionTask = Task { @MainActor in
            do {
                try await actions.provideCredential(prepared)
                guard !Task.isCancelled, activeSubmissionID == submissionID else { return }
                submitted = true
                Haptics.success()
            } catch {
                guard !Task.isCancelled, activeSubmissionID == submissionID else { return }
                // Keep only the exact ciphertext so Retry is the same
                // idempotent operation. The cleartext field is already gone.
                submissionError = error.localizedDescription
                Haptics.notification(.error)
            }

            guard activeSubmissionID == submissionID else { return }
            activeSubmissionID = nil
            submissionTask = nil
            submitting = false
        }
    }

    private func clearPlaintext() {
        value.removeAll(keepingCapacity: false)
        // Replacing the SecureField also clears UIKit's backing control,
        // including text inserted by Password AutoFill.
        fieldID = UUID()
    }

    private func suspendSensitiveEntry() {
        clearPlaintext()
        activeSubmissionID = nil
        submissionTask?.cancel()
        submissionTask = nil
        submitting = false
        submissionError = nil
        // Keep an already-encrypted envelope. If the request reached the
        // computer before iOS suspended it, foreground Retry must send the
        // exact same operation instead of generating fresh HPKE randomness.
    }

    private func resetSensitiveState(clearPrepared: Bool) {
        suspendSensitiveEntry()
        if clearPrepared, let preparedSubmission {
            actions.discardPreparedCredential(preparedSubmission)
            self.preparedSubmission = nil
        }
    }

    private func discardPreparedSubmission() {
        resetSensitiveState(clearPrepared: true)
        submitted = false
    }

}

/// An option card. When it still has a request behind it, this is the
/// screen the companion exists for — a bot stopped, and only a person can
/// let it continue.
struct CardView: View {
    let message: Message
    let context: TranscriptRowContext
    let actions: TranscriptActions
    @State private var answering = false
    /// The full request behind a short card. Collapsed until asked for, and
    /// again whenever the card is drawn afresh.
    @State private var showingDetails = false
    /// A question's answer in the person's own words.
    @State private var typedAnswer = ""
    @FocusState private var answerFocused: Bool

    /// The option this card offers that means "go ahead".
    ///
    /// Deliberately not the literal string "Allow". `options` is whatever the
    /// harness sent, and it only falls back to ["Allow", "Deny"] when the
    /// provider event named no choices of its own (`server/index.ts`) — a card
    /// is free to say "Yes", "Approve", "Allow once". Answering with a string
    /// the card never offered writes the grant and then hands the harness a
    /// choice it can reject, so the bot stays stopped with nothing on screen
    /// to explain it. The conventional label wins when it is present, which
    /// keeps the ordinary permission card behaving exactly as before.
    private var allowChoice: String? {
        guard let options = message.card?.options else { return nil }
        return options.first { $0.caseInsensitiveCompare("Allow") == .orderedSame }
            ?? options.first { !Self.isRefusal($0) }
    }

    /// One definition of "the refusal", shared by the button tint and the
    /// choice above so the two cannot drift apart.
    private static func isRefusal(_ option: String) -> Bool { OptionCard.isRefusal(option) }

    private var tint: Color { MausPalette.color(context.color) }

    var body: some View {
        if let card = message.card, card.foldsWhenSettled {
            settledProposal(card)
        } else if let card = message.card {
            VStack(alignment: .leading, spacing: 10) {
                if card.isPending {
                    Label("\(context.name) is waiting on you", systemImage: "hand.raised.fill")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(tint)
                }
                headline(card)
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Color.primary)
                    .fixedSize(horizontal: false, vertical: true)
                if card.presentation == .standard {
                    // Proposals are reviewed in full before anyone confirms them.
                    if !card.subtitle.isEmpty {
                        Text(card.subtitle)
                            .font(.system(size: 15))
                            .foregroundStyle(Color.secondary)
                            .textSelection(.enabled)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                } else {
                    // An approval leads with one line; the request itself,
                    // raw arguments and all, waits under Details.
                    if !card.summaryLine.isEmpty {
                        Text(card.summaryLine)
                            .font(.system(size: 15))
                            .foregroundStyle(Color.secondary)
                            .lineLimit(3)
                            .fixedSize(horizontal: false, vertical: true)
                            .accessibilityIdentifier("approval-summary")
                    }
                    if card.hasDetails {
                        details(card.subtitle)
                    }
                }

                if let skill = card.skillRequest {
                    if let preview = skill.preview, skill.reviewedSha256 != nil {
                        details(preview, label: "Review the complete SKILL.md")
                    } else {
                        Label(
                            "This proposal was created by an older build and cannot be safely applied. Deny it and ask the bot to create it again.",
                            systemImage: "exclamationmark.shield"
                        )
                        .font(.system(size: 12))
                        .foregroundStyle(.orange)
                    }
                }

                if card.showsHeldNote, let held = card.held {
                    Label(held, systemImage: "exclamationmark.shield")
                        .font(.system(size: 13))
                        .foregroundStyle(.orange)
                }

                if card.isPending {
                    // A question's answers are sentences: one under another,
                    // full width, wrapping. Allow and Deny share a row.
                    Group {
                        if card.stacksOptions {
                            VStack(spacing: 8) {
                                ForEach(card.options, id: \.self) { option in
                                    optionButton(option, card: card, stacked: true)
                                }
                            }
                            .accessibilityIdentifier("card-options-stacked")
                        } else {
                            HStack(spacing: 8) {
                                ForEach(card.options, id: \.self) { option in
                                    optionButton(option, card: card, stacked: false)
                                }
                            }
                        }
                    }
                    .padding(.top, 2)

                    if card.takesTypedAnswer {
                        typedAnswerField(card)
                    }

                    // The grant key comes from the card. The phone never
                    // derives its own, so it cannot permit something subtly
                    // wider than the computer would have. The same goes for
                    // the answer: it is one of the options the card offered,
                    // never a string invented here.
                    if card.allowKey != nil, let allow = allowChoice, context.isBot {
                        Button("Always allow this tool") {
                            Haptics.selection()
                            answering = true
                            Task {
                                await actions.alwaysAllow(card)
                                await actions.answer(card, choice: allow, rememberingPermission: false)
                                answering = false
                            }
                        }
                        .font(.system(size: 12))
                        .foregroundStyle(Color.secondary)
                        .frame(maxWidth: .infinity)
                        .disabled(answering)
                    }
                } else if let outcome = card.outcome {
                    Label {
                        outcomeText(outcome)
                    } icon: {
                        Image(systemName: Self.outcomeSymbol(outcome))
                    }
                    .font(.system(size: 14))
                    .foregroundStyle(Color.secondary)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("approval-outcome")
                } else if card.expired == true {
                    Label("Expired — ask for a fresh proposal", systemImage: "clock.badge.xmark")
                        .font(.system(size: 14))
                        .foregroundStyle(Color.secondary)
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(
                RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .fill(card.isPending ? tint.opacity(0.12) : Color.secondary.opacity(0.13))
            )
            .overlay {
                RoundedRectangle(cornerRadius: 22, style: .continuous)
                    .strokeBorder(card.isPending ? tint : .clear, lineWidth: 1.5)
            }
        }
    }

    /// One answer. Stacked, it takes the card's width and as many lines as
    /// its label needs; in a row, it takes an equal share at one height.
    private func optionButton(_ option: String, card: OptionCard, stacked: Bool) -> some View {
        let refusal = Self.isRefusal(option)
        let fill = refusal ? Color.secondary.opacity(0.18) : tint
        // A capsule around two or three lines reads as a blob; a stacked
        // answer gets rounded corners instead.
        let shape = stacked ? AnyShape(RoundedRectangle(cornerRadius: 20, style: .continuous)) : AnyShape(Capsule())
        return Button {
            Haptics.selection()
            answering = true
            Task {
                await actions.answer(card, choice: option)
                answering = false
            }
        } label: {
            Text(option)
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(refusal ? Color.primary : .white)
                .multilineTextAlignment(stacked ? .center : .leading)
                .fixedSize(horizontal: false, vertical: stacked)
                .padding(.horizontal, stacked ? 16 : 0)
                .padding(.vertical, stacked ? 10 : 0)
                .frame(maxWidth: .infinity)
                .frame(minHeight: stacked ? 44 : 40, maxHeight: stacked ? nil : 40)
                .background(shape.fill(fill))
                .contentShape(shape)
        }
        .buttonStyle(.plain)
        .disabled(
            answering ||
                (card.skillRequest != nil && !refusal && card.skillRequest?.reviewedSha256 == nil)
        )
    }

    /// A question also takes words: under its options, or on its own when it
    /// offered none (the computer's `ask_user` with no choices, which left
    /// nothing to tap). Sent the way the buttons are, as the answer's text.
    private func typedAnswerField(_ card: OptionCard) -> some View {
        let prompt: LocalizedStringKey = card.options.isEmpty ? "Type your answer" : "Type your own answer"
        let ready = !typedAnswer.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !answering
        return HStack(alignment: .bottom, spacing: 8) {
            TextField(prompt, text: $typedAnswer, axis: .vertical)
                .font(.system(size: 15))
                .lineLimit(1...4)
                .textFieldStyle(.plain)
                .focused($answerFocused)
                .padding(.vertical, 10)
                .disabled(answering)
                .accessibilityIdentifier("card-answer-field")
            Button {
                sendTypedAnswer(card)
            } label: {
                Image(systemName: "arrow.up")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(ready ? Color.white : Color.secondary)
                    .frame(width: 30, height: 30)
                    .background(Circle().fill(ready ? tint : Color.secondary.opacity(0.18)))
            }
            .buttonStyle(.plain)
            .disabled(!ready)
            .padding(.bottom, 6)
            .accessibilityLabel("Submit answer")
            .accessibilityIdentifier("card-answer-send")
        }
        .padding(.leading, 14)
        .padding(.trailing, 6)
        .background(
            RoundedRectangle(cornerRadius: 20, style: .continuous).fill(Color.secondary.opacity(0.10))
        )
    }

    /// Once the computer takes the answer the card stays still until it
    /// settles and shows the words; a failed send keeps them for a retry.
    private func sendTypedAnswer(_ card: OptionCard) {
        let typed = typedAnswer.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !typed.isEmpty, !answering else { return }
        Haptics.selection()
        answering = true
        answerFocused = false
        Task {
            switch await actions.answer(card, inWords: typed) {
            case .answered:
                break
            case .gone:
                answering = false
            case .failed:
                answering = false
            }
        }
    }

    /// "Send to Linear?" for a held send to one app, the generic question
    /// for several, and the computer's own title for every other card.
    private func headline(_ card: OptionCard) -> Text {
        guard card.presentation == .outbound else { return Text(verbatim: card.title) }
        if let app = card.outboundApp { return Text("Send to \(app)?") }
        return Text("Send on your behalf?")
    }

    /// A settled proposal is one centered line, as on the desktop: what the
    /// bot changed, or what happened to the ask.
    private func settledProposal(_ card: OptionCard) -> some View {
        VStack(spacing: 6) {
            settledLine(card)
                .font(.system(size: 13))
                .foregroundStyle(Color.secondary)
                .lineLimit(2)
                .multilineTextAlignment(.center)
                .frame(minHeight: 28)
                .accessibilityIdentifier("settled-proposal")
            if card.showsHeldNote, let held = card.held {
                Label(held, systemImage: "exclamationmark.shield")
                    .font(.system(size: 13))
                    .foregroundStyle(.orange)
            }
        }
        .padding(.horizontal, 10)
        .frame(maxWidth: .infinity)
    }

    private func settledLine(_ card: OptionCard) -> Text {
        let asked = card.title.trimmingCharacters(in: .whitespaces)
        let title = card.skillRequest?.name ?? (asked.hasSuffix("?") ? String(asked.dropLast()) : asked)
        guard card.outcome?.isPositive == true else {
            let verdict = card.outcome.map(outcomeText) ?? Text("Expired")
            return Text("\(Text(verbatim: title)) · \(verdict)")
        }
        guard let skill = card.skillRequest else { return Text(verbatim: title) }
        let name = context.name
        switch skill.action {
        case "create": return Text("\(name) added a skill: \(title)")
        case "enable": return Text("\(name) turned on a skill: \(title)")
        case "disable": return Text("\(name) turned off a skill: \(title)")
        case "delete": return Text("\(name) deleted a skill: \(title)")
        default: return Text("\(name) updated a skill: \(title)")
        }
    }

    private func detailsText(_ text: String) -> some View {
        Text(verbatim: text)
            .font(.system(size: 12, design: .monospaced))
            .foregroundStyle(Color.primary)
            .textSelection(.enabled)
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
            .padding(10)
            .background(Color.secondary.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
    }

    private func details(_ text: String, label: LocalizedStringKey = "Details") -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                withAnimation(.easeInOut(duration: 0.2)) { showingDetails.toggle() }
            } label: {
                HStack(spacing: 4) {
                    Text(label)
                    Image(systemName: "chevron.right")
                        .font(.system(size: 11, weight: .semibold))
                        .rotationEffect(.degrees(showingDetails ? 90 : 0))
                }
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Color.secondary)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityIdentifier("approval-details-toggle")
            .accessibilityAddTraits(showingDetails ? .isSelected : [])

            if showingDetails {
                detailsText(text)
                    .accessibilityIdentifier("approval-details")
            }
        }
    }

    private func outcomeText(_ outcome: OptionCard.Outcome) -> Text {
        switch outcome {
        case .allowed: return Text("Allowed")
        case .denied: return Text("Denied")
        case .unavailable: return Text("No longer available")
        case .remembered: return Text("Remembered")
        case .skipped: return Text("Skipped")
        case let .answered(text): return text.isEmpty ? Text("Answered") : Text(verbatim: text)
        case let .chose(option, _): return Text(verbatim: option)
        case let .other(value): return Text(verbatim: value)
        }
    }

    private static func outcomeSymbol(_ outcome: OptionCard.Outcome) -> String {
        outcome.isPositive ? "checkmark.circle" : "xmark.circle"
    }
}

/// A frame of the bot's computer. In the paged shape the pixels are not in
/// the transcript — they are fetched here, once, when the row appears.
///
/// Decoded off the main actor at the width it is drawn (`ScreenShotImages`),
/// not in full on the main actor: a desktop frame is about 16 MB as a full
/// bitmap, and an open chat used to keep every one it had shown.
struct ScreenShot: View {
    let message: Message
    let actions: TranscriptActions
    @Environment(\.displayScale) private var displayScale
    /// The width the frame is drawn at, once laid out.
    @State private var width: CGFloat = 0
    @State private var image: UIImage?
    /// The pixel width `image` was decoded for.
    @State private var decodedWidth = 0
    @State private var failed = false
    @State private var attempt = 0
    @State private var saveFailure: String?

    private var pixelWidth: Int { Int((width * displayScale).rounded(.up)) }

    var body: some View {
        Group {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFit()
                    .clipShape(RoundedRectangle(cornerRadius: 16, style: .continuous))
                    .contextMenu {
                        Button {
                            Task { saveFailure = await save() }
                        } label: {
                            Label("Save to Photos", systemImage: "square.and.arrow.down")
                        }
                    }
            } else if failed {
                Button {
                    failed = false
                    attempt += 1
                } label: {
                    RoundedRectangle(cornerRadius: 16, style: .continuous)
                        .fill(Color.secondary.opacity(0.13))
                        .frame(height: 160)
                        .overlay {
                            Label("Couldn't load. Tap to retry", systemImage: "arrow.clockwise")
                                .font(.system(size: 14, weight: .medium))
                                .foregroundStyle(.secondary)
                        }
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("screenshot-retry")
            } else {
                RoundedRectangle(cornerRadius: 16, style: .continuous)
                    .fill(Color.secondary.opacity(0.13))
                    .frame(height: 160)
                    .overlay { ProgressView() }
            }
        }
        // Size only, so this fires on a rotation and not on every scroll.
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .task(id: "\(message.id)|\(pixelWidth)|\(attempt)") { await load(pixelWidth: pixelWidth) }
        .alert("Couldn't save the photo", isPresented: Binding(
            get: { saveFailure != nil }, set: { if !$0 { saveFailure = nil } }
        )) {
            Button("OK", role: .cancel) { saveFailure = nil }
        } message: {
            Text(verbatim: saveFailure ?? "")
        }
    }

    private func bytes() async -> Data? {
        if let inline = message.png { return await ScreenShotImages.data(fromBase64: inline) }
        return message.hasImage == true ? await actions.screenshot(messageId: message.id) : nil
    }

    private func save() async -> String? {
        guard let data = await bytes() else { return String(localized: "The photo couldn't be downloaded.") }
        let saved = await PhotoSaver.save(data)
        if saved == nil { Haptics.impact(.light) }
        return saved
    }

    private func load(pixelWidth: Int) async {
        guard pixelWidth > 0, pixelWidth != decodedWidth else { return }
        if let cached = ScreenShotImages.cached(messageId: message.id, pixelWidth: pixelWidth) {
            image = cached
            decodedWidth = pixelWidth
            return
        }
        let data = await bytes()
        guard !Task.isCancelled else { return }
        guard let data else {
            failed = true
            return
        }
        let decoded = await ScreenShotImages.decode(data, messageId: message.id, pixelWidth: pixelWidth)
        guard let decoded, !Task.isCancelled else { return }
        image = decoded
        decodedWidth = pixelWidth
    }
}

/// The reply as it is being typed, styled to match the settled bubble it is
/// about to become — the handover should be invisible, and any difference in
/// padding or corner radius reads as the message jumping on arrival.
///
/// A caret rather than a spinner: a spinner says "something is happening
/// somewhere", which the reader already knows. A caret at the end of real
/// text says how far along it is.
///
/// The caret does not blink, deliberately. The obvious way to blink it —
/// `withAnimation(.repeatForever) { flag.toggle() }` in `onAppear` — animates
/// the change once and then sits still, and a caret that blinks twice and
/// stops looks more broken than one that never blinks. A correct version
/// animates opacity on a separate view, which needs a device to get right;
/// static is honest until then.
struct StreamingBubble: View {
    let text: String?
    let reasoning: String?
    var color: String = "blue"

    var body: some View {
        HStack(alignment: .bottom, spacing: 0) {
            VStack(alignment: .leading, spacing: 4) {
                if let reasoning, !reasoning.isEmpty, text?.isEmpty != false {
                    AgentThoughtChamberView(
                        reasoning: reasoning,
                        botName: "Bot",
                        mascotColor: MausPalette.color(color),
                        isStreaming: true
                    )
                    .equatable()
                }
                if let text, !text.isEmpty {
                    // Same renderer as the settled bubble, for the same
                    // reason as the padding: a live reply showing `**bold**`
                    // that snaps to bold on arrival is the message jumping,
                    // just in a different dimension. The parser tolerates the
                    // half-finished markdown this is always holding — an
                    // unclosed fence renders as code, an unclosed link as the
                    // characters typed so far.
                    MarkdownText(source: text, caret: true)
                        .foregroundStyle(Color.primary)
                }
            }
            .padding(.horizontal, 15)
            .padding(.vertical, 11)
            .background(SpeechBubble(tail: .leading).fill(BubbleColor.theirs))
            .padding(.bottom, SpeechBubble.tailDrop())
            Spacer(minLength: 44)
        }
        // No `.textSelection` on purpose: selecting text that is still growing
        // fights the reader, and the settled bubble a frame later is
        // selectable anyway.
    }
}

/// Your message on its way: drawn like a sent bubble, with a clock until the
/// computer takes it.
private struct UnsentBubble: View {
    let entry: Session.OutboxEntry
    let sending: Bool
    let cancelAndEdit: () -> Void
    @Environment(\.myBubble) private var myBubble

    var body: some View {
        HStack(alignment: .bottom, spacing: 0) {
            Spacer(minLength: 56)
            VStack(alignment: .trailing, spacing: 4) {
                VStack(alignment: .leading, spacing: 4) {
                    if !entry.item.attachments.isEmpty {
                        Label(
                            entry.item.attachments.count == 1
                                ? String(localized: "1 attachment")
                                : String(localized: "\(entry.item.attachments.count) attachments"),
                            systemImage: "paperclip"
                        )
                        .font(.system(size: 15, weight: .medium))
                    }
                    if !entry.item.text.isEmpty {
                        Text(verbatim: entry.item.text)
                            .font(.system(size: ChatText.size))
                            .lineSpacing(ChatText.lineSpacing)
                    }
                }
                .foregroundStyle(myBubble.ink)
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
                .background(SpeechBubble(tail: .trailing).fill(myBubble.fill))
                .padding(.bottom, SpeechBubble.tailDrop())
                .opacity(entry.acceptedAt == nil ? 0.8 : 1)
                .contextMenu {
                    if entry.acceptedAt == nil {
                        Button(action: cancelAndEdit) {
                            Label("Cancel and edit", systemImage: "pencil")
                        }
                        .disabled(sending)
                    }
                }
                if entry.acceptedAt == nil {
                    TimelineView(.periodic(from: entry.item.createdAt, by: 1)) { context in
                        HStack(spacing: 4) {
                            Image(systemName: "clock")
                            if context.date.timeIntervalSince(entry.item.createdAt) >= OutboxPolicy.waitingNoticeAfter {
                                Text("Waiting for connection")
                            }
                        }
                        .font(.system(size: 12))
                        .foregroundStyle(.secondary)
                        .padding(.trailing, 6)
                    }
                }
            }
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("unsent-bubble")
    }
}

/// The held sends for one thread, as the desktop's composer shows them: one
/// line each, editable and deletable, with a note when the harness held them
/// for thread capacity rather than because a turn is running.
private struct QueuedSendList: View {
    let sends: [QueuedSend]
    let steer: (() -> Void)?
    let steering: Bool
    let edit: (QueuedSend) -> Void
    let cancel: (QueuedSend) -> Void

    private var showsCapacityNote: Bool {
        sends.contains { $0.reason == "capacity" }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if showsCapacityNote {
                Text("Queued — starts when this bot has a free thread slot.")
                    .font(.system(size: 12))
                    .foregroundStyle(Color.secondary)
            }
            ForEach(Array(sends.enumerated()), id: \.element.queueId) { index, send in
                HStack(spacing: 8) {
                    Image(systemName: "arrow.turn.down.right")
                        .font(.system(size: 13, weight: .medium))
                        .foregroundStyle(Color.secondary)
                    Text(send.text)
                        .font(.system(size: 14))
                        .foregroundStyle(Color.primary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if index == 0, let steer {
                        Button(steering ? "Steering…" : sends.count > 1 ? "Steer all" : "Steer", action: steer)
                            .font(.system(size: 14, weight: .medium))
                            .buttonStyle(.bordered)
                            .disabled(steering)
                            .accessibilityHint("Stops the current turn so the queued messages run now")
                    }
                    Button {
                        edit(send)
                    } label: {
                        Image(systemName: "pencil")
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(Color.secondary)
                            .frame(width: 30, height: 30)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Edit queued message \(index + 1) of \(sends.count)")
                    Button {
                        cancel(send)
                    } label: {
                        Image(systemName: "trash")
                            .font(.system(size: 13, weight: .medium))
                            .foregroundStyle(Color.secondary)
                            .frame(width: 30, height: 30)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Delete queued message \(index + 1) of \(sends.count)")
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 5)
                .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 12))
            }
        }
        .padding(.horizontal, 4)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(sends.count == 1 ? "1 queued message" : "\(sends.count) queued messages")
    }
}

/// The names an @ can tag, above the composer while one is being typed.
/// Tapping writes the exact name, so the harness's routing always matches
/// and autocorrect never touches it.
private struct MentionPicker: View {
    let choices: [MentionChoice]
    let bots: [Bot]
    let pick: (MentionChoice) -> Void

    private static let rowHeight: CGFloat = 44

    var body: some View {
        ScrollView {
            VStack(spacing: 0) {
                ForEach(choices) { choice in
                    Button { pick(choice) } label: {
                        HStack(spacing: 10) {
                            if let bot = bots.first(where: { $0.id == choice.id }) {
                                BotAvatarView(bot: bot, size: 26)
                            } else {
                                Image(systemName: "person.3.fill")
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(Color.secondary)
                                    .frame(width: 26, height: 26)
                                    .background(Circle().fill(Color.secondary.opacity(0.15)))
                            }
                            Text(verbatim: "@" + choice.name)
                                .font(.system(size: 15, weight: .medium))
                                .foregroundStyle(Color.primary)
                                .lineLimit(1)
                            if choice.isEveryone {
                                Text("Everyone in this room")
                                    .font(.system(size: 13))
                                    .foregroundStyle(Color.secondary)
                                    .lineLimit(1)
                            }
                            Spacer(minLength: 0)
                        }
                        .padding(.horizontal, 12)
                        .frame(height: Self.rowHeight)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("mention-\(choice.id)")
                }
            }
        }
        // Four rows, then it scrolls: a big room stays reachable without
        // the list climbing over the conversation.
        .frame(height: Self.rowHeight * CGFloat(min(choices.count, 4)))
        .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 12))
        .padding(.horizontal, 4)
        .accessibilityElement(children: .contain)
        .accessibilityLabel("Mention someone")
    }
}
