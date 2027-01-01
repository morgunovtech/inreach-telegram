// The watchdog: a sign of life to another service while the bot can do its job.
import assert from "node:assert/strict";
import { test } from "node:test";

import { HOUR, MIN, T0, captureLogs, point, setup } from "./world.js";

const logs = captureLogs();
const URL_ = "https://watch.example/api/heartbeat/made-up-token/inreach";

function world(o = {}) {
  const w = setup({ tracking: { on: true, time: T0 }, env: { HEARTBEAT_URL: URL_ }, ...o });
  w.pings = [];
  const inner = w.impl;
  w.impl = async (url, init) => {
    if (url.startsWith("https://watch.example/")) {
      w.pings.push({ url, method: init?.method || "GET" });
      if (w.ping instanceof Error) throw w.ping;
      return new Response("", { status: w.ping || 200 });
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
