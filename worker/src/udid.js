/* Device ID (UDID) page, Willy 3 Dec 2026.
 *
 * Willy's own console app is installed "Ad Hoc": Apple lets it run only on
 * devices whose ID (UDID) is registered in his developer account. An iPhone or
 * iPad never shows its UDID in Settings, so this page gets it without a Mac:
 *
 *   GET  /udid          -> a page with one button
 *   GET  /udid/profile  -> a one-time Apple "Profile Service" profile; iOS asks
 *                          to install it, then sends the device's ID to /udid/receive
 *   POST /udid/receive  <- iOS sends the device's ID here (Apple's format)
 *                       -> 301 to /udid/show, which Safari opens
 *   GET  /udid/show     -> the ID in large letters, ready to copy
 *
 * Nothing is stored anywhere: the ID only travels back to the same phone.
 * The profile does not stay installed (a Profile Service profile only asks
 * for the device details once). No sign-in, no Firestore, no secrets.
 */

const ID = /^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}$|^[0-9A-Fa-f]{40}$/;   /* new and old UDID shapes */
const PRODUCT = /^(iPhone|iPad|iPod)[0-9]{1,3},[0-9]{1,3}$/;

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/* Big letters for Willy's eyes; no outside files, no cookies, no storage. */
function page(title, body) {
  return new Response(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${esc(title)}</title>
<style>
body{font-family:-apple-system,system-ui,sans-serif;font-size:26px;line-height:1.4;margin:24px;color:#111;background:#fff}
h1{font-size:34px;margin:0 0 20px}
p{margin:0 0 20px}
a.btn,button{display:block;width:100%;box-sizing:border-box;font-size:28px;padding:22px;border:0;border-radius:14px;background:#1f6fb2;color:#fff;text-align:center;text-decoration:none;font-weight:600}
.id{font-family:ui-monospace,Menlo,monospace;font-size:28px;font-weight:700;word-break:break-all;background:#eef4fa;border:2px solid #1f6fb2;border-radius:12px;padding:18px;margin:0 0 20px;-webkit-user-select:all;user-select:all}
.ok{color:#1b7a2f;font-weight:700}
</style></head><body>${body}</body></html>`,
    { status: 200, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Robots-Tag": "noindex" } });
}

export function startPage() {
  return page("Device ID", `<h1>Get this device's ID</h1>
<p>1. Tap the blue button.</p>
<p>2. Tap Allow, then open Settings and tap Profile Downloaded, then Install.</p>
<p>3. Safari comes back here and shows the ID.</p>
<a class="btn" href="/udid/profile">Get my device ID</a>`);
}

export function profile(base) {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>PayloadContent</key>
  <dict>
    <key>URL</key>
    <string>${esc(base)}/udid/receive</string>
    <key>DeviceAttributes</key>
    <array>
      <string>UDID</string>
      <string>PRODUCT</string>
      <string>VERSION</string>
    </array>
  </dict>
  <key>PayloadOrganization</key>
  <string>Cuberoot</string>
  <key>PayloadDisplayName</key>
  <string>Device ID for Willy's console app</string>
  <key>PayloadDescription</key>
  <string>Shows this device's ID once. Nothing is installed or kept.</string>
  <key>PayloadVersion</key>
  <integer>1</integer>
  <key>PayloadUUID</key>
  <string>6C1D2F3A-4B5E-4F60-8A71-92B3C4D5E6F7</string>
  <key>PayloadIdentifier</key>
  <string>com.cuberoot.udid</string>
  <key>PayloadType</key>
  <string>Profile Service</string>
</dict>
</plist>
`;
  return new Response(xml, { status: 200, headers: {
    "Content-Type": "application/x-apple-aspen-config",
    "Content-Disposition": 'attachment; filename="device-id.mobileconfig"',
    "Cache-Control": "no-store",
  } });
}

/* iOS sends a signed envelope with a plain property list inside it.
   Read the list as text and take the three values out; accept nothing else. */
export function readDevice(bytes) {
  const text = new TextDecoder("latin1").decode(bytes);
  const start = text.indexOf("<plist");
  const end = text.indexOf("</plist>", start);
  if (start < 0 || end < 0) return null;
  const list = text.slice(start, end);
  const value = (key) => {
    const m = list.match(new RegExp(`<key>${key}</key>\\s*<string>([^<]{1,64})</string>`));
    return m ? m[1].trim() : "";
  };
  const udid = value("UDID");
  if (!ID.test(udid)) return null;
  const product = value("PRODUCT");
  const version = value("VERSION");
  return { udid, product: PRODUCT.test(product) ? product : "", version: /^[0-9A-Za-z]{1,12}$/.test(version) ? version : "" };
}

export function showPage(params) {
  const udid = params.get("id") || "";
  if (!ID.test(udid)) {
    return page("Device ID", `<h1>No device ID came back</h1><p>Please start again.</p><a class="btn" href="/udid">Start again</a>`);
  }
  const product = params.get("p") || "";
  const kind = /^iPad/.test(product) ? "iPad" : /^iPhone/.test(product) ? "iPhone" : "device";
  return page("Device ID", `<h1>This ${kind}'s ID</h1>
<div class="id" id="id">${esc(udid)}</div>
<button id="copy" type="button">Copy the ID</button>
<p id="done" class="ok" hidden>Copied. Paste it in the Claude chat.</p>
<p>${PRODUCT.test(product) ? "Model code: " + esc(product) : ""}</p>
<p>Nothing was saved. The profile is not kept on this ${kind}.</p>
<script>
document.getElementById("copy").onclick = function () {
  var t = document.getElementById("id").textContent;
  var shown = function () { document.getElementById("done").hidden = false; };
  if (navigator.clipboard) { navigator.clipboard.writeText(t).then(shown, function () { alert("Press and hold the ID, then tap Copy."); }); }
};
</script>`);
}

/* Returns a Response for the /udid pages, or null for any other address. */
export async function udidRoute(req, url) {
  if (!url.pathname.startsWith("/udid")) return null;
  if (url.pathname === "/udid" && req.method === "GET") return startPage();
  if (url.pathname === "/udid/profile" && req.method === "GET") return profile(url.origin);
  if (url.pathname === "/udid/show" && req.method === "GET") return showPage(url.searchParams);
  if (url.pathname === "/udid/receive" && req.method === "POST") {
    const body = new Uint8Array(await req.arrayBuffer());
    if (body.length > 65536) return new Response("Too large", { status: 413 });
    const d = readDevice(body);
    const to = d
      ? `${url.origin}/udid/show?id=${encodeURIComponent(d.udid)}${d.product ? "&p=" + encodeURIComponent(d.product) : ""}`
      : `${url.origin}/udid/show`;
    /* Apple needs 301 here: Safari then opens the address. */
    return new Response(null, { status: 301, headers: { Location: to, "Cache-Control": "no-store" } });
  }
  return new Response("Not found", { status: 404 });
}
