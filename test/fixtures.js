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

// A MapShare invitation (Tracking → Share With), shaped like the real one of
// 2026-12-19; the map, the code and the text are made up.
export const BODY_INVITE = [
  "Test Hiker is sharing their location at the MapShare website:  https://share.garmin.com/TESTMAP",
  "",
  "Password: made-up-code",
  "",
  "Выхожу на маршрут!",
  "",
  "Do not reply directly to this message.",
  "",
  "To learn more about MapShare and the inReach two-way satellite communicator, visit http://explore.garmin.com/inreach.",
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

// What the Worker sent: JSON, or a form with a file in it ({ name, type, text }).
async function bodyOf(init) {
  if (!(init?.body instanceof FormData)) return init?.body ? JSON.parse(init.body) : {};
  const out = {};
  for (const [key, value] of init.body) {
    out[key] = typeof value === "string" ? value : { name: value.name, type: value.type, text: await value.text() };
  }
  return out;
}

// A fetch that records Telegram calls and answers with the given responses
// (by method name), ok by default.
export function fakeTelegram(responses = {}) {
  const calls = [];
  let nextId = 100;
  const impl = async (url, init) => {
    const method = url.split("/").pop();
    const payload = await bodyOf(init);
    const entry = { url, method, payload };
    calls.push(entry);
    const queue = responses[method];
    const r = Array.isArray(queue) ? queue.shift() : queue;
    if (r instanceof Error) throw r;
    if (r) return new Response(JSON.stringify(r.body), { status: r.status });
    if (method === "getUpdates") return new Response(JSON.stringify({ ok: true, result: [] }), { status: 200 });
    // The id the message got, for a test that follows it to its deletion.
    entry.id = nextId++;
    return new Response(JSON.stringify({ ok: true, result: { message_id: entry.id } }), { status: 200 });
  };
  return { impl, calls };
}

export const ENV = {
  TELEGRAM_BOT_TOKEN: "123:TEST",
  TELEGRAM_CHAT_ID: "-100123",
  ALLOWED_SENDERS: "no.reply.inreach@garmin.com",
  TIME_ZONE: "Asia/Tashkent",
};

// A MapShare KML feed shaped like Garmin's («About inReach KML Feeds»). The
// positions are made up.
export function placemark({
  id = "1",
  when = "2026-12-13T10:00:00Z",
  event = "Tracking message received.",
  lat = "41.5",
  lon = "69.25",
  fix = "True",
  emergency = "False",
  text = "",
} = {}) {
  const data = {
    Id: id,
    "Time UTC": "12/13/2026 10:00:00 AM",
    Name: "Test Hiker",
    "Map Display Name": "Test Hiker",
    "Device Type": "inReach Mini 2",
    Latitude: lat,
    Longitude: lon,
    Elevation: "1200.00 m from MSL",
    Velocity: "3.0 km/h",
    Course: "90.00 ° True",
    "Valid GPS Fix": fix,
    "In Emergency": emergency,
    Text: text,
    Event: event,
  };
  const ext = Object.entries(data)
    .map(([k, v]) => `<Data name="${k}"><value>${v}</value></Data>`)
    .join("");
  return `<Placemark><name>Test Hiker</name><TimeStamp><when>${when}</when></TimeStamp><ExtendedData>${ext}</ExtendedData><Point><coordinates>${lon},${lat},0</coordinates></Point></Placemark>`;
}

export function kml(placemarks) {
  return `<?xml version="1.0" encoding="utf-8"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>KML Export</name><Folder><name>Test Hiker</name>${placemarks.join("")}<Placemark><name>Test Hiker</name><LineString><coordinates>69.25,41.5,0</coordinates></LineString></Placemark></Folder></Document></kml>`;
}

// A KV namespace in memory.
export function fakeKV(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    store,
    puts: 0,
    async get(k) {
      return store.has(k) ? store.get(k) : null;
    },
    async put(k, v) {
      this.puts++;
      store.set(k, v);
    },
    async delete(k) {
      store.delete(k);
    },
    // As Cloudflare may answer: a first page that is empty and not the last.
    async list({ prefix = "", cursor } = {}) {
      if (!cursor) return { keys: [], list_complete: false, cursor: "2" };
      const keys = [...store.keys()].filter((name) => name.startsWith(prefix) && !this.unlisted?.has(name));
      return { keys: keys.map((name) => ({ name })), list_complete: true };
    },
  };
}

// Answers for the group's resting post, the owner's estimate and the clean-up
// without recording them, so that a test can count the messages it is about.
// They have their own tests in tidy.test.js. `estimate`: record the estimate.
export function besideTidy(impl, { estimate = false } = {}) {
  const FIRST = 900_000;
  let id = FIRST;
  return async (url, init) => {
    const body = await bodyOf(init);
    const ok = (result) => new Response(JSON.stringify({ ok: true, result }), { status: 200 });
    if (/\/(sendMessage|editMessageText)$/.test(url)) {
      if (/похода нет|Поход идёт|No trip now|A trip is on|<b>SOS с inReach\.<|<b>SOS from the inReach\.</.test(body.text)) return ok({ message_id: id++ });
      if (!estimate && /оценка расходов|spending estimate/.test(body.text)) return ok({ message_id: id++ });
    }
    if (/\/(deleteMessages?|editMessageReplyMarkup)$/.test(url)) return ok(true);
    if (/pinChatMessage$/i.test(url) && body.message_id >= FIRST) return ok(true);
    return impl(url, init);
  };
}
