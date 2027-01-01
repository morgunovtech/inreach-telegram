// The chat gets one message — the text, when it was sent, the coordinates and
// links to maps — and a map pin under it. Rules from ~/BOT_PRINCIPLES.md: text
// from a mail is data (escaped, direction marks cut, links defanged, no link
// previews); only links the Worker builds itself are clickable. Its words are
// in the chat's language (src/i18n.js).

import { t } from "./i18n.js";

const API = "https://api.telegram.org";
// Long enough for a slow answer: a message given up on may still have gone out,
// and it is sent again.
const PATIENCE = 30_000;
// Direction and formatting marks that make text read backwards (U+202A–202E,
// U+2066–2069, U+200E/F).
const BIDI = /[\u202A-\u202E\u2066-\u2069\u200E\u200F]/g;

export function esc(s) {
  return String(s ?? "")
    .replace(BIDI, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Telegram makes a link of a host without a scheme too («evil.com/x»,
// «someone@evil.com»): labels with a dot before a last one of letters.
// Numbers («3.5», «18.00») and a sentence's dot before a space stay as they are.
const BARE_HOST = /(?<![\p{L}\p{N}])(?:[\p{L}\p{N}][\p{L}\p{N}-]*\.)+\p{L}{2,}/gu;

// https://evil.example/x → hxxps://evil[.]example/x; evil.com/x → evil[.]com/x
export function defang(s) {
  // Direction marks go first: inside a scheme they would hide it from the match.
  return String(s ?? "")
    .replace(BIDI, "")
    .replace(/\b(http)(s?):\/\/([^\s/]+)/gi, (_, h, s2, host) => {
      return `hxxp${s2}://${host.replace(/\./g, "[.]")}`;
    })
    .replace(BARE_HOST, (host) => host.replace(/\./g, "[.]"));
}

export function formatTime(date, timeZone, lang = "ru") {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const opts = { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" };
  const locale = t(lang, "locale");
  try {
    return new Intl.DateTimeFormat(locale, { ...opts, timeZone }).format(d);
  } catch {
    return new Intl.DateTimeFormat(locale, { ...opts, timeZone: "UTC" }).format(d) + " UTC";
  }
}

// A part of a date in the chat's time zone; UTC when TIME_ZONE is not a zone.
export function inZone(ms, opts, timeZone, locale) {
  try {
    return new Intl.DateTimeFormat(locale, { ...opts, timeZone }).format(ms);
  } catch {
    return new Intl.DateTimeFormat(locale, { ...opts, timeZone: "UTC" }).format(ms);
  }
}

export function mapLinks(lat, lon, lang = "ru") {
  const ll = `${lat},${lon}`;
  return [
    ["Google Maps", `https://www.google.com/maps/search/?api=1&query=${ll}`],
    [t(lang, "yandexMaps"), `https://yandex.ru/maps/?pt=${lon},${lat}&z=14&l=map`],
    ["OSM", `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=14/${lat}/${lon}`],
  ];
}

// notOwner: the sender's name is not the one in OWNER_NAME (src/auth.js). The
// message still goes out, since the setting may be the one that is wrong, but
// it opens with a warning.
export function formatMessage(parsed, { date, timeZone, lang = "ru", live = false, notOwner = false }) {
  const out = [];
  if (notOwner) out.push(t(lang, "notOwner"), "");
  out.push(`<b>inReach${parsed.name ? ` · ${esc(defang(parsed.name))}` : ""}</b>`);
  out.push(parsed.message ? `<blockquote>${esc(defang(parsed.message))}</blockquote>` : t(lang, parsed.invite ? "inviteNoText" : "noText"));
  out.push(t(lang, "sent", esc(formatTime(date, timeZone, lang))));
  if (parsed.lat !== null && parsed.lon !== null) {
    const lat = parsed.lat.toFixed(5);
    const lon = parsed.lon.toFixed(5);
    out.push(`<code>${lat}, ${lon}</code>`);
    out.push(
      mapLinks(lat, lon, lang)
        .map(([name, url]) => `<a href="${esc(url)}">${name}</a>`)
        .join(" · "),
    );
  } else if (!parsed.invite) {
    out.push(t(lang, "noCoords"));
  } else if (live && !notOwner) {
    // An invitation never has coordinates; the place is in the chat already.
    out.push(t(lang, "seeLive"));
  }
  if (parsed.replyUrl) {
    out.push(`<a href="${esc(parsed.replyUrl)}">${t(lang, "replyLink")}</a> ${t(lang, "replyNote")}`);
  }
  return out.join("\n");
}

export async function call(env, method, payload, fetchImpl = fetch) {
  const headers = { "Content-Type": "application/json" };
  return post(env, method, { headers, body: JSON.stringify(payload) }, fetchImpl);
}

// A small text file as a document, with a caption in HTML.
export async function sendFile(env, { chatId, name, type, text, caption }, fetchImpl = fetch) {
  const body = new FormData();
  body.set("chat_id", String(chatId));
  body.set("caption", caption);
  body.set("parse_mode", "HTML");
  body.set("document", new File([text], name, { type }));
  return post(env, "sendDocument", { body }, fetchImpl);
}

async function post(env, method, init, fetchImpl) {
  const res = await fetchImpl(`${API}/bot${env.TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST",
    ...init,
    signal: AbortSignal.timeout(PATIENCE),
  });
  let data = {};
  try {
    data = await res.json();
  } catch {
    data = {};
  }
  if (!res.ok || !data.ok) {
    // The description is Telegram's own words ("Bad Request: chat not found"),
    // never the message: safe for the logs.
    const err = new Error(`telegram ${method}: ${res.status} ${String(data.description || "").slice(0, 120)}`);
    err.status = res.status;
    err.description = String(data.description || "");
    throw err;
  }
  return data.result;
}

// Sends the message and the pin. A failed text message throws: the handler
// lets it through, Cloudflare answers Garmin with a temporary 4xx and Garmin
// delivers the mail again later. A failed pin only logs — throwing then would
// bring the text twice. A message that may be from another person's device
// (notOwner) gets no pin: on the map it would pass for the owner's place.
export async function deliver(parsed, { date, timeZone, lang, live, notOwner }, env, fetchImpl = fetch) {
  const chatId = env.TELEGRAM_CHAT_ID;
  const html = formatMessage(parsed, { date, timeZone, lang, live, notOwner });
  let sent;
  try {
    sent = await call(
      env,
      "sendMessage",
      { chat_id: chatId, text: html, parse_mode: "HTML", link_preview_options: { is_disabled: true } },
      fetchImpl,
    );
  } catch (err) {
    // A 400 is about this message (markup Telegram would not take); plain text
    // still gets it through. Other errors (429, 5xx, network) go up for a retry.
    if (err.status !== 400) throw err;
    console.log(`${err.message}; sending as plain text`);
    sent = await call(
      env,
      "sendMessage",
      { chat_id: chatId, text: htmlToPlain(html), link_preview_options: { is_disabled: true } },
      fetchImpl,
    );
  }

  const ids = [sent.message_id];
  if (notOwner || parsed.lat === null || parsed.lon === null) return { pin: false, ids };
  try {
    const pin = await call(
      env,
      "sendLocation",
      {
        chat_id: chatId,
        latitude: parsed.lat,
        longitude: parsed.lon,
        disable_notification: true,
        reply_parameters: { message_id: sent.message_id, allow_sending_without_reply: true },
      },
      fetchImpl,
    );
    return { pin: true, ids: [...ids, pin.message_id] };
  } catch (err) {
    console.log(err.message);
    return { pin: false, ids };
  }
}

function htmlToPlain(html) {
  return html
    .replace(/<a href="([^"]*)">([^<]*)<\/a>/g, (_, url, text) => `${text}: ${url.replace(/&amp;/g, "&")}`)
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, "&");
}
