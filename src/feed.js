// The MapShare KML feed: Garmin's documented way to poll an inReach account's
// points («About inReach KML Feeds» on support.garmin.com). One request per
// cron run; the map's password goes as HTTP Basic auth.
//
// Workers have no DOMParser, and the feed is flat and machine-made: each event
// is a <Placemark> with a <TimeStamp> and <ExtendedData>. The last Placemark
// is the track line (no TimeStamp) and is skipped.

export const FEED_BASE = "https://share.garmin.com/feed/share/";
// A run that waits for Garmin holds up the alarms and the owner's messages.
const PATIENCE = 20_000;

// d1/d2 are UTC, to the minute: 2012-10-16T06:19z.
export function feedDate(ms) {
  return new Date(ms).toISOString().slice(0, 16) + "z";
}

export function feedUrl(name, fromMs, toMs) {
  const q = new URLSearchParams({ d1: feedDate(fromMs) });
  if (toMs !== undefined) q.set("d2", feedDate(toMs));
  return `${FEED_BASE}${encodeURIComponent(name)}?${q}`;
}

export class FeedError extends Error {
  constructor(status) {
    // The status alone: the URL carries the map's name.
    super(`feed: HTTP ${status}`);
    this.status = status;
  }
}

export async function fetchFeed(env, fromMs, fetchImpl = fetch, toMs = undefined) {
  const headers = { Accept: "application/vnd.google-earth.kml+xml, application/xml" };
  if (env.MAPSHARE_PASSWORD) {
    // Garmin checks the password only; the user name may be anything.
    headers.Authorization = `Basic ${btoa(`inreach:${env.MAPSHARE_PASSWORD}`)}`;
  }
  const signal = AbortSignal.timeout(PATIENCE);
  const res = await fetchImpl(feedUrl(env.MAPSHARE_NAME, fromMs, toMs), { headers, signal });
  if (!res.ok) throw new FeedError(res.status);
  const body = await res.text();
  // A sign-in or maintenance page with a 200, or a cut answer, is not «no new
  // points»: the alarm would take it for the device's silence.
  if (!isKml(body)) throw new Error("feed: HTTP 200, not a KML");
  return parseKml(body);
}

const isKml = (body) => /<(?:\w+:)?kml\b/.test(body) && /(?:<\/(?:\w+:)?kml|<(?:\w+:)?kml\b[^<>]*\/)>\s*$/.test(body);

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function unxml(s) {
  return String(s)
    .replace(/^\s*<!\[CDATA\[([\s\S]*)\]\]>\s*$/, "$1")
    .replace(/&(amp|lt|gt|quot|apos);|&#(\d+);|&#x([0-9a-f]+);/gi, (m, name, dec, hex) => {
      if (name) return ENTITIES[name.toLowerCase()];
      const code = dec ? Number(dec) : Number.parseInt(hex, 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : m;
    })
    .trim();
}

export function parseKml(xml) {
  const out = [];
  for (const [, body] of String(xml).matchAll(/<Placemark\b[^>]*>([\s\S]*?)<\/Placemark>/g)) {
    const when = /<TimeStamp>\s*<when>([^<]+)<\/when>/.exec(body);
    if (!when) continue;
    const time = Date.parse(unxml(when[1]));
    if (Number.isNaN(time)) continue;
    const data = {};
    for (const [, name, value] of body.matchAll(/<Data\s+name="([^"]+)"\s*>\s*<value>([\s\S]*?)<\/value>/g)) {
      data[name] = unxml(value);
    }
    const lat = Number.parseFloat(data.Latitude);
    const lon = Number.parseFloat(data.Longitude);
    out.push({
      id: data.Id || String(time),
      time,
      event: data.Event || "",
      lat: Number.isFinite(lat) ? lat : null,
      lon: Number.isFinite(lon) ? lon : null,
      fix: !/^false$/i.test(data["Valid GPS Fix"] || ""),
      emergency: /^true$/i.test(data["In Emergency"] || ""),
      // Kept only to tell a check-in from a typed text; never logged or stored.
      text: data.Text || "",
    });
  }
  return out.sort(inOrder);
}

// «Tracking turned on» and «turned off»: the owner pressed the button.
export const isToggle = (event) => /^tracking turned (on|off)/i.test(String(event).trim());

// Garmin's ids grow. Another kind of id says nothing about the order.
export function byId(a, b) {
  if (!/^\d+$/.test(a || "") || !/^\d+$/.test(b || "")) return 0;
  return a.length - b.length || (a < b ? -1 : Number(a > b));
}

// The device stamps events in steps of 15 seconds, so Stop and Start pressed
// one after the other carry one time: the id decides. A last point sent with
// the stop goes before it.
function inOrder(a, b) {
  return a.time - b.time || isToggle(a.event) - isToggle(b.event) || byId(a.id, b.id);
}

// What each event costs on the plan. Event names from Garmin's table «Event
// Log Types»; matched loosely (case, trailing dot) because the feed has been
// seen with both «Tracking message received» and «Tracking Message Received.».
//   track   — a track point, billed per point
//   message — a text message, counted against the included ones
//   checkin — a check-in (preset) message, free
//   free    — tracking on/off/interval, waypoints, test, SOS events
export function classify(event) {
  const e = String(event).toLowerCase().replace(/[.\s]+$/, "");
  if (e === "tracking message received") return "track";
  if (e === "location received") return "track"; // a reply to a MapShare «Locate»
  if (e === "text quick message received" || e === "quick text to mapshare received") return "checkin";
  if (
    e === "text message received" ||
    e === "msg to shared map received" ||
    e === "reference point message received" ||
    e === "append mapshare to txt msg code received"
  ) {
    return "message";
  }
  if (
    /^tracking (turned|interval)|^waypoint\/navigation|^test message|^emergency/.test(e)
  ) {
    return "free";
  }
  return "unknown";
}

const norm = (s) => String(s).toLowerCase().replace(/\s+/g, " ").trim();

// The owner's check-in texts, «|»-separated in CHECKIN_TEXTS: a «text message»
// whose text is one of them is a check-in sent as text (the feed and the mail
// cannot always tell them apart), so it is free.
export function checkinTexts(env) {
  return String(env.CHECKIN_TEXTS || "")
    .split("|")
    .map(norm)
    .filter(Boolean);
}

// A mail's text is a check-in when it is one of the owner's check-in texts
// (Garmin does not let them be edited).
export function isCheckinText(text, texts) {
  return texts.includes(norm(text || ""));
}

export function kindOf(e, texts) {
  const kind = classify(e.event);
  return kind === "message" && texts.includes(norm(e.text)) ? "checkin" : kind;
}

export function isTrackingOff(event) {
  return /^tracking turned off/i.test(String(event).trim());
}

// Whether an event says tracking is on or off; null for events that say
// nothing about it (a text after «tracking turned off» does not turn it on).
export function trackingState(event) {
  if (isTrackingOff(event)) return "off";
  if (classify(event) === "track" || /^tracking (turned on|interval)/i.test(String(event).trim())) return "on";
  return null;
}
