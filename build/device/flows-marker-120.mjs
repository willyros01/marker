/* The Marker 1.2.0 on a phone (Android emulator or iPhone simulator), against
 * the Firebase EMULATORS and the local helper stand-in (test/ui/caddie-server.mjs
 * on port 8788), tapped through the way a golfer uses it:
 *   N1  Forgot password sends a sign-in link that opens The Scorecard's own
 *       "Choose a new password" screen, never Firebase's password page;
 *   N2  the hole screen shows "Lakeview G. C."; Jay joins on hole 3 and the card
 *       posts with his two missed holes at net par;
 *   N3  correcting that card: Jay's missed holes show as not played (–), a
 *       score is fixed and saved;
 *   N4  its rounds deleted, the card is re-posted with the missed holes intact.
 * Usage: node flows-marker-120.mjs android|ios OUT APP */
import fs from "node:fs";
import { seed, put, oobCodes, R1 } from "./seed.mjs";
import { client } from "../../worker/src/firestore.js";
import { sweep } from "../../worker/src/post.js";
const KIND = process.argv[2]; const OUT = process.argv[3] || "out"; const APP = process.argv[4];
const d = KIND === "ios" ? await import("./sim.mjs") : await import("./adb.mjs");
const MK = "io.github.willyros01.marker";
fs.mkdirSync(OUT, { recursive: true });
const where = KIND === "ios" ? "iPhone" : "Android";
const report = (s) => { console.log(s); fs.appendFileSync(`${OUT}/report.txt`, s + "\n"); };
let step = 300, pass = 0, fail = 0;
const snap = (name) => { const f = `${String(++step)}-${name}.png`; try { d.shot(`${OUT}/${f}`); report(`    screenshot ${f}`); } catch {} };
const disc = () => { try { d.disconnect && d.disconnect(); } catch {} };
async function flow(id, what, fn) {
  report(`\n${id}  ${where}: ${what}`);
  try { await fn(); pass++; report(`PASS  ${id}  ${what}`); }
  catch (e) { fail++; snap(`${id}-failed`); report(`FAIL  ${id}  ${what}  —  ${String(e.message || e).slice(0, 600)}`); }
}
const must = (cond, msg) => { if (!cond) throw new Error(msg); report(`    ok: ${msg}`); };
/* Taps the first button of that kind whose words match. */
async function pressWith(selector, re) {
  const ok = await d.js(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => ${re}.test(x.innerText)); if (!el) return false; el.scrollIntoView({ block: "center" }); el.click(); return true; })()`);
  if (!ok) throw new Error(`no ${selector} with ${re}; the app shows: ${(await d.appText()).replace(/\s+/g, " ").slice(0, 300)}`);
  await d.sleep(1500);
}
const fsx = client({ project: "demo-scorecard", token: async () => "owner", base: "http://127.0.0.1:8080/v1" });
const lakeRounds = async (gid) => (await fsx.query("associations/G1", "rounds", [], 200)).map((x) => ({ id: x.id, ...x.data }))
  .filter((r) => r.golferId === gid && ((r.course && r.course.name) || r.courseName) === "Lakeview Golf Club")
  .sort((a, b) => String(a.enteredAt || a.createdAt || a.id).localeCompare(String(b.enteredAt || b.createdAt || b.id)));

if (KIND === "ios") await seed();
await put("markerConfig/public", { workerUrl: "http://127.0.0.1:8788", version: "test" });
await put("markerCourses/78", { providerId: "78", name: "Lakeview Golf Club", where: "Test",
  tees: [{ name: "Blue", rating: 70.1, slope: 125, par: 72, holes: Array.from({ length: 18 }, (_, i) => ({ par: 4, yards: 360, si: i + 1 })) }] });

async function fresh() {
  disc(); if (KIND === "android") d.use(MK); else d.terminate(MK);
  d.reinstall(MK, APP); d.launch(MK); await d.sleep(5000);
  await d.waitApp(/The Marker/, 60000);
}

await flow("N1", "Forgot password sends an email whose link opens The Scorecard to choose a new password", async () => {
  await fresh();
  await d.press('[data-act="go-signin"]'); await d.waitApp(/Use the same email and password as The Scorecard/);
  const before = (await oobCodes(R1.email)).length;
  await d.fill("#email", R1.email); await d.press('[data-act="reset"]');
  const t = await d.waitApp(/an email is on its way/, 30000); snap("forgot-password-sent");
  must(/Open the email "(Sign in to The Scorecard|Choose a new password for The Scorecard)"/.test(t), "the app names the email to look for");
  must(/The Scorecard opens and asks for your new password/.test(t), "the app says The Scorecard asks for the new password");
  const codes = (await oobCodes(R1.email)).slice(before);
  must(codes.length === 1, `one email was sent (${codes.length})`);
  must(codes[0].requestType === "EMAIL_SIGNIN", `it is a sign-in link, not Firebase's password page (${codes[0].requestType})`);
  const link = decodeURIComponent(decodeURIComponent(codes[0].oobLink || ""));
  must(/cuberoot-systems\.com\/scorecard\/join\/\?apply=1&e=rex%40example\.com&reset=1|cuberoot-systems\.com\/scorecard\/join\/\?apply=1&e=rex@example\.com&reset=1/.test(link), "the link goes to The Scorecard's join page, marked as a password change");
});

await flow("N2", "Hole screen shows 'Lakeview G. C.'; Jay joins on hole 3; the card posts with his missed holes at net par", async () => {
  await d.fill("#password", R1.password); await d.press('[data-act="sign-in"]');
  await d.waitApp(/Start a new round/, 40000);
  await d.press('[data-act="new-round"]'); await d.waitApp(/Set up the round/);
  await d.press('[data-act="go-course"]'); await d.waitApp(/Lakeview Golf Club/, 30000);
  await d.press('[data-act="pick-saved"][data-v="78"]'); await d.waitApp(/Blue/);
  await d.press('[data-act="tee"][data-v="0"]'); await d.press('[data-act="entry"][data-v="all"]');
  await d.press('[data-act="go-players"]'); await d.waitApp(/Rex Regular/, 30000);
  await d.press('[data-act="pick"][data-v="gR"]'); await d.press('[data-act="tee-off"]');
  await d.waitApp(/hole 1 of 18/i, 20000);
  const head = await d.js(`document.querySelector("header .sub").innerText`); snap("hole-1-short-name");
  must(/^Lakeview G\. C\. · Blue · hole 1 of 18$/.test(head.trim()), `the hole screen reads "${head.trim()}"`);
  for (let h = 1; h <= 18; h++) {
    await d.waitApp(new RegExp(`hole ${h} of 18`, "i"), 20000);
    if (h === 3) {
      await d.press('[data-act="late-open"]'); await d.waitApp(/Jay Unjoined/, 30000);
      await d.press('[data-act="late-pick"][data-v="gJ"]'); await d.waitApp(/on the card from hole 3/, 20000); snap("jay-joins-on-hole-3");
    }
    await d.fill('[data-score="0"]', "5");
    if (h >= 3) await d.fill('[data-score="1"]', "6");
    await d.press(h === 18 ? '[data-act="finish"]' : '[data-act="next"]');
  }
  const t = await d.waitApp(/Post 2 rounds to The Scorecard/, 20000); snap("totals-with-late-golfer");
  must(/Missed holes count as net par/.test(t), "the totals say Jay's missed holes count as net par");
  await d.press('[data-act="post"]'); await d.sleep(4000);
  await sweep(fsx, { log: (m) => report(`    helper: ${m}`) });
  const rex = (await lakeRounds("gR")).pop(), jay = (await lakeRounds("gJ")).pop();
  must(rex && rex.gross === 90, `Rex's round is in The Scorecard, gross ${rex && rex.gross}`);
  must(jay && jay.gross === 104 && jay.holes[0] === 4 && jay.holes[1] === 4 && jay.holes[2] === 6, `Jay's round is in, gross ${jay && jay.gross}, holes 1 and 2 at net par (${jay && jay.holes.slice(0, 3)})`);
  await d.waitApp(/Posted to The Scorecard/, 30000); await d.press('[data-act="done"]');
});

await flow("N3", "Correcting the card: Jay's missed holes show as not played, Rex's hole 5 is fixed and saved", async () => {
  await d.waitApp(/Your cards/, 20000); await d.press('[data-act="history"]');
  await d.press('[data-act="go-corrections"]'); await d.waitApp(/Lakeview Golf Club/, 30000);
  await pressWith('[data-act="correct-card"]', /Lakeview/);
  let t = await d.waitApp(/Correct the card/, 30000); snap("correct-card-opened");
  must(/Missed holes count as net par/.test(t), "Jay's missed holes are shown as counted at net par");
  await d.press('[data-act="fix-score"]'); await d.waitApp(/To fix a score, tap that hole's row/, 20000);
  const row1 = await d.js(`[...document.querySelectorAll('[data-act="jump"]')][0].innerText.replace(/\\s+/g, " ")`); snap("correct-card-rows");
  must(/–/.test(row1) && !/·/.test(row1), `hole 1 shows Jay as not played (row: ${row1})`);
  await d.press('[data-act="jump"][data-v="4"]'); await d.waitApp(/hole 5 of 18/i, 20000);
  await d.fill('[data-score="0"]', "4");
  await d.press('[data-act="finish"]');
  t = await d.waitApp(/Correct the card/, 20000);
  await d.press('[data-act="save-correction"]');
  t = await d.waitApp(/Corrected in The Scorecard: Rex Regular/, 30000); snap("correction-saved");
  const rex = (await lakeRounds("gR")).pop(), jay = (await lakeRounds("gJ")).pop();
  must(rex.gross === 89, `Rex's round now has gross ${rex.gross}`);
  must(jay.gross === 104 && jay.holes[0] === 4, `Jay's round is unchanged, gross ${jay.gross}`);
});

await flow("N4", "The card's rounds deleted, it is re-posted with Jay's missed holes still at net par", async () => {
  await d.press('[data-act="history"]'); await d.sleep(1500);
  await d.press('[data-act="go-corrections"]'); await d.waitApp(/Lakeview Golf Club/, 30000);
  await pressWith('[data-act="correct-card"]', /Lakeview/); await d.waitApp(/Correct the card/, 30000);
  await d.js("window.confirm = () => true; true");
  await d.press('[data-act="delete-rounds"]');
  await d.waitApp(/Deleted from The Scorecard/, 30000);
  must((await lakeRounds("gR")).length === 0 && (await lakeRounds("gJ")).length === 0, "both rounds are gone from The Scorecard");
  await d.waitApp(/Re-post/, 30000); snap("deleted-card-can-be-reposted");
  await pressWith('[data-act="repost-card"]', /Re-post/);
  const t = await d.waitApp(/Re-post the card/, 20000); snap("repost-opened");
  must(/Post 2 rounds to The Scorecard/.test(t), "the card can be posted again, with Jay's missed holes not asked for");
  must(/Missed holes count as net par/.test(t), "Jay's missed holes are shown as counted at net par");
  await d.press('[data-act="post"]'); await d.sleep(4000);
  await sweep(fsx, { log: (m) => report(`    helper: ${m}`) });
  const rex = (await lakeRounds("gR")).pop(), jay = (await lakeRounds("gJ")).pop();
  must(rex && rex.gross === 89, `Rex's re-posted round is in, gross ${rex && rex.gross}`);
  must(jay && jay.gross === 104 && jay.holes[0] === 4 && jay.holes[1] === 4, `Jay's re-posted round is in, gross ${jay && jay.gross}, holes 1 and 2 at net par`);
});

report(`\nMARKER 1.2.0 RESULT (${where}): ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
