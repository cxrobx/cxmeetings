// swift-tools-version: 5.9
import PackageDescription

// Homebrew puts whisper-cpp's headers and dylibs under libexec; `/opt/homebrew/opt/whisper-cpp` is
// stable across version bumps.
// Without whisper-cpp installed, `swift build` fails here (documented in
// `.claude/rules/swift-app.md`).
let whisperLibexec = "/opt/homebrew/opt/whisper-cpp/libexec"

let package = Package(
    name: "MeetingCopilot",
    platforms: [.macOS(.v14)],
    dependencies: [
        // Auto-updates. Pinned exactly: a Sparkle bump means reading its
        // CHANGELOG and re-running the real-update test (docs/updates.md).
        .package(url: "https://github.com/sparkle-project/Sparkle", exact: "2.10.0"),
    ],
    targets: [
        // C umbrella for whisper.cpp's Silero VAD API. At runtime the rpath
        // `@loader_path/../Resources/whisper/lib` loads the `libwhisper.1.8.3.dylib`
        // that scripts/build-app.sh bundles.
        .target(
            name: "CWhisperVAD",
            path: "CWhisperVAD",
            publicHeadersPath: "include"
            // Headers are vendored into CWhisperVAD/include/ because SPM doesn't propagate
            // absolute -I flags to the module-map build.
            // Re-copy after whisper-cpp upgrades that change the VAD ABI.
        ),
        // Obj-C shim letting Swift catch AVFoundation / CoreAudio NSExceptions, which otherwise
        // abort the process (gotcha #18).
        .target(
            name: "ObjCExceptionBridge",
            path: "ObjCExceptionBridge",
            publicHeadersPath: "include"
        ),
        .executableTarget(
            name: "MeetingCopilot",
            dependencies: [
                "CWhisperVAD",
                "ObjCExceptionBridge",
                .product(name: "Sparkle", package: "Sparkle"),
            ],
            path: "Sources",
            resources: [
                .process("Resources")
            ],
            linkerSettings: [
                .linkedLibrary("whisper"),
                .unsafeFlags([
                    "-L\(whisperLibexec)/lib",
                    "-Xlinker", "-rpath",
                    "-Xlinker", "@loader_path/../Resources/whisper/lib",
                    // Sparkle.framework, embedded by build-app.sh.
                    "-Xlinker", "-rpath",
                    "-Xlinker", "@executable_path/../Frameworks",
                    // Dev fallback: swift run / swift build point at the
                    // Homebrew install directly since there's no bundled
                    // whisper in the build dir.
                    "-Xlinker", "-rpath",
                    "-Xlinker", "\(whisperLibexec)/lib",
                ]),
            ]
        ),
        .testTarget(
            name: "MeetingCopilotTests",
            dependencies: ["MeetingCopilot"],
            path: "Tests"
        )
    ]
)
