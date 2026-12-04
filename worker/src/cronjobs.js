/* cronjobs.js — Willy's cron-job.org jobs for his console app (4 Dec 2026).
 *
 * For each job: its title, whether it is switched on, whether its last run passed,
 * when it last ran, how long it took and when it runs next.
 * cron-job.org's free key allows 100 reads a day, so the helper reads the job list
 * at most once every 20 minutes (at most 72 a day, and never more than 80 in a
 * Toronto day) and keeps the copy at consoleData/cronJobs; the app gets that copy.
 * Read only: the helper never changes a job. The key (CRONJOB_API_KEY) never
 * reaches a log line or a reply.
 */
import { updateWrite, setWrite } from "./firestore.js";

export const DOC = "consoleData/cronJobs";
export const FRESH_MS = 20 * 60 * 1000;
export const DAY_CAP = 80;
const TZ = "America/Toronto";

const STATUS = { 0: "Not run yet", 1: "Passed", 2: "Failed: address not found", 3: "Failed: could not connect",
  4: "Failed: refused by the site", 5: "Failed: took too long", 6: "Failed: answer too large", 7: "Failed: bad address",
  8: "Failed: cron-job.org fault", 9: "Failed: unknown reason", 10: "Failed: blocked by a check page" };

const torontoDay = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
export const clock = (ms) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit", hour12: true })
  .format(new Date(ms)).replace(/\s?AM$/, " am").replace(/\s?PM$/, " pm");

/* cron-job.org's list -> what the app shows (no addresses, nothing secret). */
export function shape(list) {
  const iso = (s) => (Number.isFinite(s) && s > 0 ? new Date(s * 1000).toISOString() : null);
  return (list || []).map((j) => {
    const st = Number(j.lastStatus) || 0;
    return { title: String(j.title || "").trim() || "Untitled job", on: j.enabled !== false,
      result: STATUS[st] || STATUS[9], ok: st === 1 ? true : st === 0 ? null : false,
      lastRun: iso(j.lastExecution), nextRun: iso(j.nextExecution),
      seconds: Number.isFinite(j.lastDuration) ? Math.round(j.lastDuration / 100) / 10 : null };
  }).sort((a, b) => (a.ok === false ? 0 : 1) - (b.ok === false ? 0 : 1) || a.title.localeCompare(b.title));
}

function reply(saved, note) {
  const jobs = saved.jobs || [];
  return { readAt: saved.readAt, total: jobs.length, on: jobs.filter((j) => j.on).length,
    failing: jobs.filter((j) => j.on && j.ok === false).length, jobs,
    note: note || `Read from cron-job.org at ${clock(Date.parse(saved.readAt))}` + (saved.incomplete ? " (cron-job.org could not list every job)" : "") };
}

export async function cronJobs(fs, env, { now = Date.now(), fetchFn = (...a) => fetch(...a) } = {}) {
  const key = String(env.CRONJOB_API_KEY || "").trim();
  if (!key) { const e = new Error("no key"); e.code = "NO_CRON_KEY"; throw e; }
  const doc = await fs.get(DOC);
  const saved = doc && doc.data.json ? JSON.parse(doc.data.json) : null;
  if (saved && now - Date.parse(saved.readAt) < FRESH_MS) return reply(saved);
  const today = torontoDay(now);
  const count = saved && saved.day === today ? saved.reads || 0 : 0;
  if (saved && count >= DAY_CAP) return reply(saved, `Read from cron-job.org at ${clock(Date.parse(saved.readAt))} (today's reads used up; next read after midnight)`);

  let res;
  try { res = await fetchFn("https://api.cron-job.org/jobs", { headers: { Authorization: "Bearer " + key } }); }
  catch { res = null; }
  if (!res || !res.ok) {
    const why = res ? `answered ${res.status}` : "did not answer";
    if (saved) return reply(saved, `cron-job.org ${why} at ${clock(now)}; showing the list from ${clock(Date.parse(saved.readAt))}`);
    const e = new Error(why); e.code = res && (res.status === 401 || res.status === 403) ? "CRON_REFUSED" : "CRON_DOWN"; throw e;
  }
  const body = await res.json();
  const fresh = { readAt: new Date(now).toISOString(), day: today, reads: count + 1, incomplete: !!body.someFailed, jobs: shape(body.jobs) };
  const json = JSON.stringify(fresh);
  try {
    await fs.commit([doc ? updateWrite(fs, DOC, { json }, { updateTime: doc.updateTime }) : setWrite(fs, DOC, { json }, { exists: false })]);
  } catch { /* someone else saved first: show this read anyway */ }
  return reply(fresh);
}
