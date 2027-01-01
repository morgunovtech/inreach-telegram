// The watchdog over the bot. A broken bot looks like a quiet trip, so while it
// can do its job it reports to an address every 5 minutes, and that service
// writes to the owner when the reports stop: healthchecks.io, or any other that
// expects a GET. The address is a secret (HEARTBEAT_URL): it is never logged, not
// even inside an error's text.

import { call } from "./telegram.js";

const PATIENCE = 10_000;

// Called at the end of a run that read the bot's updates, sent the alarms and
// reminders it had to send and saved its state. One thing is left that would
// stay silent until the next alarm: the bot may no longer write in the group.
export async function reportAlive(env, fetchImpl) {
  const url = String(env.HEARTBEAT_URL || "").trim();
  if (!url.startsWith("https://")) return;
  try {
    if (!(await mayWrite(env, fetchImpl))) {
      console.log("heartbeat: held back, the bot may not write in the group");
      return;
    }
  } catch (err) {
    console.log(`heartbeat: held back, the group does not answer (${err.message})`);
    return;
  }
  try {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(PATIENCE) });
    if (!res.ok) console.log(`heartbeat: failed (${res.status})`);
  } catch (err) {
    console.log(`heartbeat: failed (${err.name})`);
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
