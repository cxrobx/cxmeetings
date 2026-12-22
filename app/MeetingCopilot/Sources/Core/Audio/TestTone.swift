import Foundation

/// 7 kHz at -50 dBFS, looped until stopped: inaudible in practice, kept by the
/// 16 kHz track, and non-zero on the process tap. Used by the idle "Test audio"
/// check and by the silent-meeting watchdog to tell a quiet call from a dead tap.
///
/// Played by `afplay`, a separate process, because the tap excludes this app's
/// own audio (gotcha #20). The same tone scripts/capture-selftest.sh plays.
final class TestTone: @unchecked Sendable {
    static let amplitude = 0.003

    private let queue = DispatchQueue(label: "com.meetingcopilot.test-tone")
    private var process: Process?
    private var playing = false
    private var didFail = false

    /// The tone could not be played, so hearing nothing proves nothing.
    var failed: Bool { queue.sync { didFail } }

    deinit { process?.terminate() }

    func start() {
        queue.sync {
            guard !playing else { return }
            playing = true
            didFail = false
            playOnce()
        }
    }

    func stop() {
        queue.sync {
            playing = false
            if let process, process.isRunning { process.terminate() }
            process = nil
        }
    }

    /// afplay plays one file and exits; run it again until `stop()`. On `queue`.
    private func playOnce() {
        do {
            let p = Process()
            p.executableURL = URL(fileURLWithPath: "/usr/bin/afplay")
            p.arguments = [try Self.file().path]
            p.terminationHandler = { [weak self] ended in
                self?.queue.async {
                    guard let self, self.playing, self.process === ended else { return }
                    if ended.terminationStatus == 0 {
                        self.playOnce()
                    } else {
                        self.didFail = true
                        appLog("[TestTone] afplay exited \(ended.terminationStatus)")
                    }
                }
            }
            process = p
            try p.run()
        } catch {
            process = nil
            didFail = true
            appLog("[TestTone] could not play: \(error)")
        }
    }

    /// 2 s of the tone, mono PCM16 at AudioWAV's 16 kHz (7 kHz is under its 8 kHz limit).
    static func file() throws -> URL {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("meeting-copilot-check-tone.wav")
        if FileManager.default.fileExists(atPath: url.path) { return url }
        let rate = 16_000, seconds = 2, freq = 7_000.0
        var pcm = Data(capacity: rate * seconds * 2)
        for i in 0..<(rate * seconds) {
            let v = Int16(amplitude * 32_767 * sin(2 * .pi * freq * Double(i) / Double(rate)))
            withUnsafeBytes(of: v.littleEndian) { pcm.append(contentsOf: $0) }
        }
        try AudioWAV.encode(int16PCM: pcm).write(to: url, options: .atomic)
        return url
    }
}
