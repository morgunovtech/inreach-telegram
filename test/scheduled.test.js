import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import worker from "../src/index.js";
import { formatEstimate, monthKey, monthStart, prices } from "../src/estimate.js";
import { STATE_KEY, runCron } from "../src/scheduled.js";
import { BODY_EN, ENV, besideTidy, emailMessage, fakeKV, fakeTelegram, kml, placemark, rawMail } from "./fixtures.js";

let logs;
const realLog = console.log;
beforeEach(() => {
  logs = [];
  console.log = (...a) => logs.push(a.join(" "));
});
afterEach(() => {
  console.log = realLog;
});

const T0 = Date.UTC(2026, 11, 13, 10, 0);
const MIN = 60_000;
const iso = (ms) => new Date(ms).toISOString();

function cronEnv(kv = fakeKV()) {
  return {
    ...ENV,
    STATE: kv,
    // The estimate goes to the owner.
    TELEGRAM_OWNER_ID: "111",
    MAPSHARE_NAME: "TESTMAP",
    MAPSHARE_PASSWORD: "pw",
    LIVE_STOP_AFTER_MIN: "60",
    CHECKIN_TEXTS: "I'm checking in. Everything is OK.|I'm starting my trip.|I'm ending my trip.",
    SILENCE_GRACE_MIN: "30",
    PLAN_PRICE: "14.99",
    INCLUDED_MESSAGES: "50",
    EXTRA_MESSAGE_PRICE: "0.50",
    TRACK_POINT_PRICE: "0.10",
  };
}

// Routes Garmin's feed to `feed` (placemarks, or a status number) and
// everything else to the fake Telegram.
function world(tgResponses = {}) {
  const tg = fakeTelegram(tgResponses);
  const w = { tg, feed: [], feedCalls: [] };
  w.impl = async (url, init) => {
    if (url.startsWith("https://share.garmin.com/")) {
      w.feedCalls.push(url);
      if (typeof w.feed === "number") return new Response("", { status: w.feed });
      return new Response(kml(w.feed), { status: 200 });
    }
    // The bot's own inbox is tested in bot.test.js; here it is empty.
    if (url.endsWith("/getUpdates")) return new Response(JSON.stringify({ ok: true, result: [] }), { status: 200 });
    return besideTidy(tg.impl, { estimate: true })(url, init);
  };
  w.methods = () => tg.calls.map((c) => c.method);
  w.reset = () => tg.calls.splice(0);
  w.sent = (method) => tg.calls.filter((c) => c.method === method);
  return w;
}

const track = (id, ms, extra = {}) => placemark({ id, when: iso(ms), event: "Tracking message received.", ...extra });
const state = (kv) => JSON.parse(kv.store.get(STATE_KEY));

test("the first tracking point opens one live location and the estimate is pinned", async () => {
  const kv = fakeKV();
  const env = cronEnv(kv);
  const w = world();
  w.feed = [track("1", T0 - 2 * MIN)];
  await runCron(env, T0, w.impl);

  assert.deepEqual(w.methods(), ["sendLocation", "pinChatMessage", "sendMessage", "pinChatMessage"]);
  const loc = w.tg.calls[0].payload;
  assert.equal(loc.live_period, 0x7fffffff);
  assert.equal(loc.latitude, 41.5);
  assert.equal(loc.disable_notification, false);
  const est = w.tg.calls[2].payload;
  assert.equal(est.disable_notification, true);
  assert.match(est.text, /Декабрь · оценка/);
  assert.match(est.text, /Точки трека: 1 × \$0\.10 = \$0\.10/);
  assert.match(est.text, /Счёт Garmin — истина/);
  for (const pin of w.sent("pinChatMessage")) assert.equal(pin.payload.disable_notification, true);

  const s = state(kv);
  assert.equal(s.live.messageId, 100);
  assert.deepEqual(s.livePins, [100]);
  assert.equal(s.estimate.messageId, 102);
  assert.match(w.feedCalls[0], /d1=2026-12-01T00%3A00z/); // first run: the whole month
});

test("a new point moves the live location; no new point changes nothing", async () => {
  const kv = fakeKV();
  const env = cronEnv(kv);
  const w = world();
  w.feed = [track("1", T0 - 2 * MIN)];
  await runCron(env, T0, w.impl);
  w.reset();

  // Same feed five minutes later: no Telegram call, no KV write.
  const puts = kv.puts;
  await runCron(env, T0 + 5 * MIN, w.impl);
  assert.deepEqual(w.methods(), []);
  assert.equal(kv.puts, puts);

  w.feed = [track("1", T0 - 2 * MIN), track("2", T0 + 8 * MIN, { lat: "41.6" })];
  await runCron(env, T0 + 10 * MIN, w.impl);
  assert.deepEqual(w.methods(), ["editMessageLiveLocation", "editMessageText"]);
  assert.equal(w.tg.calls[0].payload.message_id, 100);
  assert.equal(w.tg.calls[0].payload.latitude, 41.6);
  assert.equal(w.tg.calls[1].payload.message_id, 102);
  assert.match(w.tg.calls[1].payload.text, /Точки трека: 2 /);
  assert.match(w.feedCalls.at(-1), /d1=2026-12-11T10%3A10z/); // later runs: the last 48 hours
});

test("the live location stops when no point came for LIVE_STOP_AFTER_MIN", async () => {
  const kv = fakeKV();
  const env = cronEnv(kv);
  const w = world();
  w.feed = [track("1", T0 - 2 * MIN)];
  await runCron(env, T0, w.impl);
  w.reset();

  await runCron(env, T0 + 57 * MIN, w.impl);
  assert.deepEqual(w.methods(), []);
  await runCron(env, T0 + 58 * MIN, w.impl);
  assert.deepEqual(w.methods(), ["stopMessageLiveLocation"]);
  assert.equal(state(kv).live, null);
  assert.match(logs.join("\n"), /live: stopped \(no new point\)/);

  // The old point does not open it again.
  w.reset();
  await runCron(env, T0 + 63 * MIN, w.impl);
  assert.deepEqual(w.methods(), []);
});

test("tracking turned off on the device stops the live location at once", async () => {
  const kv = fakeKV();
  const env = cronEnv(kv);
  const w = world();
  w.feed = [track("1", T0 - 2 * MIN)];
  await runCron(env, T0, w.impl);
  w.reset();

  w.feed.push(placemark({ id: "2", when: iso(T0 + 3 * MIN), event: "Tracking turned off from device." }));
  await runCron(env, T0 + 5 * MIN, w.impl);
  assert.deepEqual(w.methods(), ["editMessageLiveLocation", "stopMessageLiveLocation"]);
  assert.match(logs.join("\n"), /live: stopped \(tracking turned off\)/);
});

test("a failed edit starts a new live location, silently", async () => {
  const kv = fakeKV();
  const env = cronEnv(kv);
  const w = world({
    editMessageLiveLocation: { status: 400, body: { ok: false, description: "Bad Request: message to edit not found" } },
  });
  w.feed = [track("1", T0 - 2 * MIN)];
  await runCron(env, T0, w.impl);
  w.reset();

  w.feed.push(track("2", T0 + 8 * MIN));
  await runCron(env, T0 + 10 * MIN, w.impl);
  assert.deepEqual(w.methods().slice(0, 5), [
    "editMessageLiveLocation",
    "stopMessageLiveLocation",
    "sendLocation",
    "pinChatMessage",
    "unpinChatMessage",
  ]);
  assert.equal(w.tg.calls[2].payload.disable_notification, true);
  assert.equal(state(kv).live.messageId, 105); // the fake numbers every ok answer
  assert.equal(w.tg.calls[4].payload.message_id, 100);
  assert.match(logs.join("\n"), /live: restarted/);
});

test("a pin and an unpin that failed are tried again after the trip has ended", async () => {
  const fail = { status: 502, body: { ok: false, description: "Bad Gateway" } };
  const gone = { status: 400, body: { ok: false, description: "Bad Request: message to unpin not found" } };
  const kv = fakeKV({ [STATE_KEY]: JSON.stringify({ month: "2026-12", fullAt: T0, ids: {}, livePins: [50] }) });
  const env = cronEnv(kv);
  const w = world({ unpinChatMessage: [fail, gone] });
  w.feed = [track("1", T0 - 2 * MIN)];
  await runCron(env, T0, w.impl);
  assert.deepEqual(state(kv).livePins, [50, 100]);
  w.reset();
  w.feed.push(placemark({ id: "2", when: iso(T0 + 3 * MIN), event: "Tracking turned off from device." }));
  await runCron(env, T0 + 5 * MIN, w.impl);
  assert.equal(state(kv).live, null);
  assert.deepEqual(w.sent("unpinChatMessage").map((c) => c.payload.message_id), [50]);
  assert.deepEqual(state(kv).livePins, [100]);
  w.reset();
  await runCron(env, T0 + 10 * MIN, w.impl);
  assert.deepEqual(w.methods().filter((m) => /pin/i.test(m)), []);
});

test("a live location that could not be pinned in time is pinned after the trip, unless it was deleted", async () => {
  for (const [second, next] of [[undefined, 100], ["Bad Request: message to pin not found", null]]) {
    const no = (description) => ({ status: 400, body: { ok: false, description } });
    const pins = [no("Bad Request: not enough rights"), { status: 200, body: { ok: true, result: true } }];
    if (second) pins.push(no(second));
    const kv = fakeKV();
    const env = cronEnv(kv);
    const w = world({ pinChatMessage: pins });
    w.feed = [track("1", T0 - 2 * MIN)];
    await runCron(env, T0, w.impl);
    assert.equal(state(kv).livePins, undefined);
    w.reset();
    w.feed.push(placemark({ id: "2", when: iso(T0 + 3 * MIN), event: "Tracking turned off from device." }));
    await runCron(env, T0 + 5 * MIN, w.impl);
    assert.equal(w.sent("pinChatMessage")[0].payload.message_id, 100);
    assert.equal(state(kv).pinNext, next);
    assert.deepEqual(state(kv).livePins, second ? undefined : [100]);
  }
});

test("«message is not modified» counts as moved", async () => {
  const kv = fakeKV();
  const env = cronEnv(kv);
  const w = world({
    editMessageLiveLocation: { status: 400, body: { ok: false, description: "Bad Request: message is not modified" } },
  });
  w.feed = [track("1", T0 - 2 * MIN)];
  await runCron(env, T0, w.impl);
  w.reset();
  w.feed.push(track("2", T0 + 8 * MIN));
  await runCron(env, T0 + 10 * MIN, w.impl);
  assert.deepEqual(w.methods(), ["editMessageLiveLocation", "editMessageText"]);
  assert.equal(state(kv).live.time, T0 + 8 * MIN);
});

test("a send that fails is tried again on the next run", async () => {
  const kv = fakeKV();
  const env = cronEnv(kv);
  const w = world({ sendLocation: [{ status: 502, body: { ok: false, description: "Bad Gateway" } }] });
  w.feed = [track("1", T0 - 2 * MIN)];
  await runCron(env, T0, w.impl);
  assert.equal(state(kv).live, undefined);
  w.reset();
  await runCron(env, T0 + 5 * MIN, w.impl);
  assert.deepEqual(w.methods(), ["sendLocation", "pinChatMessage"]);
  assert.equal(state(kv).live.messageId, 102);
});

test("a message alone does not open a live location; an old point neither", async () => {
  const w = world();
  w.feed = [
    track("1", T0 - 3 * 60 * MIN),
    placemark({ id: "2", when: iso(T0 - MIN), event: "Text message received." }),
  ];
  await runCron(cronEnv(), T0, w.impl);
  assert.deepEqual(w.methods(), ["sendMessage", "pinChatMessage"]);
});

for (const event of ["Tracking turned on from device.", "Tracking interval received."]) {
  test(`«${event}» opens the live location before the first track point`, async () => {
    const kv = fakeKV();
    const env = cronEnv(kv);
    const w = world();
    w.feed = [placemark({ id: "1", when: iso(T0 - 2 * MIN), event })];
    await runCron(env, T0, w.impl);
    const [loc] = w.sent("sendLocation");
    assert.equal(loc.payload.latitude, 41.5);
    assert.deepEqual(state(kv).livePins, [100]);
    // It is not a paid point.
    assert.match(w.sent("sendMessage")[0].payload.text, /Точки трека: 0 /);
    w.reset();

    // The first track point moves the same one.
    w.feed.push(track("2", T0 + 8 * MIN, { lat: "41.6" }));
    await runCron(env, T0 + 10 * MIN, w.impl);
    assert.equal(w.sent("sendLocation").length, 0);
    assert.equal(w.sent("editMessageLiveLocation")[0].payload.latitude, 41.6);
  });
}

test("a start of tracking that is old, over or without a GPS fix opens no live location", async () => {
  const on = (ms, extra = {}) => placemark({ id: "1", when: iso(ms), event: "Tracking turned on from device.", ...extra });
  const off = placemark({ id: "2", when: iso(T0 - MIN), event: "Tracking turned off from device." });
  for (const feed of [[on(T0 - 3 * 60 * MIN)], [on(T0 - 2 * MIN), off], [on(T0 - 2 * MIN, { fix: "False" })]]) {
    const w = world();
    w.feed = feed;
    await runCron(cronEnv(), T0, w.impl);
    assert.equal(w.sent("sendLocation").length, 0);
  }
});

test("a point without a GPS fix does not move the live location", async () => {
  const kv = fakeKV();
  const env = cronEnv(kv);
  const w = world();
  w.feed = [track("1", T0 - 2 * MIN)];
  await runCron(env, T0, w.impl);
  w.reset();
  w.feed.push(track("2", T0 + 8 * MIN, { fix: "False" }));
  await runCron(env, T0 + 10 * MIN, w.impl);
  assert.deepEqual(w.methods(), ["editMessageText"]); // counted, not shown
});

test("messages and check-ins are counted from the mail, track points from the feed", async () => {
  const kv = fakeKV({ "mail:2026-12": JSON.stringify({ message: 52, checkin: 4 }) });
  const w = world();
  // Messages sent to MapShare are in the feed too: they are not counted twice.
  w.feed = [placemark({ id: "m1", when: iso(T0 - 100 * MIN), event: "Text message received." })];
  for (let i = 0; i < 3; i++) w.feed.push(track(`t${i}`, T0 - (i + 300) * MIN));
  await runCron(cronEnv(kv), T0, w.impl);
  const text = w.tg.calls.find((c) => c.method === "sendMessage").payload.text;
  assert.match(text, /Точки трека: 3 × \$0\.10 = \$0\.30/);
  assert.match(text, /Сообщения: 52 из 50 · сверх: 2 × \$0\.50 = \$1\.00/);
  assert.match(text, /Check-in: 4, бесплатно/);
  assert.match(text, /Сверх тарифа ≈ <b>\$1\.30<\/b> · тариф \$14\.99 · всего ≈ \$16\.29/);
});

test("a mail is counted as a message or, by its text, a check-in", async () => {
  const kv = fakeKV();
  const env = cronEnv(kv);
  const tg = fakeTelegram();
  await worker.email(emailMessage(rawMail()), env, {}, tg.impl);
  await worker.email(emailMessage(rawMail({ body: BODY_EN.replace("На перевале, всё хорошо", "I'm checking in. Everything is OK.") })), env, {}, tg.impl);
  assert.deepEqual(JSON.parse(kv.store.get("mail:2026-12")), { message: 1, checkin: 1 });
});

test("a new month starts from zero and remembers the last one", async () => {
  const kv = fakeKV();
  const env = cronEnv(kv);
  const w = world();
  w.feed = [track("1", Date.UTC(2026, 11, 31, 20, 0)), track("2", Date.UTC(2026, 11, 31, 21, 0))];
  await runCron(env, Date.UTC(2026, 11, 31, 23, 0), w.impl);
  w.reset();
  await runCron(env, Date.UTC(2027, 0, 1, 0, 5), w.impl);
  const s = state(kv);
  assert.equal(s.month, "2027-01");
  assert.deepEqual(s.ids, {});
  assert.deepEqual(w.methods(), ["editMessageText"]);
  const text = w.tg.calls[0].payload.text;
  assert.match(text, /Январь · оценка/);
  assert.match(text, /Точки трека: 0 /);
  assert.match(text, /Декабрь: сверх тарифа ≈ \$0\.20/);
  // Read from before midnight: «tracking turned off» sent then is not missed.
  assert.match(w.feedCalls.at(-1), /d1=2026-12-30T00%3A05z/);
});

test("a point sent after the last run of the month still counts in that month", async () => {
  const kv = fakeKV();
  const env = cronEnv(kv);
  const w = world();
  w.feed = [track("1", Date.UTC(2026, 11, 31, 23, 50))];
  await runCron(env, Date.UTC(2026, 11, 31, 23, 55), w.impl);
  // 23:58 arrives after that run; the next run is already in January.
  w.feed = [track("1", Date.UTC(2026, 11, 31, 23, 50)), track("2", Date.UTC(2026, 11, 31, 23, 58))];
  w.feedCalls.splice(0);
  await runCron(env, Date.UTC(2027, 0, 1, 0, 0), w.impl);
  assert.match(w.feedCalls[0], /d1=2026-12-01T00%3A00z&d2=2027-01-01T00%3A00z/);
  assert.equal(state(kv).prev.over, 0.2);
  assert.match(logs.join("\n"), /feed: 2026-12 closed: track 2, message 0, checkin 0/);
});

test("the month waits to roll over until the old month could be read", async () => {
  const kv = fakeKV();
  const env = cronEnv(kv);
  const w = world();
  w.feed = [track("1", Date.UTC(2026, 11, 31, 23, 50))];
  await runCron(env, Date.UTC(2026, 11, 31, 23, 55), w.impl);
  w.feed = 503;
  await runCron(env, Date.UTC(2027, 0, 1, 0, 0), w.impl);
  assert.equal(state(kv).month, "2026-12");
  w.feed = [track("1", Date.UTC(2026, 11, 31, 23, 50))];
  await runCron(env, Date.UTC(2027, 0, 1, 0, 5), w.impl);
  assert.equal(state(kv).month, "2027-01");
  assert.equal(state(kv).prev.over, 0.1);
});

test("a text after «tracking turned off» does not keep the live location", async () => {
  const kv = fakeKV();
  const env = cronEnv(kv);
  const w = world();
  w.feed = [track("1", T0 - 2 * MIN)];
  await runCron(env, T0, w.impl);
  w.reset();
  w.feed = [
    track("1", T0 - 2 * MIN),
    placemark({ id: "2", when: iso(T0 + 2 * MIN), event: "Tracking turned off from device." }),
    placemark({ id: "3", when: iso(T0 + 3 * MIN), event: "Text message received.", text: "привал" }),
  ];
  await runCron(env, T0 + 5 * MIN, w.impl);
  assert.ok(w.methods().includes("stopMessageLiveLocation"));
  assert.equal(state(kv).live, null);
  assert.match(logs.join("\n"), /live: stopped \(tracking turned off\)/);
  // Tracking on again: a new point opens a new live location.
  w.reset();
  w.feed = [...w.feed, track("4", T0 + 7 * MIN)];
  await runCron(env, T0 + 10 * MIN, w.impl);
  assert.equal(w.sent("sendLocation").length, 1);
});

test("a stop Telegram did not take is retried; the id is kept until it is", async () => {
  const kv = fakeKV();
  const env = cronEnv(kv);
  const w = world({ stopMessageLiveLocation: [{ status: 502, body: { ok: false, description: "Bad Gateway" } }] });
  w.feed = [track("1", T0 - 2 * MIN)];
  await runCron(env, T0, w.impl);
  w.reset();
  await runCron(env, T0 + 60 * MIN, w.impl); // no new point for an hour: stop
  assert.deepEqual(w.methods(), ["stopMessageLiveLocation"]);
  assert.equal(state(kv).live, null);
  assert.deepEqual(state(kv).stopping, [100]);
  w.reset();
  await runCron(env, T0 + 61 * MIN, w.impl);
  assert.deepEqual(w.methods(), ["stopMessageLiveLocation"]);
  assert.equal(w.tg.calls[0].payload.message_id, 100);
  assert.equal(state(kv).stopping, undefined);
  w.reset();
  await runCron(env, T0 + 62 * MIN, w.impl);
  assert.deepEqual(w.methods(), []);
});

test("a stop of a message that is gone is not retried", async () => {
  const kv = fakeKV();
  const env = cronEnv(kv);
  const w = world({
    stopMessageLiveLocation: [{ status: 400, body: { ok: false, description: "Bad Request: message to edit not found" } }],
  });
  w.feed = [track("1", T0 - 2 * MIN)];
  await runCron(env, T0, w.impl);
  await runCron(env, T0 + 60 * MIN, w.impl);
  assert.equal(state(kv).stopping, undefined);
});

test("a silent replacement whose send failed stays silent when retried", async () => {
  const kv = fakeKV();
  const env = cronEnv(kv);
  const w = world({
    editMessageLiveLocation: [{ status: 400, body: { ok: false, description: "Bad Request: message can't be edited" } }],
    sendLocation: [{ status: 200, body: { ok: true, result: { message_id: 100 } } }, { status: 502, body: { ok: false, description: "Bad Gateway" } }],
  });
  w.feed = [track("1", T0 - 2 * MIN)];
  await runCron(env, T0, w.impl);
  w.feed = [...w.feed, track("2", T0 + 3 * MIN)];
  w.reset();
  await runCron(env, T0 + 5 * MIN, w.impl);
  assert.equal(state(kv).live, null);
  w.reset();
  await runCron(env, T0 + 10 * MIN, w.impl);
  const [retry] = w.sent("sendLocation");
  assert.equal(retry.payload.disable_notification, true);
  assert.equal(state(kv).restartSince, null);
});

test("a feed that does not answer is noted once in the estimate, the live location still stops", async () => {
  const kv = fakeKV();
  const env = cronEnv(kv);
  const w = world();
  w.feed = [track("1", T0 - 2 * MIN)];
  await runCron(env, T0, w.impl);
  w.reset();
  w.feed = 503;
  await runCron(env, T0 + 5 * MIN, w.impl);
  assert.deepEqual(w.methods(), ["editMessageText"]);
  assert.match(w.tg.calls[0].payload.text, /⚠️ MapShare не отвечает с 13 дек\.?,? 15:05/);
  w.reset();
  await runCron(env, T0 + 10 * MIN, w.impl);
  assert.deepEqual(w.methods(), []); // same text: no edit
  await runCron(env, T0 + 60 * MIN, w.impl);
  assert.deepEqual(w.methods(), ["stopMessageLiveLocation", "sendMessage"]);
  assert.match(w.tg.calls[1].payload.text, /Не вижу карту Garmin/); // to the owner
  assert.match(logs.join("\n"), /feed: HTTP 503/);
});

test("a deleted pinned message is sent and pinned again; other edit errors wait", async () => {
  const kv = fakeKV();
  const env = cronEnv(kv);
  const w = world({
    editMessageText: [
      { status: 429, body: { ok: false, description: "Too Many Requests: retry after 5" } },
      { status: 400, body: { ok: false, description: "Bad Request: message to edit not found" } },
    ],
  });
  await runCron(env, T0, w.impl);
  w.reset();
  w.feed = [track("1", T0 - 70 * MIN)];
  await runCron(env, T0 + 5 * MIN, w.impl);
  assert.deepEqual(w.methods(), ["editMessageText"]);
  w.reset();
  await runCron(env, T0 + 10 * MIN, w.impl);
  assert.deepEqual(w.methods(), ["editMessageText", "sendMessage", "pinChatMessage"]);
  assert.equal(state(kv).estimate.messageId, 102);
});

test("a pin without rights keeps the message, says why, and pins it later without a second message", async () => {
  const w = world({ pinChatMessage: [{ status: 400, body: { ok: false, description: "Bad Request: not enough rights" } }] });
  const kv = fakeKV();
  const env = cronEnv(kv);
  await runCron(env, T0, w.impl);
  assert.equal(state(kv).estimate.messageId, 100);
  assert.equal(state(kv).estimate.unpinned, true);
  assert.match(logs.join("\n"), /estimate: pin failed \(telegram pinChatMessage: 400 Bad Request: not enough rights\)/);
  w.reset();
  await runCron(env, T0 + 5 * MIN, w.impl);
  assert.deepEqual(w.methods(), ["pinChatMessage"]);
  assert.equal(w.tg.calls[0].payload.message_id, 100);
  assert.equal(w.tg.calls[0].payload.disable_notification, true);
  assert.equal(state(kv).estimate.unpinned, undefined);
  w.reset();
  await runCron(env, T0 + 10 * MIN, w.impl);
  assert.deepEqual(w.methods(), []);
});

test("the daily recount replaces the counts", async () => {
  const kv = fakeKV();
  const env = cronEnv(kv);
  const w = world();
  w.feed = [track("1", T0 - 300 * MIN), track("2", T0 - 290 * MIN)];
  await runCron(env, T0, w.impl);
  assert.equal(Object.keys(state(kv).ids).length, 2);
  // Garmin dropped one point; the 6-hour runs keep it, the next day's recount does not.
  w.feed = [track("2", T0 - 290 * MIN)];
  await runCron(env, T0 + 60 * MIN, w.impl);
  assert.equal(Object.keys(state(kv).ids).length, 2);
  await runCron(env, T0 + 24 * 60 * MIN, w.impl);
  assert.deepEqual(Object.keys(state(kv).ids), ["2"]);
  assert.match(logs.join("\n"), /feed: month recount: track 1, message 0, checkin 0, free 0, unknown 0/);
});

test("unknown event types are logged by name; nothing else of the feed is", async () => {
  const w = world();
  w.feed = [placemark({ id: "1", when: iso(T0 - MIN), event: "Brand new thing", text: "секрет" })];
  await runCron(cronEnv(), T0, w.impl);
  const all = logs.join("\n");
  assert.match(all, /unknown event types \["Brand new thing"\]/);
  assert.doesNotMatch(all, /41\.5|69\.25|секрет|TESTMAP/);
});

test("without its bindings the cron only logs", async () => {
  const w = world();
  await runCron({ ...ENV }, T0, w.impl);
  assert.deepEqual(w.methods(), []);
  assert.match(logs.join("\n"), /cron: not configured/);
});

test("the Worker's scheduled handler runs the cron at the scheduled time", async () => {
  const kv = fakeKV();
  const w = world();
  w.feed = [track("1", T0 - 2 * MIN)];
  await worker.scheduled({ scheduledTime: T0 }, cronEnv(kv), {}, w.impl);
  assert.equal(state(kv).live.messageId, 100);
});

test("broken state in KV starts over instead of failing", async () => {
  const kv = fakeKV({ [STATE_KEY]: "{not json" });
  const w = world();
  await runCron(cronEnv(kv), T0, w.impl);
  assert.equal(state(kv).month, "2026-12");
});

test("estimate helpers", () => {
  assert.equal(monthKey(T0), "2026-12");
  assert.equal(monthStart(T0), Date.UTC(2026, 11, 1));
  assert.deepEqual(prices({}), { plan: 0, point: 0, extra: 0, included: 0 });
  const text = formatEstimate({
    month: "2026-03",
    counts: { track: 42, message: 12, checkin: 3, free: 0, unknown: 0 },
    p: prices(cronEnv()),
    prev: null,
    feedDownSince: null,
    timeZone: "UTC",
  });
  assert.match(text, /^<b>Март · оценка расходов inReach<\/b>/);
  assert.match(text, /Точки трека: 42 × \$0\.10 = \$4\.20/);
  assert.match(text, /Сообщения: 12 из 50\nCheck-in: 3, бесплатно/);
  assert.match(text, /Сверх тарифа ≈ <b>\$4\.20<\/b> · тариф \$14\.99 · всего ≈ \$19\.19/);
});

// Two trips: the first one's live location has stopped, then a new point comes.
async function secondTrip(tgResponses) {
  const kv = fakeKV();
  const env = cronEnv(kv);
  const w = world(tgResponses);
  w.feed = [track("1", T0 - 2 * MIN)];
  await runCron(env, T0, w.impl);
  const first = state(kv).live.messageId;
  w.reset();
  await runCron(env, T0 + 60 * MIN, w.impl);
  assert.deepEqual(w.methods(), ["stopMessageLiveLocation"], "the last trip stays pinned");
  w.feed = [track("2", T0 + 120 * MIN)];
  w.reset();
  await runCron(env, T0 + 120 * MIN, w.impl);
  return { kv, env, w, first };
}

test("a new trip's live location is pinned and the last trip's one is unpinned", async () => {
  const { kv, w, first } = await secondTrip();
  const { messageId } = state(kv).live;
  assert.deepEqual(w.methods().slice(0, 3), ["sendLocation", "pinChatMessage", "unpinChatMessage"]);
  assert.equal(w.sent("pinChatMessage")[0].payload.message_id, messageId);
  assert.equal(w.sent("unpinChatMessage")[0].payload.message_id, first);
  assert.deepEqual(state(kv).livePins, [messageId]);
});

test("the last trip stays pinned until the new one is; an unpin that failed is tried again", async () => {
  const no = (status, description) => ({ status, body: { ok: false, description } });
  const ok = { status: 200, body: { ok: true, result: true } };
  const { kv, env, w, first } = await secondTrip({
    pinChatMessage: [ok, ok, no(502, "Bad Gateway")], // the first trip, the estimate, the second trip
    unpinChatMessage: [no(502, "Bad Gateway")],
  });
  assert.equal(w.sent("unpinChatMessage").length, 0);
  assert.deepEqual(state(kv).livePins, [first]);
  assert.match(logs.join("\n"), /live: pin failed \(telegram pinChatMessage: 502 Bad Gateway\)/);
  const { messageId } = state(kv).live;
  await runCron(env, T0 + 125 * MIN, w.impl);
  assert.deepEqual(state(kv).livePins, [first, messageId]);
  await runCron(env, T0 + 130 * MIN, w.impl);
  assert.deepEqual(state(kv).livePins, [messageId]);
  w.reset();
  await runCron(env, T0 + 135 * MIN, w.impl);
  assert.deepEqual(w.methods(), []);
});

test("a last trip's pin that is gone from the chat is forgotten", async () => {
  const { kv } = await secondTrip({
    unpinChatMessage: [{ status: 400, body: { ok: false, description: "Bad Request: message to unpin not found" } }],
  });
  assert.deepEqual(state(kv).livePins, [state(kv).live.messageId]);
});
