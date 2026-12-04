/* cronjobs.js: Willy's cron-job.org jobs for the console app (4 Dec 2026). */
import test from "node:test";
import assert from "node:assert/strict";
import { fakeFs } from "./fakefs.mjs";
import * as c from "../../worker/src/cronjobs.js";

const NOW = Date.parse("2026-12-04T16:00:00Z");   /* 11:00 am Toronto */
const ENV = { CRONJOB_API_KEY: "secret-cron-key-123" };
const JOBS = { someFailed: false, jobs: [
  { jobId: 1, enabled: true, title: "Scorecard backup", url: "https://api.github.com/repos/x/y/dispatches", lastStatus: 1, lastDuration: 412, lastExecution: NOW / 1000 - 600, nextExecution: NOW / 1000 + 3000 },
  { jobId: 2, enabled: true, title: "App Store", url: "https://api.github.com/x", lastStatus: 4, lastDuration: 1250, lastExecution: NOW / 1000 - 60, nextExecution: null },
  { jobId: 3, enabled: false, title: "Old job", url: "https://x", lastStatus: 0, lastDuration: 0, lastExecution: 0, nextExecution: null } ] };

function server(answer = () => new Response(JSON.stringify(JOBS), { status: 200 })) {
  const calls = [];
  return { calls, fetchFn: async (url, init) => { calls.push({ url, init }); return answer(); } };
}

test("Each job: passed or failed in plain words, last run, seconds; failures first; no addresses", async () => {
  const s = server();
  const r = await c.cronJobs(fakeFs({}), ENV, { now: NOW, fetchFn: s.fetchFn });
  assert.equal(s.calls[0].url, "https://api.cron-job.org/jobs");
  assert.equal(s.calls[0].init.headers.Authorization, "Bearer secret-cron-key-123");
  assert.equal(r.total, 3); assert.equal(r.on, 2); assert.equal(r.failing, 1);
  assert.equal(r.jobs[0].title, "App Store");
  assert.equal(r.jobs[0].result, "Failed: refused by the site"); assert.equal(r.jobs[0].ok, false);
  assert.equal(r.jobs[0].seconds, 1.3);
  const backup = r.jobs.find((j) => j.title === "Scorecard backup");
  assert.equal(backup.ok, true); assert.equal(backup.result, "Passed"); assert.equal(backup.seconds, 0.4);
  assert.equal(backup.lastRun, new Date(NOW - 600000).toISOString());
  const old = r.jobs.find((j) => j.title === "Old job");
  assert.equal(old.on, false); assert.equal(old.ok, null); assert.equal(old.lastRun, null);
  assert.equal(r.note, "Read from cron-job.org at 11:00 am");
  assert.ok(!JSON.stringify(r).includes("github.com"), "no job addresses in the reply");
  assert.ok(!JSON.stringify(r).includes("secret-cron-key"), "the key never reaches the reply");
});

test("Read at most once every 20 minutes: the saved copy is used in between", async () => {
  const fs = fakeFs({}); const s = server();
  await c.cronJobs(fs, ENV, { now: NOW, fetchFn: s.fetchFn });
  await c.cronJobs(fs, ENV, { now: NOW + 19 * 60000, fetchFn: s.fetchFn });
  assert.equal(s.calls.length, 1);
  await c.cronJobs(fs, ENV, { now: NOW + 21 * 60000, fetchFn: s.fetchFn });
  assert.equal(s.calls.length, 2);
  assert.ok(!JSON.stringify([...fs.docs.values()]).includes("secret-cron-key"), "the key is never saved");
});

test("Never more than 80 reads in a Toronto day (cron-job.org allows 100)", async () => {
  const fs = fakeFs({ [c.DOC]: { json: JSON.stringify({ readAt: new Date(NOW - 3600000).toISOString(), day: "2026-12-04", reads: 80, jobs: [] }) } });
  const s = server();
  const r = await c.cronJobs(fs, ENV, { now: NOW, fetchFn: s.fetchFn });
  assert.equal(s.calls.length, 0);
  assert.match(r.note, /today's reads used up/);
  const next = await c.cronJobs(fs, ENV, { now: Date.parse("2026-12-05T05:30:00Z"), fetchFn: s.fetchFn });   /* 12:30 am next day */
  assert.equal(s.calls.length, 1); assert.equal(next.note, "Read from cron-job.org at 12:30 am");
});

test("cron-job.org down: the last list is shown with a plain note; no list at all: a plain error", async () => {
  const fs = fakeFs({ [c.DOC]: { json: JSON.stringify({ readAt: new Date(NOW - 3600000).toISOString(), day: "2026-12-04", reads: 3, jobs: [] }) } });
  const down = server(() => new Response("busy", { status: 503 }));
  const r = await c.cronJobs(fs, ENV, { now: NOW, fetchFn: down.fetchFn });
  assert.equal(r.note, "cron-job.org answered 503 at 11:00 am; showing the list from 10:00 am");
  await assert.rejects(c.cronJobs(fakeFs({}), ENV, { now: NOW, fetchFn: down.fetchFn }), (e) => e.code === "CRON_DOWN");
  const refused = server(() => new Response("no", { status: 401 }));
  await assert.rejects(c.cronJobs(fakeFs({}), ENV, { now: NOW, fetchFn: refused.fetchFn }), (e) => e.code === "CRON_REFUSED");
  await assert.rejects(c.cronJobs(fakeFs({}), {}, { now: NOW }), (e) => e.code === "NO_CRON_KEY");
});
