#!/usr/bin/env bash
# One short check (Willy, 29 Nov 2026), before a full Apple Watch test is built:
# can GitHub's Mac pair an iPhone simulator with an Apple Watch simulator so
# that The Marker's "Send to my watch" reaches The Marker on the watch?
# Nothing live is touched; nothing is sent to Apple.
set -Euo pipefail
ROOT="$PWD"; mkdir -p "$ROOT/shots"
bash build/ios-project.sh > /tmp/proj.log 2>&1 || { tail -30 /tmp/proj.log; echo "RESULT: the Xcode project could not be made"; exit 1; }
python3 - <<'PY'
import json
c = json.load(open('capacitor.config.json')); c.setdefault('ios', {})['webContentsDebuggingEnabled'] = True
json.dump(c, open('capacitor.config.json', 'w'), indent=2)
PY
npx cap copy ios > /dev/null 2>&1
xcodebuild build -project ios/App/App.xcodeproj -scheme App -configuration Debug -destination "generic/platform=iOS Simulator" \
  -derivedDataPath /tmp/dd CODE_SIGNING_ALLOWED=NO MARKETING_VERSION=1.2.0 CURRENT_PROJECT_VERSION=1 > /tmp/build.log 2>&1 || { tail -40 /tmp/build.log; echo "RESULT: did not build"; exit 1; }
APP="$(find /tmp/dd/Build/Products -maxdepth 2 -path '*iphonesimulator/App.app' | head -1)"
WAPP="$(find /tmp/dd/Build/Products -name MarkerWatch.app -path '*watchsimulator*' | head -1)"
echo "iPhone app: $APP"; echo "Watch app: $WAPP"
PHONE_RT="$(xcrun simctl list runtimes -j | python3 -c 'import json,sys;r=[x for x in json.load(sys.stdin)["runtimes"] if x.get("platform")=="iOS" and x.get("isAvailable")];print(r[-1]["identifier"])')"
WATCH_RT="$(xcrun simctl list runtimes -j | python3 -c 'import json,sys;r=[x for x in json.load(sys.stdin)["runtimes"] if x.get("platform")=="watchOS" and x.get("isAvailable")];print(r[-1]["identifier"] if r else "")')"
[ -n "$WATCH_RT" ] || { echo "RESULT: this Mac has no Apple Watch simulator"; exit 1; }
PHONE_DT="$(xcrun simctl list devicetypes -j | python3 -c '
import json,re,sys
t=[x for x in json.load(sys.stdin)["devicetypes"] if re.fullmatch(r"iPhone \d+", x["name"])]
t.sort(key=lambda x: int(x["name"].split()[1])); print(t[-1]["identifier"])')"
WATCH_DT="$(xcrun simctl list devicetypes -j | python3 -c 'import json,sys;t=[x for x in json.load(sys.stdin)["devicetypes"] if "Apple Watch" in x["name"] and "Ultra" in x["name"]];print(t[-1]["identifier"])')"
echo "iPhone: $PHONE_DT on $PHONE_RT"; echo "Watch: $WATCH_DT on $WATCH_RT"
P="$(xcrun simctl create "Pair iPhone" "$PHONE_DT" "$PHONE_RT")"
W="$(xcrun simctl create "Pair Watch" "$WATCH_DT" "$WATCH_RT")"
PAIR="$(xcrun simctl pair "$W" "$P" 2>&1)" || { echo "$PAIR"; echo "RESULT: the simulators could not be paired"; exit 1; }
echo "Paired: $PAIR"
xcrun simctl boot "$P"; xcrun simctl boot "$W"
xcrun simctl bootstatus "$P" -b > /dev/null; xcrun simctl bootstatus "$W" -b > /dev/null
xcrun simctl pair_activate "$PAIR" 2>/dev/null || true
xcrun simctl list pairs | sed -n 1,20p
xcrun simctl install "$P" "$APP"; xcrun simctl install "$W" "$WAPP"
xcrun simctl launch "$W" io.github.willyros01.marker.watchkitapp > /dev/null; sleep 8
xcrun simctl io "$W" screenshot shots/watch-before.png > /dev/null
SOCK="$(lsof -aUc launchd_sim 2>/dev/null | grep -o '/private/tmp/com.apple.launchd[^ ]*/com.apple.webinspectord_sim.socket' | head -1)"
nohup ios_webkit_debug_proxy -s "unix:$SOCK" -F > /tmp/iwdp.log 2>&1 &
sleep 3
UDID="$P" node build/device/watch-pair.mjs
xcrun simctl io "$W" screenshot shots/watch-after.png > /dev/null
cmp -s shots/watch-before.png shots/watch-after.png && echo "The watch screen did NOT change after the send." || echo "The watch screen changed after the send."
