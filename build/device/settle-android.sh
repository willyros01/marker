#!/usr/bin/env bash
# Willy, 29 Nov 2026: keep poking the Android emulator until it is really
# ready, before any check runs. Right after start-up Android's own services
# update themselves and can restart apps (F2 failed that way 4 times).
# Ready = the system is calm (load under 4) AND The Scorecard's test app stays
# alive, untouched, for 30 seconds — twice in a row. At most 6 minutes.
APK="$1"; PKG=io.github.willyros01.scorecard
adb install -r "$APK" > /dev/null 2>&1
calm=0
for i in $(seq 1 12); do
  adb shell monkey -p $PKG -c android.intent.category.LAUNCHER 1 > /dev/null 2>&1
  sleep 3; p1="$(adb shell pidof $PKG | tr -d '\r')"
  sleep 27; p2="$(adb shell pidof $PKG | tr -d '\r')"
  load="$(adb shell cat /proc/loadavg | cut -d' ' -f1)"
  if [ -n "$p1" ] && [ "$p1" = "$p2" ] && awk "BEGIN{exit !($load < 4)}"; then calm=$((calm+1)); else calm=0; fi
  echo "Android settling, check $i: app kept running: $([ -n "$p1" ] && [ "$p1" = "$p2" ] && echo yes || echo no); system load $load"
  [ $calm -ge 2 ] && { echo "Android is ready (calm twice in a row)"; adb shell am force-stop $PKG; exit 0; }
done
echo "Android did not settle within 6 minutes; the checks run anyway"
adb shell am force-stop $PKG
