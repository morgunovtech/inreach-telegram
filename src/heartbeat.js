// The watchdog over the bot. A broken bot looks like a quiet trip, so while it
// can do its job it reports to an address every 5 minutes, and that service
// writes to the owner when the reports stop: healthchecks.io, or any other that
// expects a GET. The address is a secret (HEARTBEAT_URL): it is never logged, not
// even inside an error's text.
//
// A watchdog that does not take the reports would stay silent when the bot
// breaks, so after half an hour the owner is told, once, and once more when it
// takes them again (as TofsDevOps does). state.watchdog, while it does not:
//   since — the first report it did not take; told — the owner knows

import { ownerId } from "./bot.js";
import { langOf, t } from "./i18n.js";
import { formatDuration } from "./plan.js";
import { call } from "./telegram.js";

const PATIENCE = 10_000;
const DEAF_AFTER = 30 * 60_000;

// Called at the end of a run that read the bot's updates, sent the alarms and
// reminders it had to send and saved its state. One thing is left that would
// stay silent until the next alarm: the bot may no longer write in the group.
export async function reportAlive(state, env, now, fetchImpl) {
  const url = String(env.HEARTBEAT_URL || "").trim();
  if (!url.startsWith("https://")) {
    delete state.watchdog;
    return;
  }
  try {
    if (!(await mayWrite(env, fetchImpl))) {
      console.log("heartbeat: held back, the bot may not write in the group");
      return;
    }
  } catch (err) {
    console.log(`heartbeat: held back, the group does not answer (${err.message})`);
    return;
  }
  const why = await ping(url, fetchImpl);
  if (why) {
    console.log(`heartbeat: failed (${why})`);
    state.watchdog ??= { since: now };
    const deaf = now - state.watchdog.since;
    if (state.watchdog.told || deaf < DEAF_AFTER) return;
    const lang = langOf(env, state);
    if (await tellOwner(state, env, t(lang, "watchdogDeaf", formatDuration(deaf, lang)), fetchImpl)) state.watchdog.told = true;
  } else if (state.watchdog) {
    if (state.watchdog.told && !(await tellOwner(state, env, t(langOf(env, state), "watchdogHears"), fetchImpl))) return;
    delete state.watchdog;
  }
}

// Undefined: the report was taken; else why not. The body counts too:
// healthchecks.io answers a deleted check with 200 «OK (not found)».
async function ping(url, fetchImpl) {
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(PATIENCE) });
    if (!res.ok) return res.status;
    return /not found/i.test(await res.text()) ? "no such check" : undefined;
  } catch (err) {
    return err.name;
  }
}

async function tellOwner(state, env, text, fetchImpl) {
  const owner = ownerId(env, state);
  if (!owner) return false;
  try {
    const message = { chat_id: Number(owner), text, parse_mode: "HTML", disable_notification: true };
    await call(env, "sendMessage", message, fetchImpl);
    return true;
  } catch (err) {
    console.log(`heartbeat: the owner was not told (${err.message})`);
    return false;
  }
}

async function mayWrite(env, fetchImpl) {
  const chat_id = env.TELEGRAM_CHAT_ID;
  // The token begins with the bot's own id.
  const user_id = Number(env.TELEGRAM_BOT_TOKEN.split(":")[0]);
  const me = await call(env, "getChatMember", { chat_id, user_id }, fetchImpl);
  if (me.status === "restricted" && me.can_send_messages === false) return false;
  // What is forbidden to the whole group binds everybody but the admins.
  if (me.status === "restricted" || me.status === "member") {
    const chat = await call(env, "getChat", { chat_id }, fetchImpl);
    return chat.permissions?.can_send_messages !== false;
  }
  return me.status !== "left" && me.status !== "kicked";
}
