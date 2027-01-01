import assert from "node:assert/strict";
import { test } from "node:test";

import { defang, deliver, esc, formatMessage, formatTime, sendFile } from "../src/telegram.js";
import { ENV, fakeTelegram } from "./fixtures.js";

const PARSED = {
  message: "На перевале <b>",
  lat: 42.123456,
  lon: 70.654321,
  replyUrl: "https://inreachlink.com/AbC123x",
  name: "Test Hiker",
};
const WHEN = { date: new Date("2026-12-13T09:15:00Z"), timeZone: "Asia/Tashkent" };

test("esc escapes markup and cuts direction marks", () => {
  assert.equal(esc('a<b>&"c"\u202ed'), "a&lt;b&gt;&amp;&quot;c&quot;d");
});

test("defang breaks links in foreign text", () => {
  assert.equal(defang("go https://evil.example/x now"), "go hxxps://evil[.]example/x now");
});

test("time is shown in the configured zone", () => {
  assert.match(formatTime(WHEN.date, "Asia/Tashkent"), /14:15/);
  assert.match(formatTime(WHEN.date, "Not/AZone"), /09:15.*UTC/);
});

test("the message has text, time, coordinates, map links and the reply link", () => {
  const html = formatMessage(PARSED, WHEN);
  assert.match(html, /<b>inReach · Test Hiker<\/b>/);
  assert.match(html, /<blockquote>На перевале &lt;b&gt;<\/blockquote>/);
  assert.match(html, /14:15/);
  assert.match(html, /<code>42\.12346, 70\.65432<\/code>/);
  assert.match(html, /google\.com\/maps\/search\/\?api=1&amp;query=42\.12346,70\.65432/);
  assert.match(html, /yandex\.ru\/maps\/\?pt=70\.65432,42\.12346/);
  assert.match(html, /openstreetmap\.org/);
  assert.match(html, /<a href="https:\/\/inreachlink\.com\/AbC123x">Ответить на устройство<\/a>/);
});

test("without position or text the message says so", () => {
  const html = formatMessage({ message: "", lat: null, lon: null, replyUrl: null, name: "" }, WHEN);
  assert.match(html, /<b>inReach<\/b>/);
  assert.match(html, /Без текста/);
  assert.match(html, /Координат в письме нет/);
  assert.doesNotMatch(html, /Ответить/);
});

test("deliver sends the message, then a silent pin replying to it", async () => {
  const tg = fakeTelegram();
  const r = await deliver(PARSED, WHEN, ENV, tg.impl);
  assert.equal(r.pin, true);
  assert.deepEqual(
    tg.calls.map((c) => c.method),
    ["sendMessage", "sendLocation"],
  );
  assert.equal(tg.calls[0].url, "https://api.telegram.org/bot123:TEST/sendMessage");
  assert.equal(tg.calls[0].payload.chat_id, "-100123");
  assert.equal(tg.calls[0].payload.parse_mode, "HTML");
  assert.deepEqual(tg.calls[0].payload.link_preview_options, { is_disabled: true });
  assert.equal(tg.calls[1].payload.latitude, 42.123456);
  assert.equal(tg.calls[1].payload.disable_notification, true);
  assert.equal(tg.calls[1].payload.reply_parameters.message_id, 100);
});

test("no position, no pin", async () => {
  const tg = fakeTelegram();
  const r = await deliver({ ...PARSED, lat: null, lon: null }, WHEN, ENV, tg.impl);
  assert.equal(r.pin, false);
  assert.equal(tg.calls.length, 1);
});

test("a 400 on the HTML message falls back to plain text", async () => {
  const tg = fakeTelegram({
    sendMessage: [{ status: 400, body: { ok: false, description: "Bad Request: can't parse entities" } }],
  });
  await deliver(PARSED, WHEN, ENV, tg.impl);
  assert.equal(tg.calls[1].method, "sendMessage");
  assert.equal(tg.calls[1].payload.parse_mode, undefined);
  assert.match(tg.calls[1].payload.text, /На перевале <b>/);
  assert.match(tg.calls[1].payload.text, /Ответить на устройство: https:\/\/inreachlink\.com\/AbC123x/);
  assert.match(tg.calls[1].payload.text, /Google Maps: https:\/\/www\.google\.com\/maps\/search\/\?api=1&query=/);
});

test("a 429 or 5xx on the message throws, so Garmin retries the mail", async () => {
  const tg = fakeTelegram({ sendMessage: { status: 429, body: { ok: false, description: "Too Many Requests" } } });
  await assert.rejects(deliver(PARSED, WHEN, ENV, tg.impl), /telegram sendMessage: 429 Too Many Requests/);
});

test("a network error on the message throws", async () => {
  const tg = fakeTelegram({ sendMessage: new TypeError("fetch failed") });
  await assert.rejects(deliver(PARSED, WHEN, ENV, tg.impl), /fetch failed/);
});

test("a failed pin does not throw (the text would come twice)", async () => {
  const tg = fakeTelegram({ sendLocation: { status: 500, body: { ok: false, description: "Internal" } } });
  const r = await deliver(PARSED, WHEN, ENV, tg.impl);
  assert.equal(r.pin, false);
});

test("the error message never carries the token", async () => {
  const tg = fakeTelegram({ sendMessage: { status: 403, body: { ok: false, description: "Forbidden" } } });
  await assert.rejects(deliver(PARSED, WHEN, ENV, tg.impl), (err) => !err.message.includes("123:TEST"));
});

test("defang sees through direction marks inside a scheme", () => {
  assert.equal(defang("htt\u202eps://evil.example/x"), "hxxps://evil[.]example/x");
});

test("a link in the sender's name is defanged too", () => {
  const html = formatMessage(
    { message: "", lat: null, lon: null, replyUrl: null, name: "https://evil.example" },
    { date: new Date(0), timeZone: "UTC" },
  );
  assert.ok(html.includes("hxxps://evil[.]example"));
  assert.ok(!html.includes("https://evil.example"));
});

test("defang breaks a bare host too: Telegram makes a link of it without a scheme", () => {
  assert.equal(defang("go to evil.com/login now"), "go to evil[.]com/login now");
  assert.equal(defang("www.evil.example"), "www[.]evil[.]example");
  assert.equal(defang("write me at someone@evil.com"), "write me at someone@evil[.]com");
  assert.equal(defang("сайт пример.рф"), "сайт пример[.]рф");
  assert.equal(defang("Ok.Camp at the lake"), "Ok[.]Camp at the lake");
});

test("defang leaves numbers, coordinates and sentences alone", () => {
  for (const s of ["Camp at 3.5km, ETA 18.00", "42.123456, 70.654321", "I'm checking in. Everything is OK.", "e.g. tea", "v1.2 ok"]) {
    assert.equal(defang(s), s);
  }
});

test("a bare host in the text is not clickable in the message", () => {
  const html = formatMessage({ ...PARSED, message: "see evil.com/x" }, WHEN);
  assert.match(html, /<blockquote>see evil\[\.\]com\/x<\/blockquote>/);
});

test("a file goes out as a document with its name, its text and a caption", async () => {
  const tg = fakeTelegram();
  const file = { chatId: 111, name: "inreach.gpx", type: "application/gpx+xml", text: "<gpx>é</gpx>", caption: "<b>Trip</b>" };
  const sent = await sendFile(ENV, file, tg.impl);
  assert.equal(sent.message_id, 100);
  const [c] = tg.calls;
  assert.equal(c.method, "sendDocument");
  assert.equal(c.payload.chat_id, "111");
  assert.equal(c.payload.caption, "<b>Trip</b>");
  assert.equal(c.payload.parse_mode, "HTML");
  assert.deepEqual(c.payload.document, { name: "inreach.gpx", type: "application/gpx+xml", text: "<gpx>é</gpx>" });
});

test("a refused file is an error with Telegram's status and without the token", async () => {
  for (const status of [400, 429, 500]) {
    const tg = fakeTelegram({ sendDocument: { status, body: { ok: false, description: "no" } } });
    const file = { chatId: 111, name: "a.gpx", type: "application/gpx+xml", text: "x", caption: "" };
    await assert.rejects(sendFile(ENV, file, tg.impl), (err) => {
      assert.equal(err.status, status);
      assert.equal(err.description, "no");
      assert.ok(!err.message.includes(ENV.TELEGRAM_BOT_TOKEN));
      return true;
    });
  }
});
