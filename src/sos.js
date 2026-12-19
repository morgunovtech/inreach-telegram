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
// one also `on`, `since`, `told` (the group knows) and `flag` (the feed has
// shown «In Emergency»); after it `ended` («canceled» from the device, or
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
    if (e.time <= s.time) continue;
    const name = String(e.event).trim();
    const declared = /^emergency (initiated|confirmed)/i.test(name);
    if (/^emergency cancell?ed/i.test(name)) {
      end(state, "canceled", e.time);
    } else if (declared || e.emergency) {
      // The flag can outlive the cancel by a point or two.
      if (!declared && s.ended === "canceled" && e.time - s.endedAt < HOUR) continue;
      if (!s.on || e.time - s.time > STALE) state.sos = { time: e.time, on: true, since: e.time, told: false };
      state.sos.time = e.time;
      if (e.emergency) state.sos.flag = true;
    } else if (s.on && s.flag) {
      end(state, "gone", e.time);
    }
  }
}

function end(state, ended, time) {
  const { on, since } = state.sos;
  state.sos = { time, ended, endedAt: time, ...(on ? { since } : {}) };
}

// What the group has to hear; `since` without `on` is an end not yet told.
export function watchSos(state, env) {
  const s = state.sos;
  if (!s?.since || s.told) return [];
  const tz = env.TIME_ZONE || "UTC";
  const lang = langOf(env, state);
  const time = (ms) => esc(formatTime(new Date(ms), tz, lang));
  const since = time(s.since);
  if (s.on) {
    s.told = true;
    const text = [
      t(lang, "sos", since),
      lastPlace(state.contact, tz, lang),
      ...rescueLines("sosDo", "rescueSos", since, state.contact, env, lang),
      t(lang, "sosNote"),
    ].join("\n");
    return [{ text, silent: false, log: "sos: alert" }];
  }
  delete s.since;
  const text = [t(lang, s.ended === "canceled" ? "sosCanceled" : "sosGone", time(s.endedAt), since), t(lang, "sosEndDo")];
  return [{ text: text.join("\n"), silent: false, log: `sos: ${s.ended}` }];
}
