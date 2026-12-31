import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { buttons } from "../src/bot.js";
import { STATE_KEY, runCron } from "../src/scheduled.js";
import { ENV, fakeKV, fakeTelegram, kml, placemark } from "./fixtures.js";

let logs;
const realLog = console.log;
beforeEach(() => {
  logs = [];
  console.log = (...a) => logs.push(a.join(" "));
});
afterEach(() => {
  console.log = realLog;
});

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.UTC(2026, 11, 13, 5, 0); // 10:00 in Tashkent
const OWNER = 111;
const ev = (id, ms, event, extra = {}) => placemark({ id, when: new Date(ms).toISOString(), event, ...extra });
const point = (id, ms, extra) => ev(id, ms, "Tracking message received.", extra);
const off = (id, ms) => ev(id, ms, "Tracking turned off from device.");

// The cron after the update, with a feed, Telegram and the owner's inbox.
function setup({ tracking = { on: false, time: T0 - HOUR }, plan, env = {}, tg = {} } = {}) {
  const state = { month: "2026-12", fullAt: T0, ids: {}, owner: String(OWNER), tracking, plan };
  const kv = fakeKV({ [STATE_KEY]: JSON.stringify(state) });
  const telegram = fakeTelegram(tg);
  const w = { kv, telegram, feed: [], inbox: [], feedCalls: [] };
  w.impl = async (url, init) => {
    if (url.startsWith("https://share.garmin.com/")) {
      w.feedCalls.push(url);
      if (typeof w.feed === "number") return new Response("", { status: w.feed });
      if (typeof w.feed === "string") return new Response(w.feed, { status: 200 });
      return new Response(kml(w.feed), { status: 200 });
    }
    if (url.endsWith("/getUpdates")) {
      return new Response(JSON.stringify({ ok: true, result: w.inbox.splice(0) }), { status: 200 });
    }
    return telegram.impl(url, init);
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
  const texts = (chat) =>
    telegram.calls
      .filter((c) => c.method === "sendMessage" && c.payload.chat_id === chat && !/оценка расходов|Как читать эту группу/.test(c.payload.text))
      .map((c) => c.payload);
  w.group = () => texts(ENV.TELEGRAM_CHAT_ID);
  w.owner = () => texts(OWNER);
  w.state = () => JSON.parse(kv.store.get(STATE_KEY));
  return w;
}

const on = (id, ms, extra) => ev(id, ms, "Tracking turned on from device.", extra);
const isGuide = (c) => c.method === "sendMessage" && /Как читать эту группу/.test(c.payload.text);
const sent = (w, method) => w.telegram.calls.filter((c) => c.method === method);
const plan = (extra = {}) => ({
  name: "Сэм",
  route: "Чимган",
  ifSilent: "",
  every: 2 * HOUR,
  by: null,
  start: T0,
  deadline: T0 + 48 * HOUR,
  alerted: false,
  deadlineAlerted: false,
  ...extra,
});

// The device stamps events in 15-second steps: Stop and Start pressed one after
// the other come with one time. Garmin's ids keep the order.
test("a stop and a new start with one time: tracking is on, and the live location opens", async () => {
  for (const order of [(a, b) => [a, b], (a, b) => [b, a]]) {
    const w = setup({ tracking: { on: true, time: T0 } });
    w.feed = order(off("270675479", T0 + 20 * MIN), on("270675486", T0 + 20 * MIN));
    await w.run(T0 + 25 * MIN);
    assert.equal(w.state().tracking.on, true);
    assert.equal(sent(w, "sendLocation").length, 1);
    await w.run(T0 + 30 * MIN); // the same events are read again
    assert.equal(w.state().tracking.on, true);
    assert.equal(sent(w, "sendLocation").length, 1);
    await w.run(T0 + 20 * MIN + 5 * HOUR);
    assert.match(w.group()[0].text, /Давно нет сигнала/);
  }
});

test("a start that comes one read after a stop with the same time counts", async () => {
  const w = setup({ tracking: { on: true, time: T0 } });
  w.feed = [off("99", T0 + 20 * MIN)];
  await w.run(T0 + 25 * MIN);
  assert.equal(w.state().tracking.on, false);
  w.feed.push(on("100", T0 + 20 * MIN));
  await w.run(T0 + 30 * MIN);
  assert.equal(w.state().tracking.on, true);
  assert.equal(sent(w, "sendLocation").length, 1);
});

test("a state saved before 1.5.0 is healed by the start the bot had refused", async () => {
  const w = setup({ tracking: { on: false, time: T0 } });
  const s = w.state();
  s.seen = T0;
  w.kv.store.set(STATE_KEY, JSON.stringify(s));
  w.feed = [off("99", T0), on("100", T0)];
  await w.run(T0 + 30 * MIN);
  assert.equal(w.state().tracking.on, true);
  assert.equal(sent(w, "sendLocation").length, 1);
});

test("a start and a stop with one time, and a last point with the stop's time: tracking is off", async () => {
  for (const feed of [
    [on("99", T0), off("100", T0)],
    [off("100", T0), on("99", T0)],
    [off("99", T0), point("100", T0)],
  ]) {
    const w = setup({ tracking: { on: true, time: T0 - HOUR } });
    w.feed = feed;
    await w.run(T0 + 5 * MIN);
    await w.run(T0 + 10 * MIN);
    assert.equal(w.state().tracking.on, false);
    assert.equal(w.state().live ?? null, null);
  }
});

test("an SOS that reaches the feed seven hours late, also over the new year, is told at once", async () => {
  const garmin = (w, events) => {
    const impl = w.impl;
    w.impl = async (url, init) => {
      if (url.startsWith("https://share.garmin.com/")) {
        const from = Date.parse(new URL(url).searchParams.get("d1").toUpperCase());
        w.feed = events.filter((e) => e.time >= from).map((e) => e.mark);
      }
      return impl(url, init);
    };
    w.run = (at) => runCron(w.env, at, w.impl);
  };
  // In the middle of the month, and pressed an hour before the new year.
  for (const time of [T0 + HOUR, Date.UTC(2026, 11, 31, 18, 0)]) {
    const w = setup({ tracking: { on: true, time: time - HOUR } });
    w.kv.store.set(STATE_KEY, JSON.stringify({ ...w.state(), fullAt: time }));
    garmin(w, [{ time, mark: ev("7", time, "Emergency initiated.", { emergency: "True" }) }]);
    await w.run(time - 5 * MIN);
    await w.run(time + 7 * HOUR);
    assert.match(w.group()[0].text, /SOS с inReach/);
  }
});

test("the feed is down with no track on: the owner is told once, quietly, and when it is back", async () => {
  const w = setup();
  w.feed = 401;
  await w.run(T0);
  await w.run(T0 + 25 * MIN);
  assert.deepEqual(w.owner(), []);
  await w.run(T0 + 30 * MIN);
  await w.run(T0 + 35 * MIN);
  assert.equal(w.owner().length, 1);
  assert.match(w.owner()[0].text, /Не вижу карту Garmin/);
  assert.equal(w.owner()[0].disable_notification, true);
  w.says(buttons("ru").status);
  await w.run(T0 + 39 * MIN);
  assert.match(w.owner()[1].text, /Не вижу карту Garmin<\/b> уже 39 мин/);
  w.feed = [];
  await w.run(T0 + 40 * MIN);
  await w.run(T0 + 45 * MIN);
  assert.equal(w.owner().length, 3);
  assert.match(w.owner()[2].text, /Снова вижу карту Garmin/);
  assert.deepEqual(w.group(), []);
});

test("a short outage and one the group was told about: the owner hears nothing", async () => {
  const w = setup();
  w.feed = 500;
  await w.run(T0);
  w.feed = [point("1", T0)];
  await w.run(T0 + 10 * MIN);
  await w.run(T0 + 15 * MIN);
  assert.deepEqual(w.owner(), []);
});

test("late points after the plan's alert say «back in touch», and the next silence is told again", async () => {
  const w = setup({ plan: plan() });
  w.feed = [point("1", T0)];
  await w.run(T0 + 5 * MIN);
  await w.run(T0 + 2 * HOUR + 31 * MIN);
  assert.equal(w.group().length, 1);
  w.feed.push(point("2", T0 + 2 * HOUR + 20 * MIN)); // sent before the alert, read after it
  await w.run(T0 + 2 * HOUR + 40 * MIN);
  assert.match(w.group()[1].text, /снова на связи/);
  await w.run(T0 + 4 * HOUR + 51 * MIN);
  assert.match(w.group()[2].text, /не выходит на связь/);
});

test("a late point that is itself overdue does not say «back in touch»", async () => {
  const w = setup({ plan: plan() });
  w.feed = [point("1", T0)];
  await w.run(T0 + 5 * MIN);
  await w.run(T0 + 3 * HOUR);
  w.feed.push(point("2", T0 + 10 * MIN));
  await w.run(T0 + 4 * HOUR);
  assert.equal(w.group().length, 1);
});

test("a plan with contact every 9 hours and the track: one alarm for one silence", async () => {
  const w = setup({ plan: plan({ every: 9 * HOUR }) });
  w.feed = [point("1", T0)];
  for (let m = 5; m <= 11 * 60; m++) await w.run(T0 + m * MIN);
  assert.equal(w.group().filter((m) => m.text.startsWith("🔴")).length, 1);
});

test("at rest the live location reopens silently; a new start rings", async () => {
  const w = setup();
  w.feed = [on("1", T0)];
  await w.run(T0 + 5 * MIN);
  await w.run(T0 + 3 * HOUR + 5 * MIN); // 180 minutes without a point
  assert.equal(sent(w, "stopMessageLiveLocation").length, 1);
  w.feed.push(point("2", T0 + 4 * HOUR));
  await w.run(T0 + 4 * HOUR + 5 * MIN);
  w.feed.push(off("3", T0 + 5 * HOUR));
  await w.run(T0 + 5 * HOUR + 5 * MIN);
  w.feed.push(on("4", T0 + 6 * HOUR));
  await w.run(T0 + 6 * HOUR + 5 * MIN);
  assert.deepEqual(sent(w, "sendLocation").map((c) => c.payload.disable_notification), [false, true, false]);
});

test("a stop that was lost: the next trip's start still rings", async () => {
  const w = setup();
  w.feed = [on("1", T0)];
  await w.run(T0 + 5 * MIN);
  await w.run(T0 + 4 * HOUR);
  w.feed.push(on("2", T0 + 30 * HOUR));
  await w.run(T0 + 30 * HOUR + 5 * MIN);
  assert.deepEqual(sent(w, "sendLocation").map((c) => c.payload.disable_notification), [false, false]);
});

test("a trip's start pins one guide for the group, an answer to the live location", async () => {
  const w = setup();
  w.feed = [on("1", T0)];
  await w.run(T0 + 5 * MIN);
  await w.run(T0 + 10 * MIN);
  const guides = w.telegram.calls.filter(isGuide);
  assert.equal(guides.length, 1);
  const g = guides[0].payload;
  assert.equal(g.disable_notification, true);
  assert.equal(g.reply_parameters.message_id, w.state().live.messageId);
  assert.match(g.text, /<b>112<\/b>/);
  const id = w.state().guide.messageId;
  // The guide is pinned after the map: it is the one on top.
  const pins = sent(w, "pinChatMessage").map((c) => c.payload.message_id);
  assert.ok(pins.indexOf(id) > pins.indexOf(w.state().live.messageId));
  // After a rest the guide answers the reopened map, not the one that stopped.
  await w.run(T0 + 3 * HOUR + 5 * MIN);
  w.feed.push(point("2", T0 + 4 * HOUR));
  await w.run(T0 + 4 * HOUR + 5 * MIN);
  const again = w.telegram.calls.filter(isGuide);
  assert.equal(again.length, 2);
  assert.equal(again[1].payload.reply_parameters.message_id, w.state().live.messageId);
  assert.equal(again[1].payload.disable_notification, true);
  assert.ok(sent(w, "unpinChatMessage").some((c) => c.payload.message_id === id));
  const second = w.state().guide.messageId;
  // The next trip: a new guide, the old one is unpinned.
  w.feed.push(off("3", T0 + 5 * HOUR));
  await w.run(T0 + 5 * HOUR + 5 * MIN);
  w.feed.push(on("4", T0 + 30 * HOUR));
  await w.run(T0 + 30 * HOUR + 5 * MIN);
  assert.equal(w.telegram.calls.filter(isGuide).length, 3);
  assert.ok(sent(w, "unpinChatMessage").some((c) => c.payload.message_id === second));
});

test("a guide Telegram refused is sent, or pinned, on the next run", async () => {
  const w = setup();
  const impl = w.impl;
  let fail = "sendMessage";
  w.impl = async (url, init) => {
    const text = init?.body ? JSON.parse(init.body).text || "" : "";
    if (fail === "sendMessage" && /Как читать/.test(text)) return new Response('{"ok":false,"error_code":500}', { status: 500 });
    if (fail === "pinChatMessage" && url.endsWith("/pinChatMessage")) return new Response('{"ok":false,"error_code":500}', { status: 500 });
    return impl(url, init);
  };
  w.run = (at) => runCron(w.env, at, w.impl);
  w.feed = [on("1", T0)];
  await w.run(T0 + 5 * MIN);
  assert.equal(w.telegram.calls.filter(isGuide).length, 0);
  fail = "pinChatMessage";
  await w.run(T0 + 10 * MIN);
  assert.equal(w.telegram.calls.filter(isGuide).length, 1);
  fail = null;
  await w.run(T0 + 15 * MIN);
  assert.equal(w.telegram.calls.filter(isGuide).length, 1);
  assert.ok(sent(w, "pinChatMessage").some((c) => c.payload.message_id === w.state().guide.messageId));
});

test("a live location opened before the guide existed gets one", async () => {
  const w = setup({ tracking: { on: true, time: T0 } });
  w.kv.store.set(STATE_KEY, JSON.stringify({ ...w.state(), live: { messageId: 33, time: T0 }, livePins: [33], seen: T0 }));
  await w.run(T0 + 5 * MIN);
  await w.run(T0 + 10 * MIN);
  const guides = w.telegram.calls.filter(isGuide);
  assert.equal(guides.length, 1);
  assert.equal(guides[0].payload.reply_parameters.message_id, 33);
});

test("a rest, a stop, then a start without a fix: the next trip rings and has its guide", async () => {
  const w = setup();
  w.feed = [on("1", T0)];
  await w.run(T0 + 5 * MIN);
  await w.run(T0 + 3 * HOUR + 5 * MIN); // closed at a rest
  w.feed.push(off("2", T0 + 4 * HOUR));
  await w.run(T0 + 4 * HOUR + 5 * MIN);
  w.feed.push(on("3", T0 + 20 * HOUR, { fix: "False" }));
  await w.run(T0 + 20 * HOUR + 5 * MIN);
  w.feed.push(point("4", T0 + 20 * HOUR + 10 * MIN));
  await w.run(T0 + 20 * HOUR + 15 * MIN);
  assert.deepEqual(sent(w, "sendLocation").map((c) => c.payload.disable_notification), [false, false]);
  assert.equal(w.telegram.calls.filter(isGuide).length, 2);
});

test("the feed is down in a trip and the track's alarm is off: the owner is told", async () => {
  const w = setup({ tracking: { on: true, time: T0 - HOUR }, env: { TRACK_SILENCE_HOURS: "0" } });
  w.feed = 401;
  await w.run(T0);
  await w.run(T0 + 30 * MIN);
  assert.equal(w.owner().length, 1);
});

test("a plan sent after the last point, every 9 hours: still one alarm for one silence", async () => {
  const w = setup({ plan: plan({ every: 9 * HOUR, start: T0 + 10 * MIN }) });
  w.feed = [point("1", T0)];
  for (let m = 5; m <= 11 * 60; m++) await w.run(T0 + m * MIN);
  assert.equal(w.group().filter((m) => m.text.startsWith("🔴")).length, 1);
});

test("a stop that comes after a later message closes the live location", async () => {
  const w = setup();
  w.feed = [on("1", T0), ev("3", T0 + 35 * MIN, "Msg to shared map received")];
  await w.run(T0 + 40 * MIN);
  assert.ok(w.state().live);
  w.feed.splice(1, 0, off("2", T0 + 30 * MIN));
  await w.run(T0 + 45 * MIN);
  assert.equal(sent(w, "stopMessageLiveLocation").length, 1);
  assert.equal(w.state().live, null);
});

test("an old guide Telegram did not unpin is unpinned on the next run", async () => {
  const w = setup({ tracking: { on: true, time: T0 } });
  const impl = w.impl;
  let refuse = true;
  w.impl = async (url, init) => {
    if (refuse && url.endsWith("/unpinChatMessage")) return new Response('{"ok":false,"error_code":500}', { status: 500 });
    return impl(url, init);
  };
  w.run = (at) => runCron(w.env, at, w.impl);
  w.kv.store.set(STATE_KEY, JSON.stringify({ ...w.state(), guide: { messageId: 77 } }));
  w.feed = [on("1", T0)];
  await w.run(T0 + 5 * MIN);
  refuse = false;
  await w.run(T0 + 10 * MIN);
  assert.ok(sent(w, "unpinChatMessage").some((c) => c.payload.message_id === 77));
  assert.equal(w.state().guide.old, undefined);
});

test("after the track's alarm and a new plan, an old late point is no «signal is back»", async () => {
  const w = setup();
  w.feed = [point("1", T0)];
  for (const m of [5, 5 * 60 + 5]) await w.run(T0 + m * MIN);
  assert.equal(w.group().length, 1); // the alarm
  w.kv.store.set(STATE_KEY, JSON.stringify({ ...w.state(), plan: plan({ start: T0 + 5.5 * HOUR }) }));
  w.feed.push(point("2", T0 + 20 * MIN));
  await w.run(T0 + 5 * HOUR + 40 * MIN);
  assert.equal(w.group().length, 1);
});

test("a stop that comes after «I'm back» closes the live location too", async () => {
  const w = setup();
  w.feed = [on("1", T0), ev("3", T0 + 35 * MIN, "Msg to shared map received")];
  await w.run(T0 + 40 * MIN);
  w.says(buttons("ru").back);
  await w.run(T0 + 41 * MIN);
  w.feed.splice(1, 0, off("2", T0 + 30 * MIN));
  await w.run(T0 + 45 * MIN);
  assert.equal(w.state().live, null);
});
