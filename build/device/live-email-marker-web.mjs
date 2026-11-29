/* The Marker's web app: Forgot password against the LIVE Firebase and the live
 * Cloudflare helper, in a phone-sized browser. The files come from the branch
 * being tested, served at the web app's real address
 * (https://willyros01.github.io/marker/) so the helper treats it exactly as
 * the published web app. Nothing is published.
 * usage: node live-email-marker-web.mjs ROOT OUT BROWSER ADDRESS   (BROWSER: chromium | webkit) */
import fs from "node:fs";
import path from "node:path";
import { chromium, webkit, devices } from "playwright";
const [ROOTARG, OUT = "out", NAME = "chromium", ADDRESS] = process.argv.slice(2);
const ROOT = path.resolve(ROOTARG), BASE = "https://willyros01.github.io/marker/";
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon" };
fs.mkdirSync(OUT, { recursive: true });
const browser = await (NAME === "webkit" ? webkit : chromium).launch();
const ctx = await browser.newContext({ ...devices[NAME === "webkit" ? "iPhone 13" : "Pixel 7"], serviceWorkers: "block" });
await ctx.route(BASE + "**", async (route) => {
  let rel = decodeURIComponent(new URL(route.request().url()).pathname.slice("/marker/".length)) || "index.html";
  if (rel.endsWith("/")) rel += "index.html";
  const file = path.join(ROOT, rel);
  if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return route.fulfill({ status: 404, body: "not found" });
  return route.fulfill({ status: 200, contentType: TYPES[path.extname(file)] || "application/octet-stream", body: fs.readFileSync(file) });
});
const page = await ctx.newPage();
const shot = (n) => page.screenshot({ path: `${OUT}/live-web-${NAME}-${n}.png` });
try {
  await page.goto(BASE, { waitUntil: "load" });
  await page.locator('[data-act="go-signin"]').click({ timeout: 60000 });
  await page.getByText("Use the same email and password as The Scorecard").waitFor({ timeout: 30000 });
  console.log(`PASS ${NAME}: The Marker web app opened at its Sign in screen (version ${await page.evaluate(() => self.APP_VERSION)})`);
  await page.locator("#email").fill(ADDRESS); await shot("email-typed");
  await page.locator('[data-act="reset"]').click();
  await page.waitForFunction(() => /an email is on its way|could not be sent/.test(document.body.innerText), null, { timeout: 60000 });
  await shot("after-forgot-password");
  const t = await page.evaluate(() => document.body.innerText);
  if (!/Open the email "Choose a new password for The Scorecard"/.test(t)) throw new Error(/Sign in to The Scorecard"/.test(t) ? "the helper did not confirm, so Firebase sent its own email instead; the inbox check below shows which email came" : `no confirmation on screen: ${t.replace(/\s+/g, " ").slice(0, 300)}`);
  console.log(`PASS ${NAME}: The Marker says the email "Choose a new password for The Scorecard" is on its way (sent by the helper)`);
} catch (e) {
  try { await shot("failed"); } catch {}
  console.log(`FAIL ${NAME}: ${String(e.message || e).slice(0, 500)}`);
  process.exitCode = 1;
} finally { await browser.close(); }
