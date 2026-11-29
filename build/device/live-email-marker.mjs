/* The Marker's Forgot password on a phone (Android emulator or iPhone
 * simulator), against the LIVE Firebase and the live Cloudflare helper, the
 * way a golfer does it: fresh install, Sign in, type the email, tap Forgot the
 * password. The email itself is then checked in the apps' Gmail (inbox.py).
 * usage: node live-email-marker.mjs android|ios OUT APP ADDRESS */
import fs from "node:fs";
const [KIND, OUT = "out", APP, ADDRESS] = process.argv.slice(2);
const d = KIND === "ios" ? await import("./sim.mjs") : await import("./adb.mjs");
const MK = "io.github.willyros01.marker";
fs.mkdirSync(OUT, { recursive: true });
let step = 0;
const snap = (name) => { try { d.shot(`${OUT}/live-${KIND}-${String(++step).padStart(2, "0")}-${name}.png`); } catch {} };
try {
  if (KIND === "android") d.use(MK); else d.terminate(MK);
  d.reinstall(MK, APP); await d.sleep(2000); d.launch(MK); await d.sleep(6000);
  await d.waitApp(/The Marker/, 60000);
  await d.press('[data-act="go-signin"]'); await d.waitApp(/Use the same email and password as The Scorecard/, 30000);
  console.log(`PASS The Marker opened at its Sign in screen (version ${await d.js("self.APP_VERSION")})`);
  await d.fill("#email", ADDRESS); snap("email-typed");
  await d.press('[data-act="reset"]');
  const t = await d.waitApp(/an email is on its way|could not be sent/, 60000); snap("after-forgot-password");
  if (!/Open the email "Choose a new password for The Scorecard"/.test(t)) throw new Error(/Sign in to The Scorecard"/.test(t) ? "the helper did not confirm, so Firebase sent its own email instead; the inbox check below shows which email came" : `no confirmation on screen: ${t.replace(/\s+/g, " ").slice(0, 300)}`);
  console.log('PASS The Marker says the email "Choose a new password for The Scorecard" is on its way (sent by the helper)');
} catch (e) {
  snap("failed");
  console.log(`FAIL ${String(e.message || e).slice(0, 500)}`);
  process.exitCode = 1;
}
setTimeout(() => process.exit(process.exitCode || 0), 500);
