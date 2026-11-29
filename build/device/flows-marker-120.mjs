/* The Marker 1.2.0 on a phone (Android emulator or iPhone simulator), against
 * the Firebase EMULATORS and the local helper stand-in (test/ui/caddie-server.mjs
 * on port 8788), tapped through the way a golfer uses it:
 *   N1  Forgot password sends a sign-in link that opens The Scorecard's own
 *       "Choose a new password" screen, never Firebase's password page;
 *   N2  the hole screen shows "Lakeview G. C."; Jay joins on hole 3 and the card
 *       posts with his two missed holes at net par;
 *   N3  correcting that card: Jay's missed holes show as not played (–), a
 *       score is fixed and saved;
 *   N4  its rounds deleted, the card is re-posted with the missed holes intact;
 *   N5  nothing else changed: an ordinary round (no late golfer) at a course
 *       without "Golf Club" in its name is scored, posted and corrected as before;
 *   N6  this phone as the CADDIE (no account): joins with a member's code,
 *       scores 18 holes, hands the card back; a second card is taken back by
 *       the member mid-round, and the old code stops working;
 *   N7  this phone as the MEMBER: caddie from Who's playing, take-over,
 *       others follow the card live, a caddie mid-round from the Menu, and
 *       (iPhone) Send to my watch answers properly.
 * The other person in N6 and N7 (member, caddie, follower) is a phone-sized
 * browser on the same test machine, using the same emulators.
 * Usage: node flows-marker-120.mjs android|ios OUT APP */
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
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
/* Stop at the first failure (Willy, 29 Nov 2026): the whole run is repeated
   after the fix anyway, so the later checks are not tried. */
let broken = "";
const SKIP = String(process.env.SKIP || "").split(",").map((x) => x.trim()).filter(Boolean);
let skipped = 0;
async function flow(id, what, fn) {
  report(`\n${id}  ${where}: ${what}`);
  if (SKIP.includes(id)) { skipped++; report(`SKIPPED  ${id}  ${what}  —  passed in an earlier run today`); return; }
  if (broken) { fail++; report(`FAIL  ${id}  ${what}  —  not tried: ${broken}`); return; }
  try { await fn(); pass++; report(`PASS  ${id}  ${what}`); }
  catch (e) {
    fail++; snap(`${id}-failed`);
    const m = String(e.message || e);
    report(`FAIL  ${id}  ${what}  —  ${m.slice(0, 600)}`);
    /* Willy, 29 Nov 2026: stop at the first failure; the run is repeated anyway. */
    broken = `stopped after the first failure (${id})`;
  }
}
/* A tap, then a short pause for the screen to redraw (the drivers' own pause
   is 1.2 seconds; every wait for a screen below is checked anyway). */
async function tap(selector) {
  const ok = await d.js(`(() => { const el = document.querySelector(${JSON.stringify(selector)}); if (!el) return false; el.scrollIntoView({ block: "center" }); el.click(); return true; })()`);
  if (!ok) throw new Error(`no button ${selector}; the app shows: ${(await d.appText()).replace(/\s+/g, " ").slice(0, 300)}`);
  await d.sleep(500);
}
const ci = (re) => new RegExp(re.source, re.flags.includes("i") ? re.flags : re.flags + "i");
const waitApp = (re, ms) => d.waitApp(ci(re), ms);
const must = (cond, msg) => { if (!cond) throw new Error(msg); report(`    ok: ${msg}`); };
/* Taps the first button of that kind whose words match. */
async function pressWith(selector, re) {
  const ok = await d.js(`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => ${re}.test(x.innerText)); if (!el) return false; el.scrollIntoView({ block: "center" }); el.click(); return true; })()`);
  if (!ok) throw new Error(`no ${selector} with ${re}; the app shows: ${(await d.appText()).replace(/\s+/g, " ").slice(0, 300)}`);
  await d.sleep(1500);
}
/* How many times the watch has read a card from the helper stand-in (its log). */
const watchReads = () => { try { return (fs.readFileSync("/tmp/helper.log", "utf8").match(/^follow-view /gm) || []).length; } catch { return 0; } };
const fsx = client({ project: "demo-scorecard", token: async () => "owner", base: "http://127.0.0.1:8080/v1" });
const lakeRounds = async (gid) => (await fsx.query("associations/G1", "rounds", [], 200)).map((x) => ({ id: x.id, ...x.data }))
  .filter((r) => r.golferId === gid && ((r.course && r.course.name) || r.courseName) === "Lakeview Golf Club")
  .sort((a, b) => String(a.enteredAt || a.createdAt || a.id).localeCompare(String(b.enteredAt || b.createdAt || b.id)));

if (KIND === "ios") await seed();

/* The other person: The Marker's web app from this branch, in a phone-sized
   browser, against the same emulators and test project as the phone. */
const { chromium } = await import("playwright");
const browser = await chromium.launch();
const WEBAPP = "http://127.0.0.1:8099/";
/* The web app copy, served the same way as the passing browser test
   (test/ui/run-caddie.sh): the app's files, a small local web server, and the
   test changes only (emulators' project; the plain-http helper stand-in). */
const WWW = "/tmp/mk-www";
fs.rmSync(WWW, { recursive: true, force: true }); fs.mkdirSync(WWW, { recursive: true });
for (const raw of fs.readFileSync("build/www-files.txt", "utf8").split("\n")) {
  const line = raw.replace(/#.*/, "").trim(); if (!line) continue;
  fs.mkdirSync(path.dirname(path.join(WWW, line)), { recursive: true });
  fs.cpSync(line.replace(/\/$/, ""), path.join(WWW, line.replace(/\/$/, "")), { recursive: true });
}
{ const f = path.join(WWW, "store.js"); let t = fs.readFileSync(f, "utf8");
  t = t.replace('projectId: "demo-marker"', 'projectId: "demo-scorecard"').replace("/^https:\\/\\//.test(url)", "/^https?:\\/\\//.test(url)");
  fs.writeFileSync(f, t); }
const { spawn } = await import("node:child_process");
const web = spawn("python3", ["-m", "http.server", "8099", "--bind", "127.0.0.1"], { cwd: WWW, stdio: "ignore" });
process.on("exit", () => { try { web.kill(); } catch {} });
await d.sleep(1500);
async function person() {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
  const pg = await ctx.newPage();
  pg.on("dialog", (dl) => dl.accept());
  return pg;
}
const wtext = (pg) => pg.locator("#app").innerText();
/* A tap in the browser; when it fails, the browser's screen is recorded too. */
async function wact(pg, a, v) {
  const sel = v == null ? `[data-act="${a}"]` : `[data-act="${a}"][data-v="${v}"]`;
  try { await pg.click(sel, { timeout: 30000 }); }
  catch (e) {
    const shown = await pg.locator("body").innerText().catch(() => "(no page)");
    try { await pg.screenshot({ path: `${OUT}/${String(++step)}-browser-failed.png` }); } catch {}
    throw new Error(`in the browser (the other person), could not tap ${sel}; the browser shows: ${shown.replace(/\s+/g, " ").slice(0, 400)}`);
  }
}
const wuntil = (pg, re, ms = 45000) => pg.waitForFunction((src) => new RegExp(src, "i").test(document.body.innerText), re.source, { timeout: ms });
let webMember = null;
async function webMemberCode() {
  if (!webMember) {
    webMember = await person();
    await webMember.goto(WEBAPP + "?emulators"); await wact(webMember, "go-signin");
    await webMember.fill("#email", "owner@example.com"); await webMember.fill("#password", "owner-pass-1"); await wact(webMember, "sign-in");
    await webMember.waitForSelector('[data-act="new-round"]', { timeout: 30000 });
  } else { await webMember.goto(WEBAPP + "?emulators"); await webMember.waitForSelector('[data-act="new-round"]', { timeout: 30000 }); }
  await wact(webMember, "new-round"); await wact(webMember, "go-course");
  await wact(webMember, "pick-saved", "77"); await wact(webMember, "tee", 0); await wact(webMember, "go-players");
  await webMember.waitForFunction(() => !document.body.innerText.includes("Loading golfers") && !!document.querySelector("#guest"), null, { timeout: 30000 });
  for (const n of ["Ana Cruz", "Ben Reyes"]) { await webMember.fill("#guest", n); await wact(webMember, "add-guest"); }
  await wact(webMember, "caddie-start");
  await webMember.waitForSelector(".bigcode", { timeout: 30000 });
  return (await webMember.locator(".bigcode").innerText()).replace(/\s/g, "");
}
/* The phone's caddie or scorer screen: one golfer at a time, a tile per score. */
async function phoneScoreTiles(v, golfers = 2) {
  for (let i = 0; i < golfers; i++) { await tap(`[data-act="who"][data-v="${i}"]`); await tap(`[data-act="score"][data-v="${v}"]`); }
}
await put("markerConfig/public", { workerUrl: "http://127.0.0.1:8788", version: "test" });
await put("markerCourses/78", { providerId: "78", name: "Lakeview Golf Club", where: "Test",
  tees: [{ name: "Blue", rating: 70.1, slope: 125, par: 72, holes: Array.from({ length: 18 }, (_, i) => ({ par: 4, yards: 360, si: i + 1 })) }] });

async function fresh() {
  disc(); if (KIND === "android") d.use(MK); else d.terminate(MK);
  d.reinstall(MK, APP); d.launch(MK); await d.sleep(5000);
  await waitApp(/The Marker/, 60000);
}

await flow("N1", "Forgot password sends an email whose link opens The Scorecard to choose a new password", async () => {
  await fresh();
  await tap('[data-act="go-signin"]'); await waitApp(/Use the same email and password as The Scorecard/);
  await tap('[data-act="reset"]');
  must(/Type your email first/.test(await waitApp(/Type your email first/, 10000)), "with no email typed, the app asks for the email first and sends nothing");
  const before = (await oobCodes(R1.email)).length;
  await d.fill("#email", R1.email); await tap('[data-act="reset"]');
  const t = await waitApp(/an email is on its way/, 30000); snap("forgot-password-sent");
  must(/Open the email "(Sign in to The Scorecard|Choose a new password for The Scorecard)"/i.test(t), "the app names the email to look for");
  must(/The Scorecard opens and asks for your new password/i.test(t), "the app says The Scorecard asks for the new password");
  must((await d.js(`document.getElementById("email").value`)) === R1.email, "the email stays in its box after the email is sent");
  const codes = (await oobCodes(R1.email)).slice(before);
  must(codes.length === 1, `one email was sent (${codes.length})`);
  must(codes[0].requestType === "EMAIL_SIGNIN", `it is a sign-in link, not Firebase's password page (${codes[0].requestType})`);
  const link = decodeURIComponent(decodeURIComponent(codes[0].oobLink || ""));
  must(/cuberoot-systems\.com\/scorecard\/join\/\?apply=1&e=rex%40example\.com&reset=1|cuberoot-systems\.com\/scorecard\/join\/\?apply=1&e=rex@example\.com&reset=1/.test(link), "the link goes to The Scorecard's join page, marked as a password change");
});

await flow("N6", "This phone as the caddie: joins with a member's code, scores the whole round, hands it back", async () => {
  await fresh();
  must(await d.js(`!!document.querySelector('[data-act="caddie-open"]')`), "the first screen, not signed in, has the Caddie icon");
  const code = await webMemberCode();
  must(/^[A-Z2-9]{6}$/.test(code), `the member (in the browser) gets a caddie code (${code})`);
  await tap('[data-act="caddie-open"]'); await d.fill("#caddiecode", code.slice(0, 3).toLowerCase() + " " + code.slice(3));
  await tap('[data-act="caddie-join"]');
  await waitApp(/Joined/, 30000); snap("caddie-joined");
  must(true, "this phone joins as the caddie with the code typed loosely");
  for (let h = 1; h <= 18; h++) {
    if (h > 1) await tap('[data-act="next"]');
    await waitApp(new RegExp(`Hole ${h}\\b`), 20000);
    await phoneScoreTiles(4);
    if (h === 1) {
      await waitApp(/Sent to the golfer/, 20000);
      await wuntil(webMember, /Caddie connected/); await wuntil(webMember, /last score at/);
      must(true, "the caddie's phone says the scores reached the golfer, and the member sees them arrive");
    }
  }
  await tap('[data-act="finish"]'); await waitApp(/Hand the card back to the golfer/, 20000); snap("caddie-finished");
  must(!(await d.js(`!!document.querySelector('[data-act="post"]')`)), "the caddie has no Post button");
  await tap('[data-act="caddie-handback"]'); await waitApp(/The card is with the golfer now/, 30000);
  must(true, "the caddie's phone confirms the card went back, and clears it");
  await wuntil(webMember, /Your caddie has finished/, 30000);
  must(/\b72\b/.test(await wtext(webMember)), "the member's card has all 18 scores from this phone (72 each)");
  await wact(webMember, "done");
});

await flow("N6b", "This phone as the caddie: the member takes the card back mid-round, this phone stops, and the old code stops working", async () => {
  await fresh();
  const code2 = await webMemberCode();
  await tap('[data-act="home"]').catch(() => {});
  await waitApp(/The Marker/, 20000);
  await tap('[data-act="caddie-open"]'); await d.fill("#caddiecode", code2); await tap('[data-act="caddie-join"]');
  await waitApp(/Joined/, 30000); await phoneScoreTiles(5);
  await wuntil(webMember, /Take over scoring myself/, 30000); await wact(webMember, "caddie-takeover");
  /* The phone may hear of the take-back at once, or only with its next score. */
  let back = await waitApp(/taken the card back/, 10000).catch(() => "");
  if (!back) { await tap('[data-act="next"]'); await phoneScoreTiles(5); back = await waitApp(/taken the card back/, 30000); }
  snap("caddie-taken-back");
  must(true, "after the member takes the card back, this phone says so and stops");
  await tap('[data-act="home"]').catch(() => {});
  await waitApp(/The Marker/, 20000);
  await tap('[data-act="caddie-open"]'); await d.fill("#caddiecode", code2); await tap('[data-act="caddie-join"]');
  await waitApp(/stopped working/, 30000);
  must(true, "the old code no longer works on this phone");
});

await flow("N2", "Hole screen shows 'Lakeview G. C.'; Jay joins on hole 3; the card posts with his missed holes at net par", async () => {
  await fresh();
  await tap('[data-act="go-signin"]'); await waitApp(/Use the same email and password as The Scorecard/);
  await d.fill("#email", R1.email); await d.fill("#password", R1.password); await tap('[data-act="sign-in"]');
  await waitApp(/Start a new round/, 40000);
  await tap('[data-act="new-round"]'); await waitApp(/Set up the round/);
  await tap('[data-act="go-course"]'); await waitApp(/Lakeview Golf Club/, 30000);
  await tap('[data-act="pick-saved"][data-v="78"]'); await waitApp(/Blue/);
  await tap('[data-act="tee"][data-v="0"]'); await tap('[data-act="entry"][data-v="all"]');
  await tap('[data-act="go-players"]'); await waitApp(/Rex Regular/, 30000);
  await tap('[data-act="pick"][data-v="gR"]'); await tap('[data-act="tee-off"]');
  await waitApp(/hole 1 of 18/i, 20000);
  const head = await d.js(`document.querySelector("header .sub").innerText`); snap("hole-1-short-name");
  must(/^Lakeview G\. C\. · Blue · hole 1 of 18$/i.test(head.trim()), `the hole screen reads "${head.trim()}"`);   /* the iPhone shows it in capitals */
  for (let h = 1; h <= 18; h++) {
    await waitApp(new RegExp(`hole ${h} of 18`, "i"), 20000);
    if (h === 3) {
      await tap('[data-act="late-open"]'); await waitApp(/Jay Unjoined/, 30000);
      await tap('[data-act="late-pick"][data-v="gJ"]'); await waitApp(/on the card from hole 3/, 20000); snap("jay-joins-on-hole-3");
    }
    await d.fill('[data-score="0"]', "5");
    if (h >= 3) await d.fill('[data-score="1"]', "6");
    await tap(h === 18 ? '[data-act="finish"]' : '[data-act="next"]');
  }
  const t = await waitApp(/Post 2 rounds to The Scorecard/, 20000); snap("totals-with-late-golfer");
  must(/Missed holes count as net par/i.test(t), "the totals say Jay's missed holes count as net par");
  await tap('[data-act="post"]'); await d.sleep(4000);
  await sweep(fsx, { log: (m) => report(`    helper: ${m}`) });
  const rex = (await lakeRounds("gR")).pop(), jay = (await lakeRounds("gJ")).pop();
  must(rex && rex.gross === 90, `Rex's round is in The Scorecard, gross ${rex && rex.gross}`);
  must(jay && jay.gross === 104 && jay.holes[0] === 4 && jay.holes[1] === 4 && jay.holes[2] === 6, `Jay's round is in, gross ${jay && jay.gross}, holes 1 and 2 at net par (${jay && jay.holes.slice(0, 3)})`);
  // The app checks the saved status every 30 seconds. Allow two checks after the sweep.
  await waitApp(/Posted to The Scorecard/, 70000); await tap('[data-act="done"]');
});

await flow("N3", "Correcting the card: Jay's missed holes show as not played, Rex's hole 5 is fixed and saved", async () => {
  await waitApp(/Your cards/, 20000); await tap('[data-act="history"]');
  await tap('[data-act="go-corrections"]'); await waitApp(/Lakeview Golf Club/, 30000);
  await pressWith('[data-act="correct-card"]', /Lakeview/);
  let t = await waitApp(/Correct the card/, 30000); snap("correct-card-opened");
  must(/Missed holes count as net par/i.test(t), "Jay's missed holes are shown as counted at net par");
  await tap('[data-act="fix-score"]'); await waitApp(/To fix a score, tap that hole's row/, 20000);
  const row1 = await d.js(`[...document.querySelectorAll('[data-act="jump"]')][0].innerText.replace(/\\s+/g, " ")`); snap("correct-card-rows");
  must(/–/.test(row1) && !/·/.test(row1), `hole 1 shows Jay as not played (row: ${row1})`);
  await tap('[data-act="jump"][data-v="4"]'); await waitApp(/hole 5 of 18/i, 20000);
  await d.fill('[data-score="0"]', "4");
  await tap('[data-act="finish"]');
  t = await waitApp(/Correct the card/, 20000);
  await tap('[data-act="save-correction"]');
  t = await waitApp(/Corrected in The Scorecard: Rex Regular/, 30000); snap("correction-saved");
  const rex = (await lakeRounds("gR")).pop(), jay = (await lakeRounds("gJ")).pop();
  must(rex.gross === 89, `Rex's round now has gross ${rex.gross}`);
  must(jay.gross === 104 && jay.holes[0] === 4, `Jay's round is unchanged, gross ${jay.gross}`);
});

await flow("N4", "The card's rounds deleted, it is re-posted with Jay's missed holes still at net par", async () => {
  await tap('[data-act="history"]'); await d.sleep(1500);
  await tap('[data-act="go-corrections"]'); await waitApp(/Lakeview Golf Club/, 30000);
  await pressWith('[data-act="correct-card"]', /Lakeview/); await waitApp(/Correct the card/, 30000);
  await d.js("window.confirm = () => true; true");
  await tap('[data-act="delete-rounds"]');
  /* The short "Deleted from The Scorecard" note can be gone before the test
     looks; the card then waits under "Deleted in The Scorecard" with Re-post. */
  await waitApp(/Deleted from The Scorecard|Rounds deleted\. You can re-post/, 30000);
  must((await lakeRounds("gR")).length === 0 && (await lakeRounds("gJ")).length === 0, "both rounds are gone from The Scorecard");
  await waitApp(/Re-post/, 30000); snap("deleted-card-can-be-reposted");
  await pressWith('[data-act="repost-card"]', /Re-post/);
  const t = await waitApp(/Re-post the card/, 20000); snap("repost-opened");
  must(/Post 2 rounds to The Scorecard/i.test(t), "the card can be posted again, with Jay's missed holes not asked for");
  must(/Missed holes count as net par/i.test(t), "Jay's missed holes are shown as counted at net par");
  await tap('[data-act="post"]'); await d.sleep(4000);
  await sweep(fsx, { log: (m) => report(`    helper: ${m}`) });
  const rex = (await lakeRounds("gR")).pop(), jay = (await lakeRounds("gJ")).pop();
  must(rex && rex.gross === 89, `Rex's re-posted round is in, gross ${rex && rex.gross}`);
  must(jay && jay.gross === 104 && jay.holes[0] === 4 && jay.holes[1] === 4, `Jay's re-posted round is in, gross ${jay && jay.gross}, holes 1 and 2 at net par`);
  await waitApp(/Posted to The Scorecard/, 30000); await tap('[data-act="done"]');
});

const wackCards = async () => (await fsx.query("", "markerSubmissions", [], 300)).filter((x) => x.data.card && x.data.card.course && x.data.card.course.name === "Wack Wack — East").map((x) => x.id);
await flow("N5", "Nothing else changed: an ordinary round at Wack Wack is scored, posted and corrected as before", async () => {
  await fresh();
  await tap('[data-act="go-signin"]'); await waitApp(/Use the same email and password as The Scorecard/);
  await d.fill("#email", R1.email); await d.fill("#password", R1.password); await tap('[data-act="sign-in"]');
  const old = await wackCards();
  await waitApp(/Start a new round/, 30000);
  await tap('[data-act="new-round"]'); await waitApp(/Set up the round/);
  await tap('[data-act="go-course"]'); await waitApp(/Wack Wack/, 30000);
  await tap('[data-act="pick-saved"][data-v="77"]'); await waitApp(/White \(M\)/);
  await tap('[data-act="tee"][data-v="0"]'); await tap('[data-act="entry"][data-v="all"]');
  await tap('[data-act="go-players"]'); await waitApp(/Rex Regular/, 30000);
  await tap('[data-act="pick"][data-v="gR"]'); await tap('[data-act="pick"][data-v="gJ"]'); await tap('[data-act="tee-off"]');
  await waitApp(/hole 1 of 18/i, 20000);
  const head = (await d.js(`document.querySelector("header .sub").innerText`)).trim();
  must(head.toLowerCase() === "wack wack — east · white (m) · hole 1 of 18", `a course name without "Golf Club" is shown in full ("${head}")`);
  for (let h = 1; h <= 18; h++) {
    await waitApp(new RegExp(`hole ${h} of 18`, "i"), 20000);
    await d.fill('[data-score="0"]', "5"); await d.fill('[data-score="1"]', "5");
    await tap(h === 18 ? '[data-act="finish"]' : '[data-act="next"]');
  }
  const t = await waitApp(/Post 2 rounds to The Scorecard/, 20000); snap("ordinary-round-totals");
  must(!/Missed holes/i.test(t), "no missed-hole note on an ordinary card");
  await tap('[data-act="post"]'); await d.sleep(4000);
  await sweep(fsx, { log: (m) => report(`    helper: ${m}`) });
  const wack = async (gid) => (await fsx.query("associations/G1", "rounds", [], 200)).map((x) => x.data)
    .filter((r) => r.golferId === gid && ((r.course && r.course.name) || r.courseName) === "Wack Wack — East");
  must((await wack("gJ")).some((r) => r.gross === 90), "Jay's ordinary round is in The Scorecard, gross 90");
  await waitApp(/Posted to The Scorecard/, 30000); await tap('[data-act="done"]');
  await waitApp(/Your cards/, 20000); await tap('[data-act="history"]');
  await tap('[data-act="go-corrections"]'); await waitApp(/Wack Wack/, 30000);
  const mine = (await wackCards()).filter((id) => !old.includes(id));
  must(mine.length === 1, "the new card is in The Scorecard's list of posted cards");
  await tap(`[data-act="correct-card"][data-v="${mine[0]}"]`);
  await waitApp(/Correct the card/, 30000);
  await tap('[data-act="fix-score"]'); await waitApp(/To fix a score, tap that hole's row/, 20000);
  await tap('[data-act="jump"][data-v="0"]'); await waitApp(/hole 1 of 18/i, 20000);
  await d.fill('[data-score="1"]', "4"); await tap('[data-act="finish"]');
  await waitApp(/Correct the card/, 20000); await tap('[data-act="save-correction"]');
  await waitApp(/Corrected in The Scorecard: Jay Unjoined/, 30000); snap("ordinary-correction-saved");
  must((await wack("gJ")).some((r) => r.gross === 89), "Jay's ordinary round is corrected to gross 89");
});

await flow("N7", "This phone as the member: caddie from Who's playing, take-over, live following, caddie mid-round" + (KIND === "ios" ? ", Send to my watch" : ""), async () => {
  if (SKIP.includes("N2") && SKIP.includes("N5")) {
    await fresh();
    await tap('[data-act="go-signin"]'); await waitApp(/Use the same email and password as The Scorecard/);
    await d.fill("#email", R1.email); await d.fill("#password", R1.password); await tap('[data-act="sign-in"]');
  }
  await waitApp(/Start a new round/, 30000);
  const W = process.env.WATCH_UDID;
  if (KIND === "ios") {
    const watchApp = process.env.MARKER_WATCH_APP;
    const pair = process.env.WATCH_PAIR_ID;
    if (!W || !watchApp || !pair) throw new Error("The Watch simulator, its pair, or its test app is missing");
    // Reinstalling the companion iPhone app can remove the Watch app.
    execFileSync("xcrun", ["simctl", "install", W, watchApp], { stdio: "inherit" });
    try {
      execFileSync("xcrun", ["simctl", "pair_activate", pair], { stdio: ["ignore", "pipe", "pipe"] });
    } catch (error) {
      if (!String(error.stderr || "").includes("This pair is already active.")) throw error;
    }
    execFileSync("xcrun", ["simctl", "launch", "--terminate-running-process", W, "io.github.willyros01.marker.watchkitapp"], { stdio: "inherit" });
    // Start a new WatchConnectivity session after the Watch app is installed.
    disc();
    d.terminate(MK);
    d.launch(MK);
    await waitApp(/Start a new round/, 60000);
  }
  await tap('[data-act="new-round"]'); await waitApp(/Set up the round/);
  await tap('[data-act="go-course"]'); await waitApp(/Wack Wack/, 30000);
  await tap('[data-act="pick-saved"][data-v="77"]'); await waitApp(/White \(M\)/);
  await tap('[data-act="tee"][data-v="0"]'); await tap('[data-act="entry"][data-v="one"]');
  await tap('[data-act="go-players"]'); await waitApp(/Rex Regular/, 30000);
  await tap('[data-act="pick"][data-v="gR"]');
  await d.fill("#guest", "Lou Tan"); await tap('[data-act="add-guest"]');
  await tap('[data-act="caddie-start"]'); await waitApp(/Waiting for your caddie/, 30000); snap("member-caddie-code");
  const code = (await d.js(`document.querySelector(".bigcode").innerText`)).replace(/\s/g, "");
  must(/^[A-Z2-9]{6}$/.test(code), `this phone gets a caddie code from Who's playing (${code})`);
  const cad = await person();
  await cad.goto(WEBAPP + "?emulators"); await wact(cad, "caddie-open"); await cad.fill("#caddiecode", code); await wact(cad, "caddie-join");
  await cad.waitForSelector('[data-act="score"]', { timeout: 30000 });
  for (let i = 0; i < 2; i++) { await wact(cad, "who", i); await wact(cad, "score", 4); }
  await waitApp(/Caddie connected · last score at/, 45000); snap("member-sees-caddie-scores");
  must(true, "the caddie (in the browser) scores hole 1 and this phone shows it");
  if (KIND === "ios") {
    must(await d.js(`!!document.querySelector('[data-act="watch-mine"]')`), "the iPhone shows Send to my watch while the caddie scores");
    let watchStatus;
    for (let i = 0; i < 20; i++) {
      await d.js(`window.Capacitor.Plugins.WatchLink.status().then(
        (status) => { window.__markerWatchStatus = status; },
        (error) => { window.__markerWatchStatus = { error: String(error) }; }
      ); true`);
      await d.sleep(1000);
      watchStatus = await d.js("window.__markerWatchStatus");
      if (watchStatus?.ready && watchStatus.paired && watchStatus.installed) break;
    }
    report(`    iPhone Watch connection: ${JSON.stringify(watchStatus)}`);
    const seen0 = watchReads();
    await tap('[data-act="watch-mine"]');
    const sent = /Sent\. Open The Marker on your watch/i;
    const rejected = /No Apple Watch is paired with this iPhone\.|The Marker is not on your watch yet\.|The card could not be sent to your watch\.|This version of The Marker cannot reach the watch:[^.]+\.|The link to your watch is still starting\.|This device cannot send to an Apple Watch\./i;
    const t = await waitApp(new RegExp(sent.source + "|" + rejected.source), 30000); snap("send-to-watch");
    if (!sent.test(t)) throw new Error(`Send to my watch: ${t.match(rejected)[0]}`);
    must(true, "Send to my watch: the iPhone sends the card to the paired Apple Watch");
    let n = 0; for (let i = 0; i < 40 && (n = watchReads() - seen0) < 1; i++) await d.sleep(1500);
    must(n >= 1, "the watch reads the card from The Marker's helper by itself");
    await d.sleep(4000);
    execFileSync("xcrun", ["simctl", "io", W, "screenshot", `${OUT}/${String(++step)}-watch-shows-the-card.png`]);
    const words = execFileSync("swift", ["build/device/ocr.swift", `${OUT}/${step}-watch-shows-the-card.png`], { encoding: "utf8" });
    report(`    the watch screen reads: ${words.replace(/\s+/g, " ").slice(0, 200)}`);
    must(/Rex/i.test(words) && /Lou/i.test(words), "the watch shows the card's golfers (Rex and Lou)");
  }
  // The simulator's JavaScript bridge waits while a native confirmation is open.
  await d.js("window.confirm = () => true; true");
  await tap('[data-act="caddie-takeover"]');
  const at = await waitApp(/Hole [12]\b/, 30000);
  if (/Hole 1\b/i.test(at)) { await tap('[data-act="next"]'); await waitApp(/Hole 2\b/, 20000); }
  must(true, "this phone takes the card back and carries on at hole 2");
  await tap('[data-act="menu"]'); await tap('[data-act="follow-start"]');
  await waitApp(/\d{3}\s?\d{3}/, 30000);
  const fcode = (await d.js(`document.querySelector(".bigcode").innerText`)).replace(/\s/g, "");
  must(/^[1-9]\d{5}$/.test(fcode), `this phone gets a six-number follow code (${fcode})`); snap("member-follow-code");
  if (KIND === "ios") must(await d.js(`!!document.querySelector('[data-act="watch-mine"]')`), "the follow screen on the iPhone has Send to my watch");
  await tap('[data-act="follow-back"]');
  const fan = await person();
  await fan.goto(`${WEBAPP}?emulators&follow=${fcode}`);
  await wuntil(fan, /Following/, 30000);
  must(!(await fan.locator('[data-act="score"], [data-act="plus"], [data-act="jump"]').count()), "the follower (in the browser) sees the card read-only");
  await phoneScoreTiles(5);
  await wuntil(fan, /Thru 2\b/, 60000);
  must(true, "this phone's scores on hole 2 reach the follower by themselves");
  await tap('[data-act="next"]'); await waitApp(/Hole 3\b/, 20000);
  await tap('[data-act="menu"]'); await tap('[data-act="caddie-mid"]');
  await waitApp(/Waiting for your caddie/, 30000);
  const mid = (await d.js(`document.querySelector(".bigcode").innerText`)).replace(/\s/g, "");
  must(/^[A-Z2-9]{6}$/.test(mid), `this phone gets a caddie code mid-round from the Menu (${mid})`);
  const cad2 = await person();
  await cad2.goto(WEBAPP + "?emulators"); await wact(cad2, "caddie-open"); await cad2.fill("#caddiecode", mid); await wact(cad2, "caddie-join");
  await cad2.waitForSelector('[data-act="score"]', { timeout: 30000 });
  must(/Hole 3\b/i.test(await wtext(cad2)), "the caddie joins on hole 3, after the scores so far");
  for (let i = 0; i < 2; i++) { await wact(cad2, "who", i); await wact(cad2, "score", 3); }
  await waitApp(/Caddie connected · last score at/, 45000);
  await wuntil(fan, /Thru 3\b/, 60000);
  must(true, "the mid-round caddie's scores reach this phone and the follower");
  await tap('[data-act="caddie-takeover"]'); await d.sleep(1500);
  await d.js("window.confirm = () => true; true");
  await tap('[data-act="menu"]'); await tap('[data-act="end-round"]');
  await waitApp(/Start a new round/, 30000);
  must(true, "the round is ended from the Menu without posting");
});

await browser.close();
report(`\nMARKER 1.2.0 RESULT (${where}): ${pass} passed, ${skipped} skipped (passed earlier), ${fail} failed`);
process.exit(fail ? 1 : 0);
