/* card.js — the scoring card, with no Firebase and no screen in it.
 *
 * Pure functions only, so every rule of play is unit tested without a browser.
 * The handicap arithmetic itself comes from The Scorecard's own model.js (a
 * copy, kept identical), so both apps always agree on a course handicap.
 */
import * as model from "./model.js";

export const PICKED_UP = "X";

/* Which holes are played, in playing order.
 *   holes: "18" | "front" | "back"; start: the first hole played (1-18).
 * An 18-hole round started on 10 goes 10..18 then 1..9. A nine started on a
 * hole outside it starts at that nine's first hole. */
export function holeOrder(holes, start) {
  const set = holes === "front" ? [1, 2, 3, 4, 5, 6, 7, 8, 9]
    : holes === "back" ? [10, 11, 12, 13, 14, 15, 16, 17, 18]
    : Array.from({ length: 18 }, (_, i) => i + 1);
  const s = set.includes(Number(start)) ? Number(start) : set[0];
  const i = set.indexOf(s);
  return [...set.slice(i), ...set.slice(0, i)];
}

/* The starting holes allowed for a choice of holes. */
export const startChoices = (holes) => holeOrder(holes, 0).slice().sort((a, b) => a - b);

/* Course handicap for a player on this tee, or null when it cannot be known
   (no index, or the tee has no rating and slope). */
export function courseHandicapFor(index, tee) {
  if (index == null || !Number.isFinite(Number(index))) return null;
  if (!tee || !Number(tee.rating) || !Number(tee.slope) || !Number(tee.par)) return null;
  return model.courseHandicap(Number(index), Number(tee.slope), Number(tee.rating), Number(tee.par));
}

/* Strokes received on a hole of stroke index si (1 = hardest), World Handicap
   System allocation over 18 holes. A plus handicap gives strokes back on the
   easiest holes. */
export function strokesOn(ch, si) {
  if (ch == null) return 0;
  /* No stroke index known (a course entered by hand without one): spread the
     strokes evenly, the fairest guess there is. */
  if (!si) return Number(ch) > 0 ? Math.round(Number(ch) / 18) : 0;
  const n = Number(ch);
  if (n >= 0) return Math.floor(n / 18) + ((n % 18) >= si ? 1 : 0);
  const give = Math.abs(n);
  return -(Math.floor(give / 18) + ((19 - si) <= (give % 18) ? 1 : 0)) || 0;
}

/* The most a hole can count for the handicap: net double bogey; without an
   index, par plus five (Rule 3.1). */
export function holeCap(par, ch, si) {
  if (ch == null) return Number(par) + 5;
  return Number(par) + 2 + strokesOn(ch, si);
}

/* What a score on a hole counts as. A picked-up hole counts as its cap. */
export function grossOn(score, cap) {
  if (score === PICKED_UP) return cap;
  return Number(score);
}

const entered = (s) => s === PICKED_UP || (Number.isInteger(s) && s >= 1 && s <= 20);

/* A golfer who joined after tee-off (Willy, 5 Nov 2026): `from` is their
   place in the order when they joined. A hole before that without a score is
   a hole they did not play. With at least 14 holes played the round is still
   posted, each missed hole counted at net par (the World Handicap System rule
   before 2024; the 2024 "expected score" needs Golf Canada's own figures). */
export const LATE_MIN = 14;
export const missedHole = (card, pl, n) => (Number(pl.from) || 0) > card.order.indexOf(n) && !entered(pl.scores[n]);
export const missedOf = (card, pl) => card.order.filter((n) => missedHole(card, pl, n));
export const joinedOn = (card, pl) => ((Number(pl.from) || 0) > 0 ? card.order[Number(pl.from)] : null);
/* 1.2.0: a posted card keeps a late golfer's missed holes as a list; opening it
   again (correct or re-post) turns that back into `from`, so those holes show
   as not played instead of waiting for a score. */
export const fromMissed = (order, missed) => {
  const at = (Array.isArray(missed) ? missed : []).map((n) => order.indexOf(Number(n))).filter((i) => i >= 0);
  return at.length ? Math.max(...at) + 1 : 0;
};
/* 1.2.0 (Willy, 6 Nov 2026): the hole screen is narrow on an iPhone. */
export const shortCourse = (name) => String(name || "").replace(/\bGolf\s+(Club|Course)\b/gi, "G. C.");
/* Par plus the strokes the golfer receives on the hole. */
export const netPar = (par, ch, si) => Number(par) + strokesOn(ch, si);

/* The hole details for a hole number on the card's tee. */
export function holeInfo(card, n) {
  const h = (card.tee.holes || [])[n - 1] || {};
  return { n, par: Number(h.par) || 4, yards: h.yards ? Number(h.yards) : null, si: h.si ? Number(h.si) : null };
}

/* Running totals for one player. */
export function totals(card, p) {
  const player = card.players[p];
  let gross = 0, adjusted = 0, toPar = 0, done = 0, pickedUp = 0;
  for (const n of card.order) {
    const s = player.scores[n];
    if (!entered(s)) continue;
    const h = holeInfo(card, n);
    const cap = holeCap(h.par, player.ch, h.si);
    const g = grossOn(s, cap);
    gross += g;
    adjusted += Math.min(g, cap);
    toPar += g - h.par;
    done++;
    if (s === PICKED_UP) pickedUp++;
  }
  const missed = missedOf(card, player).length;
  const complete = done + missed === card.order.length && done > 0;
  const net = complete && !missed && player.ch != null ? gross - player.ch : null;
  return { gross, adjusted, toPar, done, pickedUp, complete, net, missed };
}

export const formatToPar = (d) => (d === 0 ? "E" : d > 0 ? `+${d}` : `−${Math.abs(d)}`);

export const holeComplete = (card, n) => card.players.every((p) => entered(p.scores[n]) || missedHole(card, p, n));
export const cardComplete = (card) => card.order.every((n) => holeComplete(card, n));
export const isEntered = entered;

/* A new card. Each player: { name, golferId|null, assocId|null, guest, index|null }. */
export function newCard({ id = model.newId(), mode, date, course, tee, holes, start, entry, game = null, players }) {
  const order = holeOrder(holes, start);
  return {
    id, v: 1, mode, date, holes, start: order[0], entry,
    course: { providerId: course.providerId || null, name: course.name, where: course.where || "" },
    tee: {
      name: tee.name, rating: tee.rating == null ? null : Number(tee.rating),
      slope: tee.slope == null ? null : Number(tee.slope), par: Number(tee.par) || 72,
      holes: (tee.holes || []).map((h) => ({ par: Number(h.par) || 4, yards: h.yards ? Number(h.yards) : null, si: h.si ? Number(h.si) : null })),
    },
    order, pos: 0, who: 0,
    game: game ? { id: game.id, name: game.name, assocId: game.assocId } : null,
    players: players.map((p) => ({
      name: String(p.name).trim(),
      golferId: p.golferId || null,
      assocId: p.assocId || null,
      groupName: p.groupName || "",
      guest: !p.golferId,
      index: p.index == null ? null : Number(p.index),
      ch: courseHandicapFor(p.index, tee),
      scores: {},
    })),
    state: "playing",       /* playing | finished | posting | posted | failed */
    createdAt: Date.now(),
  };
}

/* Setting a score returns a new card (nothing is changed in place). */
export function setScore(card, p, n, value) {
  if (!(value === PICKED_UP || (Number.isInteger(value) && value >= 1 && value <= 20))) {
    throw new Error("A score is a whole number from 1 to 20, or picked up.");
  }
  const players = card.players.map((pl, i) => (i === p ? { ...pl, scores: { ...pl.scores, [n]: value } } : pl));
  return { ...card, players };
}

/* Can this card be posted to The Scorecard, and if not, why. */
export function postable(card) {
  const members = card.players.filter((p) => !p.guest);
  if (card.mode !== "member") return { ok: false, why: "Played without an account: the card is kept and shared, not posted." };
  if (!members.length) return { ok: false, why: "Nobody on this card is a member of a group, so there is nothing to post." };
  if (card.holes !== "18") return { ok: false, why: "The Scorecard keeps 18-hole rounds only, so a 9-hole card is shared, not posted." };
  if (!Number(card.tee.rating) || !Number(card.tee.slope)) return { ok: false, why: "This tee has no rating and slope, which a handicap needs. Share the card instead." };
  const short = members.filter((p) => card.order.length - missedOf(card, p).length < LATE_MIN);
  const posted = members.filter((p) => !short.includes(p));
  if (!posted.length) return { ok: false, short, why: `${short.map((p) => p.name).join(", ")} played fewer than ${LATE_MIN} holes, so no round can be posted. The card is kept and shared.` };
  const missing = posted.filter((p) => card.order.some((n) => !entered(p.scores[n]) && !missedHole(card, p, n)));
  if (missing.length) return { ok: false, short, why: `Every hole needs a score first (${missing.map((p) => p.name).join(", ")}).` };
  return { ok: true, members: posted, short };
}

/* May this kept card be deleted? Never once posted (it lives in The Scorecard
   then), and never while The Scorecard is checking it (it may still be posted). */
export const canDelete = (c) => !!c && c.state !== "posted" && !(c.state === "posting" && c.sent);

/* The text sent by WhatsApp, email or text message. */
export function shareText(card) {
  const lines = [];
  const holesWord = card.holes === "18" ? "18 holes" : card.holes === "front" ? "front 9" : "back 9";
  lines.push(`${card.course.name} · ${card.tee.name} · ${card.date} · ${holesWord}`);
  if (card.game) lines.push(`Game: ${card.game.name}`);
  lines.push("");
  const sorted = card.order.slice().sort((a, b) => a - b);
  const nines = [sorted.filter((n) => n <= 9), sorted.filter((n) => n >= 10)].filter((x) => x.length);
  card.players.forEach((pl, i) => {
    const t = totals(card, i);
    const head = `${pl.name}${pl.guest ? " (guest)" : ""}: ${t.gross}` +
      (t.done ? ` (${formatToPar(t.toPar)}${t.complete ? "" : ` thru ${t.done}`})` : "") +
      (t.net != null ? `, net ${t.net}` : "");
    lines.push(head);
    for (const nine of nines) {
      const cells = nine.map((n) => {
        const s = pl.scores[n];
        return entered(s) ? String(s) : "-";
      });
      lines.push(`  ${nine[0]}-${nine[nine.length - 1]}: ${cells.join(" ")}`);
    }
  });
  lines.push("");
  lines.push("Par: " + sorted.map((n) => holeInfo(card, n).par).join(" "));
  lines.push("Scored with The Marker");
  return lines.join("\n");
}

/* The Scorecard's round for one member player, built with The Scorecard's own
   buildRound so the record is exactly what its Enter screen makes. */
export function roundFor(card, p, { uid, courseId, teeId, roundId = model.newId() }) {
  const pl = card.players[p];
  const t = totals(card, p);
  const r = model.buildRound({
    id: roundId,
    assocId: pl.assocId,
    golferId: pl.golferId,
    gameId: card.game && card.game.assocId === pl.assocId ? card.game.id : null,
    date: card.date,
    course: { id: courseId, name: card.course.name },
    tee: { id: teeId, name: card.tee.name, rating: card.tee.rating, slope: card.tee.slope, par: card.tee.par },
    gross: t.gross,
    adjusted: t.adjusted,
    notes: (card.scoredBy === "caddie" ? "Scored hole by hole with The Marker, by a caddie" : "Scored hole by hole with The Marker")
      + (Array.isArray(pl.missed) && pl.missed.length ? `. Joined late: hole${pl.missed.length === 1 ? "" : "s"} ${pl.missed.slice().sort((a, b) => a - b).join(", ")} not played, counted at net par` : ""),
    enteredBy: uid,
    handicapIndexAtEntry: pl.index,
  });
  const out = {
    ...r,
    cardId: card.id,
    holes: card.order.slice().sort((a, b) => a - b).map((n) => {
      const s = pl.scores[n];
      return s === PICKED_UP ? "X" : s;
    }),
  };
  /* Each hole's par and stroke index as played (Willy, 25 Oct 2026), so The
     Scorecard can show the card read-only in History even after the course
     is corrected later. Only when the tee has all 18 holes. */
  const frozen = frozenHoles(card.tee);
  if (frozen) { out.holePar = frozen.holePar; out.holeSi = frozen.holeSi; }
  return out;
}

/* Hole 1 to 18: par, and stroke index (null when the tee has none). Null
   when the tee does not have 18 holes with a believable par each. */
export function frozenHoles(tee) {
  const holes = tee && Array.isArray(tee.holes) ? tee.holes : [];
  if (holes.length !== 18) return null;
  const holePar = holes.map((h) => Number(h && h.par));
  if (holePar.some((n) => !(Number.isInteger(n) && n >= 3 && n <= 6))) return null;
  const holeSi = holes.map((h) => {
    const n = Number(h && h.si);
    return Number.isInteger(n) && n >= 1 && n <= 18 ? n : null;
  });
  return { holePar, holeSi };
}

/* ---------------- following (1.1.0) ---------------- */

/* A followed card as the worker sends it ({ setup, scores }), as a card. */
export function liveCard(v) {
  const k = v.setup;
  const base = { course: k.course, tee: k.tee, order: k.order.map(Number), pos: 0,
    players: k.players.map((p) => ({ name: p.name, ch: p.ch, from: Number(p.from) || 0, scores: {} })) };
  const scores = v.scores || {};
  return { ...base, players: base.players.map((p, i) => ({ ...p,
    scores: Object.fromEntries(Object.entries(scores[String(i)] || {}).map(([n, s]) => [Number(n), s])) })) };
}

/* Places with ties ("T2"), for a list already sorted by `key`. */
function placed(list, key) {
  let shown = 0, last = null, at = 0;
  return list.map((r, i) => {
    const v = key(r);
    if (i === 0 || v !== last) { at = i + 1; last = v; }
    shown = at;
    const tied = list.filter((x) => key(x) === v).length > 1;
    return { ...r, place: `${tied ? "T" : ""}${shown}` };
  });
}

/* The game's leaderboard (option B, Willy 31 Oct 2026), from /follow/view of
 * a game code. Live: everyone in gross, best to par first (more holes played
 * first on a tie); golfers with no score yet last. Final (every card
 * finished): gross and net, like a Game in The Scorecard; net only for
 * golfers with a handicap who finished every hole. Each row says which card
 * and golfer it is, so a tap can open that card. */
export function gameBoard(view) {
  const rows = [];
  (view.cards || []).forEach((v, ci) => {
    let c;
    try { c = liveCard(v); } catch { return; }
    c.players.forEach((p, pi) => {
      const t = totals(c, pi);
      rows.push({ name: p.name, card: ci, player: pi, thru: t.done, holes: c.order.length,
        gross: t.gross, toPar: t.toPar, complete: t.complete, net: t.net, ch: p.ch == null ? null : p.ch,
        finished: v.status === "finished", posted: !!v.posted });
    });
  });
  const byName = (a, b) => a.name.localeCompare(b.name);
  const started = rows.filter((r) => r.thru > 0).sort((a, b) => a.toPar - b.toPar || b.thru - a.thru || byName(a, b));
  const waiting = rows.filter((r) => r.thru === 0).sort(byName).map((r) => ({ ...r, place: "" }));
  const live = [...placed(started, (r) => r.toPar), ...waiting];
  const done = rows.filter((r) => r.complete);
  const gross = placed(done.slice().sort((a, b) => a.gross - b.gross || byName(a, b)), (r) => r.gross);
  const netted = done.filter((r) => r.net != null);
  const net = placed(netted.slice().sort((a, b) => a.net - b.net || byName(a, b)), (r) => r.net);
  const unfinished = rows.filter((r) => !r.complete).sort(byName);
  return { live, gross, net, unfinished, final: !!view.finished && rows.length > 0 };
}
