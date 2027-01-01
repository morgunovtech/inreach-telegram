// The trip plan and the silence watch («dead man's switch»). The owner sends
// the bot a plan in a private chat; when nothing — no message, check-in or
// track point — comes by the expected time, the bot tells the group once, and
// once more when contact is back. It is a message to the group, not SOS: it
// calls nobody and does not reach Garmin's response center.
//
// The plan is read in Russian and English alike, whatever the chat's language;
// what the bot says is in the chat's language (src/i18n.js).

import { langOf, t } from "./i18n.js";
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

// «каждые 2 ч», «каждые 90 мин», «каждый час», «каждые 1,5 часа»; «every 2 h»,
// «every 90 min», «every hour», «every 1.5 hours».
export function parseEvery(s) {
  const m = /(?:кажд\S*|\bevery)\s*(\d+(?:[.,]\d+)?)?\s*(ч|час|мин|m|h)/i.exec(s);
  if (!m) return null;
  const n = m[1] ? Number(m[1].replace(",", ".")) : 1;
  return Math.round(n * (/^(ч|час|h)/i.test(m[2]) ? HOUR : MINUTE));
}

const LABELS = [
  ["route", /^(маршрут|куда|route)/i],
  ["contact", /^(связь|на связи|check-?in|чек-?ин|contact)/i],
  ["deadline", /^(вернусь|возвращение|вернуться|срок|back|return)/i],
  ["ifSilent", /^(если тишина|если молчу|если пропаду|что делать|if silent|if no contact|what to do)/i],
];

// A message that starts with one of these labels is a plan.
export const PLAN_START = /^\s*(вернусь|маршрут|связь|back(?: by)?|route|contact)\s*:/im;

// The plan, one «label: value» per line; a line without a label continues the
// field above it. Returns { plan } or { error } for the owner, in `lang`.
export function parsePlan(text, now, timeZone, lang = "ru") {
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
  if (!fields.deadline) return { error: t(lang, "errNoDeadline") };
  const deadline = parseWhen(fields.deadline, now, timeZone);
  if (!deadline) return { error: t(lang, "errDeadlineTime") };
  if (deadline <= now || deadline > now + 30 * 24 * HOUR) {
    return { error: t(lang, "errDeadlineRange") };
  }
  let every = null;
  let by = null;
  if (fields.contact) {
    every = parseEvery(fields.contact);
    if (every === null) by = parseWhen(fields.contact, now, timeZone);
    if (every === null && by === null) return { error: t(lang, "errContact") };
    if (every !== null && (every < 10 * MINUTE || every > 48 * HOUR)) return { error: t(lang, "errInterval") };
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

export function formatDuration(ms, lang = "ru") {
  const min = Math.max(0, Math.round(ms / MINUTE));
  return t(lang, "duration", Math.floor(min / 60), min % 60);
}

const time = (ms, timeZone, lang) => esc(formatTime(new Date(ms), timeZone, lang));

function contactLine(plan, timeZone, lang) {
  if (plan.every) return t(lang, "contactEvery", formatDuration(plan.every, lang));
  if (plan.by) return t(lang, "contactBy", time(plan.by, timeZone, lang));
  return t(lang, "contactNone");
}

function planLines(plan, timeZone, lang) {
  const out = [];
  if (plan.route) out.push(t(lang, "route", esc(plan.route)));
  out.push(contactLine(plan, timeZone, lang));
  out.push(t(lang, "backBy", time(plan.deadline, timeZone, lang)));
  if (plan.ifSilent) out.push(t(lang, "ifSilent", esc(plan.ifSilent)));
  return out;
}

export function formatPlanSet(plan, timeZone, lang = "ru") {
  return [
    t(lang, "planTitle", esc(plan.name)),
    ...planLines(plan, timeZone, lang),
    t(lang, "planWillTell"),
    t(lang, "notSos"),
  ].join("\n");
}

export function lastPlace(contact, timeZone, lang) {
  if (!contact || contact.lat === null || contact.lat === undefined) return t(lang, "noPlace");
  const lat = Number(contact.lat).toFixed(5);
  const lon = Number(contact.lon).toFixed(5);
  const links = mapLinks(lat, lon, lang)
    .map(([name, url]) => `<a href="${esc(url)}">${name}</a>`)
    .join(" · ");
  const when = contact.placeTime ? time(contact.placeTime, timeZone, lang) : "";
  return t(lang, "lastPlace", when, `<code>${lat}, ${lon}</code>\n${links}`);
}

// Whom to call and the words to read out, with the position as plain numbers:
// the group may be frightened and not know what the rescuers need.
export function rescueLines(doKey, textKey, since, contact, env, lang) {
  const phone = esc(String(env.RESCUE_PHONE || "").trim() || "112");
  const placed = contact && contact.lat !== null && contact.lat !== undefined;
  const place = placed
    ? t(
        lang,
        "rescuePlace",
        `${Number(contact.lat).toFixed(5)}, ${Number(contact.lon).toFixed(5)}`,
        contact.placeTime ? time(contact.placeTime, env.TIME_ZONE || "UTC", lang) : "",
      )
    : t(lang, "rescueNoPlace");
  return [t(lang, doKey, phone), `<blockquote>${t(lang, textKey, since, place)}</blockquote>`];
}

// The last contact's time, or null: «since the plan was set».
function heardSince(contact, timeZone, lang) {
  return contact?.time ? time(contact.time, timeZone, lang) : null;
}

const planRescue = (plan, contact, env, timeZone, lang) =>
  rescueLines(
    "rescueDo",
    "rescueSilent",
    time(contact?.time || plan.start, timeZone, lang),
    contact,
    { ...env, TIME_ZONE: timeZone },
    lang,
  );

export function formatSilence(plan, contact, due, timeZone, lang = "ru", env = {}) {
  return [
    t(lang, "silence", esc(plan.name), heardSince(contact, timeZone, lang)),
    t(lang, "waitedUntil", time(due, timeZone, lang)),
    lastPlace(contact, timeZone, lang),
    ...planLines(plan, timeZone, lang),
    ...planRescue(plan, contact, env, timeZone, lang),
    t(lang, "notSos"),
  ].join("\n");
}

export function formatDeadline(plan, contact, timeZone, lang = "ru", env = {}) {
  return [
    t(lang, "deadlineMissed", esc(plan.name), time(plan.deadline, timeZone, lang)),
    t(lang, "lastContact", heardSince(contact, timeZone, lang)),
    lastPlace(contact, timeZone, lang),
    ...planLines(plan, timeZone, lang),
    ...planRescue(plan, contact, env, timeZone, lang),
    t(lang, "notSos"),
  ].join("\n");
}

export function formatBack(plan, contact, alertedAt, timeZone, lang = "ru") {
  return t(
    lang,
    "contactBack",
    esc(plan.name),
    time(contact.time, timeZone, lang),
    formatDuration(contact.time - (plan.silentSince || alertedAt), lang),
  );
}

export function formatStatus(plan, contact, now, timeZone, lang = "ru") {
  if (!plan) return t(lang, "noPlan");
  const due = dueAt(plan, contact);
  return [
    t(lang, "planTitle", esc(plan.name)),
    ...planLines(plan, timeZone, lang),
    t(lang, "lastContact", heardSince(contact, timeZone, lang)),
    due ? t(lang, "dueBy", time(due, timeZone, lang)) : t(lang, "noSchedule"),
    plan.alerted ? t(lang, "alreadyAlerted") : "",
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

export function graceMs(env) {
  const n = Number.parseFloat(env.SILENCE_GRACE_MIN);
  return (Number.isFinite(n) && n >= 0 ? n : 30) * MINUTE;
}

// What the group was told of the last place: see watchPlace in src/track.js.
export const placeOf = ({ contact: c }) => ({ lat: c?.lat ?? null, lon: c?.lon ?? null });

// One step of the watch; gives the messages to post to the group, one by one:
// with each of them the plan already knows of that one and not of the next.
export function* planSteps(state, env, now) {
  const plan = state.plan;
  if (!plan) return;
  const tz = env.TIME_ZONE || "UTC";
  const lang = langOf(env, state);
  const contact = state.contact;

  // Points sent before the alert can come after it: a contact newer than the
  // silence counts, unless the next one is overdue already.
  const next = dueAt(plan, contact);
  const late = next !== null && now > next + graceMs(env);
  if (plan.alerted && contact?.time > (plan.silentSince ?? plan.alertedAt) && !late) {
    const text = formatBack(plan, contact, plan.alertedAt, tz, lang);
    plan.alerted = false;
    plan.silentSince = null;
    yield { text, silent: false, log: "plan: contact is back" };
  }
  const due = dueAt(plan, contact);
  if (!plan.alerted && due !== null && now > due + graceMs(env)) {
    plan.alerted = true;
    plan.alertedAt = now;
    plan.silentSince = contact?.time > plan.start ? contact.time : plan.start;
    state.place = placeOf(state);
    yield { text: formatSilence(plan, contact, due, tz, lang, env), silent: false, alarm: "plan", log: "plan: silence alert" };
  }
  if (!plan.deadlineAlerted && now > plan.deadline + graceMs(env)) {
    plan.deadlineAlerted = true;
    plan.deadlineAt = now;
    state.place = placeOf(state);
    yield { text: formatDeadline(plan, contact, tz, lang, env), silent: false, alarm: "deadline", log: "plan: deadline alert" };
  }
  // A plan nobody closed ends a week after its deadline, quietly.
  if (now > plan.deadline + 7 * 24 * HOUR) state.plan = null;
}
