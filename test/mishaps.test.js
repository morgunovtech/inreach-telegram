// What may go wrong around a run: KV, Telegram and Garmin in a bad hour.
import assert from "node:assert/strict";
import { test } from "node:test";

import { fetchFeed } from "../src/feed.js";
import { t } from "../src/i18n.js";
import { STATE_KEY } from "../src/scheduled.js";
import { call } from "../src/telegram.js";
import { ENV, fakeTelegram, kml } from "./fixtures.js";
import { HOUR, MIN, T0, captureLogs, off, point, setup } from "./world.js";

const logs = captureLogs();
const ON = { tracking: { on: true, time: T0 } };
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
const limit = async () => {
  throw new Error("KV put() limit exceeded for the day.");
};
const PLAN_TEXT = "Маршрут: Чимган\nВернусь: 20:00 15.12";

test("KV takes no writes: one alarm, its reminders, one map, and all of it is saved later", async () => {
  const w = setup(ON);
  w.feed = [point("1", T0)];
  const { put } = w.kv;
  w.kv.put = limit;
  await assert.rejects(w.run(T0));
  for (let m = 1; m <= 10; m++) await assert.rejects(w.run(T0 + m * MIN));
  assert.equal(sent(w, "sendLocation").length, 1);
  w.kv.put = put;
  await w.run(T0 + 11 * MIN);
  assert.ok(w.state().live);
  await w.run(T0 + 5 * HOUR - MIN);
  w.kv.put = limit;
  for (let m = 0; m <= 31; m++) await assert.rejects(w.run(T0 + 5 * HOUR + m * MIN));
  assert.equal(w.group().length, 1);
  const bells = sent(w, "sendMessage").filter((c) => c.payload.text.startsWith("🔔"));
  assert.equal(bells.length, 2);
  w.kv.put = put;
  await w.run(T0 + 5 * HOUR + 32 * MIN);
  assert.equal(w.state().tracking.alerted, "silence");
});

test("one refused write is tried again in the same run", async () => {
  const w = setup(ON);
  w.feed = [point("1", T0)];
  const { put } = w.kv;
  w.kv.put = async (...args) => {
    w.kv.put = put;
    return limit(...args);
  };
  await w.run(T0);
  assert.ok(w.state().live);
});

test("KV answers with an old state for a minute: nothing is said twice", async () => {
  const w = setup(ON);
  w.feed = [point("1", T0)];
  await w.run(T0);
  const old = w.kv.store.get(STATE_KEY);
  await w.run(T0 + 5 * HOUR);
  assert.equal(w.group().length, 1);
  const { get } = w.kv;
  w.kv.get = async (key) => (key === STATE_KEY ? old : get.call(w.kv, key));
  await w.run(T0 + 5 * HOUR + MIN);
  assert.equal(w.group().length, 1);
  w.kv.get = get;
  await w.run(T0 + 5 * HOUR + 2 * MIN);
  assert.equal(w.group().length, 1);
});

test("a state changed elsewhere is taken as it is", async () => {
  const w = setup(ON);
  w.feed = [point("1", T0)];
  await w.run(T0);
  const s = w.state();
  s.lang = "en";
  w.kv.store.set(STATE_KEY, JSON.stringify(s));
  await w.run(T0 + MIN);
  assert.equal(w.state().lang, "en");
});

test("two runs at once: the second one leaves the work to the first", async () => {
  const w = setup(ON);
  w.feed = [point("1", T0)];
  await Promise.all([w.run(T0), w.run(T0)]);
  assert.equal(sent(w, "sendLocation").length, 1);
  await w.run(T0 + 5 * MIN);
  assert.equal(w.feedCalls.length, 2, "the next one works again");
});

test("a run slowed down by Garmin does not erase a plan", async () => {
  const w = setup(ON);
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const { impl } = w;
  w.impl = async (url, init) => {
    if (url.startsWith("https://share.garmin.com/")) await gate;
    return impl(url, init);
  };
  const slow = w.run(T0);
  await new Promise((resolve) => setTimeout(resolve, 5)); // it waits for Garmin now
  w.says(PLAN_TEXT);
  await w.run(T0 + MIN);
  release();
  await slow;
  await w.run(T0 + 2 * MIN);
  assert.equal(w.state().plan?.route, "Чимган");
  assert.equal(w.group().length, 1);
});

test("neither Garmin nor Telegram is waited for without an end", async () => {
  const signals = [];
  const tg = fakeTelegram();
  const impl = async (url, init) => {
    signals.push(init.signal);
    return url.includes("garmin") ? new Response(kml([])) : tg.impl(url, init);
  };
  await fetchFeed({ MAPSHARE_NAME: "TESTMAP" }, T0, impl);
  await call(ENV, "sendMessage", {}, impl);
  assert.equal(signals.length, 2);
  for (const s of signals) assert.ok(s instanceof AbortSignal);
});

test("an empty feed right after points is an outage, not the device's silence", async () => {
  const w = setup(ON);
  w.feed = [point("1", T0)];
  await w.run(T0);
  w.feed = [];
  for (let m = 5; m <= 5 * 60 + 30; m += 5) await w.run(T0 + m * MIN);
  const [told, ...more] = w.group();
  assert.match(told.text, /Не могу проверить трек/);
  assert.equal(told.disable_notification, true);
  assert.deepEqual(more, []);
  w.feed = [point("1", T0), point("2", T0 + 5 * HOUR)];
  await w.run(T0 + 5 * HOUR + 35 * MIN);
  assert.equal(w.state().feedDownSince, null);
});

test("an empty feed is right when the last point is older than what is read", async () => {
  const w = setup();
  w.feed = [off("1", T0)];
  await w.run(T0 + 5 * MIN);
  w.feed = [];
  await w.run(T0 + 49 * HOUR);
  assert.equal(w.state().feedDownSince ?? null, null);
  const fresh = setup();
  await fresh.run(T0);
  assert.equal(fresh.state().feedDownSince ?? null, null);
});

test("an event dated in the future is not read before its time", async () => {
  const w = setup(ON);
  w.feed = [point("1", T0), point("9", T0 + 9 * HOUR)];
  await w.run(T0);
  await w.run(T0 + 5 * HOUR);
  assert.match(w.group()[0].text, /Давно нет сигнала/);
});

test("after the alarm a late point with a newer place: the group gets that place once", async () => {
  for (const p of [undefined, plan()]) {
    const w = setup({ ...ON, plan: p });
    const alarm = T0 + (p ? 2.5 * HOUR + 5 * MIN : 5 * HOUR);
    w.feed = [point("1", T0)];
    await w.run(T0);
    await w.run(alarm);
    assert.equal(w.group().length, 1);
    w.feed.push(point("2", T0 + 3 * MIN, { lat: "41.6", lon: "69.3" }));
    for (let m = 5; m <= 60; m += 5) await w.run(alarm + m * MIN);
    assert.equal(w.group().length, 2);
    const [, newer] = w.group();
    assert.match(newer.text, /более поздняя точка/);
    assert.match(newer.text, /41\.60000, 69\.30000/);
    assert.equal(newer.disable_notification, false);
  }
});

test("after the alarm a late point from the same place is not news", async () => {
  const w = setup(ON);
  w.feed = [point("1", T0)];
  await w.run(T0);
  await w.run(T0 + 5 * HOUR);
  w.feed.push(point("2", T0 + 3 * MIN, { lat: "41.5004" }));
  await w.run(T0 + 5 * HOUR + 10 * MIN);
  assert.equal(w.group().length, 1);
});

test("the newer place that Telegram refused is sent in the next run", async () => {
  const w = setup(ON);
  w.feed = [point("1", T0)];
  await w.run(T0);
  await w.run(T0 + 5 * HOUR);
  w.feed.push(point("2", T0 + 3 * MIN, { lat: "41.6", lon: "69.3" }));
  w.wrap = async (url, init) =>
    /более поздняя точка/.test(init.body)
      ? new Response(JSON.stringify({ ok: false, description: "Bad Gateway" }), { status: 502 })
      : w.telegram.impl(url, init);
  await w.run(T0 + 5 * HOUR + 10 * MIN);
  w.wrap = undefined;
  await w.run(T0 + 5 * HOUR + 11 * MIN);
  await w.run(T0 + 5 * HOUR + 12 * MIN);
  assert.equal(w.group().filter((m) => /более поздняя точка/.test(m.text)).length, 1);
});

test("Telegram refuses the plan for the group: the plan is not armed, and the owner knows", async () => {
  const w = setup();
  w.says(PLAN_TEXT);
  w.wrap = async (url, init) =>
    JSON.parse(init.body).chat_id === ENV.TELEGRAM_CHAT_ID && url.endsWith("/sendMessage")
      ? new Response(JSON.stringify({ ok: false, description: "Bad Gateway" }), { status: 502 })
      : w.telegram.impl(url, init);
  await w.run(T0 + MIN);
  assert.equal(w.state().plan ?? null, null);
  assert.deepEqual(w.owner().map((m) => m.text), [t("ru", "planNotSent")]);
  assert.match(logs.join("\n"), /plan: not sent to the group/);
});

test("Telegram takes nothing at all: the owner hears later that the plan was not accepted, once", async () => {
  const w = setup();
  w.says(PLAN_TEXT);
  w.wrap = async () => new Response(JSON.stringify({ ok: false, description: "Bad Gateway" }), { status: 502 });
  await w.run(T0 + MIN);
  await w.run(T0 + 2 * MIN);
  w.wrap = undefined;
  await w.run(T0 + 3 * MIN);
  await w.run(T0 + 4 * MIN);
  assert.deepEqual(w.owner().map((m) => m.text), [t("ru", "planNotSent")]);
});

test("a plan sent again and accepted: nobody hears of the one before", async () => {
  const w = setup();
  w.says(PLAN_TEXT);
  w.wrap = async () => new Response(JSON.stringify({ ok: false, description: "Bad Gateway" }), { status: 502 });
  await w.run(T0 + MIN);
  w.wrap = undefined;
  w.says(PLAN_TEXT, 2);
  await w.run(T0 + 2 * MIN);
  await w.run(T0 + 3 * MIN);
  assert.equal(w.state().plan.route, "Чимган");
  assert.ok(!w.owner().some((m) => m.text === t("ru", "planNotSent")));
});

test("not back in time: a late point sent before that alert is passed on, a new one only moves the map", async () => {
  const w = setup({ ...ON, plan: plan({ every: null, deadline: T0 + 2 * HOUR }) });
  const alert = T0 + 2 * HOUR + 35 * MIN;
  w.feed = [point("1", T0)];
  await w.run(T0);
  await w.run(alert);
  assert.equal(w.group().length, 1);
  w.feed.push(point("2", T0 + HOUR, { lat: "41.6", lon: "69.3" }));
  await w.run(alert + 5 * MIN);
  await w.run(alert + 10 * MIN);
  assert.equal(w.group().length, 2);
  assert.match(w.group()[1].text, /41\.60000, 69\.30000/);
  assert.doesNotMatch(w.group()[1].text, /сигнала по-прежнему нет/);
  w.feed.push(point("3", alert + 12 * MIN, { lat: "41.7", lon: "69.4" }));
  await w.run(alert + 15 * MIN);
  assert.equal(w.group().length, 2);
});

test("an empty feed at the turn of the month: the old month waits for the points sent meanwhile", async () => {
  const w = setup(ON);
  const jan = Date.UTC(2027, 0, 1);
  w.feed = [point("1", jan - 4 * HOUR), point("2", jan - 3 * HOUR)];
  await w.run(jan - 2 * HOUR);
  w.feed = [];
  await w.run(jan + 5 * MIN);
  assert.equal(w.state().month, "2026-12");
  assert.equal(w.state().feedDownSince, jan + 5 * MIN);
  w.feed = [point("1", jan - 4 * HOUR), point("2", jan - 3 * HOUR), point("3", jan - HOUR)];
  await w.run(jan + 10 * MIN);
  assert.equal(w.state().month, "2027-01");
  assert.match(logs.join("\n"), /2026-12 closed: track 3,/);
});

test("the map's history was cleared: the old month closes two days later with what was counted", async () => {
  const w = setup(ON);
  const jan = Date.UTC(2027, 0, 1);
  w.feed = [point("1", jan - 4 * HOUR), point("2", jan - 3 * HOUR)];
  await w.run(jan - 2 * HOUR);
  w.feed = [];
  await w.run(jan + 46 * HOUR);
  assert.equal(w.state().month, "2027-01");
  assert.match(logs.join("\n"), /2026-12 closed: track 2,/);
});

test("another run takes over while a refused write waits for its second try: nothing is saved over it", async () => {
  const w = setup(ON);
  w.feed = [point("1", T0)];
  const { put } = w.kv;
  const real = Date.now;
  let other;
  w.kv.put = (...args) => {
    w.kv.put = put;
    Date.now = () => real() + 6 * MIN;
    w.says(PLAN_TEXT);
    other = w.run(T0 + 6 * MIN);
    return limit(...args);
  };
  try {
    await assert.rejects(w.run(T0), /took over/);
    await other;
  } finally {
    Date.now = real;
  }
  assert.equal(w.state().plan?.route, "Чимган");
});

test("an alarm with a newer place that Telegram refused: the group still gets that place", async () => {
  const w = setup({ ...ON, plan: plan({ every: null, deadline: T0 + 2 * HOUR }) });
  w.feed = [point("1", T0)];
  await w.run(T0);
  await w.run(T0 + 2 * HOUR + 35 * MIN);
  w.feed.push(point("2", T0 + HOUR, { lat: "41.6", lon: "69.3" }));
  w.wrap = async () => new Response(JSON.stringify({ ok: false, description: "Bad Gateway" }), { status: 502 });
  await w.run(T0 + 6 * HOUR);
  assert.notEqual(w.state().tracking.alerted, "silence");
  assert.equal(w.state().place.lat, 41.5);
});

test("a run that hung so long that another took over saves nothing over it", async (c) => {
  const w = setup(ON);
  let release;
  const gate = new Promise((resolve) => (release = resolve));
  const { impl } = w;
  w.impl = async (url, init) => {
    if (url.startsWith("https://share.garmin.com/")) await gate;
    return impl(url, init);
  };
  const real = Date.now();
  const slow = w.run(T0);
  await new Promise((resolve) => setTimeout(resolve, 5));
  c.mock.method(Date, "now", () => real + 6 * MIN);
  w.impl = impl;
  w.says(PLAN_TEXT);
  await w.run(T0 + 6 * MIN);
  release();
  await assert.rejects(slow, /took over/);
  assert.equal(w.state().plan?.route, "Чимган");
});

test("the second of two alerts fails: the first one is not said again", async () => {
  const w = setup({ plan: plan({ deadline: T0 + 2 * HOUR }) });
  const now = T0 + 3 * HOUR + MIN;
  w.wrap = async (url, init) =>
    /не отметил|не вернулся|Срок/i.test(JSON.parse(init.body).text?.split("\n")[0] || "")
      ? new Response(JSON.stringify({ ok: false, description: "Bad Gateway" }), { status: 502 })
      : w.telegram.impl(url, init);
  for (let m = 0; m < 5; m++) await w.run(now + m * MIN);
  assert.equal(w.group().length, 1);
  w.wrap = undefined;
  await w.run(now + 5 * MIN);
  await w.run(now + 6 * MIN);
  assert.equal(w.group().length, 2);
});
