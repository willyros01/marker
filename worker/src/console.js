/* console.js — figures for Willy's own console app (iPhone/iPad), 3 Dec 2026.
 *
 * Only the app owner (appOwners/{uid}, active) may read any of it: the app
 * signs in with his Scorecard email and password and sends that sign-in.
 * Everything is worked out here, on the server (App Design Guideline): the
 * app only shows what it is given. Nothing is written anywhere.
 *
 *   POST /console/people      -> Public group member count and the last-seen list
 *                                (by golfer name, as the Admin cockpit shows it)
 *   POST /console/downloads   -> download-link clicks per app: today, yesterday, all time
 *                                (the same counts as the 9:17 am email)
 *   POST /console/marker      -> The Marker usage: today, yesterday (as the email)
 *   POST /console/projects    -> the Google projects whose usage the helper may read
 *   POST /console/appstore    -> App Store downloads per app: each of the last 30 Apple days,
 *                                7 / 30 / 365 days, and per country (saved by console-appstore.yml)
 *   POST /console/cronjobs    -> Willy's cron-job.org jobs: last run, passed or failed (cronjobs.js)
 *   POST /console/cloud {project} -> one project's usage now: functions (runs, paid
 *                                hours) and database (reads, writes, deletes) for
 *                                today, yesterday, each day this month
 *
 * Cloudflare's free plan allows 50 outside calls per request, so each part is
 * its own request (the cloud figures one project per request).
 * Google usage counters are read with the helper's own identity, which may only
 * read usage counters (Monitoring Viewer, given once by Willy's setup script).
 */
import { isAppOwner } from "./correct.js";
import { stats as markerStats } from "./usage.js";

export const PUBLIC_ID = "PUBLIC";
export const TZ = "America/Toronto";
export const FREE = { reads: 50000, writes: 20000, deletes: 20000 };   /* Firestore free amounts a day */
export const FREE_HOURS = 50;      /* about: shared by all projects, a month */
export const FN_HOURS_WARN = 1.0;  /* a project over this in a day gets a warning */

export class NotOwner extends Error {}

export async function requireOwner(fs, who) {
  if (!who || who.anonymous || !(await isAppOwner(fs, who.uid))) throw new NotOwner("OWNER_ONLY");
}

/* ---------- Toronto days ---------- */
const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" });
export const torontoDay = (ms) => DAY.format(new Date(ms));
function offsetMinutes(ms) {
  const part = new Intl.DateTimeFormat("en-US", { timeZone: TZ, timeZoneName: "longOffset" })
    .formatToParts(new Date(ms)).find((p) => p.type === "timeZoneName");
  const m = part && part.value.match(/GMT([+-])(\d{2}):(\d{2})/);
  return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
}
/* The moment a Toronto day (YYYY-MM-DD) starts. */
export function dayStart(day) {
  const utc = Date.parse(`${day}T00:00:00Z`);
  let t = utc - offsetMinutes(utc) * 60000;
  t = utc - offsetMinutes(t) * 60000;
  return t;
}
const addDays = (day, n) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
export function periods(now) {
  const today = torontoDay(now);
  const yesterday = addDays(today, -1);
  const month = `${today.slice(0, 8)}01`;
  return { today, yesterday, month, todayStart: dayStart(today), yesterdayStart: dayStart(yesterday), monthStart: dayStart(month) };
}

/* ---------- The Scorecard: Public group and last seen ---------- */
const ms = (v) => { const t = Date.parse(v || ""); return Number.isFinite(t) ? t : 0; };

export async function people(fs, { now = Date.now() } = {}) {
  const [groups, members, dirs] = await Promise.all([
    fs.query("", "associations", [], 1000),
    fs.queryGroup("members"),
    fs.queryGroup("directory"),
  ]);
  const groupName = new Map(groups.filter((g) => g.data.hidden !== true)
    .map((g) => [g.id, g.id === PUBLIC_ID ? "Public group" : String(g.data.name || g.id)]));
  const golferNames = {};
  for (const d of dirs) { const n = d.data.displayName; if (n && !golferNames[d.id]) golferNames[d.id] = String(n); }
  const byUid = new Map();
  let publicMembers = 0;
  for (const m of members) {
    const parts = m.path.split("/");   /* associations/{group}/members/{uid} */
    if (parts.length !== 4 || parts[0] !== "associations") continue;
    const group = parts[1];
    if (!groupName.has(group)) continue;   /* a deleted (hidden) group */
    if (group === PUBLIC_ID) publicMembers++;
    const uid = String(m.data.uid || m.id);
    const p = byUid.get(uid) || { name: "", lastSeen: 0, groups: [] };
    p.lastSeen = Math.max(p.lastSeen, ms(m.data.lastSeenAt));
    /* The golfer's own name first; an email only if there is nothing else (Willy, 6 Nov 2026). */
    const golferName = m.data.golferId && golferNames[m.data.golferId];
    const own = String(m.data.displayName || "");
    if (golferName) p.name = golferName;
    else if (!p.name || (p.name.includes("@") && own && !own.includes("@"))) p.name = own || p.name;
    p.groups.push(groupName.get(group));
    byUid.set(uid, p);
  }
  const everyone = [...byUid.values()];
  const start = dayStart(torontoDay(now));
  const list = everyone
    .map((p) => ({ name: p.name || "Unnamed", groups: [...new Set(p.groups)].sort(), lastSeen: p.lastSeen ? new Date(p.lastSeen).toISOString() : null }))
    .sort((a, b) => (ms(b.lastSeen) - ms(a.lastSeen)) || a.name.localeCompare(b.name));
  return {
    publicMembers,
    people: everyone.length,
    seenToday: everyone.filter((p) => p.lastSeen >= start).length,
    seen7: everyone.filter((p) => p.lastSeen >= now - 7 * 86400000).length,
    notSeen: everyone.filter((p) => !p.lastSeen).length,
    lastSeen: list,
  };
}

/* ---------- Download-link clicks (same source and counting as the 9:17 am email) ---------- */
export const CLICKS_PROJECT = "split-it-44dea";
export const CLICKS_KEY = "AIzaSyD2ZzzJCOz786VqTMZHpgVG_-FOi-KYI78";   /* public Firebase web key, as in Cuberoot's report */
export const APPS = [["fidunio", "FIDUNIO"], ["scorecard", "Scorecard"], ["fairpot", "Fairpot"], ["wire", "Wire"],
  ["spendrecorder", "SpendRecorder"], ["cloud-files", "Cloud Files"], ["marker", "The Marker"],
  ["ate-windows", "ATE Windows"], ["ate-mac", "ATE Mac Universal"], ["ate", "ATE Android"], ["ate-linux", "ATE Linux"]];

async function clickCount(fetchFn, app, from, to) {
  const ts = (t) => ({ timestampValue: new Date(t).toISOString() });
  const f = [];
  if (from) f.push({ fieldFilter: { field: { fieldPath: "createdAt" }, op: "GREATER_THAN_OR_EQUAL", value: ts(from) } });
  if (to) f.push({ fieldFilter: { field: { fieldPath: "createdAt" }, op: "LESS_THAN", value: ts(to) } });
  const q = { from: [{ collectionId: "events" }] };
  if (f.length === 1) q.where = f[0];
  if (f.length === 2) q.where = { compositeFilter: { op: "AND", filters: f } };
  const url = `https://firestore.googleapis.com/v1/projects/${CLICKS_PROJECT}/databases/(default)/documents/cuberoot_apk_clicks_v1/${app}:runAggregationQuery?key=${CLICKS_KEY}`;
  const res = await fetchFn(url, { method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ structuredAggregationQuery: { structuredQuery: q, aggregations: [{ alias: "clicks", count: {} }] } }) });
  if (!res.ok) throw new Error(`clicks ${app}: ${res.status}`);
  const data = await res.json();
  const v = Array.isArray(data) && data[0] && data[0].result && data[0].result.aggregateFields.clicks.integerValue;
  if (typeof v !== "string" || !/^\d+$/.test(v)) throw new Error(`clicks ${app}: no count`);
  return Number(v);
}

export async function downloads({ now = Date.now(), fetchFn = (...a) => fetch(...a) } = {}) {
  const p = periods(now);
  const rows = await Promise.all(APPS.map(async ([app, name]) => {
    const [today, yesterday, total] = await Promise.all([
      clickCount(fetchFn, app, p.todayStart, null),
      clickCount(fetchFn, app, p.yesterdayStart, p.todayStart),
      clickCount(fetchFn, app, null, null),
    ]);
    return { app: name, today, yesterday, total };
  }));
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0);
  return { today: p.today, yesterday: p.yesterday, apps: rows, totals: { today: sum("today"), yesterday: sum("yesterday"), total: sum("total") } };
}

/* ---------- The Marker usage ---------- */
export async function marker(fs, { now = Date.now() } = {}) {
  const p = periods(now);
  const [today, yesterday] = await Promise.all([
    markerStats(fs, { from: p.todayStart, to: now }),
    markerStats(fs, { from: p.yesterdayStart, to: p.todayStart }),
  ]);
  return { today: { day: p.today, ...today.period, courses: today.courses },
    yesterday: { day: p.yesterday, ...yesterday.period, courses: yesterday.courses },
    lifetime: today.lifetime, countedSince: today.setupsCountedSince };
}

/* ---------- Google usage counters ---------- */
const MON = "https://monitoring.googleapis.com/v3/projects/";
/* Google only answers usage questions for a project with billing switched on
   (3 Dec 2026: The Scorecard's own project has none, so every answer was 403).
   The questions are therefore asked "on FIDUNIO's account", which has billing.
   Reading usage is free (Google's first million reads a month cost nothing).
   Allowed once by Willy's setup script cmq.txt. */
export const QUOTA_PROJECT = "fidunio-fef13";
async function gcall(fetchFn, token, url) {
  const res = await fetchFn(url, { headers: { Authorization: `Bearer ${token}`, "x-goog-user-project": QUOTA_PROJECT } });
  const text = await res.text();
  if (!res.ok) {
    let why = "";
    try { why = String((JSON.parse(text).error || {}).message || ""); } catch { why = text; }
    const e = new Error(`Google answered ${res.status}`);
    e.status = res.status;
    e.why = why.replace(/\s+/g, " ").slice(0, 200);   /* Google's own words, shown to Willy */
    throw e;
  }
  return text ? JSON.parse(text) : {};
}

export async function projects(token, { fetchFn = (...a) => fetch(...a) } = {}) {
  const out = [];
  let page = "";
  for (let i = 0; i < 10; i++) {
    const d = await gcall(fetchFn, token, "https://cloudresourcemanager.googleapis.com/v1/projects?pageSize=200" + (page ? "&pageToken=" + encodeURIComponent(page) : ""));
    for (const p of d.projects || []) if (p.lifecycleState === "ACTIVE") out.push({ id: p.projectId, name: p.name || p.projectId });
    page = d.nextPageToken || "";
    if (!page) break;
  }
  return out.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
}

/* One metric, summed per name, either in one bucket (start..end) or per day
   (start and end on Toronto midnights). Returns { name: { day: value } }. */
async function metric(fetchFn, token, project, type, resource, groupBy, start, end, daily) {
  const dist = groupBy === "dist";
  const q = new URLSearchParams({
    filter: `metric.type="${type}" AND resource.type="${resource}"`,
    "interval.startTime": new Date(start).toISOString(),
    "interval.endTime": new Date(end).toISOString(),
    "aggregation.alignmentPeriod": `${daily ? 86400 : Math.max(60, Math.round((end - start) / 1000))}s`,
    "aggregation.perSeriesAligner": dist ? "ALIGN_DELTA" : "ALIGN_SUM",
    pageSize: "1000",
  });
  if (!dist) { q.set("aggregation.crossSeriesReducer", "REDUCE_SUM"); q.set("aggregation.groupByFields", groupBy); }
  const out = {};
  let page = "";
  for (let i = 0; i < 20; i++) {
    if (page) q.set("pageToken", page);
    const d = await gcall(fetchFn, token, `${MON}${encodeURIComponent(project)}/timeSeries?${q}`);
    for (const s of d.timeSeries || []) {
      const labels = { ...((s.resource || {}).labels || {}), ...((s.metric || {}).labels || {}) };
      const name = labels.service_name || labels.function_name || "database";
      for (const pt of s.points || []) {
        /* Google can also send the period just before the one asked for (its end on our
           start): that is yesterday or last month, never ours (3 Dec 2026: Nov 30 was
           counted in December, and "Today so far" sometimes held yesterday's hours too). */
        if (!(Date.parse((pt.interval || {}).endTime) > start + 1000)) continue;
        const v = pt.value || {};
        const x = v.distributionValue
          ? Number(v.distributionValue.count || 0) * Number(v.distributionValue.mean || 0) / 1e9
          : Number(v.doubleValue ?? v.int64Value ?? 0);
        /* A daily bucket belongs to the day 12 hours before its end (as the email counts). */
        const day = daily ? torontoDay(Date.parse(pt.interval.endTime) - 12 * 3600000) : "now";
        const n = (out[name] = out[name] || {});
        n[day] = (n[day] || 0) + x;
      }
    }
    page = d.nextPageToken || "";
    if (!page) break;
  }
  return out;
}

/* All of one window: functions { name: { runs, seconds, gen1 } } per day, database per day. */
async function usageWindow(fetchFn, token, project, start, end, daily) {
  if (!(end > start)) return { fns: {}, db: {} };
  const g = (type, res, by) => metric(fetchFn, token, project, type, res, by, start, end, daily);
  const [runs, paid, runs1, time1, reads, writes, deletes] = await Promise.all([
    g("run.googleapis.com/request_count", "cloud_run_revision", "resource.label.service_name"),
    g("run.googleapis.com/container/billable_instance_time", "cloud_run_revision", "resource.label.service_name"),
    g("cloudfunctions.googleapis.com/function/execution_count", "cloud_function", "resource.label.function_name"),
    g("cloudfunctions.googleapis.com/function/execution_times", "cloud_function", "dist"),
    g("firestore.googleapis.com/document/read_count", "firestore_instance", "resource.label.project_id"),
    g("firestore.googleapis.com/document/write_count", "firestore_instance", "resource.label.project_id"),
    g("firestore.googleapis.com/document/delete_count", "firestore_instance", "resource.label.project_id"),
  ]);
  const fns = {};   /* day -> name -> { runs, hours } */
  const put = (day, name, runsN, secs) => {
    const d = (fns[day] = fns[day] || {});
    const f = (d[name] = d[name] || { runs: 0, hours: 0 });
    f.runs += Math.round(runsN); f.hours += secs / 3600;
  };
  const days = (o) => Object.values(o).flatMap((x) => Object.keys(x));
  const run2 = new Set([...Object.keys(runs), ...Object.keys(paid)]);
  for (const n of run2) for (const day of new Set([...Object.keys(runs[n] || {}), ...Object.keys(paid[n] || {})])) put(day, n, (runs[n] || {})[day] || 0, (paid[n] || {})[day] || 0);
  /* A 2nd-generation function reports under both counters (Cloud Run name in
     lower case): count it once, from Cloud Run's billed time (as the email). */
  const lower = new Set([...run2].map((n) => n.toLowerCase()));
  for (const n of new Set([...Object.keys(runs1), ...Object.keys(time1)])) {
    if (lower.has(n.toLowerCase())) continue;
    for (const day of new Set([...Object.keys(runs1[n] || {}), ...Object.keys(time1[n] || {})])) put(day, n, (runs1[n] || {})[day] || 0, (time1[n] || {})[day] || 0);
  }
  const db = {};
  for (const [k, src] of [["reads", reads], ["writes", writes], ["deletes", deletes]]) {
    for (const day of days(src)) {
      const d = (db[day] = db[day] || { reads: 0, writes: 0, deletes: 0 });
      for (const n of Object.keys(src)) d[k] += Math.round((src[n] || {})[day] || 0);
    }
  }
  return { fns, db };
}

const round2 = (x) => Math.round(x * 100) / 100;
const fnList = (o) => Object.entries(o || {})
  .map(([name, f]) => ({ name, runs: f.runs, hours: round2(f.hours) }))
  .filter((f) => f.runs > 0 || f.hours >= 0.005)
  .sort((a, b) => (b.hours - a.hours) || (b.runs - a.runs) || a.name.localeCompare(b.name));
const hoursOf = (o) => round2(Object.values(o || {}).reduce((a, f) => a + f.hours, 0));
const zeroDb = () => ({ reads: 0, writes: 0, deletes: 0 });

export async function cloud(token, project, { now = Date.now(), fetchFn = (...a) => fetch(...a) } = {}) {
  const p = periods(now);
  /* Today so far as one bucket; the month before today day by day. */
  const [today, month] = await Promise.all([
    usageWindow(fetchFn, token, project, p.todayStart, now, false),
    usageWindow(fetchFn, token, project, p.monthStart, p.todayStart, true),
  ]);
  const todayFns = today.fns.now || {};
  const todayDb = today.db.now || zeroDb();
  const yFns = month.fns[p.yesterday] || {};
  const yDb = month.db[p.yesterday] || zeroDb();
  const monthFns = {};
  for (const d of [...Object.values(month.fns), todayFns]) for (const [n, f] of Object.entries(d)) {
    const m = (monthFns[n] = monthFns[n] || { runs: 0, hours: 0 });
    m.runs += f.runs; m.hours += f.hours;
  }
  const days = Object.keys(month.fns).concat(Object.keys(month.db)).filter((d) => d >= p.month && d < p.today);
  const perDay = [...new Set(days)].sort().map((d) => ({ day: d, hours: hoursOf(month.fns[d]) }));
  perDay.push({ day: p.today, hours: hoursOf(todayFns), soFar: true });
  const warnings = [];
  for (const [label, fns, db] of [["today so far", todayFns, todayDb], ["yesterday", yFns, yDb]]) {
    const h = hoursOf(fns);
    if (h > FN_HOURS_WARN) warnings.push(`Functions used ${h.toFixed(2)} paid hours ${label} (most: ${fnList(fns)[0].name})`);
    for (const [k, lim] of Object.entries(FREE)) if (db[k] > 0.8 * lim) warnings.push(`Database ${k} ${db[k].toLocaleString("en-CA")} ${label} (free: ${lim.toLocaleString("en-CA")} a day)`);
  }
  return {
    project,
    asOf: new Date(now).toISOString(),
    today: { day: p.today, hours: hoursOf(todayFns), functions: fnList(todayFns), db: todayDb },
    yesterday: { day: p.yesterday, hours: hoursOf(yFns), functions: fnList(yFns), db: yDb },
    month: { from: p.month, hours: hoursOf(monthFns), functions: fnList(monthFns) },
    perDay,
    free: { hoursMonth: FREE_HOURS, db: FREE },
    warnings,
  };
}

/* ---------- App Store downloads (saved twice a day by console-appstore.yml) ---------- */
const sumObj = (into, from) => { for (const [k, v] of Object.entries(from || {})) into[k] = (into[k] || 0) + v; return into; };
const topList = (o, n = 40) => Object.entries(o).filter(([, v]) => v > 0).sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]))
  .slice(0, n).map(([code, downloads]) => ({ code, downloads }));

/* One line under the App Store card (4 Dec 2026): when Apple was last asked and what it said. */
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const shortDay = (d) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;
const torontoClock = (ms) => new Intl.DateTimeFormat("en-US", { timeZone: TZ, hour: "numeric", minute: "2-digit", hour12: true })
  .format(new Date(ms)).replace(/\s?AM$/, " am").replace(/\s?PM$/, " pm");
export function appStoreNote(s) {
  const t = Date.parse(s.lastTryAt || "");
  if (!Number.isFinite(t)) return null;
  const at = `Apple last checked ${torontoClock(t)}`;
  if (s.lastError) return `${at}: ${s.lastError}. Next try within the hour.`;
  const late = (s.lastNotReady || []).filter((d) => d > (s.latestDay || ""));
  if (late.length) return `${at}: ${late.sort().map(shortDay).join(", ")} not ready yet. Next try within the hour.`;
  return `${at}: up to date`;
}

export async function appStore(fs) {
  const doc = await fs.get("consoleData/appStore");
  if (!doc || !doc.data.json) return { ready: false };
  const s = JSON.parse(doc.data.json);
  const latest = s.latestDay;
  if (!latest) return { ready: false };
  const back = (n) => addDays(latest, -n);
  const span = (from) => Object.keys(s.days).filter((d) => d > from && d <= latest);
  const last30 = Array.from({ length: 30 }, (_, i) => back(29 - i));
  const ids = new Set(Object.keys(s.apps));
  for (const d of Object.values(s.days)) for (const id of Object.keys(d)) ids.add(id);
  const apps = [...ids].map((id) => {
    const name = (s.apps[id] && s.apps[id].name) || id;
    const daily = last30.map((day) => ({ day, downloads: ((s.days[day] || {})[id] || {}).d || 0 }));
    const total = (from) => span(from).reduce((t, d) => t + (((s.days[d] || {})[id] || {}).d || 0), 0);
    const updates30 = span(back(30)).reduce((t, d) => t + (((s.days[d] || {})[id] || {}).u || 0), 0);
    const c30 = {}, cYear = {};
    for (const d of span(back(30))) sumObj(c30, ((s.days[d] || {})[id] || {}).c);
    for (const d of span(back(365))) sumObj(cYear, ((s.days[d] || {})[id] || {}).c);
    return { id, name, latest: daily[29].downloads, days7: total(back(7)), days30: total(back(30)), year: total(back(365)),
      updates30, daily, countries30: topList(c30), countriesYear: topList(cYear) };
  }).sort((a, b) => (b.year - a.year) || a.name.localeCompare(b.name));
  const all = last30.map((day, i) => ({ day, downloads: apps.reduce((t, a) => t + a.daily[i].downloads, 0) }));
  return { ready: true, latestDay: latest, updatedAt: s.updatedAt, daysKept: Object.keys(s.days).length, note: appStoreNote(s),
    totals: { latest: all[29].downloads, days7: apps.reduce((t, a) => t + a.days7, 0), days30: apps.reduce((t, a) => t + a.days30, 0), year: apps.reduce((t, a) => t + a.year, 0) },
    daily: all, apps };
}

/* ---------- Cloudflare: the helpers' own statistics (4 Dec 2026) ----------
   Read with Cloudflare's statistics service, using the deploy key the helper is given
   (Willy chose the existing key). Cloudflare's day runs on UTC: it resets at 7 pm Toronto
   (8 pm in summer), as do the free limits. */
export const CF_LIMITS = { requests: 100000, neurons: 10000 };
const HELPER_NAMES = { marker: "The Marker", "wire-doorway": "Wire", "ate-github-login": "ATE sign-in" };
export const helperName = (s) => HELPER_NAMES[s] || s;

export async function cloudflare(env, { now = Date.now(), fetchFn = (...a) => fetch(...a) } = {}) {
  if (!env.CF_STATS_TOKEN || !env.CF_ACCOUNT) { const e = new Error("no Cloudflare key"); e.code = "NO_CF_ACCESS"; throw e; }
  const today = new Date(now).toISOString().slice(0, 10);
  const monthStart = today.slice(0, 8) + "01";
  /* 6 Dec 2026: Cloudflare returns the AI part EMPTY, with no error, when it is asked for up to
     2000 rows (the Console showed 0 neurons). A month has at most 31 days, so 100 rows is plenty. */
  const ask = async (part, from = monthStart) => {
    const res = await fetchFn("https://api.cloudflare.com/client/v4/graphql", { method: "POST",
      headers: { Authorization: `Bearer ${env.CF_STATS_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query: `query($a:String!,$d:Date!){viewer{accounts(filter:{accountTag:$a}){${part}}}}`,
        variables: { a: env.CF_ACCOUNT, d: from } }) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok || body.errors) { const e = new Error(`Cloudflare answered ${res.status}`); e.code = "CF_REFUSED"; throw e; }
    return (((body.data || {}).viewer || {}).accounts || [])[0] || {};
  };
  const relayFrom = new Date(Date.parse(today + "T00:00:00Z") - (RELAY.windowDays - 1) * 86400000).toISOString().slice(0, 10);
  const [wPart, aiPart, relay] = await Promise.all([
    ask("w: workersInvocationsAdaptive(limit:2000,filter:{date_geq:$d}){sum{requests errors}quantiles{cpuTimeP50}dimensions{scriptName date}}"),
    ask("ai: aiInferenceAdaptiveGroups(limit:100,filter:{date_geq:$d}){count sum{totalNeurons}dimensions{date}}"),
    /* FIDUNIO's call relay (27 Dec 2026). Its own question: if only this part fails, the rest still shows. */
    ask("r: callsTurnUsageAdaptiveGroups(limit:100,filter:{date_geq:$d}){sum{egressBytes ingressBytes}dimensions{date}}", relayFrom)
      .then((part) => relayFigures(part.r, { today, from: relayFrom }))
      .catch(() => ({ problem: "Cloudflare did not give the call relay figures just now." })),
  ]);
  const acc = { w: wPart.w, ai: aiPart.ai };
  const days = {};
  const day = (d) => (days[d] = days[d] || { day: d, requests: 0, errors: 0, neurons: 0, scans: 0 });
  const helpers = {};
  for (const r of acc.w || []) {
    const d = day(r.dimensions.date);
    d.requests += r.sum.requests; d.errors += r.sum.errors;
    if (r.dimensions.date === today) {
      const h = (helpers[r.dimensions.scriptName] = helpers[r.dimensions.scriptName] || { name: helperName(r.dimensions.scriptName), requests: 0, errors: 0, cpuMs: 0 });
      h.requests += r.sum.requests; h.errors += r.sum.errors;
      h.cpuMs = Math.round(((r.quantiles || {}).cpuTimeP50 || 0) / 100) / 10;   /* microseconds -> ms, 1 decimal */
    }
  }
  for (const r of acc.ai || []) {
    const d = day(r.dimensions.date);
    d.neurons += Math.round(r.sum.totalNeurons || 0); d.scans += r.count || 0;
  }
  const t = days[today] || { requests: 0, errors: 0, neurons: 0, scans: 0 };
  const list = Object.values(days).sort((x, y) => (x.day < y.day ? 1 : -1));
  const total = (k) => list.reduce((s, d) => s + d[k], 0);
  return {
    day: today,
    resetsAt: new Date(Date.parse(today + "T00:00:00Z") + 86400000).toISOString(),
    today: { requests: t.requests, errors: t.errors, neurons: t.neurons, scans: t.scans },
    limits: CF_LIMITS,
    helpers: Object.values(helpers).sort((x, y) => y.requests - x.requests),
    days: list,
    month: { requests: total("requests"), errors: total("errors"), neurons: total("neurons"), scans: total("scans") },
    relay,
  };
}

/* FIDUNIO's call relay on Cloudflare: free up to 1,000 GB a month. FIDUNIO's own server stops handing out
   relay passes before its worst-case count reaches 900 GB in any 31 days (Willy, 27 Dec 2026).
   Shown here: Cloudflare's own real figures, sent + received, for the last 31 days and this month (UTC). */
export const RELAY = { freeBytes: 1e12, stopBytes: 900e9, windowDays: 31 };
export function relayFigures(rows, { today, from }) {
  const byDay = {};
  for (const r of rows || []) {
    const d = (byDay[r.dimensions.date] = byDay[r.dimensions.date] || { day: r.dimensions.date, sent: 0, received: 0 });
    d.sent += Number(r.sum.egressBytes) || 0; d.received += Number(r.sum.ingressBytes) || 0;
  }
  const days = Object.values(byDay).sort((x, y) => (x.day < y.day ? 1 : -1)).map((d) => ({ ...d, bytes: d.sent + d.received }));
  const sum = (list) => list.reduce((n, d) => n + d.bytes, 0);
  const monthStart = today.slice(0, 8) + "01";
  return { from, today, days, bytes31: sum(days), bytesMonth: sum(days.filter((d) => d.day >= monthStart)),
    bytesToday: sum(days.filter((d) => d.day === today)), freeBytes: RELAY.freeBytes, stopBytes: RELAY.stopBytes };
}

/* ---------- App launcher (Willy, 4-5 Dec 2026) ----------
   The row of app icons at the top of the console. The app only draws it; what is
   in it lives here, so an app can be added, removed, renamed or switched off
   without rebuilding the console. show: false hides the whole row; on: false
   hides one app. Icons are on the Cuberoot site (/console/launcher/).
   No changes to the apps themselves (Willy, 5 Dec 2026):
   - The Scorecard and FIDUNIO open through their invitation address with no
     invitation in it: devices already know it, and both apps then just open.
   - Every native app is opened by its app ID ("app"), its address (if any) as the
     backup (console 1.1.9+). Web apps open by their address. */
const ICONS = "https://www.cuberoot-systems.com/console/launcher/";
export const LAUNCHER = {
  show: true,
  apps: [
    { name: "Scorecard", icon: ICONS + "scorecard.png", app: "io.github.willyros01.scorecard", open: "https://www.cuberoot-systems.com/scorecard/join/", on: true },
    { name: "Marker", icon: ICONS + "marker.png", app: "io.github.willyros01.marker", open: "", on: true },
    { name: "FIDUNIO", icon: ICONS + "fidunio.png", app: "io.github.willyros01.fidunio", open: "https://www.cuberoot-systems.com/fidunio/join/", on: true },
    { name: "ATE", icon: ICONS + "ate.png", app: "io.github.willyros01.clearpage", open: "", on: true },
    { name: "Wire", icon: ICONS + "wire.png", open: "https://willyros01.github.io/balita/", on: true },
    { name: "Split It", icon: ICONS + "split-it.png", open: "https://willyros01.github.io/split/", on: true },
    { name: "Ledger", icon: ICONS + "expense-ledger.png", open: "https://willyros01.github.io/expense-ledger/", on: true },
  ],
};
export function launcher(list = LAUNCHER) {
  return { show: list.show !== false, apps: list.show === false ? [] : list.apps.filter((a) => a.on !== false).map(({ name, icon, open, app }) => (app ? { name, icon, open, app } : { name, icon, open })) };
}
