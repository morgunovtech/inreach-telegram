# Changelog

## 1.1.0 — 2026-12-13

- Live location: a cron every 5 minutes reads the account's password-protected MapShare KML feed. While tracking is on, the group gets one Telegram live location that moves only when a new point arrives and stops when tracking is turned off or no point came for `LIVE_STOP_AFTER_MIN` (60) minutes. A failed move stops it and starts a new one, silently.
- Spending estimate: one pinned message, edited in place (no notifications), with the current month's track points × $0.10, text messages against the 50 included ($0.50 each over), check-ins apart (the feed's event types tell them from free text), the total over the plan, the plan price and last month's total. It says plainly that it is an estimate and that Garmin's bill is the truth. Prices are `[vars]` in `wrangler.toml`.
- State in KV `inreach-telegram-state` (one key: point time, message ids, the month's event ids by kind; no positions, no text), written only when it changes.
- Logs carry what happened and Garmin's event type names, never positions or text.

## 1.0.0 — 2026-12-13

- Cloudflare Email Worker: a message sent from a Garmin inReach to `inreach@sat.morgunov.tech` arrives in a private Telegram group with its text, send time, coordinates, links to Google Maps, Yandex Maps and OpenStreetMap, Garmin's reply link and a map pin.
- Only Garmin's mail is accepted: header From `no.reply.inreach@garmin.com` and DMARC or DKIM passing for garmin.com in Cloudflare's own `Authentication-Results`; anything else gets a permanent SMTP reject.
- Telegram down → temporary SMTP failure, Garmin delivers again; a markup error → resent as plain text.
- Position and reply link are read from Garmin's own lines at the end of the mail, so coordinates, links or a "Do not reply…" typed in the message stay text and never move the pin. Checked on real mail from an inReach Mini 2.
- Logs without text, positions or addresses.
- `npm run chat-id` prints the id of the group the bot was added to.
