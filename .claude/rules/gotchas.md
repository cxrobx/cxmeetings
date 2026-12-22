# Known Gotchas

The index only. Full entries load by themselves with the files they concern; read one directly when you need it sooner. All in `.claude/rules/`: **app** = `gotchas-app.md`, **server** = `gotchas-server.md`, **ship** = `gotchas-ship.md` (— = no entry beyond the title).
Server down, zombie processes, silent audio, failing workers: `docs/recovery-playbook.md`.

| # | Issue | File |
|---|-------|------|
| 1 | ScreenCaptureKit permissions | app |
| 2 | whisper-server must be running | ship |
| 3 | Large index.ts monolith (partially addressed) | server |
| 4 | TranscriptSegment.timestamp is epoch-ms | server |
| 5 | TranscriptSegment.duration is whisper latency | server |
| 6 | Finder-launched .app has minimal PATH | app |
| 7 | Preflight check endpoint exists | — |
| 8 | JSONL writes use O_APPEND for atomicity | — |
| 9 | Claude CLI JSON output has escape sequences | server |
| 10 | Claude CLI has no --max-tokens flag | server |
| 11 | WKWebView needs health polling before load | app |
| 12 | ScreenCaptureKit silent frames — ARK.driver in coreaudiod | app |
| 13 | Claude CLI at `~/.local/bin` not on bundle's PATH | server |
| 14 | ~~Native-module ABI mismatch between build and runtime Node~~ (superseded: the app ships its own pinned Node) | ship |
| 15 | Bundle PATH and app.log vs stderr — diagnostics go missing | app |
| 16 | Silero VAD model required for silence handling + latency; whisper-cpp version gate | app |
| 17 | TranscriptSegment.duration is deprecated — use audioDurationSec / transcriptionLatencyMs | server |
| 18 | AVAudioEngine input device-change crashes — installTap NSException → SIGABRT | app |
| 19 | Silero VAD Metal graph aborts on pre-M5 Apple Silicon | app |
| 20 | Phone / FaceTime calls invisible to ScreenCaptureKit — meeting track is a Core Audio process tap | app |
| 21 | gpt-6-luna writes past its JSON object — parse the first complete object | server |
| 22 | Dashboard JS lives in a TS template literal — escapes decode twice | server |
| 23 | Swift's `.iso8601` rejects the server's milliseconds — messages silently dropped | app |
| 24 | Dashboard JS is one scope — a second `var` silently replaces the first | server |
| 25 | The title bar doesn't drag the panel — the page does (`data-drag-region`) | server |
| 26 | Grok's stream restates the whole utterance — lines double unless compared by words | server |
| 27 | A popover inside the sticky evidence tab bar hit-tests but never paints | server |
| 28 | The mic engine stops mid-meeting on a configuration change, silently | app |
| 29 | An aborted OpenAI stream ends quietly: it looks finished and reports no usage | server |
| 30 | Playwright newer than 1.61 cannot drive WebKit on macOS 14 — the ship gate breaks | ship |
| 31 | A process tap delivers nothing while no process makes sound | app |
| 32 | A newly signed whisper build compiles its Metal shaders once (~10 s) before the first capture | ship |
| 33 | better-sqlite3 below 13 aborts Node 24.19+ when GC frees a statement — the server dies silently | server |
| 34 | Releasing an AVAudioEngine can deadlock inside Core Audio — never touch the mic engine on the main thread | app |
| 35 | A pinned mic that fails in a call loops restarts; an unbounded Core Audio start leaves Start stuck in priming | app |
| 36 | `ship.sh` fails `MicEngineQueueTests` when the Mac's coreaudiod is wedged; the e2e gate needs Playwright's WebKit in the cache | ship |
| 37 | OpenAI's own spend limit is invisible to the session budget — one refusal moves every lane to the subscription | server |
| 38 | The agenda model un-checks what was covered — merge its answers, never copy them | server |
| 39 | An all-zero meeting track is a quiet call or a dead tap — only a tone can tell | app |

## Lifecycle Management

- **SUPERSEDED**: When a gotcha is resolved, mark it: `## #N: [Title] ~~SUPERSEDED~~`
- **Merging**: If two gotchas describe same root cause, merge and note consolidated numbers
- **Pruning**: Prune SUPERSEDED entries older than 90 days
- **New entry**: The next number, in the file whose paths it concerns, plus a row here
- **Numbering**: Original numbers are permanent — gaps are intentional. Never renumber.
