// The month's spending, estimated from the MapShare feed (track points) and
// the mail the Worker delivered (messages and check-ins). The plan renews on
// the 1st; the month here is the UTC month, so a point sent in the first hours
// of the 1st local time can land in the previous month. Garmin's bill is the
// truth: the message says so. Its words are in the chat's language
// (src/i18n.js).

import { t } from "./i18n.js";
import { formatTime } from "./telegram.js";

export function monthKey(ms) {
  return new Date(ms).toISOString().slice(0, 7); // 2026-12
}

export function monthStart(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

export function monthName(key, lang = "ru") {
  return t(lang, "months")[Number(key.slice(5, 7)) - 1] || key;
}

function num(v, fallback) {
  const n = Number.parseFloat(v);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

// Prices live in wrangler.toml [vars]; the fallbacks only keep a missing var
// from printing NaN.
export function prices(env) {
  return {
    plan: num(env.PLAN_PRICE, 0),
    point: num(env.TRACK_POINT_PRICE, 0),
    extra: num(env.EXTRA_MESSAGE_PRICE, 0),
    included: Math.floor(num(env.INCLUDED_MESSAGES, 0)),
  };
}

export function usd(n) {
  return `$${(Math.round(n * 100) / 100).toFixed(2)}`;
}

export function count(ids) {
  const c = { track: 0, message: 0, checkin: 0, free: 0, unknown: 0 };
  for (const kind of Object.values(ids || {})) c[kind] = (c[kind] || 0) + 1;
  return c;
}

export function compute(counts, p) {
  const points = counts.track * p.point;
  const overMessages = Math.max(0, counts.message - p.included);
  const messages = overMessages * p.extra;
  return { points, overMessages, messages, over: points + messages, total: p.plan + points + messages };
}

// The pinned message. It holds no clock time, so it changes — and is edited —
// only when a number changes.
export function formatEstimate({ month, counts, p, prev, feedDownSince, timeZone, lang = "ru" }) {
  const c = compute(counts, p);
  const lines = [];
  lines.push(`<b>${t(lang, "estimateTitle", monthName(month, lang))}</b>`);
  lines.push(t(lang, "trackPoints", counts.track, usd(p.point), usd(c.points)));
  const msgs = t(lang, "messages", counts.message, p.included);
  lines.push(
    c.overMessages > 0 ? msgs + t(lang, "messagesOver", c.overMessages, usd(p.extra), usd(c.messages)) : msgs,
  );
  lines.push(t(lang, "checkins", counts.checkin));
  lines.push(t(lang, "total", usd(c.over), usd(p.plan), usd(c.total)));
  if (prev) lines.push(t(lang, "prevMonth", monthName(prev.month, lang), usd(prev.over)));
  if (feedDownSince) lines.push(t(lang, "feedDown", formatTime(new Date(feedDownSince), timeZone, lang)));
  lines.push(t(lang, "estimateNote"));
  return lines.join("\n");
}
