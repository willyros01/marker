/* Registers Willy's devices (console repo devices.txt) in his Apple developer
 * account, so the Ad Hoc build installs on them. Adds only what is missing;
 * never removes or renames a device. Needs ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_P8.
 * A Mac with an Apple chip is registered as MAC_OS with its Provisioning UDID
 * (Apple's rule for running iPhone/iPad apps on such a Mac).
 * Usage: node build/console/devices.mjs path/to/devices.txt
 */
import crypto from "node:crypto";
import fs from "node:fs";

const e = process.env;
for (const v of ["ASC_KEY_ID", "ASC_ISSUER_ID", "ASC_KEY_P8"]) if (!e[v]) { console.log(`RESULT: the Apple secret ${v} is not set`); process.exit(1); }
const b = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const t = Math.floor(Date.now() / 1000);
const head = b({ alg: "ES256", kid: e.ASC_KEY_ID.trim(), typ: "JWT" });
const body = b({ iss: e.ASC_ISSUER_ID.trim(), iat: t, exp: t + 600, aud: "appstoreconnect-v1" });
const sig = crypto.sign("sha256", Buffer.from(head + "." + body), { key: crypto.createPrivateKey(e.ASC_KEY_P8.trim()), dsaEncoding: "ieee-p1363" }).toString("base64url");
const jwt = `${head}.${body}.${sig}`;
const api = async (path, init = {}) => {
  const r = await fetch("https://api.appstoreconnect.apple.com/v1/" + path, { ...init, headers: { Authorization: "Bearer " + jwt, "Content-Type": "application/json" } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Apple answered ${r.status}: ${JSON.stringify(j.errors || j).slice(0, 300)}`);
  return j;
};

const wanted = fs.readFileSync(process.argv[2], "utf8").split("\n")
  .map((l) => l.trim()).filter((l) => l && !l.startsWith("#"))
  .map((l) => { const [name, udid, platform] = l.split(/\s+/); return { name, udid, platform: (platform || "IOS").toUpperCase() }; });
const ID = /^[0-9A-F]{8}-[0-9A-F]{16}$|^[0-9a-f]{40}$/i;
for (const d of wanted) if (!ID.test(d.udid || "")) { console.log(`RESULT: "${d.udid}" is not a device ID`); process.exit(1); }

const have = (await api("devices?limit=200")).data.map((d) => ({ udid: d.attributes.udid.toUpperCase(), name: d.attributes.name, status: d.attributes.status }));
for (const d of wanted) {
  const found = have.find((h) => h.udid === d.udid.toUpperCase());
  if (found) { console.log(`Already registered: ${d.name} (${found.status})`); if (found.status !== "ENABLED") { console.log(`RESULT: ${d.name} is registered but ${found.status}`); process.exit(1); } continue; }
  await api("devices", { method: "POST", body: JSON.stringify({ data: { type: "devices", attributes: { name: `Willy ${d.name}`, udid: d.udid, platform: d.platform } } }) });
  console.log(`Registered now: ${d.name}`);
}
console.log(`PASS: ${wanted.length} devices registered`);
