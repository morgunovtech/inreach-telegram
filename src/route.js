// The rough track of a trip, for the owner alone: tracking is off, and a quarter
// of an hour later the bot sends a GPX of the points that went by satellite to
// the private chat. The detailed recording stays on the device and comes by
// cable only (github.com/morgunovtech/inreach-usb can send it to the same chat).
//
// state.route — times only, never a position; the points are read from the feed
// when the track is sent:
//   closed — the end of the last trip dealt with: what is older starts nothing
//   from   — the first sign that tracking is on after that
//   last   — the newest such sign: where a trip ends when its stop never came
//   since  — the track is being sent since then (Telegram or the feed refuses)

import { ownerId } from "./bot.js";
import { fetchFeed, isToggle, trackingState } from "./feed.js";
import { langOf, t } from "./i18n.js";
import { call, esc, inZone, sendFile } from "./telegram.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
// Late points arrive, and a stop at a rest is undone by the next start.
const SETTLE = 15 * MINUTE;
const GIVE_UP = 24 * HOUR;
// What a reading of the feed always covers (src/scheduled.js), with an hour to spare.
const COVERED = 47 * HOUR;

// The trip that is over and not sent yet, as { from, end }, or null. Walks the
// events from the oldest: a reading repeats the ones before it.
function finished(state, events, now) {
  const r = (state.route ??= { closed: now - COVERED });
  let from = r.from ?? null;
  let last = r.last ?? null;
  let end = null;
  for (const e of events) {
    const says = trackingState(e.event);
    if (!says || e.time <= r.closed) continue;
    if (says === "off") {
      if (from !== null) end = e.time;
      continue;
    }
    // Start pressed with no stop before it: the battery died, say.
    if (from !== null && end === null && isToggle(e.event)) end = last;
    if (end !== null && e.time - end > SETTLE) {
      r.from = from; // a later reading may not reach back to it
      return { from, end };
    }
    end = null;
    from = Math.min(from ?? e.time, e.time);
    last = e.time;
  }
  if (from === null) return null;
  r.from = from;
  r.last = Math.max(last, r.last || 0);
  const s = state.tracking;
  // «I'm back» with the track still on, and a watch that ended after a week of silence.
  if (end === null && s?.over && s.time > r.last) end = s.time;
  if (end === null && s?.gaveUp) end = r.last;
  return end !== null && now - end >= SETTLE ? { from, end } : null;
}

// Called when the feed has just been read. Whatever fails here waits for the
// next reading and never holds up an alarm.
export async function sendRoute(state, events, env, now, fetchImpl) {
  const trip = finished(state, events, now);
  if (!trip) {
    // A start that came late has undone the end the tries were for.
    delete state.route.since;
    return;
  }
  const owner = Number(ownerId(env, state));
  const since = (state.route.since ??= now);
  let done = !owner || now - since > GIVE_UP;
  if (done) console.log(`route: not sent (${owner ? "a day of tries" : "no owner"})`);
  else done = await trySend(state, trip, events, owner, env, now, fetchImpl);
  if (done) state.route = { closed: trip.end };
}

// True: sent, or there is no point in trying again.
async function trySend(state, { from, end }, events, owner, env, now, fetchImpl) {
  const lang = langOf(env, state);
  const tz = env.TIME_ZONE || "UTC";
  try {
    const all = from >= now - COVERED ? events : await fetchFeed(env, from, fetchImpl, end + MINUTE);
    if (!all.length) throw new Error("feed: HTTP 200, but the points are gone");
    const points = all.filter((e) => e.time >= from && e.time <= end && e.fix && e.lat !== null && e.lon !== null);
    const enough = points.length > 1;
    const caption = [
      `🥾 <b>${esc(t(lang, "routeTitle", when(from, end, tz, lang)))}</b>`,
      enough ? t(lang, "routeDraft", points.length) : t(lang, "routeNoDraft"),
      env.DETAILED_BY_USB === "1" && t(lang, "routeDetailed"),
    ].filter(Boolean).join("\n");
    if (enough) {
      const name = fileName(from, tz);
      await sendFile(
        env,
        { chatId: owner, name: `${name}.gpx`, type: "application/gpx+xml", text: gpx(points, name), caption },
        fetchImpl,
      );
    } else {
      await call(env, "sendMessage", { chat_id: owner, text: caption, parse_mode: "HTML" }, fetchImpl);
    }
    console.log(enough ? "route: sent" : "route: too few points, the owner was told");
    return true;
  } catch (err) {
    console.log(`route: not sent (${err.message})`);
    // The same file will be refused again.
    return err.status === 400 || err.status === 403;
  }
}

// «13 декабря, 10:00–19:30», or with both dates.
function when(from, end, tz, lang) {
  const day = (ms) => inZone(ms, { day: "numeric", month: "long" }, tz, t(lang, "locale"));
  const time = (ms) => inZone(ms, { hour: "2-digit", minute: "2-digit" }, tz, t(lang, "locale"));
  const start = `${day(from)}, ${time(from)}`;
  return day(from) === day(end) ? `${start}–${time(end)}` : `${start} – ${day(end)}, ${time(end)}`;
}

// inreach-2026-12-13-1000: Swedish writes a date as the file name needs it.
function fileName(ms, tz) {
  const date = inZone(ms, { dateStyle: "short" }, tz, "sv-SE");
  const time = inZone(ms, { hour: "2-digit", minute: "2-digit" }, tz, "sv-SE");
  return `inreach-${date}-${time.replace(":", "")}`;
}

export function gpx(points, name) {
  const lines = points.map(({ time, lat, lon }) => {
    const iso = new Date(time).toISOString().replace(/\.\d+Z$/, "Z");
    return `<trkpt lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}"><time>${iso}</time></trkpt>`;
  });
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="inreach-telegram" xmlns="http://www.topografix.com/GPX/1/1">',
    `<trk><name>${esc(name)}</name><trkseg>`,
    ...lines,
    "</trkseg></trk>",
    "</gpx>",
    "",
  ].join("\n");
}
