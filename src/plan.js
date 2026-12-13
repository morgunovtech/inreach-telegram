// The trip plan and the silence watch («dead man's switch»). The owner sends
// the bot a plan in a private chat; when nothing — no message, check-in or
// track point — comes by the expected time, the bot tells the group once, and
// once more when contact is back. It is a message to the group, not SOS: it
// calls nobody and does not reach Garmin's response center.

import { esc, formatTime, mapLinks } from "./telegram.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

// The UTC offset of a time zone at a moment, in ms.
export function tzOffset(ms, timeZone) {
  const parts = {};
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
  for (const p of fmt.formatToParts(new Date(ms))) parts[p.type] = p.value;
  const wall = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute);
  return wall - Math.floor(ms / MINUTE) * MINUTE;
}

function fromLocal(y, m, d, h, min, timeZone) {
  const wall = Date.UTC(y, m, d, h, min);
  return wall - tzOffset(wall - tzOffset(wall, timeZone), timeZone);
}

// «20:00», «20:00 15.12», «15.12 20:00», «15.12.2026 20:00» in the owner's
// time zone. Without a date: the next such time after now.
export function parseWhen(s, now, timeZone) {
  const t = /(\d{1,2}):(\d{2})/.exec(s);
  if (!t) return null;
  const h = Number(t[1]);
  const min = Number(t[2]);
  if (h > 23 || min > 59) return null;
  const local = new Date(now + tzOffset(now, timeZone));
  let y = local.getUTCFullYear();
  const d = /(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?/.exec(s.replace(t[0], " "));
  if (d) {
    if (d[3]) y = d[3].length === 2 ? 2000 + Number(d[3]) : Number(d[3]);
    let at = fromLocal(y, Number(d[2]) - 1, Number(d[1]), h, min, timeZone);
    if (!d[3] && at < now - 12 * HOUR) at = fromLocal(y + 1, Number(d[2]) - 1, Number(d[1]), h, min, timeZone);
    return at;
  }
  let at = fromLocal(y, local.getUTCMonth(), local.getUTCDate(), h, min, timeZone);
  if (at <= now) at += 24 * HOUR;
  return at;
}

// «каждые 2 ч», «каждые 90 мин», «каждый час», «каждые 1,5 часа».
export function parseEvery(s) {
  const m = /кажд\S*\s*(\d+(?:[.,]\d+)?)?\s*(ч|час|мин|m|h)/i.exec(s);
  if (!m) return null;
  const n = m[1] ? Number(m[1].replace(",", ".")) : 1;
  return Math.round(n * (/^(ч|час|h)/i.test(m[2]) ? HOUR : MINUTE));
}

const LABELS = [
  ["route", /^(маршрут|куда)/i],
  ["contact", /^(связь|на связи|check-?in|чек-?ин)/i],
  ["deadline", /^(вернусь|возвращение|вернуться|срок)/i],
  ["ifSilent", /^(если тишина|если молчу|если пропаду|что делать)/i],
];

// The plan, one «label: value» per line; a line without a label continues the
// field above it. Returns { plan } or { error } in Russian for the owner.
export function parsePlan(text, now, timeZone) {
  const fields = {};
  let current = null;
  for (const raw of String(text).split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const colon = line.indexOf(":");
    const label = colon > 0 ? line.slice(0, colon).trim() : "";
    const hit = label && LABELS.find(([, re]) => re.test(label));
    if (hit) {
      current = hit[0];
      fields[current] = line.slice(colon + 1).trim();
    } else if (current) {
      fields[current] += `\n${line}`;
    }
  }
  if (!fields.deadline) return { error: "Нет строки «Вернусь: …» — когда ты вернёшься." };
  const deadline = parseWhen(fields.deadline, now, timeZone);
  if (!deadline) return { error: "Не понял время в «Вернусь:». Пример: «Вернусь: 20:00 15.12»." };
  if (deadline <= now || deadline > now + 30 * 24 * HOUR) {
    return { error: "Время в «Вернусь:» должно быть в будущем и не дальше месяца." };
  }
  let every = null;
  let by = null;
  if (fields.contact) {
    every = parseEvery(fields.contact);
    if (every === null) by = parseWhen(fields.contact, now, timeZone);
    if (every === null && by === null) {
      return { error: "Не понял «Связь:». Пример: «Связь: каждые 2 ч» или «Связь: до 14:00»." };
    }
    if (every !== null && (every < 10 * MINUTE || every > 48 * HOUR)) {
      return { error: "Интервал связи — от 10 минут до 48 часов." };
    }
  }
  return {
    plan: {
      route: (fields.route || "").slice(0, 500),
      ifSilent: (fields.ifSilent || "").slice(0, 500),
      every,
      by,
      deadline,
      start: now,
    },
  };
}

export const TEMPLATE = [
  "Пришли план одним сообщением, по строке на пункт:",
  "",
  "Маршрут: Чимган → Большой Чимган, ночёвка у ручья",
  "Связь: каждые 2 ч",
  "Вернусь: 20:00 15.12",
  "Если тишина: звонить Ане +998…, потом в МЧС",
  "",
  "«Связь:» — «каждые N ч» (сообщение, check-in или точка трека) или «до 14:00» (хоть раз до этого времени). Без неё бот следит только за временем возвращения.",
].join("\n");

export function formatDuration(ms) {
  const min = Math.max(0, Math.round(ms / MINUTE));
  const h = Math.floor(min / 60);
  const m = min % 60;
  if (h && m) return `${h} ч ${m} мин`;
  return h ? `${h} ч` : `${m} мин`;
}

function contactLine(plan, timeZone) {
  if (plan.every) return `Связь: каждые ${formatDuration(plan.every)}`;
  if (plan.by) return `Связь: хотя бы раз до ${esc(formatTime(new Date(plan.by), timeZone))}`;
  return "Связь: без расписания, бот следит за временем возвращения";
}

function planLines(plan, timeZone) {
  const out = [];
  if (plan.route) out.push(`Маршрут: ${esc(plan.route)}`);
  out.push(contactLine(plan, timeZone));
  out.push(`Вернусь до: ${esc(formatTime(new Date(plan.deadline), timeZone))}`);
  if (plan.ifSilent) out.push(`Если тишина: ${esc(plan.ifSilent)}`);
  return out;
}

const NOT_SOS = "<i>Это сообщение группе, не SOS: бот никого не вызывает и до службы спасения Garmin не доходит.</i>";

export function formatPlanSet(plan, timeZone) {
  return [
    `🧭 <b>План: ${esc(plan.name)}</b>`,
    ...planLines(plan, timeZone),
    "Если связи не будет вовремя, я напишу сюда.",
    NOT_SOS,
  ].join("\n");
}

function lastPlace(contact, timeZone) {
  if (!contact || contact.lat === null || contact.lat === undefined) return "Последнего места нет.";
  const lat = Number(contact.lat).toFixed(5);
  const lon = Number(contact.lon).toFixed(5);
  const links = mapLinks(lat, lon)
    .map(([name, url]) => `<a href="${esc(url)}">${name}</a>`)
    .join(" · ");
  const when = contact.placeTime ? ` (${esc(formatTime(new Date(contact.placeTime), timeZone))})` : "";
  return `Последнее место${when}: <code>${lat}, ${lon}</code>\n${links}`;
}

function heardSince(contact, timeZone) {
  return contact?.time ? esc(formatTime(new Date(contact.time), timeZone)) : "начала плана";
}

export function formatSilence(plan, contact, due, timeZone) {
  return [
    `🔴 <b>${esc(plan.name)} не выходит на связь с ${heardSince(contact, timeZone)}</b>`,
    `Ждали до ${esc(formatTime(new Date(due), timeZone))}.`,
    lastPlace(contact, timeZone),
    ...planLines(plan, timeZone),
    NOT_SOS,
  ].join("\n");
}

export function formatDeadline(plan, contact, timeZone) {
  return [
    `🔴 <b>${esc(plan.name)} не отметил «вернулся» к ${esc(formatTime(new Date(plan.deadline), timeZone))}</b>`,
    `Последняя связь: ${heardSince(contact, timeZone)}.`,
    lastPlace(contact, timeZone),
    ...planLines(plan, timeZone),
    NOT_SOS,
  ].join("\n");
}

export function formatBack(plan, contact, alertedAt, timeZone) {
  return `✅ <b>${esc(plan.name)} снова на связи</b> — ${esc(formatTime(new Date(contact.time), timeZone))}, тишина длилась ${formatDuration(contact.time - (plan.silentSince || alertedAt))}.`;
}

export function formatStatus(plan, contact, now, timeZone) {
  if (!plan) return "Плана нет. Нажми «🧭 План», чтобы прислать его перед выходом.";
  const due = dueAt(plan, contact);
  return [
    `🧭 <b>План: ${esc(plan.name)}</b>`,
    ...planLines(plan, timeZone),
    `Последняя связь: ${heardSince(contact, timeZone)}.`,
    due ? `Жду связи до ${esc(formatTime(new Date(due), timeZone))}.` : "Расписания связи нет.",
    plan.alerted ? "⚠️ Группа уже предупреждена о тишине." : "",
  ]
    .filter(Boolean)
    .join("\n");
}

// When contact is due next: every-mode counts from the last contact (or the
// plan's start), by-mode is satisfied by any contact after the plan was set.
export function dueAt(plan, contact) {
  const heard = Math.max(contact?.time || 0, plan.start);
  if (plan.every) return heard + plan.every;
  if (plan.by) return (contact?.time || 0) > plan.start ? null : plan.by;
  return null;
}

function grace(env) {
  const n = Number.parseFloat(env.SILENCE_GRACE_MIN);
  return (Number.isFinite(n) && n >= 0 ? n : 30) * MINUTE;
}

// One step of the watch; returns the messages to post to the group.
export function watchPlan(state, env, now) {
  const plan = state.plan;
  if (!plan) return [];
  const tz = env.TIME_ZONE || "UTC";
  const contact = state.contact;
  const out = [];

  if (plan.alerted && contact?.time > plan.alertedAt) {
    out.push({ text: formatBack(plan, contact, plan.alertedAt, tz), silent: false, log: "plan: contact is back" });
    plan.alerted = false;
    plan.silentSince = null;
  }
  const due = dueAt(plan, contact);
  if (!plan.alerted && due !== null && now > due + grace(env)) {
    out.push({ text: formatSilence(plan, contact, due, tz), silent: false, log: "plan: silence alert" });
    plan.alerted = true;
    plan.alertedAt = now;
    plan.silentSince = contact?.time > plan.start ? contact.time : plan.start;
  }
  if (!plan.deadlineAlerted && now > plan.deadline + grace(env)) {
    out.push({ text: formatDeadline(plan, contact, tz), silent: false, log: "plan: deadline alert" });
    plan.deadlineAlerted = true;
  }
  // A plan nobody closed ends a week after its deadline, quietly.
  if (now > plan.deadline + 7 * 24 * HOUR) state.plan = null;
  return out;
}
