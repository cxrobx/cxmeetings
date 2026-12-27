#!/bin/zsh
# Install the Duo gateway. The standalone desktop listener stays private.
set -eu
umask 077
cd "${0:A:h:h}"
if (( $# != 3 )); then
  echo "Usage: scripts/install-duo.sh zen-container google-account duo-dns-label" >&2
  exit 2
fi
node=$(scripts/fetch-node.sh)
label=io.cxventures.cxmeetings.duo
plist="$HOME/Library/LaunchAgents/$label.plist"
target="gui/$(id -u)"
ts=/Applications/Tailscale.app/Contents/MacOS/Tailscale
port=17895
[[ -f server/dist/index.js && -f server/dist/session/root.js && -x "$node" ]] || { echo 'Build the server first.' >&2; exit 1; }
# Do not replace an unrelated Serve route or interrupt a call.
"$ts" serve status --json | "$node" -e '
const state=JSON.parse(require("fs").readFileSync(0,"utf8"));
const route=Object.entries(state.Web||{}).find(([k])=>k.endsWith(":17895"))?.[1];
if(route && route.Handlers?.["/"]?.Proxy!=="http://127.0.0.1:17895") process.exit(1);'
host=$("$ts" status --json | "$node" -e 'process.stdout.write(JSON.parse(require("fs").readFileSync(0,"utf8")).Self.DNSName.replace(/\.$/,""))')
if launchctl print "$target/$label" >/dev/null 2>&1; then
  curl -fsS -H 'X-CXMeetings: ios-v1' "https://$host:$port/v1/status" | "$node" -e '
  const state=JSON.parse(require("fs").readFileSync(0,"utf8"));
  if(state.phase!=="idle"){ console.error("Clear or finish the current Duo session first.");process.exit(1)}'
  launchctl bootout "$target/$label"
elif lsof -nP -iTCP:$port -sTCP:LISTEN >/dev/null; then
  echo 'Duo port already in use.' >&2
  exit 1
fi
python3 - "$plist" "$label" "$node" "$PWD" "$@" <<'PY'
import os,sys,plistlib
dest,label,node,root,*args=sys.argv[1:]
job=dict(Label=label,ProgramArguments=[node,root+'/server/duo/main.mjs',*args],WorkingDirectory=root,
         EnvironmentVariables=dict(HOME=os.path.expanduser('~'),PATH=os.path.dirname(node)+':/opt/homebrew/bin:'+os.path.expanduser('~/.local/bin')+':/usr/bin:/bin:/usr/sbin:/sbin'),
         StandardErrorPath=os.path.expanduser("~/Library/Logs/CXMeetingsDuo-startup.log"),RunAtLoad=True,KeepAlive=True,ThrottleInterval=20,ExitTimeOut=45)
with open(dest,'wb') as f:plistlib.dump(job,f)
PY
launchctl bootstrap "$target" "$plist"
ready=0
for i in {1..20}; do
  if [[ "$(curl --max-time 1 -s -o /dev/null -w '%{http_code}' "http://127.0.0.1:$port/v1/status" || true)" == 403 ]];then ready=1;break;fi
  sleep 1
done
((ready)) || { launchctl bootout "$target/$label"; echo 'Duo listener unavailable.' >&2; exit 1; }
"$ts" serve --bg --https=$port $port
curl -fsS -H 'X-CXMeetings: ios-v1' "https://$host:$port/v1/status" | "$node" -e '
const state=JSON.parse(require("fs").readFileSync(0,"utf8"));
if(state.phase!=="idle")process.exit(1); console.log("Ready for the Duo.")'
