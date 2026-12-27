# CXMeetings for iPhone Duo

The app opens the same WebKit dashboard as the Mac. The mini runs the desktop meeting engine, captures incoming Google Meet audio in Zen and transcribes locally with Parakeet. The phone takes the call in Google Meet. CXMeetings requests no microphone, camera or screen recording access on the phone.

## Join a call

1. Connect Tailscale. Choose an invite or paste a Meet link or code. Tap **Open Meet** and join on the Duo with the Google account shown. Keep the call open when you return to CXMeetings.
2. Set the time limit. You can load a staged brief, prep the meeting, edit the agenda, set private goals and select projects or context. **Choose files on Duo** accepts up to ten text, Markdown, JSON or YAML files of up to 1 MB each. The engine uses up to 8,000 characters from each. Live text sharing with companion apps on the mini is optional and resets for each call.
3. Inform participants, tap **Start Session** and confirm in the native alert. The mini looks for **Join here too**. It checks the account before joining and verifies microphone and camera state before and after admission. If Zen stalls at “Getting ready,” unlock the mini and bring Zen forward. **Cancel join** closes its tab.
4. Wait for **REC** and actual words. **Pause** drops speech until Resume. **Stop** ends the mini’s recording and leaves its tab. Leave the call on the phone separately. Closing either phone app does not reliably remove the mini. The time limit runs during pause. If disconnected, check Meet’s participant list.
5. The desktop dashboard saves the transcript, coach history, pulse, actions and chat. At stop the engine queues the summary and review. Mixed voices appear under **Meeting**. The review covers outcomes and open questions. Personal scores and talk share require known speakers. The phone never infers who spoke from a mixed track.

For a call without automatic AI or desktop sync, select **Transcript only** before starting. The separate lightweight client has saving off by default. A manually saved transcript stays on the mini. Unsaved results expire five minutes after stop. Only a confirmed coach request uses AI in this mode.

## In the workspace

The inside display keeps the transcript beside the meeting. On the outside display use **Transcript**, **Coach & cards** and **Outline**. **Stage** shows the desktop prompter. **Chat** keeps a thread with the meeting. The coach offers Quiet, Glance and Full, plus on-demand checks, automatic suggestions and a five-minute pulse. Fact-checking is optional in Settings. Suggestions require approval. **Research** starts a quick answer and deeper research. **More** contains Summary, Analysis, Mockup and Code. Generated code is available on the card.

Review decisions, commitments and open questions under Follow-up. Confirm task drafts to file them in CXTasks. CXMail saves drafts and opens them in the phone app for review. It does not send them. Publishing a card requires the dashboard’s second confirmation and creates a public link. Keep sensitive cards private.

The lock screen shows a local Live Activity without meeting names or text. Its status goes stale when iOS suspends updates. Reopen CXMeetings for current status. Enable the optional reminder for a local alert five minutes before the scheduled time limit. It cannot learn of an early stop while the phone is suspended.

## Data and access

- The full workspace uses the Claude subscription for meeting text and selected context. Cloud audio and metered APIs are disabled on this host. The mini does not save raw audio. Summaries stay with the meeting even if vault filing fails.
- On the mini, **Prep this meeting** can include up to three matching vault note excerpts in Claude’s context. **History** shows up to three matching earlier note excerpts locally until you attach one. These searches cover Markdown in `~/Documents/CX/Meetings` and its first two levels of subfolders.
- **Settings → Summaries** controls automatic filing in that Meetings folder. Only the final summary of an informed desktop-mode call qualifies. Rehearsals, calls under 100 words, redacted sessions and calls at least half covered by CXNotes are skipped. Existing unrelated notes are preserved. The mini uses its local copy of the desktop naming preferences.
- Syncthing continues to deliver laptop sessions to the mini’s receive-only `~/.meeting-copilot/sessions`. Completed, unredacted sessions are read as immutable snapshots into `~/.meeting-copilot/duo-sessions`. The mini never writes into the mirror or touches the Mac app’s listening ports.
- New desktop-mode calls are queued for the laptop after archiving. The mini uses the existing private `laptop` SSH alias and the laptop’s system Python. The first copy includes available prep, manifest and published link metadata. Subsequent sync covers action results, chat, task drafts and follow-up edits. It checks the last common revision inside a write transaction and leaves conflicting versions alone. The mini retries offline transfers every minute. A deletion stays local. Sync state lives in `~/.meeting-copilot/duo-archive.json`. Referenced evidence files must exist on the mini.
- The launch agent binds only to loopback port 17895. Tailscale Serve terminates HTTPS. The gateway checks the owner, exact host and peer for both requests and WebSockets. The native app starts and stops capture through a separate channel. Dashboard WebSockets cannot start or stop calls or inject speech. The dashboard only exposes its own routes and approved controls.

## Operating the service

Build the server with the pinned Node 24 from `scripts/fetch-node.sh`. Run `scripts/install-duo.sh` with the Zen container name, Google account and Duo Tailscale DNS label. The installer checks for an idle service first. The mini needs the existing Zen MCP, a signed-in English Meet container, ffmpeg, cached Parakeet and Claude CLI. Set the phone host in `CXMeetings/Client.swift`.

The optional vault connection uses `~/.ssh/cxmeetings-vault-loopback` with a separate pinned `.hosts` file. The corresponding authorized key accepts only 127.0.0.1, disables forwarding and terminals, and forces the pinned Node executable to run `server/duo/vault-helper.mjs` for the literal request `cxmeetings-vault`. The helper checks access, searches meeting notes or files the summary of a running end-of-call action. It checks CXNotes recording manifests for overlap. It never takes a file path. Keep the forced executable path current when upgrading the pinned Node version. A missing key or inaccessible folder appears in Settings. To revoke the connection, remove only its labeled authorized-key entry on the mini. Disabling automatic filing in Settings leaves lookups available.

To remove this listener, first end any live call. Run `tailscale serve --https=17895 off`, unload `gui/$(id -u)/io.cxventures.cxmeetings.duo` using launchctl bootout and remove its launch agent plist. Saved meetings are independent of the launch agent.

## Development

Generate the project with XcodeGen from this directory. The simulator suite uses a localhost-only fixture and a temporary home. Run `scripts/test-duo.sh` at the repository root after the server build. It uses the shared Duo simulator guard and passes extra flags to xcodebuild. The simulator fixture transport is excluded from device builds.

Run `npm test` and `MC_E2E_SERVER=. npm run e2e` under server. From the project root also run `node --test server/duo/*.test.mjs spike/MeetDuo/probe.test.mjs` and run `/usr/bin/python3 -B -m unittest test_archive` inside server/duo. The integration tests use synthetic meetings, scripted workers and separate databases. They neither join Meet nor create real tasks, drafts or public links.
