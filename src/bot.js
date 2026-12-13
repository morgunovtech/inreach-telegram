// The owner talks to the bot in a private chat: a plan before a trip,
// «вернулся» after it, the status. The cron reads new messages with
// getUpdates every minute, so the Worker needs no public URL; an answer comes
// within a minute.
//
// Rules from ~/BOT_PRINCIPLES.md: the owner is the first /start (or
// TELEGRAM_OWNER_ID); nobody else gets an answer; in the group the bot shows
// no keyboard and answers nothing; three buttons under the input field, no
// published command list; owner text outside a step gets an answer.

import { TEMPLATE, formatPlanSet, formatStatus, parsePlan } from "./plan.js";
import { call, esc } from "./telegram.js";

export const BUTTONS = { plan: "🧭 План", back: "✅ Вернулся", status: "📍 Статус" };
const KEYBOARD = {
  keyboard: [[{ text: BUTTONS.plan }, { text: BUTTONS.back }, { text: BUTTONS.status }]],
  resize_keyboard: true,
  is_persistent: true,
};

const HELP = [
  "Я пересылаю в группу сообщения с inReach, веду живую геопозицию, пока включён трек, и держу закреплённую оценку расходов.",
  "",
  "Перед выходом пришли план («🧭 План»): если связи не будет вовремя, я напишу группе. Вернулся — «✅ Вернулся».",
  "Это не SOS: я никого не вызываю. SOS — только кнопкой на устройстве.",
].join("\n");

async function reply(env, chatId, text, fetchImpl) {
  await call(
    env,
    "sendMessage",
    { chat_id: chatId, text, parse_mode: "HTML", reply_markup: KEYBOARD, link_preview_options: { is_disabled: true } },
    fetchImpl,
  );
}

async function toGroup(env, text, silent, fetchImpl) {
  await call(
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
}

function ownerId(env, state) {
  return String(env.TELEGRAM_OWNER_ID || state.owner || "");
}

const is = (text, button, ...commands) => text === button || commands.some((c) => text === c || text.startsWith(`${c}@`));

export async function pollUpdates(state, env, now, fetchImpl) {
  let updates;
  try {
    updates = await call(
      env,
      "getUpdates",
      { offset: state.offset || 0, timeout: 0, allowed_updates: ["message"] },
      fetchImpl,
    );
  } catch (err) {
    console.log(`bot: getUpdates failed (${err.message})`);
    return;
  }
  for (const u of Array.isArray(updates) ? updates : []) {
    state.offset = u.update_id + 1;
    const msg = u.message;
    // The group is read by nobody: privacy mode, no answers there.
    if (!msg || msg.chat?.type !== "private" || typeof msg.text !== "string") continue;
    const from = String(msg.from?.id || "");
    if (!ownerId(env, state) && msg.text.startsWith("/start")) {
      state.owner = from;
      console.log("bot: owner set by the first /start");
    }
    if (from !== ownerId(env, state)) continue;
    try {
      await handle(state, env, now, msg, fetchImpl);
    } catch (err) {
      console.log(`bot: answer failed (${err.message})`);
    }
  }
}

async function handle(state, env, now, msg, fetchImpl) {
  const tz = env.TIME_ZONE || "UTC";
  const text = msg.text.trim();
  const chat = msg.chat.id;

  if (is(text, "", "/start", "/help")) return reply(env, chat, HELP, fetchImpl);
  if (is(text, BUTTONS.plan, "/plan")) return reply(env, chat, esc(TEMPLATE), fetchImpl);
  if (is(text, BUTTONS.status, "/status")) {
    return reply(env, chat, formatStatus(state.plan, state.contact, now, tz), fetchImpl);
  }
  if (is(text, BUTTONS.back, "/back")) {
    if (!state.plan) return reply(env, chat, "Плана и так нет.", fetchImpl);
    const name = state.plan.name;
    state.plan = null;
    await toGroup(env, `✅ <b>${esc(name)} вернулся.</b> План закрыт.`, true, fetchImpl);
    console.log("plan: closed by the owner");
    return reply(env, chat, "План закрыт, группа знает.", fetchImpl);
  }
  if (/^\s*(вернусь|маршрут|связь)\s*:/im.test(text)) {
    const { plan, error } = parsePlan(text, now, tz);
    if (error) return reply(env, chat, `${esc(error)}\n\n${esc(TEMPLATE)}`, fetchImpl);
    plan.name = (msg.from?.first_name || "Владелец").slice(0, 64);
    state.plan = plan;
    await toGroup(env, formatPlanSet(plan, tz), false, fetchImpl);
    console.log("plan: set");
    return reply(env, chat, `План принят и отправлен в группу.\n\n${formatStatus(plan, state.contact, now, tz)}`, fetchImpl);
  }
  return reply(env, chat, "Не понял. План — кнопкой «🧭 План», возвращение — «✅ Вернулся».", fetchImpl);
}

export { toGroup };
