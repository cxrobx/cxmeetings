import Foundation
import ScreenCaptureKit
import AVFoundation
import CoreMedia
import CoreAudio
import CoreGraphics
import AppKit
import ObjCExceptionBridge

// MARK: - Audio Chunk Metadata

/// Metadata on each audio chunk for measuring end-to-end latency and detecting out-of-order
/// delivery.
/// `isContinuation` marks audio shared with the previous chunk; the server dedups only those, so
/// repeated phrases elsewhere aren't mis-trimmed.
struct AudioChunkMeta: Sendable {
    let chunkId: String = UUID().uuidString
    let audioDurationSec: Double
    let captureStartedAt: Date
    let captureEndedAt: Date
    let sequence: Int
    let isContinuation: Bool
}

// MARK: - Audio Capture Manager

/// Manages both system audio (via ScreenCaptureKit) and microphone audio (via AVAudioEngine).
/// Produces 16kHz mono PCM chunks (4s with 1s overlap post-v2), base64-encoded for WebSocket transport.
@Observable
final class AudioCaptureManager: NSObject {
    // MARK: - Configuration

    static let sampleRate: Int = 16_000
    static let channelCount: Int = 1
    static let bitsPerSample: Int = 16
    // Must stay in lockstep with server/src/audio/chunkConfig.ts constants.
    // Shorter = lower perceived latency (timer fires every
    // chunkDurationSeconds - chunkOverlapSeconds).
    static let chunkDurationSeconds: TimeInterval = 4.0
    static let chunkOverlapSeconds: TimeInterval = 1.0

    // MARK: - Published State

    var isCapturing: Bool = false
    var currentOutputDevice: String = "Unknown"
    var currentInputDevice: String = "Unknown"
    /// The device the mic engine was pinned to (`MicDevicePicker`), or nil
    /// when it follows the system default input.
    private var pinnedMic: MicDevicePicker.InputDevice?
    var audioLevel: Float = 0.0
    /// Per-track peaks for the menu bar's level bars (see `LevelMeter`).
    let levelMeter = LevelMeter()

    // MARK: - Private State

    private var scStream: SCStream?
    private var systemAudioDelegate: SystemAudioDelegate?
    // `SystemAudioTap` is macOS 14.2+ and stored properties cannot carry
    // `@available`, so it is held type-erased and cast inside availability checks.
    private var systemTap: AnyObject?
    private var pendingTapRestart: DispatchWorkItem?
    /// Which backend is feeding the meeting track this session. Drives the
    /// silence-warning wording and whether output-device changes rebuild the tap.
    private(set) var meetingBackend: AppSettings.MeetingAudioSource = .screenCaptureKit
    // Per-second meeting peak log state. Touched only from whichever capture
    // thread is live (SCK sample queue or the tap's IO queue) — one at a time.
    // Ignored by Observation: they change ~90×/s on an audio thread.
    @ObservationIgnored private var meetingPeakWindow: Float = 0.0
    @ObservationIgnored private var meetingPeakLastFlush = Date()
    private var audioEngine: AVAudioEngine?
    private var audioConverter: AVAudioConverter?
    private var routeObserver: AudioRouteObserver?

    private var micPCMBuffer = Data()
    private var meetingPCMBuffer = Data()
    // Wall-clock time of the oldest sample in each buffer, so captureStartedAt / captureEndedAt
    // reflect ACTUAL audio time, not timer-fire time,
    // which would undercount e2e latency.
    private var micBufferAudioStart: Date?
    private var meetingBufferAudioStart: Date?
    private static let bytesPerSecond: Double = Double(sampleRate) * Double(channelCount) * Double(bitsPerSample) / 8.0
    private let bufferLock = NSLock()

    private var chunkTimer: Timer?
    private var onAudioChunk: ((Data, TranscriptSegment.AudioSource, AudioChunkMeta) -> Void)?
    private var onDeviceChangeError: (() -> Void)?

    // Per-source monotonically-increasing sequence numbers for out-of-order
    // detection on the server. Reset in stopCapture().
    private var micSequence: Int = 0
    private var meetingSequence: Int = 0

    // Degraded mode buffering (up to 60s). Cap by summed audio duration
    // rather than by chunk count so variable-length VAD chunks retain the
    // right amount of history.
    private var degradedBuffer: [(Data, TranscriptSegment.AudioSource, AudioChunkMeta)] = []
    private let maxDegradedBufferDuration: TimeInterval = 60.0

    // Phase 3 VAD emitters. Non-nil when AppSettings.useVADEmitter is true
    // at startCapture time AND the Silero model loaded successfully; the
    // fixed-timer path (startChunkTimer / emitChunks) is used otherwise.
    private var micEmitter: VADEmitter?
    private var meetingEmitter: VADEmitter?
    private var vadActive: Bool = false

    // Live streaming: every source also goes out as 100 ms PCM frames, which
    // the server streams to Grok. Nil when the caller passes no onFrame or
    // AppSettings.streamAudioFrames is off; the VAD chunks flow either way.
    private var frameStreamer: AudioFrameStreamer?

    // AirPods (re)connect emits several device-change events at once, so debounce the mic restart.
    // Cancelled by stopCapture().
    private var pendingMicRestart: DispatchWorkItem?
    private static let micRestartDebounce: TimeInterval = 0.35
    private static let micRestartMaxRetries: Int = 3
    private static let micRestartInitialBackoffMs: Int = 200

    // AVAudioEngine stops itself on a configuration change (AirPods HFP, sample rate) and nothing
    // restarts it, so observe AVAudioEngineConfigurationChange. Registered per engine.
    private var engineConfigObserver: NSObjectProtocol?

    // Every AVAudioEngine is built, started, stopped and released on `micQueue`, never the main
    // thread: Core Audio can deadlock and froze the whole app.
    // A stuck call is abandoned after `micOpTimeoutSec` with a fresh queue; the main thread never
    // waits on it.
    @ObservationIgnored private var micQueue = AudioCaptureManager.makeMicQueue()
    /// Bumped by every mic open and by close; a result for an older number is
    /// torn down instead of applied. Main thread only, like `micOpInFlight`.
    @ObservationIgnored private var micOpGeneration = 0
    @ObservationIgnored private var micOpInFlight = false
    @ObservationIgnored private var abandonedMicQueues = 0
    static let micOpTimeoutSec: TimeInterval = 8.0
    /// Set when the pinned mic failed and the system default started; later restarts go straight to
    /// the default, or AirPods renegotiate in a loop.
    /// Cleared by `stopCapture`.
    @ObservationIgnored private var micFallbackForSession = false
    /// How long a meeting-track start may take before it counts as stuck: `AudioDeviceStart` can
    /// never return, leaving the session in priming for good.
    static let meetingStartTimeoutSec: TimeInterval = 10.0
    /// Waits before the 2nd and 3rd attempt at the session's first mic open.
    static let micStartRetryDelaysNs: [UInt64] = [500_000_000, 1_000_000_000]
    /// Each abandoned queue may hold a thread forever, so the count is capped.
    private static let maxAbandonedMicQueues = 4
    /// Tests swap the real engine for a fake (a hung Core Audio call). Runs on
    /// `micQueue`.
    @ObservationIgnored var micEngineFactory: ((MicDevicePicker.Preference) throws -> MicEngineStart)?

    var micEngineForTesting: AVAudioEngine? { audioEngine }

    private static func makeMicQueue() -> DispatchQueue {
        DispatchQueue(label: "com.meetingcopilot.mic-engine", qos: .userInitiated)
    }

    /// Silero VAD model path: bundle, then user. Nil if neither exists or both are too small to be
    /// real (an HF 404 body once got into the model dir).
    private static func resolveVADModelPath() -> String? {
        let candidates = [
            Bundle.main.resourcePath.map { "\($0)/models/ggml-silero-v5.1.2.bin" },
            NSString("~/.meeting-copilot/models/ggml-silero-v5.1.2.bin").expandingTildeInPath
        ].compactMap { $0 }
        for path in candidates {
            guard FileManager.default.fileExists(atPath: path) else { continue }
            if let attrs = try? FileManager.default.attributesOfItem(atPath: path),
               let size = attrs[.size] as? Int, size >= 500_000 {
                return path
            }
        }
        return nil
    }

    // AVAudioConverter cache for the mic tap closure, rebuilt only when buffer.format changes.
    // Single-threaded: the audio I/O thread.
    fileprivate final class MicConverterBox {
        var converter: AVAudioConverter?
        var inputFormat: AVAudioFormat?
    }

    // MARK: - Capture Health Watchdog State

    // `engine.start()` and `stream.startCapture()` can succeed while the tap never delivers a
    // buffer. These counters plus `checkCaptureHealth()`
    // make that visible and, for the mic, trigger a restart.
    private let captureHealth = CaptureHealth()
    /// Buffers (and non-zero buffers) per track since capture started: what
    /// the capture self-test reports (CaptureSelfTest).
    var captureHealthSnapshot: (micBuffers: Int, micNonZero: Int, meetingBuffers: Int, meetingNonZero: Int) {
        captureHealth.snapshot()
    }
    private var healthTimer: Timer?
    private var healthStartedAt: Date?
    private var micWatchdogArmedAt: Date?
    private var micWatchdogRestarts: Int = 0
    private var micLastRestartAt: Date?
    /// Buffer count at the last poll that saw it grow, and when — the stall
    /// detector's memory. A tap that delivered once and then stopped is as
    /// dead as one that never started.
    private var micLastSeenBuffers: Int = 0
    private var micLastProgressAt: Date?
    /// Same, for buffers carrying any non-zero sample. A working mic never
    /// reads exact zero (its noise floor alone is non-zero); a hijacked,
    /// denied or wedged one delivers valid-sized buffers of zeros.
    private var micLastSignalSeen: Int = 0
    private var micLastSignalAt: Date?
    private var warnedMicDead = false
    /// Tells a quiet call from a dead meeting track (see `MeetingSilenceWatch`).
    private var silenceWatch: MeetingSilenceWatch?
    private let probeTone = TestTone()
    private let toneMask = ToneMask()
    private var onCaptureWarning: ((String) -> Void)?
    /// The mic is dead after its restart ladder (message for the user), and
    /// its recovery. Separate from `onCaptureWarning` so the app can mark the
    /// mic specifically and clear the alarm when audio returns.
    var onMicDead: ((String) -> Void)?
    var onMicRecovered: (() -> Void)?
    /// The meeting track is heard again after a capture warning about it.
    var onMeetingRecovered: (() -> Void)?
    /// The meeting track's peak over the last second, from the capture
    /// thread. A paused meeting listens to it (PauseAlerts).
    var onMeetingPeakSecond: ((Float) -> Void)?

    /// Wait for the mic tap's FIRST buffer before calling the engine dead. Generous (AirPods HFP is
    /// slow): a needless restart is cheaper than a too-short window.
    private static let micFirstBufferGraceSec: TimeInterval = 8.0
    /// Automatic restart attempts before we stop trying and just warn.
    private static let micWatchdogMaxRestarts: Int = 2
    /// How long a mic that HAS been delivering may go without a buffer before
    /// it counts as stalled. A 4096-frame tap fires every ~0.1-0.2 s whatever
    /// the level, so 5 s of nothing is never a quiet room.
    private static let micStallGraceSec: TimeInterval = 5.0
    /// How long a delivering mic may carry nothing but exact zeros.
    private static let micZeroGraceSec: TimeInterval = 15.0
    /// Sustained delivery after a restart that earns the restart budget back,
    /// so a stall late in a long meeting still gets its own restarts.
    private static let micRestartBudgetResetSec: TimeInterval = 30.0
    /// After the restart ladder is spent, keep trying this often. A dead mic is
    /// never acceptable to leave alone for the rest of a meeting.
    private static let micPersistentRetrySec: TimeInterval = 30.0
    private static let healthPollIntervalSec: TimeInterval = 1.0

    /// Virtual or aggregate output-device name fragments: the usual cause of ScreenCaptureKit
    /// returning all-zero buffers (gotcha #12).
    private static let virtualOutputTokens = [
        "BlackHole", "Loopback", "Aggregate", "Multi-Output", "Zoom", "Muse", "Pro Tools"
    ]

    // MARK: - Start Capture

    func startCapture(
        onChunk: @escaping (Data, TranscriptSegment.AudioSource, AudioChunkMeta) -> Void,
        onFrame: ((Data) -> Void)? = nil,
        onDeviceError: @escaping () -> Void,
        onCaptureWarning: @escaping (String) -> Void
    ) async throws {
        self.onAudioChunk = onChunk
        if let onFrame, AppSettings.streamAudioFrames {
            self.frameStreamer = AudioFrameStreamer(emit: onFrame)
            appLog("[AudioCapture] streaming 100 ms frames alongside VAD chunks")
        } else {
            self.frameStreamer = nil
        }
        self.onDeviceChangeError = onDeviceError
        self.onCaptureWarning = onCaptureWarning
        self.micSequence = 0
        self.meetingSequence = 0

        // Phase 3: initialise VAD emitters if the flag is on and the Silero
        // model loads. Otherwise the timer path below drives emission.
        if AppSettings.useVADEmitter {
            let modelPath = Self.resolveVADModelPath()
            if let path = modelPath, let probe = VADProbe(modelPath: path) {
                // One probe per source — whisper_vad_context is not documented
                // as thread-safe and each state machine needs independent state.
                let secondProbe = VADProbe(modelPath: path)
                let threshold = AppSettings.vadThreshold
                let minSilenceMs = AppSettings.vadMinSilenceMs
                let maxUtterance = AppSettings.vadMaxUtteranceSec
                self.micEmitter = VADEmitter(
                    source: .mic,
                    probe: probe,
                    threshold: threshold,
                    minSilenceMs: minSilenceMs,
                    maxUtteranceSec: maxUtterance
                ) { [weak self] wav, source, meta in
                    self?.onAudioChunk?(wav, source, meta)
                }
                if let mp = secondProbe {
                    self.meetingEmitter = VADEmitter(
                        source: .meeting,
                        probe: mp,
                        threshold: threshold,
                        minSilenceMs: minSilenceMs,
                        maxUtteranceSec: maxUtterance
                    ) { [weak self] wav, source, meta in
                        self?.onAudioChunk?(wav, source, meta)
                    }
                    self.vadActive = true
                    appLog("[AudioCapture] VAD emitters active (threshold=\(threshold), silence=\(minSilenceMs)ms, cap=\(maxUtterance)s)")
                } else {
                    // Couldn't load a second probe — fall back cleanly.
                    self.micEmitter = nil
                    self.vadActive = false
                    appLog("[AudioCapture] VAD probe load failed on second source — falling back to timer path")
                }
            } else {
                self.vadActive = false
                appLog("[AudioCapture] VAD enabled but model load failed — falling back to timer path (model=\(modelPath ?? "nil"))")
            }
        } else {
            self.vadActive = false
        }

        do {
            // Start meeting (other-side) audio: process tap, or ScreenCaptureKit
            try await startMeetingAudioCapture()

            // Start microphone capture via AVAudioEngine, on `micQueue`
            try await openMicForStart()

            // Set up audio device change monitoring
            routeObserver = AudioRouteObserver(
                onOutputChange: { [weak self] in self?.handleOutputDeviceChange() },
                onInputChange: { [weak self] in self?.handleInputDeviceChange() }
            )

            // Start the fixed-timer emitter ONLY when VAD is inactive.
            // The VAD path emits on speech boundaries from inside the tap
            // callbacks instead of on a wall-clock schedule.
            if !vadActive {
                startChunkTimer()
            } else {
                appLog("[AudioCapture] Skipping fixed-timer emitter — VAD path active")
            }

            updateDeviceNames()

            isCapturing = true

            // Arm last: the watchdog reads `currentInputDevice` /
            // `currentOutputDevice` for its warnings and guards on
            // `isCapturing`, so both must already be settled.
            startCaptureHealthWatchdog()
        } catch {
            await stopCapture()
            throw error
        }
    }

    // MARK: - Flush Pending Audio

    /// In-flight VAD partial utterances, returned so SessionManager can `await` each send BEFORE
    /// `.ending` (after which onChunk drops them).
    /// Empty when the fixed-timer path is active.
    func flushPendingAudio() -> [(Data, TranscriptSegment.AudioSource, AudioChunkMeta)] {
        var out: [(Data, TranscriptSegment.AudioSource, AudioChunkMeta)] = []
        if let chunk = micEmitter?.flush() {
            out.append((chunk.wav, chunk.source, chunk.meta))
        }
        if let chunk = meetingEmitter?.flush() {
            out.append((chunk.wav, chunk.source, chunk.meta))
        }
        return out
    }

    // MARK: - Stop Capture

    func stopCapture() async {
        isCapturing = false

        // Cancel any in-flight debounced mic restart so it can't run after
        // teardown and resurrect the engine.
        pendingMicRestart?.cancel()
        pendingMicRestart = nil
        pendingTapRestart?.cancel()
        pendingTapRestart = nil

        // Stop chunk timer
        chunkTimer?.invalidate()
        chunkTimer = nil

        // Stop the capture-health watchdog. Must happen here as well as via
        // the isCapturing guard — a live Timer retains its closure and would
        // keep polling a torn-down engine until the next startCapture.
        healthTimer?.invalidate()
        healthTimer = nil
        healthStartedAt = nil
        micWatchdogArmedAt = nil
        silenceWatch = nil
        endToneProbe()
        captureHealth.resetAll()

        // Tear down VAD emitters (after flushPendingAudio has drained them).
        micEmitter?.reset()
        meetingEmitter?.reset()
        micEmitter = nil
        meetingEmitter = nil
        vadActive = false

        // Stop system audio (whichever backend was live)
        if #available(macOS 14.2, *), let tap = systemTap as? SystemAudioTap {
            tap.stop()
        }
        systemTap = nil
        if let stream = scStream {
            try? await stream.stopCapture()
            scStream = nil
        }
        systemAudioDelegate = nil

        // Both removeTap AND engine.stop can raise an NSException when AVAudioEngine is wedged;
        // guard them or stop aborts the process (gotcha #18).
        // Off the main thread like every engine teardown (see `micQueue`).
        await MainActor.run {
            self.closeMic()
            self.micFallbackForSession = false
        }
        audioConverter = nil

        // Clean up observer
        routeObserver = nil

        clearBuffers()

        onAudioChunk = nil
        frameStreamer?.reset()
        frameStreamer = nil
        onDeviceChangeError = nil
        onCaptureWarning = nil
    }

    /// Keep NSLock acquisition out of the async stop function; Swift 6 warns
    /// because a suspension while holding a lock would be unsafe.
    private func clearBuffers() {
        bufferLock.lock()
        defer { bufferLock.unlock() }
        micPCMBuffer = Data()
        meetingPCMBuffer = Data()
        micBufferAudioStart = nil
        meetingBufferAudioStart = nil
        degradedBuffer = []
    }

    // MARK: - Degraded Mode

    /// Buffer a chunk in degraded mode for replay, capped by summed audio duration because VAD
    /// chunks are variable-length.
    func bufferDegradedChunk(_ data: Data, source: TranscriptSegment.AudioSource, meta: AudioChunkMeta) {
        bufferLock.lock()
        degradedBuffer.append((data, source, meta))
        var totalDuration = degradedBuffer.reduce(0.0) { $0 + $1.2.audioDurationSec }
        while totalDuration > maxDegradedBufferDuration, !degradedBuffer.isEmpty {
            let dropped = degradedBuffer.removeFirst()
            totalDuration -= dropped.2.audioDurationSec
        }
        bufferLock.unlock()
    }

    func flushDegradedBuffer() {
        bufferLock.lock()
        let buffered = degradedBuffer
        degradedBuffer = []
        bufferLock.unlock()

        for (data, source, meta) in buffered {
            onAudioChunk?(data, source, meta)
        }
    }

    // MARK: - Meeting Audio

    /// The process tap is the default because only it hears phone and FaceTime calls (gotcha #20);
    /// a failed start falls back to ScreenCaptureKit.
    private func startMeetingAudioCapture() async throws {
        meetingPeakWindow = 0.0
        meetingPeakLastFlush = Date()
        if AppSettings.meetingAudioSource == .processTap {
            if #available(macOS 14.2, *) {
                do {
                    try await startProcessTapCapture()
                    meetingBackend = .processTap
                    return
                } catch {
                    appLog("[AudioCapture] process tap failed to start (\(error.localizedDescription)) — falling back to ScreenCaptureKit")
                }
            } else {
                appLog("[AudioCapture] process tap needs macOS 14.2+ — using ScreenCaptureKit")
            }
        }
        try await startSystemAudioCapture()
        meetingBackend = .screenCaptureKit
    }

    @available(macOS 14.2, *)
    private func startProcessTapCapture() async throws {
        systemTap = try await startTap()
        let outputName = getDefaultDeviceName(selector: kAudioHardwarePropertyDefaultOutputDevice)
        appLog("[AudioCapture] Process tap started. output=\"\(outputName)\" input=\"\(getDefaultDeviceName(selector: kAudioHardwarePropertyDefaultInputDevice))\"")
    }

    /// `old` is stopped first: two live taps would feed the sink from two threads.
    @available(macOS 14.2, *)
    private func startTap(replacing old: SystemAudioTap? = nil) async throws -> SystemAudioTap {
        let tap = SystemAudioTap { [weak self] samples, peak in
            self?.ingestMeetingSamples(samples, int16: nil, peak: peak)
        }
        // AudioDeviceStart blocks during the first-run permission prompt and can block forever, so
        // it runs off-thread and bounded:
        // a timeout falls back to ScreenCaptureKit, and a late start is stopped.
        try await Self.boundedStart(Self.meetingStartTimeoutSec, what: "process tap", start: { done in
            DispatchQueue.global(qos: .userInitiated).async {
                old?.stop()
                done(Result { try tap.start() })
            }
        }, onLate: { _ in tap.stop() })
        return tap
    }

    /// Single sink for meeting-track samples from either backend, on the live backend's capture
    /// thread.
    /// `int16` is ScreenCaptureKit's quantization; the tap passes nil and it is computed only if
    /// the timer path needs it.
    private func ingestMeetingSamples(_ heard: [Float], int16: Data?, peak heardPeak: Float) {
        // The watchdog's own test tone is not part of the meeting.
        let blank = toneMask.shouldBlank(peak: heardPeak)
        let samples = blank ? [Float](repeating: 0, count: heard.count) : heard
        let int16 = blank ? nil : int16
        let peak = blank ? 0 : heardPeak
        frameStreamer?.append(int16 ?? Self.quantize(samples), source: .meeting)
        if let emitter = meetingEmitter {
            emitter.ingest(samples: samples)
        } else {
            let pcmData = int16 ?? Self.quantize(samples)
            bufferLock.lock()
            if meetingPCMBuffer.isEmpty {
                // Wall clock of the oldest sample = now - duration of what we're about to append.
                let appendDuration = Double(pcmData.count) / Self.bytesPerSecond
                meetingBufferAudioStart = Date().addingTimeInterval(-appendDuration)
            }
            meetingPCMBuffer.append(pcmData)
            bufferLock.unlock()
        }

        captureHealth.recordMeeting(peak: peak)
        levelMeter.recordMeeting(peak)

        meetingPeakWindow = max(meetingPeakWindow, peak)
        let now = Date()
        if now.timeIntervalSince(meetingPeakLastFlush) >= 1.0 {
            appLog("[AudioCapture] meeting peak=\(String(format: "%.4f", meetingPeakWindow))")
            onMeetingPeakSecond?(meetingPeakWindow)
            meetingPeakWindow = 0.0
            meetingPeakLastFlush = now
        }

        Task { @MainActor in
            self.audioLevel = peak
        }
    }

    private static func quantize(_ samples: [Float]) -> Data {
        var data = Data(capacity: samples.count * MemoryLayout<Int16>.size)
        for sample in samples {
            let value = Int16(sample * Float(Int16.max))
            withUnsafeBytes(of: value.littleEndian) { data.append(contentsOf: $0) }
        }
        return data
    }

    // MARK: - System Audio (ScreenCaptureKit)

    private func startSystemAudioCapture() async throws {
        // Menubar apps (LSUIElement=true) must be activated to reliably show the Screen Recording
        // prompt.
        // `CGRequestScreenCaptureAccess` returns the status and triggers the dialog if undecided.
        if !CGPreflightScreenCaptureAccess() {
            await MainActor.run {
                NSApp.activate(ignoringOtherApps: true)
            }
            _ = CGRequestScreenCaptureAccess()
            // If the user must still grant permission, surface a clear error
            // instead of the generic -3801 that SCShareableContent produces.
            if !CGPreflightScreenCaptureAccess() {
                throw AudioCaptureError.screenRecordingPermissionRequired
            }
        }

        let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)

        guard let display = content.displays.first else {
            throw AudioCaptureError.noDisplayFound
        }

        // Prefer the per-app `including: apps` filter: when another tool (ARK/ACE, BlackHole
        // aggregate) claims the display audio bus,
        // the display-scoped filter yields silence but per-app still works.
        let ownPid = ProcessInfo.processInfo.processIdentifier
        let capturedApps = content.applications.filter { $0.processID != ownPid }
        let filter = SCContentFilter(
            display: display,
            including: capturedApps,
            exceptingWindows: []
        )
        appLog("[AudioCapture] Using including-apps filter, apps=\(capturedApps.count)")

        let config = SCStreamConfiguration()
        config.capturesAudio = true
        config.excludesCurrentProcessAudio = true
        config.sampleRate = Self.sampleRate
        config.channelCount = Self.channelCount
        // Minimize video overhead - audio only
        config.width = 2
        config.height = 2
        config.minimumFrameInterval = CMTime(value: 1, timescale: 1)
        config.showsCursor = false

        // Samples go through the same sink as the process tap: VAD emitter or
        // timer buffer, health counters, per-second peak log, level meter.
        let delegate = SystemAudioDelegate { [weak self] pcmData, floatSamples, level in
            self?.ingestMeetingSamples(floatSamples, int16: pcmData, peak: level)
        }
        self.systemAudioDelegate = delegate

        let stream = SCStream(filter: filter, configuration: config, delegate: nil)
        try stream.addStreamOutput(
            delegate,
            type: .audio,
            sampleHandlerQueue: DispatchQueue(label: "com.meetingcopilot.system-audio", qos: .userInteractive)
        )

        try await Self.boundedStart(Self.meetingStartTimeoutSec, what: "ScreenCaptureKit", start: { done in
            stream.startCapture { error in done(error.map { .failure($0) } ?? .success(())) }
        }, onLate: { _ in stream.stopCapture { _ in } })
        self.scStream = stream

        // Snapshot the output device at capture start — invaluable when the
        // symptom turns out to be output routing (AirPods / aggregate device).
        let outputName = getDefaultDeviceName(selector: kAudioHardwarePropertyDefaultOutputDevice)
        let isVirtual = Self.virtualOutputTokens.contains { outputName.localizedCaseInsensitiveContains($0) }
        appLog("[AudioCapture] ScreenCaptureKit started. output=\"\(outputName)\" virtual=\(isVirtual) input=\"\(getDefaultDeviceName(selector: kAudioHardwarePropertyDefaultInputDevice))\"")
    }

    // MARK: - Microphone (AVAudioEngine)

    /// A started mic engine and the device it records from.
    struct MicEngineStart {
        let engine: AVAudioEngine
        /// The pinned device, or nil when it follows the system default input.
        let pinned: MicDevicePicker.InputDevice?
        let hardwareFormat: AVAudioFormat
    }

    /// Run a Core Audio start that may never answer, giving up after `timeout` with
    /// `.meetingAudioStuck`.
    /// `start` must call completion exactly once; a late success goes to `onLate` to be undone.
    static func boundedStart<T>(
        _ timeout: TimeInterval,
        what: String,
        start: (@escaping (Result<T, Error>) -> Void) -> Void,
        onLate: @escaping (T) -> Void
    ) async throws -> T {
        try await withCheckedThrowingContinuation { (cont: CheckedContinuation<T, Error>) in
            let lock = NSLock()
            var settled = false
            func claim() -> Bool {
                lock.lock(); defer { lock.unlock() }
                if settled { return false }
                settled = true
                return true
            }
            start { result in
                if claim() {
                    cont.resume(with: result)
                } else if case .success(let value) = result {
                    appLog("[AudioCapture] \(what) start finished after its timeout — undoing it")
                    onLate(value)
                }
            }
            DispatchQueue.global(qos: .userInitiated).asyncAfter(deadline: .now() + timeout) {
                guard claim() else { return }
                appLog("[AudioCapture] \(what) start stuck in Core Audio for \(Int(timeout))s — giving up on it")
                cont.resume(throwing: AudioCaptureError.meetingAudioStuck)
            }
        }
    }

    /// The first mic open retries twice (0.5 s, then 1 s): mics can briefly refuse to start
    /// (-10868) while AirPods enter call mode.
    /// A stuck open is not retried; it already waited `micOpTimeoutSec`.
    func openMicForStart() async throws {
        var attempt = 0
        while true {
            do {
                try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
                    DispatchQueue.main.async {
                        self.openMic { cont.resume(with: $0) }
                    }
                }
                return
            } catch AudioCaptureError.microphoneStuck {
                throw AudioCaptureError.microphoneStuck
            } catch {
                guard attempt < Self.micStartRetryDelaysNs.count else { throw error }
                let delay = Self.micStartRetryDelaysNs[attempt]
                attempt += 1
                appLog("[AudioCapture] mic would not open (\(error.localizedDescription)) — retrying in \(delay / 1_000_000) ms (\(attempt)/\(Self.micStartRetryDelaysNs.count))")
                try? await Task.sleep(nanoseconds: delay)
            }
        }
    }

    /// Open or reopen the mic on `micQueue`, then apply it on the main thread. Must be called on
    /// the main thread; `completion` runs there.
    /// Fails with `.microphoneStuck` after `timeout`.
    func openMic(timeout: TimeInterval = AudioCaptureManager.micOpTimeoutSec,
                 completion: @escaping (Result<Void, Error>) -> Void) {
        dispatchPrecondition(condition: .onQueue(.main))
        micOpGeneration += 1
        let generation = micOpGeneration
        micOpInFlight = true
        removeEngineConfigObserver()
        let old = audioEngine
        audioEngine = nil
        let preference: MicDevicePicker.Preference = micFallbackForSession ? .systemDefault : AppSettings.micDevice
        let queue = micQueue
        let factory = micEngineFactory
        queue.async { [weak self] in
            if let old { Self.tearDown(old) }
            let result: Result<MicEngineStart, Error>
            if let factory {
                result = Result { try factory(preference) }
            } else if let self {
                result = Result { try self.startMicEngine(preference) }
            } else {
                return
            }
            DispatchQueue.main.async {
                guard let self, generation == self.micOpGeneration else {
                    // Superseded, closed or timed out: never apply a late engine.
                    if case .success(let start) = result { queue.async { Self.tearDown(start.engine) } }
                    return
                }
                self.micOpInFlight = false
                switch result {
                case .success(let start):
                    if preference != .systemDefault, start.pinned == nil, !self.micFallbackForSession {
                        self.micFallbackForSession = true
                        appLog("[AudioCapture] mic stays on the system default for the rest of this session (the chosen mic would not start)")
                    }
                    self.apply(start)
                    completion(.success(()))
                case .failure(let error):
                    completion(.failure(error))
                }
            }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + timeout) { [weak self] in
            guard let self, generation == self.micOpGeneration, self.micOpInFlight else { return }
            self.micOpGeneration += 1
            self.micOpInFlight = false
            if self.abandonedMicQueues < Self.maxAbandonedMicQueues {
                self.abandonedMicQueues += 1
                self.micQueue = Self.makeMicQueue()
                appLog("[AudioCapture] mic engine stuck in Core Audio for \(Int(timeout))s — abandoned its thread (\(self.abandonedMicQueues)/\(Self.maxAbandonedMicQueues)), the next start uses a fresh one")
            } else {
                appLog("[AudioCapture] mic engine stuck in Core Audio for \(Int(timeout))s — thread cap reached, the next start queues behind it")
            }
            completion(.failure(AudioCaptureError.microphoneStuck))
        }
    }

    /// Release the mic on `micQueue`. Main thread only.
    private func closeMic() {
        micOpGeneration += 1
        micOpInFlight = false
        removeEngineConfigObserver()
        if let engine = audioEngine {
            audioEngine = nil
            micQueue.async { Self.tearDown(engine) }
        }
    }

    /// Runs on `micQueue`: stop, and even release (`-[AVAudioEngine dealloc]`), can wait on Core
    /// Audio, and either can raise an NSException when wedged (gotcha #18).
    private static func tearDown(_ engine: AVAudioEngine) {
        try? ObjCExceptionBridge.catching { engine.inputNode.removeTap(onBus: 0) }
        try? ObjCExceptionBridge.catching { engine.stop() }
    }

    /// The engine attempts, in order, for a preference: the pinned device,
    /// then the system default. Runs on `micQueue`.
    private func startMicEngine(_ preference: MicDevicePicker.Preference) throws -> MicEngineStart {
        let attempts = MicDevicePicker.attempts(preference, from: MicDevicePicker.inputDevices())
        var lastError: Error = AudioCaptureError.microphoneUnavailable
        for (index, device) in attempts.enumerated() {
            do {
                return try buildMicEngine(pinTo: device)
            } catch {
                lastError = error
                if let device, index + 1 < attempts.count {
                    appLog("[AudioCapture] mic on \"\(device.name)\" would not start — falling back to the system default input")
                }
            }
        }
        throw lastError
    }

    /// Main thread: take ownership of a started engine.
    private func apply(_ start: MicEngineStart) {
        audioEngine = start.engine
        audioConverter = nil  // Per-format converter lives in the tap closure.
        pinnedMic = start.pinned
        updateDeviceNames()
        removeEngineConfigObserver()
        engineConfigObserver = NotificationCenter.default.addObserver(
            forName: .AVAudioEngineConfigurationChange,
            object: start.engine,
            queue: .main
        ) { [weak self, weak engine = start.engine] _ in
            // A running engine rode the change out; restarting it would only
            // risk a loop (a fresh engine can post this on start). A stopped
            // one is the silent death. The stall watchdog backs this up.
            guard let engine, !engine.isRunning else {
                appLog("[AudioCapture] mic engine configuration changed; engine still running")
                return
            }
            appLog("[AudioCapture] mic engine configuration changed and engine stopped — restarting")
            self?.scheduleMicRestart()
        }
        let source = start.pinned.map { "pinned \"\($0.name)\"" } ?? "system default \"\(getDefaultDeviceName(selector: kAudioHardwarePropertyDefaultInputDevice))\""
        appLog("[AudioCapture] mic started on \(source), hardwareFormat=\(start.hardwareFormat.sampleRate)Hz/\(start.hardwareFormat.channelCount)ch")
    }

    /// Build and start one engine. Runs on `micQueue`; touches no published
    /// state (the tap closure runs on the audio thread as before).
    private func buildMicEngine(pinTo device: MicDevicePicker.InputDevice?) throws -> MicEngineStart {
        let engine = AVAudioEngine()
        let inputNode = engine.inputNode
        let pinned = device.flatMap { pin(inputNode, to: $0) ? $0 : nil }

        let desiredFormat = AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: Double(Self.sampleRate),
            channels: AVAudioChannelCount(Self.channelCount),
            interleaved: false
        )!

        // During input-device transitions CoreAudio can report a zero-rate or zero-channel format;
        // throw so the debounced restart retries.
        let hardwareFormat = inputNode.inputFormat(forBus: 0)
        guard hardwareFormat.sampleRate > 0, hardwareFormat.channelCount > 0 else {
            appLog("[AudioCapture] mic: input bus reported invalid format (sr=\(hardwareFormat.sampleRate), ch=\(hardwareFormat.channelCount)); will retry")
            throw AudioCaptureError.microphoneUnavailable
        }

        // Lazy converter cache. The audio I/O thread is the sole accessor of
        // `box` once the tap is installed, so no synchronization is needed.
        let box = MicConverterBox()

        var micPeakWindow: Float = 0.0
        var micPeakLastFlush = Date()

        // Pass `format: nil` so the input bus's ACTUAL format is used; a stale format raised
        // AVAE_RaiseException and crashed during device transitions.
        // installTap is also wrapped in ObjCExceptionBridge.catching, since it can still raise
        // NSException (gotcha #18).
        do {
            try ObjCExceptionBridge.catching {
                inputNode.installTap(onBus: 0, bufferSize: 4096, format: nil) { [weak self] buffer, _ in
                    guard let self = self else { return }

                    let bufferFormat = buffer.format
                    var processBuffer: AVAudioPCMBuffer

                    let needsConversion = bufferFormat.sampleRate != desiredFormat.sampleRate ||
                                          bufferFormat.channelCount != desiredFormat.channelCount ||
                                          bufferFormat.commonFormat != desiredFormat.commonFormat

                    if needsConversion {
                        // Rebuild the converter only when the input format has actually
                        // changed (after a device flip mid-stream).
                        if box.inputFormat == nil ||
                           box.inputFormat!.sampleRate != bufferFormat.sampleRate ||
                           box.inputFormat!.channelCount != bufferFormat.channelCount ||
                           box.inputFormat!.commonFormat != bufferFormat.commonFormat {
                            box.converter = AVAudioConverter(from: bufferFormat, to: desiredFormat)
                            box.inputFormat = bufferFormat
                        }
                        guard let converter = box.converter else { return }

                        let frameCapacity = AVAudioFrameCount(
                            Double(buffer.frameLength) * desiredFormat.sampleRate / bufferFormat.sampleRate
                        )
                        guard let convertedBuffer = AVAudioPCMBuffer(pcmFormat: desiredFormat, frameCapacity: frameCapacity) else {
                            return
                        }

                        var error: NSError?
                        var inputConsumed = false
                        converter.convert(to: convertedBuffer, error: &error) { _, outStatus in
                            if inputConsumed {
                                outStatus.pointee = .noDataNow
                                return nil
                            }
                            inputConsumed = true
                            outStatus.pointee = .haveData
                            return buffer
                        }

                        if error != nil { return }
                        processBuffer = convertedBuffer
                    } else {
                        processBuffer = buffer
                    }

                    // Extract Float32 samples (used both by VAD and the
                    // fixed-timer path's Int16 quantization).
                    guard let floatData = processBuffer.floatChannelData else { return }
                    let frameCount = Int(processBuffer.frameLength)
                    var floatSamples = [Float]()
                    floatSamples.reserveCapacity(frameCount)
                    var localPeak: Float = 0.0

                    for i in 0..<frameCount {
                        let sample = floatData[0][i]
                        let clamped = max(-1.0, min(1.0, sample))
                        localPeak = max(localPeak, abs(clamped))
                        floatSamples.append(clamped)
                    }

                    self.frameStreamer?.append(Self.quantize(floatSamples), source: .mic)

                    // VAD path: feed Float32 directly; no Int16 buffer.
                    if let emitter = self.micEmitter {
                        emitter.ingest(samples: floatSamples)
                    } else {
                        // Fixed-timer path: quantize to Int16 and append.
                        var int16Data = Data(capacity: frameCount * MemoryLayout<Int16>.size)
                        for sample in floatSamples {
                            let int16Value = Int16(sample * Float(Int16.max))
                            withUnsafeBytes(of: int16Value.littleEndian) { bytes in
                                int16Data.append(contentsOf: bytes)
                            }
                        }

                        self.bufferLock.lock()
                        if self.micPCMBuffer.isEmpty {
                            let appendDuration = Double(int16Data.count) / Self.bytesPerSecond
                            self.micBufferAudioStart = Date().addingTimeInterval(-appendDuration)
                        }
                        self.micPCMBuffer.append(int16Data)
                        self.bufferLock.unlock()
                    }

                    self.captureHealth.recordMic(peak: localPeak)
                    self.levelMeter.recordMic(localPeak)

                    micPeakWindow = max(micPeakWindow, localPeak)
                    let now = Date()
                    if now.timeIntervalSince(micPeakLastFlush) >= 1.0 {
                        appLog("[AudioCapture] mic peak=\(String(format: "%.4f", micPeakWindow))")
                        micPeakWindow = 0.0
                        micPeakLastFlush = now
                    }
                }
            }
        } catch {
            appLog("[AudioCapture] mic installTap raised: \(error.localizedDescription)")
            throw AudioCaptureError.microphoneUnavailable
        }

        engine.prepare()
        do {
            try engine.start()
        } catch {
            // Best-effort tap removal so the next attempt starts clean.
            try? ObjCExceptionBridge.catching { inputNode.removeTap(onBus: 0) }
            appLog("[AudioCapture] mic engine.start failed: \(error)")
            throw AudioCaptureError.microphoneUnavailable
        }

        return MicEngineStart(engine: engine, pinned: pinned, hardwareFormat: hardwareFormat)
    }

    // MARK: - Chunk Timer

    private func startChunkTimer() {
        // Fire every (chunkDuration - overlap) seconds to produce overlapping chunks
        let interval = Self.chunkDurationSeconds - Self.chunkOverlapSeconds
        // Must schedule on main RunLoop — after async ScreenCaptureKit calls,
        // execution may resume on a background thread with no active RunLoop.
        let timer = Timer(timeInterval: interval, repeats: true) { [weak self] _ in
            self?.emitChunks()
        }
        RunLoop.main.add(timer, forMode: .common)
        chunkTimer = timer
    }

    private func emitChunks() {
        let bytesPerChunk = Self.sampleRate * Self.channelCount * (Self.bitsPerSample / 8) * Int(Self.chunkDurationSeconds)
        let overlapBytes = Self.sampleRate * Self.channelCount * (Self.bitsPerSample / 8) * Int(Self.chunkOverlapSeconds)
        let advanceBytes = bytesPerChunk - overlapBytes
        let advanceSeconds = Double(advanceBytes) / Self.bytesPerSecond

        bufferLock.lock()

        // Emit meeting audio chunk
        if meetingPCMBuffer.count >= bytesPerChunk, let origin = meetingBufferAudioStart {
            let chunkData = meetingPCMBuffer.prefix(bytesPerChunk)
            let wavData = AudioWAV.encode(int16PCM: Data(chunkData))
            // Timestamps come from the buffer's audio-time origin, NOT the timer fire time.
            let capturedStart = origin
            let capturedEnd = origin.addingTimeInterval(Self.chunkDurationSeconds)
            meetingPCMBuffer.removeFirst(min(advanceBytes, meetingPCMBuffer.count))
            // Advance the buffer origin by the non-overlapping prefix we just removed.
            if meetingPCMBuffer.isEmpty {
                meetingBufferAudioStart = nil
            } else {
                meetingBufferAudioStart = origin.addingTimeInterval(advanceSeconds)
            }
            meetingSequence += 1
            // Timer path: every chunk after the first carries a 1s overlap
            // from the previous one (see chunkOverlapSeconds), so mark as
            // continuation whenever we're not on the very first chunk.
            let meta = AudioChunkMeta(
                audioDurationSec: Self.chunkDurationSeconds,
                captureStartedAt: capturedStart,
                captureEndedAt: capturedEnd,
                sequence: meetingSequence,
                isContinuation: meetingSequence > 1
            )
            bufferLock.unlock()
            onAudioChunk?(wavData, .meeting, meta)
        } else {
            bufferLock.unlock()
        }

        bufferLock.lock()
        // Emit mic audio chunk
        if micPCMBuffer.count >= bytesPerChunk, let origin = micBufferAudioStart {
            let chunkData = micPCMBuffer.prefix(bytesPerChunk)
            let wavData = AudioWAV.encode(int16PCM: Data(chunkData))
            let capturedStart = origin
            let capturedEnd = origin.addingTimeInterval(Self.chunkDurationSeconds)
            micPCMBuffer.removeFirst(min(advanceBytes, micPCMBuffer.count))
            if micPCMBuffer.isEmpty {
                micBufferAudioStart = nil
            } else {
                micBufferAudioStart = origin.addingTimeInterval(advanceSeconds)
            }
            micSequence += 1
            let micMeta = AudioChunkMeta(
                audioDurationSec: Self.chunkDurationSeconds,
                captureStartedAt: capturedStart,
                captureEndedAt: capturedEnd,
                sequence: micSequence,
                isContinuation: micSequence > 1
            )
            bufferLock.unlock()
            onAudioChunk?(wavData, .mic, micMeta)
        } else {
            bufferLock.unlock()
        }
    }

    // MARK: - Capture Health Watchdog

    private func startCaptureHealthWatchdog() {
        let now = Date()
        healthStartedAt = now
        micWatchdogArmedAt = now
        micWatchdogRestarts = 0
        micLastRestartAt = nil
        micLastSeenBuffers = 0
        micLastProgressAt = now
        micLastSignalSeen = 0
        micLastSignalAt = now
        warnedMicDead = false
        silenceWatch = MeetingSilenceWatch(startedAt: now)
        captureHealth.resetAll()

        // Same RunLoop rationale as startChunkTimer(): after the async
        // ScreenCaptureKit calls we may resume on a thread with no RunLoop.
        let timer = Timer(timeInterval: Self.healthPollIntervalSec, repeats: true) { [weak self] _ in
            self?.checkCaptureHealth()
        }
        RunLoop.main.add(timer, forMode: .common)
        healthTimer = timer
    }

    /// Performs only the side effects; the decisions are in the pure `micVerdict` and
    /// `MeetingSilenceWatch` so they are testable without devices.
    private func checkCaptureHealth() {
        guard isCapturing else { return }
        let stats = captureHealth.snapshot()
        let now = Date()

        // Mic: no buffers at all, or buffers that stopped coming.
        if stats.micBuffers != micLastSeenBuffers {
            micLastSeenBuffers = stats.micBuffers
            micLastProgressAt = now
        }
        let sinceLastBuffer = now.timeIntervalSince(micLastProgressAt ?? now)
        if stats.micNonZero != micLastSignalSeen {
            micLastSignalSeen = stats.micNonZero
            micLastSignalAt = now
        }
        let sinceLastSignal = now.timeIntervalSince(micLastSignalAt ?? now)
        if let armedAt = micWatchdogArmedAt {
            switch Self.micVerdict(
                buffers: stats.micBuffers,
                elapsed: now.timeIntervalSince(armedAt),
                restartsUsed: micWatchdogRestarts,
                sinceLastBuffer: sinceLastBuffer,
                sinceLastSignal: sinceLastSignal
            ) {
            case .healthy:
                if warnedMicDead {
                    warnedMicDead = false
                    appLog("[AudioCapture] WATCHDOG mic recovered — \"\(currentInputDevice)\" delivering audio again")
                    onMicRecovered?()
                }
                if micWatchdogRestarts > 0, let last = micLastRestartAt,
                   now.timeIntervalSince(last) >= Self.micRestartBudgetResetSec {
                    micWatchdogRestarts = 0
                    micLastRestartAt = nil
                }
            case .wait:
                break
            case .restart:
                micWatchdogRestarts += 1
                micLastRestartAt = now
                if stats.micBuffers > 0 && sinceLastBuffer < Self.micStallGraceSec {
                    appLog("[AudioCapture] WATCHDOG mic delivering only digital silence for \(Int(sinceLastSignal))s — restarting engine (attempt \(micWatchdogRestarts)/\(Self.micWatchdogMaxRestarts))")
                } else if stats.micBuffers > 0 {
                    appLog("[AudioCapture] WATCHDOG mic stalled — no buffers for \(Int(sinceLastBuffer))s after \(stats.micBuffers) — restarting engine (attempt \(micWatchdogRestarts)/\(Self.micWatchdogMaxRestarts))")
                } else {
                    appLog("[AudioCapture] WATCHDOG mic delivered 0 buffers in \(Int(Self.micFirstBufferGraceSec))s — restarting engine (attempt \(micWatchdogRestarts)/\(Self.micWatchdogMaxRestarts))")
                }
                // Re-arm BEFORE restarting so the next grace window is measured
                // against the new engine rather than against capture start.
                micWatchdogArmedAt = now
                captureHealth.resetMic()
                micLastSeenBuffers = 0
                micLastProgressAt = now
                micLastSignalSeen = 0
                micLastSignalAt = now
                restartMicrophoneCapture(
                    retriesLeft: Self.micRestartMaxRetries,
                    backoffMs: Self.micRestartInitialBackoffMs
                )
            case .giveUp:
                if !warnedMicDead {
                    // Warn once; the .healthy branch clears it on recovery.
                    warnedMicDead = true
                    appLog("[AudioCapture] WATCHDOG mic dead after \(Self.micWatchdogMaxRestarts) restarts (input=\"\(currentInputDevice)\") — warning, retrying every \(Int(Self.micPersistentRetrySec))s")
                    onMicDead?(
                        "Your microphone (\"\(currentInputDevice)\") is not delivering audio, so your side of the meeting is not being heard. It may be muted or disconnected. Meeting Copilot keeps retrying; switching the input in System Settings → Sound also restarts it."
                    )
                }
                // Never stop trying: one restart every micPersistentRetrySec.
                if let last = micLastRestartAt, now.timeIntervalSince(last) >= Self.micPersistentRetrySec {
                    micLastRestartAt = now
                    micWatchdogArmedAt = now
                    captureHealth.resetMic()
                    micLastSeenBuffers = 0
                    micLastProgressAt = now
                    micLastSignalSeen = 0
                    micLastSignalAt = now
                    appLog("[AudioCapture] WATCHDOG mic still dead — retrying restart")
                    restartMicrophoneCapture(
                        retriesLeft: Self.micRestartMaxRetries,
                        backoffMs: Self.micRestartInitialBackoffMs
                    )
                }
            }
        }

        // Meeting: buffers arriving, but every sample is zero.
        if let action = silenceWatch?.tick(
            now: now,
            buffers: stats.meetingBuffers,
            nonZero: stats.meetingNonZero,
            toneHeard: toneMask.heard,
            toneFailed: probeTone.failed
        ) {
            perform(action)
        }
    }

    private func perform(_ action: MeetingSilenceWatch.Action) {
        switch action {
        case .none:
            break
        case .startProbe:
            // ScreenCaptureKit's per-app filter can't hear `afplay`, so there
            // the tone would prove nothing. Warn once, and only when nothing
            // has been heard all session: a pause mid-call is not a fault.
            guard meetingBackend == .processTap else {
                silenceWatch = nil
                if captureHealth.snapshot().meetingNonZero == 0 { warnMeetingSilent() }
                return
            }
            appLog("[AudioCapture] WATCHDOG meeting track all zeros — playing the test tone")
            toneMask.begin()
            probeTone.start()
        case .endProbeQuiet:
            endToneProbe()
            appLog("[AudioCapture] WATCHDOG test tone heard — meeting audio works, the call is quiet")
        case .endProbe:
            endToneProbe()
        case .endProbeUntested(let firstTime):
            endToneProbe()
            appLog("[AudioCapture] WATCHDOG meeting track all zeros, and the test tone could not be played")
            if firstTime {
                onCaptureWarning?("No meeting audio detected yet. If you can hear the other side, check System Audio Recording permission for Meeting Copilot in System Settings → Privacy & Security.")
            }
        case .rebuild:
            appLog("[AudioCapture] WATCHDOG meeting track dead — rebuilding the process tap")
            rebuildDeadTap()
        case .endProbeDead(let firstTime):
            endToneProbe()
            appLog("[AudioCapture] WATCHDOG meeting track dead after a rebuild (output=\"\(currentOutputDevice)\") — retrying in \(Int(MeetingSilenceWatch.afterDead))s")
            if firstTime { warnMeetingSilent() }
        case .recovered:
            endToneProbe()
            appLog("[AudioCapture] WATCHDOG meeting track recovered")
            onMeetingRecovered?()
        }
    }

    private func warnMeetingSilent() {
        onCaptureWarning?(Self.meetingSilenceWarning(outputDevice: currentOutputDevice, backend: meetingBackend))
    }

    private func endToneProbe() {
        probeTone.stop()
        toneMask.end()
    }

    /// Replace a tap that can't hear the test tone. The old one is stopped and
    /// the new one started off the main thread, both inside the start timeout.
    private func rebuildDeadTap() {
        guard #available(macOS 14.2, *) else { return }
        // An output-device rebuild still waiting would only restart it again.
        pendingTapRestart?.cancel()
        let old = systemTap as? SystemAudioTap
        systemTap = nil
        let session = healthStartedAt
        Task { @MainActor [weak self] in
            guard let self else { return }
            var result = MeetingSilenceWatch.RebuildResult.succeeded
            do {
                let tap = try await self.startTap(replacing: old)
                // The meeting ended, or another began, while Core Audio worked.
                guard self.isCapturing, self.healthStartedAt == session else {
                    tap.stop()
                    return
                }
                self.systemTap = tap
            } catch {
                guard self.isCapturing, self.healthStartedAt == session else { return }
                appLog("[AudioCapture] process tap rebuild failed: \(error.localizedDescription)")
                result = .failed
            }
            if let action = self.silenceWatch?.rebuildFinished(result, now: Date()) {
                self.perform(action)
            }
        }
    }

    /// What to do about a mic track that may not have started.
    enum MicVerdict: Equatable {
        /// Buffers are arriving — the tap is alive.
        case healthy
        /// No buffers yet, but still inside the startup grace window.
        case wait
        /// Grace elapsed with zero buffers and restarts still available.
        case restart
        /// Grace elapsed with zero buffers and the restart ladder exhausted.
        case giveUp
    }

    /// Keyed on buffer COUNT, never peak level: a muted or quiet mic still fires the tap and must
    /// not be restarted.
    /// Dead means no buffers, stalled past `stallGrace`, or only exact zeros for `zeroGrace` (a
    /// quiet room is never exact zero). Pure for testing.
    static func micVerdict(
        buffers: Int,
        elapsed: TimeInterval,
        restartsUsed: Int,
        sinceLastBuffer: TimeInterval = 0,
        sinceLastSignal: TimeInterval = 0,
        grace: TimeInterval = micFirstBufferGraceSec,
        stallGrace: TimeInterval = micStallGraceSec,
        zeroGrace: TimeInterval = micZeroGraceSec,
        maxRestarts: Int = micWatchdogMaxRestarts
    ) -> MicVerdict {
        if buffers > 0 {
            if sinceLastBuffer < stallGrace && sinceLastSignal < zeroGrace { return .healthy }
        } else if elapsed < grace {
            return .wait
        }
        return restartsUsed < maxRestarts ? .restart : .giveUp
    }

    /// Naming the output device makes the warning self-diagnosing. For the process tap, routing is
    /// not the suspect:
    /// a denied System Audio Recording permission gives zeros with no error (gotcha #20).
    static func meetingSilenceWarning(outputDevice: String, backend: AppSettings.MeetingAudioSource) -> String {
        if backend == .processTap {
            return "The other side of the meeting isn't being captured: a test tone didn't come through, even after restarting meeting audio. Check System Audio Recording permission for Meeting Copilot in System Settings → Privacy & Security. It keeps retrying every minute."
        }
        let base = "No meeting audio detected — ScreenCaptureKit is delivering silence."
        if Self.virtualOutputTokens.contains(where: { outputDevice.localizedCaseInsensitiveContains($0) }) {
            return "\(base) Output is \"\(outputDevice)\", a virtual device, so there is no real audio on it to capture. Switch system output to a physical device."
        }
        return "\(base) Output is \"\(outputDevice)\". If you can hear the other side, an audio-routing tool (Loopback / Audio Hijack / BlackHole) is likely intercepting it — quit it and restart the session."
    }

    // MARK: - Device Changes

    private func handleOutputDeviceChange() {
        let newName = getDefaultDeviceName(selector: kAudioHardwarePropertyDefaultOutputDevice)
        appLog("[AudioCapture] Output device changed -> \"\(newName)\"")
        updateDeviceNames()
        // The tap is device-independent, but a rebuild (~100 ms of audio) guarantees a fresh
        // aggregate on the new route; debounced since AirPods fire bursts.
        // ScreenCaptureKit handles output changes itself.
        guard isCapturing, meetingBackend == .processTap else { return }
        pendingTapRestart?.cancel()
        let work = DispatchWorkItem { [weak self] in
            guard let self, self.isCapturing else { return }
            if #available(macOS 14.2, *), let tap = self.systemTap as? SystemAudioTap {
                do {
                    try tap.start()
                    appLog("[AudioCapture] process tap rebuilt after output change")
                } catch {
                    appLog("[AudioCapture] process tap rebuild failed: \(error.localizedDescription)")
                    self.onCaptureWarning?("Meeting audio stopped after the output device changed — restart the session to recover the other side of the call.")
                }
            }
        }
        pendingTapRestart = work
        DispatchQueue.main.asyncAfter(deadline: .now() + Self.micRestartDebounce, execute: work)
    }

    private func handleInputDeviceChange() {
        let newName = getDefaultDeviceName(selector: kAudioHardwarePropertyDefaultInputDevice)
        appLog("[AudioCapture] Input device changed -> \"\(newName)\"")
        updateDeviceNames()

        // Skip restart if we're not actively capturing — the next startCapture
        // will pick up the current device on its own.
        guard isCapturing else { return }
        // A pinned mic doesn't move with the default input, so don't restart it and risk the
        // engine.
        // If the pinned device goes away, the config-change observer or stall watchdog restarts
        // it.
        if let pinned = pinnedMic, MicDevicePicker.inputDevices().contains(where: { $0.id == pinned.id }) {
            appLog("[AudioCapture] mic stays on pinned \"\(pinned.name)\"")
            return
        }
        scheduleMicRestart()
    }

    /// A restart asked for by the user (the dashboard's Restart mic button).
    /// Gives the watchdog a fresh restart budget.
    func restartMicrophone() {
        guard isCapturing else { return }
        appLog("[AudioCapture] mic restart requested by the user")
        micWatchdogRestarts = 0
        micWatchdogArmedAt = Date()
        captureHealth.resetMic()
        micLastSeenBuffers = 0
        micLastProgressAt = Date()
        micLastSignalSeen = 0
        micLastSignalAt = Date()
        scheduleMicRestart()
    }

    /// Debounced mic restart, shared by the default-input listener and the
    /// engine's configuration-change notification.
    private func scheduleMicRestart() {
        guard isCapturing else { return }
        // Coalesce burst events (AirPods reconnect fires 3-5 listener events
        // in <100ms). The work item also gets cancelled by stopCapture() so
        // it can never resurrect the engine after teardown.
        pendingMicRestart?.cancel()
        let work = DispatchWorkItem { [weak self] in
            self?.restartMicrophoneCapture(
                retriesLeft: Self.micRestartMaxRetries,
                backoffMs: Self.micRestartInitialBackoffMs
            )
        }
        pendingMicRestart = work
        DispatchQueue.main.asyncAfter(
            deadline: .now() + Self.micRestartDebounce,
            execute: work
        )
    }

    /// Restart the mic with exponential backoff up to `micRestartMaxRetries`; then report via
    /// `onDeviceChangeError` but keep the meeting going,
    /// since meeting audio is independent.
    private func restartMicrophoneCapture(retriesLeft: Int, backoffMs: Int) {
        guard isCapturing else { return }
        // One open at a time; a stuck one ends itself at `micOpTimeoutSec`.
        guard !micOpInFlight else {
            appLog("[AudioCapture] mic restart skipped — the previous open is still running")
            return
        }
        openMic { [weak self] result in
            guard let self, self.isCapturing else { return }
            switch result {
            case .success:
                appLog("[AudioCapture] mic restarted successfully after device change")
            case .failure(let error):
                if retriesLeft > 0 {
                    let nextBackoff = min(backoffMs * 2, 1500)
                    appLog("[AudioCapture] mic restart failed (retriesLeft=\(retriesLeft), backoff=\(backoffMs)ms): \(error.localizedDescription)")
                    DispatchQueue.main.asyncAfter(deadline: .now() + .milliseconds(backoffMs)) { [weak self] in
                        self?.restartMicrophoneCapture(retriesLeft: retriesLeft - 1, backoffMs: nextBackoff)
                    }
                } else {
                    appLog("[AudioCapture] mic restart gave up after \(Self.micRestartMaxRetries) retries: \(error.localizedDescription)")
                    self.onDeviceChangeError?()
                }
            }
        }
    }

    /// Point the engine's input at `device` before anything reads its
    /// format. Runs on `micQueue`. False leaves the system default.
    private func pin(_ inputNode: AVAudioInputNode, to device: MicDevicePicker.InputDevice) -> Bool {
        guard let unit = inputNode.audioUnit else {
            appLog("[AudioCapture] mic pin skipped — input node has no audio unit")
            return false
        }
        var id = device.id
        let status = AudioUnitSetProperty(
            unit,
            kAudioOutputUnitProperty_CurrentDevice,
            kAudioUnitScope_Global,
            0,
            &id,
            UInt32(MemoryLayout<AudioDeviceID>.size)
        )
        if status == noErr {
            appLog("[AudioCapture] mic pinned to \"\(device.name)\" (system default input: \"\(getDefaultDeviceName(selector: kAudioHardwarePropertyDefaultInputDevice))\")")
            return true
        }
        appLog("[AudioCapture] mic pin to \"\(device.name)\" failed (status \(status)) — using the system default input")
        return false
    }

    private func removeEngineConfigObserver() {
        if let observer = engineConfigObserver {
            NotificationCenter.default.removeObserver(observer)
            engineConfigObserver = nil
        }
    }

    private func updateDeviceNames() {
        currentOutputDevice = getDefaultDeviceName(selector: kAudioHardwarePropertyDefaultOutputDevice)
        currentInputDevice = pinnedMic?.name ?? getDefaultDeviceName(selector: kAudioHardwarePropertyDefaultInputDevice)
    }

    private func getDefaultDeviceName(selector: AudioObjectPropertySelector) -> String {
        var address = AudioObjectPropertyAddress(
            mSelector: selector,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var deviceID: AudioDeviceID = 0
        var size = UInt32(MemoryLayout<AudioDeviceID>.size)

        guard AudioObjectGetPropertyData(
            AudioObjectID(kAudioObjectSystemObject),
            &address, 0, nil, &size, &deviceID
        ) == noErr else { return "Unknown" }

        var nameAddress = AudioObjectPropertyAddress(
            mSelector: kAudioDevicePropertyDeviceNameCFString,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        var nameSize = UInt32(MemoryLayout<Unmanaged<CFString>?>.size)
        var nameRef: Unmanaged<CFString>?

        guard AudioObjectGetPropertyData(
            deviceID, &nameAddress, 0, nil, &nameSize, &nameRef
        ) == noErr, let name = nameRef?.takeRetainedValue() else { return "Unknown" }

        return name as String
    }
}

// MARK: - Capture Health Counters

/// Written from two audio threads and read by the watchdog Timer. `buffers` counts callbacks,
/// `nonZero` those with signal:
/// only together do they tell a dead tap from a zeroed one.
final class CaptureHealth {
    private let lock = NSLock()
    private var micBuffers = 0
    private var micNonZero = 0
    private var meetingBuffers = 0
    private var meetingNonZero = 0

    func recordMic(peak: Float) {
        lock.lock(); defer { lock.unlock() }
        micBuffers += 1
        if peak > 0 { micNonZero += 1 }
    }

    func recordMeeting(peak: Float) {
        lock.lock(); defer { lock.unlock() }
        meetingBuffers += 1
        if peak > 0 { meetingNonZero += 1 }
    }

    /// All four counters read under one lock, so the watchdog never compares
    /// a buffer count against a non-zero count from a different instant.
    func snapshot() -> (micBuffers: Int, micNonZero: Int, meetingBuffers: Int, meetingNonZero: Int) {
        lock.lock(); defer { lock.unlock() }
        return (micBuffers, micNonZero, meetingBuffers, meetingNonZero)
    }

    /// Zero only the mic counters, so a restart is judged on its own merits.
    func resetMic() {
        lock.lock(); defer { lock.unlock() }
        micBuffers = 0
        micNonZero = 0
    }

    func resetAll() {
        lock.lock(); defer { lock.unlock() }
        micBuffers = 0
        micNonZero = 0
        meetingBuffers = 0
        meetingNonZero = 0
    }
}

// MARK: - Level Meter

/// Loudest sample per track since the menu bar last looked, drained only while the popover is open.
/// Kept apart from the observed `audioLevel`, which would re-render SwiftUI constantly.
final class LevelMeter: @unchecked Sendable {
    private let lock = NSLock()
    private var mic: Float = 0
    private var meeting: Float = 0

    func recordMic(_ peak: Float) {
        lock.lock(); defer { lock.unlock() }
        mic = max(mic, peak)
    }

    func recordMeeting(_ peak: Float) {
        lock.lock(); defer { lock.unlock() }
        meeting = max(meeting, peak)
    }

    /// The peaks since the last drain, then zero.
    func drain() -> (mic: Float, meeting: Float) {
        lock.lock(); defer { lock.unlock() }
        let peaks = (mic: mic, meeting: meeting)
        mic = 0
        meeting = 0
        return peaks
    }
}

// MARK: - System Audio Delegate

private class SystemAudioDelegate: NSObject, SCStreamOutput {
    // Delivers both Int16 (legacy timer path) and Float32 (VAD path); conversion is cheap, so it
    // is unconditional.
    private let onPCMData: (Data, [Float], Float) -> Void

    init(onPCMData: @escaping (Data, [Float], Float) -> Void) {
        self.onPCMData = onPCMData
        super.init()
    }

    func stream(_ stream: SCStream, didOutputSampleBuffer sampleBuffer: CMSampleBuffer, of type: SCStreamOutputType) {
        guard type == .audio else { return }
        guard sampleBuffer.isValid, sampleBuffer.numSamples > 0 else { return }
        guard let blockBuffer = sampleBuffer.dataBuffer else { return }

        let length = CMBlockBufferGetDataLength(blockBuffer)
        var rawData = Data(count: length)
        rawData.withUnsafeMutableBytes { rawBufferPointer in
            guard let baseAddress = rawBufferPointer.baseAddress else { return }
            CMBlockBufferCopyDataBytes(blockBuffer, atOffset: 0, dataLength: length, destination: baseAddress)
        }

        // Convert Float32 to Int16 PCM (and keep the Float32 for VAD).
        let floatCount = length / MemoryLayout<Float32>.size
        var int16Data = Data(capacity: floatCount * MemoryLayout<Int16>.size)
        var floatSamples = [Float]()
        floatSamples.reserveCapacity(floatCount)
        var peakLevel: Float = 0.0

        rawData.withUnsafeBytes { rawBufferPointer in
            let floatBuffer = rawBufferPointer.bindMemory(to: Float32.self)
            for i in 0..<floatCount {
                let sample = floatBuffer[i]
                let clamped = max(-1.0, min(1.0, sample))
                peakLevel = max(peakLevel, abs(clamped))
                floatSamples.append(clamped)
                let int16Value = Int16(clamped * Float32(Int16.max))
                withUnsafeBytes(of: int16Value.littleEndian) { bytes in
                    int16Data.append(contentsOf: bytes)
                }
            }
        }

        onPCMData(int16Data, floatSamples, peakLevel)
    }
}

// MARK: - Audio Route Observer

private class AudioRouteObserver {
    private var outputListenerBlock: AudioObjectPropertyListenerBlock?
    private var inputListenerBlock: AudioObjectPropertyListenerBlock?

    init(onOutputChange: @escaping () -> Void, onInputChange: @escaping () -> Void) {
        var outputAddress = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDefaultOutputDevice,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )

        outputListenerBlock = { _, _ in
            onOutputChange()
        }

        AudioObjectAddPropertyListenerBlock(
            AudioObjectID(kAudioObjectSystemObject),
            &outputAddress,
            DispatchQueue.main,
            outputListenerBlock!
        )

        var inputAddress = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDefaultInputDevice,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )

        inputListenerBlock = { _, _ in
            onInputChange()
        }

        AudioObjectAddPropertyListenerBlock(
            AudioObjectID(kAudioObjectSystemObject),
            &inputAddress,
            DispatchQueue.main,
            inputListenerBlock!
        )
    }

    deinit {
        var outputAddress = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDefaultOutputDevice,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        if let block = outputListenerBlock {
            AudioObjectRemovePropertyListenerBlock(
                AudioObjectID(kAudioObjectSystemObject),
                &outputAddress,
                DispatchQueue.main,
                block
            )
        }

        var inputAddress = AudioObjectPropertyAddress(
            mSelector: kAudioHardwarePropertyDefaultInputDevice,
            mScope: kAudioObjectPropertyScopeGlobal,
            mElement: kAudioObjectPropertyElementMain
        )
        if let block = inputListenerBlock {
            AudioObjectRemovePropertyListenerBlock(
                AudioObjectID(kAudioObjectSystemObject),
                &inputAddress,
                DispatchQueue.main,
                block
            )
        }
    }
}

// MARK: - Errors

enum AudioCaptureError: Error, LocalizedError {
    case noDisplayFound
    case microphoneUnavailable
    case microphoneStuck
    case meetingAudioStuck
    case screenCapturePermissionDenied
    case screenRecordingPermissionRequired

    var errorDescription: String? {
        switch self {
        case .noDisplayFound: return "No display found for screen capture"
        case .microphoneUnavailable: return "Microphone is not available"
        case .microphoneStuck:
            return "The microphone did not start: Core Audio stopped answering. Press Start again, or switch the input in System Settings → Sound."
        case .meetingAudioStuck:
            return "Meeting audio did not start: Core Audio stopped answering. Quit and relaunch Meeting Copilot; if that doesn't clear it, restart the Mac."
        case .screenCapturePermissionDenied: return "Screen recording permission not granted"
        case .screenRecordingPermissionRequired:
            return "Screen Recording permission is required. After enabling Meeting Copilot in System Settings → Privacy & Security → Screen Recording, quit and relaunch the app."
        }
    }
}
