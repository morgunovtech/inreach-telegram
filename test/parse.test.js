import assert from "node:assert/strict";
import { test } from "node:test";

import { findCoordinates, parseInreach } from "../src/parse.js";
import { BODY_EN } from "./fixtures.js";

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
