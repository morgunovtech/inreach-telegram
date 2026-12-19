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
// state.sos: { time } — the newest event that said anything about SOS; during
// one also `on`, `since`, `declared` (the newest «initiated» or «confirmed»),
// `told` (the group knows) and `flag` (the feed has shown «In Emergency»);
// after it `ended` («canceled» from the device, or
// «gone» from the feed) and `endedAt`. No position: that is state.contact.

import { langOf, t } from "./i18n.js";
import { lastPlace, rescueLines } from "./plan.js";
import { esc, formatTime } from "./telegram.js";

const HOUR = 60 * 60_000;
// The first run after an update looks back this far, like the feed's window.
const LOOK_BACK = 6 * HOUR;
// An SOS nobody cancelled must not hide the next one.
const STALE = 24 * HOUR;

export function noteSos(state, events, now) {
  state.sos ??= { time: now - LOOK_BACK };
  for (const e of events || []) {
    const s = state.sos;
    const name = String(e.event).trim();
    const declared = /^emergency (initiated|confirmed)/i.test(name);
    if (/^emergency cancell?ed/i.test(name)) {
      // It may reach the feed after a newer point that still has the mark.
      const after = s.on ? Math.max(s.since, s.declared || 0) : s.time;
      if (e.time > after) end(state, "canceled", e.time);
      continue;
    }
    if (e.time <= s.time) continue;
    if (declared || e.emergency) {
      // The flag can outlive the cancel by a point or two.
      if (!declared && s.ended === "canceled" && e.time - s.endedAt < HOUR) continue;
      if (!s.on || e.time - s.time > STALE) state.sos = { time: e.time, on: true, since: e.time, told: false };
      state.sos.time = e.time;
      if (declared) state.sos.declared = e.time;
      if (e.emergency) state.sos.flag = true;
    } else if (s.on && s.flag) {
      end(state, "gone", e.time);
    }
  }
}

function end(state, ended, time) {
  const s = state.sos;
  state.sos = { time: Math.max(s.time, time), ended, endedAt: time };
  if (s.since) Object.assign(state.sos, { since: s.since, told: s.told });
}

// What the group has to hear; `since` without `on` is an end not yet told.
export function watchSos(state, env) {
  const s = state.sos;
  if (!s?.since || (s.on && s.told)) return [];
  const tz = env.TIME_ZONE || "UTC";
  const lang = langOf(env, state);
  const time = (ms) => esc(formatTime(new Date(ms), tz, lang));
  const since = time(s.since);
  const gone = s.ended === "gone";
  const over = s.on ? null : t(lang, gone ? "sosGone" : "sosCanceled", time(s.endedAt), since);
  // «Gone» is no all-clear: a group that was not told yet hears it all.
  if (s.on || (gone && !s.told)) {
    if (s.on) s.told = true;
    else delete s.since;
    const text = [
      t(lang, "sos", since),
      ...(over ? [over] : []),
      lastPlace(state.contact, tz, lang),
      ...rescueLines("sosDo", "rescueSos", since, state.contact, env, lang),
      t(lang, "sosNote"),
    ].join("\n");
    return [{ text, silent: false, log: "sos: alert" }];
  }
  delete s.since;
  return [{ text: `${over}\n${t(lang, "sosEndDo")}`, silent: false, log: `sos: ${s.ended}` }];
}
