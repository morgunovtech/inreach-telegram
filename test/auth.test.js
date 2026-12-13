import assert from "node:assert/strict";
import { test } from "node:test";

import { checkGarmin, orgDomain, parseAuthResults } from "../src/auth.js";
import { CF_AUTH_PASS } from "./fixtures.js";

const SENDERS = "no.reply.inreach@garmin.com";
const h = (...values) => values.map((value) => ({ key: "authentication-results", value }));

test("Garmin mail with Cloudflare's dmarc/dkim pass is accepted", () => {
  const v = checkGarmin(h(CF_AUTH_PASS), "no.reply.inreach@garmin.com", SENDERS);
  assert.equal(v.ok, true);
});

test("dkim pass alone, signed by a garmin.com subdomain, is enough", () => {
  const v = checkGarmin(
    h("mx.cloudflare.net; dkim=pass header.d=inreach.garmin.com; spf=none; dmarc=none"),
    "No.Reply.InReach@garmin.com",
    SENDERS,
  );
  assert.deepEqual(v, { ok: true, reason: "dkim pass" });
});

test("another header From is refused even if signed", () => {
  const v = checkGarmin(h(CF_AUTH_PASS), "someone@garmin.com", SENDERS);
  assert.equal(v.ok, false);
  assert.match(v.reason, /not an allowed sender/);
});

test("a forged From without Garmin's signature is refused", () => {
  const v = checkGarmin(
    h("mx.cloudflare.net; dkim=pass header.d=evil.example; spf=pass; dmarc=fail header.from=garmin.com"),
    "no.reply.inreach@garmin.com",
    SENDERS,
  );
  assert.equal(v.ok, false);
  assert.match(v.reason, /dkim=pass d=evil.example/);
  assert.match(v.reason, /dmarc=fail/);
});

test("only the first Authentication-Results counts: a forged one below Cloudflare's is ignored", () => {
  const v = checkGarmin(
    h("mx.cloudflare.net; dkim=fail header.d=garmin.com; dmarc=fail header.from=garmin.com", CF_AUTH_PASS),
    "no.reply.inreach@garmin.com",
    SENDERS,
  );
  assert.equal(v.ok, false);
});

test("a first Authentication-Results from someone else is refused", () => {
  const v = checkGarmin(
    h("mx.evil.example; dkim=pass header.d=garmin.com; dmarc=pass header.from=garmin.com"),
    "no.reply.inreach@garmin.com",
    SENDERS,
  );
  assert.equal(v.ok, false);
  assert.match(v.reason, /not Cloudflare's/);
});

test("no Authentication-Results, no entry", () => {
  assert.equal(checkGarmin([], "no.reply.inreach@garmin.com", SENDERS).ok, false);
  assert.equal(checkGarmin(undefined, "no.reply.inreach@garmin.com", SENDERS).ok, false);
});

test("an empty sender list allows no one", () => {
  assert.equal(checkGarmin(h(CF_AUTH_PASS), "no.reply.inreach@garmin.com", "").ok, false);
});

test("parseAuthResults reads methods and properties, skipping comments", () => {
  const r = parseAuthResults(CF_AUTH_PASS);
  assert.equal(r.authserv, "mx.cloudflare.net");
  assert.deepEqual(
    r.methods.map((m) => `${m.method}=${m.result}`),
    ["dkim=pass", "spf=pass", "dmarc=pass"],
  );
  assert.equal(r.methods[0].props["header.d"], "garmin.com");
  assert.equal(r.methods[1].props["smtp.mailfrom"], "bounce@garmin.com");
});

test("orgDomain keeps the last two labels", () => {
  assert.equal(orgDomain("mail.inreach.garmin.com"), "garmin.com");
  assert.equal(orgDomain("Garmin.COM"), "garmin.com");
  assert.equal(orgDomain(undefined), "");
});
