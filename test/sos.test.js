import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { STATE_KEY, runCron } from "../src/scheduled.js";
import { ENV, besideTidy, fakeKV, fakeTelegram, kml, placemark } from "./fixtures.js";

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
const ev = (id, ms, event, extra = {}) => placemark({ id, when: new Date(ms).toISOString(), event, ...extra });
const point = (id, ms, extra) => ev(id, ms, "Tracking message received.", extra);
const START = "Emergency initiated from device.";
const CANCEL = "Emergency canceled.";
const SOS = { emergency: "True" };

function setup({ env = {}, state = {} } = {}) {
  const kv = fakeKV({ [STATE_KEY]: JSON.stringify({ month: "2026-12", fullAt: T0, ids: {}, ...state }) });
  const telegram = fakeTelegram();
  const w = { kv, telegram, feed: [], down: false };
  const impl = async (url, init) => {
    if (url.startsWith("https://share.garmin.com/")) return new Response(kml(w.feed), { status: 200 });
    if (url.endsWith("/getUpdates")) return new Response(JSON.stringify({ ok: true, result: [] }), { status: 200 });
    if (w.down) return new Response(JSON.stringify({ ok: false, description: "x" }), { status: 502 });
    return besideTidy(telegram.impl)(url, init);
  };
  w.env = { ...ENV, STATE: kv, MAPSHARE_NAME: "TESTMAP", TRACK_SILENCE_HOURS: "5", ...env };
  w.run = (at) => runCron(w.env, at, impl);
  w.group = () =>
    telegram.calls
      .filter((c) => c.method === "sendMessage" && !/(?:^🔔)|оценка расходов|spending estimate/.test(c.payload.text))
      .map((c) => c.payload);
  w.state = () => JSON.parse(kv.store.get(STATE_KEY));
  return w;
}

test("SOS from the device: one loud message with the place, the number and the words for the rescuers", async () => {
  const w = setup();
  w.feed = [ev("1", T0, START, SOS)];
  await w.run(T0 + 5 * MIN);
  w.feed.push(ev("2", T0 + 6 * MIN, "Emergency confirmed.", SOS), point("3", T0 + 10 * MIN, SOS));
  await w.run(T0 + 10 * MIN);
  assert.equal(w.group().length, 1);
  const [m] = w.group();
  assert.equal(m.disable_notification, false);
  assert.match(m.text, /^🔴 <b>SOS с inReach!<\/b> Сигнал подан 13 дек\.?, 10:00/);
  assert.match(m.text, /звоните <b>112<\/b>/);
  assert.match(m.text, /<blockquote>Со спутникового маяка.*широта и долгота 41\.50000, 69\.25000, время 13 дек\.?, 10:00\.<\/blockquote>/);
  assert.match(m.text, /Бот никого не вызывает/);
  assert.doesNotMatch(logs.join("\n"), /41\.5|69\.25/);
});

test("only the feed's «In Emergency» mark, without the event, is an SOS too; no GPS fix says so", async () => {
  const w = setup({ env: { BOT_LANG: "en", RESCUE_PHONE: "1050" } });
  w.feed = [point("1", T0, { ...SOS, fix: "False" })];
  await w.run(T0 + 5 * MIN);
  assert.match(w.group()[0].text, /^🔴 <b>SOS from the inReach!/);
  assert.match(w.group()[0].text, /call <b>1050<\/b> now/);
  assert.match(w.group()[0].text, /The last position is unknown\.<\/blockquote>/);
});

test("the live location follows the points sent during an SOS", async () => {
  const w = setup();
  w.feed = [point("1", T0)];
  await w.run(T0 + 5 * MIN);
  w.feed.push(point("2", T0 + 10 * MIN, { ...SOS, lat: "41.6" }));
  await w.run(T0 + 10 * MIN);
  assert.equal(w.telegram.calls.filter((c) => c.method === "editMessageLiveLocation").at(-1).payload.latitude, 41.6);
});

test("cancelled on the device: one more message; a late point with the mark is not a new SOS, a new press is", async () => {
  const w = setup();
  w.feed = [ev("1", T0, START, SOS)];
  await w.run(T0 + 5 * MIN);
  w.feed.push(ev("2", T0 + 20 * MIN, CANCEL, SOS), point("3", T0 + 21 * MIN, SOS));
  await w.run(T0 + 25 * MIN);
  await w.run(T0 + 30 * MIN);
  assert.equal(w.group().length, 2);
  assert.match(w.group()[1].text, /^✅ <b>SOS с inReach отменён с прибора<\/b> — 13 дек\.?, 10:20\. Подан был 13 дек\.?, 10:00\./);
  assert.match(w.group()[1].text, /не значит, что всё в порядке/);
  w.feed.push(ev("4", T0 + 30 * MIN, START, SOS));
  await w.run(T0 + 35 * MIN);
  assert.equal(w.group().length, 3);
  assert.match(w.group()[2].text, /^🔴/);
});

test("pressed and cancelled between two reads: one message that names both times", async () => {
  const w = setup();
  w.feed = [ev("1", T0 + MIN, START, SOS), ev("2", T0 + 2 * MIN, CANCEL)];
  await w.run(T0 + 5 * MIN);
  assert.equal(w.group().length, 1);
  assert.match(w.group()[0].text, /10:02\. Подан был 13 дек\.?, 10:01/);
});

test("the mark gone without a cancel: no all-clear, only what the feed shows", async () => {
  const w = setup();
  w.feed = [ev("1", T0, START, SOS)];
  await w.run(T0 + 5 * MIN);
  w.feed.push(point("2", T0 + 30 * MIN));
  await w.run(T0 + 35 * MIN);
  assert.equal(w.group().length, 2);
  assert.match(w.group()[1].text, /^⚠️ <b>Garmin больше не показывает SOS/);
});

test("the mark came and went before the group was told: the whole alarm, with the place and the number", async () => {
  const w = setup();
  w.feed = [ev("1", T0 + MIN, START, SOS), point("2", T0 + 3 * MIN)];
  await w.run(T0 + 5 * MIN);
  await w.run(T0 + 10 * MIN);
  assert.equal(w.group().length, 1);
  assert.match(w.group()[0].text, /^🔴 <b>SOS с inReach!<\/b> Сигнал подан 13 дек\.?, 10:01\n⚠️ <b>Garmin больше не показывает SOS/);
  assert.match(w.group()[0].text, /звоните <b>112<\/b>[^]*<blockquote>.*41\.50000/);
});

test("a cancel that reaches the feed after a newer point with the mark still closes the SOS, once", async () => {
  const w = setup();
  w.feed = [ev("1", T0, START, SOS), point("3", T0 + 21 * MIN, SOS)];
  await w.run(T0 + 25 * MIN);
  w.feed.push(ev("2", T0 + 20 * MIN, CANCEL, SOS));
  await w.run(T0 + 30 * MIN);
  await w.run(T0 + 35 * MIN);
  assert.equal(w.group().length, 2);
  assert.match(w.group()[1].text, /^✅ <b>SOS с inReach отменён/);
  w.feed.push(ev("4", T0 + 36 * MIN, START, SOS));
  await w.run(T0 + 40 * MIN);
  await w.run(T0 + 45 * MIN);
  assert.equal(w.group().length, 3);
  assert.equal(w.state().sos.told, "sos");
});

test("an SOS event without the mark is not ended by the next point, and does not hide an SOS days later", async () => {
  const w = setup();
  w.feed = [ev("1", T0, START), point("2", T0 + 10 * MIN)];
  await w.run(T0 + 15 * MIN);
  assert.equal(w.group().length, 1);
  const later = T0 + 48 * HOUR;
  w.feed = [ev("3", later, START)];
  await w.run(later + 5 * MIN);
  assert.equal(w.group().filter((m) => /SOS с inReach!/.test(m.text)).length, 2);
});

test("Telegram is down: the SOS is sent on the next minute, not lost", async () => {
  const w = setup();
  w.feed = [ev("1", T0, START, SOS)];
  w.down = true;
  await w.run(T0 + 5 * MIN);
  assert.equal(w.state().sos.told, undefined);
  w.down = false;
  await w.run(T0 + 6 * MIN);
  assert.match(w.group()[0].text, /^🔴 <b>SOS/);
  await w.run(T0 + 7 * MIN);
  assert.equal(w.group().length, 1);
});

test("an SOS from long before the update is not news; a cancel alone says nothing", async () => {
  const w = setup();
  w.feed = [ev("1", T0 - 10 * HOUR, START, SOS), ev("2", T0, CANCEL)];
  await w.run(T0 + 5 * MIN);
  assert.deepEqual(w.group(), []);
});

test("gone from the feed, then cancelled on the device, even late: the group hears of the cancel once", async () => {
  for (const at of [2, 8]) {
    const w = setup();
    w.feed = [ev("1", T0 + MIN, START, SOS), point("2", T0 + 3 * MIN)];
    await w.run(T0 + 5 * MIN);
    w.feed.push(ev("3", T0 + at * MIN, CANCEL));
    await w.run(T0 + 10 * MIN);
    await w.run(T0 + 15 * MIN);
    assert.equal(w.group().length, 2);
    assert.match(w.group()[1].text, /^✅ <b>SOS с inReach отменён.* Подан был 13 дек\.?, 10:01\./);
  }
});

test("a cancel and a new press that both come late: the SOS stays open, no all-clear", async () => {
  const w = setup();
  w.feed = [ev("1", T0, START, SOS), point("4", T0 + 35 * MIN, SOS)];
  await w.run(T0 + 40 * MIN);
  w.feed.push(ev("2", T0 + 20 * MIN, CANCEL, SOS), ev("3", T0 + 30 * MIN, START, SOS));
  await w.run(T0 + 45 * MIN);
  await w.run(T0 + 50 * MIN);
  assert.equal(w.group().length, 1);
  assert.match(w.group()[0].text, /^🔴/);
});

test("pressed and cancelled a second time between two reads: the second one is told too", async () => {
  const w = setup();
  w.feed = [ev("1", T0, START, SOS), ev("2", T0 + 2 * MIN, CANCEL)];
  await w.run(T0 + 5 * MIN);
  w.feed.push(ev("3", T0 + 6 * MIN, START, SOS), ev("4", T0 + 8 * MIN, CANCEL));
  await w.run(T0 + 10 * MIN);
  assert.equal(w.group().length, 2);
  assert.match(w.group()[1].text, /10:08\. Подан был 13 дек\.?, 10:06/);
});

test("a second SOS seen only by its mark: told with its own time, both open and already cancelled", async () => {
  for (const cancelled of [true, false]) {
    const w = setup();
    w.feed = [ev("1", T0, START, SOS), ev("2", T0 + 20 * MIN, CANCEL, SOS), point("3", T0 + 21 * MIN, SOS)];
    await w.run(T0 + 25 * MIN);
    assert.equal(w.group().length, 1);
    w.feed.push(point("4", T0 + 3 * HOUR, SOS));
    if (cancelled) w.feed.push(ev("5", T0 + 3 * HOUR + 2 * MIN, CANCEL, SOS));
    await w.run(T0 + 3 * HOUR + 5 * MIN);
    await w.run(T0 + 3 * HOUR + 10 * MIN);
    assert.equal(w.group().length, 2);
    assert.match(w.group()[1].text, cancelled ? /^✅.* Подан был 13 дек\.?, 13:00\./ : /^🔴.* Сигнал подан 13 дек\.?, 13:00/);
  }
});

test("a confirmation that comes late does not reopen an SOS the group knows is gone", async () => {
  const w = setup();
  w.feed = [point("1", T0, SOS), point("2", T0 + 20 * MIN)];
  await w.run(T0 + 25 * MIN);
  assert.equal(w.group().length, 1);
  w.feed.push(ev("3", T0 + 5 * MIN, "Emergency confirmed.", SOS), point("4", T0 + 30 * MIN));
  await w.run(T0 + 35 * MIN);
  await w.run(T0 + 40 * MIN);
  assert.equal(w.group().length, 1);
  // A new press is told.
  w.feed.push(ev("5", T0 + 50 * MIN, START, SOS));
  await w.run(T0 + 55 * MIN);
  assert.equal(w.group().length, 2);
  assert.match(w.group()[1].text, /^🔴.* Сигнал подан 13 дек\.?, 10:50/);
});

test("an SOS begins at its first sign, be it the mark or the event", async () => {
  const w = setup();
  w.feed = [point("1", T0, SOS), ev("2", T0 + 5 * MIN, "Emergency confirmed.", SOS)];
  await w.run(T0 + 10 * MIN);
  assert.match(w.group()[0].text, /Сигнал подан 13 дек\.?, 10:00/);
});

const orders = (a) => (a.length < 2 ? [a] : a.flatMap((x, i) => orders([...a.slice(0, i), ...a.slice(i + 1)]).map((r) => [x, ...r])));

test("whatever the order the events reach the feed in, the group ends up knowing the truth", async () => {
  const cases = [
    ["sos", [ev("1", T0, START, SOS), ev("2", T0 + 20 * MIN, CANCEL, SOS), ev("3", T0 + 30 * MIN, START, SOS), point("4", T0 + 35 * MIN, SOS)]],
    ["canceled", [ev("1", T0, START, SOS), ev("2", T0 + 2 * MIN, "Emergency confirmed.", SOS), ev("3", T0 + 20 * MIN, CANCEL, SOS), point("4", T0 + 21 * MIN, SOS)]],
    ["canceled", [ev("1", T0, START, SOS), ev("2", T0 + 20 * MIN, CANCEL), point("3", T0 + 21 * MIN)]],
    ["gone", [ev("1", T0, START, SOS), point("2", T0 + 10 * MIN, SOS), point("3", T0 + 20 * MIN)]],
  ];
  const last = { sos: /^🔴 (?![^]*⚠️)/, canceled: /^✅/, gone: /⚠️ <b>Garmin больше не показывает SOS/ };
  for (const [end, events] of cases) {
    for (const order of orders(events)) {
      const w = setup();
      for (const [i, e] of order.entries()) {
        w.feed.push(e);
        await w.run(T0 + (40 + 5 * i) * MIN);
      }
      await w.run(T0 + 70 * MIN);
      assert.equal(w.state().sos.told, end);
      assert.match(w.group().at(-1).text, last[end]);
      const n = w.group().length;
      await w.run(T0 + 75 * MIN);
      assert.equal(w.group().length, n);
    }
  }
});
