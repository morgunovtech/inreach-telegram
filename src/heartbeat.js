// The watchdog over the bot. A broken bot looks like a quiet trip, so while it
// can do its job it reports to an address every 5 minutes, and that service
// writes to the owner when the reports stop: healthchecks.io, or any other that
// expects a GET. The address is a secret (HEARTBEAT_URL): it is never logged, not
// even inside an error's text.
//
// A watchdog that does not take the reports would stay silent when the bot
// breaks, so after half an hour the owner is told, once, and once more when it
// takes them again (as TofsDevOps does). The KV key `watchdog`, only while it
// does not:
//   since, last — the first and the latest report it did not take in a row
//   tried       — when the bot last tried to tell the owner
//   told        — the owner knows
// A key of its own: KV takes one write a second to a key, and the run has just
// written the state.

import { ownerId } from "./bot.js";
import { langOf, t } from "./i18n.js";
import { formatDuration } from "./plan.js";
import { call } from "./telegram.js";

export const WATCHDOG_KEY = "watchdog";
const MINUTE = 60_000;
const PATIENCE = 10_000;
const DEAF_AFTER = 30 * MINUTE;
// Reports are 5 minutes apart. After a longer pause (the bot itself held them
// back) a failure is a new one.
const IN_A_ROW = 12 * MINUTE;
const AGAIN = 60 * MINUTE;

// Called at the end of a run that read the bot's updates, sent the alarms and
// reminders it had to send and saved its state. One thing is left that would
// stay silent until the next alarm: the bot may no longer write in the group.
export async function reportAlive(state, env, now, fetchImpl) {
  const url = String(env.HEARTBEAT_URL || "").trim();
  const deaf = JSON.parse((await env.STATE.get(WATCHDOG_KEY)) || "null");
  if (!url) {
    if (deaf) await save(env.STATE, null);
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
  if (why) console.log(`heartbeat: failed (${why})`);
  try {
    await note(why, deaf, state, env, now, fetchImpl);
  } catch (err) {
    console.log(`heartbeat: not noted (${err.message})`);
  }
}

async function note(why, deaf, state, env, now, fetchImpl) {
  const lang = langOf(env, state);
  if (!why) {
    if (deaf?.told) await tell(state, env, t(lang, "watchdogHears"), deaf, null, now, fetchImpl);
    else if (deaf) await save(env.STATE, null);
    return;
  }
  if (deaf?.told) return;
  const since = deaf && (deaf.tried || now - deaf.last <= IN_A_ROW) ? deaf.since : now;
  if (now - since < DEAF_AFTER) return save(env.STATE, { since, last: now });
  const text = t(lang, "watchdogDeaf", formatDuration(now - since, lang));
  await tell(state, env, text, { since, tried: deaf?.tried }, { since, told: true }, now, fetchImpl);
}

const save = (kv, value) => (value ? kv.put(WATCHDOG_KEY, JSON.stringify(value)) : kv.delete(WATCHDOG_KEY));

// The attempt is saved first: with KV's daily limit used up, a message that
// could not be remembered would come every 5 minutes. Not sent: again in an hour.
async function tell(state, env, text, value, after, now, fetchImpl) {
  if (value.tried && now - value.tried < AGAIN) return;
  await save(env.STATE, { ...value, tried: now });
  if (!(await tellOwner(state, env, text, fetchImpl))) return;
  await new Promise((resolve) => setTimeout(resolve, 1100)); // one write a second
  await save(env.STATE, after);
}

// Undefined: the report was taken; else why not. A 200 is not enough:
// healthchecks.io answers a deleted check with «OK (not found)», and the address
// of a page, not of a check, with the page or its login.
async function ping(url, fetchImpl) {
  if (!url.startsWith("https://")) return "the address is not https";
  try {
    const res = await fetchImpl(url, { redirect: "manual", signal: AbortSignal.timeout(PATIENCE) });
    if (!res.ok) return res.status;
    const text = await res.text();
    // By the text, not by its type alone: some services call a bare «OK» html.
    if (/html/i.test(res.headers.get("content-type") || "") && /<[a-z!]/i.test(text)) return "a web page";
    if (/not found/i.test(text)) return "no such check";
    return url.startsWith("https://hc-ping.com/") && !/^OK/.test(text) ? "not «OK»" : undefined;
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
