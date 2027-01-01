// The cron run, every minute: read the owner's messages to the bot and watch
// the trip plan and the track for silence; every 5 minutes also read the
// MapShare feed, pass on an SOS, move the group's live location when a new
// point came, clean the group after a trip, and keep the spending estimate up to
// date. State lives in one KV key; it is written only when something changed.
//
// Logs say what happened (started, moved, stopped, edited, alerted, the feed's
// HTTP status), never a position or a text.

import { postAlarm, remind } from "./alarm.js";
import { ownerId, toGroup, pollUpdates } from "./bot.js";
import { byId, checkinTexts, fetchFeed, isToggle, kindOf, trackingState } from "./feed.js";
import { compute, count, formatEstimate, monthKey, monthStart, prices } from "./estimate.js";
import { langOf, t } from "./i18n.js";
import { reportAlive } from "./heartbeat.js";
import { STATE_KEY, loadState, withState } from "./memory.js";
import { formatDuration, planSteps } from "./plan.js";
import { sendRoute } from "./route.js";
import { noteSos, watchSos } from "./sos.js";
import { call } from "./telegram.js";
import { RENEW_AFTER, guideButtons, noteSent, queueDelete, tidyUp } from "./tidy.js";
import { feedIsDown, noteTracking, stoppedOnDevice, trackLimit, watchPlace, watchTrack } from "./track.js";

export { STATE_KEY, loadState };
// Written by the mail handler: the month's messages and check-ins, counted
// from the mail Garmin sends (the feed sees only what was sent to MapShare).
export const mailKey = (ms) => `mail:${monthKey(ms)}`;
// Written by the mail handler: the time and position of the last mail it
// delivered. A key of its own, so the two handlers never overwrite each other.
export const HEARD_KEY = "heard";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
// Each run reads the last 48 hours: a point, a stop or an SOS that reaches the
// feed late is still seen. Once a day the whole month is read again and
// replaces the count.
const WINDOW = 48 * 60 * MINUTE;
const AHEAD = 10 * MINUTE;
// Telegram: a live location that can be edited until it is stopped.
const LIVE_FOREVER = 0x7fffffff;

export async function runCron(env, now = Date.now(), fetchImpl = fetch) {
  if (!env.STATE || !env.MAPSHARE_NAME || !env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
    console.log("cron: not configured (STATE, MAPSHARE_NAME or the Telegram secrets are missing)");
    return;
  }
  let alive = null;
  await withState(env.STATE, now, async (state) => {
    if (await step(state, env, now, fetchImpl)) alive = state;
  });
  // Last of all, after the state is saved. Not healthy: Telegram gave no updates,
  // or did not take an alarm or a reminder.
  if (alive) await reportAlive(alive, env, now, fetchImpl);
}

// True: the bot did its job, and it is time to report that.
async function step(state, env, now, fetchImpl) {
  // Every minute: the owner's messages to the bot.
  let healthy = await pollUpdates(state, env, now, fetchImpl);

  // Every 5 minutes (and on the first run): the feed, the counts, the estimate.
  const feedDue = new Date(now).getUTCMinutes() % 5 === 0 || !state.month;
  const events = feedDue ? await readFeed(state, env, now, fetchImpl) : null;

  mergeContact(state, events, await readHeard(env.STATE));
  noteTracking(state, events, now);
  // Before anything else that talks to Telegram about the feed.
  noteSos(state, events, now);
  healthy = (await postAll(state, "sos", () => watchSos(state, env), env, now, fetchImpl)) && healthy;
  await updateLive(state, events, env, now, fetchImpl);
  healthy = (await postWatch(state, env, now, fetchImpl)) && healthy;
  healthy = (await remind(state, env, now, fetchImpl)) && healthy;
  await tellFeedDown(state, env, now, fetchImpl);
  // Before the estimate: a state saved before 1.6.0 is moved over there.
  await tidyUp(state, env, now, feedDue, fetchImpl);
  if (feedDue) await updateEstimate(state, env, fetchImpl);
  if (events) await sendRoute(state, events, env, now, fetchImpl);
  return feedDue && healthy;
}

// Points do not leave the map: an empty answer while the last one must still be
// in it is an outage. The alarm would take it for the device's silence.
function notGone(events, state, now) {
  if (!events.length && state.seen > now - WINDOW) throw new Error("feed: HTTP 200, but the points are gone");
}

async function readFeed(state, env, now, fetchImpl) {
  const p = prices(env);
  const month = monthKey(now);
  const start = monthStart(now);
  const texts = checkinTexts(env);
  if (state.month !== month) {
    if (state.month) {
      // The old month is read once more in full, so points sent after the
      // last run before midnight are in its total. Until that read works the
      // rollover waits.
      const prevStart = monthStart(start - 1);
      let old;
      try {
        old = await fetchFeed(env, prevStart, fetchImpl, start);
        notGone(old, state, now);
      } catch (err) {
        console.log(err.message);
        state.feedDownSince ??= now;
        return null;
      }
      const ids = {};
      for (const e of old) if (e.time >= prevStart && e.time < start) ids[e.id] = kindOf(e, texts);
      // Still nothing: the map's history was cleared, and what was counted stands.
      const c = { ...count(old.length ? ids : state.ids || {}), ...(await readMail(env.STATE, prevStart)) };
      state.prev = { month: state.month, over: compute(c, p).over };
      console.log(`feed: ${state.month} closed: track ${c.track}, message ${c.message}, checkin ${c.checkin}`);
    }
    state.month = month;
    state.ids = {};
    state.fullAt = 0;
  }
  const full = now - (state.fullAt || 0) >= DAY;

  // The window reaches back over an outage and over the start of the month:
  // «tracking turned off» sent then must not be missed. Only this month's
  // events are counted.
  const since = (state.feedDownSince || now) - WINDOW;
  let events;
  try {
    events = await fetchFeed(env, full ? Math.min(start, since) : since, fetchImpl);
    notGone(events, state, now);
    // A wrong clock must not put the alarm off.
    events = events.filter((e) => e.time <= now + AHEAD);
    state.feedDownSince = null;
  } catch (err) {
    console.log(err.message);
    state.feedDownSince ??= now;
    return null;
  }

  const ids = full ? {} : { ...state.ids };
  const unknown = new Set();
  for (const e of events) {
    if (e.time < start) continue;
    const kind = kindOf(e, texts);
    if (kind === "unknown") unknown.add(e.event);
    ids[e.id] = kind;
  }
  state.ids = ids;
  if (full) {
    state.fullAt = now;
    const c = count(ids);
    console.log(
      `feed: month recount: track ${c.track}, message ${c.message}, checkin ${c.checkin}, free ${c.free}, unknown ${c.unknown}`,
    );
  }
  // Event names are Garmin's types, not content: safe to log, and the way to
  // learn a new one.
  if (unknown.size) console.log(`feed: unknown event types ${JSON.stringify([...unknown])}`);
  return events;
}

// The newest sign of life — any feed event, or a mail the Worker delivered —
// and the newest position. Kept for the silence watch's alert.
export function mergeContact(state, events, heard) {
  let c = state.contact ? { ...state.contact } : null;
  const consider = (time, lat, lon) => {
    if (!Number.isFinite(time)) return;
    if (!c) c = { time, lat: null, lon: null, placeTime: null };
    if (time > c.time) c.time = time;
    if (lat !== null && lat !== undefined && lon !== null && lon !== undefined && time >= (c.placeTime || 0)) {
      c.lat = lat;
      c.lon = lon;
      c.placeTime = time;
    }
  };
  for (const e of events || []) consider(e.time, e.fix ? e.lat : null, e.fix ? e.lon : null);
  if (heard) consider(heard.time, heard.lat, heard.lon);
  if (c) state.contact = c;
}

// Messages and check-ins come from the mail, track points from the feed.
async function readMail(kv, ms) {
  try {
    const m = JSON.parse((await kv.get(mailKey(ms))) || "null");
    return { message: m?.message || 0, checkin: m?.checkin || 0 };
  } catch {
    return { message: 0, checkin: 0 };
  }
}

async function readHeard(kv) {
  try {
    const raw = await kv.get(HEARD_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

// False: the group did not get what it had to hear.
async function postWatch(state, env, now, fetchImpl) {
  const told = state.plan?.alerted;
  if (!(await postAll(state, "plan", () => planSteps(state, env, now), env, now, fetchImpl))) return false;
  const planBack = Boolean(told && !state.plan?.alerted);
  if (!(await postAll(state, "tracking", () => watchTrack(state, env, now, planBack), env, now, fetchImpl))) return false;
  return postAll(state, "place", () => watchPlace(state, env), env, now, fetchImpl);
}

// Posts what a watch has to say. Not sent: the watch's state is put back to where
// it was after the last message that went out, and it tries again next minute.
async function postAll(state, key, watch, env, now, fetchImpl) {
  // … and with it the place the group was told.
  const kept = () => JSON.stringify([state[key] ?? null, state.place]);
  let snapshot = kept();
  for (const m of watch()) {
    try {
      const kind = key === "sos" ? "trip" : "note";
      if (m.alarm) await postAlarm(state, env, m, now, kind, fetchImpl);
      else await toGroup(state, env, m.text, { silent: m.silent, now, kind }, fetchImpl);
      console.log(m.log);
      snapshot = kept();
    } catch (err) {
      console.log(`${m.log} failed (${err.message})`);
      const [was, place] = JSON.parse(snapshot);
      state[key] = was;
      state.place = place ?? undefined;
      return false;
    }
  }
  return true;
}

// With the track on and its alarm set, the group hears that the bot cannot check
// (track.js). Otherwise nobody would: with no track on — the feed died before the start, the access code changed — the
// bot cannot see a start either: the owner has to know before setting off.
async function tellFeedDown(state, env, now, fetchImpl) {
  const owner = ownerId(env, state);
  if (!owner) return;
  const lang = langOf(env, state);
  const down = feedIsDown(state, now);
  if (down === Boolean(state.feedTold) || (down && state.tracking?.on && trackLimit(env, state.plan))) return;
  // An outage goes on: the first failed reading of a new one is not «back».
  if (!down && state.feedDownSince) return;
  const text = down ? t(lang, "ownerFeedDown", formatDuration(now - state.feedDownSince, lang)) : t(lang, "ownerFeedBack");
  try {
    await call(
      env,
      "sendMessage",
      { chat_id: Number(owner), text, parse_mode: "HTML", disable_notification: true },
      fetchImpl,
    );
    state.feedTold = down || undefined;
    console.log(down ? "feed: the owner was told it is down" : "feed: the owner was told it is back");
  } catch (err) {
    console.log(`feed: the owner was not told (${err.message})`);
  }
}

function stopAfter(env) {
  const n = Number.parseFloat(env.LIVE_STOP_AFTER_MIN);
  return (Number.isFinite(n) && n > 0 ? n : 180) * MINUTE;
}

const notModified = (err) => /not modified/i.test(err.description || "");

export async function updateLive(state, events, env, now, fetchImpl) {
  const chat = env.TELEGRAM_CHAT_ID;
  // Two events can carry one time (a stop and a new start): the id tells which
  // of them has been seen. Without an id (a state saved before 1.5.0) only the
  // button counts: a point seen then is not a new trip.
  const fresh = (events || []).filter(
    (e) =>
      e.time > (state.seen || 0) || (e.time === state.seen && (state.seenId ? byId(e.id, state.seenId) > 0 : isToggle(e.event))),
  );
  const newest = fresh.filter((e) => e.fix && e.lat !== null && e.lon !== null).at(-1);
  const last = fresh.at(-1);
  // Tracking is off when the newest event that says anything about tracking
  // says so; a text sent after it does not count. A stop that came late may be
  // older than an event already seen: all events count here, not the fresh ones.
  const off =
    (events || []).map((e) => trackingState(e.event)).filter(Boolean).at(-1) === "off" || stoppedOnDevice(state);
  // Stop or Start pressed: the rest is over, also with no fix to show.
  if (off || fresh.some((e) => isToggle(e.event))) state.rested = undefined;
  await flushStops(state, env, fetchImpl);
  let done = true;

  if (state.live) state.live.since ??= state.live.time;
  let renewed = false;
  if (state.live && newest && !off && now - state.live.since >= RENEW_AFTER) {
    // Telegram deletes nothing older than 48 hours: on a long trip a new map
    // takes over in time, silently. If it cannot be sent, the old one moves on.
    const old = state.live.messageId;
    renewed = await startLive(state, newest, env, now, fetchImpl, true);
    if (renewed) {
      state.stopping = [...(state.stopping || []), old];
      await flushStops(state, env, fetchImpl);
    }
  }
  if (state.live && newest && !renewed) {
    const lang = langOf(env, state);
    try {
      // An edit without the buttons takes them away.
      await callWithButtons(
        env,
        "editMessageLiveLocation",
        { chat_id: chat, message_id: state.live.messageId, latitude: newest.lat, longitude: newest.lon },
        guideButtons(lang),
        fetchImpl,
      );
      state.live.time = newest.time;
      state.live.face = lang;
      console.log("live: moved");
    } catch (err) {
      if (notModified(err)) {
        state.live.time = newest.time;
      } else {
        console.log(`live: edit failed (${err.message}); starting a new one`);
        await stopLive(state, env, fetchImpl);
        // A replacement is silent, also when its send has to be retried.
        state.restartSince = newest.time;
        done = await startLive(state, newest, env, now, fetchImpl, true);
      }
    }
  } else if (!state.live && newest && !off) {
    // Any recent sign that tracking is on opens a live location: a device that
    // is not moving may send no track point for hours after the start. A lone
    // message has its own pin.
    // A point sent before «I'm back» and read after it opens nothing.
    const ended = Math.max(state.tidy?.closedAt || 0, state.tidy?.back?.time || 0);
    const tracking = fresh.some((e) => trackingState(e.event) === "on" && e.time > ended && now - e.time < stopAfter(env));
    // A replacement whose send failed is retried silently, while that trip lasts.
    const retry = now - (state.restartSince || 0) < stopAfter(env);
    // So is one that was closed at a rest: the trip goes on.
    const silent = retry || Boolean(state.rested);
    if (tracking || (retry && state.tracking?.on)) {
      done = (await startLive(state, newest, env, now, fetchImpl, silent)) && done;
    }
  }

  if (state.live && (off || now - state.live.time >= stopAfter(env))) {
    await stopLive(state, env, fetchImpl);
    state.rested = off ? undefined : true;
    console.log(`live: stopped (${off ? "tracking turned off" : "no new point"})`);
  }
  // With the feed's runs, every 5 minutes: a pin that failed is tried again.
  if (events) await pinLive(state, env, fetchImpl);
  // A failed send leaves the points unseen: the next run tries again.
  if (done && last) {
    if (last.time > (state.seen || 0)) state.seenId = undefined;
    state.seen = last.time;
    for (const e of fresh) {
      if (e.time === last.time && (!state.seenId || byId(e.id, state.seenId) > 0)) state.seenId = e.id;
    }
  }
}

// The buttons must never cost the group its map: refused, it goes without them.
async function callWithButtons(env, method, body, buttons, fetchImpl) {
  try {
    return await call(env, method, { ...body, reply_markup: buttons }, fetchImpl);
  } catch (err) {
    if (notModified(err) || !/button|markup|url/i.test(err.description || "")) throw err;
    console.log(`live: buttons refused (${err.message})`);
    return call(env, method, body, fetchImpl);
  }
}

async function startLive(state, point, env, now, fetchImpl, silent) {
  const lang = langOf(env, state);
  const body = {
    chat_id: env.TELEGRAM_CHAT_ID,
    latitude: point.lat,
    longitude: point.lon,
    live_period: LIVE_FOREVER,
    // The start of a trip rings once; a restart after a failed edit is silent.
    disable_notification: silent,
  };
  try {
    const sent = await callWithButtons(env, "sendLocation", body, guideButtons(lang), fetchImpl);
    state.live = { messageId: sent.message_id, time: point.time, since: now, face: lang };
    noteSent(state, sent.message_id, now, "map");
    state.pinNext = sent.message_id;
    state.restartSince = null;
    state.rested = undefined;
    console.log(silent ? "live: restarted" : "live: started");
    return true;
  } catch (err) {
    console.log(`live: start failed (${err.message})`);
    return false;
  }
}

// The newest live location is pinned, silently; the ones before it are unpinned
// and deleted only then, so the last place stays at hand until there is a new one.
// `livePins`: the live locations this Worker has pinned; `pinNext`: the one to
// pin. It outlives `live`, so a pin or an unpin that failed is tried again
// after the trip too.
async function pinLive(state, env, fetchImpl) {
  const id = state.live?.messageId || state.pinNext;
  if (!id) return;
  const pins = [...(state.livePins || [])];
  if (!pins.includes(id)) {
    try {
      await call(
        env,
        "pinChatMessage",
        { chat_id: env.TELEGRAM_CHAT_ID, message_id: id, disable_notification: true },
        fetchImpl,
      );
    } catch (err) {
      // The bot needs the «Pin messages» right in the group.
      console.log(`live: pin failed (${err.message})`);
      // Deleted in the group after the trip: nothing left to pin.
      if (!state.live && /not found/i.test(err.description || "")) state.pinNext = null;
      return;
    }
    pins.push(id);
    console.log("live: pinned");
  }
  const left = [];
  for (const old of pins) {
    if (old === id) continue;
    try {
      await call(env, "unpinChatMessage", { chat_id: env.TELEGRAM_CHAT_ID, message_id: old }, fetchImpl);
    } catch (err) {
      console.log(`live: unpin failed (${err.message})`);
      // A 400: already unpinned or deleted.
      if (err.status !== 400) left.push(old);
    }
  }
  state.livePins = [...left, id];
  const old = (state.tidy?.sent || []).filter((m) => m.kind === "map" && m.id !== id).map((m) => m.id);
  queueDelete(state, [...old, ...pins.filter((p) => p !== id)]);
  if (old.length) state.tidy.sent = state.tidy.sent.filter((m) => !old.includes(m.id));
}

const MAX_STOPS = 5;

// A live location leaves the live slot at once (so a new one can start) and
// waits in `stopping` until Telegram confirms the stop. Live locations never
// expire on their own, so an id is dropped only when Telegram stopped it or
// says it cannot be stopped (a 400: already stopped or deleted).
async function stopLive(state, env, fetchImpl) {
  const id = state.live?.messageId;
  state.live = null;
  if (!id) return;
  state.stopping = [...(state.stopping || []), id];
  if (state.stopping.length > MAX_STOPS) {
    console.log(`live: ${state.stopping.length - MAX_STOPS} unstopped live location(s) given up`);
    state.stopping = state.stopping.slice(-MAX_STOPS);
  }
  await flushStops(state, env, fetchImpl);
}

async function flushStops(state, env, fetchImpl) {
  if (!state.stopping?.length) return;
  const left = [];
  const buttons = guideButtons(langOf(env, state), true);
  for (const id of state.stopping) {
    try {
      await callWithButtons(env, "stopMessageLiveLocation", { chat_id: env.TELEGRAM_CHAT_ID, message_id: id }, buttons, fetchImpl);
    } catch (err) {
      console.log(`live: stop failed (${err.message})`);
      if (err.status !== 400) left.push(id);
    }
  }
  state.stopping = left.length ? left : undefined;
}

// The month's estimate: one message in the owner's private chat, pinned there
// and edited in place, which makes no notification. The group has no use for it.
export async function updateEstimate(state, env, fetchImpl) {
  const chat = Number(ownerId(env, state));
  if (!chat) return;
  const text = formatEstimate({
    month: state.month,
    counts: { ...count(state.ids), ...(await readMail(env.STATE, Date.parse(`${state.month}-01T00:00:00Z`))) },
    p: prices(env),
    prev: state.prev,
    feedDownSince: state.feedDownSince,
    timeZone: env.TIME_ZONE || "UTC",
    // A new language edits the pinned message in place, like a new number.
    lang: langOf(env, state),
  });
  // A message sent but not pinned is pinned later, without sending another one.
  if (state.estimate?.unpinned) await pinEstimate(state, env, chat, fetchImpl);
  if (state.estimate?.text === text) return;

  const body = { chat_id: chat, text, parse_mode: "HTML", link_preview_options: { is_disabled: true } };
  if (state.estimate) {
    try {
      await call(env, "editMessageText", { ...body, message_id: state.estimate.messageId }, fetchImpl);
      state.estimate.text = text;
      console.log("estimate: edited");
      return;
    } catch (err) {
      if (notModified(err)) {
        state.estimate.text = text;
        return;
      }
      // Only a message that is gone gets replaced; anything else is tried
      // again next run rather than flooding the chat with copies.
      if (!/not found|can't be edited/i.test(err.description || "")) {
        console.log(`estimate: edit failed (${err.message})`);
        return;
      }
      console.log("estimate: the pinned message is gone; sending a new one");
    }
  }

  let sent;
  try {
    sent = await call(env, "sendMessage", { ...body, disable_notification: true }, fetchImpl);
  } catch (err) {
    console.log(`estimate: send failed (${err.message})`);
    return;
  }
  state.estimate = { messageId: sent.message_id, text, unpinned: true };
  console.log("estimate: sent");
  await pinEstimate(state, env, chat, fetchImpl);
}

async function pinEstimate(state, env, chat, fetchImpl) {
  try {
    await call(
      env,
      "pinChatMessage",
      { chat_id: chat, message_id: state.estimate.messageId, disable_notification: true },
      fetchImpl,
    );
    delete state.estimate.unpinned;
    console.log("estimate: pinned");
  } catch (err) {
    console.log(`estimate: pin failed (${err.message})`);
  }
}
