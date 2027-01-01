// A group with nothing to read past: one pinned message, and no trace of a trip
// once it is over. Telegram deletes only what is younger than 48 hours, so the
// bot keeps the ids of what it posted and never the text.
//
// state.tidy:
//   sent — what the bot posted: { id, time, kind }. «map»: a live location;
//          «note»: an alarm, its reminder and its end, «is back»; it may go in the middle of a long
//          trip too, before it is two days old. «trip»: a plan, an SOS; it goes
//          only when the trip is over
//   back — the owner said «I'm back»: { time, name, told }; told: the id of the
//          message that said so to the group; no name: before 1.6.0
//   closedAt, cleanedAt — the end of the last trip cleaned, and when that was
//   del  — ids to delete, until Telegram took them
//   post — the post that stays: { id, time, text, pinned }
//   mails — ids of the device's messages found at the clean-up, for the second look
//   settled — an SOS older than this is history, though nothing was cleaned yet
//   old  — saved before 1.6.0, the feed not read since
//   rest — what it says after a trip: a copy of `back`, or { stop }
// The device's messages are posted by the mail handler, which must not write
// `state`: each has a KV key «sent:<id>» that expires by itself.

import { langOf, t } from "./i18n.js";
import { lastPlace } from "./plan.js";
import { sosOpen } from "./sos.js";
import { call, esc, formatTime } from "./telegram.js";
import { tripStopped } from "./track.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
export const SENT_PREFIX = "sent:";
const LIMIT = 48 * HOUR;
// An hour to spare for a run that fails.
const LAST_CALL = 47 * HOUR;
// A tap by mistake is undone by the next point or a new plan until then.
export const BACK_DELAY_MIN = 10;
// Tracking stopped and nobody said «I'm back».
const AFTER_STOP = 12 * HOUR;
// A live location is replaced at this age: with the longest gap between two
// points and the 12 hours after the stop it is still younger than 48 hours.
export const RENEW_AFTER = 30 * HOUR;
// The free plan allows 50 requests in a run.
const ONE_BY_ONE = 10;

const notModified = (err) => /not modified/i.test(err.description || "");
const isGone = (err) => /not found|can't be edited/i.test(err.description || "");

export function noteSent(state, id, time, kind) {
  if (!id) return;
  state.tidy ??= {};
  state.tidy.sent = [...(state.tidy.sent || []), { id, time, kind }];
}

export function queueDelete(state, ids) {
  state.tidy ??= {};
  const all = [...new Set([...(state.tidy.del || []), ...ids.filter(Boolean)])];
  state.tidy.del = all.length ? all : undefined;
}

// A message of the bot's own that has done its job before the trip is over.
export function deleteSent(state, ids) {
  queueDelete(state, ids);
  const left = (state.tidy.sent || []).filter((m) => !ids.includes(m.id));
  state.tidy.sent = left.length ? left : undefined;
}

// The guide is on the live location itself: it takes no text, but its buttons
// are text, and each opens the whole guide.
export function guideButtons(lang, stopped = false) {
  const url = t(lang, "guideUrl");
  const lines = stopped ? [t(lang, "liveStopped")] : t(lang, "liveButtons");
  return { inline_keyboard: [...lines, t(lang, "guideButton")].map((text) => [{ text, url }]) };
}

// Is there anything of a trip in the group that «I'm back» can end?
export function hasTrip(state) {
  const s = state.tidy || {};
  return Boolean(
    state.live ||
      state.tracking?.on ||
      state.livePins?.length ||
      s.sent?.some((m) => m.kind !== "note") ||
      s.rest?.stop ||
      sosOpen(state.sos, history(s)) ||
      (state.contact?.time || 0) > (s.cleanedAt || 0),
  );
}

export async function tidyUp(state, env, now, feedDue, fetchImpl) {
  state.tidy ??= {};
  const s = state.tidy;
  if (state.pinned) takeOldPost(state, now);
  if (s.old && feedDue && !state.feedDownSince) findOldBack(state, now);
  if (feedDue) await moveOver(state, env, fetchImpl);
  if (s.back && (state.plan || goesOn(state))) delete s.back;
  // The last place in the post (`stop`) stays until there is a map again.
  if (state.live || (inTrip(state) && !s.rest?.stop)) delete s.rest;
  dropOld(state, now);
  await lookAgain(state, env, now);
  if (isOver(state, now)) await clean(state, env, now, fetchImpl);
  else if (feedDue && !s.old) await keepPost(state, env, now, fetchImpl);
  await flushDeletes(state, env, fetchImpl);
}

// The trip goes on after «I'm back»: a newer point. A stop soon after it is the
// owner putting the device away; one much later ended a trip that had gone on.
function goesOn({ tracking: s, tidy }) {
  return Boolean(s && (s.on || (!s.over && s.time > tidy.back.time + HOUR)));
}

// A state saved before 1.6.0: the estimate was pinned in the group. Its message
// becomes the post that stays: an edit has no time limit, a deletion does.
function takeOldPost(state, now) {
  state.tidy.post = { id: state.pinned.messageId, time: 0, text: state.pinned.text, pinned: !state.pinned.unpinned };
  delete state.pinned;
  // As old as this run, `tracking` was made by it: that version had none.
  if (state.tracking.time < now) state.tidy.old = true;
}

// All a version before 1.6.0 kept of «I'm back» is that tracking is off, but not
// by a stop on the device. The feed tells: a stop has its id from there. Older
// than what is read of the feed, it counts as a stop: the last place stays.
function findOldBack(state, now) {
  const s = state.tracking;
  if (hasMap(state) && !state.plan && !s.on && !s.id && !s.gaveUp && !state.tidy.back) {
    if (now - s.time < LAST_CALL) state.tidy.back = { time: s.time };
    else s.id = "0";
  }
  if (!s.on && !s.gaveUp && !state.plan && now - s.time >= LAST_CALL) state.tidy.settled = s.time;
  delete state.tidy.old;
}

// … and the guide was a message of its own.
async function moveOver(state, env, fetchImpl) {
  const lang = langOf(env, state);
  if (state.live && state.live.face !== lang) {
    try {
      await call(
        env,
        "editMessageReplyMarkup",
        { chat_id: env.TELEGRAM_CHAT_ID, message_id: state.live.messageId, reply_markup: guideButtons(lang) },
        fetchImpl,
      );
    } catch (err) {
      if (!notModified(err)) {
        console.log(`live: buttons failed (${err.message})`);
        // A 400: the map is gone, or takes no buttons. Not asked again.
        if (err.status !== 400) return;
      }
    }
    state.live.face = lang;
  }
  if (state.guide) {
    const ids = [state.guide.messageId, ...(state.guide.old || [])];
    if (!(await unpinAll(env, ids, fetchImpl))) return;
    queueDelete(state, ids);
  }
  delete state.guide;
  delete state.guideFor;
}

// Before a deletion: what is too old to delete is at least not pinned. False:
// Telegram did not answer, try again.
async function unpinAll(env, ids, fetchImpl) {
  for (const id of ids) {
    const err = await tryCall(env, "unpinChatMessage", { message_id: id }, "tidy: unpin", fetchImpl);
    if (err && err.status !== 400) return false;
  }
  return true;
}

// An SOS from before this is over, cancelled or not.
const history = (s) => Math.max(s?.closedAt || 0, s?.settled || 0);
const inTrip = ({ live, plan, tracking }) => Boolean(live || plan || tracking?.on);
const hasMap = ({ live, livePins }) => Boolean(live || livePins?.length);
const alarmOpen = ({ plan, tracking }) => Boolean(plan?.alerted || plan?.deadlineAlerted || tracking?.alerted);

function dropOld(state, now) {
  const s = state.tidy;
  if (!s.sent) return;
  const quiet = !alarmOpen(state) && !sosOpen(state.sos, history(s));
  const left = [];
  for (const m of s.sent) {
    const age = now - m.time;
    if (m.kind === "note" && quiet && age >= LAST_CALL) queueDelete(state, [m.id]);
    else if (age < LIMIT) left.push(m);
  }
  s.sent = left.length ? left : undefined;
}

// «I'm back» settles an SOS that is gone from the feed, not one that is on. A day
// after its last sign, with the owner back, it is history: Garmin may never show
// the cancel. One that came after «I'm back» holds until it is said again.
export function sosHolds(state, now) {
  const { back } = state.tidy || {};
  return sosOpen(state.sos, Math.max(history(state.tidy), Math.min(now - 24 * HOUR, back?.time ?? now))) === "sos";
}

// Never while anybody may still need what is in the group: a plan, an alarm or
// an SOS is open, or the feed is down and a new point cannot be seen.
function isOver(state, now) {
  const s = state.tidy;
  if (state.plan || alarmOpen(state) || state.feedDownSince) return false;
  if (s.back) {
    return now - s.back.time >= BACK_DELAY_MIN * MINUTE && !sosHolds(state, now);
  }
  if (state.live || sosOpen(state.sos, history(s))) return false;
  if (!tripStopped(state) || state.tracking.time <= (s.closedAt || 0)) return false;
  return now - Math.max(state.tracking.time, state.contact?.time || 0) >= AFTER_STOP;
}

async function clean(state, env, now, fetchImpl) {
  const s = state.tidy;
  const end = s.back?.time ?? now;
  let mails;
  try {
    mails = await mailMessages(env.STATE);
  } catch (err) {
    console.log(`tidy: the messages were not listed (${err.message})`);
    return;
  }
  // The post first: after a stop without «I'm back» it holds the last place,
  // and nothing goes before the group has that.
  s.rest = s.back ? { ...s.back } : { stop: state.tracking.time };
  if (!(await writePost(state, env, now, fetchImpl))) {
    delete s.rest;
    return;
  }
  const maps = [state.live?.messageId, state.pinNext, ...(state.livePins || []), ...(state.stopping || [])];
  const last = state.live?.messageId || state.pinNext;
  for (const id of new Set(maps.filter(Boolean))) {
    const done = await unpinAll(env, [id], fetchImpl);
    // Should the trip go on after a clean-up cut short, its map is pinned anew.
    if (done || id === last) state.livePins = state.livePins?.filter((p) => p !== id);
    if (!done) return;
  }
  if (state.live) state.stopping = [...(state.stopping || []), state.live.messageId];
  const all = [...(s.sent || []), ...mails];
  // «Is back» goes too: the post, pinned, says the same with the time.
  const said = s.back?.told && s.post?.text === restBack(state, env) ? [s.back.told] : [];
  const gone = [...maps, ...said];
  queueDelete(state, [...gone, ...all.filter((m) => m.time < end).map((m) => m.id)]);
  // What came after «I'm back»: the group has not had time to read it. It goes
  // like an old alarm.
  const left = all.filter((m) => m.time >= end && !gone.includes(m.id)).map((m) => ({ ...m, kind: "note" }));
  s.sent = left.length ? left : undefined;
  state.live = null;
  state.pinNext = null;
  state.livePins = undefined;
  state.restartSince = null;
  state.rested = undefined;
  s.closedAt = s.back?.time ?? state.tracking.time;
  delete s.settled;
  s.cleanedAt = now;
  s.mails = mails.map((m) => m.id);
  if (state.tracking) state.tracking.over = true;
  delete s.back;
  console.log("tidy: the trip is over, the group is cleaned");
  await pinPost(state, env, fetchImpl);
}

async function mailMessages(kv) {
  const sent = [];
  let page = {};
  do {
    page = await kv.list({ prefix: SENT_PREFIX, cursor: page.cursor });
    for (const { name } of page.keys) {
      const mail = JSON.parse((await kv.get(name)) || "null");
      for (const id of mail?.ids || []) sent.push({ id, time: mail.time });
    }
  } while (page.cursor);
  return sent;
}

// KV may list a key a minute late: a message from the device that came right
// before the clean-up is looked for once more.
async function lookAgain(state, env, now) {
  const s = state.tidy;
  if (!s.mails || now - s.cleanedAt < 3 * MINUTE) return;
  try {
    // Later ones may belong to a new trip.
    const late = (await mailMessages(env.STATE)).filter((m) => !s.mails.includes(m.id) && m.time < s.cleanedAt + MINUTE);
    if (late.length) s.sent = [...(s.sent || []), ...late.map((m) => ({ ...m, kind: "note" }))];
    delete s.mails;
  } catch (err) {
    console.log(`tidy: the messages were not listed (${err.message})`);
  }
}

const timeIn = (env, lang) => (ms) => esc(formatTime(new Date(ms), env.TIME_ZONE || "UTC", lang));

function restBack(state, env) {
  const { rest } = state.tidy;
  const lang = langOf(env, state);
  return rest.name ? t(lang, "restBack", esc(rest.name), timeIn(env, lang)(rest.time)) : t(lang, "restPlain");
}

function postText(state, env, now) {
  const lang = langOf(env, state);
  const tz = env.TIME_ZONE || "UTC";
  const time = timeIn(env, lang);
  const { rest, back } = state.tidy;
  // Above all: never «all is well» over an SOS nobody cancelled.
  const settled = back ? Math.min(now - 24 * HOUR, back.time) : 0;
  const sos = sosOpen(state.sos, Math.max(history(state.tidy), rest?.time || 0, settled));
  if (sos) {
    const told = state.sos.told === "sos" || state.sos.told === sos;
    return [t(lang, "restSos"), told && t(lang, "restSosHelp"), rest?.stop && lastPlace(state.contact, tz, lang)]
      .filter(Boolean)
      .join("\n");
  }
  if (rest?.time) return restBack(state, env);
  if (rest?.stop) {
    const head = inTrip(state) ? t(lang, "restNoMap") : t(lang, "restStopped", time(rest.stop));
    return `${head}\n${lastPlace(state.contact, tz, lang)}`;
  }
  if (hasMap(state)) return t(lang, "restTrip");
  if (inTrip(state)) return t(lang, "restNoMap");
  return t(lang, "restPlain");
}

async function keepPost(state, env, now, fetchImpl) {
  const s = state.tidy;
  if (!(await writePost(state, env, now, fetchImpl))) return;
  await pinPost(state, env, fetchImpl);
  // In a trip the map is enough. An unpin alone is not: on 2026-12-31 Telegram
  // took one, and the post stayed pinned. One too old to delete stays as it is;
  // one without a time is from before 1.7.2, and only Telegram can tell.
  if (!s.post || s.post.pinned || !state.live || !state.livePins?.length || s.rest) return;
  if (now - (s.post.time ?? now) >= LAST_CALL) return;
  const failed = await tryCall(env, "deleteMessage", { message_id: s.post.id }, "post: delete", fetchImpl);
  if (!failed) delete s.post;
  else if (failed.status === 400) s.post.time = 0;
}

// True: the group has the post as it should read, or needs none now.
async function writePost(state, env, now, fetchImpl) {
  const s = state.tidy;
  const text = postText(state, env, now);
  if (s.post?.text === text) return true;
  const body = {
    chat_id: env.TELEGRAM_CHAT_ID,
    text,
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
  };
  if (s.post) {
    try {
      await call(env, "editMessageText", { ...body, message_id: s.post.id }, fetchImpl);
      s.post.text = text;
      return true;
    } catch (err) {
      if (notModified(err)) {
        s.post.text = text;
        return true;
      }
      if (!isGone(err)) {
        console.log(`post: edit failed (${err.message})`);
        return false;
      }
      console.log("post: it is gone");
      delete s.post;
    }
  }
  // In a trip the map says it all; the post comes when the trip is over.
  if (!s.rest && (inTrip(state) || hasMap(state))) return true;
  try {
    const sent = await call(env, "sendMessage", { ...body, disable_notification: true }, fetchImpl);
    s.post = { id: sent.message_id, time: now, text, pinned: false };
    console.log("post: sent");
    return true;
  } catch (err) {
    console.log(`post: send failed (${err.message})`);
    return false;
  }
}

// One pin at a time: the map in a trip, the post when there is no map.
async function pinPost(state, env, fetchImpl) {
  const { post } = state.tidy;
  if (!post) return;
  const want = !state.livePins?.length;
  if (post.pinned === want) return;
  const body = { message_id: post.id, ...(want ? { disable_notification: true } : {}) };
  const err = await tryCall(env, want ? "pinChatMessage" : "unpinChatMessage", body, "post: pin", fetchImpl);
  // A 400 to an unpin: it is not pinned any more.
  if (!err || (!want && err.status === 400)) post.pinned = want;
  else if (want && isGone(err)) delete state.tidy.post;
}

async function flushDeletes(state, env, fetchImpl) {
  const ids = state.tidy.del;
  if (!ids) return;
  const chat = env.TELEGRAM_CHAT_ID;
  let left = ids.slice(100);
  try {
    await call(env, "deleteMessages", { chat_id: chat, message_ids: ids.slice(0, 100) }, fetchImpl);
  } catch (err) {
    console.log(`tidy: delete failed (${err.message})`);
    left = ids;
    // One that cannot be deleted may hold up the others.
    if (err.status === 400) {
      left = ids.slice(ONE_BY_ONE);
      for (const id of ids.slice(0, ONE_BY_ONE)) {
        const failed = await tryCall(env, "deleteMessage", { message_id: id }, "tidy: delete", fetchImpl);
        if (failed && failed.status !== 400) left.push(id);
      }
    }
  }
  state.tidy.del = left.length ? left : undefined;
}

// Null when it worked, else the error, logged.
async function tryCall(env, method, body, what, fetchImpl) {
  try {
    await call(env, method, { chat_id: env.TELEGRAM_CHAT_ID, ...body }, fetchImpl);
    return null;
  } catch (err) {
    console.log(`${what} failed (${err.message})`);
    return err;
  }
}

// «… pinned a message»: a line for each pin of the bot. Only its own ones.
export async function dropPinLine(msg, env, fetchImpl) {
  if (!msg.pinned_message || String(msg.from?.id) !== env.TELEGRAM_BOT_TOKEN.split(":")[0]) return;
  await tryCall(env, "deleteMessage", { chat_id: msg.chat.id, message_id: msg.message_id }, "tidy: pin line", fetchImpl);
}
