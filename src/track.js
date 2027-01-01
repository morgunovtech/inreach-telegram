// The track's silence alarm: tracking is on and nothing — no track point,
// message or check-in — came for TRACK_SILENCE_HOURS. It needs no plan and
// nothing from the owner but Start and Stop Tracking on the device. Like the
// plan's watch (src/plan.js), it is a message to the group, not SOS.
//
// state.tracking: { on, time } — the newest event that says whether tracking is
// on, and its time; while the group has been told, also `alerted` («silence»,
// or «blind»: the feed does not answer, so nobody can tell) and `quietSince`;
// `gaveUp`: the watch ended by itself after a week of silence.

import { byId, isToggle, trackingState } from "./feed.js";
import { langOf, t } from "./i18n.js";
import { formatDuration, graceMs, lastPlace, placeOf, rescueLines } from "./plan.js";
import { esc, formatTime } from "./telegram.js";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const GIVE_UP = 7 * 24 * HOUR;
// A feed that missed a few runs is not worth a message.
const FEED_DOWN = 30 * MINUTE;
export const feedIsDown = (state, now) => Boolean(state.feedDownSince && now - state.feedDownSince >= FEED_DOWN);

// 0 turns the alarm off.
export function trackLimit(env, plan) {
  const n = Number.parseFloat(env.TRACK_SILENCE_HOURS);
  const limit = (Number.isFinite(n) && n >= 0 ? n : 5) * HOUR;
  // A plan that promises contact more rarely than that is the owner's word. The
  // minute lets the plan's alert go first: one silence, one alarm.
  return limit && plan?.every ? Math.max(limit, plan.every + graceMs(env) + MINUTE) : limit;
}

export function noteTracking(state, events, now) {
  // The first run after an update starts from «off»: a trip that ended before
  // it must not raise an alarm. The next track point turns it on.
  state.tracking ??= { on: false, time: now };
  const s = state.tracking;
  for (const e of events || []) {
    // The reply to a MapShare «Locate» is billed as a point but is not a track.
    const says = /^location received/i.test(String(e.event).trim()) ? null : trackingState(e.event);
    if (!says || e.time < s.time) continue;
    // One time: only the button counts, and the later press wins; one
    // already counted (the daily recount) does not count again.
    const toggle = isToggle(e.event);
    if (e.time === s.time && ((says === "on" && !toggle) || (s.id && byId(e.id, s.id) <= 0))) continue;
    if (says === "on") delete s.over;
    s.on = says === "on";
    s.time = e.time;
    if (toggle) s.id = e.id;
    else delete s.id;
    delete s.gaveUp;
  }
}

// Stopped on the device, not by «I'm back» or by a week of silence.
export const stoppedOnDevice = ({ tracking: s }) => Boolean(s && !s.on && s.id && !s.gaveUp);
// … and that trip is not over yet: after «I'm back» a stop may come alone.
export const tripStopped = (state) => stoppedOnDevice(state) && !state.tracking.over;

// The owner says they are back: quiet until the next track point.
export function disarm(state, now) {
  state.rested = undefined;
  state.tracking = { on: false, time: now, over: true };
}

const lastHeard = (state) => state.contact?.time || state.tracking.time;
// With a plan of regular contact the clock starts where the plan's does.
const waitingSince = (state) => Math.max(lastHeard(state), state.plan?.every ? state.plan.start : 0);

// The line of «📍 Status»: when the alarm is due, or what the group already
// knows. Empty when it is not armed, or when the plan's alert says it all.
export function trackStatus(state, env, now) {
  const limit = trackLimit(env, state.plan);
  const s = state.tracking;
  if (!limit || !s?.on || state.plan?.alerted) return "";
  const lang = langOf(env, state);
  if (s.alerted) return t(lang, s.alerted === "blind" ? "trackStatusBlind" : "trackStatusTold");
  const due = waitingSince(state) + limit;
  // Overdue and not told: the alert goes out in a moment, waits for the feed,
  // or Telegram did not take it.
  return t(lang, due > now ? "trackArmed" : "trackOverdue", esc(formatTime(new Date(due), env.TIME_ZONE || "UTC", lang)));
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
  const overdue = now - waitingSince(state) >= limit;

  const signal = heard > s.quietSince;
  if (s.alerted && (signal ? quiet < limit || !s.on : !s.on && !s.gaveUp)) {
    const blind = s.alerted === "blind";
    let text = t(lang, "trackBack", time(heard), formatDuration(heard - s.quietSince, lang));
    // «Tracking turned off» that came late and is older than the last signal.
    if (!signal) text = t(lang, "trackWasOff", time(s.time));
    // A mail says the device is alive, not that the feed answers again.
    else if (blind && !state.feedDownSince) text = t(lang, "trackSeenAgain", time(heard));
    delete s.alerted;
    delete s.quietSince;
    delete s.gaveUp;
    return planBack ? [] : [{ text, silent: blind, log: signal ? "track: contact is back" : "track: was turned off" }];
  }
  if (!s.on || !overdue) return [];
  if (quiet > GIVE_UP) {
    // Most likely switched off without Stop Tracking; the next point arms it.
    // A group that was told still gets the message when a signal comes.
    s.on = false;
    s.gaveUp = true;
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
  state.place = placeOf(state);
  const text = [
    t(lang, "trackSilence", time(heard)),
    t(lang, "trackSilenceWhy", formatDuration(quiet, lang)),
    lastPlace(state.contact, tz, lang),
    ...rescueLines("trackSilenceDo", "rescueSilent", time(heard), state.contact, env, lang),
    t(lang, "notSos"),
  ].join("\n");
  return [{ text, silent: false, alarm: "track", log: "track: silence alert" }];
}

// An alarm gives the last place known then. A point sent after it can come later
// and still be too old to end the alarm: whoever calls the rescuers needs the
// newer place, unless it is the same one. state.place: what the group was told.
// After «not back in time» the device may well go on sending: the map shows
// that, and only a point sent before that alert is passed on.
const MOVED = 0.002; // about 200 m

export function watchPlace(state, env) {
  const silent = Boolean(state.plan?.alerted || state.tracking?.alerted === "silence");
  if (!silent && !state.plan?.deadlineAlerted) {
    delete state.place;
    return [];
  }
  const now = placeOf(state);
  const told = (state.place ??= now);
  const near = (key) => told[key] !== null && Math.abs(now[key] - told[key]) < MOVED;
  if (now.lat === null || (near("lat") && near("lon"))) return [];
  if (!silent && !(state.contact.placeTime <= state.plan.deadlineAt)) return [];
  state.place = now;
  const lang = langOf(env, state);
  const text = `${t(lang, silent ? "newerPlace" : "newerPlaceLate")}\n${lastPlace(state.contact, env.TIME_ZONE || "UTC", lang)}`;
  return [{ text, silent: false, log: "alarm: a newer place" }];
}
