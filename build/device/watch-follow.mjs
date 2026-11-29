/* Real network reads by the standalone Watch simulator, against local emulators. */
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { seed, put, signUp } from "./seed.mjs";

const out = process.env.WATCH_OUT || "out-watch-follow";
fs.mkdirSync(out, { recursive: true });
const statePath = out + "/card.json";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function request(token, route, body) {
  const response = await fetch("http://127.0.0.1:8788" + route, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok || result.error) throw new Error(route + ": " + JSON.stringify(result));
  return result;
}

if (process.argv[2] === "seed") {
  await seed();
  await put("markerConfig/public", { workerUrl: "http://127.0.0.1:8788" });
  await signUp("watch-owner@example.com", "watch-owner-pass-1");
  const login = await fetch("http://127.0.0.1:9099/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key", {
    method: "POST", headers: {"Content-Type": "application/json"},
    body: JSON.stringify({email: "watch-owner@example.com", password: "watch-owner-pass-1", returnSecureToken: true}),
  });
  const account = await login.json();
  if (!login.ok || !account.idToken) throw new Error("Watch test owner could not sign in");
  const card = {
    id: "watch-network-check", date: "2026-11-29", holes: "9",
    order: [1,2,3,4,5,6,7,8,9],
    course: { name: "Watch Test Course" },
    tee: { name: "White", par: 36, holes: Array.from({length: 9}, (_, i) => ({par: 4, si: i+1})) },
    players: [{name: "Rex", ch: 0, scores: {"1": 4}}, {name: "Lou", ch: 0, scores: {"1": 5}}],
  };
  const link = await request(account.idToken, "/follow/start", {card});
  if (!/^[1-9]\d{5}$/.test(link.code)) throw new Error("No follow code");
  fs.writeFileSync(statePath, JSON.stringify({...link, token: account.idToken}));
  console.log("Follow card created through the helper");
} else if (process.argv[2] === "check") {
  const state = JSON.parse(fs.readFileSync(statePath, "utf8"));
  const udid = process.env.WATCH_UDID;
  const countReads = () => (fs.readFileSync("/tmp/helper.log", "utf8").match(new RegExp("^follow-view " + state.code + "$", "gm")) || []).length;
  const before = countReads();
  execFileSync("xcrun", ["simctl", "launch", "--terminate-running-process", udid,
    "io.github.willyros01.marker.watchkitapp", "-markerFollow", state.code], {stdio: "inherit"});
  async function screen(label, expectedScore, previousReads) {
    for (let attempt = 0; attempt < 24; attempt++) {
      await sleep(3000);
      const file = out + "/" + label + ".png";
      execFileSync("xcrun", ["simctl", "io", udid, "screenshot", file]);
      const text = execFileSync("swift", ["build/device/ocr.swift", file, "--rows"], {encoding: "utf8"});
      fs.writeFileSync(out + "/" + label + ".txt", text);
      if (countReads() > previousReads && /Rex/i.test(text) && /Lou/i.test(text) &&
          new RegExp("Lou[^0-9]{0,20}" + expectedScore + "\\b", "i").test(text)) {
        console.log("PASS " + label + ": helper read and Watch screen " + text.replace(/\s+/g, " "));
        return;
      }
    }
    throw new Error(label + ": Watch did not show the expected golfers and score");
  }
  await screen("initial-score-5", 5, before);
  const prior = countReads();
  await request(state.token, "/follow/scores", {liveId: state.liveId,
    scores: {"0": {"1": 4}, "1": {"1": 7}}});
  await screen("refreshed-score-7", 7, prior);
  console.log("RESULT: Watch independently reads the card and refreshes scores");
} else {
  throw new Error("Use seed or check");
}
