# CXMeetings for iPhone Duo

The iOS app uses SwiftUI and WebKit, like the Mac app. The Mac mini handles Meet audio, local transcription, history and the desktop coach. Google Meet on the phone remains the call client. The app requests no microphone, camera or screen-recording access.

The sample meeting shows [replay on the inside display](../docs/media/cxmeetings-duo-open.png) and [formatted notes on the outside display](../docs/media/cxmeetings-duo-closed.png).

## Take a call

1. Connect Tailscale. Enter a Google Meet link or code on the start screen. Tap **Open Meet** and join on the Duo using the account shown.
2. Keep Meet open and return to CXMeetings. Set a time limit. Saving is off by default. Tap **Join on the mini**. After informing everyone about transcription, confirm **Participants informed — Start**.
3. Look for **REC** and check that the words appear. If Zen stalls at “Getting ready” on a locked mini, unlock it and bring Zen forward. The mini waits up to 90 seconds for initial setup. It only uses **Join here too**, and checks mute before and after admission. A missing option or the wrong account stops the join.
4. The open Duo puts the transcript beside the coach. On the outside screen switch between Transcript, Coach & cards, and Outline. Use **More** for wrap-up and notes. A confirmed coach action sends meeting text to the desktop Claude subscription. No worker starts automatically.
5. **Pause** drops speech until Resume. **Stop** closes the mini’s tab. Leave on the phone separately. Switching apps or leaving the call on the phone does not reliably remove the mini. The time limit still runs while paused. If the mini loses its connection, check the participant list in Meet.

## Read a past meeting

Open **View Past Sessions** under the start form. Choose a title to open **Session Replay**. Use **All**, **You**, **Meeting** and search to filter the transcript. The six stats summarize the full session. Live speech appears newest first and replay reads in chronological order. A dash under **You** means the mini received mixed audio.

The coach history, formatted notes and self-reviews are in the main column. Tap **Outline** to jump to headings and see the agenda. **Chat** opens the conversation. **Stage** enlarges the transcript. The theme button switches between the mini’s current dashboard appearance and the opposite theme for this launch.

## What is shared

The Mac list reads completed database snapshots from the mini’s existing one-way desktop mirror. Only meetings with readable transcript rows appear. Each saved Duo transcript gets its own desktop-format database under `~/.meeting-copilot/duo-sessions` on the mini. There is no reverse sync, vault write or shared transcript. Unsaved results and on-demand responses expire five minutes after stop or when cleared. New replies to past meetings last for that view. Audio is processed in memory. A live Meet provides mixed voices, without speaker attribution.

The app includes agenda and attendees, archive and transcript search, live controls, coach suggestions, check-ins, missed items, wrap-up, meeting notes and questions. Desktop chat and cards can be read. Desktop calendar automation, staged prep, continuous suggestions, research, mockups, publishing, mail and task actions remain on the Mac.

## Running the service

Use the repo’s pinned Node 24 and built server modules. The mini also needs the existing Zen MCP, signed-in Zen container with Meet in English, ffmpeg, the locally cached Parakeet model and Claude CLI. From the project root, run `scripts/install-duo.sh` with the Zen container name, Google account and Duo Tailscale DNS label as its three arguments. The generated per-user launch agent starts at login. It serves only the narrow native API on loopback port 17895. Tailscale Serve provides HTTPS. The listener checks the owner, source device and host. The only accepted devices are the configured phone and the mini. Set the client host in `CXMeetings/Client.swift` to match that mini.

Stop any meeting first. To remove the dedicated route and service on the mini, run `tailscale serve --https=17895 off`, unload `gui/$(id -u)/io.cxventures.cxmeetings.duo` with launchctl bootout, and remove its launch agent plist. Saved meetings are independent of the launch agent.

## Development

The phone bundles the Mac dashboard HTML, CSS, JetBrains Mono fonts, Marked and DOMPurify directly from `server/web` and `server/vendor`. Keep the parent checkout when generating or building the project. The mini returns desktop appearance tokens through `/v1/appearance`. The WebKit view has no network access. Its isolated controller in `CXMeetings/Web` receives Swift snapshots and requests native actions. The Mac dashboard controller, publication tools and localhost service stay on the desktop.

The Xcode project is generated from `project.yml` with XcodeGen. Open the CXMeetings scheme in Xcode 27.3. The tests use iOS 27.2 on the Duo and a simulator-only fixture transport. Run the scheme’s tests on a Duo with the shared build guard. The UI tests cover the outside and inside displays and return the simulator to closed. The hinge helper is shared in design with CXMail.

Run `node --test server/duo/service.test.mjs spike/MeetDuo/probe.test.mjs` from the repository root after building the desktop server. These tests never join a real meeting. The disposable web rehearsal has its own listener and fixed room. It is not required by the app.
