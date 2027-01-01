// The owner talks to the bot in a private chat: a plan before a trip,
// «вернулся» after it, the status. The cron reads new messages with
// getUpdates every minute, so the Worker needs no public URL; an answer comes
// within a minute.
//
// Rules from ~/BOT_PRINCIPLES.md: the owner is the first /start (or
// TELEGRAM_OWNER_ID); nobody else gets an answer; in the group the bot shows
// no keyboard and answers nothing but the button of an alarm (src/alarm.js); three buttons under the input field, no
// published command list; owner text outside a step gets an answer.
//
// It speaks the chat's language (src/i18n.js): the first /start takes the
// owner's Telegram language unless BOT_LANG is set, /lang switches. Buttons
// and plans are understood in either language.

import { endAlarms, readPresses } from "./alarm.js";
import { LANGS, fromTelegram, langOf, t, validLang } from "./i18n.js";
import { PLAN_START, formatDuration, formatPlanSet, formatStatus, parsePlan } from "./plan.js";
import { call, esc } from "./telegram.js";
import { BACK_DELAY_MIN, dropPinLine, hasTrip, noteSent, sosHolds } from "./tidy.js";
import { disarm, feedIsDown, trackStatus } from "./track.js";

export const buttons = (lang) => ({
  plan: t(lang, "btnPlan"),
  back: t(lang, "btnBack"),
  status: t(lang, "btnStatus"),
});

const keyboard = (lang) => {
  const b = buttons(lang);
  return {
    keyboard: [[{ text: b.plan }, { text: b.back }, { text: b.status }]],
    resize_keyboard: true,
    is_persistent: true,
  };
};

async function reply(env, chatId, text, lang, fetchImpl) {
  await call(
    env,
    "sendMessage",
    {
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      reply_markup: keyboard(lang),
      link_preview_options: { is_disabled: true },
    },
    fetchImpl,
  );
}

// `kind`: when the message may be deleted (src/tidy.js).
async function toGroup(state, env, text, { silent, now, kind }, fetchImpl) {
  const sent = await call(
    env,
    "sendMessage",
    {
      chat_id: env.TELEGRAM_CHAT_ID,
      text,
      parse_mode: "HTML",
      disable_notification: silent,
      link_preview_options: { is_disabled: true },
    },
    fetchImpl,
  );
  noteSent(state, sent.message_id, now, kind);
  return sent.message_id;
}

export function ownerId(env, state) {
  return String(env.TELEGRAM_OWNER_ID || state.owner || "");
}

// A button in any language (the keyboard on screen may be from before a
// language switch), or the command, also as /command@bot.
const is = (text, key, ...commands) =>
  (key !== null && LANGS.some((l) => text === t(l, key))) ||
  commands.some((c) => text === c || text.startsWith(`${c}@`));

// «/lang» switches between the two; «/lang en» picks one (an unknown one keeps
// the current language).
const LANG_COMMAND = /^\/lang(?:uage)?(?:@\S+)?(?:\s+(\S+))?$/i;

// False: Telegram gave no updates.
export async function pollUpdates(state, env, now, fetchImpl) {
  let updates;
  try {
    updates = await call(
      env,
      "getUpdates",
      { offset: state.offset || 0, timeout: 0, allowed_updates: ["message", "callback_query"] },
      fetchImpl,
    );
  } catch (err) {
    console.log(`bot: getUpdates failed (${err.message})`);
    return false;
  }
  if (!Array.isArray(updates)) updates = [];
  await readPresses(state, env, now, updates.map((u) => u.callback_query).filter(Boolean), fetchImpl);
  for (const u of updates) {
    state.offset = u.update_id + 1;
    const msg = u.message;
    if (msg?.pinned_message) await dropPinLine(msg, env, fetchImpl);
    // The group is read by nobody: privacy mode, no answers there.
    if (!msg || msg.chat?.type !== "private" || typeof msg.text !== "string") continue;
    const from = String(msg.from?.id || "");
    if (!ownerId(env, state) && msg.text.startsWith("/start")) {
      state.owner = from;
      console.log("bot: owner set by the first /start");
      // The owner's Telegram language, unless the deployment set one.
      if (!state.lang && !validLang(env.BOT_LANG) && msg.from?.language_code) {
        state.lang = fromTelegram(msg.from.language_code);
        console.log(`bot: language ${state.lang} from the owner's Telegram`);
      }
    }
    if (from !== ownerId(env, state)) continue;
    try {
      await handle(state, env, now, msg, fetchImpl);
    } catch (err) {
      console.log(`bot: answer failed (${err.message})`);
    }
  }
  await tellRefused(state, env, now, fetchImpl);
  return true;
}

// The owner believes that the plan is on. A day of tries is enough.
async function tellRefused(state, env, now, fetchImpl) {
  if (!state.refusedAt) return;
  const lang = langOf(env, state);
  try {
    if (now - state.refusedAt < 24 * 60 * 60_000) await reply(env, Number(ownerId(env, state)), t(lang, "planNotSent"), lang, fetchImpl);
    delete state.refusedAt;
  } catch (err) {
    console.log(`plan: the owner does not know yet that it is refused (${err.message})`);
  }
}

async function handle(state, env, now, msg, fetchImpl) {
  const tz = env.TIME_ZONE || "UTC";
  const text = msg.text.trim();
  const chat = msg.chat.id;
  const switchTo = LANG_COMMAND.exec(text);
  if (switchTo) {
    const current = langOf(env, state);
    state.lang = switchTo[1] ? validLang(switchTo[1]) || current : LANGS.find((l) => l !== current);
    console.log(`bot: language ${state.lang}`);
    return reply(env, chat, `${t(state.lang, "langSet")}\n\n${t(state.lang, "help")}`, state.lang, fetchImpl);
  }
  const lang = langOf(env, state);
  const answer = (body) => reply(env, chat, body, lang, fetchImpl);
  const tellBack = async (body) => {
    try {
      return await toGroup(state, env, body, { silent: true, now, kind: "note" }, fetchImpl);
    } catch (err) {
      console.log(`back: not sent to the group (${err.message})`);
      return null;
    }
  };

  if (!text || is(text, null, "/start", "/help")) return answer(t(lang, "help"));
  if (is(text, "btnPlan", "/plan")) return answer(esc(t(lang, "template")));
  if (is(text, "btnStatus", "/status")) {
    const track = trackStatus(state, env, now) || (feedIsDown(state, now) ? t(lang, "ownerFeedDown", formatDuration(now - state.feedDownSince, lang)) : "");
    return answer(formatStatus(state.plan, state.contact, now, tz, lang) + (track && `\n\n${track}`));
  }
  if (is(text, "btnBack", "/back")) {
    const alarmed = Boolean(state.tracking?.alerted);
    const cleanWhen = () => {
      if (sosHolds(state, now)) return t(lang, "backSos");
      return state.feedDownSince ? t(lang, "backFeedDown") : t(lang, "backClean", BACK_DELAY_MIN);
    };
    if (state.tidy?.back && !state.plan && !alarmed) {
      endAlarms(state);
      // Said again after an SOS that came later: it settles that one too.
      if (sosHolds(state, now)) {
        state.tidy.back.time = now;
        disarm(state, now);
      }
      return answer(cleanWhen());
    }
    if (!state.plan && !alarmed && !hasTrip(state)) {
      disarm(state, now);
      endAlarms(state);
      return answer(t(lang, "noPlanToClose"));
    }
    // Back home with the track still on, or the device switched off without
    // Stop Tracking: the track's alarm is quiet until the next point. The
    // group hears first: if Telegram refuses, nothing is closed, and the
    // button works again.
    const name = state.plan?.name || (msg.from?.first_name || t(lang, "owner")).slice(0, 64);
    let keys = ["groupBackPlain", "backTold"];
    if (alarmed) keys = ["groupBackTrack", "trackClosedToOwner"];
    if (state.plan) keys = ["groupBack", "closedToOwner"];
    const told = await tellBack(t(lang, keys[0], esc(name)));
    if (!told) return answer(t(lang, "backNotSent"));
    const armed = Boolean(state.tracking?.on);
    state.plan = null;
    disarm(state, now);
    endAlarms(state);
    // The rest is src/tidy.js.
    state.tidy = { ...state.tidy, back: { time: now, name, told } };
    console.log("back: closed by the owner");
    const lines = [t(lang, keys[1]), cleanWhen()];
    if (armed) lines.push(t(lang, "backTrackOn"));
    return answer(lines.join("\n\n"));
  }
  if (PLAN_START.test(text)) {
    const { plan, error } = parsePlan(text, now, tz, lang);
    if (error) return answer(`${esc(error)}\n\n${esc(t(lang, "template"))}`);
    plan.name = (msg.from?.first_name || t(lang, "owner")).slice(0, 64);
    // The group first: a plan nobody has seen would raise an alarm nobody
    // expects. Refused, the plan before it, if any, stays.
    try {
      await toGroup(state, env, formatPlanSet(plan, tz, lang), { silent: false, now, kind: "trip" }, fetchImpl);
    } catch (err) {
      console.log(`plan: not sent to the group (${err.message})`);
      // Telegram may refuse this answer too: it is sent until it goes out.
      state.refusedAt = now;
      return;
    }
    delete state.refusedAt;
    state.plan = plan;
    console.log("plan: set");
    return answer(`${t(lang, "accepted")}\n\n${formatStatus(plan, state.contact, now, tz, lang)}`);
  }
  return answer(t(lang, "notUnderstood"));
}

export { toGroup };
