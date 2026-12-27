/* console.js: figures for Willy's own console app (owner only, read only). */
import test from "node:test";
import assert from "node:assert/strict";
import { fakeFs } from "./fakefs.mjs";
import * as c from "../../worker/src/console.js";

const NOW = Date.parse("2026-12-03T21:30:00Z");   /* 4:30 pm Toronto, 3 Dec */

test("Toronto days: today, yesterday and the 1st start at Toronto midnight", () => {
  const p = c.periods(NOW);
  assert.equal(p.today, "2026-12-03");
  assert.equal(p.yesterday, "2026-12-02");
  assert.equal(p.month, "2026-12-01");
  assert.equal(new Date(p.todayStart).toISOString(), "2026-12-03T05:00:00.000Z");
  assert.equal(new Date(p.monthStart).toISOString(), "2026-12-01T05:00:00.000Z");
  assert.equal(new Date(c.dayStart("2026-07-04")).toISOString(), "2026-07-04T04:00:00.000Z");   /* summer time */
});

test("Only the active app owner gets in; guests and other members are refused", async () => {
  const fs = fakeFs({ "appOwners/willy": { active: true }, "appOwners/old": { active: false } });
  await c.requireOwner(fs, { uid: "willy", anonymous: false });
  await assert.rejects(c.requireOwner(fs, { uid: "old", anonymous: false }), c.NotOwner);
  await assert.rejects(c.requireOwner(fs, { uid: "member", anonymous: false }), c.NotOwner);
  await assert.rejects(c.requireOwner(fs, { uid: "willy", anonymous: true }), c.NotOwner);
});

test("People: Public group count, golfer names first, hidden groups left out, newest first", async () => {
  const fs = fakeFs({
    "associations/PUBLIC": { name: "PUBLIC" },
    "associations/G1": { name: "Golfing Buddies" },
    "associations/OLD": { name: "Deleted group", hidden: true },
    "associations/PUBLIC/members/u1": { uid: "u1", displayName: "ana@example.com", golferId: "A", lastSeenAt: "2026-12-03T14:00:00Z" },
    "associations/G1/members/u1": { uid: "u1", displayName: "ana@example.com", golferId: "A", lastSeenAt: "2026-12-01T14:00:00Z" },
    "associations/PUBLIC/members/u2": { uid: "u2", displayName: "Ben Reyes", lastSeenAt: "2026-11-20T14:00:00Z" },
    "associations/PUBLIC/members/u3": { uid: "u3", displayName: "cora@example.com" },
    "associations/G1/members/u4": { uid: "u4", displayName: "Willy", golferId: "W", lastSeenAt: "2026-12-03T20:00:00Z" },
    "associations/OLD/members/u5": { uid: "u5", displayName: "Gone", lastSeenAt: "2026-12-03T20:30:00Z" },
    "associations/G1/directory/A": { displayName: "Ana Cruz" },
    "associations/G1/directory/W": { displayName: "Willy Rosales" },
  });
  const r = await c.people(fs, { now: NOW });
  assert.equal(r.publicMembers, 3);
  assert.equal(r.people, 4);
  assert.equal(r.seenToday, 2);
  assert.equal(r.notSeen, 1);
  assert.deepEqual(r.lastSeen.map((p) => p.name), ["Willy Rosales", "Ana Cruz", "Ben Reyes", "cora@example.com"]);
  assert.deepEqual(r.lastSeen[1].groups, ["Golfing Buddies", "Public group"]);
  assert.equal(r.lastSeen[1].lastSeen, "2026-12-03T14:00:00.000Z");
  assert.equal(r.lastSeen[3].lastSeen, null);
  assert.ok(!JSON.stringify(r).includes("Gone"));
});

test("Downloads: today, yesterday and all time per app, from the same public counts as the email", async () => {
  const asked = [];
  const fetchFn = async (url, init) => {
    const body = JSON.parse(init.body);
    const app = url.match(/cuberoot_apk_clicks_v1\/([^:]+):/)[1];
    const w = body.structuredAggregationQuery.structuredQuery.where;
    const kind = !w ? "total" : w.compositeFilter ? "yesterday" : "today";
    asked.push(`${app}:${kind}`);
    if (kind === "yesterday") assert.deepEqual(w.compositeFilter.filters.map((f) => f.fieldFilter.value.timestampValue), ["2026-12-02T05:00:00.000Z", "2026-12-03T05:00:00.000Z"]);
    if (kind === "today") assert.equal(w.fieldFilter.value.timestampValue, "2026-12-03T05:00:00.000Z");
    const n = { today: 1, yesterday: 2, total: 40 }[kind];
    return new Response(JSON.stringify([{ result: { aggregateFields: { clicks: { integerValue: String(n) } } } }]), { status: 200 });
  };
  const r = await c.downloads({ now: NOW, fetchFn });
  assert.equal(asked.length, c.APPS.length * 3);
  assert.equal(r.apps.length, 11);
  assert.deepEqual(r.apps[0], { app: "FIDUNIO", today: 1, yesterday: 2, total: 40 });
  assert.deepEqual(r.totals, { today: 11, yesterday: 22, total: 440 });
});

test("Downloads: a bad answer is an error, never a made-up number", async () => {
  const fetchFn = async () => new Response("[]", { status: 200 });
  await assert.rejects(c.downloads({ now: NOW, fetchFn }));
});

/* A stand-in for Google's usage counters. */
function google({ deny = false } = {}) {
  const calls = [], heads = [];
  const fetchFn = async (url, init = {}) => {
    calls.push(url); heads.push(init.headers || {});
    if (deny) return new Response("{}", { status: 403 });
    if (url.startsWith("https://cloudresourcemanager")) {
      return new Response(JSON.stringify({ projects: [
        { projectId: "scorecard-f41b8", name: "The Scorecard", lifecycleState: "ACTIVE" },
        { projectId: "fidunio-fef13", name: "FIDUNIO", lifecycleState: "ACTIVE" },
        { projectId: "gone-1", name: "Old", lifecycleState: "DELETE_REQUESTED" }] }), { status: 200 });
    }
    const u = new URL(url);
    const f = u.searchParams.get("filter");
    const daily = u.searchParams.get("aggregation.alignmentPeriod") === "86400s";
    const ends = daily ? ["2026-12-02T05:00:00Z", "2026-12-03T05:00:00Z"] : ["2026-12-03T21:30:00Z"];   /* Dec 1, Dec 2 / today */
    const pts = (v) => ends.map((e) => ({ interval: { endTime: e }, value: v }));
    let ts = [];
    if (f.includes("billable_instance_time")) ts = [{ resource: { labels: { service_name: "helpalertsweepv1" } }, points: pts({ doubleValue: 3600 }) }];
    else if (f.includes("request_count")) ts = [{ resource: { labels: { service_name: "helpalertsweepv1" } }, points: pts({ int64Value: "1440" }) }];
    else if (f.includes("execution_count")) ts = [{ resource: { labels: { function_name: "oldFn" } }, points: pts({ int64Value: "10" }) },
      { resource: { labels: { function_name: "helpAlertSweepV1" } }, points: pts({ int64Value: "1440" }) }];
    else if (f.includes("execution_times")) ts = [{ resource: { labels: { function_name: "oldFn" } }, points: pts({ distributionValue: { count: "10", mean: 36e10 } }) }];
    else if (f.includes("read_count")) ts = [{ resource: { labels: { project_id: "p" } }, points: pts({ int64Value: "45000" }) }];
    else if (f.includes("write_count")) ts = [{ resource: { labels: { project_id: "p" } }, points: pts({ int64Value: "100" }) }];
    else if (f.includes("delete_count")) ts = [];
    return new Response(JSON.stringify({ timeSeries: ts }), { status: 200 });
  };
  return { fetchFn, calls, heads };
}

test("Projects: only active ones, sorted by name", async () => {
  const g = google();
  assert.deepEqual(await c.projects("tok", { fetchFn: g.fetchFn }), [{ id: "fidunio-fef13", name: "FIDUNIO" }, { id: "scorecard-f41b8", name: "The Scorecard" }]);
});

test("Cloud: today so far, yesterday, the month and each day, counted as the email counts", async () => {
  const g = google();
  const r = await c.cloud("tok", "fidunio-fef13", { now: NOW, fetchFn: g.fetchFn });
  assert.equal(g.calls.length, 14);   /* 7 counters x 2 windows: well under Cloudflare's 50 */
  assert.ok(g.calls.every((u) => u.startsWith("https://monitoring.googleapis.com/v3/projects/fidunio-fef13/timeSeries?")));
  assert.ok(g.heads.every((h) => h["x-goog-user-project"] === "fidunio-fef13"), "asked on FIDUNIO's account, which has billing");
  /* helpalertsweepv1: 1 paid hour a day; oldFn (1st generation): 10 runs x 360 s = 1 hour a day.
     helpAlertSweepV1 is the same function under the old counter: counted once. */
  assert.deepEqual(r.today.functions, [{ name: "helpalertsweepv1", runs: 1440, hours: 1 }, { name: "oldFn", runs: 10, hours: 1 }]);
  assert.equal(r.today.hours, 2);
  assert.equal(r.yesterday.day, "2026-12-02");
  assert.equal(r.yesterday.hours, 2);
  assert.deepEqual(r.yesterday.db, { reads: 45000, writes: 100, deletes: 0 });
  assert.equal(r.month.hours, 6);   /* Dec 1, Dec 2 and today */
  assert.deepEqual(r.perDay, [{ day: "2026-12-01", hours: 2 }, { day: "2026-12-02", hours: 2 }, { day: "2026-12-03", hours: 2, soFar: true }]);
  assert.equal(r.warnings.length, 4);   /* over 1 paid hour, and reads over 80% of free, today and yesterday */
  assert.match(r.warnings[0], /2\.00 paid hours today so far \(most: helpalertsweepv1\)/);
});

test("Cloud: a period Google sends from before our start is left out (Nov 30 in December, yesterday in today)", async () => {
  const g = google();
  const extra = async (url, init) => {
    const res = await g.fetchFn(url, init);
    if (!url.startsWith("https://monitoring")) return res;
    const d = await res.json();
    const daily = new URL(url).searchParams.get("aggregation.alignmentPeriod") === "86400s";
    /* the bucket ending exactly at our start: Nov 30 for the month, yesterday's slice for today */
    const before = daily ? "2026-12-01T05:00:00Z" : "2026-12-03T05:00:00Z";
    for (const s of d.timeSeries || []) s.points = [...s.points, { interval: { endTime: before }, value: s.points[0].value }];
    return new Response(JSON.stringify(d), { status: 200 });
  };
  const r = await c.cloud("tok", "fidunio-fef13", { now: NOW, fetchFn: extra });
  assert.equal(r.today.hours, 2);
  assert.equal(r.month.hours, 6);
  assert.deepEqual(r.perDay.map((d) => d.day), ["2026-12-01", "2026-12-02", "2026-12-03"]);
});

test("Cloud on the 1st of the month: only today, no empty month query", async () => {
  const g = google();
  const r = await c.cloud("tok", "fidunio-fef13", { now: Date.parse("2026-12-01T15:00:00Z"), fetchFn: g.fetchFn });
  assert.equal(g.calls.length, 7);
  assert.deepEqual(r.perDay.map((d) => d.day), ["2026-12-01"]);
});

test("Cloud: no usage access (setup script not run) is reported, not hidden", async () => {
  const g = google({ deny: true });
  await assert.rejects(c.cloud("tok", "fidunio-fef13", { now: NOW, fetchFn: g.fetchFn }), (e) => e.status === 403);
});

test("App Store: nothing saved yet says so plainly", async () => {
  assert.deepEqual(await c.appStore(fakeFs({})), { ready: false });
});

test("App Store: per app the last 30 days, 7/30/365-day totals and countries; apps without downloads still listed", async () => {
  const state = {
    latestDay: "2026-12-02", updatedAt: "2026-12-03T13:30:00Z",
    apps: { "111": { name: "Fairpot" }, "222": { name: "The Marker" }, "333": { name: "SpendRecorder" } },
    days: {
      "2026-12-02": { "111": { d: 3, r: 0, u: 5, c: { CA: 2, PH: 1 } }, "222": { d: 1, r: 0, u: 0, c: { CA: 1 } } },
      "2026-11-30": { "111": { d: 2, r: 1, u: 0, c: { US: 2 } } },
      "2026-10-01": { "111": { d: 10, r: 0, u: 0, c: { PH: 10 } } },
      "2026-12-01": {},
    },
  };
  const r = await c.appStore(fakeFs({ "consoleData/appStore": { json: JSON.stringify(state) } }));
  assert.equal(r.ready, true);
  assert.equal(r.daily.length, 30);
  assert.deepEqual(r.daily[29], { day: "2026-12-02", downloads: 4 });
  assert.deepEqual(r.daily[27], { day: "2026-11-30", downloads: 2 });
  assert.deepEqual(r.totals, { latest: 4, days7: 6, days30: 6, year: 16 });
  const f = r.apps.find((a) => a.name === "Fairpot");
  assert.deepEqual([f.latest, f.days7, f.days30, f.year, f.updates30], [3, 5, 5, 15, 5]);
  assert.deepEqual(f.countries30, [{ code: "CA", downloads: 2 }, { code: "US", downloads: 2 }, { code: "PH", downloads: 1 }]);
  assert.deepEqual(f.countriesYear[0], { code: "PH", downloads: 11 });
  assert.deepEqual(r.apps.map((a) => a.name), ["Fairpot", "The Marker", "SpendRecorder"]);
  assert.equal(r.apps[2].year, 0);
});

/* ---------- Cloudflare statistics (4 Dec 2026) ---------- */
const CF_ENV = { CF_STATS_TOKEN: "cf-secret-token-123", CF_ACCOUNT: "acc1" };
function cfApi({ fail = false, relayFail = false } = {}) {
  const asked = [];
  const fetchFn = async (url, init) => {
    asked.push(JSON.parse(init.body));
    if (fail) return new Response(JSON.stringify({ errors: [{ message: "denied" }] }), { status: 403 });
    /* Like the real Cloudflare (6 Dec 2026): each part is answered only when asked, and the
       AI part comes back empty, with no error, when asked for 2000 rows. */
    const q = JSON.parse(init.body).query, wantW = /workersInvocationsAdaptive/.test(q), wantAI = /aiInferenceAdaptiveGroups/.test(q);
    const acc = {};
    if (wantW) acc.w = [
        { dimensions: { scriptName: "marker", date: "2026-12-04" }, sum: { requests: 1940, errors: 1 }, quantiles: { cpuTimeP50: 4675 } },
        { dimensions: { scriptName: "wire-doorway", date: "2026-12-04" }, sum: { requests: 300, errors: 0 }, quantiles: { cpuTimeP50: 1112 } },
        { dimensions: { scriptName: "marker", date: "2026-12-03" }, sum: { requests: 2200, errors: 0 }, quantiles: { cpuTimeP50: 5000 } },
      ];
    if (/callsTurnUsageAdaptiveGroups/.test(q)) { if (relayFail) return new Response(JSON.stringify({ errors: [{ message: "no access" }] }), { status: 200 });
      acc.r = [{ dimensions: { date: "2026-12-04" }, sum: { egressBytes: 3e8, ingressBytes: 1e8 } }, { dimensions: { date: "2026-11-20" }, sum: { egressBytes: 5e8, ingressBytes: 1e8 } },
        { dimensions: { date: "2026-12-04" }, sum: { egressBytes: 1e8, ingressBytes: 0 } }]; }
    if (wantAI) acc.ai = /aiInferenceAdaptiveGroups\(limit:2000/.test(q) ? [] : [{ count: 3, sum: { totalNeurons: 1761.4 }, dimensions: { date: "2026-12-04" } }, { count: 8, sum: { totalNeurons: 4699.1 }, dimensions: { date: "2026-12-01" } }];
    return new Response(JSON.stringify({ data: { viewer: { accounts: [acc] } } }), { status: 200 });
  };
  return { fetchFn, asked };
}

test("Cloudflare: today per helper, the month day by day, Cloudflare's own (UTC) day", async () => {
  const g = cfApi();
  const r = await c.cloudflare(CF_ENV, { now: Date.parse("2026-12-04T13:00:00Z"), fetchFn: g.fetchFn });
  assert.equal(g.asked[0].variables.d, "2026-12-01");
  assert.equal(g.asked[0].variables.a, "acc1");
  assert.equal(g.asked.length, 3, "requests, AI use and the call relay are asked as separate questions");
  assert.deepEqual(r.today, { requests: 2240, errors: 1, neurons: 1761, scans: 3 });
  assert.deepEqual(r.helpers, [{ name: "The Marker", requests: 1940, errors: 1, cpuMs: 4.7 }, { name: "Wire", requests: 300, errors: 0, cpuMs: 1.1 }]);
  assert.deepEqual(r.days.map((d) => d.day), ["2026-12-04", "2026-12-03", "2026-12-01"]);
  assert.deepEqual(r.month, { requests: 4440, errors: 1, neurons: 6460, scans: 11 });
  assert.equal(r.resetsAt, "2026-12-05T00:00:00.000Z");
  assert.deepEqual(r.limits, { requests: 100000, neurons: 10000 });
});

test("Cloudflare: FIDUNIO call relay, Cloudflare's real figures for 31 days and this month, against 1,000 GB free and the 900 GB stop", async () => {
  const g = cfApi();
  const r = await c.cloudflare(CF_ENV, { now: Date.parse("2026-12-04T13:00:00Z"), fetchFn: g.fetchFn });
  assert.equal(g.asked[2].variables.d, "2026-11-04", "31 days: Nov 4 to Dec 4");
  assert.deepEqual(r.relay.days, [{ day: "2026-12-04", sent: 4e8, received: 1e8, bytes: 5e8 }, { day: "2026-11-20", sent: 5e8, received: 1e8, bytes: 6e8 }]);
  assert.equal(r.relay.bytes31, 11e8);
  assert.equal(r.relay.bytesMonth, 5e8, "this month: December only");
  assert.equal(r.relay.bytesToday, 5e8);
  assert.equal(r.relay.freeBytes, 1e12);
  assert.equal(r.relay.stopBytes, 900e9);
});

test("Cloudflare: if only the relay figures fail, the rest still shows and the card says so", async () => {
  const r = await c.cloudflare(CF_ENV, { now: Date.parse("2026-12-04T13:00:00Z"), fetchFn: cfApi({ relayFail: true }).fetchFn });
  assert.deepEqual(r.today, { requests: 2240, errors: 1, neurons: 1761, scans: 3 });
  assert.match(r.relay.problem, /call relay/);
});

test("Cloudflare: no key, or a refusal, is a plain error; the key never appears in any answer", async () => {
  await assert.rejects(c.cloudflare({}), (e) => e.code === "NO_CF_ACCESS");
  await assert.rejects(c.cloudflare(CF_ENV, { fetchFn: cfApi({ fail: true }).fetchFn }), (e) => e.code === "CF_REFUSED" && !String(e.message).includes("cf-secret"));
  const r = await c.cloudflare(CF_ENV, { now: Date.parse("2026-12-04T13:00:00Z"), fetchFn: cfApi().fetchFn });
  assert.ok(!JSON.stringify(r).includes("cf-secret-token-123"));
});

test("No key is ever written to the helper's log or put in an answer", async () => {
  const { readdirSync, readFileSync } = await import("node:fs");
  const dir = new URL("../../worker/src/", import.meta.url);
  const secrets = ["SA_KEY", "GOLF_KEY", "ASC_KEY_P8", "ASC_KEY_ID", "ASC_ISSUER_ID", "CF_STATS_TOKEN"];
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".js"))) {
    for (const [i, line] of readFileSync(new URL(f, dir), "utf8").split("\n").entries()) {
      if (/console\.(log|error|warn)|reply\(/.test(line)) {
        for (const k of secrets) assert.ok(!line.includes(`env.${k}`), `${f}:${i + 1} must not log or answer with ${k}`);
      }
    }
  }
});

test("App launcher: seven apps with icons and addresses; one app or the whole row can be switched off", async () => {
  const c = await import("../../worker/src/console.js");
  const r = c.launcher();
  assert.equal(r.show, true);
  assert.deepEqual(r.apps.map((a) => a.name), ["Scorecard", "Marker", "FIDUNIO", "ATE", "Wire", "Split It", "Ledger"]);
  for (const a of r.apps) { assert.match(a.icon, /^https:\/\/www\.cuberoot-systems\.com\/console\/launcher\/.+\.png$/); assert.ok(a.app || /^https:/.test(a.open)); assert.equal(a.on, undefined); }
  assert.equal(r.apps[0].open, "https://www.cuberoot-systems.com/scorecard/join/", "an address devices already know; no invitation in it");
  assert.equal(r.apps[2].open, "https://www.cuberoot-systems.com/fidunio/join/");
  assert.equal(r.apps[1].app, "io.github.willyros01.marker");
  assert.equal(r.apps[3].app, "io.github.willyros01.clearpage");
  assert.equal(r.apps[0].app, "io.github.willyros01.scorecard");
  assert.equal(r.apps[2].app, "io.github.willyros01.fidunio");
  assert.equal(r.apps[4].app, undefined);
  const one = c.launcher({ show: true, apps: [{ name: "A", icon: "i", open: "o", on: false }, { name: "B", icon: "i", open: "o" }] });
  assert.deepEqual(one.apps.map((a) => a.name), ["B"]);
  assert.deepEqual(c.launcher({ show: false, apps: [{ name: "B", icon: "i", open: "o" }] }), { show: false, apps: [] });
});
