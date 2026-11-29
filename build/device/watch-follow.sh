#!/usr/bin/env bash
# Generated simulator copy only, with real card reads from local emulators.
set -Eeuo pipefail
ROOT="$PWD"
export WATCH_OUT="$ROOT/out-watch-follow"
mkdir -p "$WATCH_OUT"
node build/device/watch-follow.mjs seed
rm -rf /tmp/marker-watch-follow
mkdir -p /tmp/marker-watch-follow
git archive HEAD | tar -x -C /tmp/marker-watch-follow
cd /tmp/marker-watch-follow
bash build/ios-project.sh > "$WATCH_OUT/project.log" 2>&1
python3 "$ROOT/build/device/watch-test-copy.py" ios/App watch
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug \
  -destination "generic/platform=iOS Simulator" -derivedDataPath /tmp/watch-follow-dd \
  CODE_SIGNING_ALLOWED=NO MARKETING_VERSION=1.2.0 CURRENT_PROJECT_VERSION=1 \
  > "$WATCH_OUT/build.log" 2>&1 || { tail -60 "$WATCH_OUT/build.log"; exit 1; }
WAPP="$(find /tmp/watch-follow-dd/Build/Products -name MarkerWatch.app -path '*watchsimulator*' | head -1)"
[ -d "$WAPP" ] || { echo "Watch app missing"; exit 1; }
WATCH_UDID="$(xcrun simctl list devices available -j | python3 -c '
import json, sys
devices = json.load(sys.stdin)["devices"]
watches = [d["udid"] for runtime, ds in devices.items() if "watchOS" in runtime for d in ds if "Ultra" in d["name"]]
if not watches:
    raise SystemExit("No Apple Watch Ultra simulator available")
print(watches[-1])')"
export WATCH_UDID
xcrun simctl boot "$WATCH_UDID" 2>/dev/null || true
xcrun simctl bootstatus "$WATCH_UDID" -b
xcrun simctl install "$WATCH_UDID" "$WAPP"
cd "$ROOT"
node build/device/watch-follow.mjs check
