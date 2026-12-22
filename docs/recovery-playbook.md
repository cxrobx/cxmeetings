# Recovery Playbook

When the app or session is stuck, work this ladder top-to-bottom. Each step is cheap and narrows the cause.

## A. Is the server even up?
```
lsof -i :17890 -i :8078                # ports (17890 server, 8078 whisper)
pgrep -fl "Meeting Copilot.app|whisper-server|meeting-copilot/server"
tail -30 ~/.meeting-copilot/server.log
tail -30 ~/.meeting-copilot/app.log
```
- No listener on :17890 → server crashed or never started; app will be in degraded mode. Relaunch the app (ProcessSupervisor respawns). If it won't come up, check `server.log` for the real error.
- `NODE_MODULE_VERSION … requires 115` → gotcha #14. Run `./scripts/build-app.sh` — the new script self-verifies native modules.

## B. Zombie / orphan processes after start-stop cycles
```
# Safe: only targets our server + whisper, not other Node apps.
pkill -f "Meeting Copilot.app/Contents/Resources/server"
pkill -f whisper-server
sleep 1
lsof -i :17890 -i :8078
```
Relaunch the app. `ProcessSupervisor.cleanupOrphans()` also targets :17890 on its own at startup, but only the server port — whisper (8078) is intentionally not killed because notes4chris may share it.

## C. Meeting audio silent while mic works
```
grep "peak=" ~/.meeting-copilot/app.log | tail -20
```
- First check which backend ran: `grep -E "Process tap started|falling back to ScreenCaptureKit|ScreenCaptureKit started" ~/.meeting-copilot/app.log | tail -3`. With the process tap (default since 2026-09-21), `meeting peak=0.0000` while the other side is audibly talking means the System Audio Recording permission is missing or denied → gotcha #20, not ARK.
- `meeting peak=0.0000` consistently on the ScreenCaptureKit backend → gotcha #12. Identify ARK.driver:
  ```
  sudo sample coreaudiod 5 2>&1 | grep -i ARK.driver
  sudo launchctl list | grep rogueamoeba
  ```
  If ARK is loaded, the `including: apps` filter workaround (already in code) should already be capturing audio — if it still isn't, quarantine the Rogue Amoeba daemons during the session:
  ```
  sudo launchctl bootout system/com.rogueamoeba.arkaudiod 2>/dev/null
  sudo launchctl bootout system/com.rogueamoeba.loopbackd 2>/dev/null
  ```
- `mic peak=0.0000` while speaking → macOS TCC issue. Reset and re-grant:
  ```
  tccutil reset Microphone com.christopherrobinson.meeting-copilot
  tccutil reset ScreenCapture com.christopherrobinson.meeting-copilot
  ```

## D. Extraction / worker cards failing silently
```
grep -E "Extraction failed|api/anthropic|api/openai" ~/.meeting-copilot/server.log | tail -20
```
With `ANTHROPIC_API_KEY` set in `~/.meeting-copilot/.env`, extraction goes directly to the API (no CLI). If you see no API log line and a bare 502, the key isn't loading — verify `grep ANTHROPIC_API_KEY ~/.meeting-copilot/.env` returns a line and the server was restarted after you added it.

## E. Nothing else has worked
Restart the Mac. This genuinely clears stuck CoreAudio tap state (ARK, HAL plug-ins, aggregate devices) that no userspace command resets. Reserve for after A-D, but don't hesitate if they all come up clean and the symptom persists.
