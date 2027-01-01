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
      if (w.ping instanceof Response) return w.ping.clone();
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
    await every5(w, 0, 60);
    assert.deepEqual(w.pings, []);
    assert.equal(told(w).length, HEARTBEAT_URL ? 1 : 0, "a wrong address is told, no address is not");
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
  const page = new Response("<html>OK</html>", { headers: { "content-type": "text/html; charset=utf-8" } });
  const moved = new Response(null, { status: 302, headers: { location: "https://watch.example/login" } });
  for (const ping of ["OK (not found)", 404, 500, new Error("timeout"), page, moved]) {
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
    assert.equal(w.kv.store.get("watchdog"), undefined);
  }
});

test("a short failure of the watchdog is not worth a message, and «rate limited» is no failure", async () => {
  const w = world();
  w.ping = 502;
  await every5(w, 0, 20);
  w.ping = "OK (rate limited)";
  await every5(w, 25, 90);
  assert.deepEqual(told(w), []);
  assert.equal(w.kv.store.get("watchdog"), undefined);
});

test("the owner could not be told about the watchdog: tried again", async () => {
  const w = world();
  w.ping = "OK (not found)";
  w.fail = (url, init) => url.endsWith("/sendMessage") && init.body.includes(t("ru", "watchdogDeaf", "30 мин").slice(0, 20)) && 502;
  await every5(w, 0, 30);
  assert.deepEqual(told(w), []);
  w.fail = undefined;
  await every5(w, 35, 85);
  assert.deepEqual(told(w), [], "not every 5 minutes: each try is two writes to KV");
  await every5(w, 90, 200);
  assert.deepEqual(told(w), [t("ru", "watchdogDeaf", "1 ч 30 мин")]);
});

test("the owner cannot be written to for a day: KV is hardly written", async () => {
  const w = world();
  w.ping = 502;
  w.fail = (url, init) => url.endsWith("/sendMessage") && JSON.parse(init.body).chat_id !== w.env.TELEGRAM_CHAT_ID && 403;
  let writes = 0;
  const { put } = w.kv;
  w.kv.put = async (key, ...rest) => {
    if (key === "watchdog") writes++;
    return put.call(w.kv, key, ...rest);
  };
  await every5(w, 0, 24 * 60);
  assert.ok(writes < 40, String(writes));
  w.ping = undefined;
  await every5(w, 24 * 60 + 5, 24 * 60 + 10);
  assert.equal(w.kv.store.get("watchdog"), undefined);
  assert.deepEqual(told(w).filter((x) => x === t("ru", "watchdogHears")), [], "he never heard that it was deaf");
});

test("the message failed, and an hour later KV did: the owner still hears of it, once", async () => {
  const w = world();
  w.ping = 502;
  await every5(w, 0, 25);
  w.fail = (url, init) => url.endsWith("/sendMessage") && init.body.includes("Сторож") && 502;
  await w.run(T0 + 30 * MIN);
  w.fail = undefined;
  const { put } = w.kv;
  let refused = 0;
  w.kv.put = async (key, ...rest) => {
    if (key !== "watchdog") return put.call(w.kv, key, ...rest);
    refused++;
    throw new Error("KV put() limit exceeded for the day.");
  };
  const before = told(w).length;
  await every5(w, 35, 95);
  assert.ok(refused > 0);
  assert.equal(told(w).length, before, "a message that cannot be remembered is not sent");
  w.kv.put = put;
  await every5(w, 100, 200);
  assert.equal(told(w).length, before + 1);
});

test("a watchdog that calls its bare «OK» html is no page", async () => {
  const w = world();
  w.ping = new Response("OK", { headers: { "content-type": "text/html" } });
  await every5(w, 0, 60);
  assert.deepEqual(told(w), []);
  assert.equal(w.kv.store.get("watchdog"), undefined);
});

test("the watchdog was switched off while it took no reports: nothing is left of it", async () => {
  const w = world();
  w.ping = "OK (not found)";
  await every5(w, 0, 40);
  delete w.env.HEARTBEAT_URL;
  await every5(w, 45, 60);
  assert.equal(w.kv.store.get("watchdog"), undefined);
  assert.equal(told(w).length, 1);
});

test("hc-ping.com says «OK» and nothing else counts", async () => {
  const url = "https://hc-ping.com/made-up";
  for (const [body, deaf] of [["OK", false], ["OK (rate limited)", false], ["Welcome", true]]) {
    const w = world({ env: { HEARTBEAT_URL: url } });
    const inner = w.impl;
    w.impl = async (u, init) => {
      if (u !== url) return inner(u, init);
      assert.equal(init.redirect, "manual");
      return new Response(body);
    };
    await every5(w, 0, 40);
    assert.equal(told(w).length, deaf ? 1 : 0, body);
  }
});

test("two short failures with a long pause between them are not one long failure", async () => {
  const w = world();
  w.ping = 502;
  await w.run(T0);
  w.member = { status: "restricted", can_send_messages: false };
  await every5(w, 5, 180);
  w.member = { status: "member" };
  await every5(w, 185, 200);
  assert.deepEqual(told(w), []);
});

test("KV takes no writes: the owner is not told again and again", async () => {
  const w = world();
  w.ping = "OK (not found)";
  await every5(w, 0, 25);
  const { put } = w.kv;
  w.kv.put = async (key, ...rest) => {
    if (key === "watchdog") throw new Error("KV put() limit exceeded for the day.");
    return put.call(w.kv, key, ...rest);
  };
  await every5(w, 30, 90);
  assert.deepEqual(told(w), []);
  w.kv.put = put;
  await every5(w, 95, 200);
  assert.equal(told(w).length, 1);
});
