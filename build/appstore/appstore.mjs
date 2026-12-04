/* App Store downloads for Willy's console app (Willy, 3 Dec 2026).
 *
 * Reads Apple's daily Sales Summary reports (App Store Connect API) and keeps
 * a compact copy in The Scorecard's database at consoleData/appStore, which no
 * app can read (no rule opens it); The Marker's helper reads it for the owner
 * only (worker/src/console.js, /console/appstore).
 *
 * Kept per Apple day: for each app, downloads (first-time), re-downloads and
 * updates, and downloads per country. Apple keeps daily reports for a year;
 * the first run fetches the whole year, later runs only the last few days.
 * Apple's days run on Pacific time; each day's report appears the next morning.
 *
 * Env: ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_P8, VENDOR (Apple vendor number),
 *      GCP_TOKEN (Google access token), PROJECT. --self-test runs offline checks.
 */
import crypto from "node:crypto";
import zlib from "node:zlib";

const DOC = "consoleData/appStore";
const KEEP_DAYS = 400;

/* Apple's product types: what counts as what (Apple's "Product Type Identifiers"). */
export function kind(type) {
  const t = String(type || "").trim().toUpperCase();
  if (/^(1|1F|1T|F1|1E|1EP|1EU)$/.test(t)) return "downloads";
  if (/^(3|3F|3T|F3)$/.test(t)) return "redownloads";
  if (/^(7|7F|7T|F7)$/.test(t)) return "updates";
  return null;   /* in-app purchases and the like: not counted */
}

/* One day's report (tab-separated, first line the column names) -> { appleId: {title, downloads, redownloads, updates, countries} } */
export function parseReport(text) {
  const lines = String(text).split(/\r?\n/).filter((l) => l.trim());
  if (!lines.length) return {};
  const head = lines[0].split("\t").map((h) => h.trim());
  const col = (n) => head.indexOf(n);
  const [cType, cUnits, cCountry, cId, cTitle, cParent] = ["Product Type Identifier", "Units", "Country Code", "Apple Identifier", "Title", "Parent Identifier"].map(col);
  if (cType < 0 || cUnits < 0 || cId < 0) throw new Error("Apple's report has unexpected columns: " + head.join(","));
  const out = {};
  for (const line of lines.slice(1)) {
    const f = line.split("\t");
    const k = kind(f[cType]);
    if (!k) continue;
    if (cParent >= 0 && String(f[cParent] || "").trim()) continue;   /* belongs to another item (in-app) */
    const id = String(f[cId]).trim();
    const units = Number(f[cUnits]);
    if (!id || !Number.isFinite(units)) continue;
    const a = (out[id] = out[id] || { title: String(f[cTitle] || "").trim(), downloads: 0, redownloads: 0, updates: 0, countries: {} });
    a[k] += units;
    if (k === "downloads") {
      const cc = String(f[cCountry] || "??").trim().toUpperCase() || "??";
      a.countries[cc] = (a.countries[cc] || 0) + units;
    }
  }
  return out;
}

const pacificDay = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(ms));
const addDays = (d, n) => new Date(Date.parse(`${d}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/* Which days to fetch: every day Apple still keeps that we don't have yet, plus the last 3 again
   (Apple sometimes completes a day late). Newest first. */
export function daysToFetch(state, now) {
  const yesterday = addDays(pacificDay(now), -1);
  const oldest = addDays(yesterday, -364);
  const have = new Set(Object.keys(state.days || {}));
  const out = [];
  for (let d = yesterday; d >= oldest; d = addDays(d, -1)) {
    if (!have.has(d) || d >= addDays(yesterday, -2)) out.push(d);
  }
  return out;
}

function jwt(e) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const t = Math.floor(Date.now() / 1000);
  const head = b({ alg: "ES256", kid: e.ASC_KEY_ID.trim(), typ: "JWT" });
  const body = b({ iss: e.ASC_ISSUER_ID.trim(), iat: t, exp: t + 1100, aud: "appstoreconnect-v1" });
  const sig = crypto.sign("sha256", Buffer.from(head + "." + body), { key: crypto.createPrivateKey(e.ASC_KEY_P8.trim()), dsaEncoding: "ieee-p1363" }).toString("base64url");
  return `${head}.${body}.${sig}`;
}

async function main() {
  const e = process.env;
  for (const v of ["ASC_KEY_ID", "ASC_ISSUER_ID", "ASC_KEY_P8", "VENDOR", "GCP_TOKEN", "PROJECT"]) {
    if (!e[v]) { console.log(`RESULT: ${v} is not set`); process.exit(1); }
  }
  const fsUrl = `https://firestore.googleapis.com/v1/projects/${e.PROJECT}/databases/(default)/documents/${DOC}`;
  const gHead = { Authorization: `Bearer ${e.GCP_TOKEN}`, "Content-Type": "application/json" };

  /* 1. What we already have */
  let state = { days: {}, apps: {} };
  const cur = await fetch(fsUrl, { headers: gHead });
  if (cur.ok) state = JSON.parse((await cur.json()).fields.json.stringValue);
  else if (cur.status !== 404) { console.log(`RESULT: could not read the saved figures (${cur.status})`); process.exit(1); }
  console.log(`Saved so far: ${Object.keys(state.days).length} days`);

  /* 2. Apple: the app list (names, also for apps without downloads), then each missing day */
  let token = jwt(e), tokenAt = Date.now();
  const apple = async (path, accept) => {
    if (Date.now() - tokenAt > 15 * 60000) { token = jwt(e); tokenAt = Date.now(); }
    for (let attempt = 1; ; attempt++) {
      const r = await fetch("https://api.appstoreconnect.apple.com/v1/" + path, { headers: { Authorization: "Bearer " + token, Accept: accept } });
      if (r.status === 429 && attempt < 4) { await new Promise((s) => setTimeout(s, 20000 * attempt)); continue; }
      return r;
    }
  };
  const appsRes = await apple("apps?limit=200&fields[apps]=name,bundleId", "application/json");
  if (!appsRes.ok) { console.log(`RESULT: Apple refused the app list (${appsRes.status}): ${(await appsRes.text()).slice(0, 300)}`); process.exit(1); }
  for (const a of (await appsRes.json()).data) state.apps[a.id] = { name: a.attributes.name, bundleId: a.attributes.bundleId };
  console.log(`Apps: ${Object.values(state.apps).map((a) => a.name).join(", ")}`);

  const want = daysToFetch(state, Date.now());
  let got = 0, none = 0;
  for (const day of want) {
    const q = `salesReports?filter[frequency]=DAILY&filter[reportType]=SALES&filter[reportSubType]=SUMMARY&filter[version]=1_1&filter[vendorNumber]=${encodeURIComponent(e.VENDOR.trim())}&filter[reportDate]=${day}`;
    const r = await apple(q, "application/a-gzip");
    if (r.status === 404) {
      /* Apple: no sales that day, or the day is not ready yet (only yesterday can be "not ready"). */
      const why = await r.text();
      const said = why.replace(/\s+/g, " ").slice(0, 400);
      if (/not available yet|not yet available/i.test(why)) { console.log(`${day}: not ready yet at Apple. Apple said: ${said}`); continue; }
      console.log(`${day}: no downloads that day. Apple said: ${said}`);
      state.days[day] = {}; none++; continue;
    }
    if (!r.ok) {
      const why = (await r.text()).slice(0, 400);
      if (r.status === 403) console.log("Apple says this key may not read sales reports. It needs the Admin, Finance or Sales role in App Store Connect.");
      console.log(`RESULT: Apple refused the report for ${day} (${r.status}): ${why}`);
      process.exit(1);
    }
    const text = zlib.gunzipSync(Buffer.from(await r.arrayBuffer())).toString("utf8");
    const parsed = parseReport(text);
    for (const [id, a] of Object.entries(parsed)) if (!state.apps[id]) state.apps[id] = { name: a.title };
    state.days[day] = Object.fromEntries(Object.entries(parsed).map(([id, a]) => [id, { d: a.downloads, r: a.redownloads, u: a.updates, c: a.countries }]));
    got++;
  }
  /* keep at most KEEP_DAYS days */
  const keys = Object.keys(state.days).sort();
  for (const k of keys.slice(0, Math.max(0, keys.length - KEEP_DAYS))) delete state.days[k];
  state.updatedAt = new Date().toISOString();
  state.latestDay = Object.keys(state.days).sort().pop() || null;

  /* 3. Save in one write (all or nothing) */
  const body = JSON.stringify({ fields: { json: { stringValue: JSON.stringify(state) }, updatedAt: { timestampValue: state.updatedAt } } });
  if (body.length > 900000) { console.log("RESULT: the figures grew too large to save in one record"); process.exit(1); }
  const w = await fetch(fsUrl + "?updateMask.fieldPaths=json&updateMask.fieldPaths=updatedAt", { method: "PATCH", headers: gHead, body });
  if (!w.ok) { console.log(`RESULT: could not save the figures (${w.status}): ${(await w.text()).slice(0, 300)}`); process.exit(1); }
  const total = Object.values(state.days).reduce((s, d) => s + Object.values(d).reduce((t, a) => t + a.d, 0), 0);
  console.log(`RESULT: success — ${got} days read, ${none} days without downloads; ${Object.keys(state.days).length} days kept (latest ${state.latestDay}); ${total} downloads in all.`);
}

function selfTest() {
  const assert = (c, m) => { if (!c) { console.log("FAIL: " + m); process.exit(1); } };
  const head = "Provider\tProvider Country\tSKU\tDeveloper\tTitle\tVersion\tProduct Type Identifier\tUnits\tDeveloper Proceeds\tBegin Date\tEnd Date\tCustomer Currency\tCountry Code\tCurrency of Proceeds\tApple Identifier\tCustomer Price\tPromo Code\tParent Identifier";
  const row = (title, type, units, cc, id, parent = "") => ["APPLE", "US", "sku", "W", title, "1.0", type, units, "0", "12/02/2026", "12/02/2026", "CAD", cc, "CAD", id, "0", "", parent].join("\t");
  const p = parseReport([head, row("Fairpot", "1F", 3, "CA", "111"), row("Fairpot", "1F", 2, "PH", "111"), row("Fairpot", "7F", 5, "CA", "111"),
    row("Fairpot", "3F", 1, "CA", "111"), row("The Marker", "1", 1, "CA", "222"), row("Tip", "IA1", 4, "CA", "333", "111")].join("\n"));
  assert(p["111"].downloads === 5 && p["111"].updates === 5 && p["111"].redownloads === 1, "Fairpot counts");
  assert(p["111"].countries.CA === 3 && p["111"].countries.PH === 2, "Fairpot countries");
  assert(p["222"].downloads === 1 && !p["333"], "The Marker counted, in-app item not");
  const now = Date.parse("2026-12-03T20:00:00Z");
  const all = daysToFetch({ days: {} }, now);
  assert(all.length === 365 && all[0] === "2026-12-02" && all[364] === "2025-12-03", "first run: the whole year, newest first");
  const have = Object.fromEntries(all.map((d) => [d, {}]));
  assert(JSON.stringify(daysToFetch({ days: have }, now)) === JSON.stringify(["2026-12-02", "2026-12-01", "2026-11-30"]), "later runs: the last 3 days again");
  console.log("PASS: App Store report reading (self-test)");
}

if (process.argv.includes("--self-test")) selfTest(); else await main();
