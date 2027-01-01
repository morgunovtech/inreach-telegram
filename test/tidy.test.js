// One pinned message and a group that is clean after a trip.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { t } from "../src/i18n.js";
import { STATE_KEY } from "../src/scheduled.js";
import { BODY_EN, ENV, emailMessage, rawMail } from "./fixtures.js";
import worker from "../src/index.js";
import { HOUR, MIN, OWNER, T0, captureLogs, ev, off, point, setup } from "./world.js";

const logs = captureLogs();
const GROUP = ENV.TELEGRAM_CHAT_ID;
const world = (o = {}) => setup({ all: true, ...o });
const sent = (w, method) => w.telegram.calls.filter((c) => c.method === method).map((c) => c.payload);
const labels = (p) => p.reply_markup.inline_keyboard.flat().map((b) => b.text);
const deleted = (w) => [
  ...sent(w, "deleteMessages").flatMap((p) => p.message_ids),
  ...sent(w, "deleteMessage").map((p) => p.message_id),
];
// The text of the group's resting post, as it was last sent or edited.
const rest = (w) =>
  w.telegram.calls
    .filter((c) => /^(sendMessage|editMessageText)$/.test(c.method) && c.payload.chat_id === GROUP)
    .map((c) => c.payload.text)
    .filter((x) => /похода нет|Поход идёт/.test(x))
    .at(-1);
const patch = (w, more) => w.kv.store.set(STATE_KEY, JSON.stringify({ ...w.state(), ...more }));

// A message from the device; the mail handler reads the clock.
async function deviceMessage(w, context, at) {
  context.mock.timers.enable({ apis: ["Date"], now: at });
  await worker.email(emailMessage(rawMail({ text: BODY_EN })), w.env, {}, w.impl);
  context.mock.timers.reset();
}

async function trip(w) {
  w.feed = [point("1", T0)];
  await w.run(T0);
  return w.state().live.messageId;
}
async function stopped(w) {
  const id = await trip(w);
  w.feed.push(off("2", T0 + HOUR));
  await w.run(T0 + HOUR);
  return id;
}

test("the live location itself carries the guide: buttons under it, and nothing else is pinned", async () => {
  const w = world();
  const id = await trip(w);
  const map = sent(w, "sendLocation")[0];
  assert.deepEqual(labels(map), [...t("ru", "liveButtons"), t("ru", "guideButton")]);
  for (const b of map.reply_markup.inline_keyboard.flat()) {
    assert.equal(b.url, t("ru", "guideUrl"));
    assert.ok([...b.text].length <= 36, `${b.text}: fits a phone`);
  }
  assert.deepEqual(sent(w, "pinChatMessage").filter((p) => p.chat_id === GROUP).map((p) => p.message_id), [id]);
  assert.deepEqual(w.group(), []);
  // An edit without the buttons would take them away.
  w.feed.push(point("2", T0 + 5 * MIN, { lat: "41.6" }));
  await w.run(T0 + 5 * MIN);
  assert.deepEqual(sent(w, "editMessageLiveLocation")[0].reply_markup, map.reply_markup);
  w.feed.push(off("3", T0 + 10 * MIN));
  await w.run(T0 + 10 * MIN);
  assert.deepEqual(labels(sent(w, "stopMessageLiveLocation")[0]), [t("ru", "liveStopped"), t("ru", "guideButton")]);
});

test("the page behind the buttons exists in both languages", () => {
  for (const lang of ["ru", "en"]) {
    const path = t(lang, "guideUrl").replace("https://github.com/morgunovtech/inreach-telegram/blob/main/", "");
    assert.match(readFileSync(new URL(`../${path}`, import.meta.url), "utf8"), /^# /);
  }
});

test("buttons Telegram does not take must not cost the group its map", async () => {
  const bad = { status: 400, body: { ok: false, description: "Bad Request: BUTTON_URL_INVALID" } };
  const w = world({ tg: { sendLocation: [bad] } });
  await trip(w);
  assert.equal(sent(w, "sendLocation").length, 2);
  assert.equal(sent(w, "sendLocation")[1].reply_markup, undefined);
  assert.ok(w.state().live);
});

test("Telegram takes no buttons at all: the one map still moves, and still stops", async () => {
  const w = world();
  const real = w.telegram.impl;
  const plain = [];
  w.wrap = (url, init) => {
    const method = url.split("/").pop();
    if (JSON.parse(init.body).reply_markup?.inline_keyboard) {
      return Promise.resolve(new Response('{"ok":false,"description":"Bad Request: BUTTON_URL_INVALID"}', { status: 400 }));
    }
    plain.push(method);
    return real(url, init);
  };
  await stopped(w);
  assert.equal(plain.filter((m) => m === "sendLocation").length, 1);
  assert.equal(plain.filter((m) => m === "stopMessageLiveLocation").length, 1);
  assert.equal(w.state().stopping, undefined);
  const x = world();
  x.wrap = w.wrap;
  plain.length = 0;
  await trip(x);
  x.feed.push(point("2", T0 + 5 * MIN, { lat: "41.6" }));
  await x.run(T0 + 5 * MIN);
  assert.deepEqual(plain.filter((m) => /Location/.test(m)), ["sendLocation", "editMessageLiveLocation"]);
});

test("the update in the middle of a trip: the old guide goes, the buttons come, the estimate moves to the owner", async () => {
  const w = world({ tracking: { on: true, time: T0 - HOUR } });
  patch(w, {
    live: { messageId: 33, time: T0 - HOUR },
    livePins: [33],
    guide: { messageId: 35, old: [31] },
    pinned: { messageId: 7, text: "old" },
    seen: T0 - HOUR,
    contact: { time: T0 - HOUR, lat: 41.5, lon: 69.25, placeTime: T0 - HOUR },
  });
  w.feed = [point("1", T0 - HOUR)];
  await w.run(T0);
  assert.equal(sent(w, "editMessageReplyMarkup")[0].message_id, 33);
  assert.deepEqual(deleted(w).sort(), [31, 35]);
  assert.equal(w.state().guide, undefined);
  const est = sent(w, "sendMessage").filter((p) => /оценка расходов/.test(p.text));
  assert.deepEqual(est.map((p) => p.chat_id), [OWNER]);
  assert.equal(est[0].disable_notification, true);
  // The estimate's old message becomes the post that stays; the map is the one pin.
  assert.equal(sent(w, "editMessageText")[0].message_id, 7);
  assert.match(rest(w), /Поход идёт/);
  // The old guide may be too old to delete: at least it is not pinned.
  assert.deepEqual(sent(w, "unpinChatMessage").map((p) => p.message_id), [35, 31, 7]);
  const calls = w.telegram.calls.length;
  await w.run(T0 + 5 * MIN);
  assert.equal(w.telegram.calls.length, calls, "once");
});

test("«pinned a message» lines of the bot are removed, people's are not", async () => {
  const w = world();
  const line = (id, from, chat) =>
    w.inbox.push({ update_id: id, message: { message_id: id, chat, from: { id: from }, pinned_message: { message_id: 1 } } });
  line(501, 123, { id: Number(GROUP), type: "group" });
  line(502, 777, { id: Number(GROUP), type: "group" });
  line(503, 123, { id: OWNER, type: "private" });
  w.inbox.push({ update_id: 504, message: { message_id: 504, chat: { id: Number(GROUP), type: "group" }, from: { id: 123 }, text: "x" } });
  await w.run(T0 + MIN);
  assert.deepEqual(sent(w, "deleteMessage"), [
    { chat_id: Number(GROUP), message_id: 501 },
    { chat_id: OWNER, message_id: 503 },
  ]);
});

test("«I'm back»: ten minutes later everything of the trip is gone and one post stays", async (c) => {
  const w = world();
  w.says("Маршрут: А → Б\nВернусь: 20:00 13.12");
  const map = await trip(w);
  const plan = w.group()[0];
  assert.match(plan.text, /План/);
  await deviceMessage(w, c, T0 + MIN);
  w.feed.push(off("2", T0 + HOUR));
  await w.run(T0 + HOUR);
  const before = w.telegram.calls.length;
  w.says("✅ Вернулся", 2);
  await w.run(T0 + 2 * HOUR);
  assert.match(w.group().at(-1).text, /вернулся/);
  assert.match(w.owner().at(-1).text, /10 минут/);
  await w.run(T0 + 2 * HOUR + 5 * MIN);
  assert.deepEqual(deleted(w), [], "a tap by mistake has time to be undone by a new point");
  await w.run(T0 + 2 * HOUR + 10 * MIN);
  const gone = deleted(w);
  assert.ok(gone.includes(map));
  assert.equal(new Set(gone).size, gone.length);
  assert.equal(gone.length, 5, "the map, the plan, the device's message and its pin, and «back»: the post says it");
  assert.match(rest(w), /Сэм вернулся.*\n.*похода нет/s);
  assert.doesNotMatch(rest(w), /Последнее место/);
  // The post is pinned.
  assert.ok(w.telegram.calls.slice(before).some((c) => c.method === "pinChatMessage" && c.payload.chat_id === GROUP));
  await w.run(T0 + 2 * HOUR + 47 * HOUR);
  assert.equal(deleted(w).length, 5);
  await w.run(T0 + 2 * HOUR + 48 * HOUR);
  assert.equal(deleted(w).length, 5);
});

test("what the group hears after «I'm back» stays for it to read, two days at most", async (c) => {
  const w = world();
  await trip(w);
  w.says("✅ Вернулся");
  await w.run(T0 + HOUR);
  await deviceMessage(w, c, T0 + HOUR + MIN);
  await w.run(T0 + HOUR + 10 * MIN);
  const before = deleted(w).length;
  await w.run(T0 + 47 * HOUR);
  assert.equal(deleted(w).length, before);
  await w.run(T0 + 48 * HOUR + 2 * MIN);
  assert.equal(deleted(w).length, before + 2, "the message and its pin");
});

test("a new trip: the post goes, and the map is the one thing pinned", async () => {
  const w = world();
  await trip(w);
  w.says("✅ Вернулся");
  await w.run(T0 + HOUR);
  await w.run(T0 + HOUR + 10 * MIN);
  const post = w.state().tidy.post.id;
  w.feed.push(off("2", T0 + HOUR + 15 * MIN), point("3", T0 + 10 * HOUR, { lat: "41.7" }));
  await w.run(T0 + 10 * HOUR);
  assert.ok(sent(w, "unpinChatMessage").some((p) => p.message_id === post));
  assert.ok(deleted(w).includes(post));
  assert.equal(w.state().tidy.post, undefined);
  // … and there is a new one, pinned, when the trip is over.
  w.says("✅ Вернулся", 2);
  await w.run(T0 + 12 * HOUR);
  await w.run(T0 + 12 * HOUR + 10 * MIN);
  assert.ok(w.state().tidy.post.pinned);
  assert.notEqual(w.state().tidy.post.id, post);
  assert.match(rest(w), /Сэм вернулся/);
});

test("a new trip days later: the post, too old to delete, is unpinned and says that a trip is on", async () => {
  const w = world();
  await trip(w);
  w.says("✅ Вернулся");
  await w.run(T0 + HOUR);
  await w.run(T0 + HOUR + 10 * MIN);
  const post = w.state().tidy.post.id;
  w.feed = [point("3", T0 + 72 * HOUR)];
  await w.run(T0 + 72 * HOUR);
  assert.ok(!deleted(w).includes(post));
  assert.equal(w.state().tidy.post.pinned, false);
  assert.match(rest(w), /Поход идёт/);
});

test("a post from before 1.7.2, its age unknown: forgotten only when Telegram did delete it", async () => {
  for (const refused of [false, true]) {
    const w = world();
    await trip(w);
    w.says("✅ Вернулся");
    await w.run(T0 + HOUR);
    await w.run(T0 + HOUR + 10 * MIN);
    const s = w.state();
    const post = s.tidy.post.id;
    delete s.tidy.post.time;
    w.kv.store.set(STATE_KEY, JSON.stringify(s));
    w.wrap = async (url, init) =>
      refused && /deleteMessages?$/.test(url) && init.body.includes(String(post))
        ? new Response(JSON.stringify({ ok: false, description: "message can't be deleted" }), { status: 400 })
        : w.telegram.impl(url, init);
    w.feed.push(point("3", T0 + 10 * HOUR, { lat: "41.7" }));
    await w.run(T0 + 10 * HOUR);
    await w.run(T0 + 10 * HOUR + MIN);
    assert.equal(w.state().tidy.post?.id, refused ? post : undefined);
    if (refused) assert.equal(w.state().tidy.post.pinned, false);
  }
});

test("«I'm back» with the track on closes the map; a point sent before it opens nothing", async () => {
  const w = world();
  const map = await trip(w);
  w.says("✅ Вернулся");
  await w.run(T0 + HOUR);
  assert.match(w.owner().at(-1).text, /Трек на приборе ещё включён/);
  await w.run(T0 + HOUR + 10 * MIN);
  assert.ok(deleted(w).includes(map));
  assert.equal(w.state().live, null);
  w.feed.push(point("2", T0 + HOUR - MIN));
  await w.run(T0 + HOUR + 15 * MIN);
  assert.equal(sent(w, "sendLocation").length, 1);
  // The trip does go on: the map is back with the next point.
  w.feed.push(point("3", T0 + 2 * HOUR));
  await w.run(T0 + 2 * HOUR);
  assert.equal(sent(w, "sendLocation").length, 2);
  assert.match(rest(w), /Поход идёт/);
});

test("«I'm back» first, tracking off later: the return stays marked, no place in the post", async () => {
  const w = world();
  await trip(w);
  w.says("✅ Вернулся");
  await w.run(T0 + HOUR);
  w.feed.push(off("2", T0 + HOUR + 15 * MIN));
  await w.run(T0 + HOUR + 20 * MIN);
  await w.run(T0 + 14 * HOUR);
  assert.match(rest(w), /Сэм вернулся/);
  assert.doesNotMatch(rest(w), /не отмечено|41\.5/);
});

test("a late point read minutes after «I'm back», with the map closed at a rest, opens no map", async () => {
  const w = world({ env: { LIVE_STOP_AFTER_MIN: "300" } });
  await trip(w);
  await w.run(T0 + 5 * HOUR);
  assert.equal(w.state().live, null);
  w.says("✅ Вернулся");
  await w.run(T0 + 5 * HOUR + 4 * MIN);
  w.feed.push(point("2", T0 + 5 * HOUR));
  await w.run(T0 + 5 * HOUR + 5 * MIN);
  assert.equal(sent(w, "sendLocation").length, 1);
});

test("updated between trips: a track that was off already is cleaned all the same", async () => {
  const w = world({ tracking: { on: false, time: T0 - HOUR, id: "9" } });
  patch(w, { livePins: [33], pinned: { messageId: 7, text: "old" }, contact: { time: T0 - HOUR, lat: 41.5, lon: 69.25, placeTime: T0 - HOUR } });
  await w.run(T0);
  await w.run(T0 + 11 * HOUR);
  assert.ok(deleted(w).includes(33));
  assert.match(rest(w), /похода нет/);
});

// 1.5.0 kept of «I'm back» only that tracking is off, and left the map pinned.
const backIn150 = { tracking: { on: false, time: T0 - HOUR } };
const oldMap = {
  livePins: [33],
  pinNext: 33,
  pinned: { messageId: 7, text: "old" },
  contact: { time: T0 - 2 * HOUR, lat: 41.5, lon: 69.25, placeTime: T0 - 2 * HOUR },
};

test("updated days after «I'm back»: the old map is unpinned for good, the post says no trip", async () => {
  const no = { status: 400, body: { ok: false, description: "Bad Request: message can't be deleted" } };
  const w = world({ ...backIn150, tg: { deleteMessages: no, deleteMessage: no } });
  patch(w, oldMap);
  for (const m of [0, 5, 10]) await w.run(T0 + m * MIN);
  assert.ok(deleted(w).includes(33));
  assert.deepEqual(sent(w, "unpinChatMessage").map((p) => p.message_id), [33]);
  assert.ok(!sent(w, "pinChatMessage").some((p) => p.message_id === 33));
  assert.equal(rest(w), t("ru", "restPlain"));
});

test("updated minutes after «I'm back», the map still running: it goes too", async () => {
  const w = world(backIn150);
  patch(w, { ...oldMap, live: { messageId: 33, time: T0 - 2 * HOUR } });
  await w.run(T0);
  assert.ok(deleted(w).includes(33));
  assert.equal(w.state().live, null);
  assert.equal(rest(w), t("ru", "restPlain"));
});

test("updated after «I'm back» with an SOS open or the feed down: the old map stays", async () => {
  const sos = { sos: { from: T0 - 9 * HOUR, declared: T0 - 30 * MIN, since: T0 - 30 * MIN, told: "sos" } };
  for (const [more, feed] of [[sos, []], [{}, 503]]) {
    const w = world(backIn150);
    patch(w, { ...oldMap, ...more });
    w.feed = feed;
    await w.run(T0);
    await w.run(T0 + HOUR);
    assert.ok(!deleted(w).includes(33));
  }
});

test("updated, and «I'm back» said at once: the post keeps the name", async () => {
  const w = world({ tracking: { on: true, time: T0 - HOUR } });
  patch(w, oldMap);
  w.says("✅ Вернулся");
  await w.run(T0);
  await w.run(T0 + 10 * MIN);
  assert.match(rest(w), /Сэм вернулся/);
});

test("updated after a trip with an SOS nobody cancelled: the post never shows it as a new one", async () => {
  const w = world({ tracking: { on: false, time: T0 - 30 * HOUR } });
  const at = T0 - 40 * HOUR;
  patch(w, { ...oldMap, sos: { from: at, declared: at, since: at, told: "sos" } });
  await w.run(T0);
  assert.equal(rest(w), t("ru", "restPlain"));
  const texts = w.telegram.calls.map((c) => c.payload.text || "");
  assert.ok(!texts.some((x) => x.startsWith(t("ru", "restSos"))));
});

test("updated from a version without the track's watch: a trip that goes on is left alone", async () => {
  const w = world();
  patch(w, { ...oldMap, tracking: undefined, live: { messageId: 33, time: T0 - HOUR } });
  for (const m of [0, 5, 15, 30]) await w.run(T0 + m * MIN);
  assert.ok(!deleted(w).includes(33));
  assert.equal(rest(w), t("ru", "restTrip"));
});

test("an unpin Telegram did not take is tried again before the map is forgotten", async () => {
  const tg = { unpinChatMessage: { status: 502, body: { ok: false, description: "Bad Gateway" } } };
  const w = world({ ...backIn150, tg });
  patch(w, oldMap);
  await w.run(T0);
  assert.ok(!deleted(w).includes(33));
  delete tg.unpinChatMessage;
  await w.run(T0 + MIN);
  assert.equal(sent(w, "unpinChatMessage").filter((p) => p.message_id === 33).length, 2);
  assert.ok(deleted(w).includes(33));
  assert.equal(rest(w), t("ru", "restPlain"));
});

test("updated after a stop on the device that an older version kept as «off» only: not taken for «I'm back»", async () => {
  // The first run may come between two reads of the feed, or find it down.
  for (const down of [false, true]) {
    const w = world(backIn150);
    patch(w, { ...oldMap, month: "2026-12" });
    w.feed = down ? 503 : [off("9", T0 - HOUR)];
    await w.run(T0 + MIN);
    if (down) await w.run(T0 + 5 * MIN);
    w.feed = [off("9", T0 - HOUR)];
    await w.run(T0 + 10 * MIN);
    await w.run(T0 + 30 * MIN);
    assert.ok(!deleted(w).includes(33));
    await w.run(T0 + 12 * HOUR);
    assert.ok(deleted(w).includes(33));
    assert.match(rest(w), /Возвращение не отмечено/);
  }
});

test("updated while the feed is down: an SOS from before «I'm back» is not shown as a new one", async () => {
  const w = world({ tracking: { on: false, time: T0 - 30 * HOUR } });
  const at = T0 - 40 * HOUR;
  patch(w, { ...oldMap, sos: { from: at, declared: at, since: at, told: "sos" } });
  w.feed = 503;
  await w.run(T0);
  await w.run(T0 + HOUR);
  w.feed = [];
  await w.run(T0 + 2 * HOUR);
  const texts = w.telegram.calls.map((c) => c.payload.text || "");
  assert.ok(!texts.some((x) => x.startsWith(t("ru", "restSos"))));
  assert.equal(rest(w), t("ru", "restPlain"));
});

test("a clean-up cut short by Telegram, and the trip goes on: the map is pinned again", async () => {
  const tg = {};
  const w = world({ tg });
  const id = await trip(w);
  patch(w, { livePins: [33, id] });
  w.says("✅ Вернулся");
  await w.run(T0 + MIN);
  const real = w.telegram.impl;
  let cut = true;
  w.wrap = (url, init) =>
    cut && url.endsWith("/unpinChatMessage") && JSON.parse(init.body).message_id === 33
      ? Promise.resolve(new Response('{"ok":false,"description":"Bad Gateway"}', { status: 502 }))
      : real(url, init);
  await w.run(T0 + 11 * MIN);
  assert.ok(sent(w, "unpinChatMessage").some((p) => p.message_id === id));
  assert.ok(!deleted(w).includes(id));
  cut = false;
  w.feed.push(point("2", T0 + 14 * MIN));
  await w.run(T0 + 15 * MIN);
  const pins = w.telegram.calls.filter((c) => /pinChatMessage/i.test(c.method) && c.payload.message_id === id);
  assert.equal(pins.at(-1).method, "pinChatMessage");
  assert.deepEqual(w.state().livePins, [id]);
});

test("updated long after «off» without a stop's id: the feed cannot tell, so the last place stays in the post", async () => {
  const w = world({ tracking: { on: false, time: T0 - 72 * HOUR } });
  patch(w, { ...oldMap, contact: { time: T0 - 72 * HOUR, lat: 41.5, lon: 69.25, placeTime: T0 - 72 * HOUR } });
  await w.run(T0);
  assert.ok(deleted(w).includes(33));
  assert.match(rest(w), /Возвращение не отмечено[^]*41\.5/);
});

test("«I'm back» by mistake, the trip went on and ended while the feed was down: a stop, not a return", async () => {
  const w = world();
  await trip(w);
  w.says("✅ Вернулся");
  w.feed = 503;
  await w.run(T0 + 5 * MIN);
  w.feed = [point("2", T0 + 2 * HOUR), off("3", T0 + 3 * HOUR)];
  await w.run(T0 + 4 * HOUR);
  await w.run(T0 + 14 * HOUR);
  assert.deepEqual(deleted(w), []);
  await w.run(T0 + 16 * HOUR);
  assert.match(rest(w), /Возвращение не отмечено/);
});

test("«I'm back», one more point, and the track is turned off: still a return", async () => {
  const w = world();
  await trip(w);
  w.says("✅ Вернулся");
  await w.run(T0 + 5 * MIN);
  w.feed.push(point("2", T0 + 6 * MIN), off("3", T0 + 8 * MIN));
  await w.run(T0 + 10 * MIN);
  await w.run(T0 + 15 * MIN);
  assert.match(rest(w), /Сэм вернулся/);
});

test("«I'm back» said again after an SOS: a point from before it does not open the trip anew", async () => {
  const w = world();
  await trip(w);
  w.says("✅ Вернулся");
  await w.run(T0 + 5 * MIN);
  w.feed.push(ev("2", T0 + 8 * MIN, "Emergency initiated from device.", { emergency: "True" }));
  await w.run(T0 + 10 * MIN);
  w.says("✅ Вернулся", 2);
  await w.run(T0 + 11 * MIN);
  w.feed.push(point("3", T0 + 9 * MIN));
  await w.run(T0 + 15 * MIN);
  assert.equal(w.state().tracking.on, false);
  assert.ok(w.state().tidy.back);
});

test("a device message that KV did not list yet at the clean-up is found by a second look", async (context) => {
  const w = world();
  await trip(w);
  w.says("✅ Вернулся");
  await w.run(T0 + 5 * MIN);
  await deviceMessage(w, context, T0 + 14 * MIN);
  const names = [...w.kv.store.keys()].filter((k) => k.startsWith("sent:"));
  assert.equal(names.length, 1);
  const { ids } = JSON.parse(w.kv.store.get(names[0]));
  w.kv.unlisted = new Set(names);
  await w.run(T0 + 15 * MIN);
  w.kv.unlisted = null;
  await w.run(T0 + 20 * MIN);
  await w.run(T0 + 40 * HOUR);
  for (const id of ids) assert.ok(!deleted(w).includes(id));
  await w.run(T0 + 47 * HOUR + 15 * MIN);
  for (const id of ids) assert.equal(deleted(w).filter((x) => x === id).length, 1);
});

test("an SOS after the clean-up: the post keeps the last place, and sends nobody to a message that is not there", async () => {
  const tg = {};
  const w = world({ tg });
  await stopped(w);
  await w.run(T0 + 14 * HOUR);
  assert.match(rest(w), /41\.5/);
  tg.sendMessage = { status: 502, body: { ok: false, description: "Bad Gateway" } };
  w.feed.push(ev("9", T0 + 15 * HOUR, "Emergency initiated from device.", { emergency: "True", lat: "", lon: "" }));
  await w.run(T0 + 15 * HOUR);
  const post = () => sent(w, "editMessageText").filter((p) => p.chat_id === GROUP).at(-1).text;
  assert.match(post(), /SOS с inReach/);
  assert.match(post(), /41\.5/);
  assert.doesNotMatch(post(), /в сообщении бота/);
  delete tg.sendMessage;
  await w.run(T0 + 15 * HOUR + 5 * MIN);
  assert.match(post(), /в сообщении бота/);
  assert.match(post(), /41\.5/);
});

test("updated long after a trip with an SOS nobody cancelled: it is history, the group is cleaned", async () => {
  for (const [down, id] of [[false], [true], [false, "9"], [true, "9"]]) {
    const w = world({ tracking: { on: false, time: T0 - 72 * HOUR, id } });
    const at = T0 - 80 * HOUR;
    patch(w, {
      ...oldMap,
      sos: { from: at, declared: at, since: at, told: "sos" },
      contact: { time: T0 - 72 * HOUR, lat: 41.5, lon: 69.25, placeTime: T0 - 72 * HOUR },
    });
    if (down) w.feed = 503;
    await w.run(T0);
    w.feed = [];
    await w.run(T0 + HOUR);
    assert.ok(deleted(w).includes(33));
    assert.match(rest(w), /Возвращение не отмечено/);
    assert.ok(!w.telegram.calls.some((c) => c.payload.text?.startsWith(t("ru", "restSos"))));
  }
});

test("a new SOS after one that had ended: its message not sent, the post sends nobody to it", async () => {
  const no = { status: 502, body: { ok: false, description: "Bad Gateway" } };
  const w = world({ tg: { sendMessage: no } });
  const at = T0 - 90 * HOUR;
  patch(w, {
    contact: { time: T0 - 80 * HOUR, lat: 41.5, lon: 69.25, placeTime: T0 - 80 * HOUR },
    sos: { from: at, declared: at, since: at, mark: at, clear: at + HOUR, end: at + HOUR, toldEnd: at + HOUR, toldMark: at + HOUR, told: "gone" },
    tidy: { closedAt: T0 - 80 * HOUR, post: { id: 7, text: "x", pinned: true }, rest: { stop: T0 - 80 * HOUR } },
  });
  w.feed = [ev("9", T0, "Emergency initiated from device.", { emergency: "True" })];
  await w.run(T0);
  const post = sent(w, "editMessageText").filter((p) => p.message_id === 7).at(-1).text;
  assert.match(post, /SOS с inReach/);
  assert.doesNotMatch(post, /в сообщении бота/);
});

test("a trip that starts right after the clean-up keeps its device messages", async (context) => {
  const w = world();
  await trip(w);
  w.says("✅ Вернулся");
  await w.run(T0 + 5 * MIN);
  await w.run(T0 + 15 * MIN);
  await deviceMessage(w, context, T0 + 17 * MIN);
  const { ids } = JSON.parse([...w.kv.store].find(([k]) => k.startsWith("sent:"))[1]);
  for (let h = 0; h <= 47; h += 1) {
    w.feed.push(point(String(h + 2), T0 + 18 * MIN + h * HOUR));
    await w.run(T0 + 20 * MIN + h * HOUR);
  }
  for (const id of ids) assert.ok(!deleted(w).includes(id));
});

test("updated after a week of silence with an SOS open: the post still says SOS", async () => {
  const w = world({ tracking: { on: false, time: T0 - 200 * HOUR, gaveUp: true } });
  const at = T0 - 201 * HOUR;
  patch(w, { ...oldMap, contact: { time: T0 - 200 * HOUR }, sos: { from: at, declared: at, since: at, told: "sos" } });
  await w.run(T0);
  assert.match(sent(w, "editMessageText").filter((p) => p.message_id === 7).at(-1).text, /SOS с inReach/);
});

test("an SOS after «I'm back» holds everything until it is cancelled or «I'm back» is said again", async () => {
  const w = world();
  await trip(w);
  w.says("✅ Вернулся");
  await w.run(T0 + 5 * MIN);
  w.feed.push(ev("2", T0 + 8 * MIN, "Emergency initiated from device.", { emergency: "True" }));
  await w.run(T0 + 10 * MIN);
  await w.run(T0 + 30 * HOUR);
  assert.deepEqual(deleted(w), []);
  w.says("✅ Вернулся", 2);
  await w.run(T0 + 31 * HOUR);
  await w.run(T0 + 31 * HOUR + 10 * MIN);
  assert.ok(deleted(w).length > 0);
  assert.match(rest(w), /Сэм вернулся/);
});

test("an SOS whose cancel never came: a day after its last sign «I'm back» does clean", async () => {
  const w = world();
  await trip(w);
  w.feed.push(ev("2", T0 + 5 * MIN, "Emergency initiated from device.", { emergency: "True" }));
  await w.run(T0 + 5 * MIN);
  w.says("✅ Вернулся");
  await w.run(T0 + 6 * HOUR);
  await w.run(T0 + 23 * HOUR);
  assert.deepEqual(deleted(w), []);
  await w.run(T0 + 25 * HOUR);
  assert.ok(deleted(w).length > 0);
  assert.match(rest(w), /Сэм вернулся/);
});

test("«I'm back» while the feed is down: a point may be on its way, so the clean-up waits", async () => {
  const w = world();
  await trip(w);
  w.says("✅ Вернулся");
  w.feed = 503;
  await w.run(T0 + HOUR);
  w.says("✅ Вернулся", 2);
  await w.run(T0 + 2 * HOUR);
  const answers = w.owner().map((p) => p.text).filter((x) => /10 минут|Garmin сейчас не отвечает/.test(x));
  assert.match(answers.at(-1), /Garmin сейчас не отвечает/);
  assert.deepEqual(deleted(w), []);
  w.feed = [point("1", T0)];
  await w.run(T0 + 2 * HOUR + 5 * MIN);
  assert.ok(deleted(w).length > 0);
});

test("an SOS: the pinned post does not say that all is well", async () => {
  const w = world();
  await trip(w);
  w.says("✅ Вернулся");
  await w.run(T0 + HOUR);
  await w.run(T0 + HOUR + 10 * MIN);
  assert.match(rest(w), /тишина в этой группе — это нормально/);
  w.feed.push(ev("5", T0 + 5 * HOUR, "Emergency initiated from device.", { emergency: "True" }));
  await w.run(T0 + 5 * HOUR);
  const post = () => sent(w, "editMessageText").filter((p) => p.chat_id === GROUP).at(-1).text;
  assert.match(post(), /SOS/);
  assert.doesNotMatch(post(), /нормально|похода нет/);
  w.feed.push(ev("6", T0 + 6 * HOUR, "Emergency canceled from device."));
  await w.run(T0 + 6 * HOUR);
  assert.doesNotMatch(post(), /SOS/);
});

test("what came between «I'm back» and the clean-up goes too, a bit later", async (c) => {
  const w = world();
  await trip(w);
  w.says("✅ Вернулся");
  await w.run(T0 + HOUR);
  await deviceMessage(w, c, T0 + HOUR + 3 * MIN);
  await w.run(T0 + HOUR + 10 * MIN);
  const late = w.telegram.calls.filter((x) => x.method === "sendMessage" && /Ответить на устройство/.test(x.payload.text))[0].id;
  assert.ok(!deleted(w).includes(late), "the group has time to read it");
  await w.run(T0 + 49 * HOUR);
  assert.ok(deleted(w).includes(late));
});

test("a new point within ten minutes of «I'm back» keeps everything", async () => {
  const w = world();
  await trip(w);
  w.says("✅ Вернулся");
  await w.run(T0 + HOUR);
  w.feed.push(point("2", T0 + HOUR + 2 * MIN));
  await w.run(T0 + HOUR + 5 * MIN);
  await w.run(T0 + HOUR + 10 * MIN);
  await w.run(T0 + 3 * HOUR);
  assert.deepEqual(deleted(w), []);
  assert.ok(w.state().live);
});

test("«I'm back» after nothing says so and tells nobody; twice tells the group once", async () => {
  const w = world();
  await trip(w);
  w.says("✅ Вернулся");
  w.says("✅ Вернулся", 2);
  await w.run(T0 + HOUR);
  assert.equal(w.group().length, 1);
  await w.run(T0 + HOUR + 10 * MIN);
  w.says("✅ Вернулся", 3);
  await w.run(T0 + 3 * HOUR);
  assert.equal(w.group().length, 1);
  assert.equal(w.owner().at(-1).text, t("ru", "noPlanToClose"));
});

test("no «I'm back»: cleaned twelve hours after the stop, and the last place stays in the pinned post", async () => {
  const w = world();
  const map = await stopped(w);
  await w.run(T0 + 12 * HOUR);
  assert.deepEqual(deleted(w), []);
  await w.run(T0 + 13 * HOUR);
  assert.deepEqual(deleted(w), [map]);
  assert.match(rest(w), /похода нет/);
  assert.match(rest(w), /не отмечено/);
  assert.match(rest(w), /41\.50000, 69\.25000/);
  // «I'm back» said later takes the place away.
  w.says("✅ Вернулся");
  await w.run(T0 + 14 * HOUR);
  await w.run(T0 + 14 * HOUR + 10 * MIN);
  assert.match(rest(w), /Сэм вернулся/);
  assert.doesNotMatch(rest(w), /41\.5/);
});

test("cleaned overnight, tracking on again without a fix: the last place stays until the new map", async () => {
  const w = world();
  await stopped(w);
  await w.run(T0 + 13 * HOUR);
  w.feed.push(ev("3", T0 + 14 * HOUR, "Tracking turned on from device.", { fix: "False" }));
  await w.run(T0 + 14 * HOUR);
  assert.match(rest(w), /Поход идёт.*Карта появится.*41\.50000, 69\.25000/s);
  w.feed.push(point("4", T0 + 15 * HOUR));
  await w.run(T0 + 15 * HOUR);
  assert.match(rest(w), /на закреплённой карте/);
  assert.doesNotMatch(rest(w), /41\.5/);
});

test("a plan before the track: the post does not send anybody to a map that is not there", async () => {
  const w = world();
  await w.run(T0);
  w.says("Маршрут: А → Б\nВернусь: 20:00 13.12");
  await w.run(T0 + 5 * MIN);
  assert.match(rest(w), /Поход идёт.*Карта появится/s);
  assert.doesNotMatch(rest(w), /место/);
});

test("the last place is in the post before the map goes: no post, nothing is deleted", async () => {
  const w = world();
  await stopped(w);
  const real = w.telegram.impl;
  let down = true;
  w.wrap = (url, init) =>
    down && /похода нет/.test(init.body) ? Promise.resolve(new Response('{"ok":false}', { status: 502 })) : real(url, init);
  await w.run(T0 + 13 * HOUR);
  assert.deepEqual(deleted(w), []);
  down = false;
  await w.run(T0 + 13 * HOUR + 5 * MIN);
  assert.equal(deleted(w).length, 1);
});

test("nothing is cleaned while the plan, an alarm or an SOS is open, or the feed is down", async () => {
  const open = {
    plan: { plan: { name: "Сэм", start: T0, deadline: T0 + 90 * HOUR, every: null, lines: [] } },
    alarm: { tracking: { on: false, time: T0 + HOUR, id: "2", alerted: "silence", quietSince: T0 + 90 * HOUR, gaveUp: true } },
    sos: { sos: { from: T0 - HOUR, declared: T0 + 30 * MIN, since: T0 + 30 * MIN, told: "sos" } },
  };
  for (const [name, more] of Object.entries(open)) {
    const w = world();
    await stopped(w);
    patch(w, more);
    await w.run(T0 + 14 * HOUR);
    assert.deepEqual(deleted(w), [], name);
  }
  const w = world();
  await stopped(w);
  w.feed = 500;
  await w.run(T0 + 14 * HOUR);
  assert.deepEqual(deleted(w), [], "feed");
});

test("«I'm back» does not clean an SOS nobody cancelled; the owner is told", async () => {
  const w = world();
  await trip(w);
  w.feed.push(ev("2", T0 + 5 * MIN, "Emergency initiated from device.", { emergency: "True" }));
  await w.run(T0 + 5 * MIN);
  w.says("✅ Вернулся");
  await w.run(T0 + 10 * MIN);
  assert.match(w.owner().at(-1).text, /SOS/);
  await w.run(T0 + 30 * MIN);
  assert.deepEqual(deleted(w), []);
  w.feed.push(ev("3", T0 + 32 * MIN, "Emergency canceled from device."));
  await w.run(T0 + 35 * MIN);
  await w.run(T0 + 50 * MIN);
  assert.ok(deleted(w).length > 0);
});

test("an SOS of an earlier trip that Garmin never cancelled does not stop the clean-up", async () => {
  const w = world();
  await trip(w);
  patch(w, { sos: { from: T0 - 90 * HOUR, declared: T0 - 80 * HOUR, since: T0 - 80 * HOUR, told: "sos" } });
  w.says("✅ Вернулся");
  await w.run(T0 + HOUR);
  assert.match(w.owner().at(-1).text, /10 минут/);
  await w.run(T0 + HOUR + 10 * MIN);
  assert.ok(deleted(w).length > 0);
});

test("a map deleted by hand: its buttons are not asked for every minute", async () => {
  const gone = { status: 400, body: { ok: false, description: "Bad Request: message to edit not found" } };
  const w = world({ tracking: { on: true, time: T0 }, tg: { editMessageReplyMarkup: gone } });
  patch(w, { live: { messageId: 33, time: T0 }, livePins: [33], seen: T0 });
  for (let m = 1; m <= 5; m++) await w.run(T0 + m * MIN);
  assert.equal(sent(w, "editMessageReplyMarkup").length, 1);
});

test("the language of the buttons follows /lang", async () => {
  const w = world();
  await trip(w);
  w.says("/lang en");
  await w.run(T0 + 5 * MIN);
  assert.deepEqual(labels(sent(w, "editMessageReplyMarkup")[0]), [...t("en", "liveButtons"), t("en", "guideButton")]);
});

test("a stop and a start next morning: only the new map stays", async () => {
  const w = world();
  const first = await stopped(w);
  w.feed.push(ev("3", T0 + 9 * HOUR, "Tracking turned on from device."));
  await w.run(T0 + 9 * HOUR);
  await w.run(T0 + 9 * HOUR + MIN);
  assert.deepEqual(deleted(w), [first]);
  assert.notEqual(w.state().live.messageId, first);
});

test("a long trip: the map is renewed before Telegram forbids deleting it, silently", async () => {
  const w = world({ env: { LIVE_STOP_AFTER_MIN: "300" } });
  const first = await trip(w);
  for (let h = 3; h <= 33; h += 3) {
    w.feed.push(point(String(h), T0 + h * HOUR, { lat: String(41.5 + h / 100) }));
    await w.run(T0 + h * HOUR);
  }
  assert.equal(sent(w, "sendLocation").length, 2);
  assert.equal(sent(w, "sendLocation")[1].disable_notification, true);
  await w.run(T0 + 33 * HOUR + MIN);
  assert.deepEqual(deleted(w), [first]);
  assert.deepEqual(w.group(), []);
});

test("a long trip: a closed alarm goes before it is two days old, the device's messages stay", async (c) => {
  const w = world({ env: { LIVE_STOP_AFTER_MIN: "300" } });
  await trip(w);
  await deviceMessage(w, c, T0 + MIN);
  // The mail in the fixture was sent at 14:15.
  await w.run(T0 + 10 * HOUR);
  const call = (re) => w.telegram.calls.find((x) => x.method === "sendMessage" && re.test(x.payload.text));
  const alarm = call(/Давно нет сигнала/).id;
  for (let h = 11; h <= 56; h += 3) {
    w.feed.push(point(String(h), T0 + h * HOUR));
    await w.run(T0 + h * HOUR);
  }
  assert.ok(!deleted(w).includes(alarm), "46 hours old");
  await w.run(T0 + 57 * HOUR);
  assert.ok(deleted(w).includes(alarm));
  assert.ok(!deleted(w).includes(call(/Ответить на устройство/).id));
});

test("a deletion that failed is tried again; one Telegram refuses is not repeated for ever", async () => {
  const w = world({
    tg: {
      deleteMessages: [
        { status: 502, body: { ok: false, description: "Bad Gateway" } },
        { status: 400, body: { ok: false, description: "Bad Request: message can't be deleted" } },
      ],
      deleteMessage: [{ status: 400, body: { ok: false, description: "Bad Request: message can't be deleted" } }],
    },
  });
  await stopped(w);
  await w.run(T0 + 13 * HOUR);
  assert.equal(w.state().tidy.del.length, 1);
  await w.run(T0 + 13 * HOUR + MIN);
  assert.equal(w.state().tidy.del, undefined);
  const n = w.telegram.calls.length;
  await w.run(T0 + 13 * HOUR + 2 * MIN);
  assert.equal(w.telegram.calls.length, n);
  assert.doesNotMatch(logs.join("\n"), /41\.5|69\.25|Сэм/);
});

test("a mail whose id could not be kept is still delivered", async () => {
  const w = world();
  w.kv.put = async () => {
    throw new Error("KV down");
  };
  await worker.email(emailMessage(rawMail({ text: BODY_EN })), w.env, {}, w.impl);
  assert.equal(w.group().length, 1);
});
