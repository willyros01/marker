#!/usr/bin/env bash
# Willy's console app: simulator tests, then an Ad Hoc build for his own
# iPhone and iPad (no App Store, no TestFlight). Run by
# .github/workflows/console-adhoc.yml on a GitHub Mac with Xcode 27.
# The app's code is in willyros01/console, checked out at ./console-src.
# Stops at the first failure.
# Two kinds of run (Willy, 4 Dec 2026, laid out like SpendRecorder's workflow):
#   MODE=test DEVICE=iPhone|iPad  -> all simulator tests on that one simulator
#                                    (the iPhone and iPad copies run at the same time)
#   MODE=build                    -> once both have passed: register devices, sign, publish
set -Eeuo pipefail
MODE="${MODE:-build}"
SRC="$PWD/console-src"
TMP="${RUNNER_TEMP:-/tmp}"
if [ "$MODE" = build ]; then
  for v in ASC_KEY_ID ASC_ISSUER_ID ASC_KEY_P8 APPLE_TEAM_ID; do
    [ -n "${!v:-}" ] || { echo "RESULT: not started — the Apple secret $v is not set."; exit 1; }
  done
fi
VERSION="$(tr -d '[:space:]' < "$SRC/VERSION")"
[[ "$VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "RESULT: console VERSION is not X.Y.Z"; exit 1; }
BUILD="${RUN_NUMBER:-1}"
echo "Console $VERSION, build $BUILD, Xcode: $(xcodebuild -version | head -1)"

echo "--- 1. Make the Xcode project"
command -v xcodegen >/dev/null || brew install xcodegen >/dev/null
(cd "$SRC" && xcodegen generate --quiet)

pick() {  # newest available simulator whose name starts with $1
  xcrun simctl list devices available -j | /usr/bin/python3 -c '
import json,sys,re
want=sys.argv[1]; best=None
for rt,devs in json.load(sys.stdin)["devices"].items():
  if "iOS" not in rt: continue
  v=tuple(int(x) for x in re.findall(r"\d+",rt.split("iOS")[-1])[:2])
  for d in devs:
    if d["name"].startswith(want) and d.get("isAvailable"):
      if best is None or v>best[0]: best=(v,d["udid"],d["name"])
print(best[1] if best else "")' "$1"
}

# Each test in plain words, on this run's own GitHub page (Willy's rule).
words() {
  /usr/bin/python3 -c '
import re,sys,os
kind=sys.argv[1]; out=[]
for line in sys.stdin:
  m=re.search(r"Test Case .-\[ConsoleUITests\.ConsoleUITests test\d+_(\w+)\]. (passed|failed)", line)
  if m:
    words=re.sub(r"(?<!^)([A-Z])", r" \1", m.group(1)).lower().capitalize()
    out.append(("PASS" if m.group(2)=="passed" else "FAIL")+" — "+words+" ("+kind+" simulator)")
for o in out: print("  "+o)
p=os.environ.get("GITHUB_STEP_SUMMARY")
if p and out:
  with open(p,"a") as f: f.write("\n".join("- "+o for o in out)+"\n")' "$1"
}
[ -n "${GITHUB_STEP_SUMMARY:-}" ] && echo "### Console app — simulator tests" >> "$GITHUB_STEP_SUMMARY"


if [ "$MODE" = test ]; then
  kind="${DEVICE:?DEVICE must be iPhone or iPad}"
  # Build the app and its tests once, for every simulator (4 Dec 2026: the iPad no longer rebuilds it).
  echo "--- 2. Build the app for the simulator tests"
  ( while sleep 60; do echo "  $(TZ=America/Toronto date +%-I:%M) — still building the app for the tests"; done ) & BEAT=$!
  xcodebuild build-for-testing -project "$SRC/Console.xcodeproj" -scheme Console -destination "generic/platform=iOS Simulator" \
    -derivedDataPath "$TMP/dd" CODE_SIGN_STYLE=Manual CODE_SIGN_IDENTITY="-" DEVELOPMENT_TEAM="" PROVISIONING_PROFILE_SPECIFIER="" \
    > "$TMP/build-for-testing.log" 2>&1 || { kill $BEAT 2>/dev/null; tail -n 60 "$TMP/build-for-testing.log"; echo "RESULT: the app did not build for the simulator tests"; exit 1; }
  kill $BEAT 2>/dev/null || true; echo "  The app is built for the tests."

  # One run of all tests on one simulator. Apple's test program sometimes freezes (4 Dec 2026, iPad:
  # stuck 30 minutes before the first test, then crashed). If its log does not move for 10 minutes,
  # or it crashes before the first test, this answers "stuck" (2), not failed (1); the simulator is
  # then reset and all its tests run once more (a full run).

  run_tests() {   # $1 = kind, $2 = simulator id, $3 = log
    xcodebuild test-without-building -project "$SRC/Console.xcodeproj" -scheme Console -destination "id=$2" \
      -derivedDataPath "$TMP/dd-$1" -resultBundlePath "$TMP/tests-$1-$(date +%s).xcresult" \
      > "$3" 2>&1 &
    # Every 10 seconds: has the test log moved? A running test writes to it all the time, so
    # 10 minutes with no movement (before or during the tests) means it is frozen (Willy, 4 Dec 2026).
    local pid=$! still=0 size=0 now=0 shown=0 n tick=0 line
    # How many tests there are, counted from the test file (it was fixed at 9 and read "11 of 9", 27 Dec 2026)
    local total; total=$(grep -cE 'func test[0-9]+_' "$SRC/ConsoleUITests/ConsoleUITests.swift" 2>/dev/null || echo "?")
    while kill -0 "$pid" 2>/dev/null; do
      sleep 10; tick=$((tick + 10))
      # Show each finished test on the run page as it happens, in plain words (Willy, 4 Dec 2026)
      n=$(grep -cE "Test Case '-\[.*\]' (passed|failed)" "$3" 2>/dev/null || true); n=${n:-0}
      if [ "$n" -gt "$shown" ]; then
        grep -E "Test Case '-\[.*\]' (passed|failed)" "$3" | sed -n "$((shown + 1)),${n}p" | while IFS= read -r line; do
          t=$(printf '%s' "$line" | sed -E "s/.*test([0-9]+)_([A-Za-z]+).*' (passed|failed).*/\1 \2 \3/")
          printf '  %s test %s of %s: %s\n' "$([ "${t##* }" = passed ] && echo PASS || echo FAIL)" "${t%% *}" "$total" "$(printf '%s' "$t" | cut -d' ' -f2 | sed -E 's/([A-Z])/ \1/g' | sed 's/^ //')"
        done
        shown=$n
      elif [ $((tick % 60)) = 0 ]; then
        echo "  $(TZ=America/Toronto date +%-I:%M) — $1 tests running, $n of $total done"
      fi
      now=$(wc -c < "$3" 2>/dev/null || echo 0)
      if [ "$now" = "$size" ]; then still=$((still + 10)); else still=0; size=$now; fi
      if [ "$still" -ge 600 ]; then
        kill "$pid" 2>/dev/null || true; sleep 5; kill -9 "$pid" 2>/dev/null || true
        echo "  The $1 simulator's tests froze: no movement for 10 minutes."
        return 2
      fi
    done
    if wait "$pid"; then return 0; fi
    if grep -q "Test Case '-\[" "$3"; then return 1; fi
    echo "  The $1 simulator's test program stopped before the first test:"; grep -E "encountered an error|crashed" "$3" | tail -n 3 || true
    return 2
  }

  start_sim() {   # $1 = simulator id; fully up before the tests start, within 5 minutes
    xcrun simctl boot "$1" 2>/dev/null || true
    xcrun simctl bootstatus "$1" -b > /dev/null 2>&1 &
    local bp=$! waited=0
    while kill -0 "$bp" 2>/dev/null; do
      sleep 5; waited=$((waited + 5))
      if [ "$waited" -ge 300 ]; then
        kill "$bp" 2>/dev/null || true
        echo "  The simulator did not finish starting within 5 minutes."
        return 1
      fi
    done
    wait "$bp"
  }


  SIM="$(pick "$kind")"
  [ -n "$SIM" ] || { echo "RESULT: no $kind simulator on this Mac"; exit 1; }
  echo "--- 3. Simulator tests on an $kind ($(xcrun simctl list devices | grep "$SIM" | sed 's/^ *//' | cut -d'(' -f1))"
  # The on-screen keyboard must come up when a field is tapped (no Mac keyboard attached to the simulator).
  defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false || true
  cp -R "$TMP/dd" "$TMP/dd-$kind"
  if ! start_sim "$SIM"; then
    echo "  Resetting the $kind simulator and starting it again."
    xcrun simctl shutdown "$SIM" 2>/dev/null || true; xcrun simctl erase "$SIM" 2>/dev/null || true
    start_sim "$SIM" || { echo "RESULT: the $kind simulator did not start, even after a reset"; exit 1; }
  fi
  # Warm-up (27 Dec 2026): on a freshly started simulator the FIRST app launch can take longer than the
  # test program waits ("Timed out while launching application"). Install and open the app once here,
  # so the tests start on a simulator that has already opened it. Up to 3 minutes, a line each 30 seconds.
  warm_up() {   # $1 = simulator id
    local appdir="$TMP/dd-$kind/Build/Products/Debug-iphonesimulator/Console.app" t=0
    xcrun simctl install "$1" "$appdir" || return 1
    ( xcrun simctl launch "$1" io.github.willyros01.console -uitest-mock -uitest-reset > /dev/null 2>&1 ) &
    local lp=$!
    while kill -0 "$lp" 2>/dev/null; do
      sleep 5; t=$((t + 5))
      [ $((t % 30)) = 0 ] && echo "  $(TZ=America/Toronto date +%-I:%M) — still opening the app once before the tests"
      if [ "$t" -ge 180 ]; then kill "$lp" 2>/dev/null || true; return 1; fi
    done
    wait "$lp" || return 1
    sleep 5; xcrun simctl terminate "$1" io.github.willyros01.console 2>/dev/null || true
    echo "  The app opened once on the $kind simulator (warm-up done)."
  }
  if ! warm_up "$SIM"; then
    echo "  The app did not open on the first try: resetting the $kind simulator and trying once more."
    xcrun simctl shutdown "$SIM" 2>/dev/null || true; xcrun simctl erase "$SIM" 2>/dev/null || true
    start_sim "$SIM" || { echo "RESULT: the $kind simulator did not start after the reset"; exit 1; }
    warm_up "$SIM" || { echo "RESULT: the app would not open on the $kind simulator, even after a reset"; exit 1; }
  fi
  LOG="$TMP/test-$kind.log"
  rc=0; run_tests "$kind" "$SIM" "$LOG" || rc=$?
  if [ "$rc" = 2 ]; then
    # Frozen (10 minutes without movement): reset this simulator and run all its tests once more.
    echo "  Resetting the $kind simulator and running all its tests again."
    xcrun simctl shutdown "$SIM" 2>/dev/null || true
    xcrun simctl erase "$SIM" 2>/dev/null || true
    start_sim "$SIM" || { echo "RESULT: the $kind simulator did not start after the reset"; exit 1; }
    rc=0; run_tests "$kind" "$SIM" "$LOG" || rc=$?
  fi
  words "$kind" < "$LOG"
  if [ "$rc" != 0 ]; then
    grep -E "error:|XCTAssert|: error" "$LOG" | tail -n 30 || true
    echo "--- last lines of the $kind test log:"; tail -n 40 "$LOG" || true
    mkdir -p out && cp "$LOG" "out/test-$kind.log" || true
    echo "RESULT: the $kind simulator tests FAILED — nothing will be built"; exit 1
  fi
  echo "RESULT: PASS — all $kind simulator tests"
  exit 0
fi

echo "--- 2. Make sure Willy's iPhone and iPad are registered with Apple"
node build/console/devices.mjs "$SRC/devices.txt"

echo "--- 3. Archive"
mkdir -p "$TMP/keys"
KEY="$TMP/keys/AuthKey_${ASC_KEY_ID}.p8"
printf '%s\n' "$ASC_KEY_P8" > "$KEY"
trap 'rm -rf "$TMP/keys"' EXIT
AUTH=(-allowProvisioningUpdates -authenticationKeyPath "$KEY" -authenticationKeyID "$ASC_KEY_ID" -authenticationKeyIssuerID "$ASC_ISSUER_ID")
xcodebuild archive -project "$SRC/Console.xcodeproj" -scheme Console -configuration Release \
  -destination "generic/platform=iOS" -archivePath "$TMP/Console.xcarchive" "${AUTH[@]}" \
  DEVELOPMENT_TEAM="$APPLE_TEAM_ID" CODE_SIGN_STYLE=Automatic CODE_SIGN_IDENTITY="-" AD_HOC_CODE_SIGNING_ALLOWED=YES \
  MARKETING_VERSION="$VERSION" CURRENT_PROJECT_VERSION="$BUILD" \
  > "$TMP/archive.log" 2>&1 || { tail -n 60 "$TMP/archive.log"; echo "RESULT: failed at archive"; exit 1; }
echo "PASS: archived"

echo "--- 4. Sign for Willy's devices (Ad Hoc)"
cat > "$TMP/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>method</key><string>release-testing</string>
  <key>teamID</key><string>${APPLE_TEAM_ID}</string>
  <key>signingStyle</key><string>automatic</string>
  <key>compileBitcode</key><false/>
  <key>thinning</key><string>&lt;none&gt;</string>
</dict>
</plist>
PLIST
xcodebuild -exportArchive -archivePath "$TMP/Console.xcarchive" -exportOptionsPlist "$TMP/ExportOptions.plist" \
  -exportPath "$TMP/export" "${AUTH[@]}" > "$TMP/export.log" 2>&1 \
  || { tail -n 60 "$TMP/export.log"; echo "RESULT: failed at signing"; exit 1; }
IPA="$(ls "$TMP"/export/*.ipa | head -1)"
[ -f "$IPA" ] || { echo "RESULT: no .ipa came out"; exit 1; }

echo "--- 5. Check the signed app"
rm -rf "$TMP/check" && mkdir -p "$TMP/check" && (cd "$TMP/check" && unzip -q "$IPA")
APP="$(ls -d "$TMP"/check/Payload/*.app | head -1)"
security cms -D -i "$APP/embedded.mobileprovision" > "$TMP/profile.plist"
mkdir -p out
cp "$IPA" "out/Console.ipa"
SRC_SHA="$(git -C "$SRC" rev-parse HEAD)" VERSION="$VERSION" BUILD="$BUILD" PROFILE="$TMP/profile.plist" \
DEVICES="$SRC/devices.txt" INFO="$APP/Info.plist" /usr/bin/python3 - <<'PY'
import os, plistlib, json, hashlib, sys
p = plistlib.load(open(os.environ["PROFILE"], "rb"))
info = plistlib.load(open(os.environ["INFO"], "rb"))
have = {u.upper() for u in p.get("ProvisionedDevices", [])}
rows = [l.split() for l in open(os.environ["DEVICES"]) if l.strip() and not l.startswith("#")]
want = [r[1].upper() for r in rows if (r[2:] or ["IOS"])[0].upper() == "IOS"]
macs = [(r[0], r[1].upper()) for r in rows if (r[2:] or ["IOS"])[0].upper() == "MAC_OS"]
missing = [u for u in want if u not in have]
if p.get("ProvisionsAllDevices") or not have: sys.exit("RESULT: the app is not signed Ad Hoc")
if missing: sys.exit("RESULT: these devices are not in the signature: " + ", ".join(missing))
for name, u in macs:
  print(("PASS: the " + name + " is in the signature too") if u in have else
        ("NOTE: the " + name + " is NOT in the signature: Apple's automatic signing left it out. iPhone and iPad are fine."))
if info.get("CFBundleIdentifier") != "io.github.willyros01.console": sys.exit("RESULT: wrong app ID " + str(info.get("CFBundleIdentifier")))
sha = hashlib.sha256(open("out/Console.ipa", "rb").read()).hexdigest()
r = {"app": "Console", "version": os.environ["VERSION"], "build": os.environ["BUILD"],
     "bundle_id": info["CFBundleIdentifier"], "source_sha": os.environ["SRC_SHA"],
     "expires": p["ExpirationDate"].strftime("%Y-%m-%dT%H:%M:%SZ"), "devices": len(have), "sha256": sha,
     "run_id": int(os.environ.get("GITHUB_RUN_ID", "0"))}
json.dump(r, open("out/console-build.json", "w"), indent=2)
print(f"PASS: signed for {len(have)} devices; works until {r['expires'][:10]}")
PY
echo "RESULT: success — Console $VERSION build $BUILD is signed for Willy's iPhone and iPad."
