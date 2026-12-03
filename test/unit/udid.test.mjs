/* udid.js: the device ID page for Willy's Ad Hoc console app. */
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { udidRoute, readDevice } from "../../worker/src/udid.js";

const BASE = "https://marker.example.workers.dev";
const go = (path, init) => udidRoute(new Request(BASE + path, init), new URL(BASE + path));

const plist = (udid, product = "iPhone18,2", version = "23A341") => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>PRODUCT</key><string>${product}</string>
<key>UDID</key><string>${udid}</string>
<key>VERSION</key><string>${version}</string>
</dict></plist>`;

/* Wrap the list in a real signed envelope (PKCS#7 DER), the way iOS sends it. */
function signed(text) {
  const d = mkdtempSync(join(tmpdir(), "udid-"));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=Device",
    "-keyout", join(d, "k.pem"), "-out", join(d, "c.pem"), "-days", "1"], { stdio: "ignore" });
  writeFileSync(join(d, "in.xml"), text);
  execFileSync("openssl", ["smime", "-sign", "-binary", "-nodetach", "-outform", "DER", "-in", join(d, "in.xml"),
    "-signer", join(d, "c.pem"), "-inkey", join(d, "k.pem"), "-out", join(d, "out.der")], { stdio: "ignore" });
  return readFileSync(join(d, "out.der"));
}

test("The start page shows one button to the profile", async () => {
  const r = await go("/udid");
  assert.equal(r.status, 200);
  const t = await r.text();
  assert.match(t, /href="\/udid\/profile"/);
  assert.match(t, /Get my device ID/);
});

test("The profile is an Apple Profile Service that sends the ID back to this helper", async () => {
  const r = await go("/udid/profile");
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("Content-Type"), "application/x-apple-aspen-config");
  const t = await r.text();
  assert.match(t, /<string>Profile Service<\/string>/);
  assert.match(t, new RegExp(`<string>${BASE}/udid/receive</string>`));
  assert.match(t, /<string>UDID<\/string>/);
  if (process.platform !== "win32") execFileSync("python3", ["-c", "import plistlib,sys; plistlib.loads(sys.stdin.buffer.read())"], { input: t });
});

test("A new-style iPhone ID sent by iOS opens the show page with that ID (301, as Apple needs)", async () => {
  const id = "00008150-001A2B3C4D5E6F70";
  const r = await go("/udid/receive", { method: "POST", body: signed(plist(id)) });
  assert.equal(r.status, 301);
  assert.equal(r.headers.get("Location"), `${BASE}/udid/show?id=${id}&p=iPhone18%2C2`);
  const page = await (await go(`/udid/show?id=${id}&p=iPhone18%2C2`)).text();
  assert.match(page, new RegExp(`>${id}<`));
  assert.match(page, /This iPhone's ID/);
});

test("An older 40-character iPad ID is read too", () => {
  const id = "a".repeat(40);
  assert.deepEqual(readDevice(new TextEncoder().encode(plist(id, "iPad13,1", "22B83"))), { udid: id, product: "iPad13,1", version: "22B83" });
});

test("Anything that is not a device ID is refused and nothing odd reaches the page", async () => {
  assert.equal(readDevice(new TextEncoder().encode("hello")), null);
  assert.equal(readDevice(new TextEncoder().encode(plist("<script>alert(1)</script>"))), null);
  const r = await go("/udid/receive", { method: "POST", body: "nonsense" });
  assert.equal(r.status, 301);
  assert.equal(r.headers.get("Location"), `${BASE}/udid/show`);
  const page = await (await go("/udid/show?id=%3Cscript%3E")).text();
  assert.match(page, /No device ID came back/);
  assert.doesNotMatch(page, /<script>alert/);
});

test("Other addresses are left to the rest of the helper", async () => {
  assert.equal(await go("/health"), null);
});
