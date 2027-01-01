// The world of the cron's tests: the track's alarm and whole trips.
import { afterEach, beforeEach } from "node:test";

import { STATE_KEY, runCron } from "../src/scheduled.js";
import { ENV, besideTidy, fakeKV, fakeTelegram, kml, placemark } from "./fixtures.js";

export const MIN = 60_000;
export const HOUR = 60 * MIN;
export const T0 = Date.UTC(2026, 11, 13, 5, 0); // 10:00 in Tashkent
export const OWNER = 111;
export const ev = (id, ms, event, extra = {}) => placemark({ id, when: new Date(ms).toISOString(), event, ...extra });
export const point = (id, ms, extra) => ev(id, ms, "Tracking message received.", extra);
export const off = (id, ms) => ev(id, ms, "Tracking turned off from device.");

// The Worker's pauses between two writes to one KV key: no test waits for them.
const realTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...args) => realTimeout(fn, ms === 1100 ? 0 : ms, ...args);

// The Worker's log lines of the running test.
export function captureLogs() {
  const logs = [];
  const realLog = console.log;
  beforeEach(() => {
    logs.length = 0;
    console.log = (...a) => logs.push(a.join(" "));
  });
  afterEach(() => {
    console.log = realLog;
  });
  return logs;
}

// `w.dated`: the feed answers as Garmin's does, with the events between d1 and d2.
function between(feed, q) {
  const ms = (key, otherwise) => (q.has(key) ? Date.parse(q.get(key)) : otherwise);
  const [from, to] = [ms("d1", 0), ms("d2", Infinity)];
  return feed.filter((p) => {
    const time = Date.parse(/<when>([^<]+)/.exec(p)[1]);
    return time >= from && time <= to;
  });
}

// The cron after the update, with a feed, Telegram and the owner's inbox.
// `all`: the resting post, the estimate and the clean-up are recorded with the
// other calls (never in `group` and `owner`). `w.wrap` stands before Telegram.
export function setup({ tracking = { on: false, time: T0 - HOUR }, plan, env = {}, tg = {}, all = false } = {}) {
  const state = { month: "2026-12", fullAt: T0, ids: {}, owner: String(OWNER), tracking, plan };
  const kv = fakeKV({ [STATE_KEY]: JSON.stringify(state) });
  const telegram = fakeTelegram(tg);
  const w = { kv, telegram, feed: [], inbox: [], feedCalls: [] };
  const tell = (url, init) => (w.wrap || telegram.impl)(url, init);
  const answer = all ? tell : besideTidy(tell);
  w.impl = async (url, init) => {
    if (url.startsWith("https://share.garmin.com/")) {
      w.feedCalls.push(url);
      if (typeof w.feed === "number") return new Response("", { status: w.feed });
      if (typeof w.feed === "string") return new Response(w.feed, { status: 200 });
      if (w.dated) return new Response(kml(between(w.feed, new URL(url).searchParams)), { status: 200 });
      return new Response(kml(w.feed), { status: 200 });
    }
    if (url.endsWith("/getUpdates")) {
      return new Response(JSON.stringify({ ok: true, result: w.inbox.splice(0) }), { status: 200 });
    }
    return answer(url, init);
  };
  w.env = {
    ...ENV,
    STATE: kv,
    MAPSHARE_NAME: "TESTMAP",
    SILENCE_GRACE_MIN: "30",
    LIVE_STOP_AFTER_MIN: "180",
    TRACK_SILENCE_HOURS: "5",
    ...env,
  };
  w.run = (at) => runCron(w.env, at, w.impl);
  w.says = (text, id = 1) =>
    w.inbox.push({
      update_id: id,
      message: { text, chat: { id: OWNER, type: "private" }, from: { id: OWNER, first_name: "Сэм" } },
    });
  // The reminders of an alarm have their own tests (alarm.test.js).
  const texts = (chat) =>
    telegram.calls
      .filter((c) => c.method === "sendMessage" && c.payload.chat_id === chat && !/(?:^🔔)|оценка расходов|похода нет|Поход идёт/.test(c.payload.text))
      .map((c) => c.payload);
  w.group = () => texts(ENV.TELEGRAM_CHAT_ID);
  w.owner = () => texts(OWNER);
  w.state = () => JSON.parse(kv.store.get(STATE_KEY));
  return w;
}
