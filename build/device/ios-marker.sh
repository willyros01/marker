#!/usr/bin/env bash
# The Marker on the iPhone simulator (1.2.0, Willy's rule: every fix is tapped
# through on the iPhone simulator and the Android emulator). A TEST copy that
# talks only to the Firebase emulators and the local helper stand-in on this
# machine, driven through Safari's Web Inspector. Nothing live is touched.
# With LIVE=1 and an email address: a LIVE copy (live Firebase and the live
# helper, as golfers get it; only Web Inspector on) for the live email test.
set -Euo pipefail
LIVE="${LIVE:-0}"; ADDRESS="${1:-}"
ROOT="$PWD"; OUT="$ROOT/out-ios-marker"; mkdir -p "$OUT"
rm -rf /tmp/mk && mkdir -p /tmp/mk && git archive HEAD | tar -x -C /tmp/mk && cd /tmp/mk
bash build/ios-project.sh > /tmp/mkproj.log 2>&1 || { tail -40 /tmp/mkproj.log; echo "RESULT: the Xcode project could not be made"; exit 1; }
LIVE="$LIVE" python3 - <<'PY'
from pathlib import Path
import json, os
st = Path('www/store.js'); t = st.read_text()
old = 'new URLSearchParams(location.search).has("emulators")'
assert t.count(old) == 1, 'emulator switch not found'
if os.environ.get('LIVE') != '1':
    t = t.replace(old, 'true /* device test copy: emulators only */', 1)
    assert t.count('projectId: "demo-marker"') == 1
    t = t.replace('projectId: "demo-marker"', 'projectId: "demo-scorecard"', 1)
    st.write_text(t)
c = json.load(open('capacitor.config.json')); c.setdefault('ios', {})['webContentsDebuggingEnabled'] = True
json.dump(c, open('capacitor.config.json', 'w'), indent=2)
print('Marker iPhone LIVE copy: live Firebase and helper, Web Inspector on' if os.environ.get('LIVE') == '1' else 'Marker iPhone test copy: emulators only, test project demo-scorecard, Web Inspector on')
PY
npx cap copy ios > /tmp/mkcopy.log 2>&1 || { tail -20 /tmp/mkcopy.log; exit 1; }
grep -q '"webContentsDebuggingEnabled": true' ios/App/App/capacitor.config.json || { echo "RESULT: Web Inspector not switched on in the test copy"; exit 1; }
[ "$LIVE" = 1 ] || plutil -replace NSAppTransportSecurity -json '{"NSAllowsLocalNetworking":true}' ios/App/App/Info.plist
if [ "$LIVE" != 1 ]; then
  # Test copy only (Willy, 29 Nov 2026: the watch must be tested): the watch app
  # reads the card from the helper stand-in and signs in at the Firebase
  # emulator on this machine, instead of the live ones. The app sent to Apple
  # is not changed.
  python3 - <<'PY'
from pathlib import Path
fs = Path('ios/App/MarkerWatch/FollowStore.swift'); t = fs.read_text()
old = 'worker.hasPrefix("https://")'
assert t.count(old) == 1, 'watch: address check not found'
fs.write_text(t.replace(old, '(worker.hasPrefix("https://") || worker.hasPrefix("http://127.0.0.1"))'))
fn = Path('ios/App/Shared/FollowNet.swift'); t = fn.read_text()
for a, b in [("https://securetoken.googleapis.com/v1/token", "http://127.0.0.1:9099/securetoken.googleapis.com/v1/token"),
             ("https://identitytoolkit.googleapis.com/v1/accounts:signUp", "http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signUp")]:
    assert t.count(a) == 1, 'watch: ' + a
    t = t.replace(a, b)
fn.write_text(t)
print('watch test copy: reads the test system on this machine')
PY
  plutil -replace NSAppTransportSecurity -json '{"NSAllowsLocalNetworking":true}' ios/App/MarkerWatch/Info.plist
fi
PHONE_RT="$(xcrun simctl list runtimes -j | python3 -c 'import json,sys;r=[x for x in json.load(sys.stdin)["runtimes"] if x.get("platform")=="iOS" and x.get("isAvailable")];print(r[-1]["identifier"])')"
PHONE_DT="$(xcrun simctl list devicetypes -j | python3 -c '
import json,re,sys
t=[x for x in json.load(sys.stdin)["devicetypes"] if re.fullmatch(r"iPhone \d+", x["name"])]
t.sort(key=lambda x: int(x["name"].split()[1])); print(t[-1]["identifier"])')"
UDID="$(xcrun simctl create "Marker iPhone" "$PHONE_DT" "$PHONE_RT")"
export UDID
WATCH_UDID=""
if [ "$LIVE" != 1 ]; then
  WATCH_RT="$(xcrun simctl list runtimes -j | python3 -c 'import json,sys;r=[x for x in json.load(sys.stdin)["runtimes"] if x.get("platform")=="watchOS" and x.get("isAvailable")];print(r[-1]["identifier"] if r else "")')"
  WATCH_DT="$(xcrun simctl list devicetypes -j | python3 -c 'import json,sys;t=[x for x in json.load(sys.stdin)["devicetypes"] if "Apple Watch" in x["name"] and "Ultra" in x["name"]];print(t[-1]["identifier"] if t else "")')"
  [ -n "$WATCH_RT" ] && [ -n "$WATCH_DT" ] || { echo "RESULT: this Mac has no Apple Watch simulator"; exit 1; }
  WATCH_UDID="$(xcrun simctl create "Marker Watch" "$WATCH_DT" "$WATCH_RT")"
  xcrun simctl pair "$WATCH_UDID" "$UDID" > /dev/null || { echo "RESULT: the iPhone and the Apple Watch simulators could not be paired"; exit 1; }
  echo "iPhone and Apple Watch simulators paired"
fi
export WATCH_UDID
xcodebuild -project ios/App/App.xcodeproj -scheme App -configuration Debug -destination "id=$UDID" -derivedDataPath /tmp/ddm MARKETING_VERSION=1.2.0 CURRENT_PROJECT_VERSION=1 \
  CODE_SIGN_IDENTITY=- CODE_SIGNING_REQUIRED=YES CODE_SIGNING_ALLOWED=YES build > /tmp/xcbm.log 2>&1 || { tail -60 /tmp/xcbm.log; echo "RESULT: the test copy did not build"; exit 1; }
APP="$(find /tmp/ddm/Build/Products -maxdepth 2 -name 'App.app' -path '*iphonesimulator*' | head -1)"
echo "Test copy: $APP"
xcrun simctl boot "$UDID" || true; xcrun simctl bootstatus "$UDID" -b > /dev/null
# Only the iPhone is on at this point, so this is the iPhone's connection.
# A newly made simulator can take a while to open it on its first start: wait up to 2 minutes.
SOCK=""
for i in $(seq 1 60); do
  SOCK="$(lsof -aUc launchd_sim 2>/dev/null | grep -o '/private/tmp/com.apple.launchd[^ ]*/com.apple.webinspectord_sim.socket' | head -1)"
  [ -n "$SOCK" ] && break; sleep 2
done
[ -n "$SOCK" ] || { echo "RESULT: the iPhone simulator's inspection connection never opened"; exit 1; }
echo "Web Inspector socket (iPhone): ${SOCK:-not found}"
nohup ios_webkit_debug_proxy -s "unix:$SOCK" -F > /tmp/iwdp.log 2>&1 &
sleep 3
if [ -n "$WATCH_UDID" ]; then
  xcrun simctl boot "$WATCH_UDID" || true; xcrun simctl bootstatus "$WATCH_UDID" -b > /dev/null
  WAPP="$APP/Watch/MarkerWatch.app"
  [ -d "$WAPP" ] || { echo "RESULT: the watch app is not inside the iPhone app"; exit 1; }
  xcrun simctl install "$WATCH_UDID" "$WAPP" || { echo "RESULT: the watch app could not be installed on the watch simulator"; exit 1; }
  echo "Watch app installed on the Apple Watch simulator"
fi
cd "$ROOT"
if [ "$LIVE" = 1 ]; then node build/device/live-email-marker.mjs ios "$OUT" "$APP" "$ADDRESS"
else node build/device/flows-marker-120.mjs ios "$OUT" "$APP"; fi
