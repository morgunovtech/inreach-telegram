import assert from "node:assert/strict";
import { test } from "node:test";

import { buttons } from "../src/bot.js";
import { gpx } from "../src/route.js";
import { STATE_KEY } from "../src/scheduled.js";
import { HOUR, MIN, OWNER, T0, captureLogs, ev, off, point, setup } from "./world.js";

const logs = captureLogs();
const on = (id, ms, extra) => ev(id, ms, "Tracking turned on from device.", extra);
const files = (w) => w.telegram.calls.filter((c) => c.method === "sendDocument").map((c) => c.payload);
const times = (file) => [...file.document.text.matchAll(/<time>([^<]+)/g)].map((m) => Date.parse(m[1]));
const DAY = 24 * HOUR;
const AUTHOR = { DETAILED_BY_USB: "1" };

// A day out: start, a point every 2 hours, stop after 9.5 hours.
const day = (t = T0, id = 1) => [
  on(String(id), t, { lat: "41.5", lon: "69.1" }),
  ...[2, 4, 6, 8].map((h, i) => point(String(id + 1 + i), t + h * HOUR, { lat: String(41.5 + h / 100), lon: "69.2" })),
  ev(String(id + 5), t + 9.5 * HOUR, "Tracking turned off from device.", { lat: "41.6", lon: "69.3" }),
];

test("tracking off: a quarter of an hour later the owner, and nobody else, gets the rough track", async () => {
  const w = setup({ env: AUTHOR });
  w.feed = day();
  const stop = T0 + 9.5 * HOUR;
  await w.run(stop + 10 * MIN);
  assert.equal(files(w).length, 0);
  await w.run(stop + 15 * MIN);
  const [f] = files(w);
  assert.equal(f.chat_id, String(OWNER));
  assert.equal(
    f.caption,
    "🥾 <b>Поход 13 декабря, 10:00–19:30</b>\nЧерновик по 6 точкам со спутника.\nПодключите прибор к Mac, и пришлю подробный маршрут.",
  );
  assert.equal(f.document.name, "inreach-2026-12-13-1000.gpx");
  assert.deepEqual(times(f), [0, 2, 4, 6, 8, 9.5].map((h) => T0 + h * HOUR));
  for (let m = 20; m <= 120; m += 5) await w.run(stop + m * MIN);
  assert.equal(files(w).length, 1);
});

test("without DETAILED_BY_USB the bot promises no detailed track", async () => {
  const w = setup();
  w.feed = day();
  await w.run(T0 + 10 * HOUR);
  assert.doesNotMatch(files(w)[0].caption, /Mac/);
});

test("in English", async () => {
  const w = setup({ env: { ...AUTHOR, BOT_LANG: "en" } });
  w.feed = day();
  await w.run(T0 + 10 * HOUR);
  assert.equal(
    files(w)[0].caption,
    "🥾 <b>Trip 13 December, 10:00–19:30</b>\nA rough track from 6 satellite points.\nConnect the device to the Mac, and I will send the detailed one.",
  );
});

test("tracking off and on again within a quarter of an hour is one trip", async () => {
  const w = setup();
  w.feed = [on("1", T0), point("2", T0 + 2 * HOUR), off("3", T0 + 3 * HOUR)];
  await w.run(T0 + 3 * HOUR + 10 * MIN);
  w.feed.push(on("4", T0 + 3 * HOUR + 12 * MIN));
  await w.run(T0 + 3 * HOUR + 15 * MIN);
  await w.run(T0 + 4 * HOUR);
  assert.equal(files(w).length, 0);
  w.feed.push(off("5", T0 + 5 * HOUR));
  await w.run(T0 + 5 * HOUR + 15 * MIN);
  assert.equal(files(w).length, 1);
  assert.equal(times(files(w)[0])[0], T0);
  assert.equal(times(files(w)[0]).at(-1), T0 + 5 * HOUR);
});

test("a longer stop makes two trips, each with its own points", async () => {
  const w = setup();
  w.feed = [on("1", T0), off("2", T0 + 2 * HOUR), on("3", T0 + 3 * HOUR), off("4", T0 + 5 * HOUR)];
  // Both are in the feed at once: it did not answer all day.
  await w.run(T0 + 6 * HOUR);
  await w.run(T0 + 6 * HOUR + 5 * MIN);
  await w.run(T0 + 6 * HOUR + 10 * MIN);
  assert.deepEqual(files(w).map(times), [
    [T0, T0 + 2 * HOUR],
    [T0 + 3 * HOUR, T0 + 5 * HOUR],
  ]);
});

test("a trip longer than the 48 hours of a usual reading comes whole", async () => {
  const w = setup();
  w.dated = true;
  w.feed = [on("1", T0)];
  for (let h = 2; h <= 60; h += 2) w.feed.push(point(String(h), T0 + h * HOUR));
  const all = w.feed;
  // The feed grows as the trip goes.
  for (let h = 0; h <= 60; h += 2) {
    w.feed = all.slice(0, h / 2 + 1);
    await w.run(T0 + h * HOUR + 5 * MIN);
  }
  w.feed = [...all, off("99", T0 + 61 * HOUR)];
  await w.run(T0 + 61 * HOUR + 15 * MIN);
  const [f] = files(w);
  assert.equal(times(f).length, 32);
  assert.equal(times(f)[0], T0);
  assert.match(f.caption, /Поход 13 декабря, 10:00 – 15 декабря, 23:00/);
  assert.match(f.caption, /по 32 точкам/);
});

test("«I'm back» without Stop Tracking ends the trip too", async () => {
  const w = setup();
  w.feed = [on("1", T0), point("2", T0 + 2 * HOUR), point("3", T0 + 4 * HOUR)];
  await w.run(T0 + 4 * HOUR + 5 * MIN);
  w.says(buttons("ru").back);
  await w.run(T0 + 5 * HOUR);
  await w.run(T0 + 5 * HOUR + 10 * MIN);
  assert.equal(files(w).length, 0);
  await w.run(T0 + 5 * HOUR + 15 * MIN);
  assert.equal(files(w).length, 1);
  assert.equal(times(files(w)[0]).length, 3);
  // Stop pressed after that: the trip is known already.
  w.feed.push(off("4", T0 + 6 * HOUR));
  await w.run(T0 + 7 * HOUR);
  assert.equal(files(w).length, 1);
});

test("a battery that died in one trip does not join it with the next", async () => {
  const w = setup();
  w.feed = [on("1", T0), point("2", T0 + 2 * HOUR)];
  await w.run(T0 + 3 * HOUR);
  const next = T0 + 3 * DAY;
  w.feed = [on("3", next)];
  w.dated = true;
  w.feed = [on("1", T0), point("2", T0 + 2 * HOUR), on("3", next)];
  await w.run(next + 5 * MIN);
  assert.deepEqual(files(w).map(times), [[T0, T0 + 2 * HOUR]]);
  w.feed.push(off("4", next + HOUR));
  await w.run(next + HOUR + 15 * MIN);
  assert.deepEqual(times(files(w)[1]), [next, next + HOUR]);
});

test("a watch that ended after a week of silence leaves nothing to the next trip", async () => {
  const w = setup();
  w.feed = [on("1", T0), point("2", T0 + 2 * HOUR)];
  await w.run(T0 + 3 * HOUR);
  w.dated = true;
  await w.run(T0 + 8 * DAY);
  await w.run(T0 + 8 * DAY + 5 * MIN);
  const next = T0 + 9 * DAY;
  w.feed.push(point("3", next), point("4", next + HOUR), off("5", next + 2 * HOUR));
  await w.run(next + 2 * HOUR + 15 * MIN);
  const sent = files(w);
  assert.deepEqual(times(sent.at(-1)), [next, next + HOUR, next + 2 * HOUR]);
});

test("no fix, or one point: no file, and the owner is told why", async () => {
  const w = setup({ env: AUTHOR });
  w.feed = [on("1", T0, { fix: "False" }), point("2", T0 + HOUR), ev("3", T0 + 2 * HOUR, "Tracking turned off from device.", { fix: "False" })];
  await w.run(T0 + 2 * HOUR + 15 * MIN);
  await w.run(T0 + 2 * HOUR + 20 * MIN);
  assert.equal(files(w).length, 0);
  const said = w.owner().filter((m) => /Поход/.test(m.text));
  assert.equal(said.length, 1);
  assert.equal(
    said[0].text,
    "🥾 <b>Поход 13 декабря, 10:00–12:00</b>\nЧерновика не будет: со спутника пришло слишком мало точек.\nПодключите прибор к Mac, и пришлю подробный маршрут.",
  );
});

test("a point that comes after the track has been sent starts no new trip", async () => {
  const w = setup();
  w.feed = day();
  await w.run(T0 + 10 * HOUR);
  w.feed.push(point("50", T0 + 9 * HOUR));
  await w.run(T0 + 10 * HOUR + 5 * MIN);
  await w.run(T0 + 12 * HOUR);
  assert.equal(files(w).length, 1);
});

test("Telegram is down at that moment: the track comes later, once", async () => {
  const down = { status: 502, body: { ok: false, description: "Bad Gateway" } };
  const w = setup({ tg: { sendDocument: [down, down] } });
  w.feed = day();
  for (let m = 0; m <= 30; m += 5) await w.run(T0 + 10 * HOUR + m * MIN);
  assert.equal(files(w).length, 3);
  assert.ok(!w.state().route.from);
});

test("tries for an end that was undone do not count against the real one", async () => {
  const down = { status: 502, body: { ok: false, description: "Bad Gateway" } };
  const w = setup({ tg: { sendDocument: [down] } });
  w.feed = [on("1", T0), off("2", T0 + 2 * HOUR)];
  await w.run(T0 + 2 * HOUR + 15 * MIN); // a try that failed
  w.feed.push(on("3", T0 + 2 * HOUR + 10 * MIN)); // the start comes late: the trip goes on
  await w.run(T0 + 3 * HOUR);
  w.feed.push(point("4", T0 + 20 * HOUR), off("5", T0 + 30 * HOUR));
  await w.run(T0 + 30 * HOUR + 15 * MIN);
  assert.equal(files(w).length, 2);
  assert.equal(times(files(w)[1]).at(-1), T0 + 30 * HOUR);
});

test("the start of a trip is kept while its track cannot be sent", async () => {
  const down = { status: 502, body: { ok: false, description: "Bad Gateway" } };
  const w = setup({ tg: { sendDocument: [down] } });
  w.dated = true;
  // The feed was down for a day and a half, and the next trip is already on.
  w.feed = [...day(), on("20", T0 + 30 * HOUR), point("21", T0 + 32 * HOUR)];
  await w.run(T0 + 40 * HOUR);
  w.feed.push(point("22", T0 + 50 * HOUR));
  await w.run(T0 + 51 * HOUR);
  assert.equal(files(w).length, 2);
  assert.equal(times(files(w)[1])[0], T0);
});

test("Telegram refuses the file: no second try", async () => {
  const w = setup({ tg: { sendDocument: { status: 403, body: { ok: false, description: "Forbidden" } } } });
  w.feed = day();
  for (let m = 0; m <= 30; m += 5) await w.run(T0 + 10 * HOUR + m * MIN);
  assert.equal(files(w).length, 1);
});

test("a day without an answer from Telegram is enough", async () => {
  const w = setup({ tg: { sendDocument: { status: 502, body: { ok: false, description: "Bad Gateway" } } } });
  w.feed = day();
  await w.run(T0 + 10 * HOUR);
  await w.run(T0 + 33 * HOUR);
  assert.equal(files(w).length, 2);
  await w.run(T0 + 35 * HOUR);
  await w.run(T0 + 36 * HOUR);
  assert.equal(files(w).length, 2);
});

test("the feed is down at that moment: the track waits for it", async () => {
  const w = setup();
  const feed = day();
  w.feed = feed;
  await w.run(T0 + 9.5 * HOUR);
  w.feed = 500;
  await w.run(T0 + 10 * HOUR);
  assert.equal(files(w).length, 0);
  w.feed = feed;
  await w.run(T0 + 11 * HOUR);
  assert.equal(files(w).length, 1);
});

test("a bot without an owner sends the track to nobody and does not keep it", async () => {
  const w = setup();
  const s = w.state();
  delete s.owner;
  w.kv.store.set(STATE_KEY, JSON.stringify(s));
  w.feed = day();
  await w.run(T0 + 10 * HOUR);
  assert.equal(files(w).length, 0);
  assert.ok(!w.state().route.from);
});

test("a fresh bot, or one just updated, takes up no trip older than two days", async () => {
  const w = setup();
  const s = w.state();
  s.fullAt = 0; // the whole month is read
  w.kv.store.set(STATE_KEY, JSON.stringify(s));
  w.feed = [...day(T0 - 5 * DAY, 10), ...day(T0, 20)];
  await w.run(T0 + 10 * HOUR);
  await w.run(T0 + 10 * HOUR + 5 * MIN);
  assert.equal(files(w).length, 1);
  assert.equal(times(files(w)[0])[0], T0);
});

test("neither KV nor the log holds a position of the track", async () => {
  const w = setup();
  w.feed = day();
  await w.run(T0 + 5 * HOUR);
  await w.run(T0 + 10 * HOUR);
  const kept = JSON.stringify(w.state().route);
  assert.doesNotMatch(kept, /41\.|69\./);
  assert.doesNotMatch(logs.join("\n"), /41\.5|69\.2/);
  assert.ok(logs.includes("route: sent"));
});

test("the GPX: one track in the order of time, names escaped", () => {
  const text = gpx([{ time: T0, lat: 41.5, lon: 69.25 }, { time: T0 + MIN, lat: 41.123456789, lon: 69 }], "a & b");
  assert.equal(
    text,
    [
      '<?xml version="1.0" encoding="UTF-8"?>',
      '<gpx version="1.1" creator="inreach-telegram" xmlns="http://www.topografix.com/GPX/1/1">',
      "<trk><name>a &amp; b</name><trkseg>",
      '<trkpt lat="41.500000" lon="69.250000"><time>2026-12-13T05:00:00Z</time></trkpt>',
      '<trkpt lat="41.123457" lon="69.000000"><time>2026-12-13T05:01:00Z</time></trkpt>',
      "</trkseg></trk>",
      "</gpx>",
      "",
    ].join("\n"),
  );
});
