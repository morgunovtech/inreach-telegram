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

// A MapShare invitation (Tracking → Share With on the device) is another mail:
// no reply link, no position, and the map's access code in plain text.
//
//   <Name> is sharing their location at the MapShare website:  https://share.garmin.com/<map>
//
//   Password: <access code>
//
//   <the text typed for the invitation>
//
//   Do not reply directly to this message.
//
//   To learn more about MapShare and the inReach two-way satellite ...

// In a message mail Garmin's lines always come after the typed text, so every anchor is taken
// from the end: the last reply link, the last pair of numbers. A link, a pair
// of coordinates or a "Do not reply…" typed into the message itself stays part
// of the message and never moves the pin or the reply link.
const LABELED = /(?:Lat|Шир(?:ота)?)\.?:?\s*(-?\d{1,2}(?:\.\d+)?)\s*,?\s*(?:Lon|Long|Долг(?:ота)?)\.?:?\s*(-?\d{1,3}(?:\.\d+)?)/gi;
const BARE_PAIR = /(-?\d{1,2}\.\d{4,})\s*,?\s+(-?\d{1,3}\.\d{4,})/g;
// The reply page Garmin builds for every message: short inreachlink.com links
// today, explore.garmin.com/textmessage links on older accounts.
const REPLY_LINK =
  /https:\/\/(?:inreachlink\.com\/[A-Za-z0-9_-]+|(?:[a-z]+\.)?explore\.garmin\.com\/textmessage\/txtmsg\?[A-Za-z0-9=&%._-]+)/g;
const BOILERPLATE =
  /^(View the location|Do not reply|This message was sent|To learn more about (?:MapShare|(?:the )?inReach)|Посмотреть|Не отвечайте|Это сообщение)/i;
// The invitation's first line: the brand name and the link stay the same in
// every language, the words around them may not.
const INVITE = /^\s*[^\n]{0,200}MapShare[^\n]{0,200}[:：]\s*(?:https:\/\/share\.garmin\.com\/[\w-]+\s*)+/i;
const INVITE_PASSWORD = /^\s*(?:Password|Passcode|Access code|Пароль|Код доступа)[ \t]*[:：][ \t]*\n?[^\n]*/i;
// The same line under a label the parser does not know («Passwort:»).
const INVITE_LABELED = /^(\s*[^\n:：]{1,40}[:：])[ \t]*\n?[^\n]+/;
const INVITE_NAME = /^\s*(.{1,64}?) is sharing /i;
const NO_REPLY = /^(Do not reply|Не отвечайте)/i;
const SUBJECT_NAME = /(?:inReach message from|from|от)\s+(.+)$/i;
const TEXT_LIMIT = 2000;

// `secret` is the map's access code: it is hidden in everything the chat sees.
export function parseInreach(body, subject = "", secret = "") {
  const text = String(body || "").replace(/\r\n?/g, "\n");
  const lines = text.split("\n");

  const reply = lastMatch(text, REPLY_LINK);
  const invite = INVITE.exec(text);
  if (invite && !(reply && isMessage(text, reply, invite[0]))) return parseInvite(text.slice(invite[0].length), invite[0], subject, secret);

  const replyUrl = reply ? reply[0] : null;
  // Garmin's block starts at the line that introduces the reply link.
  let metaLine = -1;
  if (reply) {
    metaLine = lineOf(lines, reply.index);
    const prev = lastNonEmpty(lines, metaLine - 1);
    if (prev >= 0 && lines[prev].trim().endsWith(":")) metaLine = prev;
  }
  const metaStart = metaLine >= 0 ? offsetOf(lines, metaLine) : 0;
  const coords = findCoordinates(text.slice(metaStart));
  if (coords) coords.index += metaStart;
  if (metaLine < 0 && coords) metaLine = lineOf(lines, coords.index);
  if (metaLine < 0) metaLine = boilerplateStart(lines);

  return {
    message: visible(lines.slice(0, metaLine).join("\n"), secret),
    lat: coords ? coords.lat : null,
    lon: coords ? coords.lon : null,
    replyUrl,
    name: senderName(hideSecret(subject, secret)),
    invite: false,
  };
}

// A mail that opens like an invitation but has a reply link is a message whose
// text mentions the map only when the link stands in Garmin's own block: alone
// on its line, and followed by the position or, without a GPS fix, introduced
// by a line with a colon. A link typed into an invitation must not make it a
// message: the map's link and its access code would reach the chat. So a
// password line makes it an invitation, and a «label: value» right after the
// head asks for the whole of Garmin's block, the position in a paragraph of its
// own included.
function isMessage(text, reply, head) {
  const tail = text.slice(head.length);
  if (INVITE_PASSWORD.test(tail)) return false;
  const start = text.lastIndexOf("\n", reply.index) + 1;
  if (text.slice(start).split("\n", 1)[0].trim() !== reply[0]) return false;
  const introduced = /[:：]$/.test(text.slice(0, start).trimEnd());
  const after = text.slice(reply.index + reply[0].length);
  const position = lastMatch(after, LABELED);
  const label = INVITE_LABELED.exec(tail);
  if (INVITE_NAME.test(head) || (label && !label[0].includes(reply[0]))) {
    return introduced && Boolean(position) && /\n\s*\n/.test(after.slice(0, position.index));
  }
  return introduced || Boolean(position);
}

// Hidden first, cut second: a cut through the code would leave its start.
function visible(text, secret) {
  return hideSecret(text, secret).trim().slice(0, TEXT_LIMIT);
}

// Only the typed text is kept: the group has the live location, so it needs
// neither the map's link nor its access code. Numbers in the text are text,
// not a position.
function parseInvite(tail, head, subject, secret) {
  let rest = tail;
  const name = INVITE_NAME.exec(head);
  if (INVITE_PASSWORD.test(rest)) rest = rest.replace(INVITE_PASSWORD, "");
  // In Garmin's English wording every label is known, so another «label: value»
  // is typed text. In an unknown wording it may be the code: the value is hidden.
  else if (!name) rest = rest.replace(INVITE_LABELED, "$1 •••");
  return {
    message: visible(typedText(rest), secret),
    lat: null,
    lon: null,
    replyUrl: null,
    name: hideSecret(name ? name[1].trim() : senderName(hideSecret(subject, secret)), secret),
    invite: true,
  };
}

// What is left of an invitation without Garmin's closing lines. The first
// paragraph is the typed one even when it reads like them («Do not reply until
// tomorrow»), as long as Garmin's own «Do not reply…» still follows it.
function typedText(rest) {
  const lines = rest.trim().split("\n");
  const end = boilerplateStart(lines);
  const footerOnly = BOILERPLATE.test(lines[0].trim()) && !lines.slice(end).some((l) => NO_REPLY.test(l.trim()));
  return footerOnly ? "" : lines.slice(0, end).join("\n");
}

// The code set in MAPSHARE_PASSWORD is hidden whatever mail carries it: the
// wording of a mail may change, the code itself is known to the Worker. Also
// inside a longer word: part of a word lost is better than the code shown.
export function hideSecret(text, secret) {
  const code = String(secret || "").trim();
  if (!code) return String(text || "");
  return String(text || "").replaceAll(code, "•••");
}

export function findCoordinates(text) {
  for (const re of [LABELED, BARE_PAIR]) {
    const m = lastMatch(String(text || ""), re);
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

function lastMatch(text, re) {
  let last = null;
  for (const m of text.matchAll(re)) last = m;
  return last;
}

function lineOf(lines, index) {
  let offset = 0;
  for (let i = 0; i < lines.length; i++) {
    if (offset + lines[i].length >= index) return i;
    offset += lines[i].length + 1;
  }
  return lines.length;
}

function offsetOf(lines, line) {
  let offset = 0;
  for (let i = 0; i < line; i++) offset += lines[i].length + 1;
  return offset;
}

// With no link and no position, Garmin's tail is the run of its own paragraphs
// at the very end ("Do not reply…", "This message was sent…"). The first
// paragraph is always the sender's, even when it starts with "Do not reply".
function boilerplateStart(lines) {
  const starts = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() && (i === 0 || !lines[i - 1].trim())) starts.push(i);
  }
  let start = lines.length;
  for (let p = starts.length - 1; p >= 1; p--) {
    if (!BOILERPLATE.test(lines[starts[p]].trim())) break;
    start = starts[p];
  }
  return start;
}

function lastNonEmpty(lines, from) {
  for (let i = from; i >= 0; i--) if (lines[i].trim()) return i;
  return -1;
}

function senderName(subject) {
  const m = String(subject || "").trim().match(SUBJECT_NAME);
  return m ? m[1].trim().slice(0, 64) : "";
}
