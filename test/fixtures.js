// Mails shaped like Garmin's inReach message mail (format of 2026). Names,
// texts and positions are made up.

export const CF_AUTH_PASS =
  "mx.cloudflare.net; dkim=pass header.d=garmin.com header.s=s1 header.b=abc; spf=pass (mx.cloudflare.net: domain of bounce@garmin.com designates 1.2.3.4 as permitted sender) smtp.mailfrom=bounce@garmin.com; dmarc=pass header.from=garmin.com policy.dmarc=reject";

export const BODY_EN = [
  "На перевале, всё хорошо",
  "",
  "View the location or send a reply to Test Hiker:",
  "https://inreachlink.com/AbC123x",
  "",
  "Test Hiker sent this message from: Lat 42.123456 Lon 70.654321",
  "",
  "Do not reply directly to this message.",
  "",
  "This message was sent to you using the inReach two-way satellite communicator with GPS. To learn more, visit http://explore.garmin.com/inreach.",
  "",
].join("\n");

export function rawMail({
  from = "no.reply.inreach@garmin.com",
  auth = [CF_AUTH_PASS],
  subject = "inReach message from Test Hiker",
  body = BODY_EN,
  date = "Sat, 13 Dec 2026 09:15:00 +0000",
} = {}) {
  const lines = [];
  for (const a of auth) lines.push(`Authentication-Results: ${a}`);
  lines.push(
    `From: inReach <${from}>`,
    "To: inreach@sat.example",
    `Subject: ${subject}`,
    `Date: ${date}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "Content-Transfer-Encoding: 8bit",
    "",
    body,
  );
  return lines.join("\r\n");
}

export function emailMessage(raw) {
  const rejected = [];
  return {
    from: "bounce@garmin.com",
    to: "inreach@sat.example",
    raw: new Response(raw).body,
    setReject: (reason) => rejected.push(reason),
    rejected,
  };
}

// A fetch that records Telegram calls and answers with the given responses
// (by method name), ok by default.
export function fakeTelegram(responses = {}) {
  const calls = [];
  let nextId = 100;
  const impl = async (url, init) => {
    const method = url.split("/").pop();
    const payload = JSON.parse(init.body);
    calls.push({ url, method, payload });
    const queue = responses[method];
    const r = Array.isArray(queue) ? queue.shift() : queue;
    if (r instanceof Error) throw r;
    if (r) return new Response(JSON.stringify(r.body), { status: r.status });
    return new Response(JSON.stringify({ ok: true, result: { message_id: nextId++ } }), { status: 200 });
  };
  return { impl, calls };
}

export const ENV = {
  TELEGRAM_BOT_TOKEN: "123:TEST",
  TELEGRAM_CHAT_ID: "-100123",
  ALLOWED_SENDERS: "no.reply.inreach@garmin.com",
  TIME_ZONE: "Asia/Tashkent",
};
