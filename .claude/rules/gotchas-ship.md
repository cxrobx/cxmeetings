---
paths:
  - "scripts/**"
  - "server/e2e/**"
  - "server/package.json"
  - "app/MeetingCopilot/Package.swift"
  - "docs/updates.md"
---

# Build and Ship Gotchas

Index of every gotcha: `gotchas.md`. Numbers are permanent; code comments cite them.

### 2. whisper-server Must Be Running Before Server Start
**Symptom**: Transcription endpoint returns errors, no transcript output
**Cause**: Server assumes whisper-server is available at startup; no automatic retry/discovery
**Solution**: Run `./scripts/start.sh` which launches whisper-server first, or start manually before `npm run dev`
**Pattern**: `scripts/start.sh`

### 14. Native-Module ABI Mismatch Between Build and Runtime Node ~~SUPERSEDED~~
**Superseded 2026-10-02 (T230):** the app ships its own Node (`Contents/Resources/node`, pinned by `scripts/fetch-node.sh`), and that one binary builds the server, runs `npm test`, the e2e gate and the app, so build and runtime cannot disagree. `verify-app.sh` checks the bundled Node matches the pin and loads `better-sqlite3`. The dev tree's `server/node_modules` is built for the pinned Node 24 (ABI 137) now: run tests and scripts under it (`PATH="$(dirname "$(scripts/fetch-node.sh)"):$PATH"`), not under `/usr/local/bin/node` (Node 20). The history below is kept for the class.
**Symptom**: Start Session fails silently; `server.log` shows `WS/TCP Handler error: NODE_MODULE_VERSION 137 … requires 115` with `better_sqlite3.node` in the stack. Every `session.start` throws in `new Database()` before the session is created, which also breaks anything downstream (extraction, agenda tracker) that depended on that session.
**Cause**: `./scripts/build-app.sh` ran `npm ci` using the shell's default Node (e.g. nvm's v24, ABI 137), but `ProcessSupervisor` spawns the server with PATH prepended to include `/opt/homebrew/bin:/usr/local/bin`, where `node` is v20 (ABI 115). The compiled `better-sqlite3.node` is an older-Node binary from the build shell's perspective; at runtime the older Node refuses to load it.
**Solution**: `build-app.sh` now pins `PATH` to the first existing Node in `/opt/homebrew/bin` → `/usr/local/bin` (the same resolution order `ProcessSupervisor` uses), then verifies the native module loads under that runtime Node with `node -e "require('…/better-sqlite3')"` before the bundle is considered good. If it doesn't, the build aborts with a clear rebuild hint instead of shipping a broken bundle.
**Pattern**: `scripts/build-app.sh:11-40` (Node pin + sanity check).

### 30. Playwright Newer Than 1.61 Cannot Drive WebKit on macOS 14 — the Ship Gate Breaks
**Symptom**: `npm run e2e` (so `ship.sh` step 3) fails every spec with `browserContext.newPage: Protocol error (Page.overrideSetting): Unknown setting: PushAPIEnabled` (1.63), or hangs at `newPage` until the test timeout (1.62). The server and seed are fine.
**Cause**: Playwright no longer builds WebKit for macOS 14. On mac14 every version from 1.59 on uses a frozen build (revision 2251, `webkit_mac14_arm64_special-2251` in `~/Library/Caches/ms-playwright`), and from 1.62 the driver expects settings that build does not have. Measured 2026-09-25: 1.59.1 and 1.61.1 work; 1.62.1 and 1.63.0 do not.
**Solution**: `@playwright/test` is pinned exact to **1.61.1** in `server/package.json`. Do not bump it (`npm update`, `npm audit fix --force`) while this Mac is on macOS 14. After macOS 15+, move to the latest and confirm with `npm run e2e`.
**Check**: the gate itself. A broken driver fails all six specs, so it can never pass silently.
**Pattern**: `server/package.json`, `server/e2e/playwright.config.ts`.

### 32. A Newly Signed whisper Build Compiles Its Metal Shaders Once Before the First Capture
**Symptom**: The first capture after installing a build whose whisper libraries were re-signed starts about 10 s late: `[VADProbe] loaded` follows the session start by 10 s instead of under 1.
**Cause**: The VAD (libwhisper + ggml) compiles ggml's embedded Metal library the first time a newly signed copy loads it (`ggml_metal_library_init: loaded in 10.430 sec`). Capture starts only after the VAD loads. The compiled result is cached per copy, so the second run is instant. Since T230, `build-app.sh` re-signs the whisper dylibs with the hardened runtime, so the first install of that signature pays it once.
**Solution**: `ship.sh` runs the capture self-test on the installed copy right after install, which pays it then, not at the next meeting's start. A Sparkle update whose whisper libraries are unchanged did not pay it (measured on 0.1.91 to 0.1.92). One that upgrades whisper-cpp will, on the first meeting after the update.
**Pattern**: `scripts/ship.sh` (post-install self-test), `AudioCaptureManager.startCapture` (VAD before capture).

### 36. `ship.sh` Fails `MicEngineQueueTests` When coreaudiod Is Wedged; the e2e Gate Needs Playwright's WebKit
**Symptom**: Step 1 of `ship.sh` fails `testAFallbackToTheDefaultSticksForTheSession`: `Asynchronous wait failed … "opened"`, then `XCTAssertEqual failed: ("1") is not equal to ("2")`, then `Fatal error: Index out of range`, and the test process dies. It fails every time, including run on its own. The code had not changed in seven weeks. Seen 2026-11-25 on the laptop, 4 days up, with `coreaudiod` at 44% CPU while Meeting Copilot was not running.
**Cause**: the test's second `openMic` tears down the first engine on `micQueue`, and that release never returned inside Core Audio (the class in #34, reached here by a sick system daemon rather than by the app). The factory therefore ran once, not twice. Building an engine was fine: `testTheEngineIsBuiltOffTheMainThread` passed the whole time. The installed app is exposed to the same hang, so a meeting on that Mac could freeze its mic.
**Solution**: restart coreaudiod, then ship. One thing went wrong: `sudo -n /usr/bin/pkill -x coreaudiod` over SSH (passwordless on the laptop) made the tests pass over SSH, but they still failed inside the Aqua ship job until Chris ran `sudo killall coreaudiod` at the laptop. Why is not understood. If the over-SSH restart doesn't clear it, ask him to run it there. Check first that no call is live (`pgrep -x CptHost` for Zoom), because a restart drops all audio for a second or two.
**Also**: step 3 (the e2e gate) fails at once with `Playwright's WebKit is not installed` when `~/Library/Caches/ms-playwright` has been emptied. Fix: `cd server && npx playwright install webkit` under the pinned Node. On macOS 26 it installs `webkit-2311`; #30's frozen build is for macOS 14 only.
**Pattern**: `app/MeetingCopilot/Tests/MicEngineQueueTests.swift`, `server/e2e/harness.ts` (the WebKit check).
