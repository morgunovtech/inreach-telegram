import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import worker from "../src/index.js";
import { buttons, pollUpdates } from "../src/bot.js";
import { formatEstimate, prices } from "../src/estimate.js";
import { LANGS, STRINGS, fromTelegram, langOf } from "../src/i18n.js";
import { formatBack, formatDeadline, formatPlanSet, formatSilence, formatStatus, parsePlan } from "../src/plan.js";
import { STATE_KEY, runCron } from "../src/scheduled.js";
import { formatMessage } from "../src/telegram.js";
import { ENV, besideTidy, emailMessage, fakeKV, fakeTelegram, rawMail } from "./fixtures.js";

let logs;
const realLog = console.log;
beforeEach(() => {
  logs = [];
  console.log = (...a) => logs.push(a.join(" "));
});
afterEach(() => {
  console.log = realLog;
});

const CYRILLIC = /[Ѐ-ӿ]/;
// The one Russian word an English screen has: the way back, «🌐 Русский: /lang»,
// a language named in itself.
const noCyrillic = (text, where) => {
  const m = CYRILLIC.exec(String(text).replace("🌐 Русский: /lang", ""));
  assert.equal(m, null, `Cyrillic «${m?.[0]}» in ${where}: ${text}`);
};

const TZ = "Asia/Tashkent";
const MIN = 60_000;
const HOUR = 60 * MIN;
const NOW = Date.UTC(2026, 11, 13, 5, 0); // 10:00 in Tashkent
const OWNER = 111;

test("both languages have the same keys, of the same shape", () => {
  assert.deepEqual(LANGS, Object.keys(STRINGS));
  const keys = Object.keys(STRINGS.ru).sort();
  for (const lang of LANGS) {
    assert.deepEqual(Object.keys(STRINGS[lang]).sort(), keys, `keys of ${lang}`);
    for (const key of keys) {
      const ru = STRINGS.ru[key];
      const v = STRINGS[lang][key];
      assert.equal(typeof v, typeof ru, `${lang}.${key}: type`);
      if (typeof ru === "function") assert.equal(v.length, ru.length, `${lang}.${key}: arguments`);
      if (Array.isArray(ru)) assert.equal(v.length, ru.length, `${lang}.${key}: length`);
      if (typeof ru === "string") assert.ok(v.trim(), `${lang}.${key}: empty`);
    }
  }
});

test("no English text has a Cyrillic letter, whatever it is given", () => {
  for (const [key, v] of Object.entries(STRINGS.en)) {
    if (typeof v !== "function") {
      noCyrillic(String(v), `en.${key}`);
      continue;
    }
    // With values, and without (the «since the plan was set» branches).
    noCyrillic(v(...Array(v.length).fill("X")), `en.${key}`);
    noCyrillic(v(...Array(v.length).fill(1)), `en.${key}`);
    noCyrillic(String(v()), `en.${key}()`);
  }
});

test("the language: the chat's choice, then BOT_LANG, then Russian", () => {
  assert.equal(langOf({}, {}), "ru");
  assert.equal(langOf({ BOT_LANG: "EN" }, {}), "en");
  assert.equal(langOf({ BOT_LANG: "de" }, null), "ru");
  assert.equal(langOf({ BOT_LANG: "en" }, { lang: "ru" }), "ru");
  assert.equal(fromTelegram("ru"), "ru");
  assert.equal(fromTelegram("en-US"), "en");
  assert.equal(fromTelegram("uz"), "en");
});

let nextUpdate = 1;
function msg(text, { from = OWNER, first = "Sam", code } = {}) {
  return {
    update_id: nextUpdate++,
    message: {
      text,
      from: { id: from, first_name: first, ...(code ? { language_code: code } : {}) },
      chat: { id: from, type: "private" },
    },
  };
}

function bot(inbox) {
  const tg = fakeTelegram({ getUpdates: { status: 200, body: { ok: true, result: inbox } } });
  tg.toOwner = () => tg.calls.filter((c) => c.method === "sendMessage" && c.payload.chat_id === OWNER);
  tg.toGroup = () => tg.calls.filter((c) => c.method === "sendMessage" && c.payload.chat_id === ENV.TELEGRAM_CHAT_ID);
  return tg;
}

const EN_PLAN = [
  "Route: Chimgan <b>",
  "camp by the stream",
  "Contact: every 90 min",
  "Back by: 20:00 15.12",
  "If silent: call Anna",
].join("\n");

test("an owner whose Telegram is in English gets every screen in English", async () => {
  const state = {};
  const b = buttons("en");
  const tg = bot([
    msg("/start", { code: "en" }),
    msg(b.plan),
    msg("Route: somewhere"),
    msg(EN_PLAN),
    msg(b.status),
    msg(b.back),
    msg(b.back),
    msg("hello"),
  ]);
  await pollUpdates(state, ENV, NOW, tg.impl);
  assert.equal(state.lang, "en");
  const answers = tg.toOwner();
  assert.equal(answers.length, 8);
  for (const a of answers) {
    noCyrillic(a.payload.text, "an answer");
    assert.deepEqual(a.payload.reply_markup.keyboard[0].map((k) => k.text), ["🧭 Plan", "✅ I'm back", "📍 Status"]);
  }
  const [help, template, broken, accepted, status, closed, none, unknown] = answers.map((a) => a.payload.text);
  assert.match(help, /This is not SOS/);
  assert.match(help, /Русский: \/lang/);
  assert.match(template, /Route: Chimgan → Big Chimgan/);
  assert.match(broken, /^No “Back by: …” line/);
  assert.match(accepted, /^Plan accepted and posted to the group\./);
  assert.match(accepted, /Expecting contact by 13 Dec,? 11:30/);
  assert.match(status, /Contact: every 1 h 30 min/);
  assert.match(closed, /Plan closed/);
  assert.match(none, /^In 10 minutes I will remove/);
  assert.match(unknown, /^I didn't understand/);

  const group = tg.toGroup().map((c) => c.payload.text);
  assert.equal(group.length, 2);
  for (const g of group) noCyrillic(g, "a group message");
  assert.match(group[0], /^🧭 <b>Plan: Sam<\/b>/);
  assert.match(group[0], /Route: Chimgan &lt;b&gt;\ncamp by the stream/);
  assert.match(group[0], /Back by: 15 Dec,? 20:00/);
  assert.match(group[0], /If silent: call Anna/);
  assert.match(group[0], /not SOS/);
  assert.match(group[1], /✅ <b>Sam is back\.<\/b> The plan is closed\./);
  assert.match(logs.join("\n"), /bot: language en from the owner's Telegram/);
});

test("/lang switches, picks, and keeps the language; buttons work in either language", async () => {
  const state = { owner: String(OWNER) };
  const tg = bot([
    msg("/lang"),
    msg(buttons("ru").status),
    msg("/lang ru"),
    msg(buttons("en").status),
    msg("/lang de"),
    msg("/language@inreach_bot en"),
  ]);
  await pollUpdates(state, ENV, NOW, tg.impl);
  const [toEn, statusEn, toRu, statusRu, kept, toEnAgain] = tg.toOwner().map((a) => a.payload);
  assert.match(toEn.text, /^Language: English\.\n\nI forward/);
  assert.equal(toEn.reply_markup.keyboard[0][0].text, "🧭 Plan");
  assert.match(statusEn.text, /^No plan\. Press “🧭 Plan”/); // a Russian button, an English answer
  assert.match(toRu.text, /^Язык: русский\.\n\nЯ пересылаю/);
  assert.equal(toRu.reply_markup.keyboard[0][0].text, "🧭 План");
  assert.match(statusRu.text, /^Плана нет/);
  assert.match(kept.text, /^Язык: русский/);
  assert.match(toEnAgain.text, /^Language: English/);
  assert.equal(state.lang, "en");
});

test("the first /start: a Russian Telegram, no language_code, or BOT_LANG keep Russian", async () => {
  const ru = {};
  await pollUpdates(ru, ENV, NOW, bot([msg("/start", { code: "ru" })]).impl);
  assert.equal(ru.lang, "ru");
  const none = {};
  await pollUpdates(none, ENV, NOW, bot([msg("/start")]).impl);
  assert.equal(none.lang, undefined);
  const set = {};
  const tg = bot([msg("/start", { code: "en" })]);
  await pollUpdates(set, { ...ENV, BOT_LANG: "ru" }, NOW, tg.impl);
  assert.equal(set.lang, undefined);
  assert.match(tg.toOwner()[0].payload.text, /Это не SOS/);
  const en = {};
  const tgEn = bot([msg("/start")]);
  await pollUpdates(en, { ...ENV, BOT_LANG: "en" }, NOW, tgEn.impl);
  assert.match(tgEn.toOwner()[0].payload.text, /This is not SOS/);
});

test("a plan is read in either language, whatever the chat speaks", () => {
  const en = parsePlan(EN_PLAN, NOW, TZ, "ru").plan;
  assert.equal(en.route, "Chimgan <b>\ncamp by the stream");
  assert.equal(en.every, 90 * MIN);
  assert.equal(en.deadline, Date.UTC(2026, 11, 15, 15, 0));
  assert.equal(en.ifSilent, "call Anna");
  assert.equal(parsePlan("Contact: every hour\nBack by: 20:00", NOW, TZ).plan.every, HOUR);
  assert.equal(parsePlan("Contact: every 1.5 hours\nBack by: 20:00", NOW, TZ).plan.every, 90 * MIN);
  assert.equal(parsePlan("Contact: by 14:00\nReturn: 20:00", NOW, TZ).plan.by, Date.UTC(2026, 11, 13, 9, 0));
  assert.equal(parsePlan("Связь: каждые 2 ч\nВернусь: 20:00", NOW, TZ, "en").plan.every, 2 * HOUR);
  assert.match(parsePlan("Back by: someday", NOW, TZ, "en").error, /can't read the time in “Back by:”/);
  assert.match(parsePlan("Back by: 20:00 10.12.2026", NOW, TZ, "en").error, /in the future/);
  assert.match(parsePlan("Contact: sometimes\nBack by: 20:00", NOW, TZ, "en").error, /can't read “Contact:”/);
  assert.match(parsePlan("Contact: every 5 min\nBack by: 20:00", NOW, TZ, "en").error, /10 minutes to 48 hours/);
});

const plan = (extra = {}) => ({
  name: "Sam",
  route: "Chimgan",
  ifSilent: "call Anna",
  every: 2 * HOUR,
  by: null,
  deadline: NOW + 10 * HOUR,
  start: NOW,
  ...extra,
});

test("every alert and status of the silence watch, in English", () => {
  const contact = { time: NOW - HOUR, lat: 41.5, lon: 69.25, placeTime: NOW - HOUR };
  const texts = {
    planSet: formatPlanSet(plan({ by: NOW + 4 * HOUR, every: null }), TZ, "en"),
    silence: formatSilence(plan(), contact, NOW + 2 * HOUR, TZ, "en"),
    silencePhone: formatSilence(plan(), contact, NOW + 2 * HOUR, TZ, "en", { RESCUE_PHONE: "1050" }),
    silenceNoContact: formatSilence(plan({ route: "", ifSilent: "" }), null, NOW + 2 * HOUR, TZ, "en"),
    deadline: formatDeadline(plan({ every: null }), { time: NOW + 9 * HOUR, lat: null, lon: null }, TZ, "en"),
    back: formatBack(plan({ silentSince: NOW - HOUR }), { time: NOW + 2 * HOUR + 20 * MIN }, NOW, TZ, "en"),
    status: formatStatus(plan({ alerted: true }), contact, NOW, TZ, "en"),
    statusNoSchedule: formatStatus(plan({ every: null }), null, NOW, TZ, "en"),
    noPlan: formatStatus(null, null, NOW, TZ, "en"),
  };
  for (const [name, text] of Object.entries(texts)) noCyrillic(text, name);
  assert.match(texts.planSet, /Contact: at least once by 13 Dec,? 14:00/);
  assert.match(texts.silence, /^🔴 <b>No contact from Sam since 13 Dec,? 09:00<\/b>\nExpected by 13 Dec,? 12:00\./);
  assert.match(texts.silence, /Last position \(13 Dec,? 09:00\): <code>41\.50000, 69\.25000<\/code>/);
  assert.match(texts.silence, /Yandex Maps/);
  assert.match(texts.silenceNoContact, /since the plan was set<\/b>/);
  assert.match(texts.silenceNoContact, /No last position\./);
  assert.match(texts.deadline, /^🔴 <b>Sam has not reported back by 13 Dec,? 20:00<\/b>\nLast contact: 13 Dec,? 19:00\./);
  assert.match(texts.deadline, /Contact: no schedule/);
  assert.match(texts.back, /✅ <b>Sam is in touch again<\/b> — 13 Dec,? 12:20, after 3 h 20 min of silence\./);
  assert.match(texts.status, /The group has already been told about the silence/);
  assert.match(texts.statusNoSchedule, /Last contact: none since the plan was set\.\nNo contact schedule\./);
  assert.match(texts.noPlan, /^No plan\./);
});

test("a device message in English", () => {
  const when = { date: new Date("2026-12-13T09:15:00Z"), timeZone: TZ, lang: "en" };
  const full = formatMessage(
    { message: "At the pass", lat: 42.123456, lon: 70.654321, replyUrl: "https://inreachlink.com/AbC123x", name: "Test Hiker" },
    when,
  );
  const bare = formatMessage({ message: "", lat: null, lon: null, replyUrl: null, name: "" }, when);
  noCyrillic(full, "a message");
  noCyrillic(bare, "a bare message");
  assert.match(full, /Sent 13 Dec,? 14:15/);
  assert.match(full, />Yandex Maps</);
  assert.match(full, /<a href="https:\/\/inreachlink\.com\/AbC123x">Reply to the device<\/a> \(Garmin's page\)/);
  assert.match(bare, /No text, only the place/);
  assert.match(bare, /No coordinates in the mail/);
  const invite = formatMessage(
    { message: "", lat: null, lon: null, replyUrl: null, name: "Test Hiker", invite: true },
    { ...when, live: true },
  );
  noCyrillic(invite, "an invitation");
  assert.match(invite, /A MapShare invitation, no text/);
  assert.match(invite, /see the live location in this chat/);
  assert.doesNotMatch(invite, /No coordinates/);
});

test("the spending estimate in English", () => {
  const text = formatEstimate({
    month: "2026-03",
    counts: { track: 42, message: 52, checkin: 3, free: 0, unknown: 0 },
    p: prices({ PLAN_PRICE: "14.99", INCLUDED_MESSAGES: "50", EXTRA_MESSAGE_PRICE: "0.50", TRACK_POINT_PRICE: "0.10" }),
    prev: { month: "2026-02", over: 0.2 },
    feedDownSince: Date.UTC(2026, 2, 13, 10, 5),
    timeZone: TZ,
    lang: "en",
  });
  noCyrillic(text, "the estimate");
  assert.match(text, /^<b>March · inReach spending estimate<\/b>/);
  assert.match(text, /Track points: 42 × \$0\.10 = \$4\.20/);
  assert.match(text, /Messages: 52 of 50 · over: 2 × \$0\.50 = \$1\.00\nCheck-ins: 3, free/);
  assert.match(text, /Over the plan ≈ <b>\$5\.20<\/b> · plan \$14\.99 · total ≈ \$20\.19/);
  assert.match(text, /February: over the plan ≈ \$0\.20/);
  assert.match(text, /⚠️ MapShare has not answered since 13 Mar,? 15:05/);
  assert.match(text, /Garmin's bill is the truth/);
});

test("the mail handler posts in the chat's language from KV", async () => {
  const kv = fakeKV({ [STATE_KEY]: JSON.stringify({ lang: "en" }) });
  const tg = fakeTelegram();
  await worker.email(emailMessage(rawMail()), { ...ENV, STATE: kv }, {}, tg.impl);
  const text = tg.calls[0].payload.text;
  assert.match(text, /Sent 13 Dec,? 14:15/);
  assert.match(text, /Reply to the device/);
  // Without KV, or when it fails, the default language.
  const plain = fakeTelegram();
  await worker.email(emailMessage(rawMail()), { ...ENV, BOT_LANG: "en" }, {}, plain.impl);
  assert.match(plain.calls[0].payload.text, /Sent 13 Dec/);
  const broken = {
    async get() {
      throw new Error("KV down");
    },
    async put() {},
  };
  const down = fakeTelegram();
  await worker.email(emailMessage(rawMail()), { ...ENV, STATE: broken }, {}, down.impl);
  assert.match(down.calls[0].payload.text, /Отправлено 13 дек/);
  assert.match(logs.join("\n"), /lang: not read \(KV down\)/);
});

test("a language switch edits the pinned estimate in place", async () => {
  const at = Date.UTC(2026, 11, 13, 10, 0);
  const kv = fakeKV({
    [STATE_KEY]: JSON.stringify({ month: "2026-12", fullAt: at, ids: {}, lang: "en", owner: "111", estimate: { messageId: 7, text: "old" } }),
  });
  const tg = fakeTelegram();
  const impl = async (url, init) => {
    if (url.startsWith("https://share.garmin.com/")) return new Response("<kml></kml>", { status: 200 });
    return besideTidy(tg.impl, { estimate: true })(url, init);
  };
  await runCron({ ...ENV, STATE: kv, MAPSHARE_NAME: "TESTMAP" }, at, impl);
  const edits = tg.calls.filter((c) => c.method === "editMessageText");
  assert.equal(edits.length, 1);
  assert.equal(edits[0].payload.message_id, 7);
  assert.match(edits[0].payload.text, /^<b>December · inReach spending estimate<\/b>/);
  assert.equal(tg.calls.filter((c) => c.method === "sendMessage").length, 0);
});
