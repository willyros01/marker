/* usage.js — how much The Marker is used (Willy, 1 Dec 2026).
 *
 * No app change: every time someone opens "Choose a course" to set up a
 * round, the app asks this worker for the withdrawn courses (/withdrawn).
 * That call carries who is asking (signed in, or a guest with the anonymous
 * sign-in), so the worker notes a round setup per person per Toronto day in
 * markerUsage/{day}_{uid} (and {day}_{uid}_2 for a signed-in golfer's second
 * round, 3+ hours later): { day, ms, guest }. No golfers' names.
 * The course is known only when the scorer picks one from a search (/course);
 * then it is added to that setup. Courses picked from the saved list or the
 * phone's recent courses never reach the worker, so they show only through
 * posted cards.
 * Nobody but the worker can read or write markerUsage (no rule opens it).
 *
 * stats() gives the counts for the daily email (Cuberoot's daily report job
 * reads them from GET /usage-stats): round setups (signed in and guests) and
 * cards posted to The Scorecard, for a period and since the start.
 */
import { setWrite, updateWrite } from "./firestore.js";

const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto", year: "numeric", month: "2-digit", day: "2-digit" });

/* The Toronto date of a moment, as YYYY-MM-DD. */
export const torontoDay = (ms) => DAY.format(new Date(ms));

/* Signed-in golfers: at most 2 rounds a day, the second only when it starts
   at least 3 hours after the first (Willy, 1 Dec 2026: opening "Choose a
   course" again for the same round must not count twice). Guests: 1 a day. */
export const SECOND_AFTER_MS = 3 * 3_600_000;
const idOf = (who, now) => `${torontoDay(now)}_${String(who.uid).replace(/[^A-Za-z0-9_-]/g, "").slice(0, 128)}`;
const exists = (e) => e && (e.status === 409 || /ALREADY_EXISTS/.test(String(e.message)));

/* Note one round setup. Never throws: the app's call must not suffer. */
export async function recordSetup(fs, who, { now = Date.now() } = {}) {
  try {
    if (!who || !who.uid) return "skipped";
    const id = idOf(who, now);
    const data = { day: torontoDay(now), ms: now, guest: !!who.anonymous };
    try {
      await fs.commit([setWrite(fs, `markerUsage/${id}`, data, { exists: false })]);
      return "noted";
    } catch (e) { if (!exists(e)) throw e; }
    if (who.anonymous) return "already";
    const first = await fs.get(`markerUsage/${id}`);
    if (!first || now - Number(first.data.ms) < SECOND_AFTER_MS) return "already";
    try {
      await fs.commit([setWrite(fs, `markerUsage/${id}_2`, data, { exists: false })]);
      return "noted second";
    } catch (e) { if (!exists(e)) throw e; }
    return "already";
  } catch (e) {
    console.log("usage note failed (nothing lost but the count):", e && e.message);
    return "failed";
  }
}

/* Add the course picked from a search to this person's latest setup today. */
export async function recordCourse(fs, who, name, { now = Date.now() } = {}) {
  try {
    if (!who || !who.uid || !name) return "skipped";
    const id = idOf(who, now);
    const second = who.anonymous ? null : await fs.get(`markerUsage/${id}_2`);
    const path = `markerUsage/${second ? id + "_2" : id}`;
    await fs.commit([updateWrite(fs, path, { course: String(name).slice(0, 120) }, { exists: true })]);
    return "noted";
  } catch (e) {
    if (e && e.notFound) return "no setup";
    console.log("usage course note failed:", e && e.message);
    return "failed";
  }
}

/* The counts for [from, to) (milliseconds) and since the start. */
export async function stats(fs, { from, to }) {
  const inPeriod = await fs.query("", "markerUsage", [["ms", "GREATER_THAN_OR_EQUAL", from], ["ms", "LESS_THAN", to]], 20000);
  const periodGuests = inPeriod.filter((d) => d.data.guest === true).length;
  const [allSetups, allGuests, posted, replaced, postedCards] = await Promise.all([
    fs.count("markerUsage"),
    fs.count("markerUsage", [["guest", "EQUAL", true]]),
    fs.count("markerSubmissions", [["status", "EQUAL", "posted"]]),
    fs.count("markerSubmissions", [["repostedAs", "NOT_EQUAL", ""]]),
    fs.query("", "markerSubmissions", [["postedAt", "GREATER_THAN_OR_EQUAL", new Date(from)], ["postedAt", "LESS_THAN", new Date(to)]], 5000),
  ]);
  const periodPosted = postedCards.filter((d) => d.data.status === "posted").length;
  /* Golf courses used in the period: from posted cards, and from courses
     picked in a search (guest rounds included). */
  const courses = new Map();
  const add = (name, key) => {
    const n = String(name || "").trim();
    if (!n) return;
    const c = courses.get(n) || { name: n, cardsPosted: 0, searchedPicks: 0 };
    c[key]++;
    courses.set(n, c);
  };
  for (const d of postedCards) if (d.data.status === "posted") add(d.data.card && d.data.card.course && d.data.card.course.name, "cardsPosted");
  for (const d of inPeriod) add(d.data.course, "searchedPicks");
  return {
    from, to,
    period: { setups: inPeriod.length, signedIn: inPeriod.length - periodGuests, guests: periodGuests, cardsPosted: periodPosted },
    lifetime: { setups: allSetups, signedIn: allSetups - allGuests, guests: allGuests, cardsPosted: Math.max(0, posted - replaced) },
    courses: [...courses.values()].sort((a, b) => (b.cardsPosted + b.searchedPicks) - (a.cardsPosted + a.searchedPicks) || a.name.localeCompare(b.name)),
    setupsCountedSince: "2026-12-01",
  };
}
