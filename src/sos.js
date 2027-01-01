// The device's SOS, as the MapShare feed shows it: one loud message to the
// group with the last position and what to tell the rescuers, and one more when
// the SOS is cancelled. The bot only passes on what it sees and calls nobody;
// the call itself goes from the device to Garmin's response center.
//
// It is a best effort. Garmin's «About inReach KML Feeds» lists the events
// «Emergency initiated / confirmed / canceled» and the field «In Emergency»,
// but says that messages sent in SOS mode are omitted from ordinary feeds. So
// no SOS message here never means that there is no SOS.
//
// The feed can bring events late and out of order, so state.sos keeps facts
// whose order of arrival does not matter — the newest time of each kind — and
// the stage of the SOS is worked out from them (`stage`):
//   declared — «Emergency initiated» or «confirmed»
//   mark     — an event with «In Emergency»
//   clear    — an event without it, once the mark has been seen
//   canceled — «Emergency canceled»
// plus `from` (older events are ignored), `since` (when this SOS began), `end`
// (the first clear after its last sign: a sign that comes late but is older
// than that belongs to the same SOS),
// `told` (the stage the group has heard of), `toldEnd` and `toldMark` (up to
// when the end it has heard of covers the events and the marks). Times only:
// the position is state.contact.

import { langOf, t } from "./i18n.js";
import { lastPlace, rescueLines } from "./plan.js";
import { esc, formatTime } from "./telegram.js";

const HOUR = 60 * 60_000;
// The first run after an update looks back this far, like the feed's window.
const LOOK_BACK = 6 * HOUR;
// An SOS nobody cancelled must not hide the next one.
const STALE = 24 * HOUR;

// The mark can outlive the cancel by a few points.
const LINGER = HOUR;

const isCancel = (e) => /^emergency cancell?ed/i.test(String(e.event).trim());
const isDeclared = (e) => /^emergency (initiated|confirmed)/i.test(String(e.event).trim());
const lastSign = (s) => Math.max(s.declared || 0, s.mark || 0);

export function noteSos(state, events, now) {
  state.sos ??= { from: now - LOOK_BACK };
  const s = state.sos;
  const newest = (key, time) => {
    s[key] = Math.max(s[key] || 0, time);
  };
  for (const e of events || []) {
    if (e.time <= s.from) continue;
    if (isCancel(e)) {
      newest("canceled", e.time);
    } else if (isDeclared(e) || e.emergency) {
      if (s.told === "sos" && e.time - lastSign(s) > STALE) {
        s.from = e.time - 1;
        delete s.told;
        delete s.since;
      }
      if (isDeclared(e)) newest("declared", e.time);
      if (e.emergency) newest("mark", e.time);
    } else if (s.mark) {
      newest("clear", e.time);
    }
  }
  noteEnd(s, events || []);
  noteSince(s, events || []);
}

function noteEnd(s, events) {
  const clears = events.filter((e) => !isCancel(e) && !isDeclared(e) && !e.emergency).map((e) => e.time);
  const after = [...clears, s.end || 0, s.clear || 0].filter((time) => time > lastSign(s));
  if (s.mark && after.length) s.end = Math.min(...after);
  else delete s.end;
}

const isActive = (s) =>
  (s.declared || 0) > (s.canceled || 0) || (s.mark || 0) > (s.canceled ? s.canceled + LINGER : 0);

// The first sign of this SOS: after the cancel of the one before it and after
// what the group has been told is over.
function noteSince(s, events) {
  const canceled = s.canceled || 0;
  const [after, until] = isActive(s)
    ? [Math.max(canceled, s.toldEnd || 0), Infinity]
    : [s.toldEnd || 0, canceled];
  const marksAfter = Math.max(after, s.toldMark || 0, isActive(s) && canceled ? canceled + LINGER : 0);
  const within = (time, bound = after) => time > Math.max(bound, s.from) && time <= until;
  const times = (seen, known, bound) =>
    [...events.filter(seen).map((e) => e.time), known || 0].filter((time) => within(time, bound));
  const signs = [
    ...times(isDeclared, s.declared, after),
    ...times((e) => e.emergency && !isCancel(e), s.mark, marksAfter),
  ];
  const since = signs.length ? Math.min(...signs) : null;
  if (since !== null) s.since = s.since && within(s.since) ? Math.min(s.since, since) : since;
}

// «sos», «gone» (the feed stopped showing it, nobody cancelled), «canceled»,
// or null: nothing the group should know of.
function stage(s) {
  if (!s?.since) return null;
  if (!isActive(s)) return s.canceled >= s.since ? "canceled" : null;
  return (s.mark || 0) >= s.since && (s.clear || 0) > lastSign(s) ? "gone" : "sos";
}

// An SOS the group may still need to read about: «sos» or «gone», else null.
// `after`: one that is older than the last trip cleaned is history.
export function sosOpen(s, after = 0) {
  const now = stage(s);
  return now && now !== "canceled" && lastSign(s) > after ? now : null;
}

// What the group has to hear: the stage it has not heard of, or the same end
// again after a new sign.
export function watchSos(state, env) {
  const s = state.sos;
  const now = stage(s);
  if (!now) return [];
  const newer = (s.declared || 0) > s.toldEnd || (s.mark || 0) > s.toldMark;
  if (now === s.told && (now === "sos" || !newer)) return [];
  const tz = env.TIME_ZONE || "UTC";
  const lang = langOf(env, state);
  const time = (ms) => esc(formatTime(new Date(ms), tz, lang));
  const since = time(s.since);
  // «Gone» is no all-clear: a group that does not know yet hears it all.
  const whole = now === "sos" || (now === "gone" && s.told !== "sos");
  let over = null;
  if (now === "gone") over = t(lang, "sosGone", time(s.clear), since);
  if (now === "canceled") over = t(lang, "sosCanceled", time(s.canceled), since);
  s.told = now;
  if (now === "gone") s.toldEnd = s.toldMark = s.end;
  if (now === "canceled") {
    s.toldEnd = s.canceled;
    s.toldMark = s.canceled + LINGER;
  }
  const lines = whole
    ? [
        t(lang, "sos", since),
        ...(over ? [over] : []),
        lastPlace(state.contact, tz, lang),
        ...rescueLines("sosDo", "rescueSos", since, state.contact, env, lang),
        t(lang, "sosNote"),
      ]
    : [over, t(lang, "sosEndDo")];
  return [{ text: lines.join("\n"), silent: false, alarm: whole ? "sos" : undefined, log: `sos: ${now === "sos" ? "alert" : now}` }];
}
