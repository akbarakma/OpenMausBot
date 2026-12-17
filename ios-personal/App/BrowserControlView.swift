// A bot's browser, watched and driven from the phone. A gesture layer sits
// behind the stream and a take/release gate in front, so the person can work
// in it rather than only supervise.
import CompanionCore
import SwiftUI
import UIKit

@MainActor
final class BrowserControlModel: ObservableObject {
    @Published var frame: BrowserFrame?
    /// `frame`, decoded once when it arrives. The view used to decode it in
    /// `body`, so every render — each Session publish, and each cursor or
    /// zoom change while dragging — made a new `UIImage` and decoded the
    /// JPEG again. Always set together with `frame`, so the image on screen
    /// and the size `drawnSize` maps touches through describe one frame.
    @Published private(set) var image: UIImage?
    @Published var status = BrowserStatus(connected: false, screencasting: false, viewportWidth: 1280, viewportHeight: 720)
    @Published var url = ""
    @Published var driving = false
    @Published var mode: GestureMode = .direct
    @Published var transform = ViewTransform.identity
    @Published var cursor = RemotePoint(x: 0.5, y: 0.5)
    @Published var failure: String?
    @Published var latchedModifiers = 0
    /// The stream is gone and nothing will restart it on its own. The screen
    /// shows Try again rather than a spinner that never resolves — the
    /// failure the first hands-on test hit after the grant was switched on.
    @Published var streamEnded = false
    @Published var changingControl = false
    /// A take that has not been granted yet: the bot is finishing its step.
    @Published private(set) var takeIsSlow = false
    /// The server holds the view until the bot's command lets go of the browser.
    @Published private(set) var waitingForBot = false
    /// The browser closed after it sat unused; opening the view again starts it.
    @Published private(set) var asleep = false

    private let botId: String
    private var client: BrowserLiveClient
    private var viewerId: String?
    /// The view that dropped, which the next one replaces on the server.
    private var resumeId: String?
    private var stream: Task<Void, Never>?
    private var sink = BrowserLiveSink()
    private var queue: BrowserInputQueue?
    private var acknowledgements: BrowserFrameAcks?
    private var generation = 0

    init(botId: String, client: BrowserLiveClient) {
        self.botId = botId
        self.client = client
    }

    func start() {
        guard stream == nil else { return }
        streamEnded = false
        failure = nil
        asleep = false
        waitingForBot = false
        // A new stream is a new viewer; nothing from the old one carries over
        // but the last frame, shown until the new one draws.
        viewerId = nil
        queue = nil
        driving = false
        status = BrowserStatus(connected: false, screencasting: false,
                               viewportWidth: frame?.deviceWidth ?? 1280, viewportHeight: frame?.deviceHeight ?? 720)
        var fresh = BrowserLiveSink()
        if let frame {
            fresh.frameWidth = frame.deviceWidth
            fresh.frameHeight = frame.deviceHeight
        }
        sink = fresh
        generation += 1
        let current = generation
        let client = self.client
        let resume = resumeId
        resumeId = nil
        stream = Task { [weak self] in
            guard let self else { return }
            do {
                for try await message in client.live(botId: botId, resume: resume) {
                    guard !Task.isCancelled, current == generation else { return }
                    await self.apply(message)
                }
                guard !Task.isCancelled, current == generation else { return }
                if !self.asleep { self.failure = self.failure ?? "The browser stream ended." }
            } catch is CancellationError {
                return
            } catch {
                guard !Task.isCancelled, current == generation else { return }
                self.failure = Self.explain(error)
            }
            await acknowledgements?.stop()
            await queue?.clear()
            guard current == generation else { return }
            resumeId = viewerId
            viewerId = nil
            self.stream = nil
            self.streamEnded = true
            self.driving = false
        }
    }

    /// Reconnects as the view that dropped, so a hold the person has carries on.
    func retry(client: BrowserLiveClient?) {
        suspend()
        guard let client else {
            failure = "The active connection is no longer available."
            streamEnded = true
            return
        }
        self.client = client
        start()
    }

    /// The app went to the background. What the remote holds is let go, but
    /// not the browser: the server keeps the person's hold while they are
    /// away, as it does for a desktop panel, and their next view carries on
    /// with it.
    func suspend() {
        guard stream != nil else { return }
        generation += 1
        let pending = queue, acks = acknowledgements
        resumeId = viewerId
        viewerId = nil
        driving = false
        changingControl = false
        takeIsSlow = false
        queue = nil
        acknowledgements = nil
        Task {
            await acks?.stop()
            await pending?.drain()
        }
        stream?.cancel()
        stream = nil
    }

    var suspended: Bool { stream == nil && !streamEnded }

    func stop() {
        generation += 1
        let id = viewerId, pending = queue, acks = acknowledgements, client = client, botId = botId
        driving = false
        changingControl = false
        takeIsSlow = false
        resumeId = nil
        viewerId = nil
        queue = nil
        acknowledgements = nil
        Task {
            await acks?.stop()
            await pending?.clear()
            if let id { _ = try? await client.action(botId: botId, viewerId: id, body: ["type": "release"]) }
        }
        stream?.cancel()
        stream = nil
    }

    /// The 429 from a full viewer table is a real situation with a real
    /// answer, not a generic failure worth shrugging at.
    private static func explain(_ error: Error) -> String {
        if case let APIError.status(code, message) = error {
            if code == 429 {
                return message ?? "Too many browser views are open. Close the browser on another device, then try again."
            }
            if code == 403 {
                return message ?? "Browser control is off for this device. Enable it on your computer."
            }
            return message ?? "The browser stream stopped (\(code))."
        }
        return "The browser stream stopped."
    }

    private func apply(_ message: BrowserLiveMessage) async {
        switch message {
        case let .frame(frame):
            // Acknowledged on arrival, so the server's next frame travels
            // while this one decodes. Decoded off the main actor; the stream
            // waits for it before reading on, so frames still land in order.
            await acknowledgements?.enqueue(frame.seq)
            let current = generation
            let image = await Self.decode(frame).map { UIImage(cgImage: $0.cgImage) }
            guard current == generation else { return }
            self.frame = frame
            self.image = image
            sink.frameWidth = frame.deviceWidth
            sink.frameHeight = frame.deviceHeight
        case let .status(status):
            self.status = status
            if frame == nil {
                sink.frameWidth = status.viewportWidth
                sink.frameHeight = status.viewportHeight
            }
        case let .url(url):
            self.url = url
        case .tabs:
            break
        case let .ready(id):
            viewerId = id
            waitingForBot = false
            makeQueue(viewerId: id)
        // The server is the authority on who is driving: a peer taking
        // control must end ours rather than leave two surfaces both
        // believing they hold it.
        case let .control(controlling, _, owned):
            driving = owned && controlling
        case .heartbeat:
            break
        case .waiting:
            waitingForBot = true
        case let .error(message):
            failure = message
        case .asleep:
            asleep = true
        }
    }

    /// Full size: the frame is drawn across the whole screen, so there is
    /// nothing to downsample; the win is decoding it once, not per render.
    private nonisolated static func decode(_ frame: BrowserFrame) async -> DecodedImage? {
        let data = frame.data
        return await Task.detached(priority: .userInitiated) {
            ImageDownsampler.decode(base64: data)
        }.value
    }

    private func makeQueue(viewerId: String) {
        let client = self.client
        let botId = self.botId
        let current = generation
        queue = BrowserInputQueue(
            send: { bodies in try await client.send(botId: botId, viewerId: viewerId, inputs: bodies) },
            onError: { [weak self] error in
                Task { @MainActor in
                    if self?.generation == current { self?.failure = error.localizedDescription }
                }
            }
        )
        acknowledgements = BrowserFrameAcks { sequence in
            _ = try await client.action(botId: botId, viewerId: viewerId, body: ["type": "ack", "seq": sequence])
        }
    }

    func takeControl() async {
        guard let viewerId, !changingControl, stream != nil, !streamEnded else { return }
        changingControl = true
        let current = generation, client = client
        let notice = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 400_000_000)
            if !Task.isCancelled, self?.generation == current, self?.changingControl == true { self?.takeIsSlow = true }
        }
        defer {
            notice.cancel()
            if current == generation {
                changingControl = false
                takeIsSlow = false
            }
        }
        do {
            _ = try await client.action(botId: botId, viewerId: viewerId, body: ["type": "take"])
            guard current == generation, self.viewerId == viewerId, !Task.isCancelled else {
                _ = try? await client.action(botId: botId, viewerId: viewerId, body: ["type": "release"])
                return
            }
            failure = nil
        } catch {
            if current == generation { failure = Self.explain(error) }
        }
    }

    func releaseControl() async {
        driving = false
        latchedModifiers = 0
        guard let viewerId, let queue else { return }
        changingControl = true
        let current = generation, client = client
        defer { if current == generation { changingControl = false } }
        // Let go of what the remote is holding before handing it back; stale
        // travel is not worth waiting for.
        await queue.drain()
        _ = try? await client.action(botId: botId, viewerId: viewerId, body: ["type": "release"])
    }

    /// Everything the gesture core produced, converted and queued.
    func send(_ intents: [GestureIntent]) {
        guard driving, let queue else { return }
        var sink = self.sink
        let bodies = intents.flatMap { sink.bodies(for: $0) }
        self.sink = sink
        guard !bodies.isEmpty else { return }
        Task { for body in bodies { await queue.enqueue(body) } }
    }

    /// Releases everything held. Called when the view leaves or the app goes
    /// to the background — a key left down outlives the session otherwise.
    func flushHeldInput() {
        guard let queue else { return }
        Task { await queue.drain() }
    }

    func typed(_ text: String) {
        send([.text(text)])
    }

    /// A named key with whatever modifiers are latched, which the bar then
    /// clears: latching is for the next key, not for every key after it.
    func pressKey(_ name: String) {
        send([.key(name: name, modifiers: latchedModifiers)])
        latchedModifiers = 0
    }

    func toggleModifier(_ bit: Int) {
        latchedModifiers ^= bit
    }

    /// Ctrl and a letter, as Chrome on Linux takes its shortcuts.
    func shortcut(_ letter: String) {
        send([.key(name: letter, modifiers: 2)])
        latchedModifiers = 0
    }

    /// The phone's clipboard, typed into the page where its caret is, in
    /// pieces the server takes: it refuses a `char` over 4096 characters.
    func paste(_ text: String) {
        var rest = Substring(text)
        while !rest.isEmpty {
            typed(String(rest.prefix(4_000)))
            rest = rest.dropFirst(4_000)
        }
    }

    func navigate(_ raw: String) async {
        guard let viewerId else { return }
        var candidate = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !candidate.isEmpty else { return }
        if !candidate.contains("://") { candidate = "https://\(candidate)" }
        _ = try? await client.action(botId: botId, viewerId: viewerId, body: ["type": "navigate", "url": candidate])
    }

    func command(_ type: String) async {
        guard let viewerId else { return }
        _ = try? await client.action(botId: botId, viewerId: viewerId, body: ["type": type])
    }
}

struct BrowserControlView: View {
    let bot: Bot
    @EnvironmentObject private var session: Session
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var model: BrowserControlModel
    @State private var address = ""
    @FocusState private var addressFocused: Bool
    @State private var keyboardFocused = false
    @State private var surface: BrowserTouchSurface.Coordinator?

    init(bot: Bot, client: BrowserLiveClient) {
        self.bot = bot
        _model = StateObject(wrappedValue: BrowserControlModel(botId: bot.id, client: client))
    }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            VStack(spacing: 0) {
                chrome
                screen
                if model.driving { modifierBar }
            }
        }
        .navigationTitle(bot.name)
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { model.start() }
        .onValueChange(of: model.driving) { driving in
            if !driving { keyboardFocused = false }
        }
        .onDisappear {
            releaseHeldInput()
            model.stop()
        }
        .onValueChange(of: scenePhase) { phase in
            // Backgrounding mid-drag must not leave a button down on the
            // remote with nothing left to lift it. Inactive (Control Center,
            // a notification pulled down) keeps the stream.
            if phase == .background {
                releaseHeldInput()
                model.suspend()
            } else if phase == .active, model.suspended {
                model.retry(client: session.browserLiveClient())
            }
        }
        .alert("Browser", isPresented: Binding(
            get: { model.failure != nil },
            set: { if !$0 { model.failure = nil } }
        )) {
            Button("OK", role: .cancel) {}
        } message: {
            Text(model.failure ?? "")
        }
    }

    /// The core is the only thing that knows a button is held, so the
    /// releases have to come from it before the queue is drained.
    private func releaseHeldInput() {
        // flush() emits its releases through the same onIntents path every
        // other gesture takes, so they land in the queue before it drains.
        surface?.flush()
        model.flushHeldInput()
    }

    private var chrome: some View {
        HStack(spacing: 10) {
            Button { Task { await model.command("back") } } label: { Image(systemName: "chevron.left") }
                .accessibilityLabel("Back in browser")
                .disabled(!model.driving)
            Button { Task { await model.command("reload") } } label: { Image(systemName: "arrow.clockwise") }
                .accessibilityLabel("Reload browser")
                .disabled(!model.driving)

            TextField("Address", text: $address)
                .textFieldStyle(.roundedBorder)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.go)
                .focused($addressFocused)
                .disabled(!model.driving)
                .onSubmit { Task { await model.navigate(address) } }
                // The page's own navigation must not overwrite what someone
                // is halfway through typing.
                .onValueChange(of: model.url) { url in if !addressFocused { address = url } }

            Picker("", selection: $model.mode) {
                Image(systemName: "hand.tap").tag(GestureMode.direct)
                Image(systemName: "rectangle.and.hand.point.up.left").tag(GestureMode.trackpad)
            }
            .pickerStyle(.segmented)
            .frame(width: 96)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.ultraThinMaterial)
    }

    private var screen: some View {
        GeometryReader { proxy in
            ZStack {
                if let image = model.image {
                    // Measured against the drawn frame, not the view. The
                    // gesture core maps coordinates through the same aspect
                    // fit, and on a letterboxed frame the two differ enough
                    // that a zoomed tap lands nowhere near the pixel touched.
                    let drawn = drawnSize(in: proxy.size, frame: model.frame)
                    Image(uiImage: image)
                        .resizable()
                        .scaledToFit()
                        .scaleEffect(model.transform.scale, anchor: .topLeading)
                        .offset(
                            x: -model.transform.offsetX * drawn.width * model.transform.scale,
                            y: -model.transform.offsetY * drawn.height * model.transform.scale
                        )
                        .clipped()
                        .accessibilityLabel("\(bot.name)'s browser")
                    if !model.status.connected || model.streamEnded {
                        VStack {
                            HStack(spacing: 8) {
                                if !model.streamEnded { ProgressView().tint(.white) }
                                Text(model.streamEnded || model.waitingForBot ? waitingText : "Reconnecting…")
                                    .font(.system(size: 14))
                                    .foregroundStyle(.white)
                            }
                            .padding(.horizontal, 14)
                            .padding(.vertical, 8)
                            .background(Capsule().fill(Color.black.opacity(0.7)))
                            .padding(.top, 12)
                            Spacer()
                        }
                        .allowsHitTesting(false)
                    }
                } else {
                    waiting
                }

                BrowserTouchSurface(
                    mode: $model.mode,
                    driving: model.driving,
                    frameWidth: model.frame?.deviceWidth ?? model.status.viewportWidth,
                    frameHeight: model.frame?.deviceHeight ?? model.status.viewportHeight,
                    onIntents: { model.send($0) },
                    onViewState: { transform, cursor in
                        model.transform = transform
                        model.cursor = cursor
                    },
                    onReady: { surface = $0 }
                )

                // Drawn locally at frame rate so it never waits for the
                // network — the whole reason trackpad mode feels usable.
                if model.mode == .trackpad, model.driving {
                    cursorReticle(in: proxy.size)
                }

                // Typed text goes out as `char`, which the server turns into
                // insertText — no virtual keycode table anywhere.
                RemoteKeyboardField(
                    focused: $keyboardFocused,
                    enabled: model.driving,
                    onText: { model.typed($0) },
                    onKey: { model.pressKey($0) }
                )
                .opacity(0.01)
                .frame(width: 1, height: 1)

                VStack {
                    Spacer()
                    controlBar
                }
            }
        }
    }

    /// The aspect-fit size the frame occupies, matching `ViewportMapping`.
    private func drawnSize(in view: CGSize, frame: BrowserFrame?) -> CGSize {
        let frameWidth = frame?.deviceWidth ?? model.status.viewportWidth
        let frameHeight = frame?.deviceHeight ?? model.status.viewportHeight
        guard view.width > 0, view.height > 0, frameWidth > 0, frameHeight > 0 else { return view }
        let fit = min(view.width / frameWidth, view.height / frameHeight)
        return CGSize(width: frameWidth * fit, height: frameHeight * fit)
    }

    private func cursorReticle(in size: CGSize) -> some View {
        let drawn = drawnSize(in: size, frame: model.frame)
        let x = (size.width - drawn.width) / 2
            + (model.cursor.x - model.transform.offsetX) * model.transform.scale * drawn.width
        let y = (size.height - drawn.height) / 2
            + (model.cursor.y - model.transform.offsetY) * model.transform.scale * drawn.height
        return Circle()
            .strokeBorder(Color.white, lineWidth: 2)
            .background(Circle().fill(Color.black.opacity(0.35)))
            .frame(width: 22, height: 22)
            .position(x: x, y: y)
            .allowsHitTesting(false)
    }

    private var controlBar: some View {
        HStack(spacing: 12) {
            if model.driving {
                Button {
                    keyboardFocused.toggle()
                } label: {
                    Label("Keyboard", systemImage: "keyboard")
                }
                .buttonStyle(.bordered)

                Button(role: .destructive) {
                    releaseHeldInput()
                    Task { await model.releaseControl() }
                } label: {
                    Label("Hand back", systemImage: "hand.raised")
                }
                .buttonStyle(.borderedProminent)
            } else if model.streamEnded {
                Button {
                    model.retry(client: session.browserLiveClient())
                } label: {
                    Label(model.asleep ? "Wake browser" : "Try again", systemImage: model.asleep ? "power" : "arrow.clockwise")
                        .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
            } else {
                Button {
                    Task { await model.takeControl() }
                } label: {
                    HStack(spacing: 8) {
                        if model.changingControl { ProgressView() }
                        else { Image(systemName: "hand.point.up.left") }
                        Text(model.takeIsSlow ? "Waiting for the bot to finish its step" : "Take control")
                    }
                    .frame(maxWidth: .infinity)
                }
                .buttonStyle(.borderedProminent)
                .disabled(!model.status.connected || model.changingControl)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity)
        .background(.ultraThinMaterial)
    }

    /// Without this bar there is no Escape, no Tab between fields and no
    /// shortcut — and therefore no real work. The bots' Chrome runs on Linux,
    /// where shortcuts take Ctrl, so the bar has no Cmd.
    private var modifierBar: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                shortcut("Select all", "a")
                shortcut("Copy", "c")
                shortcut("Cut", "x")
                // The system's paste button reads the clipboard without asking each time.
                PasteButton(payloadType: String.self) { strings in
                    Task { @MainActor in model.paste(strings.joined(separator: "\n")) }
                }
                .labelStyle(.titleOnly)
                .buttonBorderShape(.capsule)
                shortcut("Undo", "z")
                modifier("ctrl", bit: 2)
                modifier("alt", bit: 1)
                modifier("shift", bit: 8)
                key("esc", "Escape")
                key("tab", "Tab")
                key("↑", "ArrowUp")
                key("↓", "ArrowDown")
                key("←", "ArrowLeft")
                key("→", "ArrowRight")
                key("home", "Home")
                key("end", "End")
                key("pg up", "PageUp")
                key("pg dn", "PageDown")
                key("⏎", "Enter")
                key("⌫", "Backspace")
                key("del", "Delete")
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
        }
        .background(.ultraThinMaterial)
    }

    private func shortcut(_ label: String, _ letter: String) -> some View {
        Button(label) { model.shortcut(letter) }
            .buttonStyle(.bordered)
    }

    private func modifier(_ label: String, bit: Int) -> some View {
        Button(label) { model.toggleModifier(bit) }
            .buttonStyle(.bordered)
            .tint(model.latchedModifiers & bit != 0 ? .accentColor : .secondary)
    }

    private func key(_ label: String, _ name: String) -> some View {
        Button(label) { model.pressKey(name) }
            .buttonStyle(.bordered)
    }

    private var waitingText: String {
        if model.asleep { return "The browser closed after it sat unused." }
        if model.streamEnded { return model.failure ?? "The browser stream ended." }
        if model.waitingForBot { return "Waiting for the bot to finish its step…" }
        return model.status.connected ? "Waiting for a frame…" : "Connecting to the browser…"
    }

    private var waiting: some View {
        VStack(spacing: 12) {
            if !model.streamEnded { ProgressView().tint(.white) }
            Text(waitingText)
                .font(.system(size: 15))
                .foregroundStyle(Color.white.opacity(0.7))
        }
    }
}
