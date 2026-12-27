#!/bin/zsh
# Run the native app against the real dashboard with synthetic history.
set -eu
cd "${0:A:h:h}"
node=$(scripts/fetch-node.sh)
root=/Volumes/cxb/Offload/tmp
[[ -d "$root" ]] || root=$TMPDIR
scratch=$(mktemp -d "$root/cxmeet-ui.XXXXXX")
env -i HOME="$scratch" TMPDIR="$scratch" PATH=/usr/bin:/bin "$node" server/duo/ui-fixture.mjs >"$scratch/fixture.log" 2>&1 &
fixture=$!
cleanup() {
  kill "$fixture" 2>/dev/null || true
  wait "$fixture" 2>/dev/null || true
  if [[ "$root" == /Volumes/* ]]; then scratch-rm "$scratch"; else rm -rf -- "$scratch"; fi
}
trap cleanup EXIT
for i in {1..50}; do
  if grep -q 'Fixture ready' "$scratch/fixture.log"; then break; fi
  if ! kill -0 "$fixture" 2>/dev/null; then cat "$scratch/fixture.log"; exit 1; fi
  sleep .2
done
grep -q 'Fixture ready' "$scratch/fixture.log" || exit 1
dest=$(cx-sim-pool duo)
xcodebuild -project ios/CXMeetings.xcodeproj -scheme CXMeetings -destination "platform=iOS Simulator,id=$dest" "$@" test
