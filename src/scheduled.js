// The cron run, every 5 minutes: read the MapShare feed, move the group's live
// location when a new point came, and keep the pinned spending estimate up to
// date. State lives in one KV key; it is written only when something changed.
//
// Logs say what happened (started, moved, stopped, edited, the feed's HTTP
// status), never a position.

import { classify, fetchFeed, isTrackingOff } from "./feed.js";
import { compute, count, formatEstimate, monthKey, monthStart, prices } from "./estimate.js";
import { call } from "./telegram.js";

export const STATE_KEY = "state";
const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
// Each run reads the last 6 hours: a point that reaches the feed late is still
// counted. Once a day the whole month is read again and replaces the count.
const WINDOW = 6 * 60 * MINUTE;
// Telegram: a live location that can be edited until it is stopped.
const LIVE_FOREVER = 0x7fffffff;

export async function loadState(kv) {
  const raw = await kv.get(STATE_KEY);
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

export async function runCron(env, now = Date.now(), fetchImpl = fetch) {
  if (!env.STATE || !env.MAPSHARE_NAME || !env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
    console.log("cron: not configured (STATE, MAPSHARE_NAME or the Telegram secrets are missing)");
    return;
  }
  const state = await loadState(env.STATE);
  const before = JSON.stringify(state);
  const p = prices(env);

  const month = monthKey(now);
  if (state.month !== month) {
    if (state.month) state.prev = { month: state.month, over: compute(count(state.ids), p).over };
    state.month = month;
    state.ids = {};
    state.fullAt = 0;
  }
  const start = monthStart(now);
  const full = now - (state.fullAt || 0) >= DAY;

  let events = null;
  try {
    events = await fetchFeed(env, full ? start : Math.max(start, now - WINDOW), fetchImpl);
    state.feedDownSince = null;
  } catch (err) {
    console.log(err.message);
    state.feedDownSince ??= now;
  }

  if (events) {
    const ids = full ? {} : { ...state.ids };
    const unknown = new Set();
    for (const e of events) {
      if (e.time < start) continue;
      const kind = classify(e.event);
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
  }

  await updateLive(state, events, env, now, fetchImpl);
  await updatePinned(state, env, fetchImpl);

  if (JSON.stringify(state) !== before) await env.STATE.put(STATE_KEY, JSON.stringify(state));
}

function stopAfter(env) {
  const n = Number.parseFloat(env.LIVE_STOP_AFTER_MIN);
  return (Number.isFinite(n) && n > 0 ? n : 60) * MINUTE;
}

const notModified = (err) => /not modified/i.test(err.description || "");

export async function updateLive(state, events, env, now, fetchImpl) {
  const chat = env.TELEGRAM_CHAT_ID;
  const fresh = (events || []).filter((e) => e.time > (state.seen || 0));
  const newest = fresh.filter((e) => e.fix && e.lat !== null && e.lon !== null && !e.emergency).at(-1);
  const last = fresh.at(-1);
  const off = Boolean(last && isTrackingOff(last.event));
  let done = true;

  if (state.live && newest) {
    try {
      await call(
        env,
        "editMessageLiveLocation",
        { chat_id: chat, message_id: state.live.messageId, latitude: newest.lat, longitude: newest.lon },
        fetchImpl,
      );
      state.live.time = newest.time;
      console.log("live: moved");
    } catch (err) {
      if (notModified(err)) {
        state.live.time = newest.time;
      } else {
        console.log(`live: edit failed (${err.message}); starting a new one`);
        await stopLive(state, env, fetchImpl);
        done = await startLive(state, newest, env, fetchImpl, true);
      }
    }
  } else if (!state.live && newest && !off) {
    // Only a recent track point opens a live location; a lone message has its
    // own pin.
    const tracking = fresh.some((e) => classify(e.event) === "track" && now - e.time < stopAfter(env));
    if (tracking) done = await startLive(state, newest, env, fetchImpl, false);
  }

  if (state.live && (off || now - state.live.time >= stopAfter(env))) {
    await stopLive(state, env, fetchImpl);
    console.log(`live: stopped (${off ? "tracking turned off" : "no new point"})`);
  }
  // A failed send leaves the points unseen: the next run tries again.
  if (done && last) state.seen = last.time;
}

async function startLive(state, point, env, fetchImpl, silent) {
  try {
    const sent = await call(
      env,
      "sendLocation",
      {
        chat_id: env.TELEGRAM_CHAT_ID,
        latitude: point.lat,
        longitude: point.lon,
        live_period: LIVE_FOREVER,
        // The start of a trip rings once; a restart after a failed edit is silent.
        disable_notification: silent,
      },
      fetchImpl,
    );
    state.live = { messageId: sent.message_id, time: point.time };
    console.log(silent ? "live: restarted" : "live: started");
    return true;
  } catch (err) {
    console.log(`live: start failed (${err.message})`);
    return false;
  }
}

async function stopLive(state, env, fetchImpl) {
  const id = state.live?.messageId;
  state.live = null;
  if (!id) return;
  try {
    await call(env, "stopMessageLiveLocation", { chat_id: env.TELEGRAM_CHAT_ID, message_id: id }, fetchImpl);
  } catch (err) {
    // Already stopped or deleted: nothing left to do.
    console.log(`live: stop failed (${err.message})`);
  }
}

// One pinned message, edited in place: an edit makes no notification.
export async function updatePinned(state, env, fetchImpl) {
  const chat = env.TELEGRAM_CHAT_ID;
  const text = formatEstimate({
    month: state.month,
    counts: count(state.ids),
    p: prices(env),
    prev: state.prev,
    feedDownSince: state.feedDownSince,
    timeZone: env.TIME_ZONE || "UTC",
  });
  if (state.pinned?.text === text) return;

  if (state.pinned) {
    try {
      await call(
        env,
        "editMessageText",
        {
          chat_id: chat,
          message_id: state.pinned.messageId,
          text,
          parse_mode: "HTML",
          link_preview_options: { is_disabled: true },
        },
        fetchImpl,
      );
      state.pinned.text = text;
      console.log("estimate: edited");
      return;
    } catch (err) {
      if (notModified(err)) {
        state.pinned.text = text;
        return;
      }
      // Only a message that is gone gets replaced; anything else is tried
      // again next run rather than flooding the group with copies.
      if (!/not found|can't be edited/i.test(err.description || "")) {
        console.log(`estimate: edit failed (${err.message})`);
        return;
      }
      console.log("estimate: the pinned message is gone; sending a new one");
    }
  }

  let sent;
  try {
    sent = await call(
      env,
      "sendMessage",
      {
        chat_id: chat,
        text,
        parse_mode: "HTML",
        disable_notification: true,
        link_preview_options: { is_disabled: true },
      },
      fetchImpl,
    );
  } catch (err) {
    console.log(`estimate: send failed (${err.message})`);
    return;
  }
  state.pinned = { messageId: sent.message_id, text };
  try {
    await call(
      env,
      "pinChatMessage",
      { chat_id: chat, message_id: sent.message_id, disable_notification: true },
      fetchImpl,
    );
    console.log("estimate: sent and pinned");
  } catch (err) {
    // The bot needs the «Pin messages» right in the group.
    console.log(`estimate: sent, pin failed (${err.message})`);
  }
}
