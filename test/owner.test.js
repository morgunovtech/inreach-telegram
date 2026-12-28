import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import worker from "../src/index.js";
import { HEARD_KEY, STATE_KEY, mailKey, runCron } from "../src/scheduled.js";
import { BODY_EN, BODY_INVITE, ENV, emailMessage, fakeKV, fakeTelegram, kml, rawMail } from "./fixtures.js";

let logs;
const realLog = console.log;
beforeEach(() => {
  logs = [];
  console.log = (...a) => logs.push(a.join(" "));
});
afterEach(() => {
  console.log = realLog;
});

const OWNER = "Test Hiker";
const MAIL_TIME = Date.parse("2026-12-13T09:15:00Z");
const MIN = 60_000;

// Garmin's own mail, signed as always, from another person's device.
const otherMail = (options = {}) =>
  rawMail({
    subject: "inReach message from Other Walker",
    body: BODY_EN.replaceAll("Test Hiker", "Other Walker"),
    ...options,
  });

async function send(raw, env = {}) {
  const tg = fakeTelegram();
  const kv = fakeKV();
  const msg = emailMessage(raw);
  await worker.email(msg, { ...ENV, STATE: kv, OWNER_NAME: OWNER, ...env }, {}, tg.impl);
  return { calls: tg.calls, kv, rejected: msg.rejected };
}

test("a mail from another device is not a sign of life and not on the owner's bill", async () => {
  const { kv } = await send(otherMail());
  assert.equal(kv.store.has(HEARD_KEY), false);
  assert.equal(kv.store.has(mailKey(MAIL_TIME)), false);
});

test("a mail from another device comes marked, with its text and without a map pin", async () => {
  const { calls, rejected } = await send(otherMail());
  assert.deepEqual(rejected, []);
  assert.deepEqual(
    calls.map((c) => c.method),
    ["sendMessage"],
  );
  const lines = calls[0].payload.text.split("\n");
  assert.match(lines[0], /^⚠️ <b>Возможно, это чужой прибор\.<\/b>/);
  assert.match(calls[0].payload.text, /inReach · Other Walker/);
  assert.match(calls[0].payload.text, /На перевале, всё хорошо/);
});

// The group's silence alerts one minute after the mails, with contact due half
// an hour before them.
async function alertsAfter(raws) {
  const plan = { name: "Сэм", route: "Чимган", ifSilent: "", every: 120 * MIN, by: null, deadline: MAIL_TIME + 600 * MIN, start: MAIL_TIME - 180 * MIN };
  const kv = fakeKV({ [STATE_KEY]: JSON.stringify({ month: "2026-12", fullAt: MAIL_TIME, ids: {}, plan }) });
  const env = { ...ENV, STATE: kv, OWNER_NAME: OWNER, MAPSHARE_NAME: "TESTMAP", SILENCE_GRACE_MIN: "30" };
  const tg = fakeTelegram();
  const impl = async (url, init) => (url.startsWith("https://share.garmin.com/") ? new Response(kml([])) : tg.impl(url, init));
  for (const raw of raws) await worker.email(emailMessage(raw), env, {}, impl);
  await runCron(env, MAIL_TIME + MIN, impl);
  return tg.calls.filter((c) => /не выходит на связь/.test(c.payload.text || "")).length;
}

test("a mail from another device does not put off the silence alert, the owner's does", async () => {
  assert.equal(await alertsAfter([]), 1);
  assert.equal(await alertsAfter([rawMail()]), 0);
  assert.equal(await alertsAfter([otherMail()]), 1);
});

test("the owner's mail is delivered in full, whatever the case and the spaces in the setting", async () => {
  const { calls, kv } = await send(rawMail(), { OWNER_NAME: "  test   HIKER " });
  assert.deepEqual(
    calls.map((c) => c.method),
    ["sendMessage", "sendLocation"],
  );
  assert.doesNotMatch(calls[0].payload.text, /⚠️/);
  assert.equal(JSON.parse(kv.store.get(HEARD_KEY)).time, MAIL_TIME);
  assert.deepEqual(JSON.parse(kv.store.get(mailKey(MAIL_TIME))), { message: 1, checkin: 0 });
});

test("a name that only contains the owner's is another name", async () => {
  const { kv } = await send(otherMail({ subject: "inReach message from Test Hiker Junior" }));
  assert.equal(kv.store.has(HEARD_KEY), false);
});

test("a mail without a sender's name is delivered marked, not dropped", async () => {
  const { calls, kv, rejected } = await send(rawMail({ subject: "Hello" }));
  assert.deepEqual(rejected, []);
  assert.match(calls[0].payload.text, /⚠️[\s\S]*На перевале, всё хорошо/);
  assert.equal(kv.store.has(HEARD_KEY), false);
});

test("the name typed in the text does not make a mail the owner's", async () => {
  const body = BODY_EN.replaceAll("Test Hiker", "Other Walker").replace("На перевале, всё хорошо", "inReach message from Test Hiker");
  const { kv } = await send(otherMail({ body }));
  assert.equal(kv.store.has(HEARD_KEY), false);
});

test("the owner's MapShare invitation is recognised by the name in it", async () => {
  const { calls, kv } = await send(rawMail({ body: BODY_INVITE, subject: "Follow my trip" }));
  assert.doesNotMatch(calls[0].payload.text, /⚠️/);
  assert.ok(kv.store.has(HEARD_KEY));
});

test("the owner's name with the map's access code in it is still recognised", async () => {
  const { kv } = await send(rawMail(), { MAPSHARE_PASSWORD: "Hiker" });
  assert.ok(kv.store.has(HEARD_KEY));
});

test("without OWNER_NAME every mail Garmin signed is taken as the owner's, and the log says so", async () => {
  for (const OWNER_NAME of [undefined, "", "  "]) {
    const { calls, kv } = await send(otherMail(), { OWNER_NAME });
    assert.equal(calls.length, 2);
    assert.doesNotMatch(calls[0].payload.text, /⚠️/);
    assert.ok(kv.store.has(HEARD_KEY));
    assert.match(logs.at(-1), / owner=unset$/);
  }
});

test("the log says whether the sender is the owner, never a name", async () => {
  await send(rawMail());
  assert.match(logs.at(-1), / owner=yes$/);
  await send(otherMail());
  assert.match(logs.at(-1), /^delivered .* pin=no .* owner=no$/);
  assert.doesNotMatch(logs.join("\n"), /Hiker|Walker/i);
});

test("Telegram down: another device's mail is kept for a retry too", async () => {
  const tg = fakeTelegram({ sendMessage: { status: 502, body: { ok: false, description: "Bad Gateway" } } });
  await assert.rejects(worker.email(emailMessage(otherMail()), { ...ENV, OWNER_NAME: OWNER }, {}, tg.impl), /502/);
});
