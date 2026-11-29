/* Asks The Marker on the paired iPhone simulator to send a card to the watch,
   using its own "Send to my watch" piece (WatchLink), and prints the answers. */
import * as d from "./sim.mjs";
d.launch("io.github.willyros01.marker"); await d.sleep(8000);
await d.waitApp(/The Marker/, 90000);
const ask = (expr) => d.js(`(async () => { try { return JSON.stringify(await ${expr}); } catch (e) { return "ERROR " + (e && e.message || e); } })()`);
for (let i = 0; i < 10; i++) {
  const st = await d.js(`window.Capacitor.Plugins.WatchLink.status().then((x) => JSON.stringify(x))`);
  console.log("watch link status:", st);
  if (/"ready":true/.test(st) && /"installed":true/.test(st)) break;
  await d.sleep(5000);
}
await d.js(`window.__r = null; window.Capacitor.Plugins.WatchLink.send({ code: "123456", course: "Pairing check", workerUrl: "https://example.invalid", apiKey: "check" }).then((x) => window.__r = JSON.stringify(x), (e) => window.__r = "ERROR " + (e && e.message || e)); true`);
let r = null; for (let i = 0; i < 20 && !r; i++) { await d.sleep(500); r = await d.js("window.__r"); }
console.log("send answer:", r);
console.log(/"sent":true/.test(String(r)) ? "RESULT: the iPhone simulator sent the card to the paired watch simulator" : "RESULT: the send did not go through");
await d.sleep(10000);
process.exit(0);
