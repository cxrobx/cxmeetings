# CXMeetings for iPhone Duo

A native SwiftUI app in the Mac app's font and vault colors. The mini runs the desktop meeting engine, captures incoming Google Meet audio in Zen and transcribes locally with Parakeet. The phone takes the call in Google Meet. CXMeetings requests no microphone, camera or screen recording access on the phone.

## The screens

- **Home** opens on the next call with its agenda, then promises still open from past calls, then recent meetings. The bar at the bottom takes a pasted Meet link or code. The next call comes from the mini's staged preps and invites, and from the phone's calendar once you allow it.
- **Promises** are the action items your past summaries assign to you. Marking one done is kept on the mini in `~/.meeting-copilot/duo-done.json`. It changes no meeting or CXTasks task.
- **In a call** the line to say comes first, then approvals and finished cards, with the agenda and transcript beside them on the inside display. iOS puts the controls in the Duo's side strip.
- **After a call** the meeting opens on four tabs. **Notes** is the summary. **Review** leads with the three scores, how each moved since the last call, and what to try next time. **To do** lists the notes' next steps, the follow-up email and the lines the tracker heard. If the email was changed on another device, it asks which version to keep. **Transcript** can be searched, and sits beside the other tabs on the inside display.
- **Chat** is the meeting's one thread. It works during a call and after it. An answer finishes on the mini when the phone locks, and a question you typed stays put when you close the chat or lose the connection. Touch and hold a transcript line to ask about it.
- **Settings** holds the coach, pace and Obsidian choices kept on the mini, plus this iPhone's calendar and reminder.
- **Open the Mac dashboard** in the menus opens the web dashboard, for Stage, mockups, publishing, evidence and editing a tracked line.

## Join a call

1. Connect Tailscale. Tap the next call, or paste a link. **Prep** (or **Edit prep**) holds the goals, agenda, prep, projects, files and time limit. **Choose files on Duo** accepts up to ten text, Markdown, JSON or YAML files of up to 1 MB each. The engine uses up to 8,000 characters from each. Live text sharing with companion apps on the mini is optional and resets for each call.
2. **Join and start** opens Google Meet. Join there with the Google account shown and keep the call open. When you return to CXMeetings it asks you to confirm that participants are informed. If you are already in the call, **I'm on it** asks straight away. Nothing starts before that confirmation.
3. The mini looks for **Join here too**. It checks the account before joining and verifies microphone and camera state before and after admission. If Zen stalls at “Getting ready,” unlock the mini and bring Zen forward. **Cancel join** closes its tab.
4. Wait for **REC** and actual words. **Pause** drops speech until Resume. **Stop** ends the mini’s recording and leaves its tab. Leave the call on the phone separately. Closing either phone app does not reliably remove the mini. The time limit runs during pause. If disconnected, check Meet’s participant list.
5. The mini saves the transcript, coach history, pulse, actions and chat. At stop the engine queues the summary and review. Mixed voices appear under **Meeting**. The review covers outcomes and open questions. Personal scores and talk share require known speakers. The phone never infers who spoke from a mixed track.

For a call without automatic AI or desktop sync, select **Transcript only** before starting. The separate lightweight client has saving off by default. A manually saved transcript stays on the mini. Unsaved results expire five minutes after stop. Only a confirmed coach request uses AI in this mode.

## Notes and reviews written again

**Write the notes** appears when a call has none, for example because Claude was at its plan limit when it ended. **Review this call** and **Review it again** do the same for the review. The phone sends `POST /v1/rewrite` and the mini does the work (`server/duo/rewrite.mjs`), two at a time, for up to 15 minutes. The meeting's own `rewrites` field says how it is going. A failure or a limit message never replaces a saved page. It refuses while the call is still going, and asks you to try again if the transcript changed while it was writing. Redacted lines are left out. Notes written this way stay with the meeting, because the vault only accepts a note from a call as it ends.

## In the Mac dashboard

The inside display keeps the transcript beside the meeting. On the outside display use **Transcript**, **Coach & cards** and **Outline**. **Stage** shows the desktop prompter. **Chat** keeps a thread with the meeting. The coach offers Quiet, Glance and Full, plus on-demand checks, automatic suggestions and a five-minute pulse. Fact-checking is optional in Settings. Suggestions require approval. **Research** starts a quick answer and deeper research. **More** contains Summary, Analysis, Mockup and Code. Generated code is available on the card.

Review decisions, commitments and open questions under Follow-up. Confirm task drafts to file them in CXTasks. CXMail saves drafts and opens them in the phone app for review. It does not send them. Publishing a card requires the dashboard’s second confirmation and creates a public link. Keep sensitive cards private.

The lock screen shows a local Live Activity without meeting names or text. Its status goes stale when iOS suspends updates. Reopen CXMeetings for current status. Enable the optional reminder for a local alert five minutes before the scheduled time limit. It cannot learn of an early stop while the phone is suspended.

## Data and access

- The Mac dashboard and the native screens use the Claude subscription for meeting text and selected context. Cloud audio and metered APIs are disabled on this host. The mini does not save raw audio. Summaries stay with the meeting even if vault filing fails.
- On the mini, **Prep this meeting** can include up to three matching vault note excerpts in Claude’s context. **History** shows up to three matching earlier note excerpts locally until you attach one. These searches cover Markdown in `~/Documents/CX/Meetings` and its first two levels of subfolders.
- **Settings → Summaries** controls automatic filing in that Meetings folder. Only the final summary of an informed desktop-mode call qualifies. Rehearsals, calls under 100 words, redacted sessions and calls at least half covered by CXNotes are skipped. Existing unrelated notes are preserved. The mini uses its local copy of the desktop naming preferences.
- Syncthing continues to deliver laptop sessions to the mini’s receive-only `~/.meeting-copilot/sessions`. Completed, unredacted sessions are read as immutable snapshots into `~/.meeting-copilot/duo-sessions`. The mini never writes into the mirror or touches the Mac app’s listening ports. A meeting it can only read from the mirror opens read-only on the phone (`editable: false`).
- New desktop-mode calls are queued for the laptop after archiving. The mini uses the existing private `laptop` SSH alias and the laptop’s system Python. The first copy includes available prep, manifest and published link metadata. Subsequent sync covers action results, chat, task drafts and follow-up edits. It checks the last common revision inside a write transaction and leaves conflicting versions alone. The mini retries offline transfers every minute. A deletion stays local. Sync state lives in `~/.meeting-copilot/duo-archive.json`. Referenced evidence files must exist on the mini.
- The launch agent binds only to loopback port 17895. Tailscale Serve terminates HTTPS. The gateway checks the owner, exact host and peer for both requests and WebSockets. The native app starts and stops capture through a separate channel. Its live feed (`/v1/live`) and the dashboard WebSocket cannot start or stop calls or inject speech. `/v1/desk/` passes a short list of the dashboard's own routes to the native screens (`nativeRoutes` in `server/duo/dashboard.mjs`) and refuses the rest. The dashboard only exposes its own routes and approved controls.

## Operating the service

Build the server with the pinned Node 24 from `scripts/fetch-node.sh`. Run `scripts/install-duo.sh` with the Zen container name, Google account and Duo Tailscale DNS label. The installer checks for an idle service first. The mini needs the existing Zen MCP, a signed-in English Meet container, ffmpeg, cached Parakeet and Claude CLI. Copy `MiniHost.example.swift` to `CXMeetings/MiniHost.swift` and set the mini’s Tailscale name there. Git ignores the copy, and the app does not build without it.

The optional vault connection uses `~/.ssh/cxmeetings-vault-loopback` with a separate pinned `.hosts` file. The corresponding authorized key accepts only 127.0.0.1, disables forwarding and terminals, and forces the pinned Node executable to run `server/duo/vault-helper.mjs` for the literal request `cxmeetings-vault`. The helper checks access, searches meeting notes or files the summary of a running end-of-call action. It checks CXNotes recording manifests for overlap. It never takes a file path. Keep the forced executable path current when upgrading the pinned Node version. A missing key or inaccessible folder appears in Settings. To revoke the connection, remove only its labeled authorized-key entry on the mini. Disabling automatic filing in Settings leaves lookups available.

To remove this listener, first end any live call. Run `tailscale serve --https=17895 off`, unload `gui/$(id -u)/io.cxventures.cxmeetings.duo` using launchctl bootout and remove its launch agent plist. Saved meetings are independent of the launch agent.

## Development

Generate the project with XcodeGen from this directory. The simulator suite uses a localhost-only fixture and a temporary home. Run `scripts/test-duo.sh` at the repository root after the server build. It uses the shared Duo simulator guard and passes extra flags to xcodebuild. The simulator fixture transport is excluded from device builds.

Run `npm test` and `MC_E2E_SERVER=. npm run e2e` under server. From the project root also run `node --test server/duo/*.test.mjs spike/MeetDuo/probe.test.mjs` and run `/usr/bin/python3 -B -m unittest test_archive` inside server/duo. The integration tests use synthetic meetings, scripted workers and separate databases. They neither join Meet nor create real tasks, drafts or public links.
