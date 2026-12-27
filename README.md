# CXMeetings

A macOS menu-bar copilot that listens to your meetings and works alongside you:
a live transcript, a coach, a running read on whether the meeting is on track,
and research, summaries, analysis and mockups that it suggests and runs **only
after you approve them**.

The [native iPhone Duo companion](ios/README.md) uses a private Mac mini service
for Google Meet. Join the call on your phone, then add the mini as a muted
second device for local transcription, on-demand coaching and meeting history.

![CXMeetings live workspace showing transcript streaming, an approval-gated research suggestion, instant p95 latency result, and agenda checkoff](docs/media/cxmeetings-demo.gif)

<sub>Interactive UI demo with illustrative meeting data.</sub>

## How it works

Two processes on your Mac:

- **SwiftUI menu-bar app** (`app/MeetingCopilot/`): captures meeting audio
  (a Core Audio process tap, with ScreenCaptureKit as the fallback) and your
  microphone, shows the dashboard in a WKWebView, and supervises the server.
- **Node.js server** (`server/`, TypeScript): transcription, the suggestion
  loop, the workers, per-meeting storage, and the web dashboard at `/present`.

They talk over a WebSocket on `localhost:17890`. A browser can join as a
second client.

### What you get in a meeting

- **Live transcript**: fully local by default (Parakeet, whisper.cpp fallback).
  Cloud transcription (Grok Voice Transcribe, or Deepgram) is opt-in and only
  runs when `COPILOT_ALLOW_CLOUD_AUDIO=true`.
- **Suggestions with approval**: a triage model watches the conversation and
  proposes actions. Nothing runs until you approve it.
- **Workers**: Research, Summary, Analysis, Mockup, CodeGen.
- **Meeting pulse**: every 5 minutes, a read on whether the meeting is on
  track, drifting or stuck, plus what to settle before it ends.
- **Coach**: private goals for the meeting, and on-demand checks (how am I
  doing, what did I miss).
- **Meeting chat** (⌘J): ask questions about the meeting with the full
  transcript, agenda and cards as context.
- **Staged preps**: a Claude Code skill (`skills/meeting-copilot-prep/`) can
  fill in the start form ahead of time: agenda, attendees, goals and a
  research brief.

### Using suggestions and follow-up

**Needed now** is reserved for a recent, time-sensitive request or decision
with a matching quote. Only that level can raise a worker suggestion on Stage
or in a Mac notification. **Suggested** stays inline. **For later** holds
lower-confidence ideas, items you defer, and suggestions that time out.
The shelf closes when the meeting ends. Use **Go to transcript** to check a
source. No level authorizes work.

**Follow-up** tracks decisions, questions and commitments as people speak.
Select a timestamp to inspect the evidence, or highlight part of a single
transcript turn and choose **Track**. Check the owner and date, edit the
wording, or mark an item resolved. The first pass runs locally on English
phrases. The meeting pulse can add or revise items using exact quotes.
Review the list for missed items and incorrect matches.

When you ask the coach for help, **First look** shows a local clue immediately
when one is available. The fuller answer follows. The automatic wrap-up
notification highlights one issue at most.

**History** checks local records when opened. Use full attendee names for
better matches. It surfaces prior commitments, linked CXTasks status,
CXNotes transcript excerpts, related Onyx meeting notes and recent CXMail
snippets when available. Repeated wording points to earlier calls where it
came up. Open each source before assuming the issue is still relevant.
History stays out of Stage and the automatic prompts. To share an excerpt
with the chat model, choose **Attach to chat** and send a question.

After Stop, review the list and use **+ Draft task** on a commitment.
Only **File** in chat sends the reviewed task to CXTasks. Use an ISO date
such as `2027-01-08` to populate the due field. Relative dates stay in the
notes. **Email draft** builds a local message from the open items. You can
edit, save, rebuild and copy it. The app never sends it.

## Privacy

- Raw audio is never written to disk.
- Each meeting gets its own SQLite database under
  `~/.meeting-copilot/sessions/<id>/`.
- Every session requires you to confirm that participants have been informed
  before recording starts, and a REC indicator stays visible while it runs.
- Audio stays on your Mac unless you explicitly enable cloud transcription.
- Tracker edits and saved email drafts live in the meeting database. Open
  items inform the existing pulse and meeting chat. Saved email text stays
  out of both. Dashboard interaction events store a verb, surface, time and
  optional action ID in that meeting's event log.
- From `server/`, run `npm run eval:attention -- 2026-10-01` for a read-only,
  offline replay of saved suggestions in completed calls of at least ten
  minutes and 1,000 words. The date is optional. It also times local rules
  on available CXNotes merged transcripts. Output contains only aggregates.
  The replay uses saved quotes, which can differ from live triage evidence.
  Local processing times exclude the UI, transport and model response.

Recording laws differ by place. Make sure you have consent from everyone you
record.

## Install

From the first published release on, download the DMG from
[Releases](https://github.com/cxrobx/cxmeetings/releases) and drag the app to Applications. It needs macOS 14+ on Apple Silicon, nothing else: Node and `uv` ship
inside it. The first start downloads the speech model (Parakeet, about 2.5 GB) and its Python
packages; the menu bar shows the progress. It keeps itself up to date (Sparkle), and never
installs an update during a meeting. How releases are made: [`docs/updates.md`](docs/updates.md).

## Building from source

- macOS 14+ on Apple Silicon
- Swift 5.9+ / Xcode 15+ (Node is fetched and pinned by `scripts/fetch-node.sh`)
- [Claude Code](https://claude.com/claude-code) CLI, logged in (the suggestion,
  worker and pulse paths run on it)
- Optional API keys: `OPENAI_API_KEY` (live triage and chat), `XAI_API_KEY`
  or `DEEPGRAM_API_KEY` (cloud transcription). Set
  `COPILOT_LIVE_LLM_MODE=cli` to run on the Claude Code CLI alone, or
  `COPILOT_DISABLE_PAID_API=1` for zero metered API spend.

## Quick start

```bash
./scripts/setup.sh                     # install deps, download the whisper model
./scripts/start.sh                     # start the server + whisper-server
cd app/MeetingCopilot && swift build   # build the menu-bar app
./scripts/build-app.sh                 # package a signed .app into dist/
```

For development:

```bash
cd server && npm run dev               # server with hot reload
cd server && npm test                  # unit tests
./scripts/replay.sh                    # replay a text fixture through the pipeline
```

## Documentation

- [`docs/setup.md`](docs/setup.md): environment variables, building, deployment
- [`docs/updates.md`](docs/updates.md): distribution, signing, updates, releasing
- [`docs/api.md`](docs/api.md): WebSocket and REST API
- [`CHANGELOG.md`](CHANGELOG.md): version history

## License

[Business Source License 1.1](LICENSE), © 2026 CX Ventures LLC. The source is
available and you may use it personally or inside your own organisation.
Selling it, hosting it for others or bundling it into a commercial product
needs a commercial licence. Each version becomes Apache-2.0 on 2030-09-30 or
four years after its release, whichever comes first.
Versions published before 2026-09-30 were released under the MIT licence.
