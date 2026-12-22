import Foundation

/// What to do about a meeting track that is delivering nothing but exact zeros.
///
/// Zeros mean one of two things that look identical from here: nobody on the
/// call is making a sound, or the tap is dead (denied permission, wedged Core
/// Audio). The old watchdog could not tell them apart, so it warned once in
/// both cases and did nothing in either: on 2026-11-24 it cried wolf on a call
/// that was fine. This plays the inaudible test tone and listens for it.
///   - heard: the tap works and the call is quiet. Say nothing, ask again later.
///   - not heard: rebuild the tap and ask again. Still nothing: warn once and
///     keep retrying.
///
/// It only ever acts while buffers are arriving. A tap delivers none at all
/// when no process is playing (gotcha #31), and playing a tone then could wake
/// or switch the user's AirPods.
///
/// Pure: `tick` once a second, perform the returned action. Any real sound
/// ends a probe at once, so a working call is never rebuilt.
struct MeetingSilenceWatch {
    enum Action: Equatable {
        case none
        /// Play the tone and mask it out of the track.
        case startProbe
        /// The tone came through: the call is just quiet.
        case endProbeQuiet
        /// Real sound arrived: stop the probe.
        case endProbe
        /// The tone could not be played, so nothing was learned. Warn, never rebuild.
        case endProbeUntested(firstTime: Bool)
        /// The tone did not come through. Rebuild the tap; keep the tone going.
        case rebuild
        /// Not even a fresh tap hears it. Stop the tone and tell the user.
        case endProbeDead(firstTime: Bool)
        /// Sound is back after a warning.
        case recovered
    }

    enum RebuildResult { case succeeded, failed }

    /// Zeros this long from the start of capture get a probe.
    static let firstGrace: TimeInterval = 25
    /// Later on, the other side listening quietly is normal: wait longer.
    static let laterGrace: TimeInterval = 60
    /// How long to listen for the tone. It normally arrives within 0.3 s.
    static let listenFor: TimeInterval = 4
    static let afterQuiet: TimeInterval = 120
    static let afterDead: TimeInterval = 60

    private enum Phase: Equatable {
        case listening
        case probing(since: Date, rebuilt: Bool)
        case rebuilding
    }

    private var phase: Phase = .listening
    private var lastSignalAt: Date
    private var everHeard = false
    private var seenBuffers = 0
    private var seenNonZero = 0
    private var nextProbeAt: Date = .distantPast
    private var warned = false
    /// The last rebuild failed, so there is no tap and no buffers to wait for.
    private var tapDown = false
    /// Real sound came through while a rebuild was finishing.
    private var heardWhileRebuilding = false

    init(startedAt: Date) { lastSignalAt = startedAt }

    /// `nonZero` counts real sound only; the masked tone is reported by `toneHeard`.
    mutating func tick(now: Date, buffers: Int, nonZero: Int, toneHeard: Bool, toneFailed: Bool) -> Action {
        let delivering = buffers > seenBuffers
        seenBuffers = buffers

        if nonZero > seenNonZero {
            seenNonZero = nonZero
            lastSignalAt = now
            everHeard = true
            tapDown = false
            let wasProbing = phase != .listening
            // A rebuild in flight finishes on its own; `rebuildFinished` closes it.
            if phase == .rebuilding { heardWhileRebuilding = true } else { phase = .listening }
            if warned {
                warned = false
                return .recovered
            }
            return wasProbing && phase == .listening ? .endProbe : .none
        }

        switch phase {
        case .rebuilding:
            return .none

        case .listening:
            guard now >= nextProbeAt else { return .none }
            if tapDown { return rebuild() }
            let grace = everHeard ? Self.laterGrace : Self.firstGrace
            guard delivering, now.timeIntervalSince(lastSignalAt) >= grace else { return .none }
            phase = .probing(since: now, rebuilt: false)
            return .startProbe

        case .probing(let since, let rebuilt):
            if toneHeard {
                phase = .listening
                nextProbeAt = now.addingTimeInterval(Self.afterQuiet)
                if warned {
                    warned = false
                    return .recovered
                }
                return .endProbeQuiet
            }
            if toneFailed {
                // Silence proves nothing without a tone. Never rebuild on it.
                phase = .listening
                nextProbeAt = now.addingTimeInterval(Self.afterQuiet)
                let first = !warned
                warned = true
                return .endProbeUntested(firstTime: first)
            }
            guard now.timeIntervalSince(since) >= Self.listenFor else { return .none }
            return rebuilt ? dead(now) : rebuild()
        }
    }

    /// Call when the rebuild asked for by `.rebuild` ends.
    mutating func rebuildFinished(_ result: RebuildResult, now: Date) -> Action {
        guard phase == .rebuilding else { return .none }
        switch result {
        case .succeeded:
            let wasDown = tapDown
            tapDown = false
            if heardWhileRebuilding {
                phase = .listening
                return .endProbe
            }
            // After a failed rebuild the tone is no longer playing: start it.
            phase = .probing(since: now, rebuilt: true)
            return wasDown ? .startProbe : .none
        case .failed:
            tapDown = true
            return dead(now)
        }
    }

    private mutating func rebuild() -> Action {
        phase = .rebuilding
        heardWhileRebuilding = false
        return .rebuild
    }

    private mutating func dead(_ now: Date) -> Action {
        phase = .listening
        nextProbeAt = now.addingTimeInterval(Self.afterDead)
        let first = !warned
        warned = true
        return .endProbeDead(firstTime: first)
    }
}

/// Keeps the test tone out of the meeting while a probe listens for it.
///
/// While on, a buffer no louder than the tone is replaced with zeros before
/// anything else sees it (transcription, level bars, the paused-meeting
/// alert), and counted as heard. Louder audio is real and passes untouched.
/// Written from the main thread, read on the capture thread.
final class ToneMask: @unchecked Sendable {
    /// Twice the tone's peak, for resampler overshoot. About -44 dBFS, far below speech.
    static let ceiling = Float(TestTone.amplitude * 2)
    /// Buffers already in flight when the tone stops still carry it.
    static let tail: TimeInterval = 1

    private let lock = NSLock()
    private var until: Date?
    private var count = 0

    var heard: Bool {
        lock.lock(); defer { lock.unlock() }
        return count > 0
    }

    func begin() {
        lock.lock(); defer { lock.unlock() }
        until = .distantFuture
        count = 0
    }

    func end(now: Date = Date()) {
        lock.lock(); defer { lock.unlock() }
        if until != nil { until = now.addingTimeInterval(Self.tail) }
    }

    /// True when this buffer is the tone and must be blanked.
    func shouldBlank(peak: Float, now: Date = Date()) -> Bool {
        guard peak > 0 else { return false }
        lock.lock(); defer { lock.unlock() }
        guard let until, now < until else { return false }
        guard peak <= Self.ceiling else { return false }
        count += 1
        return true
    }
}
