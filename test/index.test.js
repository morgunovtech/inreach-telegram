import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import worker, { htmlToText } from "../src/index.js";
import { ENV, emailMessage, fakeTelegram, rawMail } from "./fixtures.js";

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
