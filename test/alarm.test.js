// A loud alarm comes again until somebody in the group presses «I see it».
import assert from "node:assert/strict";
import { test } from "node:test";

import { remind } from "../src/alarm.js";
import { t } from "../src/i18n.js";
import { ENV } from "./fixtures.js";
import { HOUR, MIN, OWNER, T0, captureLogs, ev, off, point, setup } from "./world.js";

const logs = captureLogs();
const GROUP = ENV.TELEGRAM_CHAT_ID;
const ALARM = T0 + 5 * HOUR;
const world = (o = {}) => setup({ all: true, tracking: { on: true, time: T0 }, ...o });
const calls = (w, method) => w.telegram.calls.filter((c) => c.method === method);
const sends = (w) => calls(w, "sendMessage").filter((c) => c.payload.chat_id === GROUP);
const alarms = (w) => sends(w).filter((c) => /^🔴 <b>(?!SOS с inReach\.<)/u.test(c.payload.text));
const reminders = (w) => sends(w).filter((c) => c.payload.text.startsWith("🔔"));
const markups = (w) => calls(w, "editMessageReplyMarkup").map((c) => c.payload);
const labels = (p) => (p.reply_markup?.inline_keyboard || []).flat().map((b) => b.text);
const deleted = (w) => [
  ...calls(w, "deleteMessages").flatMap((c) => c.payload.message_ids),
  ...calls(w, "deleteMessage").map((c) => c.payload.message_id),
];
const presses = (w, id, { name = "Аня", chat = GROUP, data = "seen" } = {}) =>
  w.inbox.push({
    update_id: 500 + w.inbox.length + id,
    callback_query: {
      id: `q${id}`,
      from: { id: 222, first_name: name },
      message: { message_id: id, chat: { id: Number(chat), type: "group" } },
      data,
    },
  });
const plan = (extra = {}) => ({
  name: "Сэм",
  route: "Чимган",
  ifSilent: "",
  every: null,
  by: null,
  start: T0,
  deadline: T0 + 2 * HOUR,
  alerted: false,
  deadlineAlerted: false,
  ...extra,
});

// The track went silent and the group has been told.
async function alarmed(o) {
  const w = world(o);
  w.feed = [point("1", T0)];
  await w.run(T0);
  await w.run(ALARM);
  assert.equal(alarms(w).length, 1);
  return w;
}

test("the alarm has one button and says what it is for", async () => {
  const w = await alarmed();
  const [{ payload }] = alarms(w);
  assert.deepEqual(labels(payload), [t("ru", "btnSeen")]);
  assert.equal(payload.disable_notification, false);
  assert.ok(payload.text.endsWith(t("ru", "alarmSeen", "15 мин")));
});

test("nobody pressed: a loud reminder every 15 minutes, one at a time, as an answer to the alarm", async () => {
  const w = await alarmed();
  const [alarm] = alarms(w);
  await w.run(ALARM + 14 * MIN);
  assert.equal(reminders(w).length, 0);
  await w.run(ALARM + 15 * MIN);
  await w.run(ALARM + 16 * MIN);
  const [first] = reminders(w);
  assert.equal(reminders(w).length, 1);
  assert.equal(first.payload.disable_notification, false);
  assert.equal(first.payload.reply_parameters.message_id, alarm.id);
  assert.deepEqual(labels(first.payload), [t("ru", "btnSeen")]);
  assert.deepEqual(deleted(w).filter((id) => id === first.id), []);
  await w.run(ALARM + 30 * MIN);
  assert.equal(reminders(w).length, 2);
  assert.ok(deleted(w).includes(first.id));
  assert.ok(!deleted(w).includes(reminders(w)[1].id));
  assert.ok(!deleted(w).includes(alarm.id));
  assert.equal(alarms(w).length, 1);
});

test("a press ends the reminders, and the alarm shows who saw it", async () => {
  const w = await alarmed();
  const [alarm] = alarms(w);
  await w.run(ALARM + 15 * MIN);
  const [first] = reminders(w);
  presses(w, first.id);
  presses(w, first.id, { name: "Борис" });
  await w.run(ALARM + 16 * MIN);
  assert.ok(deleted(w).includes(first.id));
  const [edit, ...more] = markups(w).filter((p) => p.message_id === alarm.id);
  assert.deepEqual(labels(edit), [t("ru", "seenBy", "Аня")]);
  assert.deepEqual(more, []);
  assert.ok(calls(w, "answerCallbackQuery").length >= 1);
  for (let m = 30; m <= 180; m += 15) await w.run(ALARM + m * MIN);
  assert.equal(reminders(w).length, 1);
  // The name is the group's business only.
  assert.doesNotMatch(JSON.stringify(w.state()) + logs.join("\n"), /Аня|Борис/);
});

test("a press on the alarm itself before the first reminder", async () => {
  const w = await alarmed();
  presses(w, alarms(w)[0].id);
  await w.run(ALARM + 1 * MIN);
  await w.run(ALARM + 15 * MIN);
  assert.equal(reminders(w).length, 0);
  assert.equal(w.state().ring, undefined);
});

test("only a press of this button in this group counts", async () => {
  const w = await alarmed();
  const { id } = alarms(w)[0];
  presses(w, id, { chat: "-100999" });
  presses(w, id, { data: "other" });
  w.inbox.push({ update_id: 900, callback_query: { id: "q", from: { id: 222 }, data: "seen" } });
  await w.run(ALARM + 15 * MIN);
  assert.equal(reminders(w).length, 1);
  assert.equal(markups(w).filter((p) => p.message_id === id).length, 0);
});

test("contact is back: no more reminders, the button and the reminder go", async () => {
  const w = await alarmed();
  const [alarm] = alarms(w);
  await w.run(ALARM + 15 * MIN);
  w.feed.push(point("2", ALARM + 19 * MIN));
  await w.run(ALARM + 20 * MIN);
  await w.run(ALARM + 35 * MIN);
  assert.equal(reminders(w).length, 1);
  assert.ok(deleted(w).includes(reminders(w)[0].id));
  assert.deepEqual(labels(markups(w).filter((p) => p.message_id === alarm.id).at(-1)), []);
  assert.equal(w.state().ring, undefined);
});

test("«I'm back» ends it, also over an SOS nobody cancelled", async () => {
  const w = world();
  w.feed = [ev("1", T0, "Emergency initiated from device.", { emergency: "True" })];
  await w.run(T0);
  const [sos] = alarms(w);
  assert.deepEqual(labels(sos.payload), [t("ru", "btnSeen")]);
  await w.run(T0 + 15 * MIN);
  assert.equal(reminders(w).length, 1);
  w.says(t("ru", "btnBack"), 600);
  await w.run(T0 + 16 * MIN);
  for (let m = 30; m <= 90; m += 15) await w.run(T0 + m * MIN);
  assert.equal(reminders(w).length, 1);
});

test("the cancel of an SOS ends it", async () => {
  const w = world();
  w.feed = [ev("1", T0, "Emergency initiated from device.", { emergency: "True" })];
  await w.run(T0);
  w.feed.push(ev("2", T0 + 4 * MIN, "Emergency canceled from device."));
  for (let m = 5; m <= 60; m += 5) await w.run(T0 + m * MIN);
  assert.equal(reminders(w).length, 0);
  assert.equal(w.state().ring, undefined);
});

test("a second alarm is not covered by the press on the first", async () => {
  const w = world({ plan: plan({ deadline: ALARM + 1 * HOUR }) });
  w.feed = [point("1", T0)];
  await w.run(T0);
  await w.run(ALARM);
  presses(w, alarms(w)[0].id);
  await w.run(ALARM + 5 * MIN);
  const late = ALARM + HOUR + 31 * MIN;
  await w.run(late);
  assert.equal(alarms(w).length, 2);
  await w.run(late + 15 * MIN);
  assert.equal(reminders(w).length, 1);
  assert.equal(reminders(w)[0].payload.reply_parameters.message_id, alarms(w)[1].id);
});

test("an alarm that was seen does not keep the next one's reminders going after that one is over", async () => {
  const w = world({ plan: plan({ deadline: T0 + HOUR }) });
  w.feed = [point("1", T0)];
  await w.run(T0);
  await w.run(T0 + HOUR + 31 * MIN); // the return time has passed
  presses(w, alarms(w)[0].id);
  await w.run(T0 + 2 * HOUR);
  await w.run(ALARM); // and now the track is silent too
  assert.equal(alarms(w).length, 2);
  w.feed.push(point("2", ALARM + 4 * MIN));
  for (let m = 5; m <= 60; m += 5) await w.run(ALARM + m * MIN);
  assert.equal(reminders(w).length, 0);
});

test("after a day without an answer the reminders stop and the last one goes; the alarm's button still works", async () => {
  const w = await alarmed();
  for (let m = 15; m <= 26 * 60; m += 15) await w.run(ALARM + m * MIN);
  const n = reminders(w).length;
  assert.equal(n, 95);
  for (const r of reminders(w)) assert.ok(deleted(w).includes(r.id));
  presses(w, alarms(w)[0].id);
  await w.run(ALARM + 27 * HOUR);
  assert.deepEqual(labels(markups(w).filter((p) => p.message_id === alarms(w)[0].id).at(-1)), [t("ru", "seenBy", "Аня")]);
  assert.equal(reminders(w).length, n);
});

test("a reminder Telegram did not take is tried again, and the one before it stays", async () => {
  const w = await alarmed();
  await w.run(ALARM + 15 * MIN);
  const [first] = reminders(w);
  const real = w.telegram.impl;
  let down = true;
  w.wrap = (url, init) =>
    down && url.endsWith("/sendMessage") ? Promise.resolve(new Response('{"ok":false}', { status: 502 })) : real(url, init);
  await w.run(ALARM + 30 * MIN);
  assert.ok(!deleted(w).includes(first.id));
  down = false;
  await w.run(ALARM + 31 * MIN);
  assert.equal(reminders(w).length, 2);
  assert.ok(deleted(w).includes(first.id));
});

test("«I'm back» ends also an SOS that came late, after the trip was over", async () => {
  const w = await alarmed();
  w.says(t("ru", "btnBack"), 600);
  await w.run(ALARM + 1 * MIN);
  await w.run(ALARM + 12 * MIN); // the group is cleaned
  w.feed.push(ev("5", ALARM - 10 * MIN, "Emergency initiated from device.", { emergency: "True" }));
  await w.run(ALARM + 15 * MIN);
  assert.equal(alarms(w).length, 2);
  w.says(t("ru", "btnBack"), 601);
  for (let m = 16; m <= 90; m++) await w.run(ALARM + m * MIN);
  assert.equal(reminders(w).length, 0);
});

test("«I'm back» said again ends an SOS the feed no longer shows", async () => {
  const w = await alarmed();
  w.says(t("ru", "btnBack"), 600);
  w.feed.push(
    ev("5", ALARM - 10 * MIN, "Emergency initiated from device.", { emergency: "True" }),
    ev("6", ALARM - 5 * MIN, "Text message received."),
  );
  await w.run(ALARM + 5 * MIN);
  assert.equal(alarms(w).length, 2);
  w.says(t("ru", "btnBack"), 601);
  for (let m = 6; m <= 90; m++) await w.run(ALARM + m * MIN);
  assert.equal(reminders(w).length, 0);
});

test("a name is never cut in the middle of an emoji", async () => {
  const w = await alarmed();
  presses(w, alarms(w)[0].id, { name: `${"а".repeat(31)}🏔🏔` });
  await w.run(ALARM + 1 * MIN);
  assert.deepEqual(labels(markups(w).at(-1)), [t("ru", "seenBy", `${"а".repeat(31)}🏔`)]);
});

test("many presses while Telegram takes no edits: one try a run", async () => {
  const w = await alarmed();
  const real = w.telegram.impl;
  let tries = 0;
  w.wrap = (url, init) => {
    if (!url.endsWith("/editMessageReplyMarkup")) return real(url, init);
    tries++;
    return Promise.resolve(new Response('{"ok":false}', { status: 429 }));
  };
  for (let i = 0; i < 60; i++) presses(w, alarms(w)[0].id);
  await w.run(ALARM + 1 * MIN);
  assert.equal(tries, 1);
});

test("Telegram refuses the name itself: the button says that it was seen", async () => {
  const w = await alarmed();
  const [alarm] = alarms(w);
  const real = w.telegram.impl;
  w.wrap = (url, init) =>
    url.endsWith("/editMessageReplyMarkup") && init.body.includes("Аня")
      ? Promise.resolve(new Response('{"ok":false,"description":"BUTTON_TEXT_INVALID"}', { status: 400 }))
      : real(url, init);
  presses(w, alarm.id, { name: "Аня" });
  await w.run(ALARM + 1 * MIN);
  await w.run(ALARM + 2 * MIN);
  assert.deepEqual(labels(markups(w).filter((p) => p.message_id === alarm.id).at(-1)), [t("ru", "seenPlain")]);
  assert.equal(w.state().ring, undefined);
});

test("an alarm a day old is not brought back by a newer one that has ended", async () => {
  const state = {
    tracking: { alerted: "silence" },
    plan: undefined,
    ring: { alarms: [{ id: 10, key: "track", at: ALARM }, { id: 20, key: "deadline", at: ALARM + 25 * HOUR }], at: ALARM + 25 * HOUR },
  };
  const sent = [];
  const impl = async (url, init) => {
    sent.push([url.split("/").pop(), JSON.parse(init.body)]);
    return Response.json({ ok: true, result: { message_id: 30 } });
  };
  assert.equal(await remind(state, ENV, ALARM + 26 * HOUR, impl), true);
  assert.deepEqual(sent.map(([m]) => m), ["editMessageReplyMarkup"]);
  assert.deepEqual(state.ring.alarms.map((a) => a.id), [10]);
});

test("the name could not be shown and nobody presses again: the button says that it was seen", async () => {
  const w = await alarmed();
  const [alarm] = alarms(w);
  const real = w.telegram.impl;
  let down = true;
  w.wrap = (url, init) =>
    down && url.endsWith("/editMessageReplyMarkup") ? Promise.resolve(new Response('{"ok":false}', { status: 502 })) : real(url, init);
  presses(w, alarm.id);
  await w.run(ALARM + 1 * MIN);
  await w.run(ALARM + 2 * MIN);
  down = false;
  await w.run(ALARM + 3 * MIN);
  assert.deepEqual(labels(markups(w).filter((p) => p.message_id === alarm.id).at(-1)), [t("ru", "seenPlain")]);
  assert.equal(w.state().ring, undefined);
});

test("the name could not be shown: the reminders end all the same, and a new press shows it", async () => {
  const w = await alarmed();
  const [alarm] = alarms(w);
  const real = w.telegram.impl;
  let down = true;
  w.wrap = (url, init) =>
    down && url.endsWith("/editMessageReplyMarkup") ? Promise.resolve(new Response('{"ok":false}', { status: 502 })) : real(url, init);
  presses(w, alarm.id);
  await w.run(ALARM + 1 * MIN);
  await w.run(ALARM + 15 * MIN);
  assert.equal(reminders(w).length, 0);
  down = false;
  presses(w, alarm.id);
  await w.run(ALARM + 16 * MIN);
  assert.deepEqual(labels(markups(w).filter((p) => p.message_id === alarm.id).at(-1)), [t("ru", "seenBy", "Аня")]);
});

test("a button Telegram does not take must not cost the group its alarm", async () => {
  const bad = { status: 400, body: { ok: false, description: "Bad Request: BUTTON_DATA_INVALID" } };
  const w = world();
  w.feed = [point("1", T0)];
  await w.run(T0);
  const real = w.telegram.impl;
  w.wrap = (url, init) =>
    /BUTTON|seen/.test(init.body) ? Promise.resolve(new Response(JSON.stringify(bad.body), { status: 400 })) : real(url, init);
  await w.run(ALARM);
  const [alarm] = alarms(w);
  assert.equal(alarm.payload.reply_markup, undefined);
  assert.ok(alarm.payload.text.endsWith(t("ru", "notSos")));
  // Nobody could stop the reminders, so there are none.
  await w.run(ALARM + 15 * MIN);
  assert.equal(reminders(w).length, 0);
});

test("ALARM_REPEAT_MIN: another interval, and 0 is the alarm of before, once and without a button", async () => {
  const w = await alarmed({ env: { ALARM_REPEAT_MIN: "40" } });
  await w.run(ALARM + 39 * MIN);
  assert.equal(reminders(w).length, 0);
  await w.run(ALARM + 40 * MIN);
  assert.equal(reminders(w).length, 1);
  const x = await alarmed({ env: { ALARM_REPEAT_MIN: "0" } });
  await x.run(ALARM + 60 * MIN);
  assert.equal(alarms(x)[0].payload.reply_markup, undefined);
  assert.ok(alarms(x)[0].payload.text.endsWith(t("ru", "notSos")));
  assert.equal(reminders(x).length, 0);
});

test("what is no alarm has no button and never comes again", async () => {
  const w = world({ plan: plan({ deadline: T0 + 100 * HOUR }) });
  w.feed = [point("1", T0)];
  await w.run(T0);
  w.feed = 500; // the feed is down: the bot cannot check, which it says quietly
  for (let m = 5; m <= 7 * 60; m += 5) await w.run(T0 + m * MIN);
  assert.ok(sends(w).some((c) => c.payload.text.startsWith("⚠️")));
  assert.ok(sends(w).every((c) => !c.payload.reply_markup));
  assert.equal(reminders(w).length, 0);
});

test("after the trip nothing of it is left: the alarm and the last reminder go", async () => {
  const w = await alarmed();
  await w.run(ALARM + 15 * MIN);
  w.feed.push(off("2", ALARM + 16 * MIN));
  w.says(t("ru", "btnBack"), 700);
  await w.run(ALARM + 20 * MIN);
  await w.run(ALARM + 35 * MIN);
  const gone = deleted(w);
  for (const c of [...alarms(w), ...reminders(w)]) assert.ok(gone.includes(c.id), c.payload.text.slice(0, 20));
});

test("a minute with an open alarm and nothing to do writes nothing", async () => {
  const w = await alarmed();
  const puts = w.kv.puts;
  for (let m = 1; m < 5; m++) await w.run(ALARM + m * MIN);
  assert.equal(w.kv.puts, puts);
});

test("the bot asks Telegram for presses too", async () => {
  const w = world();
  const asked = [];
  const real = w.impl;
  w.impl = (url, init) => {
    if (url.endsWith("/getUpdates")) asked.push(...JSON.parse(init.body).allowed_updates);
    return real(url, init);
  };
  await w.run(T0);
  assert.deepEqual(asked, ["message", "callback_query"]);
  assert.ok(OWNER);
});
