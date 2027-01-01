// The watchdog: a sign of life to another service while the bot can do its job.
import assert from "node:assert/strict";
import { test } from "node:test";

import { t } from "../src/i18n.js";
import { HOUR, MIN, T0, captureLogs, point, setup } from "./world.js";

const logs = captureLogs();
const URL_ = "https://watch.example/api/heartbeat/made-up-token/inreach";

function world(o = {}) {
  const w = setup({ tracking: { on: true, time: T0 }, env: { HEARTBEAT_URL: URL_ }, ...o });
  w.pings = [];
  w.chat = { permissions: { can_send_messages: true } };
  w.member = { status: "member" };
  const inner = w.impl;
  w.impl = async (url, init) => {
    if (url.startsWith("https://watch.example/")) {
      w.pings.push({ url, method: init?.method || "GET" });
      if (w.ping instanceof Error) throw w.ping;
      if (typeof w.ping === "string") return new Response(w.ping, { status: 200 });
      return new Response("OK", { status: w.ping || 200 });
    }
    if (url.endsWith("/getChat") || url.endsWith("/getChatMember")) {
      const asked = url.endsWith("/getChat") ? w.chat : w.member;
      if (!w.fail?.(url, init)) return new Response(JSON.stringify({ ok: true, result: asked }), { status: 200 });
    }
    const failed = w.fail?.(url, init);
    if (failed) return new Response(JSON.stringify({ ok: false, description: "Forbidden" }), { status: failed });
    return inner(url, init);
  };
  w.feed = [point("1", T0)];
  return w;
}

test("a healthy bot reports every 5 minutes", async () => {
  const w = world();
  for (let m = 0; m <= 10; m++) await w.run(T0 + m * MIN);
  assert.deepEqual(w.pings, Array(3).fill({ url: URL_, method: "GET" }));
});

test("no address, no report; an address that is not https is not used", async () => {
  for (const HEARTBEAT_URL of [undefined, "", "http://watch.example/x", "nonsense"]) {
    const w = world({ env: { HEARTBEAT_URL } });
    await w.run(T0);
    assert.deepEqual(w.pings, []);
  }
});

test("Telegram does not answer the bot: no report", async () => {
  const w = world();
  w.fail = (url) => url.endsWith("/getUpdates") && 401;
  await w.run(T0);
  assert.deepEqual(w.pings, []);
});

test("the bot is no longer in the group: no report", async () => {
  const w = world();
  w.fail = (url) => url.endsWith("/getChat") && 403;
  await w.run(T0);
  assert.deepEqual(w.pings, []);
});

test("the bot is in the group but may not write there: no report", async () => {
  const muted = { permissions: { can_send_messages: false } };
  for (const [chat, member, pings] of [
    [{}, { status: "left" }, 0],
    [{}, { status: "kicked" }, 0],
    [{}, { status: "restricted", can_send_messages: false }, 0],
    [{}, { status: "restricted", can_send_messages: true }, 1],
    [muted, { status: "member" }, 0],
    [muted, { status: "restricted", can_send_messages: true }, 0],
    [muted, { status: "administrator" }, 1],
    [{}, { status: "member" }, 1],
  ]) {
    const w = world();
    Object.assign(w, { chat, member });
    await w.run(T0);
    assert.equal(w.pings.length, pings, JSON.stringify([chat, member]));
  }
});

test("a reminder the group did not get: no report", async () => {
  const w = world();
  await w.run(T0);
  await w.run(T0 + 5 * HOUR);
  assert.equal(w.pings.length, 2);
  w.fail = (url, init) => url.endsWith("/sendMessage") && init.body.includes("🔔") && 403;
  await w.run(T0 + 5 * HOUR + 15 * MIN);
  assert.equal(w.pings.length, 2);
});

test("an alarm the group did not get: no report", async () => {
  const w = world();
  await w.run(T0);
  w.fail = (url, init) => url.endsWith("/sendMessage") && /Давно нет сигнала/.test(init.body) && 502;
  await w.run(T0 + 5 * HOUR);
  assert.equal(w.pings.length, 1);
});

test("the state was not saved: no report", async () => {
  const w = world();
  w.kv.put = async () => {
    throw new Error("KV put() limit exceeded for the day.");
  };
  await assert.rejects(w.run(T0));
  assert.deepEqual(w.pings, []);
});

test("Garmin's feed is down: that is told elsewhere, the bot itself is alive", async () => {
  const w = world();
  w.feed = 500;
  await w.run(T0);
  assert.equal(w.pings.length, 1);
});

test("a watchdog that does not answer harms nothing, and its address is never logged", async () => {
  for (const ping of [500, new Error(`connect failed: ${URL_}`)]) {
    const w = world();
    w.ping = ping;
    await w.run(T0);
    assert.ok(w.state().live);
    assert.match(logs.join("\n"), /heartbeat: failed/);
    assert.doesNotMatch(logs.join("\n"), /watch\.example|made-up-token/);
  }
});

const told = (w) => w.owner().map((p) => p.text);
const every5 = async (w, from, to) => {
  for (let m = from; m <= to; m += 5) await w.run(T0 + m * MIN);
};

// healthchecks.io answers 200 «OK (not found)» for a check that was deleted.
test("the watchdog takes no reports for half an hour: the owner is told once, and once when it does again", async () => {
  for (const ping of ["OK (not found)", 404, 500, new Error("timeout")]) {
    const w = world();
    await w.run(T0);
    w.ping = ping;
    await every5(w, 5, 30);
    assert.deepEqual(told(w), [], String(ping));
    await every5(w, 35, 120);
    assert.deepEqual(told(w), [t("ru", "watchdogDeaf", "30 мин")], String(ping));
    w.ping = undefined;
    await every5(w, 125, 180);
    assert.deepEqual(told(w), [t("ru", "watchdogDeaf", "30 мин"), t("ru", "watchdogHears")], String(ping));
    assert.equal(w.state().watchdog, undefined);
  }
});

test("a short failure of the watchdog is not worth a message, and «rate limited» is no failure", async () => {
  const w = world();
  w.ping = 502;
  await every5(w, 0, 20);
  w.ping = "OK (rate limited)";
  await every5(w, 25, 90);
  assert.deepEqual(told(w), []);
  assert.equal(w.state().watchdog, undefined);
});

test("the owner could not be told about the watchdog: tried again", async () => {
  const w = world();
  w.ping = "OK (not found)";
  w.fail = (url, init) => url.endsWith("/sendMessage") && init.body.includes(t("ru", "watchdogDeaf", "30 мин").slice(0, 20)) && 502;
  await every5(w, 0, 30);
  assert.deepEqual(told(w), []);
  w.fail = undefined;
  await every5(w, 35, 60);
  assert.deepEqual(told(w), [t("ru", "watchdogDeaf", "35 мин")]);
});

test("the watchdog was switched off while it took no reports: nothing is left of it", async () => {
  const w = world();
  w.ping = "OK (not found)";
  await every5(w, 0, 40);
  delete w.env.HEARTBEAT_URL;
  await every5(w, 45, 60);
  assert.equal(w.state().watchdog, undefined);
  assert.equal(told(w).length, 1);
});
