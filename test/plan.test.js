import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import worker from "../src/index.js";
import { dueAt, formatDuration, parseEvery, parsePlan, parseWhen, tzOffset } from "../src/plan.js";
import { HEARD_KEY, STATE_KEY, mergeContact, runCron } from "../src/scheduled.js";
import { ENV, besideTidy, emailMessage, fakeKV, fakeTelegram, kml, placemark, rawMail } from "./fixtures.js";

let logs;
const realLog = console.log;
beforeEach(() => {
  logs = [];
  console.log = (...a) => logs.push(a.join(" "));
});
afterEach(() => {
  console.log = realLog;
});

const TZ = "Asia/Tashkent"; // UTC+5
const MIN = 60_000;
const HOUR = 60 * MIN;
// 13 Dec 2026, 10:00 in Tashkent.
const NOW = Date.UTC(2026, 11, 13, 5, 0);
const iso = (ms) => new Date(ms).toISOString();

test("times are read in the owner's time zone", () => {
  assert.equal(tzOffset(NOW, TZ), 5 * HOUR);
  assert.equal(parseWhen("20:00", NOW, TZ), Date.UTC(2026, 11, 13, 15, 0));
  assert.equal(parseWhen("09:00", NOW, TZ), Date.UTC(2026, 11, 14, 4, 0)); // passed today → tomorrow
  assert.equal(parseWhen("20:00 15.12", NOW, TZ), Date.UTC(2026, 11, 15, 15, 0));
  assert.equal(parseWhen("15.12.2026 8:30", NOW, TZ), Date.UTC(2026, 11, 15, 3, 30));
  assert.equal(parseWhen("02.01 10:00", NOW, TZ), Date.UTC(2027, 0, 2, 5, 0)); // next year
  assert.equal(parseWhen("в восемь", NOW, TZ), null);
  assert.equal(parseWhen("25:00", NOW, TZ), null);
});

test("intervals", () => {
  assert.equal(parseEvery("каждые 2 ч"), 2 * HOUR);
  assert.equal(parseEvery("каждый час"), HOUR);
  assert.equal(parseEvery("каждые 90 мин"), 90 * MIN);
  assert.equal(parseEvery("каждые 1,5 часа"), 90 * MIN);
  assert.equal(parseEvery("до 14:00"), null);
  assert.equal(formatDuration(200 * MIN), "3 ч 20 мин");
  assert.equal(formatDuration(2 * HOUR), "2 ч");
  assert.equal(formatDuration(5 * MIN), "5 мин");
});

const PLAN = [
  "Маршрут: Чимган → Большой Чимган",
  "ночёвка у ручья",
  "Связь: каждые 2 ч",
  "Вернусь: 20:00 15.12",
  "Если тишина: звонить Ане",
].join("\n");

test("a plan is parsed line by line; a line without a label continues the one above", () => {
  const { plan, error } = parsePlan(PLAN, NOW, TZ);
  assert.equal(error, undefined);
  assert.equal(plan.route, "Чимган → Большой Чимган\nночёвка у ручья");
  assert.equal(plan.every, 2 * HOUR);
  assert.equal(plan.by, null);
  assert.equal(plan.deadline, Date.UTC(2026, 11, 15, 15, 0));
  assert.equal(plan.ifSilent, "звонить Ане");
});

test("a plan says what is wrong with it", () => {
  assert.match(parsePlan("Маршрут: куда-то", NOW, TZ).error, /Нет строки «Вернусь/);
  assert.match(parsePlan("Вернусь: когда-нибудь", NOW, TZ).error, /Не понял время/);
  assert.match(parsePlan("Вернусь: 20:00 10.12.2026", NOW, TZ).error, /в будущем/);
  assert.match(parsePlan("Связь: иногда\nВернусь: 20:00", NOW, TZ).error, /Не понял «Связь:»/);
  assert.match(parsePlan("Связь: каждые 5 мин\nВернусь: 20:00", NOW, TZ).error, /от 10 минут/);
  const { plan } = parsePlan("Связь: до 14:00\nВернусь: 20:00", NOW, TZ);
  assert.equal(plan.by, Date.UTC(2026, 11, 13, 9, 0));
});

test("due time: every counts from the last contact, «до» is met by any contact after the plan", () => {
  const every = { every: 2 * HOUR, start: NOW };
  assert.equal(dueAt(every, null), NOW + 2 * HOUR);
  assert.equal(dueAt(every, { time: NOW + HOUR }), NOW + 3 * HOUR);
  assert.equal(dueAt(every, { time: NOW - HOUR }), NOW + 2 * HOUR);
  const by = { by: NOW + 4 * HOUR, start: NOW };
  assert.equal(dueAt(by, { time: NOW - HOUR }), NOW + 4 * HOUR);
  assert.equal(dueAt(by, { time: NOW + HOUR }), null);
  assert.equal(dueAt({ start: NOW }, null), null);
});

test("contact: the newest sign of life and the newest fixed position", () => {
  const state = {};
  mergeContact(
    state,
    [
      { time: NOW - 2 * HOUR, lat: 41, lon: 69, fix: true },
      { time: NOW - HOUR, lat: 0, lon: 0, fix: false },
    ],
    { time: NOW - 30 * MIN, lat: null, lon: null },
  );
  assert.deepEqual(state.contact, { time: NOW - 30 * MIN, lat: 41, lon: 69, placeTime: NOW - 2 * HOUR });
  mergeContact(state, null, { time: NOW - 10 * MIN, lat: 42, lon: 70 });
  assert.deepEqual(state.contact, { time: NOW - 10 * MIN, lat: 42, lon: 70, placeTime: NOW - 10 * MIN });
});

// The cron with a plan in KV, a feed, and Telegram.
function setup({ plan, contact, feed = [], tg = {} } = {}) {
  const kv = fakeKV({ [STATE_KEY]: JSON.stringify({ month: "2026-12", fullAt: NOW, ids: {}, plan, contact }) });
  const telegram = fakeTelegram(tg);
  const w = { kv, telegram, feed };
  w.impl = async (url, init) => {
    if (url.startsWith("https://share.garmin.com/")) return new Response(kml(w.feed), { status: 200 });
    if (url.endsWith("/getUpdates")) return new Response(JSON.stringify({ ok: true, result: [] }), { status: 200 });
    return besideTidy(telegram.impl)(url, init);
  };
  w.env = {
    ...ENV,
    STATE: kv,
    MAPSHARE_NAME: "TESTMAP",
    SILENCE_GRACE_MIN: "30",
    LIVE_STOP_AFTER_MIN: "180",
  };
  w.run = (at) => runCron(w.env, at, w.impl);
  // Group messages of the plan; the pinned estimate (every fifth minute) is left out.
  w.group = () =>
    telegram.calls.filter(
      (c) =>
        c.method === "sendMessage" &&
        c.payload.chat_id === ENV.TELEGRAM_CHAT_ID &&
        !/(?:^🔔)|оценка расходов/.test(c.payload.text),
    );
  w.state = () => JSON.parse(kv.store.get(STATE_KEY));
  return w;
}

const plan = (extra = {}) => ({
  name: "Сэм",
  route: "Чимган",
  ifSilent: "звонить Ане",
  every: 2 * HOUR,
  by: null,
  deadline: NOW + 10 * HOUR,
  start: NOW,
  ...extra,
});

test("silence past the due time and the grace tells the group once, with the last place and the plan", async () => {
  const w = setup({ plan: plan(), contact: { time: NOW - HOUR, lat: 41.5, lon: 69.25, placeTime: NOW - HOUR } });
  await w.run(NOW + 2 * HOUR + 29 * MIN); // due 12:00 local + 30 min grace not yet over
  assert.equal(w.group().length, 0);
  await w.run(NOW + 2 * HOUR + 31 * MIN);
  assert.equal(w.group().length, 1);
  const alert = w.group()[0].payload;
  assert.equal(alert.disable_notification, false);
  assert.match(alert.text, /^🔴 <b>Сэм не выходит на связь с 13 дек\.?,? 09:00<\/b>/);
  assert.match(alert.text, /Ждали до 13 дек\.?,? 12:00/);
  assert.match(alert.text, /<code>41\.50000, 69\.25000<\/code>/);
  assert.match(alert.text, /Если тишина: звонить Ане/);
  assert.match(alert.text, /не SOS/);
  await w.run(NOW + 3 * HOUR);
  assert.equal(w.group().length, 1); // once
  assert.match(logs.join("\n"), /plan: silence alert/);
  assert.doesNotMatch(logs.join("\n"), /41\.5|69\.25|Чимган|Ане/);
});

test("contact after the alert is posted once, with how long the silence lasted", async () => {
  const w = setup({ plan: plan(), contact: { time: NOW + 10 * MIN, lat: null, lon: null } });
  await w.run(NOW + 2 * HOUR + 45 * MIN);
  assert.equal(w.group().length, 1);
  w.feed = [placemark({ id: "1", when: iso(NOW + 3 * HOUR + 20 * MIN), event: "Tracking message received." })];
  await w.run(NOW + 3 * HOUR + 25 * MIN);
  assert.equal(w.group().length, 2);
  assert.match(w.group()[1].payload.text, /✅ <b>Сэм снова на связи<\/b> — 13 дек\.?,? 13:20, тишина длилась 3 ч 10 мин/);
  await w.run(NOW + 3 * HOUR + 30 * MIN);
  assert.equal(w.group().length, 2);
  assert.equal(w.state().plan.alerted, false);
});

test("a mail is a sign of life too", async () => {
  const w = setup({ plan: plan() });
  w.kv.store.set(HEARD_KEY, JSON.stringify({ time: NOW + 100 * MIN, lat: 41, lon: 69 }));
  await w.run(NOW + 2 * HOUR + 45 * MIN);
  assert.equal(w.group().length, 0); // due moved to 13:40 local + grace
  assert.equal(w.state().contact.time, NOW + 100 * MIN);
});

test("the return deadline passed without «вернулся» tells the group once", async () => {
  const w = setup({ plan: plan({ every: null }), contact: { time: NOW + 9 * HOUR, lat: null, lon: null } });
  await w.run(NOW + 10 * HOUR + 31 * MIN);
  assert.equal(w.group().length, 1);
  assert.match(w.group()[0].payload.text, /🔴 <b>Сэм не отметил «вернулся» к 13 дек\.?,? 20:00<\/b>/);
  assert.match(w.group()[0].payload.text, /Последняя связь: 13 дек\.?,? 19:00/);
  await w.run(NOW + 11 * HOUR);
  assert.equal(w.group().length, 1);
});

test("«до 14:00» is met by any contact after the plan was set", async () => {
  const w = setup({ plan: plan({ every: null, by: NOW + 4 * HOUR }), contact: { time: NOW + HOUR } });
  await w.run(NOW + 5 * HOUR);
  assert.equal(w.group().length, 0);
  const v = setup({ plan: plan({ every: null, by: NOW + 4 * HOUR }), contact: { time: NOW - HOUR } });
  await v.run(NOW + 5 * HOUR);
  assert.equal(v.group().length, 1);
});

test("an alert Telegram did not take is sent again next minute", async () => {
  const w = setup({
    plan: plan(),
    tg: { sendMessage: [{ status: 502, body: { ok: false, description: "Bad Gateway" } }] },
  });
  await w.run(NOW + 2 * HOUR + 31 * MIN);
  assert.equal(w.state().plan.alerted, undefined);
  await w.run(NOW + 2 * HOUR + 32 * MIN);
  assert.equal(w.state().plan.alerted, true);
  assert.match(logs.join("\n"), /plan: silence alert failed/);
});

test("a plan nobody closed ends a week after its deadline", async () => {
  const w = setup({ plan: plan({ every: null, deadlineAlerted: true }) });
  await w.run(NOW + 10 * HOUR + 8 * 24 * HOUR);
  assert.equal(w.state().plan, null);
});

test("the feed is read every fifth minute only; the plan is watched every minute", async () => {
  const w = setup({ plan: plan() });
  let feedReads = 0;
  const impl = w.impl;
  w.impl = async (url, init) => {
    if (url.startsWith("https://share.garmin.com/")) feedReads++;
    return impl(url, init);
  };
  await w.run(NOW + 3 * MIN);
  assert.equal(feedReads, 0);
  await w.run(NOW + 5 * MIN);
  assert.equal(feedReads, 1);
});

test("the mail handler records the time and place of each delivered mail", async () => {
  const kv = fakeKV();
  await worker.email(emailMessage(rawMail()), { ...ENV, STATE: kv }, {}, fakeTelegram().impl);
  const heard = JSON.parse(kv.store.get(HEARD_KEY));
  assert.equal(heard.time, Date.UTC(2026, 11, 13, 9, 15));
  assert.equal(heard.lat, 42.123456);
});

test("a KV failure in the mail handler does not bring the mail back", async () => {
  const kv = {
    async put() {
      throw new Error("KV down");
    },
  };
  const tg = fakeTelegram();
  await worker.email(emailMessage(rawMail()), { ...ENV, STATE: kv }, {}, tg.impl);
  assert.equal(tg.calls.length, 2);
  assert.match(logs.join("\n"), /heard: not saved \(KV down\)/);
});
