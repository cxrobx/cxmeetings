---
paths:
  - "app/**"
  - "spike/**"
  - "scripts/capture-selftest.sh"
---

# App Gotchas (audio capture, Swift, WebKit panel)

Index of every gotcha: `gotchas.md`. Numbers are permanent; code comments cite them.

### 1. ScreenCaptureKit Requires Screen Recording Permission
**Symptom**: Audio capture silently fails, no transcription data
**Cause**: macOS requires explicit Screen Recording permission for ScreenCaptureKit
**Solution**: System Settings → Privacy & Security → Screen Recording → enable Meeting Copilot. Must restart app after granting.
**Pattern**: `app/MeetingCopilot/Core/`

### 6. Finder-Launched .app Has Minimal PATH
**Symptom**: `node` command not found when running from `/Applications`
**Cause**: Apps launched from Finder/Spotlight get a stripped PATH without `/opt/homebrew/bin`
**Solution**: `ProcessSupervisor.processEnvironment()` injects homebrew paths before launching child processes
**Pattern**: `app/MeetingCopilot/Sources/Core/Process/ProcessSupervisor.swift:61-70`

### 11. WKWebView Needs Health Polling Before Loading Localhost
**Symptom**: Blank white panel on app launch
**Cause**: WKWebView loads `/present` before the Node server finishes starting. Failed navigation shows blank page, `reload()` does nothing after failed provisional navigation.
**Solution**: `WebDashboardView.Coordinator.loadWhenReady()` polls `/health` until 200, then loads. Retries on navigation failure with `load(URLRequest(...))` not `reload()`.
**Pattern**: `app/MeetingCopilot/Sources/Features/WebPanel/WebDashboardView.swift`

### 12. ScreenCaptureKit Silent Frames — ARK.driver in coreaudiod (Applied Workaround)
**Symptom**: Meeting-audio transcript is entirely whisper's silence hallucinations (`you`, `(bell dings)`), while mic transcript is normal. `[Audio] Chunk received … source: meeting` arrives at full cadence with the right byte count. `[AudioCapture] meeting peak=0.0000` every single second in `~/.meeting-copilot/app.log`.
**Root cause** (confirmed cross-app 2026-04-21; affects notes4chris too, i.e. anything using `SCStream`): **Rogue Amoeba's `ARK.driver` has loaded inside `coreaudiod`**. Once ARK is in the HAL graph, a display-scoped `SCContentFilter(display:excludingApplications:[])` returns valid-sized buffers full of zeros because the audio has already been tapped upstream. Confirm with:
```
sudo sample coreaudiod 5 2>&1 | grep -i ARK.driver
```
(non-empty grep = ARK is loaded). Also check `kextstat 2>/dev/null | grep -iE "ARK|ACE"` and `launchctl list | grep rogueamoeba`. Bluetooth output (AirPods) and aggregate/virtual devices (BlackHole, Muse, ZoomAudioDevice) also trigger the same display-filter silence path on macOS 14.x.
**Solution** (applied): Switched `SCContentFilter` to the per-app form: `SCContentFilter(display: display, including: capturedApps, exceptingWindows: [])`, where `capturedApps = content.applications.filter { $0.processID != ownPid }`. This taps per-app audio directly rather than the display's mix, bypassing the ARK interference. Diagnostics are mandatory — `[AudioCapture] meeting peak=…` is logged per second and the output device is logged at stream start, so the next incident is diagnosable in one grep.
**Pattern**: `app/MeetingCopilot/Sources/Core/Audio/AudioCaptureManager.swift:167-225` (filter + per-second peak log + device snapshot)

### 15. Diagnostics Go Missing: `fputs(stderr)` ≠ `~/.meeting-copilot/app.log`
**Symptom**: Swift-side `fputs("…", stderr)` lines never appear in `~/.meeting-copilot/app.log` even though "stderr is captured" seems plausible.
**Cause**: `app.log` is written only by the `appLog(_:)` function in `SessionManager.swift`, which calls `FileHandle.seekToEndOfFile()` directly. Nothing redirects the Swift process's stderr to that file — stderr goes to the launchd-backed system log instead. Child processes (node server, whisper) also write to `server.log` directly, not via `app.log`.
**Solution**: All diagnostic logging from the Swift side must use `appLog("…")` (free function, globally accessible). Reserve `fputs(stderr)` for absolute last-resort fallbacks (e.g. `NotificationManager` failure path).
**Pattern**: `app/MeetingCopilot/Sources/Core/Session/SessionManager.swift:6-17` (appLog definition).

### 16. Silero VAD Model Required; whisper-cpp Version Gate
**Symptom**: Transcript panel shows lots of "you"/"[ Silence ]"/"[typing sounds]" hallucinations on silent audio, AND chunks on sparse-speech audio take as long to transcribe as chunks on fully-spoken audio.
**Cause**: Silero VAD (`ggml-silero-v5.1.2.bin`) trims silent regions INSIDE `whisper_full()` before decoding. Without it, whisper runs the decoder on silence and emits hallucinations (and the text filter catches them after the fact). The flag `--vad-model` was added in a recent whisper-cpp release; older Homebrew installs reject it.
**Solution** (applied): Model is downloaded by `scripts/setup.sh` into `~/.meeting-copilot/models/`, bundled by `scripts/build-app.sh` into `Contents/Resources/models/`, and passed to whisper-server via `--vad --vad-model <path>`. Both `scripts/start.sh` and `ProcessSupervisor.launchWhisper()` first check `whisper-server --help` for `--vad-model`; if absent, they log a loud warning and launch without VAD (graceful degrade — text-level hallucination filter still catches residuals).
**Pattern**: `scripts/start.sh:46-76`, `app/MeetingCopilot/Sources/Core/Process/ProcessSupervisor.swift:79-120` (vadModelPath + whisperSupportsVAD), `scripts/build-app.sh:153-162` (bundling).

### 18. AVAudioEngine Input Device-Change Crashes — installTap NSException → SIGABRT
**Symptom**: App aborts mid-session (SIGABRT, std::terminate from `_dispatch_main_queue_drain`) right after a route change — most reliably when AirPods (re)connect or you switch the default input. Crash report stack:
```
AVAE_RaiseException
AVAudioIONodeImpl::SetOutputFormat
-[AVAudioNode installTapOnBus:bufferSize:format:]
AudioCaptureManager.startMicrophoneCapture()
AudioCaptureManager.handleInputDeviceChange()
HALPropertyListener::Call
```
**Root cause**: HAL property listener fires on the main queue when `kAudioHardwarePropertyDefaultInputDevice` changes. The handler tore down the engine and immediately called `startMicrophoneCapture()`, which read `inputNode.inputFormat(forBus: 0)` and passed it back into `installTap(onBus:0,…,format:capturedFormat)`. During the transient window of a device flip the bus's format is mid-update, so the format we read doesn't match what `installTap` actually accepts — AVFoundation raises an Obj-C `NSException`. Swift cannot catch Obj-C exceptions with `do/try`, so it bubbles to `std::terminate` and the process aborts. ProcessSupervisor + the WS clients all die with it; whisper-server is left as an orphan on :8078.
**Solution** (applied 2026-04-22): Five-part hardening in `AudioCaptureManager.swift`, all gated by gotcha #15's `appLog`.
  1. Tiny Obj-C bridge target (`ObjCExceptionBridge/`) exposes `+catching:error:` so Swift can catch `NSException`. Imported as `try ObjCExceptionBridge.catching { … }` (renamed from `tryBlock` because Swift's importer would force backticks around `try`).
  2. `installTap` is now called with `format: nil` so AVAudioEngine uses the bus's *actual* current format (the documented robust pattern). The `AVAudioConverter` is rebuilt lazily inside the tap closure when `buffer.format` changes — handles devices whose native format changes mid-stream.
  3. `installTap` and the engine teardown are both wrapped in `ObjCExceptionBridge.catching` as a safety net for other malformed states (no input device, wedged engine).
  4. HAL listener events are debounced — `handleInputDeviceChange` schedules a single `DispatchWorkItem` 350ms in the future and cancels any prior one, coalescing the 3-5 events AirPods reconnects fire in ≤100ms. The work item is also cancelled in `stopCapture()` so it can never resurrect the engine after teardown.
  5. Failed restarts retry up to 3× with exponential backoff (200/400/800ms). If all retries fail, `onDeviceChangeError?()` surfaces a notification but the meeting keeps going (SCK / meeting audio is independent).
**Verification**: After applying, manually unplug/replug the input device (or AirPods reconnect) mid-session and confirm `[AudioCapture] mic restarted successfully after device change` appears in `~/.meeting-copilot/app.log`.
**Pattern**: `app/MeetingCopilot/Sources/Core/Audio/AudioCaptureManager.swift` (the entire mic path); `app/MeetingCopilot/ObjCExceptionBridge/` (bridge target); `app/MeetingCopilot/Package.swift` (target wiring).

### 19. Silero VAD Metal Graph Aborts on Pre-M5 Apple Silicon
**Symptom**: Starting real VAD processing aborts the entire Swift process in
`ggml_backend_sched_buffer_supported` with a message about a tensor allocated in
a Metal buffer that cannot run the operation. Because whisper.cpp aborts instead
of returning an error, Swift cannot recover or fall back.
**Cause**: whisper.cpp 1.8.3 can build an invalid mixed Metal/CPU graph for the
Silero VAD on Apple Silicon without the newer tensor API (confirmed on M2 Max).
The VAD model is only about 0.88 MB, so GPU setup provides no useful latency
benefit.
**Solution**: `VADProbe` defaults `useGPU` to `false`. Keep it on CPU unless a
new whisper.cpp release is explicitly soak-tested on every supported Mac tier.
Run the opt-in `RealAudioVADTests` against a private recording before changing
this default.
**Pattern**: `app/MeetingCopilot/Sources/Core/Audio/VADProbe.swift`,
`app/MeetingCopilot/Tests/RealAudioVADTests.swift`.

### 20. Phone / FaceTime Calls Are Invisible to ScreenCaptureKit — Meeting Track Is a Core Audio Process Tap
**Symptom**: On an iPhone call handed off to the Mac, or a FaceTime call, only your side is transcribed: `meeting peak=0.0000` for the whole call while `mic peak` moves.
**Cause**: The remote party is played by system daemons, not an app: `avconferenced` (confirmed on a live Continuity call, 2026-09-21, macOS 14.5, AirPods) and `callservicesd`. `SCShareableContent.applications` never lists them, so the per-app SCK filter (#12's workaround) cannot include them. Apple does not block this: nothing in the SDK headers, entitlements, or sandbox profiles excludes call audio, and the only gate is the System Audio Recording check (`kTCCServiceAudioCapture`) on the capturing app.
**Solution** (applied 2026-09-21): `SystemAudioTap` — `CATapDescription(monoGlobalTapButExcludeProcesses: [own process])`, `.unmuted`, a private **tap-only** aggregate device, IOProc → `AVAudioConverter` → 16 kHz mono → the same sink SCK uses (`ingestMeetingSamples`). It is the default backend; SCK is the automatic fallback when the tap fails to start or macOS is older than 14.2.
**Landmines**:
- **Tap-only aggregate — never add the output device as a subdevice.** A subdevice that has input streams (headsets, the Teams/Zoom virtual devices) puts its mic in the IOProc's buffer list ahead of the tap, i.e. your voice on the meeting track. Measured: buffers `[2ch + 1ch]` with ZoomAudioDevice as subdevice, `[1ch]` tap-only.
- **`.unmuted` only.** `.mutedWhenTapped` on `avconferenced` mutes the call itself and makes the remote party hear themselves (FineTune #113).
- **A missing `NSAudioCaptureUsageDescription` means silent zeros, `noErr`, and no prompt.** `verify-app.sh` refuses a bundle without it. A *denied* grant looks identical and no API reads it, so the 25 s all-zero watchdog names the permission when the tap is the backend.
- **The grant is keyed to the code signature.** The Developer ID build persists across rebuilds; an ad-hoc build re-prompts every time (seen with the CallTapProbe spike).
- **AirPods drop to a call sample rate without the default output device changing** (tap callbacks fell 86/s → 47/s when the call connected). The tap re-reads the aggregate's nominal rate every second and snaps to the measured rate after two consecutive >25% mismatches — grep app.log for `[SystemAudioTap] reported rate changed` / `RATE MISMATCH`.
- `AudioDeviceStart` blocks while the first-run permission prompt is up, so `start()` runs off the main thread.
- macOS 26.0 / 26.0.1 had an Apple bug that silenced FaceTime/Phone capture (fixed in 26.1).
- On laptop speakers the mic also hears the remote party, so their lines land on both tracks (`dedup.ts` only trims chunk-boundary overlap). Headphones for calls.
**Rollback**: `defaults write com.christopherrobinson.meeting-copilot meetingAudioSource sck` (next session), or launch with `MC_MEETING_AUDIO=sck`.
**Pattern**: `app/MeetingCopilot/Sources/Core/Audio/SystemAudioTap.swift`, `AudioCaptureManager.startMeetingAudioCapture()`, `app/MeetingCopilot/Tests/SystemAudioTapTests.swift`.

### 23. Swift's `.iso8601` Rejects the Server's Milliseconds — Messages Silently Dropped
**Symptom**: The app's word count stays 0, suggestion banners (Approve/Dismiss) never appear, and the menu bar's Copilot list stays empty, while the dashboard shows everything. Nothing in `app.log`.
**Cause**: The server stamps dates with JS `toISOString()`, which always carries milliseconds (`…05.123Z`). `JSONDecoder`'s `.iso8601` strategy rejects fractional seconds, so every `transcript.update` and `action.suggested` threw, and the failure was a `print` to stderr, which never reaches `app.log` (#15). Two more of the same kind: `ActionType` had no `fast-research` (the default suggested type) or `review`, and an `html` artifact failed `action.status`, leaving a finished action "running".
**Solution** (applied 2026-09-22): `JSONDecoder.copilotDecoder` takes ISO with or without milliseconds, and epoch ms. `ActionType` falls back to `.other`, `action.status` decodes its `result` with `try?` so the state always lands, and decode failures go to `appLog`. Behaviour that was designed but dormant is now live: suggestion banners fire when the panel isn't frontmost, and session end waits (60 s grace at most) for running actions.
**Check**: `Tests/ServerMessageTests.swift` decodes real wire payloads with the app's own decoder, never a bare `JSONDecoder()`. With the old strategy it fails 4 of 8 (verified). A new server message or field the app reads gets a real-payload case there.
**Pattern**: `app/MeetingCopilot/Sources/Core/Network/WebSocketClient.swift` (`copilotDecoder`), `Models/ActionSuggestion.swift`, `Models/Messages.swift`.

### 28. The Mic Engine Stops Mid-Meeting on a Configuration Change, Silently
**Symptom**: Only the other side is transcribed. `mic peak=` lines stop partway through the session with no `Input device changed` line and no warning; the server gets no `source: mic` chunks.
**Cause**: AVAudioEngine stops itself when the audio configuration changes under it (AirPods renegotiating their call profile, a sample-rate change) and posts `AVAudioEngineConfigurationChange`. Nothing listened for it, and the watchdog only judged the *first* buffer, so one early buffer made the mic healthy for the rest of the meeting. Seen 2026-09-25: AirPods mic at 24 kHz stopped 28 s in, with the process tap starting at the same time.
**Solution** (applied 2026-09-25): an observer per engine schedules the debounced mic restart when the engine has stopped (a running one is left alone, so a fresh engine's own notification can't loop). The watchdog also treats 5 s without a buffer, after any were delivered, as dead, with the same 2-restart ladder, earned back after 30 s of delivery. Log lines: `mic engine configuration changed`, `WATCHDOG mic stalled`.
**Hardening (2026-09-25, same day), modelled on CXNotes: judge by the audio, restart in place, fail loudly.**
- **The mic is pinned to the built-in mic** (`MicDevicePicker`), not the system default. The default was the AirPods mic, the one that died; CXNotes, pinned to the built-in mic, recorded the same call cleanly. Falls back to the default when there is no built-in mic (lid closed). Change it with `defaults write com.christopherrobinson.meeting-copilot micDevice default|builtin|"<exact name>"` or `MC_MIC_DEVICE`. A pinned mic ignores default-input changes.
- **Exact-zero buffers for 15 s count as dead** (a working mic's noise floor is never exact zero). After the 2-restart ladder the watchdog keeps retrying every 30 s, never gives up, and clears its alarm on recovery.
- **A second watchdog in the server** (`capture/track-watch.ts`) judges the 100 ms frames that actually arrive: mic `stalled` (no frames for 10 s while the meeting track streams) or `silent` (exact zeros for 15 s). It broadcasts `capture.health`, which shows a red dashboard banner with **Restart mic** (→ `capture.restartMic` → the app) and tells the app, which restarts the mic at once.
- **Loud warnings:** either watchdog sets `SessionManager.micDead`, which swaps the menu bar's REC for a yellow **NO MIC** and posts a notification with sound that ignores the panel-in-front gate. Both clear themselves when audio returns.
**Check**: `Tests/CaptureHealthTests.swift` (`testMicThatStopsMidSessionIsCaught`, `testMicDeliveringOnlyExactZerosIsCaught`), `Tests/MicDevicePickerTests.swift`, `Tests/ServerMessageTests.swift` (capture messages), `server/src/__tests__/track-watch.test.ts`. End to end (2026-09-25): a fake app on a second server stopped mic frames; `capture.health` flagged the mic at exactly 10 s, the banner painted (screenshot), Restart mic reached the app, and the recovery cleared it.
**Workaround on an old build**: switch the input device in System Settings → Sound; the device-change listener restarts the mic.
**Pattern**: `app/MeetingCopilot/Sources/Core/Audio/AudioCaptureManager.swift` (`micVerdict`, `checkCaptureHealth`, `engineConfigObserver`, `pinMicrophone`), `Audio/MicDevicePicker.swift`, `server/src/capture/track-watch.ts`, `server/src/present/index.ts` (`capShowHealth`).

### 31. A Process Tap Delivers Nothing While No Process Makes Sound
**Symptom**: The capture self-test (`scripts/capture-selftest.sh`) reports `meeting 0 buffers` while the mic is fine. It looks exactly like a dead tap, and on 2026-10-02 it was first misread as a launch-time or post-update stall.
**Cause**: A Core Audio process tap's aggregate runs its IOProc only while some tapped process is producing audio. In a quiet room it delivers no buffers at all, not zero-filled ones. Measured: 0 buffers in 20 s silent; the first within 0.3 s once a sound played. In a meeting this never shows, because the meeting app streams audio (silence included) the whole time.
**Solution**: Anything that judges the meeting track without a meeting must make sound itself. `capture-selftest.sh` plays a 7 kHz tone at -50 dBFS: inaudible in practice, below the 8 kHz the 16 kHz track keeps, and non-zero on the tap. (19 kHz was tried first. The resampler filters it to a 0.0001 peak, which is too close to zero to trust.)
**Check**: the self-test requires meeting non-zero buffers while the tone plays, and `ship.sh` runs it before and after install.
**Pattern**: `scripts/capture-selftest.sh`, `app/MeetingCopilot/Sources/Core/Audio/CaptureSelfTest.swift`.

### 34. Releasing an AVAudioEngine Can Deadlock Inside Core Audio — Never Touch the Mic Engine on the Main Thread
**Symptom**: The whole app freezes (dashboard, menu bar, Stop) right after a mic restart, typically when AirPods leave call mode as a call ends. app.log stops at `mic restarted successfully` except for per-second `meeting peak=` lines; the server stays healthy.
**Cause**: Seen 2026-10-02 (`sample` of the hung app): the main thread, in a watchdog restart, was in `-[AVAudioEngine dealloc]` → `AudioComponentInstanceDispose`, spinning in Core Audio's object table, while the HAL listener thread was in `AudioConverterDispose` for the AirPods' format change (24 → 48 kHz), blocked on that table's mutex. Each waited on the other. Apple's lock; no app-side ordering avoids it.
**Solution** (applied 2026-10-02): every engine build, start, stop and release runs on `micQueue` (`AudioCaptureManager.openMic` / `closeMic` / `tearDown`), and results are applied on main by generation number. An open that has not answered in `micOpTimeoutSec` (8 s) fails with `.microphoneStuck`, its queue is abandoned for a fresh one (at most 4), and its late engine is torn down, never applied. The watchdog's restart ladder carries on as before.
**Check**: `Tests/MicEngineQueueTests.swift` hangs a fake engine factory forever and requires the main thread to keep running, the next open to succeed on a fresh queue, and the late engine to be discarded.
**Also**: a pinned mic that will not start now falls back to the system default (`MicDevicePicker.attempts`): the built-in mic refused to start (`-10868`, `InitializeActiveNodesInInputChain`) while AirPods were in a call at 24 kHz, and with no second attempt the session never began. The mic choice is in the dashboard's Settings (the app's bridge: `listMics` / `setMic`).
**Pattern**: `app/MeetingCopilot/Sources/Core/Audio/AudioCaptureManager.swift` (`openMic`), `Audio/MicDevicePicker.swift` (`attempts`, `choices`).

### 35. A Pinned Mic That Fails in a Call Loops Restarts; an Unbounded Core Audio Start Leaves Start Stuck in Priming
**Symptom** (2026-10-07, AirPods in a Zoom call, mic pinned to the built-in): Start failed once with `microphoneUnavailable`; the second Start ran but app.log shows `mic pinned to "MacBook Pro Microphone"` → `-10868` → `falling back to the system default` → `mic engine configuration changed and engine stopped` every 1-2 s, then `mic engine stuck in Core Audio … abandoned its thread`; the third Start logged `VAD emitters active` and nothing more, and every later click was `startSessionFromWeb ignored — state=priming` with nothing on screen. Only a relaunch cleared it.
**Cause**: three in a row. (1) The session's first mic open had no retry, and both devices returned -10868 for a moment while the AirPods went into call mode. (2) Every restart re-read the preference, so it tried the built-in mic first again; that attempt, then the fallback, kept the AirPods renegotiating, which stopped the engine, which restarted it. (3) The process tap's `AudioDeviceStart` (and ScreenCaptureKit's start) had no timeout, and with a mic thread already stuck in Core Audio it never returned.
**Solution** (applied 2026-10-07): `openMicForStart` retries a plain failure twice (0.5 s, 1 s); `micFallbackForSession` keeps restarts on the system default once the pinned mic has failed in that session (cleared by `stopCapture`); `boundedStart` caps the tap and ScreenCaptureKit starts at `meetingStartTimeoutSec` (10 s), so a stuck tap falls back to ScreenCaptureKit, a stuck ScreenCaptureKit fails the Start with `meetingAudioStuck` and rolls back to idle, and a start that answers late is stopped. A Start click during priming now says "Still starting audio".
**Check**: `Tests/MicEngineQueueTests.swift` (`testAFallbackToTheDefaultSticksForTheSession`, `testTheFirstOpenRetriesAPlainFailure`, `testAMeetingAudioStartThatNeverAnswersTimesOutAndIsUndoneLate`).
**Pattern**: `app/MeetingCopilot/Sources/Core/Audio/AudioCaptureManager.swift` (`boundedStart`, `openMicForStart`, `micFallbackForSession`), `Session/SessionManager.swift` (`startSessionFromWeb`).

### 39. An All-Zero Meeting Track Is a Quiet Call or a Dead Tap — Only a Tone Can Tell
**Symptom**: "No meeting audio detected" during a call that is fine (2026-11-24), or the same single warning and no repair when the tap really is dead.
**Cause**: Nobody speaking and a denied or wedged tap both deliver buffers of exact zeros. The watchdog warned once in either case.
**Solution**: `MeetingSilenceWatch`. After 25 s of zeros (60 s once sound has been heard) it plays the inaudible test tone. Heard: the call is quiet, say nothing, ask again in 2 min. Not heard: rebuild the tap and ask again; still nothing: warn once and retry every minute. `ToneMask` blanks the tone before transcription, the level bars and the paused-meeting alert see it.
**Landmines**: it only acts while buffers arrive. With none, no process is playing (#31), and a tone could wake or switch the AirPods. ScreenCaptureKit's per-app filter cannot hear `afplay`, so that backend still just warns. If the tone cannot be played, silence proves nothing: warn, never rebuild.
**Check**: `Tests/MeetingSilenceWatchTests.swift`; grep app.log for `WATCHDOG test tone`.
**Pattern**: `app/MeetingCopilot/Sources/Core/Audio/MeetingSilenceWatch.swift`, `TestTone.swift`, `AudioCaptureManager.perform(_:)`.
