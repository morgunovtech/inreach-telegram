// The month's spending, estimated from the MapShare feed. The plan renews on
// the 1st; the month here is the UTC month, so a point sent in the first hours
// of the 1st local time can land in the previous month. Garmin's bill is the
// truth: the message says so.

const MONTHS = [
  "Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
  "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь",
];

export function monthKey(ms) {
  return new Date(ms).toISOString().slice(0, 7); // 2026-12
}

export function monthStart(ms) {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1);
}

export function monthName(key) {
  return MONTHS[Number(key.slice(5, 7)) - 1] || key;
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
export function formatEstimate({ month, counts, p, prev, feedDownSince, timeZone }) {
  const c = compute(counts, p);
  const lines = [];
  lines.push(`<b>${monthName(month)} · оценка расходов inReach</b>`);
  lines.push(`Точки трека: ${counts.track} × ${usd(p.point)} = ${usd(c.points)}`);
  const msgs = `Сообщения: ${counts.message} из ${p.included}`;
  lines.push(c.overMessages > 0 ? `${msgs} · сверх: ${c.overMessages} × ${usd(p.extra)} = ${usd(c.messages)}` : msgs);
  lines.push(`Check-in: ${counts.checkin}, бесплатно`);
  lines.push(`Сверх тарифа ≈ <b>${usd(c.over)}</b> · тариф ${usd(p.plan)} · всего ≈ ${usd(c.total)}`);
  if (prev) lines.push(`${monthName(prev.month)}: сверх тарифа ≈ ${usd(prev.over)}`);
  if (feedDownSince) {
    const since = new Intl.DateTimeFormat("ru-RU", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      timeZone,
    }).format(new Date(feedDownSince));
    lines.push(`⚠️ MapShare не отвечает с ${since} — цифры могут отставать.`);
  }
  lines.push(
    "<i>Оценка по ленте MapShare: только то, что отправило устройство, без запросов погоды, месяц по UTC. Check-in узнаю по типу события или по тексту шаблона. Счёт Garmin — истина.</i>",
  );
  return lines.join("\n");
}
