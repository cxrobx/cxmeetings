# CXMeetings Duo rehearsal

Can Google Meet deliver the Duo's microphone to a second connection on the same Google account? This disposable test uses the mini's signed-in Zen and a small private phone page. No iOS app installation is required.

1. Open the private HTTPS page on the Duo with Tailscale connected. Use its link to join the empty test room on the indicated account. Keep the call open and the Duo microphone unmuted.
2. Return to the page, confirm everyone is informed, and tap **Join on the mini**. The additional connection is visible in Meet. Only **Join here too** is eligible. A missing option, a different account or an unexpected room stops the test.
3. Once the page says **Mini joined**, say the prompt. Look for the actual words within about ten seconds. A track count alone proves nothing. In an empty Meet, three silent audio tracks can exist before anyone speaks.
4. For the second voice check, have an informed participant say a different phrase. Verify each phrase separately. The transcript does not identify speakers. **Suggest what to say** is optional and sends the text to the existing CXMeetings coach on the Claude subscription.
5. Stop on the page or wait for the two-minute cutoff. Confirm the mini leaves, then leave on the phone. Clear results or wait five minutes.

## Implementation

The private test URL is supplied in a local file. The HTTP service accepts no meeting URL or browser commands. It binds to loopback and requires the Tailscale Serve owner and source address to match the configured Duo or the mini. Use only an isolated, invitation-free room. Do not point it at a client meeting.

The browser adapter opens a fresh tab in an existing signed-in container. It relies on English Meet labels and waits for the in-call controls to settle before reading audio. The rehearsal uses short, overlapping in-memory Opus clips from Meet audio elements. It never calls getUserMedia or records system output. It depends on Meet exposing incoming audio through these elements. A browser or Meet change may break that assumption. The mini runs its existing offline Parakeet model and the server's transcription, deduplication and on-demand coach modules. The production HTTP service, archive, vault and shared transcript are never opened for writing.

## Local setup and tests

Use the repo's pinned Node, built server modules, installed Zen MCP, ffmpeg and the existing parakeet-mlx tool with the model cached. Set the room file to a private canonical Meet URL, mode 0600. Pass its path, the Zen container, the expected Google account and the Duo's Tailscale DNS label as four positional arguments to main.mjs. Publish only the dedicated loopback listener on HTTPS port 17894 via Tailscale Serve. Retire the Serve route when the rehearsal is over.

Run `node --test spike/MeetDuo/probe.test.mjs` from the repository root. The tests use a simulated meeting and mobile WebKit. They do not join Google Meet. A successful live test requires a distinguishable spoken phrase arriving from the actual Duo.
