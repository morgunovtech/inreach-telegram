// Cloudflare Email Worker: a message sent from a Garmin inReach to this
// Worker's address arrives in a Telegram chat with its text, time and a map
// pin. No phone and no Garmin Messenger app are involved: the device sends the
// mail over the satellite network, Garmin's servers mail it here.
//
// The logs never hold the text of a message or a position: only what happened
// (delivered, refused and why, Telegram's error).
//
// Since 1.1 a cron run (src/scheduled.js) also reads the MapShare feed — a
// Telegram live location that follows the track, a pinned estimate of the
// month's spending — and watches the owner's trip plan for silence.
import PostalMime from "postal-mime";

import { checkGarmin, checkOwner } from "./auth.js";
import { parseInreach } from "./parse.js";
import { checkinTexts, isCheckinText } from "./feed.js";
import { langOf } from "./i18n.js";
import { HEARD_KEY, loadState, mailKey, runCron } from "./scheduled.js";
import { deliver } from "./telegram.js";
import { SENT_PREFIX } from "./tidy.js";

export const DEFAULT_SENDERS = "no.reply.inreach@garmin.com";

export default {
  async scheduled(controller, env, ctx, fetchImpl = fetch) {
    await runCron(env, controller?.scheduledTime || Date.now(), fetchImpl);
  },

  async email(message, env, ctx, fetchImpl = fetch) {
    if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) {
      // Thrown, not rejected: Garmin keeps the mail and tries again after the
      // secrets are set.
      throw new Error("not configured: TELEGRAM_BOT_TOKEN or TELEGRAM_CHAT_ID is missing");
    }

    const mail = await PostalMime.parse(message.raw);
    const verdict = checkGarmin(mail.headers, mail.from?.address, env.ALLOWED_SENDERS || DEFAULT_SENDERS);
    if (!verdict.ok) {
      console.log(`refused: ${verdict.reason}`);
      message.setReject("Only Garmin inReach mail is accepted here");
      return;
    }

    const body = mail.text || htmlToText(mail.html || "");
    const parsed = parseInreach(body, mail.subject || "", env.MAPSHARE_PASSWORD);
    // The mail as it came: with the access code hidden, a check-in text or a
    // name that contains it would no longer match.
    const plain = parseInreach(body, mail.subject || "");
    const owner = checkOwner(plain.name, env.OWNER_NAME);
    const date = mail.date ? new Date(mail.date) : new Date();
    const { lang, live } = await readChat(env);
    const result = await deliver(parsed, { date, timeZone: env.TIME_ZONE || "UTC", lang, live, notOwner: owner === "no" }, env, fetchImpl);
    if (env.STATE) await recordSent(env, result.ids);
    // Another person's device says nothing about the owner: it must not quiet
    // the silence watch, and it is not on the owner's bill.
    if (env.STATE && owner !== "no") {
      // An invitation is a paid message even when its text reads like a check-in.
      await recordMail(env, date, parsed, !parsed.invite && isCheckinText(plain.message, checkinTexts(env)));
    }
    console.log(
      `delivered (${verdict.reason}): text=${parsed.message ? "yes" : "no"} position=${parsed.lat !== null ? "yes" : "no"} pin=${result.pin ? "yes" : "no"} reply-link=${parsed.replyUrl ? "yes" : "no"} owner=${owner}${parsed.invite ? " mapshare-invite" : ""}`,
    );
  },
};

// The chat's language, and whether a live location is running there, are kept
// in the cron's state. Reading it must not throw either: the message goes out
// in the default language and without the live location's line instead.
async function readChat(env) {
  let state = null;
  try {
    if (env.STATE) state = await loadState(env.STATE);
  } catch (err) {
    console.log(`lang: not read (${err.message})`);
  }
  return { lang: langOf(env, state), live: Boolean(state?.live) };
}

// The ids of what went to the group, for the clean-up after the trip. Telegram
// deletes nothing older than 48 hours, so the key need not live longer.
async function recordSent(env, ids) {
  try {
    await env.STATE.put(`${SENT_PREFIX}${ids[0]}`, JSON.stringify({ time: Date.now(), ids }), { expirationTtl: 48 * 3600 });
  } catch (err) {
    console.log(`sent: not saved (${err.message})`);
  }
}

// What the cron needs from a delivered mail: a sign of life for the trip
// plan's silence watch, and the month's count of messages and check-ins for
// the estimate (the MapShare feed does not see mail). A failure here must not
// throw: Garmin would deliver the mail, and the text, again.
async function recordMail(env, date, parsed, checkin) {
  try {
    await env.STATE.put(HEARD_KEY, JSON.stringify({ time: date.getTime(), lat: parsed.lat, lon: parsed.lon }));
  } catch (err) {
    console.log(`heard: not saved (${err.message})`);
  }
  try {
    const key = mailKey(date.getTime());
    const counts = JSON.parse((await env.STATE.get(key)) || "null") || { message: 0, checkin: 0 };
    counts[checkin ? "checkin" : "message"] += 1;
    await env.STATE.put(key, JSON.stringify(counts));
  } catch (err) {
    console.log(`mail count: not saved (${err.message})`);
  }
}

// Garmin sends a text part today; this is the fallback for an HTML-only mail.
export function htmlToText(html) {
  return String(html)
    .replace(/<(style|script)\b[^>]*>[^<]*<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<a\s[^>]*href="([^"]*)"[^>]*>/gi, " $1 ")
    .replace(/<[^<>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
