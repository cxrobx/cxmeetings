# Changelog

All notable changes to Meeting Copilot will be documented in this file.

## [Unreleased]

### Fixed

- Agenda items stay ticked. The tracker re-reads the meeting every 30 seconds, and a later pass could un-check what was already covered: on 2026-12-04 a meeting went from 5 of 8 to 1 of 8, and its closing list called things "not discussed" that were. Now a tick needs two agreeing passes, holds while its quote is in the transcript, and goes back only when someone re-opens the item. "Might be missing" says **Only touched on** or **Not discussed yet** from the item's own state (gotcha #38).
- A silent meeting track is tested before you are warned. The app plays its inaudible tone: heard means the call is just quiet; not heard means it restarts meeting audio, and warns only if that fails, then keeps retrying. The tone never reaches the transcript (gotcha #39).
- Tests no longer write their made-up failures into the app's own `server.log`.
- A usage-limit or API error message is never saved as a meeting's notes, review or suggestion. A final summary that failed no longer hides the running notes from the call.
- The final summary and the review read the whole call in a fresh Claude session with ten minutes to finish, so a long meeting no longer times out.
- Filing a task again after a lost answer finds the one CXTasks already has instead of making a second. An email changed on two devices asks which version to keep, and a late save can't replace a newer one. The Mac dashboard asks its questions on the page, because the app's web view never showed the old dialogs.
- A running summary that takes too long can't land in the next meeting's notes. A self-review written again compares with the call before it, not a later one.
- The mini keeps meetings for ten years by default instead of 90 days.

### Added

- CXMeetings on the iPhone Duo is a native app, in the Mac app's font and vault colors. Home opens on the next call with its agenda, then open promises from past calls, then recent meetings. In a call the line to say comes first, with the controls in the Duo's side strip. A past meeting opens on Notes, Review, To do and Transcript, with native chat, tasks, a follow-up email and settings. The mini writes missing notes and reviews on request, even when the phone locks. The Mac dashboard stays in the menus for Stage, publishing and evidence (`ios/README.md`).
- `npm run eval:agenda` scores what the dashboard would show, not just the raw answers, and `--candidate-from` re-scores a saved run for free.
- Create, update and reopen an unsent CXMail draft directly from the meeting. Choose an account, review the recipients and subject, or keep edits local. Updating checks the saved revision to protect changes in CXMail.
- Follow-up groups commitments, decisions and questions, with a filter for missing owners and dates. History has a source timeline and filters. Live suggestions reserve the strongest emphasis for urgent requests, and the Later shelf shows when it expires.

- Suggestions now have three levels. Only a recent, time-sensitive transcript quote can trigger a worker notification. Streaming updates share one card. **Later** keeps an idea available for the rest of the call.
- **Follow-up** tracks commitments, decisions and questions with timestamps, manual highlights, corrections, task drafts and an editable email. **History** checks earlier conversations and task status on demand. Local first looks can appear while a coach answer is in progress.
- Added a content-free attention replay, per-meeting interaction counts, dashboard lint checks and WebKit coverage of suggestion routing, history and review. Dashboard sources live under `server/web/`.

### Fixed

- When OpenAI refuses for its own spend limit, every AI lane moves to the Claude subscription at once and stays there, with OpenAI checked again every 5 minutes and at each meeting start. Before, each call tried OpenAI first and fell back alone: 230 refused calls in one 35-minute meeting on 2026-12-04. The dashboard's ⚠ badge says it once (gotcha #37).
- Replayed meetings now update the commitment after filing or dismissing a task. Drafts from Follow-up keep their source when reopened. The date field explains the calendar format, and History uses readable task status labels.

### Changed

- **The meeting chat answers on gpt-6.2-sol in fast mode** instead of gpt-6-luna. `npm run eval:chat` (new) replays every real chat question blind, Opus judging each pair in both orders: Sol won 7, Luna 1, tie 2. On the fast tier a turn costs about $0.035 (standard Sol $0.016, Luna $0.0008) and the full answer lands in 1.7 s instead of 2.7 s at the median (`eval:chat --tier-b fast --no-judge --rounds 3`). Fast research stays on the standard tier: the same day's 3-round `eval:research` had fast no faster on Luna. Fast mode is the chat's own (`COPILOT_CHAT_SERVICE_TIER`, default `fast`; `default` turns it off), so the other OpenAI roles stay on the standard tier. Roll back with `COPILOT_CHAT_MODEL=gpt-6-luna`. The cost guard now prices GPT-6.2 Sol and Astra.

### Fixed

- A live dashboard that reconnected mid-meeting showed every earlier meeting's cards since the server started: the action registry outlived meetings. A new meeting now forgets the finished ones (`WorkerRegistry.forgetFinished`); anything still waiting or running is kept.
- A finished card's answer box fits its text, up to the old 340px, instead of always taking 340px. Streaming cards keep the fixed height, and a box you have resized keeps your size.

### Added

- **A quieter middle column.** Finished cards fold to one-line rows; a research or analysis row shows the answer's first sentence instead of the question. The newest finished card opens on its own and the one before folds, unless you opened it yourself. Suggestions waiting for approval, running cards (with Cancel) and failed cards (with Retry) never fold. A row that changes after it folds, like Deep research adding a section, gets an **updated** tag, and clicking an Outline entry opens the card before jumping to it. A **Quiet / Glance / Full** dial in the coach head (⌃⌥0 cycles) sets how much shows: Quiet is the coach line, approvals and running work; Full is every card open, as before. Replay is always Full. Quick Actions shrink to one line, with Summary, Analysis, Mockup and Code under **More**. The coach card's reason sits behind **Why?**, and the Listening status is a dot in the coach head (its text is the tooltip). Optional: **Settings → Cards → Show a filter bar** adds chips for All, Unread and each card type. New e2e spec `10-disclosure` (13 specs in the ship gate).
- **Downloadable, and it updates itself (T230).** The app is self-contained: it ships a pinned Node 24 and a pinned `uv`, so a Mac with neither runs it. Parakeet runs from a hashed lockfile pinned to the exact packages the app has run since July. Its packages and 2.5 GB model download on first start, behind a "Preparing transcription" card in the menu bar with the percentage; whisper's model is no longer bundled and downloads, checksummed, on first use of whisper mode. Every binary is signed inside out with the hardened runtime, and `scripts/release.sh` notarizes the app and a DMG and writes a Sparkle appcast for GitHub Releases. Sparkle 2.10.0 checks daily and from a new **Updates** button in the menu bar, asks before installing, refuses archives that are tampered or signed with another key, and never interrupts a meeting: a check due mid-meeting waits, and an install accepted mid-meeting waits for the meeting and its close-out work to finish. Nothing is published yet.
- `scripts/capture-selftest.sh` proves a build still captures both tracks under its own signature and privacy grants; `ship.sh` runs it before and after install.

### Changed

- The server runs on the app's own Node 24 instead of Homebrew's Node 20 (end of life since April 2026), and the same Node builds and tests it, which ends gotcha #14's build/runtime mismatch.
- `verify-app.sh` fails a build with any binary that is unsigned, unhardened, signed by another team, or pointing at `/opt/homebrew`, `/usr/local` or a home folder, and checks the designated requirement your privacy grants are keyed to.
- The scripts with an EXIT trap (`ship.sh`, `release.sh`, `capture-selftest.sh`) no longer report success when macOS's bash 3.2 aborts them on an unset variable.

- A noise gate now sits in front of the Grok stream (`transcription/gate.ts`), because xAI bills every second sent per channel, silence included (measured: a 60 s two-channel stream billed 121 s, so one multichannel stream saves nothing). The gate sends 500 ms of look-ahead ahead of each opening so a soft first word isn't clipped, holds through pauses up to 1.5 s, and sends `finalize` when it closes. Speech that arrives while a stream is down triggers an immediate reconnect, and the buffered audio goes out in order. While the stream is healthy it owns the transcript, gated stretches included; the app's VAD chunks reach local Parakeet only when the stream is down. (Also routing the gate's leftovers to Parakeet was measured and removed: it rescued ~0.1% of words and added ~18 duplicate or junk words per word rescued.) Replayed three recorded meetings (`npm run eval:gate`): 36–62% less audio billed; word recall 98.4% / 98.3% / 95.5% against Grok's own run-to-run floor of 99.4% / 99.7% / 97.9%; no duplicated lines. Every line opening the gated run seemed to miss was checked by hand and found mid-line or reworded. `COPILOT_STT_GATE=0` turns it off.
- Fixed transcript lines doubling when Grok restated an utterance with shifted punctuation, or continued past a line the 80-word cap had closed (gotcha #26).
- Transcription now streams live: the app sends 100 ms audio frames alongside its VAD chunks, and the server streams them to Grok, so words show up about 1 s after they are spoken instead of after the whole utterance (up to 6 s) plus a round trip. Replayed on a real recorded call: text trailed the audio by 0.14 s (p50) / 0.21 s (p90), a new line's first words appeared 1.4 s (p50) after speech began. The VAD chunks are held, not transcribed, while a stream is healthy; if it drops, the open line keeps what Grok had, the held chunks past it go to local Parakeet, and the stream reconnects with backoff. $0.20/hr per stream (mic + meeting). `COPILOT_GROK_STREAMING=0` goes back to per-chunk batch Grok.
- Cloud transcription defaults to Grok Voice Transcribe 2.0 instead of Deepgram Nova-3: 2.3% vs 5.2% word error on Artificial Analysis's non-streaming board, at $0.10/hr. The local backend (Parakeet, else whisper) now sits behind it and takes over per chunk if Grok fails, skipping Grok for 60 s after a failure. Consent (`COPILOT_ALLOW_CLOUD_AUDIO=true`), the key (`XAI_API_KEY`) and the paid-API kill switch still gate it; without them transcription stays fully local. Pick with `COPILOT_CLOUD_TRANSCRIPTION=grok|deepgram|off`.
- Agenda reconcile runs on gpt-6-luna instead of gpt-5.6-terra: about $0.07 instead of $1.42 for a 34-minute meeting, with a faster median (2.2 s vs 2.9 s). A replay of the two real meetings with agendas found no regression in schema, quote grounding, or how often items un-check. Roll back with `COPILOT_AGENDA_RECONCILE_MODEL=gpt-5.6-terra`.

### Added

- **File CXTasks tasks from a meeting.** Ask the chat for a task ("make a task to send Rory the deck by Friday") and it drafts one under its answer through a `draft_task` function tool on gpt-6-luna: title, notes with the meeting context, priority, due date, people. The card is editable, and nothing reaches CXTasks until you press **File** (invariant 3). It then reads "Filed as T###" with an Open link into CXTasks, and stays that way when the meeting is reopened. The pulse's close-out items get a **+ Task** button that drafts the item the same way, with no model call. Filing runs CXTasks' own MCP server (`cxtasks-mcp`) for one `file_task` call, so it works with CXTasks closed and needs no token. Every task is `why: chris-asked`, tagged `meeting` plus `@person`, footed with the meeting's title, date and session id, and given the meeting's repo when it has exactly one project. Never a seed prompt: that can reach the CXTasks background runner, which has a shell. On the subscription-CLI fallback the chat can't draft; it writes the task out and says so. Drafts live in the session DB (`task_draft`).
- **A browser smoke test gates `ship.sh`** (quality plan §5, C1). After packaging and before anything in `/Applications` changes, six Playwright specs drive the dashboard in WebKit, the engine the app's WKWebView uses, against the *packaged* server: idle boot with no errors or failed requests, a replay of a seeded meeting (transcript, card, pulse, both evidence tabs, the sandboxed html snapshot), a chat round trip with reload and Stop, highlight → Add to chat in the transcript and inside the evidence frame, a live meeting started by a fake app client whose menu-bar question opens the drawer, and a pixel check that every popover actually paints. About 15 s, zero spend: the test server runs under a throwaway HOME with no API keys, no `claude` on its PATH, and a scripted chat answerer (`COPILOT_E2E_FAKE_CHAT=1`, honoured only when HOME is not the real home, and reported by `/health`). A failure stops the ship and leaves screenshots, traces and the server's log in `dist/e2e/`. Run it alone with `cd server && npm run e2e`.
- **Meeting chat.** A Chat drawer on the dashboard (header button or ⌘J) holds a conversation about the meeting, with follow-ups. Every turn reads the whole meeting fresh: the transcript (word for word up to ~60,000 characters, older parts by their summaries), agenda coverage, your private goals, the prep brief, evidence tabs, the latest pulse and every card. It answers on gpt-6-luna with web search (metered, about $0.004 a turn in context), and on the subscription CLI when the API is off or fails before its first word. Attach anything to a question: highlight text in the transcript, a card, the pulse, the coach, the agenda or an html evidence snapshot and choose **Add to chat** (the selection toolbar or the right-click menu); right-click a card for the whole card; **Add to chat** on an evidence tab or the pulse; **Continue in chat** under a highlight-to-ask answer. The thread is saved with the meeting, reloads, and works on past meetings from History. Stop keeps what streamed.
- The menu bar's Ask box now asks the meeting chat instead of starting a Research card, and shows the answer in the popover (with **Open in Chat**), and as a notification when the panel is not in front. The question and answer are in the dashboard's thread too.
- Claude can prepare a meeting ahead of time so the session is waiting when you open the app. The `meeting-copilot-prep` skill (any repo, app open or closed) finds the invite, reads your email with the attendees, past meetings with them, vault notes, the client's `CLAUDE.md`/`STATUS.md` and the web, and stages title, a tracked agenda, attendees, private coach goals, projects, context files and a brief through `scripts/stage-prep.sh`, which checks everything and refuses rather than cutting. The start form fills itself from the soonest prep (on open, on focus, every 30 s) and shows "Prepped by Claude" with a Clear link; the rest wait as chips, and the menu bar's next-invite row uses the prep for its invite. On a prepped form the consent checkbox becomes the Start button itself, "Participants informed — Start Session", so it is one click and still your affirmation for each meeting. On Start the prep moves into the session as `prep.json`.
- The Prep brief now reaches the live copilot. It used to be shown on the start form and dropped at Start; now it is a pinned context doc that every suggestion carries (the button's brief and a staged one alike).
- The coach has a head line, and three questions you can ask it. The line sits under Quick Actions and stays in view: the latest pulse as a dot and its one-line read (click for the full card), then **How am I doing?**, **Missed anything?** and **Suggest**, and a ⋯ menu with the Wrap-up check, the full self-review and the Coach / Fact-check switches, which left the Quick Actions bar. How am I doing? is a pulse read about your own showing (with your share of the talking); Missed anything? lists what went by unhandled; both run now, skip the new-speech floor, go ahead of a timer read (cancelling one in progress), and skip the background CLI lane. Suggest gives one card now, past the gate and the floors, with the Quick Actions box as its focus, even with coach cards off; it stays until you close it, and a live card stacks above it rather than replacing it. One answer card at a time, labelled with the question; a routine 5-minute read now only updates the head's dot, and opens as a card only for an escalation or a close-out. Coach cards and pulse reads share one Earlier list.
- ⌃⌥1 / ⌃⌥2 / ⌃⌥3 ask those three questions from any app while a meeting is live. They are Carbon hotkeys, so they need no Accessibility grant and the meeting app never sees the keystroke; Control is in the chord because macOS 15 refuses Option-only hotkeys. The answer arrives as a silent notification when the dashboard is not in front, replacing a "Reading the meeting…" one. If another app registered a chord exclusively, ours fails and the dashboard names the chord; an app that registered one without that flag cannot be detected, and loses it to the copilot until the meeting ends.
- Meeting pulse: every 5 minutes Opus 5.5, on the subscription CLI, reads the whole meeting and updates one card: on track, drifting or stuck with the reason, up to two things to escalate, and what to close out before the end. A close-out pass runs 5 minutes before the calendar end (meetings started from an invite), on wrap-up language after minute 10 ("before we go", "one last thing"), or on the new Wrap-up button in Quick Actions. The app raises a "Before this call ends" notification for it. Pulses are saved with the session and replay shows the last one. It shares one lane with the rolling summary so two `claude` processes never spawn at once. It costs no metered spend; `COPILOT_PULSE=0` turns it off.
- `npm run eval:agenda` replays real sessions through the exact production reconcile call and gates a model against a baseline (`--baseline <model>`, or `--baseline-from <report.json>` to reuse a paid baseline run).

- The start form pre-fills your private goals, which the coach reads, with what your last five self-reviews keep repeating: a score of 2/5 or lower in at least half of them, a talk share over 55%, or a missing next step. Today that is concision (4 of 5), talk share (3 of 5) and next step (4 of 5), with the evidence under the box. It is worked out without a model, never overwrites anything typed, and can be edited or cleared.
- A test parses the dashboard's inline scripts as the browser receives them (gotcha #22).
- Coach cards no longer vanish. The live card pins to the top of the column instead of scrolling away, and every card goes into a collapsible "Coach · N" history that survives reloads and the end of the meeting. Cards are saved to the session (`coach_suggestion`, with the suggested wording, which the event log never kept), so replay shows them; older sessions show their headlines from the event log (the 09-21 call's 12 cards).

### Fixed

- Ticked context files stay ticked when the start form re-renders (a reconnect or settings save used to untick them all).
- The Wrap-up button no longer sits on "Checking what to close out…" forever when there is no live meeting or the pulse is off; the server now says why.
- A test fails when two top-level names collide in the dashboard script. The coach's `ASK_LABELS` was silently replaced by highlight-to-ask's, and the coach head threw on its first render; tsc and the parse test both passed.
- Quick Actions actually stay at the top of the column now. The sticky rule sat on `.quick-actions`, whose parent is exactly its height, so it could never stick; it is on the slot now. The live coach card sticks directly beneath them, with their height measured rather than guessed.
- The start form keeps what you typed when it re-renders (every reconnect and settings save rebuilt it, wiping Title, Attendees, Goals, the agenda box and consent), including focus and caret. New Meeting still gives a blank form, and now clears the last meeting's agenda draft too, which used to come back.
- Every route that turns a session id into a path now requires the UUID shape a session is minted with (`session/ids.ts`). `/sessions/:id/export`, `/present/actions` and `/present/transcript` joined it in unchecked, and Express decodes `%2F` in route params, so `/sessions/..%2F..%2Fx/export` reached `new SessionStore('../../x')`, which creates directories.
- The copilot no longer shuts itself off mid-meeting. A 500-request lifetime cap stopped suggestions, agenda and coach at minute 26 of 33 (09-21) and 32 of 38 (09-14), at ~$0.68 of a $10 allowance; the 2M-token cap would have been next at ~minute 55. Dollars are now the only lifetime stop. Request and token counts became a one-minute runaway window (240 requests, 2M tokens, ~7x and ~13x the busiest real minute) that pauses a loop and lets the next call through once it drains.
- The coach shows one card per kind of moment per minute. On 09-21 it put up three capacity warnings in 4 seconds, each replacing the last after ~2s; the per-utterance cooldown missed them because each sentence was new. A held-back card costs no model call.
- Vault meeting notes no longer turn an over-long topic into the word "Meeting", and no longer stamp `CXV` on every note: the category is earned from the title or attendees (`Globex`, `AIQ`, `TH`, `BD`, `CXV`) or left off, matching cxnotes' 09-08 fix.
- Triage, coach, fact-check and both agenda lanes no longer drop a good answer when gpt-6-luna writes text after its JSON (gotcha #21). Triage read those as "not actionable".

### Added

- Both sides of phone calls handed off from an iPhone, and of FaceTime calls, are transcribed. Meeting audio now comes from a Core Audio process tap (macOS 14.2+), which hears the `avconferenced` call daemon that ScreenCaptureKit cannot see; ScreenCaptureKit remains the automatic fallback and the `meetingAudioSource=sck` rollback. The app asks for System Audio Recording permission on the first session.

### Packaging

- Added a CX-family-style shipping workflow: `VERSION` is authoritative,
  `build-app.sh` packages without touching `/Applications`, `verify-app.sh`
  validates the bundle/runtime/signature and the Info.plist usage descriptions,
  and `ship.sh` blocks active meetings, asks before replacement (`--yes` when
  run from `/ship`), health-checks the installed build, and rolls back on
  failure.

### Fixed

- Website links open in the default browser instead of replacing the native dashboard, including new-tab links. Intentional navigation cancellations no longer trigger dashboard reloads, and native bridge messages are restricted to the dashboard's main frame.

### Reliability and latency overhaul (2026-07-28)

- Fixed child-process EOF CPU spinning, stale restart races, WebSocket receive/reconnect task leaks, and WKWebView key-monitor leaks.
- Removed Parakeet temporary WAV files; audio is validated and decoded entirely in memory.
- Enabled the VAD emitter by default with an O(1) circular pre-roll buffer and retained `MC_USE_VAD_EMIT=0` rollback.
- Added chunk correlation IDs, provider/queue/end-to-end percentile metrics, explicit ASR capabilities, serialized MLX inference, and provider-neutral health metadata.
- Upgraded Deepgram to Nova-3 with keyterms and made all cloud audio fail closed unless `COPILOT_ALLOW_CLOUD_AUDIO=true`.
- Added event-driven latest-wins intelligence, direct API hot paths, circuit breakers, cancellation, prompt caching, and per-session request/token/spend ceilings.
- Centralized model routing: GPT-5.6 Luna triage, Claude Sonnet 5 suggestions/workers, and Claude Opus 5 post-meeting review, all with environment rollbacks.
- Added buffered rotating global logs, child-error sanitization, a Swift test target, and reproducible Node 20-compatible test tooling.
- Added opt-in, read-only real-audio VAD and local transcription evaluators; fixed a whisper.cpp 1.8.3 Metal/CPU graph abort on pre-M5 Apple Silicon by running the sub-1 MB Silero VAD model on CPU.
- Validated a consented eight-minute, dual-track real meeting replay end to end: 318 audio chunks, zero errors, ASR p50/p95 183/253 ms, all 3 agenda items covered with evidence, and one relevant coach intervention.
- Calibrated the live coach for priority-5 recovery moments only, narrowed directed-pressure/question detection, and kept the production Terra recovery benchmark at 10/10.
- Made agenda deltas monotonic and conservative: incremental evidence may advance pending to partial, while only full reconciliation confirms covered.
- Added meeting-scoped action-card dedup, recent-card triage context, and a stricter interruption gate so explanatory or already-answered discussion does not invoke the slower suggestion tier.
- Extended real-audio replay with bounded `--minutes` and explicit `--agenda` controls plus agenda, coach, error, and latency reporting.

### Added
- 2026-07-02: Upcoming-meeting auto-fill — `server/src/calendar/cxmail.ts` reads cxmail's invite DB read-only (all mail accounts, `CXMAIL_DB_PATH` override), `GET /calendar/upcoming` dedupes by event UID with per-field fallback across RSVP replies; start form shows up to 3 "📅 Auto-fill" chips that prefill title/attendees and run the invite description through agenda extract. Degrades to hidden when cxmail/DB is absent. Coverage = invite-backed meetings only (self-created events with no invite email don't appear).
- 2026-07-02: Menubar Toggle Panel fixed — panel gets `.moveToActiveSpace` + `.fullScreenAuxiliary`, toggle hides only when visible on the active Space (otherwise fronts + activates), popover dismisses first

### Finish-the-Migration UX Program (2026-07-02)

Eleven-commit program closing out the unfinished native→web migration. Full audit + plan in the session that produced commits f169087…HEAD.

**Tier 1 — broken things:**
- End-of-meeting durability: auto-summary/self-review/rolling summary are `system` actions — bypass the 3-worker cap and survive `onMeetingEnd`'s cancel sweep; post-stop worker results persist via `persistActionPostSession`; rolling summaries persist and survive reload
- Honest dashboard feedback: `wsSend` reports delivery; Quick Actions/Approve/Cancel/Dismiss/Stop show real errors + optimistic busy states reconciled by server echo (6s revert)
- Menubar Start + ⌘⇧S revived (front panel + focus web start form via `runDashboardJS` bridge); notification Approve/Dismiss actually route to the session (UNUserNotificationCenter delegate, banner hygiene: suppressed when panel visible, 60s sound spacing, cleared when actioned); server-start failure shows an error row + Retry instead of a perpetual spinner
- Deleted the unreachable native dashboard (~2,900 lines: ActionPanelView et al.) + orphaned SessionManager APIs

**Tier 2 — live-meeting UX:**
- Gemini triage circuit breaker (12s timeout, 2 failures → 5min Haiku-direct) + `intelligence.error` WS message + dashboard ⚠ badge; context-compression summaries re-injected into the eval window
- Pausable transcript auto-scroll with "N new" pill; selection mini-toolbar for highlight-to-ask (right-click still works); `session.state` carries authoritative `startedAt` (timer survives refresh) + actions re-fetched on reconnect; TOC scroll-spy fixed (listened on `window`, content scrolls in `.main`)

**Tier 3 — settings, consent, polish:**
- Real settings: `~/.meeting-copilot/settings.json` (gear panel → GET/POST `/settings`, applied live: eval cadence, suggestion TTL, monitor defaults, retention, summary auto-write); native Settings scene + retention sync removed
- Consent affirmation checkbox required on the start form (invariant restored; native refuses `consent == false`)
- REC + ticking timer in the menubar (orange when degraded); panel clamps to screen; Accessibility onboarding step for the global hotkey (optional)
- `ServerConfig` port single source of truth (COPILOT_PORT honored app-side, injected into child server)
- Vendored dashboard assets (marked/DOMPurify/hljs/JetBrains Mono → `/vendor`, zero external hosts); word-boundary signal tags (`src/present/signals.ts`); truthful 2-retry worker loop; transcript DOM cap (400 rows + Show older); legacy `/transcribe` gated to 410; pragmatic a11y pass (Escape/focus-trap/menus/aria-live)

### Added
- 2026-03-24: Audio replay testing — `replay-audio.ts` + `scripts/replay-audio.sh` streams recorded WAV files through the full pipeline (audio → whisper → intelligence → workers) with `--speed` and `--auto-approve` flags
- 2026-03-24: Web-first dashboard at `/present` — 3-column layout (transcript, action results, TOC outline) with Gruvbox Light theme (AnuPpuccin), JetBrains Mono font, session controls, approval flow, quick actions
- 2026-03-24: WKWebView integration — floating panel now loads `/present` web dashboard instead of SwiftUI views (SwiftUI code preserved as comments)
- 2026-03-24: Multi-model triage chain — Gemini 3 Flash Preview → Haiku 4.5 → GPT 5.4 Mini (via `gemini`, `claude`, `codex` CLIs)
- 2026-03-24: Rolling summary — auto-refreshes every 2 min via `registry.replaceActionResult()`, updates card in-place as transcript grows
- 2026-03-24: Title-based Jaccard dedup in WorkerRegistry (75% threshold) prevents near-duplicate suggestions
- 2026-03-24: `GET /transcript` endpoint — returns live session transcript for web UI refresh persistence
- 2026-03-24: `GET /present/transcript?session=<id>` — returns stored transcript for session replay
- 2026-03-24: `GET /present/sessions` — lists sessions with action/segment counts, sorted by date
- 2026-03-24: Session replay via `?session=<id>` — loads transcript + actions from SQLite, read-only mode with "Back" navigation
- 2026-03-24: Enhanced start form — project picker (checkboxes), context source toggles, title/agenda/attendees fields
- 2026-03-24: Cmd+/- CSS zoom in WKWebView via `document.body.style.zoom`
- 2026-03-24: `NSAllowsLocalNetworking` in Info.plist for WKWebView localhost access

### Fixed
- 2026-03-24: `--max-tokens` CLI flag crash — Claude CLI has no such flag; was silently failing every intelligence eval
- 2026-03-24: CLI output parsing — terminal escape sequences (OSC `\x1b]...\x1b\`) stripped before JSON.parse; empty `result` on `error_max_turns` falls back to raw JSON
- 2026-03-24: WAV header injection — replay audio chunks need proper 44-byte WAV headers for whisper-server (not raw PCM)
- 2026-03-24: Summary worker transcript injection — live transcript injected into params at approval time so mid-meeting summaries have content
- 2026-03-24: Stale "Running..." in replay mode — shows "Did not complete during session" instead of forever-spinner
- 2026-03-24: CLI timeout increased to 180s for all calls (was 60s for non-tool calls, causing mockup/codegen aborts)
- 2026-03-24: Research `maxTurns` increased from 5 to 8 for web search completion

### Changed
- 2026-03-24: Haiku triage prompt rewritten — strict filter requiring specific actionable output, rejects future intentions and re-flags
- 2026-03-24: Action cards render chronologically (newest at bottom, was newest at top)
- 2026-03-24: All AI calls use headless CLIs (`claude --print`, `gemini -p`, `codex exec`) via user subscriptions — no API keys needed

- 2026-03-14: Deepgram transcription provider — `server/src/transcription/deepgram.ts` implements REST API against nova-2, selected via `TRANSCRIPTION_PROVIDER=deepgram`
- 2026-03-14: Replay runner — `scripts/replay.sh run` feeds fixture transcripts through IntelligenceEngine; `diff` compares output against baselines using Jaccard title matching
- 2026-03-14: Test suite foundation — 30 tests across WorkerRegistry, IntelligenceEngine, and SessionStore using vitest
- 2026-03-14: Expanded SettingsView — intelligence cadence picker, presentation mode toggle, transcript sharing toggle
- 2026-03-14: Route extraction — Express routes moved to `server/src/routes.ts`, reducing index.ts from ~740 to ~540 lines
- 2026-03-14: WebSocket receive timeout — 2-minute deadline on receive loop using task group racing
- 2026-03-14: Unix socket readiness — WebSocketClient accepts `socketPath` parameter, checks socket file existence
- 2026-03-14: Exponential backoff for worker retries — `MAX_RETRY_COUNT=2`, delay doubles each attempt (1s, 2s)
- 2026-03-14: Documented `bin/sck-audio-capture` binary (ScreenCaptureKit spike, superseded by AudioCaptureManager)
- 2026-03-14: Localized session date formatter — uses `.dateStyle`/`.timeStyle` instead of hardcoded format
- 2026-03-14: Preflight dependency check — `/preflight` endpoint validates whisper, claude CLI, model file, storage. Swift app shows failures at startup.
- 2026-03-14: Error toast system — `SessionManager.surfaceError()` shows auto-dismissing overlay in ActionPanelView for audio failures, connection loss, preflight issues
- 2026-03-14: Session manifest.json — `SessionStore.writeManifest()` exports session metadata alongside SQLite for external tool interoperability
- 2026-03-14: `unhandledRejection` handler in server for crash safety
- 2026-03-10: Shared transcript protocol — meeting-copilot writes `~/.meeting-shared/live-transcript.jsonl`, notes4chris reads it to skip redundant whisper runs
- 2026-03-10: `.app` bundle packaging — `scripts/build-app.sh` builds release binary, bundles server + production deps, ad-hoc signs, installs to `/Applications`
- 2026-03-10: `ProcessSupervisor` — bundle path priority (`isPackaged`), homebrew PATH injection for Finder-launched apps, `NODE_ENV=production` in bundle mode
- 2026-03-10: `SHARE_TRANSCRIPT` env var toggle and `setSharingEnabled()` for disabling transcript sharing
- 2026-03-10: Stale presence cleanup at server startup (`cleanStalePresence` in `cleanup.ts`)
- 2026-03-10: Compound documentation infrastructure — `.claude/rules/`, `.claude/agents/`, `.claude/commands/`, `docs/`

### Fixed
- 2026-03-14: Intelligence overlap dedup now uses Jaccard similarity (was always returning false, causing duplicate Haiku calls)
- 2026-03-14: Cancel logic dead branch — removed always-true conditional in `WorkerRegistry.cancel()`
- 2026-03-14: AGENTS.md references corrected from `.Codex/` to `.claude/`
- 2026-03-14: `/health` endpoint now returns actual `whisperAvailable` status (was hardcoded `null`)
- 2026-03-14: `.gitignore` expanded — added `.env*`, `*.log`, `build/`, `.vscode/`, `.idea/`
- 2026-03-14: Removed dead `@anthropic-ai/sdk` dependency (intelligence uses `claude` CLI)
- 2026-03-14: Degraded audio buffer now drops oldest chunks (was dropping newest, losing recent context)
- 2026-03-14: Stale presence cleanup now logs verbose details (PID, app, session, start time)
- 2026-03-14: JSONL transcript writes use `O_APPEND` with explicit fd for atomic appends
- 2026-03-14: TCP server now properly closed during shutdown (was leaked)
- 2026-03-14: Deduplicated WebSocket connection handlers into shared `handleWsConnection()`

## [0.1.0] - 2026-03-09

### Added
- Initial project scaffold: two-process architecture (SwiftUI + Node.js)
- ScreenCaptureKit audio spike (`spike/AudioSpike/`)
- SwiftUI menubar app with floating panel and approval flows
- Node.js server with Express + WebSocket
- Transcription providers: whisper-server (local), Deepgram (cloud)
- Intelligence pipeline: Haiku triage (15s cadence) → Sonnet suggestions
- Workers: Research, Summary, Analysis (implemented); Mockup, CodeGen (stubs)
- SQLite per-session storage with JSONL event logging
- Scripts: setup.sh, start.sh, replay.sh, build-app.sh
- Privacy: no raw audio storage, consent prompt, REC indicator
