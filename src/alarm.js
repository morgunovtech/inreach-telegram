// A loud alarm comes again until somebody answers it. One notification at night
// is easily slept through, so each alarm has a button, «I see it», and while
// nobody has pressed it the group gets a loud reminder every ALARM_REPEAT_MIN
// minutes, for a day. There is one reminder at a time: the new one replaces the
// old one. A press ends it, and the alarm shows the name of whoever pressed.
//
// The Worker reads presses with getUpdates once a minute, so the answer comes
// within a minute, too late for Telegram's own confirmation of a press.
//
// state.ring, while an alarm's button is open:
//   alarms — { id, key, at }: the message, which alarm it is (isOpen below) and
//            when it went out;
//            `seen`: when it was pressed, if Telegram did not take the name yet;
//            `over`: the alarm has ended, the button is still to be removed
//   at     — when the newest alarm or the last reminder went out
//   last   — the reminder's id
// The name of whoever pressed is in the group only: never here or in a log.

import { langOf, t } from "./i18n.js";
import { formatDuration } from "./plan.js";
import { sosOpen } from "./sos.js";
import { call } from "./telegram.js";
import { deleteSent, noteSent } from "./tidy.js";

const MINUTE = 60_000;
const GIVE_UP = 24 * 60 * MINUTE;
const SEEN = "seen";
// A button must carry something; this one is a label.
const LABEL = "label";
const label = (text) => button(text, LABEL);
// An impatient finger must not use up the run's requests: so many answers, and
// one edit for each alarm.
const MAX_ANSWERS = 5;

// 0: an alarm comes once, without a button.
function repeatMs(env) {
  const n = Number.parseFloat(env.ALARM_REPEAT_MIN);
  return (Number.isFinite(n) && n >= 0 ? n : 15) * MINUTE;
}

const button = (text, data) => ({ inline_keyboard: [[{ text, callback_data: data }]] });
const seenButton = (lang) => button(t(lang, "btnSeen"), SEEN);

const isOpen = {
  plan: (state) => state.plan?.alerted,
  deadline: (state) => state.plan?.deadlineAlerted,
  track: (state) => state.tracking?.alerted === "silence",
  sos: (state) => sosOpen(state.sos),
};

async function post(state, env, now, kind, body, fetchImpl) {
  const sent = await call(
    env,
    "sendMessage",
    {
      chat_id: env.TELEGRAM_CHAT_ID,
      parse_mode: "HTML",
      disable_notification: false,
      link_preview_options: { is_disabled: true },
      ...body,
    },
    fetchImpl,
  );
  noteSent(state, sent.message_id, now, kind);
  return sent.message_id;
}

// `m`: what a watch has to say, with `alarm`, a key of isOpen. Throws when
// Telegram did not take it.
export async function postAlarm(state, env, m, now, kind, fetchImpl) {
  const every = repeatMs(env);
  if (every) {
    const lang = langOf(env, state);
    const text = `${m.text}\n\n${t(lang, "alarmSeen", formatDuration(every, lang))}`;
    try {
      const id = await post(state, env, now, kind, { text, reply_markup: seenButton(lang) }, fetchImpl);
      const { alarms = [], last } = state.ring || {};
      state.ring = { alarms: [...alarms, { id, key: m.alarm, at: now }], at: now, last };
      return;
    } catch (err) {
      // The button must never cost the group its alarm.
      if (err.status !== 400) throw err;
      console.log(`alarm: button refused (${err.message})`);
    }
  }
  await post(state, env, now, kind, { text: m.text }, fetchImpl);
}

// The presses read in this run.
export async function readPresses(state, env, now, presses, fetchImpl) {
  const ours = presses.filter((q) => String(q.message?.chat?.id) === String(env.TELEGRAM_CHAT_ID));
  const lang = langOf(env, state);
  for (const q of ours.slice(0, MAX_ANSWERS)) {
    try {
      const text = q.data === SEEN ? { text: t(lang, "seenToast") } : {};
      await call(env, "answerCallbackQuery", { callback_query_id: q.id, ...text }, fetchImpl);
    } catch {
      // Usually too late for Telegram; the button's new text is the answer.
    }
  }
  for (const a of [...(state.ring?.alarms || [])]) {
    // Ids grow: a press answers the alarms up to that message, and not one that
    // came after it. A reminder is newer than its alarm.
    const q = ours.find((x) => x.data === SEEN && x.message.message_id >= a.id);
    if (!q) continue;
    if (!a.seen) console.log("alarm: seen");
    a.seen = now;
    // By whole characters: half an emoji is no text for Telegram.
    const name = [...String(q.from?.first_name || "").trim()].slice(0, 32).join("");
    const text = name ? t(lang, "seenBy", name) : t(lang, "seenPlain");
    // Refused, perhaps for the name itself: remind() says it without the name.
    if ((await setButton(env, a.id, label(text), fetchImpl)) === "set") forget(state, a);
  }
}

// The owner is back: whatever the feed still shows, nobody has to get up.
export function endAlarms(state) {
  for (const a of state.ring?.alarms || []) a.over = true;
}

// Once a run, after the watches. False: the group did not get a reminder.
export async function remind(state, env, now, fetchImpl) {
  if (!state.ring) return true;
  const lang = langOf(env, state);
  for (const a of [...state.ring.alarms]) {
    a.over ||= !isOpen[a.key]?.(state);
    // Telegram did not take the name a run ago, and the name was not kept.
    const late = a.seen < now;
    if (!a.over && !late) continue;
    const markup = a.seen ? label(t(lang, "seenPlain")) : { inline_keyboard: [] };
    if (await setButton(env, a.id, markup, fetchImpl)) forget(state, a);
  }
  const ring = state.ring;
  const waiting = ring.alarms.filter((a) => !a.seen && !a.over && now - a.at < GIVE_UP);
  const every = repeatMs(env);
  if (!waiting.length || !every) {
    // Not left behind: it would soon be too old for Telegram to delete.
    if (ring.last) deleteSent(state, [ring.last]);
    delete ring.last;
    if (!ring.alarms.length) delete state.ring;
    return true;
  }
  if (now - ring.at < every) return true;
  try {
    const id = await post(
      state,
      env,
      now,
      "note",
      {
        text: t(lang, "alarmAgain"),
        reply_markup: seenButton(lang),
        reply_parameters: { message_id: waiting.at(-1).id, allow_sending_without_reply: true },
      },
      fetchImpl,
    );
    if (ring.last) deleteSent(state, [ring.last]);
    ring.last = id;
    ring.at = now;
    console.log("alarm: reminder");
    return true;
  } catch (err) {
    console.log(`alarm: reminder failed (${err.message})`);
    return false;
  }
}

function forget(state, alarm) {
  state.ring.alarms = state.ring.alarms.filter((a) => a !== alarm);
}

// «set»; «refused»: a 400, the message is gone, or the button is as it should
// be; undefined: Telegram did not answer.
async function setButton(env, id, markup, fetchImpl) {
  try {
    await call(
      env,
      "editMessageReplyMarkup",
      { chat_id: env.TELEGRAM_CHAT_ID, message_id: id, reply_markup: markup },
      fetchImpl,
    );
    return "set";
  } catch (err) {
    console.log(`alarm: button failed (${err.message})`);
    return err.status === 400 ? "refused" : undefined;
  }
}
