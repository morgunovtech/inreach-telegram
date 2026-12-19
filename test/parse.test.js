import assert from "node:assert/strict";
import { test } from "node:test";

import { findCoordinates, hideSecret, parseInreach } from "../src/parse.js";
import { BODY_EN, BODY_INVITE } from "./fixtures.js";

test("reads text, position, reply link and name from Garmin's English mail", () => {
  const p = parseInreach(BODY_EN, "inReach message from Test Hiker");
  assert.equal(p.message, "На перевале, всё хорошо");
  assert.equal(p.lat, 42.123456);
  assert.equal(p.lon, 70.654321);
  assert.equal(p.replyUrl, "https://inreachlink.com/AbC123x");
  assert.equal(p.name, "Test Hiker");
});

test("keeps a multi-line message whole", () => {
  const body = BODY_EN.replace("На перевале, всё хорошо", "Строка 1\nСтрока 2");
  assert.equal(parseInreach(body).message, "Строка 1\nСтрока 2");
});

test("a location-only mail has no text", () => {
  const body = BODY_EN.replace("На перевале, всё хорошо\n\n", "");
  const p = parseInreach(body);
  assert.equal(p.message, "");
  assert.equal(p.lat, 42.123456);
});

test("negative coordinates (southern and western hemispheres)", () => {
  const p = parseInreach("Hi\n\nX sent this message from: Lat -33.868800 Lon -151.209300\n");
  assert.equal(p.lat, -33.8688);
  assert.equal(p.lon, -151.2093);
  assert.equal(p.message, "Hi");
});

test("Russian labels", () => {
  const p = parseInreach("Привет\n\nОтправлено из: Широта 41.311081 Долгота 69.240562\n");
  assert.equal(p.lat, 41.311081);
  assert.equal(p.lon, 69.240562);
  assert.equal(p.message, "Привет");
});

test("unknown wording: the bare pair of numbers is still found", () => {
  const p = parseInreach(
    "Salom\n\nJavob berish:\nhttps://inreachlink.com/Zz9\n\nX: 41.311081, 69.240562\n",
    "",
  );
  assert.equal(p.lat, 41.311081);
  assert.equal(p.lon, 69.240562);
  assert.equal(p.message, "Salom");
  assert.equal(p.replyUrl, "https://inreachlink.com/Zz9");
});

test("no position: lat and lon are null, text kept", () => {
  const p = parseInreach("Только текст\n\nDo not reply directly to this message.\n");
  assert.equal(p.lat, null);
  assert.equal(p.lon, null);
  assert.equal(p.message, "Только текст");
});

test("0,0 means no GPS fix", () => {
  assert.equal(findCoordinates("Lat 0.000000 Lon 0.000000"), null);
});

test("out-of-range numbers are not a position", () => {
  assert.equal(findCoordinates("Lat 95.1 Lon 10.0"), null);
  assert.equal(findCoordinates("version 1.23456 build 99.12345"), findCoordinates("x"));
});

test("older explore.garmin.com reply links are recognised", () => {
  const body =
    "Ok\n\nView the location or send a reply to X:\nhttps://explore.garmin.com/textmessage/txtmsg?extId=abc-123&adr=me%40sat.example\n\nX sent this message from: Lat 1.5 Lon 2.5\n";
  const p = parseInreach(body);
  assert.equal(p.replyUrl, "https://explore.garmin.com/textmessage/txtmsg?extId=abc-123&adr=me%40sat.example");
  assert.equal(p.message, "Ok");
});

test("a link typed in the message is not taken for the reply link", () => {
  const p = parseInreach("see https://evil.example/x\n\nLat 1.5 Lon 2.5\n");
  assert.equal(p.replyUrl, null);
  assert.equal(p.message, "see https://evil.example/x");
});

test("Windows line endings", () => {
  const p = parseInreach(BODY_EN.replace(/\n/g, "\r\n"));
  assert.equal(p.message, "На перевале, всё хорошо");
  assert.equal(p.replyUrl, "https://inreachlink.com/AbC123x");
});

test("coordinates typed in the message do not move the pin", () => {
  const body = BODY_EN.replace("На перевале, всё хорошо", "My old waypoint: Lat 1.5 Lon 2.5");
  const p = parseInreach(body);
  assert.equal(p.lat, 42.123456);
  assert.equal(p.lon, 70.654321);
  assert.equal(p.message, "My old waypoint: Lat 1.5 Lon 2.5");
});

test("a reply link typed in the message is kept, the footer's one is used", () => {
  const body = BODY_EN.replace("На перевале, всё хорошо", "Previous message: https://inreachlink.com/Old123");
  const p = parseInreach(body);
  assert.equal(p.replyUrl, "https://inreachlink.com/AbC123x");
  assert.equal(p.message, "Previous message: https://inreachlink.com/Old123");
});

test("a message that starts like Garmin's boilerplate is kept", () => {
  const body = BODY_EN.replace("На перевале, всё хорошо", "Do not reply until tomorrow");
  assert.equal(parseInreach(body).message, "Do not reply until tomorrow");
  assert.equal(
    parseInreach("Do not reply until tomorrow\n\nDo not reply directly to this message.\n").message,
    "Do not reply until tomorrow",
  );
});

test("the real 2026 mail: reply link with - and _ in the id", () => {
  const body =
    "I'm checking in; everything is okay.\n\nView the location or send a reply to Sam:\nhttps://inreachlink.com/gAb_12-xYz\n\nSam sent this message from: Lat 41.3 Lon 69.3\n\nDo not reply directly to this message.\n";
  const p = parseInreach(body, "inReach message from Sam");
  assert.equal(p.message, "I'm checking in; everything is okay.");
  assert.equal(p.replyUrl, "https://inreachlink.com/gAb_12-xYz");
  assert.equal(p.lat, 41.3);
  assert.equal(p.name, "Sam");
});

test("a MapShare invitation keeps only the typed text and the name", () => {
  assert.deepEqual(parseInreach(BODY_INVITE, "Follow my trip"), {
    message: "Выхожу на маршрут!",
    lat: null,
    lon: null,
    replyUrl: null,
    name: "Test Hiker",
    invite: true,
  });
  assert.equal(parseInreach(BODY_INVITE.replace(/\n/g, "\r\n")).message, "Выхожу на маршрут!");
});

test("an invitation without a typed text has none", () => {
  const p = parseInreach(BODY_INVITE.replace("Выхожу на маршрут!\n\n", ""));
  assert.equal(p.invite, true);
  assert.equal(p.message, "");
});

test("an invitation to a map without an access code keeps the whole text", () => {
  const p = parseInreach(
    BODY_INVITE.replace("Password: made-up-code\n\n", "").replace("Выхожу на маршрут!", "Сбор: 15:00\n\nДо вечера"),
  );
  assert.equal(p.message, "Сбор: 15:00\n\nДо вечера");
});

test("coordinates typed in an invitation stay text", () => {
  const p = parseInreach(BODY_INVITE.replace("Выхожу на маршрут!", "Старт 42.123456, 70.654321"));
  assert.equal(p.message, "Старт 42.123456, 70.654321");
  assert.equal(p.lat, null);
});

test("an invitation in another wording is still recognised by the brand and the link", () => {
  const p = parseInreach(
    BODY_INVITE.replace("Test Hiker is sharing their location at the MapShare website:", "Test Hiker делится местом на сайте MapShare:"),
    "inReach message from Test Hiker",
  );
  assert.equal(p.invite, true);
  assert.equal(p.name, "Test Hiker");
  assert.equal(p.message, "Выхожу на маршрут!");
});

test("a MapShare link typed in an ordinary message is not an invitation", () => {
  const typed = "My MapShare: https://share.garmin.com/TESTMAP";
  const p = parseInreach(BODY_EN.replace("На перевале, всё хорошо", typed));
  assert.equal(p.invite, false);
  assert.equal(p.message, typed);
  assert.equal(p.lat, 42.123456);
});

test("a typed text that starts with «To learn more» is kept", () => {
  const p = parseInreach("Ok\n\nTo learn more about the route call Ann\n\nDo not reply directly to this message.\n");
  assert.equal(p.message, "Ok\n\nTo learn more about the route call Ann");
});

test("hideSecret hides the access code wherever it stands, whatever is in it", () => {
  assert.equal(hideSecret("Passwort: a.b$c(1", "a.b$c(1"), "Passwort: •••");
  assert.equal(hideSecret("код код1 кодекс", "код"), "••• •••1 •••екс");
  assert.equal(hideSecret("a.b axb", "a.b"), "••• axb");
  assert.equal(hideSecret("text", undefined), "text");
});

test("an invitation in an unknown language hides the code without MAPSHARE_PASSWORD", () => {
  const body = BODY_INVITE.replace("Test Hiker is sharing their location at the", "Test Hiker teilt den Standort:");
  for (const label of ["Passwort:", "Mot de passe :"]) {
    const p = parseInreach(body.replace("Password:", label));
    assert.equal(p.invite, true);
    assert.equal(p.message, `${label} •••\n\nВыхожу на маршрут!`);
  }
  assert.equal(parseInreach(BODY_INVITE.replace("Password:", "Password :")).message, "Выхожу на маршрут!");
});

test("the code is hidden before the text is cut, and in the name", () => {
  const code = "made-up-code";
  const p = parseInreach(`${"x".repeat(1992)} ${code}\n`, `MapShare access from Test Hiker, password ${code}`, code);
  assert.ok(p.message.endsWith("x •••"));
  assert.equal(p.name, "Test Hiker, password •••");
  const long = parseInreach("Hi\n", `from ${"y".repeat(55)} ${code}`, code);
  assert.doesNotMatch(long.name, /made/);
});

test("a reply link typed in an invitation does not bring its code back", () => {
  for (const typed of ["Previous message: https://inreachlink.com/Old123", "Was here:\nhttps://inreachlink.com/Old123"]) {
    const p = parseInreach(BODY_INVITE.replace("Выхожу на маршрут!", typed));
    assert.equal(p.invite, true);
    assert.equal(p.message, typed);
    assert.equal(p.replyUrl, null);
  }
});

test("a typed text that reads like Garmin's closing lines stays in the invitation", () => {
  for (const typed of ["Do not reply until tomorrow", "Do not reply until tomorrow\n\nBack at 9"]) {
    assert.equal(parseInreach(BODY_INVITE.replace("Выхожу на маршрут!", typed)).message, typed);
  }
});

test("the code under a full-width colon or on the next line is hidden too", () => {
  const body = BODY_INVITE.replace("Test Hiker is sharing their location at the MapShare website:", "位置 MapShare：");
  for (const line of ["パスワード：made-up-code", "Passwort:\nmade-up-code"]) {
    const p = parseInreach(body.replace("Password: made-up-code", line));
    assert.equal(p.invite, true);
    assert.doesNotMatch(p.message, /made-up-code/);
    assert.match(p.message, /Выхожу на маршрут!$/);
  }
  assert.equal(parseInreach(BODY_INVITE.replace("Password: made", "Password:\nmade")).message, "Выхожу на маршрут!");
});

test("a reply link typed on its own line does not open an invitation in another language", () => {
  const head = "Test Hiker teilt den Standort auf MapShare:";
  for (const label of ["Passwort:", "Пароль:", "Code :"]) {
    for (const typed of ["https://inreachlink.com/Old123", "Früher:\nhttps://inreachlink.com/Old123", "https://inreachlink.com/Old123\nLat 41.5 Lon 69.2"]) {
      const p = parseInreach(
        BODY_INVITE.replace("Test Hiker is sharing their location at the MapShare website:", head)
          .replace("Password:", label)
          .replace("Выхожу на маршрут!", typed),
      );
      assert.equal(p.invite, true);
      assert.doesNotMatch(p.message, /made-up-code|share\.garmin/);
      assert.ok(p.message.endsWith(typed));
    }
  }
});

test("a message that opens with the map's link stays a message, also without a GPS fix", () => {
  const typed = "My MapShare: https://share.garmin.com/TESTMAP\nСбор: 15:00";
  const p = parseInreach(BODY_EN.replace("На перевале, всё хорошо", typed));
  assert.equal(p.invite, false);
  assert.equal(p.lat, 42.123456);
  const noFix = parseInreach("My MapShare: https://share.garmin.com/TESTMAP\n\nReply to Test:\nhttps://inreachlink.com/Abc\n");
  assert.equal(noFix.invite, false);
  assert.equal(noFix.replyUrl, "https://inreachlink.com/Abc");
});
