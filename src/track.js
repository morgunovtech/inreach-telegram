// The track's silence alarm: tracking is on and nothing — no track point,
// message or check-in — came for TRACK_SILENCE_HOURS. It needs no plan and
// nothing from the owner but Start and Stop Tracking on the device. Like the
// plan's watch (src/plan.js), it is a message to the group, not SOS.
//
// state.tracking: { on, time } — the newest event that says whether tracking is
// on, and its time; while the group has been told, also `alerted` («silence»,
// or «blind»: the feed does not answer, so nobody can tell) and `quietSince`.

import { trackingState } from "./feed.js";
import { langOf, t } from "./i18n.js";
import { formatDuration, graceMs, lastPlace } from "./plan.js";
import { esc, formatTime } from "./telegram.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const GIVE_UP = 7 * 24 * HOUR;
// A feed that missed a few runs is not worth a message.
const FEED_DOWN = 30 * MINUTE;

// 0 turns the alarm off.
export function trackLimit(env, plan) {
  const n = Number.parseFloat(env.TRACK_SILENCE_HOURS);
  const limit = (Number.isFinite(n) && n >= 0 ? n : 5) * HOUR;
  // A plan that promises contact more rarely than that is the owner's word.
  return limit && plan?.every ? Math.max(limit, plan.every + graceMs(env)) : limit;
}

export function noteTracking(state, events, now) {
  // The first run after an update starts from «off»: a trip that ended before
  // it must not raise an alarm. The next track point turns it on.
  state.tracking ??= { on: false, time: now };
  const s = state.tracking;
  for (const e of events || []) {
    // The reply to a MapShare «Locate» is billed as a point but is not a track.
    const says = /^location received/i.test(String(e.event).trim()) ? null : trackingState(e.event);
    if (!says || e.time < s.time || (e.time === s.time && says === "on")) continue;
    s.on = says === "on";
    s.time = e.time;
  }
}

// The owner says they are back: quiet until the next track point. Returns
// whether the group had been told about the silence.
export function disarm(state, now) {
  const told = Boolean(state.tracking?.alerted);
  state.tracking = { on: false, time: now };
  return told;
}

const lastHeard = (state) => state.contact?.time || state.tracking.time;

// When the alarm is due, or null when it is not armed.
export function trackDue(state, env) {
  const limit = trackLimit(env, state.plan);
  return limit && state.tracking?.on ? lastHeard(state) + limit : null;
}

// One step of the alarm; returns the messages to post to the group. `planBack`:
// the plan's watch has just told the group that contact is back.
export function watchTrack(state, env, now, planBack = false) {
  const s = state.tracking;
  const limit = trackLimit(env, state.plan);
  if (!s || !limit) return [];
  const tz = env.TIME_ZONE || "UTC";
  const lang = langOf(env, state);
  const time = (ms) => esc(formatTime(new Date(ms), tz, lang));
  const heard = lastHeard(state);
  const quiet = now - heard;

  if (s.alerted && heard > s.quietSince && (quiet < limit || !s.on)) {
    const blind = s.alerted === "blind";
    const text = blind
      ? t(lang, "trackSeenAgain", time(heard))
      : t(lang, "trackBack", time(heard), formatDuration(heard - s.quietSince, lang));
    delete s.alerted;
    delete s.quietSince;
    return planBack ? [] : [{ text, silent: blind, log: "track: contact is back" }];
  }
  if (!s.on || quiet < limit) return [];
  if (quiet > GIVE_UP) {
    // Most likely switched off without Stop Tracking; the next point arms it.
    state.tracking = { on: false, time: s.time };
    return [];
  }
  // The plan's alert has already told the group about this silence.
  if (s.alerted === "silence" || state.plan?.alerted) return [];

  if (state.feedDownSince) {
    if (s.alerted || now - state.feedDownSince < FEED_DOWN) return [];
    s.alerted = "blind";
    s.quietSince = heard;
    const text = [
      t(lang, "trackBlind", time(heard)),
      t(lang, "trackBlindWhy"),
      lastPlace(state.contact, tz, lang),
      t(lang, "notSos"),
    ].join("\n");
    return [{ text, silent: true, log: "track: cannot check, the feed is down" }];
  }
  s.alerted = "silence";
  s.quietSince = heard;
  const text = [
    t(lang, "trackSilence", time(heard)),
    t(lang, "trackSilenceWhy", formatDuration(quiet, lang)),
    lastPlace(state.contact, tz, lang),
    t(lang, "trackSilenceDo"),
    t(lang, "notSos"),
  ].join("\n");
  return [{ text, silent: false, log: "track: silence alert" }];
}
