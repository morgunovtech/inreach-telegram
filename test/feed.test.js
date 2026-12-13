import assert from "node:assert/strict";
import { test } from "node:test";

import { classify, feedDate, feedUrl, fetchFeed, isTrackingOff, parseKml } from "../src/feed.js";
import { kml, placemark } from "./fixtures.js";

test("dates go to the feed as UTC minutes with a z", () => {
  assert.equal(feedDate(Date.UTC(2026, 11, 1, 6, 19, 42)), "2026-12-01T06:19z");
  assert.equal(
    feedUrl("ABC 1", Date.UTC(2026, 11, 1)),
    "https://share.garmin.com/feed/share/ABC%201?d1=2026-12-01T00%3A00z",
  );
  assert.match(feedUrl("A", 0, Date.UTC(2026, 0, 2)), /d2=2026-01-02T00%3A00z$/);
});

test("placemarks become events, sorted, the track line skipped", () => {
  const xml = kml([
    placemark({ id: "2", when: "2026-12-13T10:10:00Z", event: "Tracking message received." }),
    placemark({ id: "1", when: "2026-12-13T10:00:00Z", event: "Text message received.", text: "a &amp; b" }),
  ]);
  const events = parseKml(xml);
  assert.deepEqual(
    events.map((e) => [e.id, e.event]),
    [
      ["1", "Text message received."],
      ["2", "Tracking message received."],
    ],
  );
  assert.equal(events[0].lat, 41.5);
  assert.equal(events[0].lon, 69.25);
  assert.equal(events[0].fix, true);
  assert.equal(events[0].emergency, false);
  assert.equal(events[0].time, Date.UTC(2026, 11, 13, 10, 0));
});

test("a point without a GPS fix or with odd values is kept but marked", () => {
  const [e] = parseKml(
    kml([placemark({ id: "7", when: "2026-12-13T10:00:00Z", fix: "False", lat: "n/a", lon: "" })]),
  );
  assert.equal(e.fix, false);
  assert.equal(e.lat, null);
  assert.equal(e.lon, null);
});

test("entities and CDATA in values are decoded", () => {
  const xml = kml([
    placemark({ id: "<![CDATA[9]]>", when: "2026-12-13T10:00:00Z", event: "Msg to shared map received&#46;" }),
  ]);
  const [e] = parseKml(xml);
  assert.equal(e.id, "9");
  assert.equal(e.event, "Msg to shared map received.");
});

test("a placemark without a usable time is skipped", () => {
  assert.deepEqual(parseKml(kml([placemark({ id: "1", when: "never" })])), []);
  assert.deepEqual(parseKml("not xml at all"), []);
});

test("event types map to what they cost", () => {
  assert.equal(classify("Tracking message received."), "track");
  assert.equal(classify("Tracking Message Received"), "track");
  assert.equal(classify("Location received"), "track");
  assert.equal(classify("Text message received."), "message");
  assert.equal(classify("Msg to shared map received"), "message");
  assert.equal(classify("Reference point message received"), "message");
  assert.equal(classify("Text quick message received"), "checkin");
  assert.equal(classify("Quick Text to MapShare received."), "checkin");
  assert.equal(classify("Tracking turned on from device."), "free");
  assert.equal(classify("Tracking interval received."), "free");
  assert.equal(classify("Waypoint/navigation received"), "free");
  assert.equal(classify("Something new"), "unknown");
  assert.equal(isTrackingOff("Tracking turned off from device."), true);
  assert.equal(isTrackingOff("Tracking turned on from device."), false);
});

test("the feed is read with the map's access code as Basic auth", async () => {
  let seen;
  const impl = async (url, init) => {
    seen = { url, init };
    return new Response(kml([placemark({ id: "1", when: "2026-12-13T10:00:00Z" })]), { status: 200 });
  };
  const events = await fetchFeed({ MAPSHARE_NAME: "MAP", MAPSHARE_PASSWORD: "s3cret" }, Date.UTC(2026, 11, 1), impl);
  assert.equal(events.length, 1);
  assert.match(seen.url, /^https:\/\/share\.garmin\.com\/feed\/share\/MAP\?d1=/);
  assert.equal(seen.init.headers.Authorization, `Basic ${btoa("inreach:s3cret")}`);
});

test("a refused feed throws with the status only", async () => {
  const impl = async () => new Response("no", { status: 401 });
  await assert.rejects(fetchFeed({ MAPSHARE_NAME: "SECRETMAP" }, 0, impl), (err) => {
    assert.equal(err.message, "feed: HTTP 401");
    assert.equal(err.status, 401);
    return true;
  });
});

test("a text message with one of the owner's check-in texts is a free check-in", async () => {
  const { checkinTexts, kindOf } = await import("../src/feed.js");
  const texts = checkinTexts({ CHECKIN_TEXTS: "I'm checking in. Everything is OK.|I'm ending my trip." });
  const ev = (text) => ({ event: "Text message received.", text });
  assert.equal(kindOf(ev("i'm  checking in. everything is ok."), texts), "checkin");
  assert.equal(kindOf(ev("I'm checking in; everything is okay."), texts), "message"); // a quick text
  assert.equal(kindOf({ event: "Tracking message received.", text: "I'm ending my trip." }, texts), "track");
  assert.deepEqual(checkinTexts({}), []);
});
