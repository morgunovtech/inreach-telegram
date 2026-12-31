import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { buttons } from "../src/bot.js";
import { HEARD_KEY, STATE_KEY, runCron } from "../src/scheduled.js";
import { trackLimit, trackStatus } from "../src/track.js";
import { ENV, besideGuide, fakeKV, fakeTelegram, kml, placemark } from "./fixtures.js";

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
    return besideGuide(telegram.impl)(url, init);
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
      .filter((c) => c.method === "sendMessage" && c.payload.chat_id === chat && !/оценка расходов/.test(c.payload.text))
      .map((c) => c.payload);
  w.group = () => texts(ENV.TELEGRAM_CHAT_ID);
  w.owner = () => texts(OWNER);
  w.state = () => JSON.parse(kv.store.get(STATE_KEY));
  return w;
}

test("tracking on and nothing for 5 hours: the group is told once, loudly, with the last place", async () => {
  const w = setup();
  w.feed = [point("1", T0)];
  await w.run(T0 + 5 * MIN);
  await w.run(T0 + 5 * HOUR - 5 * MIN);
  assert.deepEqual(w.group(), []);
  await w.run(T0 + 5 * HOUR);
  await w.run(T0 + 5 * HOUR + MIN);
  await w.run(T0 + 9 * HOUR);
  const [alert, ...more] = w.group();
  assert.deepEqual(more, []);
  assert.equal(alert.disable_notification, false);
  assert.match(alert.text, /^🔴 <b>Давно нет сигнала с inReach<\/b>, последний — 13 дек\.?, 10:00/);
  assert.match(alert.text, /молчит уже 5 ч\./);
  assert.match(alert.text, /Последнее место \(13 дек\.?, 10:00\): <code>41\.50000, /);
  assert.match(alert.text, /не SOS/);
  assert.doesNotMatch(logs.join("\n"), /41\.5/);
});

test("a message or a check-in by mail counts as a signal", async () => {
  const w = setup();
  w.feed = [point("1", T0)];
  await w.run(T0 + 5 * MIN);
  w.kv.store.set(HEARD_KEY, JSON.stringify({ time: T0 + 4 * HOUR, lat: null, lon: null }));
  await w.run(T0 + 8 * HOUR);
  assert.deepEqual(w.group(), []);
  await w.run(T0 + 9 * HOUR);
  assert.equal(w.group().length, 1);
});

test("the track stopped on the device: no alarm", async () => {
  const w = setup();
  w.feed = [point("1", T0), off("2", T0 + HOUR)];
  await w.run(T0 + HOUR + 5 * MIN);
  await w.run(T0 + 12 * HOUR);
  assert.deepEqual(w.group(), []);
  assert.equal(w.state().tracking.on, false);
});

test("a signal after the alarm is posted once, also when it is «tracking turned off»", async () => {
  for (const last of [point("2", T0 + 6 * HOUR), off("2", T0 + 6 * HOUR)]) {
    const w = setup();
    w.feed = [point("1", T0)];
    await w.run(T0 + 5 * MIN);
    await w.run(T0 + 5 * HOUR);
    w.feed = [last];
    await w.run(T0 + 6 * HOUR + 5 * MIN);
    await w.run(T0 + 6 * HOUR + 10 * MIN);
    const texts = w.group().map((m) => m.text);
    assert.equal(texts.length, 2);
    assert.match(texts[1], /^✅ <b>Сигнал с inReach снова есть<\/b> — 13 дек\.?, 16:00, тишина длилась 6 ч\.$/);
  }
});

test("a trip that ended before the update raises no alarm; the next point arms it", async () => {
  const w = setup({ tracking: undefined });
  w.feed = [point("1", T0 - HOUR)];
  await w.run(T0);
  await w.run(T0 + 6 * HOUR);
  assert.deepEqual(w.group(), []);
  w.feed = [point("2", T0 + 7 * HOUR)];
  await w.run(T0 + 7 * HOUR + 5 * MIN);
  assert.equal(w.state().tracking.on, true);
});

test("a reply to a MapShare «Locate» does not arm the alarm", async () => {
  const w = setup();
  w.feed = [ev("1", T0, "Location received")];
  await w.run(T0 + 5 * MIN);
  assert.equal(w.state().tracking.on, false);
});

test("the feed does not answer: «cannot check», quietly; then the answer it gives", async () => {
  const blind = async () => {
    const w = setup();
    w.feed = [point("1", T0)];
    await w.run(T0 + 5 * MIN);
    w.feed = 503;
    await w.run(T0 + 4 * HOUR + 55 * MIN);
    await w.run(T0 + 5 * HOUR + 20 * MIN);
    assert.deepEqual(w.group(), [], "a short outage says nothing");
    await w.run(T0 + 5 * HOUR + 25 * MIN);
    await w.run(T0 + 5 * HOUR + 30 * MIN);
    assert.equal(w.group().length, 1);
    assert.match(w.group()[0].text, /^⚠️ <b>Не могу проверить трек inReach<\/b>/);
    assert.equal(w.group()[0].disable_notification, true);
    return w;
  };
  const alive = await blind();
  alive.feed = [point("2", T0 + 4 * HOUR)];
  await alive.run(T0 + 6 * HOUR);
  assert.match(alive.group()[1].text, /^✅ Снова вижу трек inReach/);
  const silent = await blind();
  silent.feed = [point("1", T0)];
  await silent.run(T0 + 6 * HOUR);
  assert.match(silent.group()[1].text, /^🔴/);
});

test("«tracking turned off» sent during a long outage is found when the feed is back", async () => {
  const w = setup();
  w.feed = [point("1", T0)];
  await w.run(T0 + 5 * MIN);
  w.feed = 503;
  await w.run(T0 + 10 * MIN);
  w.feed = [off("2", T0 + 20 * MIN)];
  await w.run(T0 + 12 * HOUR);
  assert.match(w.feedCalls.at(-1), /d1=2026-12-11T05%3A10z/);
  assert.equal(w.state().tracking.on, false);
  assert.deepEqual(w.group(), []);
});

test("an alarm Telegram did not take is sent again next minute", async () => {
  const w = setup();
  w.feed = [point("1", T0)];
  await w.run(T0 + 5 * MIN);
  const { impl } = w.telegram;
  w.telegram.impl = async () => new Response(JSON.stringify({ ok: false, description: "x" }), { status: 500 });
  await w.run(T0 + 5 * HOUR + MIN);
  assert.equal(w.state().tracking.alerted, undefined);
  w.telegram.impl = impl;
  await w.run(T0 + 5 * HOUR + 2 * MIN);
  assert.equal(w.group().length, 1);
});

test("«✅ Вернулся» clears the alarm and tells the group; a new point arms it again", async () => {
  const w = setup();
  w.feed = [point("1", T0)];
  await w.run(T0 + 5 * MIN);
  await w.run(T0 + 5 * HOUR);
  w.says(buttons("ru").back);
  await w.run(T0 + 5 * HOUR + MIN);
  assert.match(w.group()[1].text, /^✅ <b>Сэм на связи\.<\/b> Тревога по треку снята\.$/);
  assert.match(w.owner()[0].text, /группа знает/);
  await w.run(T0 + 12 * HOUR);
  assert.equal(w.group().length, 2);
  w.feed = [point("2", T0 + 13 * HOUR)];
  await w.run(T0 + 13 * HOUR + 5 * MIN);
  assert.equal(w.state().tracking.on, true);
});

test("«✅ Вернулся» before any alarm: only the owner hears about it", async () => {
  const w = setup();
  w.feed = [point("1", T0)];
  await w.run(T0 + 5 * MIN);
  w.says(buttons("ru").back);
  await w.run(T0 + 6 * MIN);
  assert.match(w.owner()[0].text, /тревоги не будет/);
  await w.run(T0 + 9 * HOUR);
  assert.deepEqual(w.group(), []);
});

test("«📍 Статус» says until when the bot waits for the track", async () => {
  const w = setup();
  w.feed = [point("1", T0)];
  await w.run(T0 + 5 * MIN);
  w.says(buttons("ru").status);
  await w.run(T0 + 6 * MIN);
  assert.match(w.owner()[0].text, /Плана нет[\s\S]*Трек включён\. Если сигнала не будет до 13 дек\.?, 15:00, я напишу группе\./);
});

const plan = (extra) => ({
  name: "Сэм", route: "", ifSilent: "", every: null, by: null, deadline: T0 + 48 * HOUR, start: T0, ...extra,
});

test("with a plan: one alert for one silence, one «contact is back»", async () => {
  const w = setup({ plan: plan({ every: 2 * HOUR }) });
  w.feed = [point("1", T0)];
  await w.run(T0 + 5 * MIN);
  await w.run(T0 + 2 * HOUR + 35 * MIN);
  await w.run(T0 + 6 * HOUR);
  assert.equal(w.group().length, 1);
  assert.match(w.group()[0].text, /Сэм не выходит на связь/);
  w.feed = [point("2", T0 + 6 * HOUR)];
  await w.run(T0 + 6 * HOUR + 5 * MIN);
  assert.equal(w.group().length, 2);
});

test("a plan with rarer contact moves the alarm; 0 turns it off; the default is 5 hours", async () => {
  assert.equal(trackLimit({ SILENCE_GRACE_MIN: "30" }, plan({ every: 8 * HOUR })), 8.5 * HOUR + MIN); // the plan's alert goes first
  assert.equal(trackLimit({}, null), 5 * HOUR);
  assert.equal(trackLimit({ TRACK_SILENCE_HOURS: "0" }, plan({ every: 8 * HOUR })), 0);
  const w = setup({ env: { TRACK_SILENCE_HOURS: "0" } });
  w.feed = [point("1", T0)];
  await w.run(T0 + 5 * MIN);
  await w.run(T0 + 9 * HOUR);
  assert.deepEqual(w.group(), []);
});

test("«📍 Статус» after the alarm says that the group knows, not a time that has passed", async () => {
  const w = setup();
  w.feed = [point("1", T0)];
  await w.run(T0 + 5 * MIN);
  await w.run(T0 + 5 * HOUR);
  w.says(buttons("ru").status);
  await w.run(T0 + 6 * HOUR);
  assert.match(w.owner()[0].text, /прибор давно молчит\. Группа уже знает\.$/);
  assert.doesNotMatch(w.owner()[0].text, /я напишу группе/);
});

test("«✅ Вернулся» that did not reach the group closes nothing and works again", async () => {
  for (const extra of [{}, { plan: plan({ every: 2 * HOUR }) }]) {
    const w = setup(extra);
    w.feed = [point("1", T0)];
    await w.run(T0 + 5 * MIN);
    await w.run(T0 + 5 * HOUR);
    assert.equal(w.group().length, 1);
    const { impl } = w.telegram;
    w.telegram.impl = async (url, init) =>
      JSON.parse(init.body).chat_id === OWNER
        ? impl(url, init)
        : new Response(JSON.stringify({ ok: false, description: "x" }), { status: 429 });
    w.says(buttons("ru").back);
    await w.run(T0 + 5 * HOUR + MIN);
    assert.equal(w.state().tracking.on, true);
    assert.match(w.owner()[0].text, /^⚠️ Группа не получила/);
    w.telegram.impl = impl;
    w.says(buttons("ru").back, 2);
    await w.run(T0 + 5 * HOUR + 2 * MIN);
    assert.equal(w.group().length, 2);
    assert.match(w.group()[1].text, /^✅/);
    assert.equal(w.state().tracking.on, false);
    assert.ok(!w.state().plan);
  }
});

test("a page instead of the feed is «cannot check», not the device's silence", async () => {
  for (const page of ["<html><body>Sign in</body></html>", "", "<kml><Document><Placemark>"]) {
    const w = setup();
    w.feed = [point("1", T0)];
    await w.run(T0 + 5 * MIN);
    w.feed = page;
    await w.run(T0 + 10 * MIN);
    await w.run(T0 + 5 * HOUR);
    assert.equal(w.group().length, 1);
    assert.match(w.group()[0].text, /^⚠️/);
    assert.match(logs.join("\n"), /feed: HTTP 200, not a KML/);
  }
});

test("a mail while the feed is down: the signal is back, the track is not «seen again»", async () => {
  const w = setup();
  w.feed = [point("1", T0)];
  await w.run(T0 + 5 * MIN);
  w.feed = 503;
  await w.run(T0 + 10 * MIN);
  await w.run(T0 + 5 * HOUR);
  w.kv.store.set(HEARD_KEY, JSON.stringify({ time: T0 + 6 * HOUR, lat: null, lon: null }));
  await w.run(T0 + 6 * HOUR + MIN);
  assert.match(w.group()[1].text, /^✅ <b>Сигнал с inReach снова есть/);
});

test("«tracking turned off» older than the last mail closes what the group was told", async () => {
  const w = setup();
  w.feed = [point("1", T0)];
  await w.run(T0 + 5 * MIN);
  w.feed = 503;
  await w.run(T0 + 10 * MIN);
  w.kv.store.set(HEARD_KEY, JSON.stringify({ time: T0 + 65 * MIN, lat: null, lon: null }));
  await w.run(T0 + 7 * HOUR);
  assert.match(w.group()[0].text, /^⚠️/);
  w.feed = [off("2", T0 + HOUR)];
  await w.run(T0 + 7 * HOUR + 5 * MIN);
  assert.match(w.group()[1].text, /^✅ Трек inReach был выключен в 13 дек\.?, 11:00\. Тревога снята\.$/);
  await w.run(T0 + 7 * HOUR + 10 * MIN);
  assert.equal(w.group().length, 2);
});

test("a signal more than a week after the alarm is still posted", async () => {
  const w = setup();
  w.feed = [point("1", T0)];
  await w.run(T0 + 5 * MIN);
  await w.run(T0 + 5 * HOUR);
  w.feed = [];
  await w.run(T0 + 8 * 24 * HOUR);
  await w.run(T0 + 8 * 24 * HOUR + 5 * MIN);
  assert.equal(w.group().length, 1);
  w.feed = [point("2", T0 + 9 * 24 * HOUR)];
  await w.run(T0 + 9 * 24 * HOUR + 5 * MIN);
  assert.equal(w.group().length, 2);
  assert.match(w.group()[1].text, /^✅ <b>Сигнал с inReach снова есть/);
});

test("after a week the watch gave up; the next trip's late «off» still closes its alarm", async () => {
  const w = setup({ plan: plan({ every: 2 * HOUR, deadline: T0 + 30 * 24 * HOUR }) });
  w.feed = [point("1", T0)];
  await w.run(T0 + 5 * MIN);
  await w.run(T0 + 5 * HOUR); // the plan's alert
  const T1 = T0 + 8 * 24 * HOUR;
  w.feed = [];
  await w.run(T1);
  assert.equal(w.state().tracking.gaveUp, true);
  w.feed = [point("2", T1 + HOUR)];
  await w.run(T1 + HOUR + 5 * MIN);
  assert.equal(w.state().tracking.gaveUp, undefined);
  assert.equal(w.state().tracking.on, true);
});

test("a silence nobody could report for a week ends quietly", async () => {
  const w = setup({ tracking: { on: true, time: T0 - 8 * 24 * HOUR } });
  await w.run(T0 + MIN);
  assert.deepEqual(w.group(), []);
  assert.equal(w.state().tracking.on, false);
});

test("every screen of the track's alarm, in English", async () => {
  const w = setup({ env: { BOT_LANG: "en" } });
  w.feed = [point("1", T0)];
  await w.run(T0 + 5 * MIN);
  w.says(buttons("en").status);
  await w.run(T0 + 5 * HOUR);
  w.feed = [point("2", T0 + 6 * HOUR)];
  await w.run(T0 + 6 * HOUR + 5 * MIN);
  const all = [...w.group(), ...w.owner()].filter((m) => !/spending estimate/.test(m.text)).map((m) => m.text);
  assert.equal(all.length, 3);
  for (const text of all) assert.doesNotMatch(text, /[Ѐ-ӿ]/);
  assert.match(all[0], /^🔴 <b>No signal from the inReach/);
});

test("the status names an alarm that is due but has not reached the group", () => {
  const at = Date.UTC(2026, 11, 13, 5, 0);
  const state = { tracking: { on: true, time: at }, contact: { time: at } };
  const env = { TIME_ZONE: "Asia/Tashkent", TRACK_SILENCE_HOURS: "5" };
  assert.match(trackStatus(state, env, at + 4 * 3600_000), /до 13 дек\.?, 15:00, я напишу группе/);
  assert.match(trackStatus(state, env, at + 5 * 3600_000), /не было до 13 дек\.?, 15:00\. Группа об этом ещё не знает/);
});
