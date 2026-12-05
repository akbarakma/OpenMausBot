// Composer dictation through Wispr Free, streamed the way Orebyte streams it.
//
// The mic records 16 kHz mono 16-bit PCM and sends each tap buffer to the server's `/api/personal/dictation` socket
// as it arrives, so the text comes back about half a second after stop. The server holds the Wispr Free token,
// applies the dictionary, and falls back to Wispr's file route if its live socket breaks. Text lands only at the end.
import AVFoundation
import Combine
import CompanionCore
import SwiftUI

@MainActor
final class SpeechDictation: ObservableObject {
    @Published private(set) var isListening = false
    /// True from `start` until capture is running or the attempt fails, so the permission sheet can't lose the base.
    @Published private(set) var isStarting = false
    /// After stop, while the server transcribes.
    @Published private(set) var isTranscribing = false
    @Published private(set) var transcript = ""
    @Published private(set) var error: LocalizedStringKey?

    /// Composer text captured when listening started. ChatView joins the answer to this, not the live draft.
    private(set) var base = ""

    private var capture: DictationCapture?
    private var stream: DictationStream?
    /// Bumped on every start and cancel, so a late permission answer or transcript can't reach the next session.
    private var generation = 0
    private var startTask: Task<Void, Never>?
    private var finishTask: Task<Void, Never>?

    var isBusy: Bool { isListening || isStarting || isTranscribing }

    /// The mic button: start, or send what was said.
    func toggle(capturing base: String, request: () -> URLRequest?) {
        if isTranscribing { return }
        if isStarting { return stop() }
        if isListening { return finish() }
        guard let request = request() else {
            error = "Connect to your computer first."
            return
        }
        error = nil
        self.base = base.trimmingCharacters(in: .whitespacesAndNewlines)
        transcript = ""
        isStarting = true
        generation += 1
        let gen = generation
        startTask = Task { await actuallyStart(request: request, generation: gen) }
    }

    /// Sends what was recorded and waits for the text. An interrupted mic (a call, AirPods) ends here too.
    func finish() {
        guard isListening, let stream else { return }
        let gen = generation
        releaseMic()
        isListening = false
        isTranscribing = true
        finishTask = Task {
            let outcome: Result<String, Error>
            do { outcome = .success(try await stream.finish()) } catch { outcome = .failure(error) }
            guard gen == generation else { return }
            isTranscribing = false
            self.stream = nil
            switch outcome {
            case .success(let text): transcript = text
            case .failure(let failure): show(failure)
            }
        }
    }

    /// Drops the recording: the person sent, left the chat, or opened a sheet.
    func stop() {
        generation += 1
        startTask?.cancel()
        startTask = nil
        finishTask?.cancel()
        finishTask = nil
        stream?.cancel()
        stream = nil
        releaseMic()
        isStarting = false
        isListening = false
        isTranscribing = false
    }

    private func actuallyStart(request: URLRequest, generation gen: Int) async {
        let mic = await MicrophonePermission.request()
        guard gen == generation, !Task.isCancelled else { return }
        guard mic else {
            isStarting = false
            error = Self.micDeniedMessage
            return
        }
        let stream = DictationStream(request: request) { [weak self] failure in
            Task { @MainActor in
                guard let self, gen == self.generation else { return }
                self.stop()
                self.show(failure)
            }
        }
        self.stream = stream
        let capture = DictationCapture()
        self.capture = capture
        do {
            // Take the shared audio session first, so a playing voice note pauses and stays off until releaseMic().
            VoiceNoteCenter.shared.beginInputOwnership(.dictation)
            let session = AVAudioSession.sharedInstance()
            // `.record`, not `.playAndRecord`: this is a composer, not a call, so nothing else needs ducking.
            try session.setCategory(.record, mode: .measurement)
            try session.setActive(true, options: .notifyOthersOnDeactivation)
            try capture.start(onPacket: { stream.append($0) }, onBroken: { [weak self] in
                Task { @MainActor in
                    guard let self, gen == self.generation else { return }
                    self.finish()
                }
            })
            isStarting = false
            isListening = true
        } catch {
            stop()
            self.error = "Couldn't start the microphone."
        }
    }

    private func releaseMic() {
        guard capture != nil else { return }
        capture?.stop()
        capture = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        VoiceNoteCenter.shared.endInputOwnership(.dictation)
    }

    private func show(_ failure: Error) {
        switch failure {
        case is CancellationError: return
        case DictationStream.Failure.refused(let message): error = LocalizedStringKey(message)
        default: error = "Couldn't reach the server. Try again."
        }
    }

    static let micDeniedMessage: LocalizedStringKey =
        "Dictation needs Microphone access. Enable it in Settings → OpenMausMobile."
}

/// Orebyte's `DictationCapture`: the input node's native format converted to 16 kHz mono 16-bit, one packet per tap.
final class DictationCapture: @unchecked Sendable {
    private let engine = AVAudioEngine()
    private var observer: NSObjectProtocol?
    private var tapInstalled = false

    func start(onPacket: @escaping @Sendable (Data) -> Void, onBroken: @escaping @Sendable () -> Void) throws {
        let input = engine.inputNode
        let inputFormat = input.outputFormat(forBus: 0)
        guard inputFormat.sampleRate > 0, inputFormat.channelCount > 0,
              let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: true),
              let converter = AVAudioConverter(from: inputFormat, to: format) else {
            throw CaptureError.noInput
        }
        input.installTap(onBus: 0, bufferSize: 4096, format: inputFormat) { buffer, _ in
            let capacity = AVAudioFrameCount(ceil(Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate)) + 64
            guard let converted = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return }
            var supplied = false
            var error: NSError?
            converter.convert(to: converted, error: &error) { _, status in
                guard !supplied else { status.pointee = .noDataNow; return nil }
                supplied = true
                status.pointee = .haveData
                return buffer
            }
            guard error == nil, converted.frameLength > 0, let channel = converted.int16ChannelData?[0] else { return }
            onPacket(Data(bytes: channel, count: Int(converted.frameLength) * 2))
        }
        tapInstalled = true
        observer = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { _ in
            onBroken()
        }
        engine.prepare()
        try engine.start()
    }

    func stop() {
        if let observer { NotificationCenter.default.removeObserver(observer) }
        observer = nil
        if tapInstalled {
            engine.inputNode.removeTap(onBus: 0)
            tapInstalled = false
        }
        if engine.isRunning { engine.stop() }
    }

    private enum CaptureError: Error { case noInput }
}

/// Orebyte's `DictationStream`: PCM goes out in order while recording, then stop, then one answer.
final class DictationStream: @unchecked Sendable {
    enum Failure: Error {
        /// The server said no. Sending the same audio again would get the same answer.
        case refused(String)
        case network
    }

    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        // The server sends nothing until the recording stops, so the timeout must outlast a recording.
        configuration.timeoutIntervalForRequest = 25 * 60
        configuration.timeoutIntervalForResource = 25 * 60
        return URLSession(configuration: configuration)
    }()
    /// The server waits up to 60 s for Wispr's live answer, then up to 120 s for its file route.
    private static let answerSeconds: Double = 190

    private let queue = DispatchQueue(label: "com.akbarakma.mausbot.dictation.stream", qos: .userInitiated)
    private let task: URLSessionWebSocketTask
    private let onFailure: @Sendable (Failure) -> Void
    private var outbox: [URLSessionWebSocketTask.Message] = []
    private var sending = false
    private var stopped = false
    private var result: Result<String, Error>?
    private var waiter: CheckedContinuation<String, Error>?
    private var timeout: DispatchWorkItem?

    /// `onFailure` runs once if the recording fails before it ends, so the composer says so while the person talks.
    init(request: URLRequest, onFailure: @escaping @Sendable (Failure) -> Void) {
        self.onFailure = onFailure
        task = Self.session.webSocketTask(with: request)
        queue.async { [self] in
            task.resume()
            receive()
        }
    }

    func append(_ pcm: Data) {
        queue.async { [self] in
            guard result == nil, !stopped else { return }
            outbox.append(.data(pcm))
            send()
        }
    }

    func finish() async throws -> String {
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                queue.async { [self] in
                    if let result { return continuation.resume(with: result) }
                    guard waiter == nil else { return continuation.resume(throwing: Failure.network) }
                    waiter = continuation
                    stopped = true
                    outbox.append(.string(#"{"type":"stop"}"#))
                    send()
                    let timeout = DispatchWorkItem { [weak self] in self?.resolve(.failure(Failure.network)) }
                    self.timeout = timeout
                    queue.asyncAfter(deadline: .now() + Self.answerSeconds, execute: timeout)
                }
            }
        } onCancel: { cancel() }
    }

    func cancel() {
        queue.async { [self] in resolve(.failure(CancellationError())) }
    }

    private func send() {
        guard !sending, result == nil, !outbox.isEmpty else { return }
        sending = true
        task.send(outbox.removeFirst()) { [weak self] error in
            guard let self else { return }
            queue.async {
                self.sending = false
                if error != nil {
                    // A failed send means the socket is closing. The server may have written its answer first,
                    // so give receive() a moment to read it before calling this a network failure.
                    self.queue.asyncAfter(deadline: .now() + 2) { self.broke() }
                    return
                }
                self.send()
            }
        }
    }

    private func receive() {
        task.receive { [weak self] message in
            guard let self else { return }
            queue.async {
                guard self.result == nil else { return }
                switch message {
                case .success(.string(let text)): self.handle(text)
                case .success: self.receive()
                case .failure: self.broke()
                }
            }
        }
    }

    private func handle(_ text: String) {
        switch Dictation.answer(from: text) {
        case .transcript(let words):
            resolve(.success(words))
        case .refused(let code, let message):
            let failure = Failure.refused(Dictation.refusalMessage(code: code, message: message))
            if waiter == nil { onFailure(failure) }
            resolve(.failure(failure))
        case nil:
            resolve(.failure(Failure.network))
        }
    }

    private func broke() {
        guard result == nil else { return }
        if let status = (task.response as? HTTPURLResponse)?.statusCode, let message = Dictation.handshakeRefusal(status: status) {
            let failure = Failure.refused(message)
            if waiter == nil { onFailure(failure) }
            return resolve(.failure(failure))
        }
        if waiter == nil { onFailure(.network) }
        resolve(.failure(Failure.network))
    }

    private func resolve(_ result: Result<String, Error>) {
        guard self.result == nil else { return }
        self.result = result
        outbox = []
        timeout?.cancel()
        timeout = nil
        task.cancel(with: .normalClosure, reason: nil)
        waiter?.resume(with: result)
        waiter = nil
    }
}
