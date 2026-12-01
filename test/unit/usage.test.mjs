/* usage.js: round setups noted once per person per day, courses added from
 * searches, and the counts and course list for the daily email. */
import test from "node:test";
import assert from "node:assert/strict";
import { fakeFs } from "./fakefs.mjs";
import { recordSetup, recordCourse, stats, torontoDay } from "../../worker/src/usage.js";

/* fakeFs with range filters and counts, the way Firestore answers them. */
function fs(seed) {
  const f = fakeFs(seed);
  const ok = (d, [field, op, v]) => {
    let x = d[field];
    if (v instanceof Date) { x = x ? Date.parse(x) : NaN; v = v.getTime(); }
    if (op === "EQUAL") return x === v;
    if (op === "NOT_EQUAL") return x !== undefined && x !== null && x !== v;
    if (op === "GREATER_THAN_OR_EQUAL") return x >= v;
    if (op === "LESS_THAN") return x < v;
    throw new Error("op " + op);
  };
  const top = (c) => [...f.docs.entries()].filter(([p]) => p.split("/").length === 2 && p.startsWith(c + "/"));
  f.query = async (parent, c, filters = [], limit = 100) =>
    top(c).filter(([, d]) => filters.every((x) => ok(d.data, x))).slice(0, limit).map(([p, d]) => ({ id: p.split("/")[1], path: p, data: structuredClone(d.data) }));
  f.count = async (c, filters = []) => top(c).filter(([, d]) => filters.every((x) => ok(d.data, x))).length;
  return f;
}

const T = Date.UTC(2026, 11, 1, 17, 0, 0);   /* 1 Dec 2026, noon Toronto */

test("Toronto day: 1 Dec 2026 at 3 am UTC is still 30 Nov in Toronto", () => {
  assert.equal(torontoDay(Date.UTC(2026, 11, 1, 3, 0)), "2026-11-30");
  assert.equal(torontoDay(T), "2026-12-01");
});

test("One round setup per person per day, guest or signed in", async () => {
  const db = fs({});
  assert.equal(await recordSetup(db, { uid: "anna", anonymous: false }, { now: T }), "noted");
  assert.equal(await recordSetup(db, { uid: "anna", anonymous: false }, { now: T + 60_000 }), "already");
  assert.equal(await recordSetup(db, { uid: "guest1", anonymous: true }, { now: T }), "noted");
  assert.deepEqual(db.docs.get("markerUsage/2026-12-01_anna").data, { day: "2026-12-01", ms: T, guest: false });
  assert.equal(db.docs.get("markerUsage/2026-12-01_guest1").data.guest, true);
  assert.equal(await recordSetup(db, null, { now: T }), "skipped");
});

test("Signed in: a second round only 3+ hours after the first, never a third; guests stay at one", async () => {
  const db = fs({});
  const H = 3_600_000;
  const anna = { uid: "anna", anonymous: false };
  const guest = { uid: "g9", anonymous: true };
  assert.equal(await recordSetup(db, anna, { now: T }), "noted");
  assert.equal(await recordSetup(db, anna, { now: T + 2 * H }), "already");          /* same round, opened again */
  assert.equal(await recordSetup(db, anna, { now: T + 3 * H }), "noted second");     /* a second round */
  assert.equal(await recordSetup(db, anna, { now: T + 6 * H }), "already");          /* never a third */
  assert.equal(db.docs.get("markerUsage/2026-12-01_anna_2").data.ms, T + 3 * H);
  await recordCourse(db, anna, "Lakeview Golf Course", { now: T + 3 * H + 60_000 });
  assert.equal(db.docs.get("markerUsage/2026-12-01_anna_2").data.course, "Lakeview Golf Course");
  assert.equal(db.docs.get("markerUsage/2026-12-01_anna").data.course, undefined);
  assert.equal(await recordSetup(db, guest, { now: T }), "noted");
  assert.equal(await recordSetup(db, guest, { now: T + 5 * H }), "already");
  assert.equal(db.docs.has("markerUsage/2026-12-01_g9_2"), false);
});

test("A failed note never throws (the app's call must not suffer)", async () => {
  const db = fs({});
  db.failNext = new Error("Firestore 503: down");
  assert.equal(await recordSetup(db, { uid: "anna" }, { now: T }), "failed");
});

test("A course picked from a search is added to that person's setup; none without a setup", async () => {
  const db = fs({});
  await recordSetup(db, { uid: "guest1", anonymous: true }, { now: T });
  assert.equal(await recordCourse(db, { uid: "guest1" }, "Cedar Brook Golf Club", { now: T }), "noted");
  assert.equal(db.docs.get("markerUsage/2026-12-01_guest1").data.course, "Cedar Brook Golf Club");
  assert.equal(await recordCourse(db, { uid: "nobody" }, "Cedar Brook Golf Club", { now: T }), "no setup");
});

test("Stats: period and lifetime counts, re-posts counted once, courses listed", async () => {
  const day = 86_400_000;
  const db = fs({
    "markerUsage/2026-11-30_old": { day: "2026-11-30", ms: T - 2 * day, guest: false },
    "markerUsage/2026-12-01_anna": { day: "2026-12-01", ms: T, guest: false },
    "markerUsage/2026-12-01_g1": { day: "2026-12-01", ms: T + 1000, guest: true, course: "Lakeview Golf Course" },
    "markerUsage/2026-12-01_g2": { day: "2026-12-01", ms: T + 2000, guest: true },
    "markerSubmissions/c1": { status: "posted", postedAt: new Date(T + 5000).toISOString(), card: { course: { name: "Cedar Brook Golf Club" } } },
    "markerSubmissions/c0": { status: "posted", postedAt: new Date(T - 3 * day).toISOString(), repostedAs: "c1", card: { course: { name: "Cedar Brook Golf Club" } } },
    "markerSubmissions/c2": { status: "refused", card: { course: { name: "Nowhere" } } },
    "markerSubmissions/c3": { status: "posted", postedAt: new Date(T + 6000).toISOString(), card: { course: { name: "Lakeview Golf Course" } } },
  });
  const s = await stats(db, { from: T - day / 2, to: T + day / 2 });
  assert.deepEqual(s.period, { setups: 3, signedIn: 1, guests: 2, cardsPosted: 2 });
  assert.deepEqual(s.lifetime, { setups: 4, signedIn: 2, guests: 2, cardsPosted: 2 });
  assert.deepEqual(s.courses, [
    { name: "Lakeview Golf Course", cardsPosted: 1, searchedPicks: 1 },
    { name: "Cedar Brook Golf Club", cardsPosted: 1, searchedPicks: 0 },
  ]);
});
