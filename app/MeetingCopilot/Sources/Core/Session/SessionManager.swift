import Foundation
import AppKit
import SwiftUI

// Buffered, bounded file logging (stdout is invisible when launched from Finder).
private final class AppFileLogger: @unchecked Sendable {
    static let shared = AppFileLogger()
    private let queue = DispatchQueue(label: "meeting-copilot.app-log", qos: .utility)
    private let path = NSString("~/.meeting-copilot/app.log").expandingTildeInPath
    private let maxBytes: UInt64 = 5 * 1024 * 1024

    func write(_ message: String) {
        let line = "[\(ISO8601DateFormatter().string(from: Date()))] \(message.replacingOccurrences(of: "\n", with: " "))\n"
        queue.async { [self] in
            let manager = FileManager.default
            try? manager.createDirectory(
                atPath: (path as NSString).deletingLastPathComponent,
                withIntermediateDirectories: true
            )
            if let size = (try? manager.attributesOfItem(atPath: path)[.size]) as? UInt64,
               size + UInt64(line.utf8.count) >= maxBytes {
                try? manager.removeItem(atPath: "\(path).2")
                try? manager.moveItem(atPath: "\(path).1", toPath: "\(path).2")
                try? manager.moveItem(atPath: path, toPath: "\(path).1")
            }
            let data = line.data(using: .utf8) ?? Data()
            if let handle = FileHandle(forWritingAtPath: path) {
                _ = try? handle.seekToEnd()
                try? handle.write(contentsOf: data)
                try? handle.close()
            } else {
                manager.createFile(atPath: path, contents: data)
            }
        }
    }
}

func appLog(_ msg: String) {
    AppFileLogger.shared.write(msg)
}

// MARK: - Session Manager

/// What became of a request to end the meeting.
enum StopOutcome {
    case accepted     // session.stop reached the server (or is already on its way)
    case notLive      // the app has no live meeting to stop
    case unreachable  // the server couldn't be reached: still recording, retrying
}

/// Central manager for the meeting session lifecycle.
/// Coordinates audio capture, WebSocket communication, and action management.
@Observable
@MainActor
final class SessionManager {
    // MARK: - Published State

    var currentSession: Session?
    var state: SessionState = .idle
    var transcriptSegments: [TranscriptSegment] = []
    var actions: [ActionSuggestion] = []
    var isRecording: Bool = false
    var degradedReasons: [String] = []
    var totalWordCount: Int = 0
    var sessionElapsedTime: TimeInterval = 0
    var selectedProjectNames: [String] = []
    var selectedContextPaths: [String] = []
    var serverReady: Bool = false
    var serverStartFailed: Bool = false
    var errorMessage: String? = nil
    var meetingTitle: String = ""
    var meetingAgenda: String = ""
    var meetingAttendees: String = ""
    /// The meeting pulse's latest read of THIS session (menu bar mirror).
    var latestPulse: MeetingPulse? = nil
    /// The menu bar's Ask: its last question, and the meeting chat's answer
    /// (nil until the answer starts). The thread itself is the dashboard's.
    var menubarChat = MenubarChat()
    var menubarQuestion: String? { menubarChat.question }
    var menubarAnswer: ChatReply? { menubarChat.answer }
    /// The capture watchdog's latest warning (a track gone silent), shown in
    /// the menu bar's live card until the session ends.
    var captureWarning: String? = nil
    /// Your side is not being heard right now, by either watchdog: the app's
    /// own (AudioCaptureManager) or the server's, on the frames it actually
    /// receives. Drives the menu bar's NO MIC label and the notification;
    /// clears when both say the mic is back.
    var micDead: Bool { micDeadByApp || micDeadByServer }
    private(set) var micDeadByApp = false
    private(set) var micDeadByServer = false

    private func setMicDead(app: Bool? = nil, server: Bool? = nil, message: String? = nil) {
        let was = micDead
        if let app { micDeadByApp = app }
        if let server { micDeadByServer = server }
        if micDead && !was {
            let body = message ?? "Your microphone is not reaching Meeting Copilot, so your side of the meeting is not being heard. Meeting Copilot keeps retrying; switching the input in System Settings → Sound also restarts it."
            appLog("[Session] Mic dead (app=\(micDeadByApp), server=\(micDeadByServer))")
            captureWarning = body
            surfaceError(body)
            NotificationManager.shared.postMicDeadNotification(body: body)
        } else if !micDead && was {
            appLog("[Session] Mic recovered")
            captureWarning = nil
            NotificationManager.shared.clearMicDeadNotification()
        }
    }

    /// The live meeting is paused (server/src/session/pause.ts): capture keeps
    /// running so Resume is instant, but nothing is sent. The server's
    /// `session.paused` is the truth; a press here sets it at once so no
    /// frame goes out while the message is on its way.
    private(set) var isPaused = false
    /// When the current pause began (nil while running).
    private(set) var pausedAt: Date? = nil
    /// Paused time before the current pause, in seconds; the timer leaves it out.
    private var pausedSecondsBefore: TimeInterval = 0
    private var pauseAlerts = PauseAlerts()

    /// Seconds paused so far, the current pause included.
    var pausedSeconds: TimeInterval {
        pausedSecondsBefore + (pausedAt.map { Date().timeIntervalSince($0) } ?? 0)
    }

    // MARK: - Dependencies

    let audioCaptureManager = AudioCaptureManager()
    /// The idle "Test audio" check (its own capture; Start cancels it).
    let audioCheck = AudioCheck()
    let webSocketClient = WebSocketClient()
    let processSupervisor = ProcessSupervisor()

    // MARK: - Private

    private var sessionTimerTask: Task<Void, Never>?
    // Live audio frames: capture threads yield into the stream, one task sends
    // them in order (a Task per frame could reorder them).
    private var frameContinuation: AsyncStream<Data>.Continuation?
    private var frameSendTask: Task<Void, Never>?
    private var graceTimer: Timer?
    private var stopInFlight = false
    private var pendingStopRetry: Task<Void, Never>?
    private let maxTranscriptSegments = 50
    // Backstop for the ending state. The server holds the wrap-up (summary +
    // self-review) up to its 240 s worker grace plus the final agenda pass, and
    // broadcasts `archived` when done; this only covers that broadcast never coming.
    private let endingGracePeriod: TimeInterval = 330.0

    // MARK: - Computed Properties

    var suggestedActions: [ActionSuggestion] {
        actions.filter { $0.state == .suggested && $0.attention?.level != "ambient" && $0.pendingApproval != true }
    }

    var runningActions: [ActionSuggestion] {
        actions.filter { $0.state.isActive }
    }

    var isConnected: Bool {
        // Check synchronously via a cached value; actual status is updated via callbacks
        _isConnectedCache
    }
    private var _isConnectedCache: Bool = false

    // MARK: - Session Lifecycle

    func waitForServer() {
        guard !serverReady else { return }
        Task {
            for _ in 0..<30 { // up to 30 seconds
                let url = ServerConfig.url("/health")
                if let (_, response) = try? await URLSession.shared.data(from: url),
                   (response as? HTTPURLResponse)?.statusCode == 200 {
                    serverReady = true
                    await runPreflightCheck()
                    return
                }
                try? await Task.sleep(nanoseconds: 1_000_000_000)
            }
            self.serverStartFailed = true
            self.surfaceError("Server did not become ready after 30s. Check that Node.js is installed.")
        }
    }

    func retryServerConnection() {
        serverStartFailed = false
        serverReady = false
        waitForServer()
    }

    private func runPreflightCheck() async {
        let url = ServerConfig.url("/preflight")
        do {
            let (data, _) = try await URLSession.shared.data(from: url)
            if let json = try JSONSerialization.jsonObject(with: data) as? [String: Any],
               let checks = json["checks"] as? [[String: Any]] {
                var failures = checks.filter { ($0["ok"] as? Bool) == false }
                // A Parakeet sidecar that is still starting (on a first run,
                // still downloading) is not a failure: the menu bar's setup
                // card says what it is doing (ProcessSupervisor.transcriptionSetup).
                if processSupervisor.parakeetRunning {
                    failures.removeAll { ($0["name"] as? String) == "transcription" }
                }
                if !failures.isEmpty {
                    let details = failures.compactMap { $0["detail"] as? String }.joined(separator: ". ")
                    surfaceError("Preflight: \(details)")
                }
            }
        } catch {
            appLog("[Preflight] Failed: \(error)")
        }
    }

    /// Start a session initiated from the embedded web UI.
    /// The web form collects title/agenda/context AND the per-session consent
    /// affirmation (architecture invariant #3) — native enforces it here so a
    /// stale/modified page can't start capture without it. `consent == nil`
    /// (older dashboard without the checkbox) is allowed with a log during
    /// the transition; tighten to refuse once no pre-checkbox pages remain.
    func startSessionFromWeb(title: String, agenda: String, attendees: String, projectNames: [String], contextPaths: [String], consent: Bool?) {
        guard serverReady else {
            surfaceError("Server not ready yet.")
            return
        }
        guard state == .idle || state == .archived else {
            appLog("[Session] startSessionFromWeb ignored — state=\(state.rawValue)")
            // Never a silent no-op: on 2026-10-07 a stuck start ignored every
            // click with nothing on screen. A stuck start now ends itself
            // (`meetingStartTimeoutSec`, `micOpTimeoutSec`) and says so.
            if state == .priming {
                surfaceError("Still starting audio. If the session hasn't started in about 30 seconds, quit and relaunch Meeting Copilot.")
            }
            return
        }
        if consent == false {
            surfaceError("Confirm recording consent to start the session.")
            return
        }
        if consent == nil {
            appLog("[Session] startSessionFromWeb without consent field (pre-checkbox dashboard) — allowing")
        }
        meetingTitle = title
        meetingAgenda = agenda
        meetingAttendees = attendees
        selectedProjectNames = projectNames
        selectedContextPaths = contextPaths
        Task { await startSession() }
    }

    /// Stop a session initiated from the embedded web UI. The page waits for the
    /// outcome, so it only claims "Ending…" once the stop really went out.
    func stopSessionFromWeb() async -> StopOutcome {
        await requestStop(source: "dashboard")
    }

    private func startSession() async {
        appLog("[Session] startSession() called, state=\(state.rawValue)")
        guard handleStateTransition(to: .priming) else {
            appLog("[Session] Failed to transition to priming")
            return
        }

        // Create new session — use user-provided title if non-empty, otherwise auto-generate
        let title = meetingTitle.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            ? "Meeting \(DateFormatter.sessionFormatter.string(from: Date()))"
            : meetingTitle.trimmingCharacters(in: .whitespacesAndNewlines)
        let session = Session(title: title)
        currentSession = session
        // A running audio check holds both devices: let go before the session opens them.
        if audioCheck.isRunning { await audioCheck.cancel() }
        audioCheck.dismissResult()

        // Set up WebSocket callbacks
        await webSocketClient.setCallbacks(
            onMessage: { [weak self] message in
                Task { @MainActor in
                    self?.handleServerMessage(message)
                }
            },
            onConnect: { [weak self] in
                Task { @MainActor in
                    appLog("[Session] WebSocket onConnect fired")
                    self?._isConnectedCache = true
                    self?.recoverFromDegraded()
                }
            },
            onDisconnect: { [weak self] in
                Task { @MainActor in
                    appLog("[Session] WebSocket onDisconnect fired, state=\(self?.state.rawValue ?? "nil")")
                    self?._isConnectedCache = false
                    if self?.state == .live || self?.state == .priming {
                        self?.handleDegraded(reason: "Server connection lost")
                        self?.surfaceError("Lost connection to server. Audio is being buffered locally.")
                    }
                }
            }
        )

        // Connect to server
        appLog("[Session] Connecting WebSocket...")
        await webSocketClient.connect()

        // Wait briefly for the connection handshake (server sends session.state on connect)
        try? await Task.sleep(nanoseconds: 500_000_000) // 500ms

        let connected = await webSocketClient.getIsConnected()
        appLog("[Session] WebSocket connected=\(connected)")

        // Start audio capture
        appLog("[Session] Starting audio capture...")
        let frameContinuation = startFrameSender()
        audioCaptureManager.onMicDead = { [weak self] message in
            Task { @MainActor in self?.setMicDead(app: true, message: message) }
        }
        audioCaptureManager.onMeetingRecovered = { [weak self] in
            Task { @MainActor in
                // A dead mic's warning is not ours to clear.
                guard let self, !self.micDead else { return }
                self.captureWarning = nil
            }
        }
        audioCaptureManager.onMicRecovered = { [weak self] in
            Task { @MainActor in self?.setMicDead(app: false) }
        }
        audioCaptureManager.onMeetingPeakSecond = { [weak self] peak in
            Task { @MainActor in self?.notePausedMeetingPeak(peak) }
        }
        do {
            try await audioCaptureManager.startCapture(
                onChunk: { [weak self] wavData, source, meta in
                    Task { [weak self] in
                        guard let self = self else { return }
                        let isConnected = await self.webSocketClient.getIsConnected()
                        let (sessionState, paused) = await MainActor.run { (self.state, self.isPaused) }
                        // Paused: dropped, not buffered. Nothing leaves the Mac.
                        if paused { return }
                        let base64 = wavData.base64EncodedString()
                        let sourceStr = source == .mic ? "mic" : "meeting"
                        if isConnected && sessionState == .live {
                            do {
                                try await self.webSocketClient.send(.audioChunk(
                                    data: base64,
                                    source: sourceStr,
                                    chunkId: meta.chunkId,
                                    audioDurationSec: meta.audioDurationSec,
                                    captureStartedAt: meta.captureStartedAt,
                                    captureEndedAt: meta.captureEndedAt,
                                    sequence: meta.sequence,
                                    isContinuation: meta.isContinuation
                                ))
                            } catch {
                                await MainActor.run {
                                    self.handleDegraded(reason: "Server connection lost")
                                    self.surfaceError("Lost connection to server. Audio is being buffered locally.")
                                }
                            }
                        } else if sessionState == .priming || sessionState == .degraded {
                            // Buffer during degraded mode for replay on reconnect
                            await MainActor.run {
                                self.audioCaptureManager.bufferDegradedChunk(wavData, source: source, meta: meta)
                            }
                        }
                    }
                },
                onFrame: { frame in
                    frameContinuation.yield(frame)
                },
                onDeviceError: { [weak self] in
                    Task { @MainActor in
                        self?.handleDegraded(reason: "Audio device lost")
                    }
                },
                onCaptureWarning: { [weak self] message in
                    // Surface, don't degrade: one dead track still leaves the
                    // other one transcribing, so the meeting should keep
                    // running. The user just needs to know a track is silent
                    // while they can still do something about it.
                    Task { @MainActor in
                        appLog("[Session] Capture warning: \(message)")
                        self?.captureWarning = message
                        self?.surfaceError(message)
                    }
                }
            )
        } catch {
            appLog("[Session] Audio capture FAILED: \(error)")
            let description = error.localizedDescription
            // -3801 = user declined TCC for screen/audio capture
            let isTCCDecline = description.contains("TCC") || description.contains("declined") || (error as NSError).code == -3801
            if isTCCDecline {
                surfaceError("Screen Recording permission is required to capture meeting audio. Open System Settings → Privacy & Security → Screen Recording, enable Meeting Copilot, then quit and relaunch the app.")
            } else {
                surfaceError("Audio capture failed: \(description)")
            }
            // Roll back to idle so the user can retry (e.g., after granting permission)
            // instead of getting stuck in .error until relaunch.
            _ = handleStateTransition(to: .error)
            _ = handleStateTransition(to: .idle)
            currentSession = nil
            return
        }
        appLog("[Session] Audio capture started OK")

        // Re-check connection (may have dropped during audio setup)
        let stillConnected = await webSocketClient.getIsConnected()
        appLog("[Session] Pre-send check: initial connected=\(connected), still connected=\(stillConnected), state=\(state.rawValue)")

        if stillConnected {
            // Notify server; transition to live only after the server acknowledges it.
            let agendaToSend = meetingAgenda.trimmingCharacters(in: .whitespacesAndNewlines)
            let attendeesToSend = meetingAttendees.trimmingCharacters(in: .whitespacesAndNewlines)
            do {
                try await webSocketClient.send(.sessionStart(
                    title: currentSession?.title,
                    projectNames: selectedProjectNames.isEmpty ? nil : selectedProjectNames,
                    agenda: agendaToSend.isEmpty ? nil : agendaToSend,
                    attendees: attendeesToSend.isEmpty ? nil : attendeesToSend,
                    contextPaths: selectedContextPaths.isEmpty ? nil : selectedContextPaths
                ))
                appLog("[Session] session.start sent OK")
            } catch {
                appLog("[Session] session.start send FAILED: \(error)")
                _ = handleStateTransition(to: .degraded)
                if !degradedReasons.contains("Server session start failed") {
                    degradedReasons.append("Server session start failed")
                }
                surfaceError("Failed to start session on the server. Audio is being buffered locally.")
            }
        } else {
            appLog("[Session] Server not reachable — entering degraded")
            _ = handleStateTransition(to: .degraded)
            if !degradedReasons.contains("Server connection failed") {
                degradedReasons.append("Server connection failed")
            }
        }

        isRecording = true
        currentSession?.startedAt = Date()

        // Start session timer as a Task (Timer.scheduledTimer can miss RunLoop in async contexts)
        sessionTimerTask = Task { @MainActor [weak self] in
            while !Task.isCancelled {
                try? await Task.sleep(nanoseconds: 1_000_000_000) // 1s
                guard let self = self, let startedAt = self.currentSession?.startedAt else { break }
                self.sessionElapsedTime = max(0, Date().timeIntervalSince(startedAt) - self.pausedSeconds)
                if let alert = self.pauseAlerts.tick(now: Date()) { self.raisePauseAlert(alert) }
            }
        }
    }

    /// Fire-and-forget stop for the menu bar, the hotkey and quit.
    func stopSession() {
        Task { _ = await requestStop(source: "app") }
    }

    /// End the meeting. The stop only counts once `session.stop` is on the wire:
    /// if the server can't be reached the meeting stays live (still recording,
    /// and honest about it) and the stop retries until the link is back.
    func requestStop(source: String) async -> StopOutcome {
        appLog("[Session] stop requested (\(source)): state=\(state.rawValue) connected=\(_isConnectedCache) inFlight=\(stopInFlight)")
        if state == .ending { return .accepted }
        guard state == .live || state == .degraded else {
            appLog("[Session] stop ignored: no live meeting in the app (state=\(state.rawValue))")
            return .notLive
        }
        if stopInFlight { return .accepted }
        stopInFlight = true
        defer { stopInFlight = false }

        // Nothing is drained or flipped until the server is reachable, so a
        // failed attempt loses no audio and leaves the meeting as it was.
        guard await webSocketClient.getIsConnected() else {
            return failStop(source: source, reason: "not connected to the server")
        }

        // CRITICAL ORDERING: state must stay .live until the VAD flush
        // chunks finish sending. The onChunk Task only forwards when
        // state == .live; transitioning to .ending first would drop the
        // trailing utterance. Order is:
        //   1. Collect flushed chunks (syncs on VAD emitter queues)
        //   2. Serially await webSocketClient.send for each
        //   3. Send audio.flush — tells server to await transcription.flushPending
        //   4. Send session.stop — only now is the stop real
        //   5. Flip state to .ending and stop capture
        //   6. Wait for the server's archived broadcast → finalize
        let flushedChunks = audioCaptureManager.flushPendingAudio()
        for (wav, chunkSource, meta) in flushedChunks {
            let base64 = wav.base64EncodedString()
            let sourceStr = chunkSource == .mic ? "mic" : "meeting"
            do {
                try await webSocketClient.send(.audioChunk(
                    data: base64,
                    source: sourceStr,
                    chunkId: meta.chunkId,
                    audioDurationSec: meta.audioDurationSec,
                    captureStartedAt: meta.captureStartedAt,
                    captureEndedAt: meta.captureEndedAt,
                    sequence: meta.sequence,
                    isContinuation: meta.isContinuation
                ))
            } catch {
                appLog("[Session] Flush-chunk send failed: \(error) — continuing to stop")
            }
        }

        do {
            try await webSocketClient.send(.audioFlush)
            try await webSocketClient.send(.sessionStop)
        } catch {
            return failStop(source: source, reason: "send failed: \(error)")
        }

        // The server has it (it is idempotent, so a retry that races this is
        // harmless). Capture stops now, not when the wrap-up ends: the summary
        // and self-review take minutes and nothing may record meanwhile.
        pendingStopRetry?.cancel()
        pendingStopRetry = nil
        isRecording = false
        sessionTimerTask?.cancel()
        sessionTimerTask = nil
        _ = handleStateTransition(to: .ending)
        stopFrameSender()
        await audioCaptureManager.stopCapture()
        appLog("[Session] stop delivered; capture stopped, waiting for the server to archive")

        // Backstop only: the server's `archived` broadcast is what finalizes.
        graceTimer?.invalidate()
        graceTimer = Timer.scheduledTimer(withTimeInterval: endingGracePeriod, repeats: false) { [weak self] _ in
            Task { @MainActor in
                appLog("[Session] ending backstop fired — finalizing without the server's archived")
                self?.finalizeSession()
            }
        }
        return .accepted
    }

    private func failStop(source: String, reason: String) -> StopOutcome {
        appLog("[Session] stop NOT delivered (\(source)): \(reason) — still recording")
        if !source.hasPrefix("retry") {
            surfaceError("Couldn't reach the server to end the meeting. Still recording — it will end by itself as soon as the connection is back.")
        }
        scheduleStopRetry()
        return .unreachable
    }

    /// Keeps trying to deliver a stop that couldn't go out, every 3 s for a
    /// minute, then says so. A manual Stop press goes through the same path.
    private func scheduleStopRetry() {
        guard pendingStopRetry == nil else { return }
        pendingStopRetry = Task { @MainActor [weak self] in
            var delivered = false
            for attempt in 1...20 {
                try? await Task.sleep(nanoseconds: 3_000_000_000)
                guard let self, !Task.isCancelled else { return }
                guard self.state == .live || self.state == .degraded else { delivered = true; break }
                if await self.requestStop(source: "retry \(attempt)") == .accepted { delivered = true; break }
            }
            guard let self, !Task.isCancelled else { return }
            self.pendingStopRetry = nil
            if !delivered {
                appLog("[Session] stop retries exhausted — still live")
                self.surfaceError("Still can't reach the server, so the meeting is still recording. Press Stop again once it's back.")
            }
        }
    }

    /// Starts the ordered sender for live audio frames and returns the
    /// continuation the capture threads yield into. Frames go out only while
    /// live and connected; dropped ones are covered by the server's fallback.
    private func startFrameSender() -> AsyncStream<Data>.Continuation {
        stopFrameSender()
        var continuation: AsyncStream<Data>.Continuation!
        let frames = AsyncStream<Data>(bufferingPolicy: .bufferingNewest(50)) { continuation = $0 }
        frameContinuation = continuation
        let client = webSocketClient
        frameSendTask = Task { [weak self] in
            for await frame in frames {
                guard let self else { return }
                guard self.state == .live, !self.isPaused else { continue }
                try? await client.sendBinary(frame)
            }
        }
        return continuation
    }

    private func stopFrameSender() {
        frameContinuation?.finish()
        frameContinuation = nil
        frameSendTask?.cancel()
        frameSendTask = nil
    }

    private func finalizeSession() {
        guard state == .ending else { return }
        graceTimer?.invalidate()
        graceTimer = nil
        stopFrameSender()
        Task {
            await audioCaptureManager.stopCapture()
            await webSocketClient.disconnect()
        }

        currentSession?.endedAt = Date()
        _ = handleStateTransition(to: .archived)

        // Reset for next session
        resetSessionState()
    }

    private func resetSessionState() {
        pendingStopRetry?.cancel()
        pendingStopRetry = nil
        transcriptSegments = []
        actions = []
        totalWordCount = 0
        sessionElapsedTime = 0
        degradedReasons = []
        selectedProjectNames = []
        selectedContextPaths = []
        meetingTitle = ""
        meetingAgenda = ""
        meetingAttendees = ""
        latestPulse = nil
        menubarChat = MenubarChat()
        setMicDead(app: false, server: false)
        captureWarning = nil
        applyPause(PauseUpdate(paused: false, pausedAt: nil, pausedMs: 0))
        currentSession = nil
        _ = handleStateTransition(to: .idle)
    }

    // MARK: - Pause

    /// Pause or resume the live meeting. Pausing stops sending at once; the
    /// server's `session.paused` then confirms it to every client.
    func togglePause() {
        guard state == .live || state == .degraded else { return }
        let resuming = isPaused
        if !resuming {
            applyPause(PauseUpdate(paused: true, pausedAt: Date(), pausedMs: pausedSecondsBefore * 1000))
        }
        Task {
            do {
                try await webSocketClient.send(resuming ? .sessionResume : .sessionPause)
            } catch {
                appLog("[Session] \(resuming ? "resume" : "pause") send failed: \(error)")
                await MainActor.run {
                    self.surfaceError(resuming
                        ? "Couldn't reach the server to resume. Still paused: nothing is being recorded."
                        : "Couldn't reach the server to pause. Nothing is being sent from this Mac meanwhile.")
                }
            }
        }
    }

    /// The server's `session.paused`, or a press here (internal for the render test).
    func applyPause(_ update: PauseUpdate) {
        let was = isPaused
        isPaused = update.paused
        pausedAt = update.paused ? (update.pausedAt ?? pausedAt ?? Date()) : nil
        // pausedMs counts the open pause too; keep only what came before it.
        let openSeconds = pausedAt.map { Date().timeIntervalSince($0) } ?? 0
        pausedSecondsBefore = max(0, update.pausedMs / 1000 - openSeconds)
        if isPaused && !was {
            appLog("[Session] Paused")
            pauseAlerts.paused(at: pausedAt ?? Date())
        } else if !isPaused && was {
            appLog("[Session] Resumed")
            pauseAlerts.resumed()
            NotificationManager.shared.clearPauseNotification()
        }
    }

    /// One second's meeting-track peak (AudioCaptureManager), heard while paused.
    private func notePausedMeetingPeak(_ peak: Float) {
        guard isPaused, let alert = pauseAlerts.meetingPeak(peak, at: Date()) else { return }
        raisePauseAlert(alert)
    }

    private func raisePauseAlert(_ alert: PauseAlerts.Alert) {
        switch alert {
        case .meetingSound:
            appLog("[Session] Paused, but the meeting track has sound")
            NotificationManager.shared.postPauseNotification(
                title: "Paused, and the meeting has sound",
                body: "Meeting Copilot is paused, so none of this is being transcribed. If the meeting is back on, resume.")
        case .reminder(let minutes):
            appLog("[Session] Still paused after \(minutes) min")
            NotificationManager.shared.postPauseNotification(
                title: "Still paused (\(minutes) min)",
                body: "Nothing is being recorded. Resume when the meeting is back on, or stop the session.")
        }
    }

    // MARK: - Error Surfacing

    /// External observer for error messages (e.g., the web dashboard bridges these
    /// into a JS toast so the user sees them without a native error panel).
    var onError: ((String) -> Void)?

    /// A meeting went live (true) or stopped being live (false). The app
    /// holds the coach's global hotkeys only in between.
    var onMeetingLiveChanged: ((Bool) -> Void)?
    /// Fires when a meeting is over (its session left priming…ending): the
    /// updater runs anything it held back for the meeting.
    var onMeetingEnded: (() -> Void)?

    /// Evaluates JavaScript inside the dashboard WKWebView (wired by
    /// WebDashboardView). Nil until the web panel has been created.
    var runDashboardJS: ((String) -> Void)?

    /// Menubar / hotkey "Start Session": the web start form owns title, agenda,
    /// projects, and context — there is no native start form — so front-of-app
    /// callers focus it instead of starting with an empty payload. Safe no-op
    /// while a session is live (the idle overlay, and #startTitle with it, is
    /// not in the DOM) or before the page loads.
    func focusWebStartForm() {
        runDashboardCommand("start")
    }

    /// Menu bar → dashboard: `start`, `invite <uid>`, `session <id>`,
    /// `history`, `settings`. The page's `window.__copilotMenubar` owns the
    /// details — it waits for the start form, and leaves a past-session view
    /// first when the command needs the live dashboard.
    func runDashboardCommand(_ command: String, _ argument: String? = nil) {
        let args: [Any] = [command, argument ?? NSNull()]
        guard let data = try? JSONSerialization.data(withJSONObject: args),
              let json = String(data: data, encoding: .utf8) else { return }
        // json is `["cmd", "arg"]` — strip the brackets to pass two arguments.
        let js = "window.__copilotMenubar && window.__copilotMenubar(\(json.dropFirst().dropLast()));"
        runDashboardJS?(js)
    }

    /// The menu bar's Ask box: a question for the meeting chat, answered with
    /// the whole meeting as context (the typed question is the approval). The
    /// answer comes back as chat.message, shows in the popover, and the
    /// dashboard's Chat drawer keeps the thread. Returns false when the socket
    /// is down.
    func askCopilot(_ question: String) async -> Bool {
        let prompt = question.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !prompt.isEmpty, state == .live || state == .degraded else { return false }
        do {
            try await webSocketClient.send(.chatSend(text: prompt))
            menubarChat.asked(prompt)
            return true
        } catch {
            appLog("[Session] Ask send failed: \(error)")
            return false
        }
    }

    /// ⌃⌥1/2/3: one of the coach's questions, sent straight to the server so
    /// it works with the dashboard hidden. The server echoes ask.state to
    /// every client, so the dashboard's button shows the same progress.
    /// Returns false when no meeting is live or the socket is down.
    func askCoach(_ ask: CoachHotkeys.Ask) async -> Bool {
        guard state == .live || state == .degraded else { return false }
        let message: ClientMessage
        switch ask {
        case .checkIn: message = .pulseRequest(kind: "checkin")
        case .missed: message = .pulseRequest(kind: "missed")
        case .suggest: message = .coachAsk(focus: nil)
        }
        do {
            try await webSocketClient.send(message)
            return true
        } catch {
            appLog("[Hotkey] \(ask.chord) send failed: \(error)")
            return false
        }
    }

    func surfaceError(_ message: String) {
        errorMessage = message
        onError?(message)
        // Auto-dismiss after 8 seconds
        Task {
            try? await Task.sleep(nanoseconds: 8_000_000_000)
            if errorMessage == message {
                errorMessage = nil
            }
        }
    }

    func dismissError() {
        errorMessage = nil
    }

    // MARK: - State Transitions

    @discardableResult
    func handleStateTransition(to newState: SessionState) -> Bool {
        guard state.canTransition(to: newState) else {
            print("[SessionManager] Invalid transition: \(state.rawValue) -> \(newState.rawValue)")
            return false
        }
        print("[SessionManager] State: \(state.rawValue) -> \(newState.rawValue)")
        let wasLive = state == .live || state == .degraded
        let wasMeeting = state.isMeeting
        state = newState
        currentSession?.state = newState
        let isLive = newState == .live || newState == .degraded
        if wasLive != isLive { onMeetingLiveChanged?(isLive) }
        if wasMeeting && !newState.isMeeting { onMeetingEnded?() }
        return true
    }

    // MARK: - Degraded Mode

    private func handleDegraded(reason: String) {
        if state == .live || state == .priming {
            _ = handleStateTransition(to: .degraded)
        }
        if !degradedReasons.contains(reason) {
            degradedReasons.append(reason)
        }
    }

    func recoverFromDegraded() {
        if state == .degraded && _isConnectedCache {
            Task {
                let agendaToSend = meetingAgenda.trimmingCharacters(in: .whitespacesAndNewlines)
                let attendeesToSend = meetingAttendees.trimmingCharacters(in: .whitespacesAndNewlines)
                do {
                    try await webSocketClient.send(.sessionStart(
                        title: currentSession?.title,
                        projectNames: selectedProjectNames.isEmpty ? nil : selectedProjectNames,
                        agenda: agendaToSend.isEmpty ? nil : agendaToSend,
                        attendees: attendeesToSend.isEmpty ? nil : attendeesToSend,
                        contextPaths: selectedContextPaths.isEmpty ? nil : selectedContextPaths
                    ))
                    appLog("[Session] Recovery session.start sent OK")
                } catch {
                    appLog("[Session] Recovery session.start FAILED: \(error)")
                    await MainActor.run {
                        self.surfaceError("Reconnected to the server, but failed to resume the session.")
                    }
                }
            }
        }
    }

    // MARK: - Action Management

    func approveAction(id: String) {
        guard let index = actions.firstIndex(where: { $0.id == id }) else { return }
        actions[index].state = .approved
        actions[index].approvedAt = Date()
        Task {
            try? await webSocketClient.send(.actionApprove(actionId: id))
        }
    }

    func saveForLater(id: String) {
        // Wait for the server to confirm the move before hiding the card.
        Task {
            try? await webSocketClient.send(.actionLater(actionId: id))
        }
    }

    func dismissAction(id: String) {
        guard let index = actions.firstIndex(where: { $0.id == id }) else { return }
        actions[index].state = .cancelled
        Task {
            try? await webSocketClient.send(.actionDismiss(actionId: id))
        }
    }

    // MARK: - Server Message Handling

    private func handleServerMessage(_ message: ServerMessage) {
        switch message {
        case .transcriptUpdate(let segment):
            // The server's transcript stitcher emits the same stable id
            // repeatedly as an open sentence grows in place, then once more
            // when it closes. Replace the existing row instead of appending a
            // duplicate fragment, adjusting the running word count by the delta.
            if let idx = transcriptSegments.firstIndex(where: { $0.id == segment.id }) {
                totalWordCount += segment.wordCount - transcriptSegments[idx].wordCount
                transcriptSegments[idx] = segment
            } else {
                transcriptSegments.append(segment)
                totalWordCount += segment.wordCount

                // Keep last N segments
                if transcriptSegments.count > maxTranscriptSegments {
                    transcriptSegments.removeFirst(transcriptSegments.count - maxTranscriptSegments)
                }
            }

        case .actionSuggested(let action):
            // The same id arrives for each streamed delta. Only an actionable,
            // settled urgent card should interrupt another app.
            let index = actions.firstIndex { $0.id == action.id }
            let alreadyFinal = index.map { actions[$0].streaming != true } ?? false
            if let index { actions[index] = action } else { actions.append(action) }
            if action.attention?.level == "ambient" {
                if alreadyFinal { NotificationManager.shared.clearSuggestionNotification(actionId: action.id) }
                break
            }
            guard !alreadyFinal, action.streaming != true, action.pendingApproval != true, action.state == .suggested,
                  action.attention?.level == "urgent" else { break }
            NotificationManager.shared.postSuggestionNotification(
                actionId: action.id,
                actionTitle: action.title,
                actionType: action.type.rawValue
            )

        case .actionStatus(let actionId, let newState, let result):
            if let index = actions.firstIndex(where: { $0.id == actionId }) {
                if newState == .expired {
                    // Suggestion is gone — a stale banner's Approve would no-op.
                    NotificationManager.shared.clearSuggestionNotification(actionId: actionId)
                    withAnimation(.easeOut(duration: 0.3)) {
                        _ = actions.remove(at: index)
                    }
                    return
                }
                if newState != .suggested {
                    // Actioned (approved/dismissed/running/…) — retire the banner.
                    NotificationManager.shared.clearSuggestionNotification(actionId: actionId)
                }
                actions[index].state = newState
                if let result = result {
                    actions[index].result = result
                }
                if newState == .running {
                    actions[index].startedAt = Date()
                }
                if newState.isTerminal {
                    actions[index].completedAt = Date()

                    // Ending: the server's archived broadcast finalizes, not the
                    // first action to finish (the self-review may still be running).
                }
            }

        case .sessionState(let newState, _):
            let previousState = state
            // The wrap-up is over (or, on a reconnect, long over): let go.
            if state == .ending {
                if newState == .archived || newState == .idle { finalizeSession() }
                break
            }
            // Ignore server's initial "idle" during startup — it arrives before our
            // session.start message reaches the server and would reset the state machine.
            if state == .priming && newState == .idle {
                break
            }
            if handleStateTransition(to: newState),
               newState == .live,
               previousState == .priming || previousState == .degraded {
                degradedReasons = []
                audioCaptureManager.flushDegradedBuffer()
            }

        case .metrics:
            // Store for debug panel if needed
            break

        case .pulseCloseOut(let body):
            NotificationManager.shared.postCloseOutNotification(body: body)

        case .askState(let ask):
            NotificationManager.shared.postAskNotification(ask)

        case .captureHealth(let mic, _):
            guard state == .live || state == .degraded else { break }
            let dead = mic == "stalled" || mic == "silent"
            if dead && !micDeadByServer {
                appLog("[Session] Server watchdog: mic \(mic)")
                // The server saw it first: restart now rather than wait for
                // the app's own watchdog to agree.
                audioCaptureManager.restartMicrophone()
            }
            setMicDead(server: dead)

        case .captureRestartMic:
            guard state == .live || state == .degraded else { break }
            audioCaptureManager.restartMicrophone()

        case .sessionPaused(let update):
            guard state == .live || state == .degraded || state == .priming else { break }
            applyPause(update)

        case .chatMessage(let reply):
            guard let reply = menubarChat.receive(reply) else { break }
            let question = menubarChat.question ?? "Chat"
            NotificationManager.shared.postAskNotification(reply.state == "done"
                ? AskState(kind: "chat", phase: "done", title: question, body: String(reply.plainContent.prefix(300)), empty: false)
                : AskState(kind: "chat", phase: "failed", title: "The chat didn't answer", body: reply.error ?? "Stopped", empty: false))

        case .pulseUpdate(let pulse):
            // On connect the server replays the last pulse it has, which is
            // the PREVIOUS meeting's until this one's first read lands.
            guard let startedAt = currentSession?.startedAt,
                  pulse.createdAt >= startedAt.addingTimeInterval(-5) else { break }
            latestPulse = pulse
        }
    }
}

// MARK: - WebSocket Client Extension for Callbacks

extension WebSocketClient {
    func setCallbacks(
        onMessage: @escaping (ServerMessage) -> Void,
        onConnect: @escaping () -> Void,
        onDisconnect: @escaping () -> Void
    ) {
        self.onMessage = onMessage
        self.onConnect = onConnect
        self.onDisconnect = onDisconnect
    }
}

// MARK: - Date Formatter

extension DateFormatter {
    static let sessionFormatter: DateFormatter = {
        let formatter = DateFormatter()
        formatter.dateStyle = .medium
        formatter.timeStyle = .short
        formatter.doesRelativeDateFormatting = false
        return formatter
    }()
}
