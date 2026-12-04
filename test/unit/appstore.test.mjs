/* appstore.js: the helper reads Apple's daily downloads itself (Willy, 4 Dec 2026). */
import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { fakeFs } from "./fakefs.mjs";
import * as a from "../../worker/src/appstore.js";

const NOW = Date.parse("2026-12-04T14:00:00Z");   /* 9 am Toronto, 6 am Pacific: yesterday = Dec 3 */
const { privateKey, publicKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
const ENV = { ASC_KEY_ID: "KEY123", ASC_ISSUER_ID: "issuer-1", ASC_KEY_P8: privateKey.export({ type: "pkcs8", format: "pem" }) };

const HEAD = "Provider\tTitle\tProduct Type Identifier\tUnits\tCountry Code\tApple Identifier\tParent Identifier";
const report = (rows) => zlib.gzipSync([HEAD, ...rows.map((r) => ["APPLE", ...r].join("\t"))].join("\n"));

function apple({ days }) {
  const asked = [];
  const fetchFn = async (url, init) => {
    asked.push(url);
    assert.match(init.headers.Authorization, /^Bearer .+\..+\..+$/);
    if (url.includes("/v1/apps?")) return new Response(JSON.stringify({ data: [{ id: "111", attributes: { name: "Fairpot", bundleId: "f" } }, { id: "222", attributes: { name: "The Marker", bundleId: "m" } }] }), { status: 200 });
    const day = url.match(/reportDate\]=(\d{4}-\d{2}-\d{2})/)[1];
    const d = days[day];
    if (d === "notReady") return new Response("Report is not available yet. Daily reports are available by 5 am PT.", { status: 404 });
    if (!d) return new Response("There were no sales for the date specified.", { status: 404 });
    return new Response(report(d), { status: 200, headers: { "Content-Type": "application/a-gzip" } });
  };
  return { fetchFn, asked };
}

test("Due only when yesterday is missing and the last try is over an hour old", () => {
  assert.equal(a.yesterdayPacific(NOW), "2026-12-03");
  assert.equal(a.due({ days: { "2026-12-03": {} } }, NOW), false);
  assert.equal(a.due({ days: {}, lastTryAt: new Date(NOW - 30 * 60000).toISOString() }, NOW), false);
  assert.equal(a.due({ days: {}, lastTryAt: new Date(NOW - 61 * 60000).toISOString() }, NOW), true);
  assert.equal(a.due({ days: {} }, NOW), true);
});

test("Days asked: yesterday and the 2 before, then missing days, 6 at most", () => {
  const have = {}; for (let i = 3; i < 400; i++) have[new Date(Date.parse("2026-12-03T12:00:00Z") - i * 86400000).toISOString().slice(0, 10)] = {};
  delete have["2026-11-20"];
  assert.deepEqual(a.daysToFetch({ days: have }, NOW), ["2026-12-03", "2026-12-02", "2026-12-01", "2026-11-20"]);
  assert.equal(a.daysToFetch({ days: {} }, NOW).length, 6);
});

test("The Apple sign-in pass is a valid ES256 signature with Willy's key id", async () => {
  const jwt = await a.appleToken(ENV, NOW);
  const [h, b, s] = jwt.split(".");
  assert.deepEqual(JSON.parse(Buffer.from(h, "base64url")), { alg: "ES256", kid: "KEY123", typ: "JWT" });
  assert.equal(JSON.parse(Buffer.from(b, "base64url")).aud, "appstoreconnect-v1");
  assert.ok(crypto.verify("sha256", Buffer.from(`${h}.${b}`), { key: publicKey, dsaEncoding: "ieee-p1363" }, Buffer.from(s, "base64url")));
});

test("A due read saves yesterday's downloads per app and country, keeps old days, and stops till tomorrow", async () => {
  const have = {}; for (let i = 3; i < 365; i++) have[new Date(Date.parse("2026-12-03T12:00:00Z") - i * 86400000).toISOString().slice(0, 10)] = {};
  have["2026-11-01"] = { "111": { d: 4, r: 0, u: 0, c: { CA: 4 } } };
  const fs = fakeFs({ "consoleData/appStore": { json: JSON.stringify({ days: have, apps: { "111": { name: "Fairpot" } }, latestDay: "2026-11-30" }) } });
  const g = apple({ days: {
    "2026-12-03": [["Fairpot", "1F", 2, "CA", "111", ""], ["Fairpot", "1F", 1, "PH", "111", ""], ["The Marker", "1", 1, "US", "222", ""], ["Fairpot", "7F", 3, "CA", "111", ""], ["Tip", "IA1", 9, "CA", "333", "111"]],
    "2026-12-01": "notReady",
  } });
  const r = await a.readAppStore(fs, ENV, { now: NOW, fetchFn: g.fetchFn });
  assert.deepEqual(r.saved, ["2026-12-03", "2026-12-02"]);
  assert.deepEqual(r.notReady, ["2026-12-01"]);
  assert.equal(g.asked.length, 4);   /* app list + 3 days: well inside 50 calls */
  const s = JSON.parse((await fs.get("consoleData/appStore")).data.json);
  assert.deepEqual(s.days["2026-12-03"]["111"], { d: 3, r: 0, u: 3, c: { CA: 2, PH: 1 } });
  assert.deepEqual(s.days["2026-12-03"]["222"], { d: 1, r: 0, u: 0, c: { US: 1 } });
  assert.equal(s.days["2026-12-03"]["333"], undefined);
  assert.deepEqual(s.days["2026-12-02"], {});
  assert.deepEqual(s.days["2026-11-01"]["111"].c, { CA: 4 });
  assert.equal(s.latestDay, "2026-12-03");
  assert.equal(s.apps["222"].name, "The Marker");

  /* Five minutes later: yesterday is saved, so Apple is not asked again */
  const again = await a.readAppStore(fs, ENV, { now: NOW + 5 * 60000, fetchFn: g.fetchFn });
  assert.deepEqual(again, { skipped: "not due" });
  assert.equal(g.asked.length, 4);
});

test("Not ready yet: nothing for yesterday, one try an hour", async () => {
  const fs = fakeFs({ "consoleData/appStore": { json: JSON.stringify({ days: { "2026-12-02": {}, "2026-12-01": {} }, apps: {} }) } });
  const g = apple({ days: { "2026-12-03": "notReady", "2026-12-02": "notReady", "2026-12-01": "notReady" } });
  await a.readAppStore(fs, ENV, { now: NOW, fetchFn: g.fetchFn });
  const n = g.asked.length;
  assert.deepEqual(await a.readAppStore(fs, ENV, { now: NOW + 20 * 60000, fetchFn: g.fetchFn }), { skipped: "not due" });
  assert.equal(g.asked.length, n, "no second try within the hour");
  await a.readAppStore(fs, ENV, { now: NOW + 61 * 60000, fetchFn: g.fetchFn });
  assert.ok(g.asked.length > n, "tries again after an hour");
});

test("Apple refusing: no figures change, and the next try waits an hour, not 5 minutes", async () => {
  const start = { days: { "2026-12-01": { "111": { d: 2, r: 0, u: 0, c: { CA: 2 } } } }, apps: { "111": { name: "Fairpot" } } };
  const fs = fakeFs({ "consoleData/appStore": { json: JSON.stringify(start) } });
  let asked = 0;
  const refuse = async () => { asked++; return new Response("{}", { status: 401 }); };
  await assert.rejects(a.readAppStore(fs, ENV, { now: NOW, fetchFn: refuse }));
  const saved = JSON.parse((await fs.get("consoleData/appStore")).data.json);
  assert.deepEqual(saved.days, start.days, "the figures are as they were");
  assert.deepEqual(saved.apps, start.apps);
  assert.equal(saved.lastTryAt, new Date(NOW).toISOString(), "the try is noted");
  assert.match(saved.lastError, /401/);
  const n = asked;
  assert.deepEqual(await a.readAppStore(fs, ENV, { now: NOW + 5 * 60000, fetchFn: refuse }), { skipped: "not due" }, "5 minutes later: no new try");
  assert.equal(asked, n);
  await assert.rejects(a.readAppStore(fs, ENV, { now: NOW + 61 * 60000, fetchFn: refuse }), "an hour later: tries again");
  assert.ok(asked > n);
});

test("After a refusal, a good answer saves the figures and clears the refusal note", async () => {
  const fs = fakeFs({ "consoleData/appStore": { json: JSON.stringify({ days: {}, apps: {}, lastTryAt: new Date(NOW - 2 * 3600000).toISOString(), lastError: "Apple refused the app list (401)" }) } });
  const g = apple({ days: { "2026-12-03": [["Fairpot", "1", "3", "CA", "111", ""]] } });
  await a.readAppStore(fs, ENV, { now: NOW, fetchFn: g.fetchFn });
  const saved = JSON.parse((await fs.get("consoleData/appStore")).data.json);
  assert.equal(saved.days["2026-12-03"]["111"].d, 3);
  assert.equal(saved.lastError, undefined);
});

test("Without the Apple key the step does nothing", async () => {
  assert.deepEqual(await a.readAppStore(fakeFs({}), {}, { now: NOW }), { skipped: "no Apple key" });
});

test("The App Store note says when Apple was last checked and what it said", async () => {
  const { appStoreNote } = await import("../../worker/src/console.js");
  assert.equal(appStoreNote({ lastTryAt: "2026-12-04T14:45:00Z", latestDay: "2026-12-02", lastNotReady: ["2026-12-03"] }),
    "Apple last checked 9:45 am: Dec 3 not ready yet. Next try within the hour.");
  assert.equal(appStoreNote({ lastTryAt: "2026-12-04T16:45:00Z", latestDay: "2026-12-03", lastNotReady: [] }), "Apple last checked 11:45 am: up to date");
  assert.equal(appStoreNote({ lastTryAt: "2026-12-04T14:45:00Z", lastError: "Apple refused the app list (401)" }),
    "Apple last checked 9:45 am: Apple refused the app list (401). Next try within the hour.");
  assert.equal(appStoreNote({}), null);
});

test("A try where Apple's day is not ready is noted, so the note can say so", async () => {
  const fs = fakeFs({});
  const g = apple({ days: { "2026-12-03": "notReady" } });
  await a.readAppStore(fs, ENV, { now: NOW, fetchFn: g.fetchFn });
  const saved = JSON.parse((await fs.get("consoleData/appStore")).data.json);
  assert.deepEqual(saved.lastNotReady, ["2026-12-03"]);
});
