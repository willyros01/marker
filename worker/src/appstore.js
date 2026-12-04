/* appstore.js — App Store downloads for Willy's console app, read by the helper itself
 * (Willy, 4 Dec 2026: no GitHub timer, no cron-job.org).
 *
 * In a quiet 5-minute run the helper asks: "is yesterday's App Store report saved?"
 * Only when it is not, and the last try was over an hour ago, it asks Apple:
 * the app list, yesterday and the 2 days before (Apple sometimes completes a day late),
 * and any day of the last year still missing. Usually that is once a day, in the morning
 * (Apple publishes each Pacific day the next morning).
 *
 * Kept in The Scorecard's database at consoleData/appStore (no app can read it; the
 * helper shows it to the owner only, console.js). Same record as
 * build/appstore/appstore.mjs (the GitHub run, now only a fallback started by hand).
 * Saved in one write, only if nobody else changed it meanwhile (all or nothing).
 */
import { updateWrite, setWrite } from "./firestore.js";

export const DOC = "consoleData/appStore";
export const VENDOR = "94897250";          /* Willy's Apple vendor number (not a secret) */
export const RETRY_MS = 60 * 60 * 1000;    /* at most one try an hour */
const KEEP_DAYS = 400;
const MAX_DAYS_A_TRY = 6;                  /* stays far inside Cloudflare's 50 calls a run */

/* Apple's product types: what counts as what. */
export function kind(type) {
  const t = String(type || "").trim().toUpperCase();
  if (/^(1|1F|1T|F1|1E|1EP|1EU)$/.test(t)) return "downloads";
  if (/^(3|3F|3T|F3)$/.test(t)) return "redownloads";
  if (/^(7|7F|7T|F7)$/.test(t)) return "updates";
  return null;
}

/* One day's report (tab-separated) -> { appleId: { title, d, r, u, c: {country: downloads} } } */
export function parseReport(text) {
  const lines = String(text).split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return {};
  const head = lines[0].split("\t").map((h) => h.trim());
  const col = (n) => head.indexOf(n);
  const [cType, cUnits, cCountry, cId, cTitle, cParent] =
    ["Product Type Identifier", "Units", "Country Code", "Apple Identifier", "Title", "Parent Identifier"].map(col);
  if (cType < 0 || cUnits < 0 || cId < 0) throw new Error("Apple's report has unexpected columns");
  const out = {};
  for (const line of lines.slice(1)) {
    const f = line.split("\t");
    const k = kind(f[cType]);
    if (!k) continue;
    if (cParent >= 0 && String(f[cParent] || "").trim()) continue;
    const id = String(f[cId]).trim();
    const units = Number(f[cUnits]);
    if (!id || !Number.isFinite(units)) continue;
    const a = (out[id] = out[id] || { title: String(f[cTitle] || "").trim(), d: 0, r: 0, u: 0, c: {} });
    a[k === "downloads" ? "d" : k === "redownloads" ? "r" : "u"] += units;
    if (k === "downloads") {
      const cc = String(f[cCountry] || "??").trim().toUpperCase() || "??";
      a.c[cc] = (a.c[cc] || 0) + units;
    }
  }
  return out;
}

const pacificDay = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const addDays = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
export const yesterdayPacific = (now) => addDays(pacificDay(now), -1);

/* Days to ask for, newest first: yesterday and the 2 before, then missing days of the last year. */
export function daysToFetch(state, now, max = MAX_DAYS_A_TRY) {
  const y = yesterdayPacific(now);
  const have = new Set(Object.keys(state.days || {}));
  const out = [y, addDays(y, -1), addDays(y, -2)];
  for (let d = addDays(y, -3); d >= addDays(y, -364) && out.length < max; d = addDays(d, -1)) if (!have.has(d)) out.push(d);
  return out.slice(0, max);
}

/* Is it time to ask Apple? Only when yesterday is not saved and the last try is over an hour old. */
export function due(state, now) {
  if (state.days && state.days[yesterdayPacific(now)]) return false;
  const last = Date.parse(state.lastTryAt || "");
  return !(Number.isFinite(last) && now - last < RETRY_MS);
}

/* App Store Connect sign-in pass (ES256), made with the helper's own Web Crypto. */
export async function appleToken(env, now = Date.now()) {
  const pem = String(env.ASC_KEY_P8 || "").replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (ch) => ch.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  const b64 = (o) => btoa(typeof o === "string" ? o : String.fromCharCode(...new Uint8Array(o))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const t = Math.floor(now / 1000);
  const head = b64(JSON.stringify({ alg: "ES256", kid: String(env.ASC_KEY_ID).trim(), typ: "JWT" }));
  const body = b64(JSON.stringify({ iss: String(env.ASC_ISSUER_ID).trim(), iat: t, exp: t + 900, aud: "appstoreconnect-v1" }));
  const sig = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, key, new TextEncoder().encode(`${head}.${body}`));
  return `${head}.${body}.${b64(sig)}`;
}

async function gunzipText(res) {
  return new Response(res.body.pipeThrough(new DecompressionStream("gzip"))).text();
}

/* The whole step. Returns what it did, for the log. Never throws past here without saving nothing. */
export async function readAppStore(fs, env, { now = Date.now(), fetchFn = (...a) => fetch(...a), token = null } = {}) {
  if (!env.ASC_KEY_P8 || !env.ASC_KEY_ID || !env.ASC_ISSUER_ID) return { skipped: "no Apple key" };
  const doc = await fs.get(DOC);
  const state = doc && doc.data.json ? JSON.parse(doc.data.json) : { days: {}, apps: {} };
  state.days = state.days || {};
  state.apps = state.apps || {};
  if (!due(state, now)) return { skipped: "not due" };

  try {
    return await askApple(fs, env, doc, state, { now, fetchFn, token });
  } catch (e) {
    /* Apple refused or did not answer: note the try (the record as it was, nothing else
       changed) so the next try waits an hour, not 5 minutes (Willy, 4 Dec 2026). */
    const was = doc && doc.data.json ? JSON.parse(doc.data.json) : { days: {}, apps: {} };
    was.lastTryAt = new Date(now).toISOString();
    was.lastError = String((e && e.message) || "Apple did not answer").slice(0, 200);
    const json = JSON.stringify(was);
    try {
      await fs.commit([doc
        ? updateWrite(fs, DOC, { json }, { updateTime: doc.updateTime, now: ["updatedAt"] })
        : setWrite(fs, DOC, { json }, { exists: false, now: ["updatedAt"] })]);
    } catch { /* could not note it: the next 5-minute run tries again */ }
    throw e;
  }
}

async function askApple(fs, env, doc, state, { now, fetchFn, token }) {
  const jwt = token || await appleToken(env, now);
  const apple = (path, accept) => fetchFn("https://api.appstoreconnect.apple.com/v1/" + path, { headers: { Authorization: "Bearer " + jwt, Accept: accept } });

  const appsRes = await apple("apps?limit=200&fields[apps]=name,bundleId", "application/json");
  if (!appsRes.ok) throw new Error(`Apple refused the app list (${appsRes.status})`);
  for (const a of (await appsRes.json()).data || []) state.apps[a.id] = { name: a.attributes.name, bundleId: a.attributes.bundleId };

  const done = [], notReady = [];
  for (const day of daysToFetch(state, now)) {
    const q = `salesReports?filter[frequency]=DAILY&filter[reportType]=SALES&filter[reportSubType]=SUMMARY&filter[version]=1_1&filter[vendorNumber]=${VENDOR}&filter[reportDate]=${day}`;
    const r = await apple(q, "application/a-gzip");
    if (r.status === 404) {
      const why = await r.text();
      if (/not available yet|not yet available/i.test(why)) { notReady.push(day); continue; }
      state.days[day] = {}; done.push(day); continue;      /* no downloads that day */
    }
    if (!r.ok) throw new Error(`Apple refused the report for ${day} (${r.status})`);
    const parsed = parseReport(await gunzipText(r));
    for (const [id, a] of Object.entries(parsed)) if (!state.apps[id]) state.apps[id] = { name: a.title };
    state.days[day] = Object.fromEntries(Object.entries(parsed).map(([id, a]) => [id, { d: a.d, r: a.r, u: a.u, c: a.c }]));
    done.push(day);
  }
  const keys = Object.keys(state.days).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_DAYS))) delete state.days[k];
  state.lastTryAt = new Date(now).toISOString();
  delete state.lastError;
  state.lastNotReady = notReady;
  state.updatedAt = state.lastTryAt;
  state.latestDay = Object.keys(state.days).sort().pop() || null;

  const json = JSON.stringify(state);
  if (json.length > 900000) throw new Error("the App Store figures grew too large for one record");
  const write = doc
    ? updateWrite(fs, DOC, { json }, { updateTime: doc.updateTime, now: ["updatedAt"] })
    : setWrite(fs, DOC, { json }, { exists: false, now: ["updatedAt"] });
  await fs.commit([write]);
  return { saved: done, notReady, latestDay: state.latestDay };
}
