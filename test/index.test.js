import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import worker, { htmlToText } from "../src/index.js";
import { mailKey } from "../src/scheduled.js";
import { BODY_EN, BODY_INVITE, ENV, emailMessage, fakeKV, fakeTelegram, rawMail } from "./fixtures.js";

let logs;
const realLog = console.log;
beforeEach(() => {
  logs = [];
  console.log = (...a) => logs.push(a.join(" "));
});
afterEach(() => {
  console.log = realLog;
});

test("a Garmin mail reaches the chat as a message and a pin", async () => {
  const tg = fakeTelegram();
  const msg = emailMessage(rawMail());
  await worker.email(msg, ENV, {}, tg.impl);
  assert.deepEqual(msg.rejected, []);
  assert.deepEqual(
    tg.calls.map((c) => c.method),
    ["sendMessage", "sendLocation"],
  );
  assert.match(tg.calls[0].payload.text, /На перевале, всё хорошо/);
  assert.match(tg.calls[0].payload.text, /13 дек\.?,? 14:15/);
});

test("the logs say what happened, never the text or the position", async () => {
  const tg = fakeTelegram();
  await worker.email(emailMessage(rawMail()), ENV, {}, tg.impl);
  const all = logs.join("\n");
  assert.match(all, /delivered \(dmarc pass\): text=yes position=yes pin=yes reply-link=yes/);
  assert.doesNotMatch(all, /перевал|42\.12|70\.65|inreachlink/);
});

test("a forged mail is refused and nothing is sent", async () => {
  const tg = fakeTelegram();
  const msg = emailMessage(
    rawMail({ auth: ["mx.cloudflare.net; dkim=none; spf=fail; dmarc=fail header.from=garmin.com"] }),
  );
  await worker.email(msg, ENV, {}, tg.impl);
  assert.equal(msg.rejected.length, 1);
  assert.equal(tg.calls.length, 0);
  assert.match(logs.join("\n"), /refused: not authenticated/);
});

test("mail from another sender is refused", async () => {
  const tg = fakeTelegram();
  const msg = emailMessage(rawMail({ from: "spam@example.com" }));
  await worker.email(msg, ENV, {}, tg.impl);
  assert.equal(msg.rejected.length, 1);
  assert.equal(tg.calls.length, 0);
});

test("ALLOWED_SENDERS falls back to Garmin's address", async () => {
  const tg = fakeTelegram();
  const msg = emailMessage(rawMail());
  await worker.email(msg, { ...ENV, ALLOWED_SENDERS: undefined }, {}, tg.impl);
  assert.deepEqual(msg.rejected, []);
  assert.equal(tg.calls.length, 2);
});

test("missing secrets throw (temporary failure), nothing is refused", async () => {
  const msg = emailMessage(rawMail());
  await assert.rejects(worker.email(msg, { ...ENV, TELEGRAM_BOT_TOKEN: "" }, {}, fakeTelegram().impl), /not configured/);
  assert.deepEqual(msg.rejected, []);
});

test("Telegram down: the handler throws so Garmin delivers again later", async () => {
  const tg = fakeTelegram({ sendMessage: { status: 502, body: { ok: false, description: "Bad Gateway" } } });
  const msg = emailMessage(rawMail());
  await assert.rejects(worker.email(msg, ENV, {}, tg.impl), /502/);
  assert.deepEqual(msg.rejected, []);
});

test("an HTML-only mail is read through htmlToText", async () => {
  const tg = fakeTelegram();
  const html =
    "<p>Hello from the top</p><p>View the location or send a reply to X:<br><a href=\"https://inreachlink.com/Q1\">https://inreachlink.com/Q1</a></p><p>X sent this message from: Lat 42.5 Lon 70.5</p>";
  const raw = rawMail({ body: html }).replace("text/plain", "text/html");
  await worker.email(emailMessage(raw), ENV, {}, tg.impl);
  assert.match(tg.calls[0].payload.text, /Hello from the top/);
  assert.match(tg.calls[0].payload.text, /inreachlink\.com\/Q1/);
  assert.equal(tg.calls[1].payload.latitude, 42.5);
});

test("htmlToText keeps lines and decodes entities", () => {
  assert.equal(htmlToText("<style>p{}</style><p>a &amp; b</p><p>c&nbsp;d</p>"), "a & b\nc d");
});

const MAIL_TIME = Date.parse("2026-12-13T09:15:00Z");

test("a MapShare invitation reaches the chat without the code, the link or Garmin's lines", async () => {
  const tg = fakeTelegram();
  const kv = fakeKV({ state: JSON.stringify({ live: { messageId: 7, time: 1 } }) });
  await worker.email(emailMessage(rawMail({ body: BODY_INVITE, subject: "Follow my trip" })), { ...ENV, STATE: kv }, {}, tg.impl);
  assert.deepEqual(
    tg.calls.map((c) => c.method),
    ["sendMessage"],
  );
  const lines = tg.calls[0].payload.text.split("\n");
  assert.equal(lines.length, 4);
  assert.equal(lines[0], "<b>inReach · Test Hiker</b>");
  assert.equal(lines[1], "<blockquote>Выхожу на маршрут!</blockquote>");
  assert.match(lines[2], /^Отправлено 13 дек/);
  assert.equal(lines[3], "📍 Где сейчас — смотрите живую геопозицию в этом чате.");
  assert.match(logs.join("\n"), /position=no pin=no reply-link=no owner=unset mapshare-invite$/m);
  assert.doesNotMatch(logs.join("\n"), /made-up-code|TESTMAP|маршрут/);
});

test("without a live location the invitation does not point to one", async () => {
  const tg = fakeTelegram();
  await worker.email(emailMessage(rawMail({ body: BODY_INVITE })), { ...ENV, STATE: fakeKV() }, {}, tg.impl);
  assert.doesNotMatch(tg.calls[0].payload.text, /геопозици|Координат/);
});

test("an invitation counts as a paid message even with a check-in's text", async () => {
  const kv = fakeKV();
  const env = { ...ENV, STATE: kv, CHECKIN_TEXTS: "I'm starting my trip." };
  const body = BODY_INVITE.replace("Выхожу на маршрут!", "I'm starting my trip.");
  await worker.email(emailMessage(rawMail({ body })), env, {}, fakeTelegram().impl);
  assert.deepEqual(JSON.parse(kv.store.get(mailKey(MAIL_TIME))), { message: 1, checkin: 0 });
});

test("the access code is hidden in a mail of an unknown shape, in the plain-text fallback too", async () => {
  const tg = fakeTelegram({
    sendMessage: [{ status: 400, body: { ok: false, description: "Bad Request: can't parse entities" } }],
  });
  const body = "Something new from Garmin\n\nPasswort: made-up-code\n";
  await worker.email(emailMessage(rawMail({ body })), { ...ENV, MAPSHARE_PASSWORD: "made-up-code" }, {}, tg.impl);
  assert.equal(tg.calls.length, 2);
  for (const c of tg.calls) {
    assert.match(c.payload.text, /Passwort: •••/);
    assert.doesNotMatch(c.payload.text, /made-up-code/);
  }
});

test("a check-in whose text contains the access code is still a free check-in", async () => {
  const kv = fakeKV();
  const env = { ...ENV, STATE: kv, MAPSHARE_PASSWORD: "everything", CHECKIN_TEXTS: "I'm checking in. Everything is OK.|All is everything" };
  const tg = fakeTelegram();
  const body = BODY_EN.replace("На перевале, всё хорошо", "All is everything");
  await worker.email(emailMessage(rawMail({ body })), env, {}, tg.impl);
  const [, counts] = [...kv.store].find(([k]) => k.startsWith("mail:"));
  assert.deepEqual(JSON.parse(counts), { message: 0, checkin: 1 });
  assert.doesNotMatch(JSON.stringify(tg.calls), /everything/);
});
