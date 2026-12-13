// What an inReach message mail says, as plain text (2026, English account):
//
//   <the message typed or chosen on the device>
//
//   View the location or send a reply to <Name>:
//   https://inreachlink.com/<id>
//
//   <Name> sent this message from: Lat 48.996386 Lon 8.468849
//
//   Do not reply directly to this message.
//
//   This message was sent to you using the inReach two-way satellite ...
//
// Garmin translates the wording for accounts in other languages, so the parser
// leans on what does not change — the reply link and the two numbers — and
// reads the labels in English and Russian only as a first choice.

const LABELED = /(?:Lat|Шир(?:ота)?)\.?:?\s*(-?\d{1,2}(?:\.\d+)?)\s*,?\s*(?:Lon|Long|Долг(?:ота)?)\.?:?\s*(-?\d{1,3}(?:\.\d+)?)/i;
const BARE_PAIR = /(-?\d{1,2}\.\d{4,})\s*,?\s+(-?\d{1,3}\.\d{4,})/;
// The reply page Garmin builds for every message: short inreachlink.com links
// today, explore.garmin.com/textmessage links on older accounts.
const REPLY_LINK =
  /https:\/\/(?:inreachlink\.com\/[A-Za-z0-9]+|(?:[a-z]+\.)?explore\.garmin\.com\/textmessage\/txtmsg\?[A-Za-z0-9=&%._-]+)/;
const BOILERPLATE = /^(View the location|Do not reply|This message was sent|Посмотреть|Не отвечайте|Это сообщение)/i;
const SUBJECT_NAME = /(?:inReach message from|from|от)\s+(.+)$/i;
const TEXT_LIMIT = 2000;

export function parseInreach(body, subject = "") {
  const text = String(body || "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n");

  const coords = findCoordinates(text);
  const replyMatch = text.match(REPLY_LINK);
  const replyUrl = replyMatch ? replyMatch[0] : null;

  return {
    message: messageText(lines, replyUrl, coords),
    lat: coords ? coords.lat : null,
    lon: coords ? coords.lon : null,
    replyUrl,
    name: senderName(subject),
  };
}

export function findCoordinates(text) {
  for (const re of [LABELED, BARE_PAIR]) {
    const m = String(text || "").match(re);
    if (!m) continue;
    const lat = Number(m[1]);
    const lon = Number(m[2]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    // No GPS fix yet: some devices report the null island.
    if (lat === 0 && lon === 0) return null;
    return { lat, lon, index: m.index };
  }
  return null;
}

// The message is what comes before Garmin's own lines: before the line that
// introduces the reply link, or else before the coordinates, or else before
// the first known boilerplate line.
function messageText(lines, replyUrl, coords) {
  let end = lines.length;
  const linkLine = replyUrl ? lines.findIndex((l) => l.includes(replyUrl)) : -1;
  if (linkLine >= 0) {
    end = linkLine;
    const prev = lastNonEmpty(lines, linkLine - 1);
    if (prev >= 0 && lines[prev].trim().endsWith(":")) end = prev;
  } else if (coords) {
    let offset = 0;
    for (let i = 0; i < lines.length; i++) {
      if (offset + lines[i].length >= coords.index) {
        end = i;
        break;
      }
      offset += lines[i].length + 1;
    }
  }
  const boiler = lines.findIndex((l) => BOILERPLATE.test(l.trim()));
  if (boiler >= 0 && boiler < end) end = boiler;
  return lines.slice(0, end).join("\n").trim().slice(0, TEXT_LIMIT);
}

function lastNonEmpty(lines, from) {
  for (let i = from; i >= 0; i--) if (lines[i].trim()) return i;
  return -1;
}

function senderName(subject) {
  const m = String(subject || "").trim().match(SUBJECT_NAME);
  return m ? m[1].trim().slice(0, 64) : "";
}
