import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { buttons, pollUpdates } from "../src/bot.js";
import { ENV, fakeTelegram } from "./fixtures.js";

let logs;
const realLog = console.log;
beforeEach(() => {
  logs = [];
  console.log = (...a) => logs.push(a.join(" "));
});
afterEach(() => {
  console.log = realLog;
});

const NOW = Date.UTC(2026, 11, 13, 5, 0); // 10:00 in Tashkent
const OWNER = 111;
let nextUpdate = 1;

function msg(text, { from = OWNER, chat = "private", first = "Сэм" } = {}) {
  return {
    update_id: nextUpdate++,
    message: {
      text,
      from: { id: from, first_name: first },
      chat: { id: chat === "private" ? from : -100123, type: chat },
    },
  };
}

// Telegram whose getUpdates hands out `inbox` once.
function bot(inbox) {
  const tg = fakeTelegram({ getUpdates: { status: 200, body: { ok: true, result: inbox } } });
  tg.toOwner = () => tg.calls.filter((c) => c.method === "sendMessage" && c.payload.chat_id === OWNER);
  tg.toGroup = () => tg.calls.filter((c) => c.method === "sendMessage" && c.payload.chat_id === ENV.TELEGRAM_CHAT_ID);
  return tg;
}

const env = { ...ENV };
const BUTTONS = buttons("ru");

test("the first /start in a private chat makes its sender the owner; the answer has three buttons", async () => {
  const state = {};
  const tg = bot([msg("/start")]);
  await pollUpdates(state, env, NOW, tg.impl);
  assert.equal(state.owner, String(OWNER));
  assert.equal(state.offset, nextUpdate);
  const [answer] = tg.toOwner();
  assert.match(answer.payload.text, /Это не SOS/);
  assert.deepEqual(answer.payload.reply_markup.keyboard[0].map((b) => b.text), [
    BUTTONS.plan,
    BUTTONS.back,
    BUTTONS.status,
  ]);
  assert.equal(tg.calls[0].payload.offset, 0);
});

test("anyone else, and anything in the group, gets no answer", async () => {
  const state = { owner: String(OWNER) };
  const tg = bot([msg("/start", { from: 222 }), msg("Вернусь: 20:00", { chat: "group" }), msg("/plan", { from: 222 })]);
  await pollUpdates(state, env, NOW, tg.impl);
  assert.equal(tg.calls.filter((c) => c.method !== "getUpdates").length, 0);
  assert.equal(state.plan, undefined);
});

test("TELEGRAM_OWNER_ID wins over the first /start", async () => {
  const state = {};
  const tg = bot([msg("/start", { from: 222 })]);
  await pollUpdates(state, { ...env, TELEGRAM_OWNER_ID: String(OWNER) }, NOW, tg.impl);
  assert.equal(tg.calls.filter((c) => c.method !== "getUpdates").length, 0);
});

test("«🧭 План» shows the template; a plan goes to the group and back to the owner", async () => {
  const state = { owner: String(OWNER) };
  const plan = "Маршрут: Чимган <b>\nСвязь: каждые 2 ч\nВернусь: 20:00 15.12\nЕсли тишина: звонить Ане";
  const tg = bot([msg(BUTTONS.plan), msg(plan)]);
  await pollUpdates(state, env, NOW, tg.impl);
  const [template, accepted] = tg.toOwner();
  assert.match(template.payload.text, /Маршрут: Чимган → Большой Чимган/);
  assert.match(accepted.payload.text, /План принят и отправлен в группу/);
  assert.match(accepted.payload.text, /Жду связи до 13 дек\.?,? 12:00/);
  const [group] = tg.toGroup();
  assert.match(group.payload.text, /^🧭 <b>План: Сэм<\/b>/);
  assert.match(group.payload.text, /Маршрут: Чимган &lt;b&gt;/); // the owner's text is escaped
  assert.match(group.payload.text, /Связь: каждые 2 ч/);
  assert.match(group.payload.text, /Вернусь до: 15 дек\.?,? 20:00/);
  assert.equal(group.payload.reply_markup, undefined); // no keyboard in the group
  assert.equal(state.plan.every, 2 * 3_600_000);
  assert.equal(state.plan.name, "Сэм");
  assert.match(logs.join("\n"), /plan: set/);
  assert.doesNotMatch(logs.join("\n"), /Чимган|Ане/);
});

test("a broken plan gets the reason and the template", async () => {
  const state = { owner: String(OWNER) };
  const tg = bot([msg("Маршрут: куда-то")]);
  await pollUpdates(state, env, NOW, tg.impl);
  assert.match(tg.toOwner()[0].payload.text, /Нет строки «Вернусь/);
  assert.equal(state.plan, undefined);
});

test("«✅ Вернулся» closes the plan and tells the group quietly", async () => {
  const state = { owner: String(OWNER), plan: { name: "Сэм", deadline: NOW + 3_600_000, start: NOW } };
  const tg = bot([msg(BUTTONS.back), msg("/back")]);
  await pollUpdates(state, env, NOW, tg.impl);
  assert.equal(state.plan, null);
  const [group] = tg.toGroup();
  assert.match(group.payload.text, /✅ <b>Сэм вернулся\.<\/b> План закрыт\./);
  assert.equal(group.payload.disable_notification, true);
  assert.match(tg.toOwner()[1].payload.text, /Через 10 минут уберу/);
  assert.equal(tg.toGroup().length, 1, "the second press is not news");
});

test("«📍 Статус» without a plan, and text the bot does not understand", async () => {
  const state = { owner: String(OWNER) };
  const tg = bot([msg(BUTTONS.status), msg("привет")]);
  await pollUpdates(state, env, NOW, tg.impl);
  const [status, unknown] = tg.toOwner();
  assert.match(status.payload.text, /Плана нет/);
  assert.match(unknown.payload.text, /^Не понял/);
});

test("getUpdates failing only logs", async () => {
  const state = {};
  const tg = fakeTelegram({ getUpdates: { status: 409, body: { ok: false, description: "Conflict" } } });
  await pollUpdates(state, env, NOW, tg.impl);
  assert.match(logs.join("\n"), /bot: getUpdates failed/);
  assert.equal(state.offset, undefined);
});
