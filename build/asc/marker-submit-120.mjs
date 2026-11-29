/* marker-submit-120.mjs — The Marker 1.2.0 to App Review (Willy, 29 Nov 2026:
 * "Build the marker and submit it right away with old video").
 * In order, each step checked before the next; any problem STOPS before the submission:
 *  1. find build BUILD (1.2.0), processed and valid
 *  2. the 1.2.0 version (made if missing; Apple copies the 1.1.0 text and pictures), the build attached
 *  3. What's New for 1.2.0 (the rest of the text stays as 1.1.0)
 *  4. review details carried over from 1.1.0 (contact, demo sign-in, notes), plus the old review video
 *  5. submitted for review
 * RELEASE: AFTER_APPROVAL (out as soon as Apple approves) or MANUAL. */
import crypto from "node:crypto"; import fs from "node:fs"; import path from "node:path";
const e = process.env;
const VERSION = "1.2.0", PREV = "1.1.0";
const BUILD = String(e.BUILD || "");
const VIDEO = e.VIDEO || "";
const RELEASE = e.RELEASE === "MANUAL" ? "MANUAL" : "AFTER_APPROVAL";
const WHATS_NEW = [
  "• Forgot password now sends The Scorecard's own email, \"Choose a new password for The Scorecard\". Its button opens The Scorecard, where you choose the new password, then sign in here with it.",
  "• Correcting or re-posting a card with a golfer who joined late: the holes they missed show as not played and no longer wait for a score.",
  "• Long course names fit better on the hole screen (\"Golf Club\" and \"Golf Course\" show as \"G. C.\").",
].join("\n");
const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = () => { const t = Math.floor(Date.now() / 1000); const h = b({ alg: "ES256", kid: e.ASC_KEY_ID.trim(), typ: "JWT" }); const p = b({ iss: e.ASC_ISSUER_ID.trim(), iat: t, exp: t + 900, aud: "appstoreconnect-v1" });
  return `${h}.${p}.` + crypto.sign("sha256", Buffer.from(h + "." + p), { key: crypto.createPrivateKey(e.ASC_KEY_P8.trim()), dsaEncoding: "ieee-p1363" }).toString("base64url"); };
const API = "https://api.appstoreconnect.apple.com/v1/";
async function call(method, p, body) {
  const r = await fetch(p.startsWith("http") ? p : API + p, { method, headers: { Authorization: "Bearer " + jwt(), "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const txt = await r.text(); let j = {}; try { j = txt ? JSON.parse(txt) : {}; } catch {}
  if (!r.ok) throw new Error(`${method} ${p.split("?")[0]} -> ${r.status} ${JSON.stringify(j.errors || txt).slice(0, 400)}`);
  return j;
}
const get = (p) => call("GET", p);
const say = (s) => console.log(s);
const stop = (s) => { say("\nSTOPPED before the submission: " + s); process.exit(1); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function upload(kind, rel, file) {
  const buf = fs.readFileSync(file);
  const res = (await call("POST", kind, { data: { type: kind, attributes: { fileName: path.basename(file), fileSize: buf.length }, relationships: rel } })).data;
  for (const op of res.attributes.uploadOperations) {
    const r = await fetch(op.url, { method: op.method, headers: Object.fromEntries((op.requestHeaders || []).map((h) => [h.name, h.value])), body: buf.subarray(op.offset, op.offset + op.length) });
    if (!r.ok) stop(`upload of ${path.basename(file)} refused (${r.status})`);
  }
  await call("PATCH", `${kind}/${res.id}`, { data: { type: kind, id: res.id, attributes: { uploaded: true, sourceFileChecksum: crypto.createHash("md5").update(buf).digest("hex") } } });
  return res.id;
}
try {
  if (!VIDEO || !fs.existsSync(VIDEO)) stop("the old review video is not here: " + VIDEO);
  const app = (await get("apps?filter[bundleId]=io.github.willyros01.marker&limit=1")).data[0];
  if (!app) stop("The Marker not found");
  /* 1 */
  /* No number given: the newest build of 1.2.0 (the one TestFlight just received). */
  let build = null;
  for (let i = 0; i < 40; i++) {
    build = ((await get(`builds?filter[app]=${app.id}${BUILD ? `&filter[version]=${BUILD}` : ""}&filter[preReleaseVersion.version]=${VERSION}&sort=-uploadedDate&limit=5`)).data || [])[0];
    if (build && build.attributes.processingState === "VALID") break;
    say(`   build ${BUILD}: ${build ? build.attributes.processingState : "not there yet"}; waiting`); await sleep(30000);
  }
  if (!build || build.attributes.processingState !== "VALID" || build.attributes.expired) stop(`the ${VERSION} build is not ready`);
  const BN = build.attributes.version; say(`1. build ${BN} (${VERSION}) is ready`);
  /* 2 */
  const vs = (await get(`apps/${app.id}/appStoreVersions?filter[platform]=IOS&limit=10`)).data || [];
  for (const v of vs) say(`   version ${v.attributes.versionString}: ${v.attributes.appStoreState}`);
  const other = vs.find((v) => v.attributes.versionString !== VERSION && ["PREPARE_FOR_SUBMISSION", "DEVELOPER_REJECTED", "REJECTED", "METADATA_REJECTED", "WAITING_FOR_REVIEW", "IN_REVIEW"].includes(v.attributes.appStoreState));
  if (other) stop(`another version is open (${other.attributes.versionString}, ${other.attributes.appStoreState})`);
  let ver = vs.find((v) => v.attributes.versionString === VERSION);
  if (!ver) ver = (await call("POST", "appStoreVersions", { data: { type: "appStoreVersions", attributes: { platform: "IOS", versionString: VERSION, releaseType: RELEASE }, relationships: { app: { data: { type: "apps", id: app.id } } } } })).data;
  else await call("PATCH", `appStoreVersions/${ver.id}`, { data: { type: "appStoreVersions", id: ver.id, attributes: { releaseType: RELEASE } } });
  await call("PATCH", `appStoreVersions/${ver.id}/relationships/build`, { data: { type: "builds", id: build.id } });
  say(`2. version ${VERSION} ready, build ${BN} attached, release ${RELEASE === "MANUAL" ? "manual" : "automatic once approved"}`);
  /* 3 */
  const locs = (await get(`appStoreVersions/${ver.id}/appStoreVersionLocalizations?limit=10`)).data || [];
  if (!locs.length) stop("version has no language entry");
  for (const l of locs) await call("PATCH", `appStoreVersionLocalizations/${l.id}`, { data: { type: "appStoreVersionLocalizations", id: l.id, attributes: { whatsNew: WHATS_NEW } } });
  const shots = (await get(`appStoreVersionLocalizations/${locs[0].id}/appScreenshotSets?limit=20`)).data || [];
  say(`3. What's New saved (${locs.map((l) => l.attributes.locale).join(", ")}); description kept (${(locs[0].attributes.description || "").length} chars); ${shots.length} picture sets kept from ${PREV}`);
  if (!(locs[0].attributes.description || "").length || !shots.length) stop("the 1.1.0 text or pictures did not carry over");
  /* 4 */
  const prev = vs.find((v) => v.attributes.versionString === PREV);
  const p = prev && (await get(`appStoreVersions/${prev.id}/appStoreReviewDetail`)).data;
  if (!p || !p.attributes.demoAccountName) stop(`no review details on ${PREV} to carry over`);
  const a = p.attributes;
  const rattrs = { contactFirstName: a.contactFirstName, contactLastName: a.contactLastName, contactPhone: a.contactPhone, contactEmail: a.contactEmail, demoAccountName: a.demoAccountName, demoAccountPassword: a.demoAccountPassword, demoAccountRequired: true, notes: a.notes };
  let rd = null; try { rd = (await get(`appStoreVersions/${ver.id}/appStoreReviewDetail`)).data; } catch {}
  if (rd) await call("PATCH", `appStoreReviewDetails/${rd.id}`, { data: { type: "appStoreReviewDetails", id: rd.id, attributes: rattrs } });
  else rd = (await call("POST", "appStoreReviewDetails", { data: { type: "appStoreReviewDetails", attributes: rattrs, relationships: { appStoreVersion: { data: { type: "appStoreVersions", id: ver.id } } } } })).data;
  say(`4. review details from ${PREV}: contact, demo sign-in, notes (${(a.notes || "").length} chars)`);
  const name = path.basename(VIDEO);
  const atts = (await get(`appStoreReviewDetails/${rd.id}/appStoreReviewAttachments`)).data || [];
  if (atts.some((x) => x.attributes.fileName === name && (x.attributes.assetDeliveryState || {}).state === "COMPLETE")) say("   review video: already attached");
  else {
    for (const x of atts.filter((x) => x.attributes.fileName === name)) await call("DELETE", `appStoreReviewAttachments/${x.id}`);
    const id = await upload("appStoreReviewAttachments", { appStoreReviewDetail: { data: { type: "appStoreReviewDetails", id: rd.id } } }, VIDEO);
    let st = "";
    for (let i = 0; i < 60; i++) { st = (((await get(`appStoreReviewAttachments/${id}`)).data.attributes.assetDeliveryState) || {}).state || ""; if (st === "COMPLETE" || st === "FAILED") break; await sleep(5000); }
    if (st !== "COMPLETE") stop(`review video not accepted by Apple (${st})`);
    say(`   review video: ${name} uploaded and accepted`);
  }
  /* 5 */
  const open = (await get(`reviewSubmissions?filter[app]=${app.id}&filter[state]=READY_FOR_REVIEW,WAITING_FOR_REVIEW,IN_REVIEW,UNRESOLVED_ISSUES&limit=5`)).data || [];
  if (open.some((s) => s.attributes.state !== "READY_FOR_REVIEW")) stop(`a submission is already ${open.map((s) => s.attributes.state).join(",")}`);
  let sub = open.find((s) => s.attributes.state === "READY_FOR_REVIEW");
  if (!sub) sub = (await call("POST", "reviewSubmissions", { data: { type: "reviewSubmissions", attributes: { platform: "IOS" }, relationships: { app: { data: { type: "apps", id: app.id } } } } })).data;
  await call("POST", "reviewSubmissionItems", { data: { type: "reviewSubmissionItems", relationships: { reviewSubmission: { data: { type: "reviewSubmissions", id: sub.id } }, appStoreVersion: { data: { type: "appStoreVersions", id: ver.id } } } } });
  const done = (await call("PATCH", `reviewSubmissions/${sub.id}`, { data: { type: "reviewSubmissions", id: sub.id, attributes: { submitted: true } } })).data;
  const v2 = (await get(`appStoreVersions/${ver.id}`)).data;
  say(`5. SUBMITTED: submission ${done.attributes.state}; version ${VERSION} is ${v2.attributes.appStoreState}; release ${RELEASE === "MANUAL" ? "manual" : "automatic once approved"}`);
  say(JSON.stringify({ version: VERSION, state: v2.attributes.appStoreState, submission: done.attributes.state, build: BN, release: RELEASE }));
} catch (x) { stop(x.message); }
