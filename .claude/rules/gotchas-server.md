---
paths:
  - "server/**"
---

# Server and Dashboard Gotchas

Index of every gotcha: `gotchas.md`. Numbers are permanent; code comments cite them.

### 3. server/src/index.ts Is a ~20KB Monolith (Partially Addressed)
**Symptom**: Difficult to navigate, large diffs, merge conflicts
**Cause**: MVP development concentrated logic in single entry point
**Solution**: WS connection handlers were deduplicated into `handleWsConnection()`. Further extraction to `src/routes/`, `src/websocket.ts` still recommended.
**Pattern**: `server/src/index.ts`

### 4. TranscriptSegment.timestamp Is Epoch Milliseconds, Not Relative Seconds
**Symptom**: Shared transcript produces absurd timestamps (millions of hours) in companion outputs
**Cause**: `segment.timestamp` is `Date.now()` (epoch-ms). Consumers expecting relative seconds get garbage.
**Solution**: `shared.ts` converts to session-relative seconds: `(segment.timestamp - sessionStartMs) / 1000`
**Pattern**: `server/src/session/shared.ts:85-86`

### 5. TranscriptSegment.duration Is Whisper Processing Latency, Not Audio Length
**Symptom**: CSV `end` timestamps nearly identical to `start` (sub-second segments)
**Cause**: `segment.duration` is how long whisper took to process (~0.5-2s), not the audio chunk length (10s)
**Solution**: `shared.ts` uses `CHUNK_DURATION_SECONDS = 10` instead of `segment.duration`
**Pattern**: `server/src/session/shared.ts:78`

### 9. Claude CLI `--output-format json` Has Terminal Escape Sequences
**Symptom**: Raw JSON blob `{"type":"result",...}` appears in worker output cards
**Cause**: CLI wraps output in OSC escape sequences (`\x1b]0;...\x1b\`) that break `JSON.parse`. Also, `result` field is empty string on `error_max_turns`.
**Solution**: Strip escapes with `/\x1b\].*?(?:\x07|\x1b\\)/gs`, find JSON by `indexOf('{')`/`lastIndexOf('}')`, treat empty `result` as fallback.
**Pattern**: `server/src/claude-cli.ts:62-85`

### 10. Claude CLI Has No `--max-tokens` Flag
**Symptom**: Every intelligence eval silently fails with "unknown option '--max-tokens'"
**Cause**: `--max-tokens` is an API parameter, not a CLI flag. CLI uses `--max-budget-usd` for cost control.
**Solution**: Removed `--max-tokens` from `claudeChat()` args.
**Pattern**: `server/src/claude-cli.ts:31`

### 13. Claude CLI Lives at `~/.local/bin/claude`, Not on Bundle's Injected PATH
**Symptom**: Agenda extraction (`/agenda/extract`) returns 502 "Extraction failed — try again or edit manually". Worker cards that call the CLI silently fail. No helpful trace in `server.log` — `execFile` throws `ENOENT` before anything is logged.
**Cause**: `ProcessSupervisor.processEnvironment()` injects `/opt/homebrew/bin`, `/opt/homebrew/sbin`, `/usr/local/bin` into PATH before spawning the server. The Claude CLI is installed via `npm -g` into `~/.local/bin/claude`, which is not on that list. `execFile('claude', …)` resolves via PATH and returns ENOENT.
**Solution**: Two prongs.
  1. `processEnvironment()` now also appends `~/.local/bin` and every `~/.nvm/versions/node/*/bin` directory (globbed at startup) so CLIs installed via npm / nvm remain discoverable after Node version changes.
  2. `extractAgendaItemsFromNotes` prefers the direct Anthropic API via `anthropicTriageJson` when `ANTHROPIC_API_KEY` is set — same path the agenda-eval loop already uses — falling back to the CLI only when no key is present. Sidesteps PATH issues entirely.
**Pattern**: `app/MeetingCopilot/Sources/Core/Process/ProcessSupervisor.swift:69-105` (PATH injection), `server/src/intelligence/agenda.ts:830-900` (API-first extract).

### 17. TranscriptSegment.duration Is Deprecated (v2)
**Symptom**: Code reads `segment.duration` and gets inconsistent values — sometimes audio length (seconds), sometimes whisper latency (ms).
**Cause**: Historical conflation — `server/src/transcription/index.ts` wrote whisper latency into `duration`, but `shared.ts` and UI treated it as audio seconds.
**Solution** (applied): Split into two explicit fields — `audioDurationSec` (real audio length in seconds) and `transcriptionLatencyMs` (provider processing time in milliseconds). `duration` kept as alias of `audioDurationSec` during v2 rollout; remove after Swift decoder + any external consumers migrate.
**Pattern**: `server/src/transcription/types.ts`, `app/MeetingCopilot/Sources/Models/TranscriptSegment.swift`.

### 21. gpt-6-luna Writes Past Its JSON Object — Parse the First Complete Object
**Symptom**: A live lane silently loses answers: triage returns `Failed to parse triage response` (read as *not actionable*), the coach or an agenda lane gets `null`. Nothing errors; the model call itself succeeded.
**Cause**: gpt-6-luna under a strict `json_schema` keeps writing after a valid object: a stray `"}`, `(Remember output contract…)`, `</|end|>`, or a second copy (16 of 128 agenda reconciles, 2026-09-22 replay). Once it wrote a *malformed* object (`{"id":"id":…`), then garbled text and "JSON malformed … Should correct", then a corrected one. gpt-5.6-luna never did either. Every parser sliced first `{` to LAST `}`, which swallows the tail, so `JSON.parse` threw.
**Solution** (applied 2026-09-22): all live-path parsers go through `intelligence/first-json.ts`: each complete top-level object in order (string/escape-aware), the first that parses **and** passes the caller's shape check, with the old slice as the last resort. Never hand-roll `indexOf('{')`/`lastIndexOf('}')` for model output again.
**Check**: `__tests__/first-json.test.ts` carries every real tail shape. `npm run eval:agenda` reports `schema` per model; a model swap that drops it below the baseline fails the gate.
**Pattern**: `server/src/intelligence/first-json.ts`; callers in `agenda.ts`, `coach.ts`, `index.ts` (triage), `factcheck.ts`.

### 22. Dashboard JS Lives in a TS Template Literal — Escapes Decode Twice
**Symptom**: `/present` is blank except for the header; the browser console says `Invalid or unexpected token`. `tsc` and every other test pass.
**Cause**: `PRESENT_HTML` is one TypeScript template literal holding the page's JavaScript, so TS decodes escapes before the browser sees them. `join('\n')` written as JS ships as a raw newline inside a JS string (2026-09-22). The same applies to `\u2014`, `\'` and CSS `content: '\25B8'`.
**Solution**: Write every escape doubled for the browser (`'\\n'`, `'\\u2014'`, `\\'`), as the rest of the file does. Never a backtick or `${` in the embedded JS.
**Check**: `__tests__/present-script.test.ts` extracts each inline `<script>` from `PRESENT_HTML` and parses it with `vm.Script`. It fails on exactly this bug (verified by reintroducing it).
**Pattern**: `server/src/present/index.ts` (`export const PRESENT_HTML`).
**Structural fix, waiting on a trigger**: moving the dashboard out of the template literal ends this class (`docs/quality-plan.md` §0, A1). Hitting this bug again is one of A1's triggers.

### 24. Dashboard JS Is One Scope — A Second `var` Silently Replaces the First
**Symptom**: A dashboard feature throws on its first render (`Cannot read properties of undefined`) while tsc and every test pass; the object it reads belongs to some other feature.
**Cause**: The main `<script>` is one IIFE with ~310 top-level names, and `var` allows redeclaration. The coach's `ASK_LABELS` (2026-09-22) was reassigned by highlight-to-ask's `ASK_LABELS` further down, which runs later, so `ASK_LABELS.checkin` was undefined.
**Solution**: Prefix a new feature's names (`COACH_ASK_LABELS`). Wire clicks through `data-*` attributes and one delegated listener rather than `onclick="fn(\\'x\\')"`, which also sidesteps #22's escaping.
**Check**: `__tests__/present-script.test.ts` fails when a two-space-indented `var`/`let`/`const`/`function` name repeats in an inline script (verified by reintroducing the bug).
**Pattern**: `server/src/present/index.ts`.
**Structural fix, waiting on a trigger**: A1 then A2 (`no-redeclare`) in `docs/quality-plan.md` §0. Hitting this bug again is one of A1's triggers.

### 25. The Title Bar Doesn't Drag the Panel — the Page Does
**Symptom**: The panel can only be moved by its one-point border; pressing the top of the window does nothing.
**Cause**: The panel is `.fullSizeContentView` with a transparent titlebar, and the WKWebView fills all of it. AppKit only drags from a titlebar press when the view under it says `mouseDownCanMoveWindow`, and WKWebView never does, so it takes every click, the 19pt strip included. `isMovableByWindowBackground` doesn't help for the same reason. The page's comments said until 2026-09-22 that the strip "still hit-tests to the window". It never did.
**Solution** (applied 2026-09-22): the page marks its title bars with `data-drag-region` (`.header`, `.stage-top`). A capture-phase `mousedown` on empty space there calls `preventDefault()` and posts `startWindowDrag`. The app records every left mouse-down in a local monitor and hands that event to `performDrag(with:)` if the button is still down and the press is under 1 s old. A second click (`clickCount == 2`) zooms or minimizes per `AppleActionOnDoubleClick`. Controls are exempt (`DRAG_EXEMPT`: buttons, inputs, links, `[onclick]`, `[data-no-drag]`), and anything layered over the header (the Settings modal) blocks the drag, because the check is the element actually pressed. A new bar the window should drag by gets `data-drag-region`. A non-control element inside one that must stay clickable gets `data-no-drag`.
**Check**: `__tests__/window-drag.test.ts` pins the regions and the exemptions; `Tests/WindowDragTests.swift` pins the press rules, the double-click setting, and that this utility panel really zooms (it has no zoom button). The drag itself needs a real pointer: verified 2026-09-22 on the installed build with synthetic HID presses (moved exactly with the pointer; double-click zoomed, a second restored).
**Pattern**: `server/src/present/index.ts` ("Window drag"), `app/MeetingCopilot/Sources/Features/WebPanel/WindowDrag.swift`, `WebDashboardView.swift` (`mouseDownMonitor`, `startWindowDrag`).

### 26. Grok's Stream Restates the Whole Utterance — Lines Double Unless Compared by Words
**Symptom**: A long answer appears twice in one transcript line, or a second line repeats the first before continuing.
**Cause**: Grok's streaming events are cumulative: each partial, and the final `speech_final` event, carries the utterance from its start, and formatting shifts between them ("about like," → "about, like,"). Two places appended instead of replacing: an exact `startsWith(locked)` test missed the reworded repeat, and the 80-word cap closed a line while Grok's utterance went on, so the next event restated the closed text. Found by `npm run eval:gate` on the 2026-09-21 recording, where it cut apparent recall to 71%.
**Solution** (applied 2026-09-23): `streaming.ts` compares by words (`restatesLocked`, ≥80% of the locked words in place). A restating final replaces the locked text; a restating partial is shown alone; text of cap-closed lines is `carried` and stripped (`dropLeadingWords`) from the rest of that utterance.
**Check**: `__tests__/transcription-streaming.test.ts` replays both real shapes. `npm run eval:gate -- <recording> --noise` compares against a second ungated run; a duplication regression shows as ungated-vs-ungated recall collapsing.
**Pattern**: `server/src/transcription/streaming.ts` (`onPartial`).

### 27. A Popover Inside the Sticky Evidence Tab Bar Hit-Tests but Never Paints
**Symptom**: The evidence tabs' ⌄ All tabs button seems dead: nothing appears. Yet `aria-expanded` flips to true, `document.elementFromPoint` over the menu returns the menu, and a Playwright click on a menu row works, so a test that only asserts "open and clickable" passes.
**Cause**: The menu was `position: absolute` inside `#evTabBar`, which is `position: sticky` inside `.main`, the column's `overflow-y: auto` scroller. Chromium (2026-09-24) laid it out and hit-tested it, but painted nothing of it outside the 40 px bar.
**Solution** (applied 2026-09-24): the menu goes on `<body>`, `position: fixed`, placed from the button's `getBoundingClientRect()` (as Onyx's `OnyxMenu` does), and closes on the column's scroll and on resize, since it no longer moves with the button.
**Only Chromium** (checked 2026-09-25): WebKit, both Playwright's build and the app's own WKWebView, paints the old layout, so this never reached the app. The fix stays: it is the layout any engine draws.
**Check**: `__tests__/present-script.test.ts` asserts `.ev-menu` is fixed and `evOpenMenu` appends to `document.body`. The ship gate's `e2e/06-popovers.spec.ts` guards the class in WebKit: it compares each popover's box shown vs hidden, pixel by pixel, and every row must paint (a menu clipped to its bar paints 42% of its box but 0% of its last row, and fails). For any new popover, verify with a **screenshot**, never only by clicking it, and add it to that spec.
**Pattern**: `server/src/present/index.ts` (`evOpenMenu`, `.ev-menu`).

### 29. An Aborted OpenAI Stream Ends Quietly: It Looks Finished and Reports No Usage
**Symptom**: The meeting chat's Stop left a half answer marked done (2026-09-25, "## Northwind next"), and the session's dollar ceiling fell behind whenever a stream was cut short.
**Cause**: With an `AbortSignal`, the `openai` SDK's `for await` over `responses.create({ stream: true })` just ends: no throw and no `response.completed`, so no `usage`. A caller that checks only for an exception reads a stopped answer as finished, and `recordLlmUsage` was told zero tokens for text that was billed.
**Solution** (applied 2026-09-25): after the answer returns, check `signal.aborted` yourself (`chat/service.ts`, marks it `cancelled`). `openaiFastResearchStream` counts a stream with no usage at a pessimistic estimate (`estimatedUsage`, three characters a token).
**Check**: `__tests__/chat.test.ts` ("keeps what streamed when stopped") uses an answerer that resolves on abort, the SDK's shape; `__tests__/openai-usage.test.ts` fakes a stream that ends without `response.completed`. Both fail without the fix (verified).
**Pattern**: `server/src/api/openai.ts` (`estimatedUsage`), `server/src/chat/service.ts` (`answerTurn`).

### 33. better-sqlite3 Below 13 Aborts Node 24.19+ When GC Frees a Statement — the Server Dies Silently
**Symptom**: The server restarts with no error in server.log (a meeting's Start showed "Lost connection to server", 2026-10-02 10:33). A crash report `~/Library/Logs/DiagnosticReports/node-*.ips` shows SIGABRT in `node::Assert` ← `node::RemoveEnvironmentCleanupHook` ← `better_sqlite3.node Statement::~Statement()` (or `Database::~Database()`) ← `Heap::CollectGarbage`.
**Cause**: from Node 24.19 `node::ObjectWrap`'s destructor calls `RemoveEnvironmentCleanupHook`, which needs an entered context; better-sqlite3 11.x and 12.x destroy statements inside V8 GC callbacks, where there is none (nodejs/node#65446). T230 pinned Node 24.21 that morning. Nothing reproduces it on demand: a GC soak passed on 11.10.0.
**Solution** (applied 2026-10-02): better-sqlite3 `^13.0.3` (Node-API, prebuilds in the package, no install script). `build-app.sh` keeps only the `darwin-arm64` prebuild. The server's stderr now goes to `~/.meeting-copilot/server.stderr.log`, and the supervisor's exits and restarts to app.log with signal or code, so the next native abort shows up in one grep (it went to `print()`, gotcha #15).
**Check**: `__tests__/native-sqlite.test.ts` fails when the pinned Node (`scripts/fetch-node.sh`) is 24+ and better-sqlite3 is below 13.
**Pattern**: `server/package.json`, `app/MeetingCopilot/Sources/Core/Process/ProcessSupervisor.swift` (`makeStderrLogPipe`).

### 37. OpenAI's Own Spend Limit Is Invisible to the Session Budget — One Refusal Moves Every Lane to the Subscription
**Symptom**: `server.log` fills with `429 Your project has reached its configured enforced spend limit` and `TRIAGE_API_DEGRADED` every two minutes for a whole meeting (2026-12-04, 10:31: 230 refused calls in 35 minutes). Cards, the coach, the agenda and the chat still answered, each through its own per-call fallback, after a wasted OpenAI attempt every time.
**Cause**: `api/budget.ts` counts what this server spends in a session. The project's limit is on OpenAI's side and is shared with everything else on the key (evals, other tools), so it can be spent before a meeting starts. Nothing treated the refusal as a state: each lane retried OpenAI on every call.
**Solution** (applied 2026-12-19): `api/openai-quota.ts`. A quota refusal (`insufficient_quota`, "spend limit", "exceeded your current quota"; a rate-limit 429 is not one) makes `isOpenAiApiAvailable()` false for `COPILOT_OPENAI_QUOTA_RETRY_MS` (5 minutes), so every caller takes its subscription branch with no OpenAI attempt. The next call after the wait is the probe; a success restores OpenAI. A meeting start always probes. The dashboard badge and `events.jsonl` (`OPENAI_QUOTA_BLOCKED` / `OPENAI_QUOTA_RESTORED`) say it once per outage. Two things are lost while it lasts: the chat cannot draft tasks (the CLI path has no `draft_task`), and the Decisions gate is open, so every coach trigger reaches the model.
**Check**: `__tests__/openai-quota.test.ts` (one refusal, then ten calls that never reach OpenAI; probe and recovery; the gate). Four of its six fail with the latch removed from `isOpenAiApiAvailable` (verified). A new direct OpenAI call must go through `tracked()` in `api/openai.ts`, or report its failure with `noteOpenAiError` as the Decisions gate does.
**Pattern**: `server/src/api/openai-quota.ts`, `server/src/api/openai.ts` (`tracked`, `isOpenAiApiAvailable`), `server/src/intelligence/moment-gate.ts`.

### 38. The Agenda Model Un-checks What Was Covered — Merge Its Answers, Never Copy Them
**Symptom**: Agenda items lose their tick mid-meeting, and the end-of-meeting list calls things "not discussed" that were. Across nine real meetings the covered count kept falling back; on 2026-12-04 a meeting that had reached 5 of 8 ended at 1 of 8, and that list went to the coach and the self-review.
**Cause**: Reconcile re-reads the transcript from scratch every 30 s and its answers wobble (66 raw drops over 423 passes on gpt-6-luna), and the tracker copied each answer straight in. The 30,000-character window also cut off the opening of a 40-minute meeting, though most drops came before that mattered.
**Solution**: `mergeReconcile`. A tick needs two covered passes in a row (a single stray pass shows as partial), then holds as long as its quote is in the transcript. Only `reopened_ids` plus a quote said after the tick moves it back. The model returns `missing_ids`; the wording is ours and follows the item's state. The window is 60,000 characters.
**Check**: `agenda.test.ts`; `npm run eval:agenda` runs real meetings through the same merge and fails on any unexplained un-tick (`shown`). `agenda.eval` logs `held`, the downgrades refused.
**Pattern**: `server/src/intelligence/agenda.ts` (`mergeReconcile`, `missingWarnings`), `server/src/intelligence/grounding.ts`.
