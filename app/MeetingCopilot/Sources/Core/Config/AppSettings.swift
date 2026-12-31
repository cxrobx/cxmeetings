import Foundation

/// Toggles in UserDefaults; env vars override (e.g. `--env MC_USE_VAD_EMIT=0`) but are read only at
/// process start.
/// UserDefaults is read on every call; VAD changes apply from the next session.
enum AppSettings {
    private enum Key {
        static let useVADEmitter = "useVADEmitter"
        static let vadThreshold = "vadThreshold"
        static let vadMinSilenceMs = "vadMinSilenceMs"
        static let vadMaxUtteranceSec = "vadMaxUtteranceSec"
        static let meetingAudioSource = "meetingAudioSource"
        static let micDevice = "micDevice"
    }

    /// Where the meeting (other-side) track comes from.
    enum MeetingAudioSource: String {
        /// Core Audio process tap — hears every process, including the call
        /// daemons ScreenCaptureKit cannot see (phone / FaceTime calls).
        case processTap = "tap"
        /// ScreenCaptureKit per-app filter — the pre-2026-09-21 path.
        case screenCaptureKit = "sck"
    }

    /// Defaults to the process tap, falling back to ScreenCaptureKit below macOS 14.2 or on tap
    /// failure.
    /// Rollback without rebuild: `defaults write com.christopherrobinson.meeting-copilot
    /// meetingAudioSource sck` (or `MC_MEETING_AUDIO=sck`). Applies next session.
    static var meetingAudioSource: MeetingAudioSource {
        if let env = ProcessInfo.processInfo.environment["MC_MEETING_AUDIO"],
           let source = MeetingAudioSource(rawValue: env.lowercased()) {
            return source
        }
        if let stored = UserDefaults.standard.string(forKey: Key.meetingAudioSource),
           let source = MeetingAudioSource(rawValue: stored.lowercased()) {
            return source
        }
        return .processTap
    }

    /// Mic device: `builtin` (default), `default` (macOS's default input), or an exact device name
    /// (see `MicDevicePicker`).
    /// `defaults write com.christopherrobinson.meeting-copilot micDevice default` (or
    /// `MC_MIC_DEVICE=default`). Read each time the mic starts.
    static var micDevice: MicDevicePicker.Preference {
        if let env = ProcessInfo.processInfo.environment["MC_MIC_DEVICE"] {
            return MicDevicePicker.Preference(setting: env)
        }
        return MicDevicePicker.Preference(setting: UserDefaults.standard.string(forKey: Key.micDevice))
    }

    /// The stored `micDevice` as the dashboard shows it: "builtin", "default",
    /// or a device name.
    static var micDeviceSetting: String {
        switch micDevice {
        case .builtIn: return "builtin"
        case .systemDefault: return "default"
        case .named(let name): return name
        }
    }

    /// Settings' microphone choice. Read at the next mic start.
    static func setMicDevice(_ setting: String) {
        let trimmed = String(setting.trimmingCharacters(in: .whitespacesAndNewlines).prefix(200))
        UserDefaults.standard.set(trimmed.isEmpty ? "builtin" : trimmed, forKey: Key.micDevice)
    }

    /// VAD chunk emitter on by default; false falls back to the 3-second timer. The env var and
    /// stored preference are the immediate rollback switch.
    static var useVADEmitter: Bool {
        if let env = ProcessInfo.processInfo.environment["MC_USE_VAD_EMIT"] {
            return env == "1" || env.lowercased() == "true"
        }
        if UserDefaults.standard.object(forKey: Key.useVADEmitter) != nil {
            return UserDefaults.standard.bool(forKey: Key.useVADEmitter)
        }
        return true
    }

    /// Whether capture also sends 100 ms PCM frames for live streaming
    /// transcription (the server streams them to Grok when it is the cloud
    /// provider, and ignores them otherwise). `MC_STREAM_FRAMES=0` turns it off.
    static var streamAudioFrames: Bool {
        if let env = ProcessInfo.processInfo.environment["MC_STREAM_FRAMES"] {
            return env == "1" || env.lowercased() == "true"
        }
        return true
    }

    /// Silero speech-probability threshold. 0.50 matches whisper-server's
    /// VAD config and VoiceInk's tuned value.
    static var vadThreshold: Float {
        let stored = UserDefaults.standard.double(forKey: Key.vadThreshold)
        return stored > 0 ? Float(stored) : 0.50
    }

    /// How long a silence must be (ms) before VAD decides speech ended.
    /// Lower = snappier but risks mid-sentence splits on breaths.
    static var vadMinSilenceMs: Int {
        let stored = UserDefaults.standard.integer(forKey: Key.vadMinSilenceMs)
        return stored > 0 ? stored : 300
    }

    /// Hard cap on a single utterance. Beyond this the emitter force-emits
    /// with a 500ms overlap carry into the next chunk.
    static var vadMaxUtteranceSec: Double {
        let stored = UserDefaults.standard.double(forKey: Key.vadMaxUtteranceSec)
        return stored > 0 ? stored : 6.0
    }

}
