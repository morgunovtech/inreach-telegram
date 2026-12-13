# Changelog

## 1.0.0 — 2026-12-13

- Cloudflare Email Worker: a message sent from a Garmin inReach to `inreach@sat.morgunov.tech` arrives in a private Telegram group with its text, send time, coordinates, links to Google Maps, Yandex Maps and OpenStreetMap, Garmin's reply link and a map pin.
- Only Garmin's mail is accepted: header From `no.reply.inreach@garmin.com` and DMARC or DKIM passing for garmin.com in Cloudflare's own `Authentication-Results`; anything else gets a permanent SMTP reject.
- Telegram down → temporary SMTP failure, Garmin delivers again; a markup error → resent as plain text.
- Logs without text, positions or addresses.
- `npm run chat-id` prints the id of the group the bot was added to.
