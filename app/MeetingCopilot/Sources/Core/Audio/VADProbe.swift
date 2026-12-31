import Foundation
import CWhisperVAD

/// Wrapper for whisper.cpp's Silero VAD. One instance per audio source, since `whisper_vad_context`
/// is not documented as thread-safe.
/// Input is 16 kHz Float32 in 30 ms (480 samples) windows.
final class VADProbe {
    private let ctx: OpaquePointer

    /// Returns nil if the model can't be loaded; the caller should fall back to the fixed-timer
    /// emitter and log.
    // CPU by default: whisper.cpp 1.8.3 can abort while building the mixed Metal/CPU VAD graph on
    // pre-M5 Apple Silicon.
    init?(modelPath: String, useGPU: Bool = false, threadCount: Int32 = 2) {
        guard FileManager.default.fileExists(atPath: modelPath) else {
            appLog("[VADProbe] model not found at \(modelPath)")
            return nil
        }

        var params = whisper_vad_default_context_params()
        params.use_gpu = useGPU
        params.n_threads = threadCount

        guard let ctx = modelPath.withCString({ cpath in
            whisper_vad_init_from_file_with_params(cpath, params)
        }) else {
            appLog("[VADProbe] whisper_vad_init_from_file_with_params returned null for \(modelPath)")
            return nil
        }
        self.ctx = ctx
        appLog("[VADProbe] loaded \(modelPath) (gpu=\(useGPU), threads=\(threadCount))")
    }

    deinit {
        whisper_vad_free(ctx)
    }

    /// Mean speech probability for a window (typically 30 ms, 480 samples), or `nil` if detection
    /// failed.
    func probe(samples: UnsafePointer<Float>, count: Int) -> Float? {
        let ok = whisper_vad_detect_speech(ctx, samples, Int32(count))
        guard ok else { return nil }

        let n = Int(whisper_vad_n_probs(ctx))
        guard n > 0, let probsPtr = whisper_vad_probs(ctx) else { return 0 }

        var sum: Float = 0
        for i in 0..<n {
            sum += probsPtr[i]
        }
        return sum / Float(n)
    }

    /// Convenience overload for Swift arrays.
    func probe(_ samples: [Float]) -> Float? {
        samples.withUnsafeBufferPointer { buf in
            guard let base = buf.baseAddress else { return nil }
            return probe(samples: base, count: buf.count)
        }
    }
}
