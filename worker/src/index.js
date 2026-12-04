/* The Marker worker (Cloudflare). See docs in the design document.
 *
 *   GET  /health             -> { ok, version }
 *   GET  /udid ...           -> device ID page for Willy's Ad Hoc console app (udid.js), nothing stored
 *   POST /console/...        -> figures for Willy's console app (console.js): app owner only, read only
 *   GET  /search?q=...       -> { courses: [...] }       any sign-in, counted
 *   GET  /course?id=...      -> { course: {...} }        any sign-in, counted, saved to the library
 *   GET  /withdrawn          -> { courses: [...] }       withdrawn courses: names, tee figures, ids;
 *                               also notes a round setup (usage.js: guests 1 a day, signed in 2, 3+ hours apart)
 *   GET  /usage-stats?from=&to= -> counts of round setups and posted cards  no sign-in, no names
 *   GET  /scan-status        -> { left, why }            about how many pictures can still be read today
 *   POST /scan  {image}      -> { scan: {course, tees} } any sign-in, counted: reads a scorecard photo
 *   POST /verify {scanIds, replaceId?, name?} -> { course }  signed-in only: a verified card replaces the course
 *   POST /wake  {cardId}     -> { status, reason?, rounds? }   the card's own scorer only
 *   POST /correctable        -> { cards: [...] }  posted cards this caller may correct
 *   POST /correction-card {cardId} -> { card, handicaps, ... }  one card, to correct
 *   POST /correct {cardId, scores} -> { status, changed }  saves a correction in one commit
 *   POST /delete-rounds {cardId} -> { status, deleted }  deletes a card's rounds from The Scorecard in one commit
 *   POST /discard-editable {cardId} -> { status }  deletes a card with deleted rounds from the lists for good
 *   POST /my-cards           -> { correctable, editable }  for the Your cards screen
 *   POST /hide-editable {cardId, hidden} -> { status }  hides (or shows again) a card with deleted rounds
 *   POST /caddie/start {card}        -> { liveId, code, expiresAt }   members: a code for a caddie
 *   POST /caddie/status {liveId}     -> { status, joined, scores, lastAt }   the card's member
 *   POST /caddie/stop {liveId}       -> { status }   the member takes the card back
 *   POST /caddie/join {code}         -> { liveId, setup, scores }   any sign-in (a caddie needs no account)
 *   POST /caddie/scores {liveId, scores, done} -> { status }   the caddie who joined
 *   POST /follow/start {card | liveId}  -> { liveId, code }   members: a follow code for their card
 *   POST /follow/scores {liveId, scores, done} -> { status }  the member's own scores, for followers
 *   POST /follow/view {code}         -> { setup, scores, lastAt, status }   any sign-in, read-only
 *   every 5 minutes          -> posts a card still waiting (one per run)
 *                               and notes golfers of deleted accounts (cleanup.js)
 *   GET  /cleanup-status     -> { ok, lastRun, hoursAgo, ... }  no sign-in; 503 when the
 *                               daily clean-up has not run for 48 hours (cron-job.org watchdog)
 *   once a day (07:00 UTC)   -> deletes golfers unused for 7 days, and live cards
 *                               (follow / caddie) 30 days after they stopped working (cleanup.js)
 *
 * Secrets: SA_KEY (marker-worker service-account key, JSON), GOLF_KEY.
 * Binding: AI (Cloudflare Workers AI, free allowance) for /scan.
 * Vars:    PROJECT, ORIGINS (comma-separated), VERSION.
 */
import { client } from "./firestore.js";
import { accessToken, USAGE_SCOPE } from "./google.js";
import { verifyIdToken } from "./verify.js";
import { sendLink, LinkRefused } from "./sendlink.js";
import { processSubmission, sweep } from "./post.js";
import * as search from "./search.js";
import * as fix from "./correct.js";
import { Refusal } from "./post.js";
import { cleanGolfers, cleanLiveCards, cleanupStatus, noteDeletedAccounts } from "./cleanup.js";
import { finishDeletions, purgeBackups, authAdmin, STATE as DELETION_STATE } from "./deletions.js";
import * as caddie from "./caddie.js";
import * as follow from "./follow.js";
import * as game from "./game.js";
import * as usage from "./usage.js";
import { udidRoute } from "./udid.js";
import * as consoleFigures from "./console.js";
import { readAppStore } from "./appstore.js";
import { cronJobs } from "./cronjobs.js";

/* Must match the daily line in wrangler.toml. 07:00 UTC = 3 am Toronto (summer), 2 am (winter). */
const DAILY = "0 7 * * *";

const fsFor = (env) => client({ project: env.PROJECT, token: () => accessToken(env.SA_KEY) });
const authFor = (env) => authAdmin({ project: env.PROJECT, token: () => accessToken(env.SA_KEY) });

function cors(req, env) {
  const origin = req.headers.get("Origin") || "";
  const allowed = String(env.ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
  return allowed.includes(origin) ? {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Authorization, Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  } : { Vary: "Origin" };
}

const reply = (body, status, headers) => new Response(JSON.stringify(body), {
  status, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...headers },
});

async function caller(req, env) {
  const h = req.headers.get("Authorization") || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : "";
  return verifyIdToken(token, env.PROJECT);
}

export default {
  async fetch(req, env, ctx) {
    const h = cors(req, env);
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: h });
    const url = new URL(req.url);
    try {
      if (url.pathname === "/health") return reply({ ok: true, version: env.VERSION || "" }, 200, h);
      /* 16 Nov 2026: without this, /robots.txt fell through to the sign-in check and answered 401,
         which readers take as "keep out of everything", so the daily Scorecard check could not
         read /cleanup-status. Only the two public, no-names pages are open; the rest stays closed. */
      if (url.pathname === "/robots.txt") {
        return new Response("User-agent: *\nAllow: /cleanup-status\nAllow: /health\nAllow: /usage-stats\nDisallow: /\n",
          { status: 200, headers: { "Content-Type": "text/plain; charset=utf-8", ...h } });
      }
      /* Device ID page for Willy's Ad Hoc console app (udid.js, 3 Dec 2026): no sign-in, nothing stored. */
      if (url.pathname === "/udid" || url.pathname.startsWith("/udid/")) return await udidRoute(req, url);
      if (url.pathname === "/cleanup-status" && req.method === "GET") {
        const st = await cleanupStatus(fsFor(env));
        /* The 5-minute deletion job too (13 Nov 2026): stale after 2 hours. */
        const dj = await fsFor(env).get(DELETION_STATE);
        const last = dj && Date.parse(dj.data.lastRun);
        const minutesAgo = last ? Math.round((Date.now() - last) / 60000) : null;
        const deletionsOk = minutesAgo !== null && minutesAgo < 120;
        st.deletions = { ok: deletionsOk, lastRun: dj ? dj.data.lastRun : null, minutesAgo,
          failedLastRun: dj ? Number(dj.data.failed) || 0 : 0, waiting: dj ? Number(dj.data.waiting) || 0 : 0 };
        if (!deletionsOk) { st.ok = false; st.why = [st.why, minutesAgo === null ? "the deletion job has not run yet" : `the deletion job last ran ${minutesAgo} minutes ago`].filter(Boolean).join("; "); }
        /* 16 Nov 2026: ?view=1 always answers 200 (still showing "ok": false inside), so the daily
           Scorecard check can read the details. The plain address keeps the 503 the watchdog needs. */
        const view = url.searchParams.get("view") === "1";
        return reply(st, st.ok || view ? 200 : 503, h);   /* 503 makes the watchdog send its email */
      }

      /* How much The Marker is used (usage.js, Willy 1 Dec 2026): counts only, no names.
         Read by Cuberoot's daily report job. ?from=&to= in milliseconds; default the last 24 hours. */
      if (url.pathname === "/usage-stats" && req.method === "GET") {
        const to = Number(url.searchParams.get("to")) || Date.now();
        const from = Number(url.searchParams.get("from")) || to - 86_400_000;
        if (!(from > 0 && to > from && to - from <= 40 * 86_400_000)) return reply({ error: "BAD_PERIOD" }, 400, h);
        return reply(await usage.stats(fsFor(env), { from, to }), 200, h);
      }

      /* The Scorecard's sign-in emails (sendlink.js): nobody is signed in yet. */
      if (url.pathname === "/send-link" && req.method === "POST") {
        const body = await req.json().catch(() => ({}));
        try {
          return reply(await sendLink(fsFor(env), body, {
            token: () => accessToken(env.SA_KEY), project: env.PROJECT,
            open: async (addr) => (await import("cloudflare:sockets")).connect(addr, { secureTransport: "on", allowHalfOpen: false }),
          }), 200, h);
        } catch (e) {
          if (e instanceof LinkRefused) return reply({ error: "REFUSED", reason: e.message }, 200, h);
          /* Our own messages only (Gmail's or Firebase's answer code), never the password: the app
             falls back to Firebase's email, and the reason shows in the test run. */
          console.log("send-link", e && e.message);
          return reply({ error: "TRY_LATER", why: String((e && e.message) || "").slice(0, 400) }, 503, h);
        }
      }

      let who;
      try { who = await caller(req, env); }
      catch { return reply({ error: "SIGN_IN" }, 401, h); }
      const fs = fsFor(env);

      /* Willy's own console app (console.js, 3 Dec 2026): the app owner only, read only. */
      if (url.pathname.startsWith("/console/") && req.method === "POST") {
        try { await consoleFigures.requireOwner(fs, who); }
        catch (e) { if (e instanceof consoleFigures.NotOwner) return reply({ error: "OWNER_ONLY" }, 403, h); throw e; }
        const body = await req.json().catch(() => ({}));
        if (url.pathname === "/console/people") return reply(await consoleFigures.people(fs), 200, h);
        if (url.pathname === "/console/downloads") return reply(await consoleFigures.downloads(), 200, h);
        if (url.pathname === "/console/marker") return reply(await consoleFigures.marker(fs), 200, h);
        if (url.pathname === "/console/appstore") return reply(await consoleFigures.appStore(fs), 200, h);
        if (url.pathname === "/console/cloudflare") {
          try { return reply(await consoleFigures.cloudflare(env), 200, h); }
          catch (e) { if (e && e.code) return reply({ error: e.code === "NO_CF_ACCESS" ? "Cloudflare statistics are not set up yet" : "Cloudflare did not answer; pull down to try again" }, 200, h); throw e; }
        }
        if (url.pathname === "/console/launcher") return reply(consoleFigures.launcher(), 200, h);
        if (url.pathname === "/console/cronjobs") {
          try { return reply(await cronJobs(fs, env), 200, h); }
          catch (e) {
            if (e && e.code) return reply({ error: e.code === "NO_CRON_KEY" ? "cron-job.org is not set up yet"
              : e.code === "CRON_REFUSED" ? "cron-job.org refused the key" : "cron-job.org did not answer; pull down to try again" }, 200, h);
            throw e;
          }
        }
        if (url.pathname === "/console/projects" || url.pathname === "/console/cloud") {
          let token;
          try { token = await accessToken(env.SA_KEY, undefined, USAGE_SCOPE); }
          catch { return reply({ error: "NO_USAGE_ACCESS" }, 200, h); }
          try {
            if (url.pathname === "/console/projects") return reply({ projects: await consoleFigures.projects(token) }, 200, h);
            const project = String(body.project || "");
            if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(project)) return reply({ error: "BAD_PROJECT" }, 400, h);
            return reply(await consoleFigures.cloud(token, project), 200, h);
          } catch (e) {
            /* Google refused (403 and the like): its own words go to the app, which shows them
               on the project's line, so the reason is plain to see (3 Dec 2026). */
            if (e && e.status >= 400 && e.status < 500) return reply({ error: `Google answered ${e.status}: ${e.why || "no reason given"}` }, 200, h);
            throw e;
          }
        }
        return reply({ error: "NOT_FOUND" }, 404, h);
      }

      if (url.pathname === "/search" && req.method === "GET") {
        try { return reply({ courses: await search.search(fs, who, url.searchParams.get("q"), await search.golfKey(fs, env)) }, 200, h); }
        catch (e) { return reply({ error: e instanceof search.LimitReached ? "LIMIT" : e.message }, 200, h); }
      }
      if (url.pathname === "/course" && req.method === "GET") {
        try {
          const picked = await search.course(fs, who, url.searchParams.get("id"), await search.golfKey(fs, env));
          /* The course picked from a search, added to today's setup (usage.js), after the answer. */
          const noted = usage.recordCourse(fs, who, picked && picked.name);
          if (ctx && ctx.waitUntil) ctx.waitUntil(noted); else await noted;
          return reply({ course: picked }, 200, h);
        }
        catch (e) { return reply({ error: e instanceof search.LimitReached ? "LIMIT" : e.message }, 200, h); }
      }
      if (url.pathname === "/withdrawn" && req.method === "GET") {
        /* Asked each time someone opens "Choose a course": one round setup noted (usage.js),
           after the answer, so the app never waits for it. */
        const noted = usage.recordSetup(fs, who);
        if (ctx && ctx.waitUntil) ctx.waitUntil(noted); else await noted;
        return reply({ courses: await search.withdrawnList(fs) }, 200, h);
      }
      if (url.pathname === "/scan-status" && req.method === "GET") {
        return reply(await search.scanStatus(fs, who), 200, h);
      }
      if (url.pathname === "/scan" && req.method === "POST") {
        const body = await req.json().catch(() => ({}));
        try { return reply({ scan: await search.scan(fs, who, body.image, env.AI) }, 200, h); }
        catch (e) { return reply({ error: e instanceof search.LimitReached ? "SCAN_LIMIT" : e.message }, 200, h); }
      }
      if (url.pathname === "/verify" && req.method === "POST") {
        const body = await req.json().catch(() => ({}));
        try { return reply({ course: await search.verify(fs, who, body) }, 200, h); }
        catch (e) { return reply({ error: e.message, problems: e.problems || [] }, 200, h); }
      }
      if (url.pathname === "/wake" && req.method === "POST") {
        if (who.anonymous) return reply({ error: "SIGN_IN" }, 403, h);
        const body = await req.json().catch(() => ({}));
        return reply(await processSubmission(fs, body.cardId, { onlyScorer: who.uid }), 200, h);
      }
      if (["/correctable", "/correction-card", "/correct", "/my-cards", "/hide-editable", "/delete-rounds", "/discard-editable"].includes(url.pathname) && req.method === "POST") {
        if (who.anonymous) return reply({ error: "SIGN_IN" }, 403, h);
        const body = await req.json().catch(() => ({}));
        try {
          if (url.pathname === "/discard-editable") return reply(await fix.discardEditable(fs, who, body.cardId), 200, h);
          if (url.pathname === "/delete-rounds") return reply(await fix.deleteRounds(fs, who, body.cardId), 200, h);
          if (url.pathname === "/my-cards") return reply(await fix.myCards(fs, who), 200, h);
          if (url.pathname === "/hide-editable") return reply(await fix.hideEditable(fs, who, body.cardId, { hidden: body.hidden !== false }), 200, h);
          if (url.pathname === "/correctable") return reply({ cards: await fix.correctable(fs, who) }, 200, h);
          if (url.pathname === "/correction-card") return reply(await fix.cardForCorrection(fs, who, body.cardId), 200, h);
          return reply(await fix.correct(fs, who, body), 200, h);
        } catch (e) {
          if (e instanceof Refusal) return reply({ error: "REFUSED", reason: e.message }, 200, h);
          throw e;
        }
      }
      if (url.pathname.startsWith("/caddie/") && req.method === "POST") {
        const body = await req.json().catch(() => ({}));
        try {
          if (url.pathname === "/caddie/start") return reply(await caddie.start(fs, who, body.card, { liveId: body.liveId || null }), 200, h);
          if (url.pathname === "/caddie/status") return reply(await caddie.status(fs, who, body.liveId), 200, h);
          if (url.pathname === "/caddie/stop") return reply(await caddie.stop(fs, who, body.liveId), 200, h);
          if (url.pathname === "/caddie/join") return reply(await caddie.join(fs, who, body.code), 200, h);
          if (url.pathname === "/caddie/scores") return reply(await caddie.scores(fs, who, body), 200, h);
        } catch (e) {
          if (e instanceof Refusal) return reply({ error: "REFUSED", reason: e.message }, 200, h);
          throw e;
        }
      }
      if (url.pathname.startsWith("/follow/") && req.method === "POST") {
        const body = await req.json().catch(() => ({}));
        try {
          if (url.pathname === "/follow/start") return reply(await follow.start(fs, who, { card: body.card, liveId: body.liveId || null }), 200, h);
          if (url.pathname === "/follow/scores") return reply(await follow.scores(fs, who, body), 200, h);
          if (url.pathname === "/follow/view") return reply(await follow.view(fs, who, body.code), 200, h);
          if (url.pathname === "/follow/game") return reply(await follow.gameStart(fs, who, { card: body.card, liveId: body.liveId || null }), 200, h);
          if (url.pathname === "/follow/game-create") return reply(await game.create(fs, who, body), 200, h);
          if (url.pathname === "/follow/game-join") return reply(await game.join(fs, who, body.code), 200, h);
        } catch (e) {
          if (e instanceof Refusal) return reply({ error: "REFUSED", reason: e.message }, 200, h);
          throw e;
        }
      }
      return reply({ error: "NOT_FOUND" }, 404, h);
    } catch (e) {
      console.log("failed:", e && e.message);
      return reply({ error: "TRY_LATER" }, 503, h);
    }
  },

  async scheduled(event, env, ctx) {
    if (event && event.cron === DAILY) {
      ctx.waitUntil(cleanGolfers(fsFor(env), { log: (m) => console.log(m) })
        .then((r) => console.log("golfer clean-up", JSON.stringify({ ...r, pending: undefined })))
        .catch((e) => console.log("golfer clean-up failed, nothing deleted:", e && e.message)));
      ctx.waitUntil(cleanLiveCards(fsFor(env), { log: (m) => console.log(m) })
        .then((r) => console.log("live card clean-up", JSON.stringify(r)))
        .catch((e) => console.log("live card clean-up failed, nothing deleted:", e && e.message)));
      ctx.waitUntil(purgeBackups(fsFor(env), { log: (m) => console.log(m) })
        .catch((e) => console.log("backup clean-up failed, nothing deleted:", e && e.message)));
      return;
    }
    /* One after the other, so the run stays within Cloudflare's 50 calls:
       the card sweep first; then the deleted-account note; then, only if no
       card was worked on in this run, one account deletion (Willy, 13 Nov 2026:
       moved here from The Scorecard's GitHub job). */
    ctx.waitUntil((async () => {
      const fs = fsFor(env);
      const log = (m) => console.log(m);
      let s = null;
      try { s = await sweep(fs, { log }); console.log("sweep", JSON.stringify(s)); }
      catch (e) { console.log("sweep failed:", e && e.message); }
      try { const r = await noteDeletedAccounts(fs); if (r.requests) console.log("deleted accounts", JSON.stringify(r)); }
      catch (e) { console.log("deleted-account note failed, nothing changed:", e && e.message); }
      if (s && (s.posted || s.refused || s.left)) return;   /* a card used this run's calls */
      let busy = false;
      try { const r = await finishDeletions(fs, authFor(env), { log }); if (r.requests) { busy = true; console.log("deletions", JSON.stringify(r)); } }
      catch (e) { busy = true; console.log("deletion job failed, tried again in 5 minutes:", e && e.message); }
      /* Willy's console app (appstore.js, 4 Dec 2026): in a quiet run only, save yesterday's
         App Store downloads once Apple has them (asks Apple at most once an hour). */
      if (busy) return;
      try { const r = await readAppStore(fs, env); if (!r.skipped) console.log("app store", JSON.stringify(r)); }
      catch (e) { console.log("app store read failed, nothing saved, tried again within the hour:", e && e.message); }
    })());
  },
};
