# The Marker — to-do list

Items wait here until Willy gives the go. The Marker's app code is frozen (31 Oct 2026),
so any item that changes the app needs his OK and goes into the next App Store release.

## 1. Card scanning: warn about the daily limits (Willy, 6 Dec 2026)

What Willy wants: a short warning on the scan section saying that scans are limited each day.
The wording must be changeable without a new build.

Today's limits (worker/src/search.js):
- Each person: 8 scans a day when signed in, 2 as a guest (SCAN_LIMITS).
- Everyone together: about 15 a day. The helper stops at 9,500 of Cloudflare's 10,000 free
  neurons (AI_BUDGET) and keeps room for one costly scan (900). One real scan cost 581.
- The count starts again at 7 pm Toronto time (8 pm in summer; Cloudflare's day is UTC).

What the app shows now (app.js, around line 290): "About N pictures left today" in small grey
text just above the "Take a photo" button (Willy did not notice it), and a "No more pictures
can be read today" banner when none are left. There is no general warning.
- Show the warning in normal-size text, not small grey, so it is noticed.
- Fix while there: the "no more" banner says the allowance renews at 8 pm; that is only true
  in summer. In winter it is 7 pm. Let the helper send the time (or the whole text).

Plan:
- Helper: the scan-status answer (scanStatus) also carries a `note`, the warning wording,
  kept as a setting on the helper side. Changing the wording or switching it off then needs
  no app build. Same idea as the Console's app launcher list.
- App (one-time change, needs an App Store release): show the `note` above the scan button
  when it is not empty. If the helper sends none, nothing extra is shown.
- First wording (Willy, 6 Dec 2026: brief): "Daily limit: 8 cards when signed in, 2 as a guest."
- Tests: simulator test of the scan section with a note, with no note, and with none left.
