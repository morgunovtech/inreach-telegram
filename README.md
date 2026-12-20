# inReach → Telegram

Messages and positions from a Garmin inReach arrive in a private Telegram group, without the Garmin Messenger app or a phone: a Cloudflare Worker turns Garmin's mail into a Telegram message with a map pin, and adds a live location while tracking, a pinned spending estimate and an alarm when the device goes silent.

**Status:** v1.3.0, in the author's own use since December 2026 · **License:** [MIT](LICENSE) · **Русская версия:** [README.ru.md](README.ru.md)

<img src="docs/telegram-group.png" width="450" alt="The private Telegram group as the bot posts to it: the pinned monthly spending estimate, a live location, an inReach message from Test Hiker with the send time, coordinates, map links and Garmin's reply link, and its map pin. A drawn mock; the data is made up.">

```
inReach ──satellite──▶ Garmin ──mail──▶ inreach@sat.example.com
                                         │  Cloudflare Email Routing
                                         ▼
                             Email Worker «inreach-telegram»
                             checks Garmin's signature, reads text + Lat/Lon
                                         │  Bot API
                                         ▼
                             private Telegram group: text · time · coordinates
                             · Google / Yandex / OSM links · map pin
                             · Garmin's reply page link

MapShare feed (access code) ──every 5 min──▶ same Worker (cron, every minute)
owner's private chat with the bot ─getUpdates─▶  │  KV «state»: newest point, message ids,
                                         │  month's counts, last contact, the trip plan
                                         ▼
                             the same group: one live location while tracking
                             · a pinned spending estimate, edited in place
                             · the plan, and an alert if contact is overdue
                             · an alarm when the track goes silent
                             · an SOS seen in the feed
```

The device's firmware is not modified. SOS, tracking and the Garmin subscription stay exactly as they were. The Worker only reads the mail Garmin already sends to any e-mail recipient, and the MapShare feed Garmin documents for polling («About inReach KML Feeds» on support.garmin.com).

**Seen working in production** (an inReach Mini 2 on the Essential plan): device messages in the group with their map pin; the live location moving while tracking is on; the pinned estimate; the bot's private chat. **Covered by tests, not yet seen in production:** the silence alert, the track's alarm and the SOS signal (added in 1.3.0), counting check-ins from the mail (added in 1.1.1), the MapShare invitation's card (added in 1.2.1), and the English interface (added in 1.2.0).

## What it does

- **Garmin mail only.** It accepts a mail only when the header From is `no.reply.inreach@garmin.com` *and* Cloudflare's own `Authentication-Results` header (the first one; lower ones are written by the sender) shows DMARC or DKIM passing for garmin.com. Anything else is refused with a permanent SMTP error, so nobody who learns the address can post a fake position.
- **One message, one pin.** The group gets the text, the send time in `TIME_ZONE`, the coordinates, links to Google Maps, Yandex Maps and OpenStreetMap, and Garmin's reply link, then a silent map pin under it. Text from the mail is treated as data: it is escaped, direction marks are cut, typed links are defanged and link previews are off.
- **A MapShare invitation without its access code.** The device's *Tracking → Share With* mails the map's link and its access code in plain text. The group gets only the text typed with it, the time and, while tracking is on, a line that points to the live location. The code set in `MAPSHARE_PASSWORD` is replaced with `•••` in the text and the sender's name of any mail.
- **Nothing is lost when Telegram fails.** If Telegram rejects the message with a 429 or 5xx, or cannot be reached, the Worker throws. Cloudflare then answers Garmin with a temporary 4xx and Garmin delivers the mail again later. A 400 (markup) is resent as plain text. A failed pin is only logged, because throwing then would send the text twice.
- **Live location while tracking.** A cron reads the feed every 5 minutes. The first new track point opens one live location in the group (it rings once) and pins it silently; the previous trip's one is unpinned then. Each new point moves it; nothing moves it otherwise. It stops when tracking is turned off on the device, or when no point came for `LIVE_STOP_AFTER_MIN` minutes (180: a 2-hour send interval plus an hour's margin; keep it above the interval you use). If Telegram refuses to move it, the bot stops it and starts a new one, silently. A point without a GPS fix is counted but not shown. A message alone does not open a live location: it has its own pin from the mail.
- **A pinned spending estimate.** One message in the group, pinned silently and then only edited, so it never notifies. It shows the current month: track points × $0.10, text messages against the 50 included and $0.50 for each one over, check-ins on a line of their own (free), the total over the plan and the plan price, plus last month's total over the plan. Track points are counted from the MapShare feed. Messages and check-ins are counted from the mail that reaches the Worker, because the feed holds only what was sent to MapShare: a message to an e-mail contact never appears in it. A mail is a check-in when its text is one of the three check-in texts in `CHECKIN_TEXTS` (Garmin does not let them be edited); anything else is a paid message. Quick texts are paid messages, even the one that reads like a check-in. Prices live in `wrangler.toml` `[vars]` and match the Essential plan; set yours. **It is an estimate; Garmin's bill is the truth**, and the message says so:
  - messages received on the device, and messages sent only to other recipients (not to the Worker's address), are not counted, whether or not the plan counts them;
  - weather requests never reach the Worker, so they are missing from the estimate although Garmin counts them as messages;
  - the month is the UTC month, while the plan renews on the 1st in Garmin's own time;
  - a reply to a MapShare «Locate» is counted as a track point (keep that option off for viewers);
  - each run reads the last 6 hours, and once a day the whole month is read again and replaces the count;
  - if the feed stops answering, the estimate says since when.
- **SOS, passed on to the group.** When the MapShare feed shows an SOS from the device, the group gets one loud message: the last position, the number to call (`RESCUE_PHONE`, 112) and a ready text to read out to the rescuers. One more comes when the SOS is cancelled, or when the feed stops showing it without a cancel (which, the message says, is no all-clear), and the live location keeps following the points. **Do not count on it:** Garmin documents the events «Emergency initiated / confirmed / canceled», but also says that messages sent in SOS mode are omitted from ordinary feeds, and no real SOS has been seen here. No message does not mean no SOS.
- **An alarm when the track goes silent.** It needs no plan: while tracking is on and no signal of any kind (a track point, a message, a check-in) came for `TRACK_SILENCE_HOURS` (5; `0` turns the alarm off) hours, the bot posts **once** to the group: when the device was last heard from, the last known position with map links, what to do, the number to call and a text for the rescuers. The next signal gets one more message. «Tracking turned off» from the device ends the watch; so does «✅ I'm back», until the next point. If Garmin's feed itself has not answered, the bot says quietly that it cannot check, which is not an alarm. A false alarm is possible: in a deep gorge, or when the device is switched off before «tracking turned off» has been sent, so stop tracking first and leave it on under open sky for a few minutes. With the send interval off no points come, so the alarm does not work then.
- **A silence watch (dead-man's switch).** For a trip that needs more than that, the owner sends the bot, in a private chat, a plan: the route, how often to expect contact (every N hours, or once by a given time), the return time, and what the group should do if the device goes silent. The bot posts the plan to the group. Any sign of life counts as contact: a mail from the device, a check-in, a track point. If none arrives by the expected time plus `SILENCE_GRACE_MIN` (30) minutes, the bot posts **once** to the group: when the device was last heard from, the last known position with map links, the plan, the number to call and a text for the rescuers. When contact returns it posts once more, with how long the silence lasted. If nobody has pressed «✅ I'm back» by the return time (plus the same grace), the group gets one more alert. A plan nobody closed is dropped a week after its return time.
- **English or Russian.** Everything the bot says — in its private chat, the plans and alerts in the group, the device messages, the pinned estimate — is in the chat's language. The first `/start` takes the owner's Telegram language (Russian stays Russian, anything else gets English); `/lang` switches at any time, and the pinned estimate is edited into the new language in place. `BOT_LANG` in `[vars]` (`en` or `ru`) sets the language for a new deployment instead; with neither, the bot speaks Russian. Buttons and plans are understood in both languages.

**What it does not do:**
- **It does not replace SOS.** The SOS message, the silence watch and the track's alarm only post to the Telegram group. They call nobody, and never reach Garmin's response center (IERCC). An SOS goes to Garmin's response center as before, from the device's SOS button only. Keep real people as emergency contacts on explore.garmin.com. The alert also depends on the group reading Telegram, and on Cloudflare and Telegram being up.
- There is no public page: the MapShare map and its feed need the access code, viewers can neither message nor locate the device, and the live location goes only to the private group.
- There is no Telegram → device channel run by the bot. Garmin's terms give recipients one way to answer: the reply page linked in every message, which anyone in the group can open. Driving that page from the bot would be scraping Garmin's site, so it is not done.

## Privacy

The Worker answers no HTTP requests (`workers_dev = false`, no routes) and keeps no message text anywhere.

| Host | Why | What it gets |
|---|---|---|
| `api.telegram.org` | Bot API: posting to the group, the live location, the pinned estimate, reading the bot's private chat (`getUpdates`) | the message text, time and position — the content you want in the group |
| `share.garmin.com` | the account's MapShare KML feed, every 5 minutes | the map's name and its access code (HTTP Basic auth) |

Garmin's reply link (`inreachlink.com`) and the Google, Yandex and OpenStreetMap links are built into the message for people to open; the Worker never calls them.

- **Logs without content.** Workers Logs keep `delivered (dmarc pass): text=yes position=yes pin=yes reply-link=yes` (plus `mapshare-invite` for an invitation) or `refused: <which check failed>`, never the text, the coordinates or the addresses. The cron logs `live: started | moved | restarted | pinned | stopped (…)`, `estimate: edited | sent | pinned | pin failed (…)`, `feed: HTTP <status>`, `plan: set | closed by the owner | silence alert | contact is back | deadline alert`, `track: silence alert | cannot check, the feed is down | contact is back | was turned off | closed by the owner`, `sos: alert | canceled | gone`, the month's counts by kind once a day, and the names of event types it does not know. Invocation logs (a line per mail with its addresses) are off.
- **What KV holds.** One key `state`: the newest point's time, the ids of the live location and the pinned messages, the month's event ids by kind, the last contact (time and last fixed position, for the silence alert), the owner's Telegram id, the chat's language, the current plan, whether tracking is on, and the last SOS's times. A second key `heard` holds the time and position of the newest mail, and one key a month `mail:YYYY-MM` the number of messages and check-ins that came by mail. No message text. It is written only when something changed (KV's free plan allows 1000 writes a day).
- **Secrets** — the bot token, the group's id and the MapShare access code — are Worker secrets, never in the repository.

## The bot in a private chat

The bot answers one person, the owner: the first person to send it `/start` in a private chat (or the Telegram user id in `TELEGRAM_OWNER_ID`, if set). Others get no answer, and in the group it answers nothing. It speaks English or Russian (see «English or Russian» above; `/lang` switches); in English its three buttons at the bottom are:

- **🧭 Plan** shows the template. Send the plan back as one message, a line per item — route, contact, return time, what to do if silent:
  ```
  Route: Chimgan → Big Chimgan, camp by the stream
  Contact: every 2 h
  Back by: 20:00 15.12
  If silent: call Anna +998…, then mountain rescue
  ```
  Times are in `TIME_ZONE`; dates are day.month. «Back by» is required, at most 30 days ahead. «Contact» is «every N h» or «every N min» (10 minutes to 48 hours) or «by HH:MM»; without it the bot watches only the return time. The Russian labels (`Маршрут`, `Связь`, `Вернусь`, `Если тишина`) work too. The bot replies with the time it expects contact by; a mistake gets the reason and the template.
- **✅ I'm back** closes the plan and tells the group quietly. Without a plan it keeps the track's alarm quiet until the next point; if the alarm has already gone off, the group is told quietly too.
- **📍 Status** shows the plan, the last contact and when the bot expects the next one; while tracking is on, also when the track's alarm is due.

The Russian buttons are in [README.ru.md](README.ru.md); a button from either language works whichever language is on.

The Worker reads the bot's updates with `getUpdates` once a minute (no webhook, so no public URL).

## Before a trip

Set up once on [explore.garmin.com](https://explore.garmin.com), then sync the device (Garmin Express over USB, or the Garmin Explore app):

1. **Check-ins to the group.** *Messages* → the three check-in messages (start of trip, «I'm checking in», end of trip) → recipients: the contact with the Worker's address. Check-ins are free on the plan; quick texts and typed messages are paid. If you change a check-in's text, put the same text in `CHECKIN_TEXTS` in `wrangler.toml`.
2. **Emergency contacts.** *Account* → emergency contacts: real people with a phone number, who know your route. SOS goes to them through Garmin's response center, not through this bot.
3. **Cheap tracking.** On the device set the tracking *send interval* to 2 hours and *Activity Recording* to High Detail, once, for every trip: the detailed track stays on the device for free, and each sent point costs $0.10. At 2 hours a 12-hour day is about 6 points ($0.60). `LIVE_STOP_AFTER_MIN` (180) must stay above the send interval, and `TRACK_SILENCE_HOURS` (5) above two of them.

On an ordinary trip there is only *Start Tracking* when you leave and *Stop Tracking* when you are back: the group sees the live location, and the alarm watches by itself. Before a serious one:

4. Send the plan to the bot («🧭 Plan»).
5. Send a test from the device: a check-in to the group's contact. It should appear in the group within a few minutes, and «📍 Status» should show the new contact time.
6. Turn tracking on when you set off; the live location appears in the group with the first point. *Share With* is not needed for the group: the live location is already there, and the estimate counts an invitation as a paid message. The start-of-trip check-in is free.
7. Back home: «✅ I'm back».

## Tech stack

- A Cloudflare Worker with two handlers: `email` (Email Routing) and `scheduled` (a cron every minute), in plain JavaScript (ES modules), no build step.
- [postal-mime](https://github.com/postalsys/postal-mime) to parse the mail; Workers KV for the state; the Telegram Bot API over `fetch`.
- Tests on `node:test`, no network; [wrangler](https://developers.cloudflare.com/workers/wrangler/) for the dry-run bundle and the deploy. Node.js LTS, as in CI.

## Setup

You need a Garmin inReach with an active plan, a domain on Cloudflare (the examples use `example.com` and the address `inreach@sat.example.com`), and Node.js LTS. `wrangler.toml` holds the author's values — the time zone, the MapShare map's name, the KV namespace id, the plan's prices: replace them with yours.

```bash
git clone https://github.com/morgunovtech/inreach-telegram.git
cd inreach-telegram
npm ci --ignore-scripts
```

1. **Bot.** In @BotFather: `/newbot`, then put the token in `.dev.vars` (gitignored) as `TELEGRAM_BOT_TOKEN=…`. Leave the bot's privacy mode on: it reads nothing in the group.
2. **Group.** Create a private group with the people who should get the messages and add the bot. Send `/start@<bot_username>` there (the bot does not see ordinary messages in privacy mode), then run `npm run chat-id`. It prints the group's id (a negative number). Do this before the Worker runs: once deployed, its cron takes the bot's updates every minute and `chat-id` will find none.
3. **KV and the settings.** Create the namespace and put its id in `wrangler.toml` (`[[kv_namespaces]]`), then set `TIME_ZONE`, `CHECKIN_TEXTS`, `RESCUE_PHONE` (the number the alarms tell the group to call) and the prices in `[vars]`:
   ```bash
   npx wrangler kv namespace create inreach-telegram-state
   ```
4. **MapShare.** On explore.garmin.com → *Social*: switch from LiveTrack to MapShare (only one can be on), open *MapShare Settings*, set an *Access Code* of 12+ characters and leave «Allow map viewers to send you messages» and «… to locate you» off (both cost money). Then turn MapShare on. The map's name (the end of `share.garmin.com/<name>`) goes in `MAPSHARE_NAME` in `wrangler.toml`; the access code is a secret (next step).
5. **Secrets and deploy.**
   ```bash
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   npx wrangler secret put TELEGRAM_CHAT_ID
   npx wrangler secret put MAPSHARE_PASSWORD
   npm run deploy
   ```
   The cron starts by itself. Right after the deploy, send the bot `/start` in a private chat: the first person to do so becomes its owner (or set `TELEGRAM_OWNER_ID` in `[vars]`), and the bot takes the language of their Telegram app (or `BOT_LANG`, if set). The bot pins the estimate and the live location: in a basic group every member may pin by default; otherwise give the bot the «Pin messages» right.
6. **Email Routing.** If the domain's own mail lives elsewhere (another provider's MX records), put routing on a subdomain so those records stay untouched:
   - Cloudflare → your domain → Email → Email Routing → Settings → *Subdomains* → add `sat`. This adds MX and SPF records for `sat.example.com` only;
   - the route to the Worker:
     ```bash
     npx wrangler email routing rules create example.com \
       --name inreach-telegram --match-type literal --match-field to \
       --match-value inreach@sat.example.com \
       --action-type worker --action-value inreach-telegram
     ```
7. **Garmin.** On [explore.garmin.com](https://explore.garmin.com):
   - *Contacts* → add a contact, e.g. «Telegram Group», with the e-mail `inreach@sat.example.com`;
   - *Messages* → set the recipients of the presets and the three check-ins to that contact;
   - sync the device once, with Garmin Express over USB or the Garmin Explore app. After that no phone is needed in the field.

   From the device: *Messages* → *New Message* → the contact → type or pick a quick text, or send a preset. Each message carries the position when the device has a GPS fix. Whether presets and typed messages count against the plan's message allowance depends on the plan: see explore.garmin.com → Account.

## Tests

```bash
npm ci --ignore-scripts
npm test               # node:test, no network
npm run check          # bundles the Worker as `wrangler deploy` would, uploads nothing
npm audit --audit-level=high
```

CI runs the same commands on every PR, plus a gitleaks scan for secrets.

The picture above and the social preview are drawn from `docs/shots/*.html` with made-up data; `sh docs/shots/render.sh` renders them again (needs Chrome and ImageMagick).

## Deploy

By hand: `npm run deploy` from `main`. The output's *Current Version ID* proves the deploy. The end-to-end check is a real message from the device: it shows up in the group a minute or two after the device says *Sent*. `npx wrangler tail inreach-telegram` shows `delivered …` or `refused: …` as it happens, and the cron's lines (the feed every 5 minutes, the bot's chat every minute). With tracking on, the live location appears in the group within 5 minutes of the first point reaching the feed.

## What it creates outside the repo

| Resource | Where | How to delete |
|---|---|---|
| Telegram bot | @BotFather | `/deletebot` |
| Private Telegram group with the bot | Telegram | remove the bot or delete the group |
| Worker `inreach-telegram` with secrets `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `MAPSHARE_PASSWORD` and a cron every minute | Cloudflare → Workers & Pages | `npx wrangler delete inreach-telegram` (the cron goes with it) |
| KV namespace `inreach-telegram-state` | Cloudflare → Storage & Databases → KV | `npx wrangler kv namespace delete --namespace-id <id from wrangler.toml>` |
| Email Routing on the subdomain (its MX and SPF records) | Cloudflare → your domain → Email Routing → Settings → Subdomains | remove the subdomain; its DNS records go with it |
| Routing rule `inreach@sat.example.com` → Worker | Cloudflare → your domain → Email Routing → Routes | `npx wrangler email routing rules delete example.com <rule-id>` |
| Garmin contact with the Worker's address, recipient of the presets and the three check-ins | explore.garmin.com | delete the contact, sync the device |
| MapShare on, with an access code (it replaced LiveTrack) | explore.garmin.com → Social | turn MapShare off, or *Switch to LiveTrack* |
| Pinned estimate, live locations, plans and alerts in the group; the owner's private chat with the bot | Telegram | unpin and delete the messages |

## How to delete the project completely

1. Go through the table above and delete each resource.
2. Revoke the bot token (@BotFather → `/revoke`) and delete `.dev.vars`.
3. Delete your fork or copy of the repository.

## Further reading

[CHANGELOG.md](CHANGELOG.md) · [SECURITY.md](SECURITY.md) · [CONTRIBUTING.md](CONTRIBUTING.md) · [CLAUDE.md](CLAUDE.md) (the rules for coding agents)

Not affiliated with Garmin or Telegram. Garmin, inReach and MapShare are trademarks of Garmin Ltd.

---
Built by [Semyon Morgunov](https://s.morgunov.tech) with Claude Code as pair programmer.
