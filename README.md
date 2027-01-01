# inReach → Telegram

Your family sees your Garmin inReach messages and position in a private Telegram group, without installing Garmin Messenger. A small Cloudflare Worker that you set up yourself passes the messages on, moves a live location while tracking is on, estimates the month's cost and raises an alarm when the device goes silent. Not an SOS replacement.

**Status:** v1.7.2, in the author's own use since December 2026 · **License:** [MIT](LICENSE) · **Русская версия:** [README.ru.md](README.ru.md)

<img src="docs/telegram-group.png" width="450" alt="The private Telegram group as the bot posts to it: one pinned live location with the guide for the group on its buttons, an inReach message from Test Hiker with the send time, coordinates, map links and Garmin's reply link, and its map pin. A drawn mock; the data is made up.">

*A drawn mock with made-up data, in Russian; the bot also speaks English.*

## What you need

- **A Garmin inReach with an active subscription.** The author uses an inReach Mini 2 on the Essential plan.
- **MapShare turned on** in your Garmin account, with an access code. Messages arrive without it; the live location, the estimate, the alarms and the bot's private chat do not work without it.
- **A domain on Cloudflare** with Email Routing: Garmin mails your messages to an address there.
- **A Telegram bot and a private group** with the people who should see the messages. They need only Telegram.
- **A computer with Node.js LTS** and some ease with a terminal, for the set-up. In the field you need no phone.

**What it costs.** Garmin's subscription is paid, and so are track points and messages beyond what your plan includes; the domain is paid too. The Telegram bot is free. Cloudflare has a free plan with daily limits, and the Worker saves its state only when something changed, to stay under that plan's 1000 KV writes a day. Check the current terms of Garmin and Cloudflare before you start.

## Limits

- **It does not replace SOS, a trip plan left with real people, or the emergency services.** The bot calls nobody and never reaches Garmin's response center. Do not rely on any alert here for rescue: in an emergency press the SOS button on the device.
- **It works one way, from the device to the group.** To answer, open Garmin's reply link in the message; the reply goes through Garmin's page, and writing in the group does not reach the device.
- **Messages can be late or missing.** Everything depends on the satellite link, Garmin's mail and MapShare, Cloudflare and Telegram. The live location moves only when the device sends a point, and the Worker looks for new points every 5 minutes.
- **An alarm can be false, or not come at all.** No message in the group does not mean that all is well.

## What has been tested

| Part | Seen working in production | Covered by automated tests only |
|---|:---:|:---:|
| Device messages in the group, with their map pin | yes | |
| The live location moving while tracking is on (confirmed by the author on 2026-12-25) | yes | |
| The spending estimate (in the owner's private chat since 1.6.0) | yes | |
| The bot's private chat | yes | |
| The silence alert of a trip plan (since 1.1.0) | | not yet seen in production |
| Counting check-ins from the mail (since 1.1.1) | | not yet seen in production |
| The English interface (since 1.2.0) | | not yet seen in production |
| The MapShare invitation's card (since 1.2.1) | | not yet seen in production |
| The alarm when the track goes silent (since 1.3.0) | | not yet seen in production |
| The SOS signal (since 1.3.0) | | not yet seen in production |
| The check of the owner's name (since 1.4.0) | yes | |
| The clean-up of the group after a trip (since 1.6.0) | | not yet seen in production |
| The reminders of an alarm and its button (since 1.7.0) | | not yet seen in production |
| The watchdog over the bot (since 1.7.0) | | not yet seen in production |
| The rough track after a trip (since 1.8.0) | | not yet seen in production |

## What it does

- **Messages.** Each one arrives with its text, send time, coordinates, links to Google Maps, Yandex Maps and OpenStreetMap, Garmin's reply link and a map pin. Only mail signed by Garmin is accepted. With `OWNER_NAME` set, a message under another sender's name comes marked «may be someone else's device», without a map pin, and does not quiet the silence alarm. If Telegram is down, the Worker asks Garmin to deliver the mail again later.
- **Live location.** While tracking is on, one pinned live location in the group moves with each new track point. It stops when you turn tracking off, or when no point came for 5 hours. Its buttons are the guide for the group: what is normal, when to call, what not to do.
- **A clean group.** After «✅ I'm back» (or 12 hours after tracking was turned off) the bot deletes its maps, alarms, plans and the device's messages, and leaves one pinned post: no trip now. It never deletes what people wrote. Telegram lets a bot delete only what is younger than 48 hours, so on a longer trip the older plans and device messages stay.
- **Spending estimate.** One pinned message in your private chat with the bot shows the month's track points, messages and check-ins, and what they cost over the plan. The prices are settings. It is an estimate; Garmin's bill is the truth.
- **A rough track after the trip.** A quarter of an hour after you turn tracking off (or press «✅ I'm back») the bot sends you, in the private chat, a GPX file of the points that went by satellite. At one point in 2 hours that is a broken line, not the path: the detailed recording stays on the device and comes off it by cable only. On a Mac, [inreach-usb](https://github.com/morgunovtech/inreach-usb) can send it to the same chat when you plug the device in.
- **Alarm when the track goes silent.** Tracking is on and no signal came for 5 hours: the group gets one loud message with the last position, the number to call and a text to read out to the rescuers. No plan is needed.
- **An alarm that is hard to sleep through.** Until somebody in the group presses «👁 I see it» under an alarm, the bot reminds loudly every 15 minutes, for a day. There is one reminder at a time, and the alarm then shows who pressed.
- **A watchdog over the bot** (optional). A broken bot looks like a quiet trip, so every 5 minutes it reports to an address you choose, and that service writes to you when the reports stop. If that service does not take them, the bot tells you.
- **Silence watch for a trip plan.** You send the bot your route, how often to expect contact and when you will be back. If contact or your return is overdue, the group gets an alert with the plan and the last position. For a trip with a night in camp ask for contact every 9 hours or so: a device at rest is heard from about once in 4 hours.
- **SOS, passed on to the group.** If the MapShare feed shows an SOS, the group gets one loud message. Do not count on it: Garmin says that messages sent in SOS mode are omitted from ordinary feeds.
- **MapShare invitations without the access code.** The device's *Share With* mails the map's code in plain text; the group sees only what you typed.
- **English or Russian.** The first `/start` takes your Telegram language, `/lang` switches.

The diagram, the exact rules, the settings behind each number and what happens when something fails: [docs/how-it-works.md](docs/how-it-works.md).

## Privacy

The Worker answers no HTTP requests (`workers_dev = false`, no routes) and stores no text of a device message.

| Host | Why | What it gets |
|---|---|---|
| `api.telegram.org` | Bot API: posting to the group and deleting the bot's own messages there, the live location, the estimate and the rough track in the bot's private chat, reading the bot's private chat and the presses of an alarm's button (`getUpdates`) | what you want in the group: the messages with their time and position, the plans and the alerts; and, for you alone, the estimate and the track of each trip |
| `share.garmin.com` | the account's MapShare KML feed, every 5 minutes | the map's name and its access code (HTTP Basic auth) |
| the watchdog (`HEARTBEAT_URL`), only if you set it | a sign that the bot works, every 5 minutes | an empty GET to your address |

Garmin's reply link (`inreachlink.com`) and the Google, Yandex and OpenStreetMap links are built into the message for people to open; the Worker never calls them.

- **Logs without content.** Workers Logs keep `delivered (dmarc pass): text=yes position=yes pin=yes reply-link=yes owner=yes` (`owner` is `yes`, `no` or `unset`; plus `mapshare-invite` for an invitation) or `refused: <which check failed>`, never the text, the coordinates or the addresses. The cron logs `live: started | moved | restarted | pinned | stopped (…)`, `post: sent | edit failed (…)`, `tidy: the trip is over, the group is cleaned`, `estimate: edited | sent | pinned | pin failed (…)`, `feed: HTTP <status>`, `back: closed by the owner`, `plan: set | silence alert | contact is back | deadline alert`, `track: silence alert | cannot check, the feed is down | contact is back | was turned off`, `sos: alert | canceled | gone`, `alarm: reminder | seen`, `route: sent | too few points, the owner was told | not sent (…)`, `heartbeat: failed (…)` (never its address), the month's counts by kind once a day, and the names of event types it does not know. Invocation logs (a line per mail with its addresses) are off.
- **What KV holds.** One key `state`: the newest point's time, the ids and times of the bot's messages in the group (to delete them later), the text of the pinned post (after a trip it can name the owner or the last position), the month's event ids by kind, the last contact (time and last fixed position, for the silence alert), last month's total and the text of the estimate, the owner's Telegram id, the chat's language, the current plan as you wrote it, whether tracking is on, when the trip began and when the last one ended (the track's points are read from the feed when it is sent, and not kept), the last SOS's times, and which alarms nobody has answered yet (never who pressed the button). A second key `heard` holds the time and position of the newest mail, and one key a month `mail:YYYY-MM` the number of messages and check-ins that came by mail. A key `sent:<id>` for each device message in the group holds its time and message ids for 48 hours. A key `watchdog` holds since when the watchdog takes no reports, only while it does not. No text of a device message. It is written only when something changed (KV's free plan allows 1000 writes a day).
- **Secrets** — the bot token, the group's id, the MapShare access code, the owner's name and the watchdog's address — are Worker secrets, never in the repository.

## The bot in a private chat

The bot answers one person, the owner: the first person to send it `/start` in a private chat (or the Telegram user id in `TELEGRAM_OWNER_ID`, if set). Others get no answer, and in the group it answers nothing but the button of an alarm. It speaks English or Russian (see «English or Russian» above; `/lang` switches); in English its three buttons at the bottom are:

- **🧭 Plan** shows the template. Send the plan back as one message, a line per item — route, contact, return time, what to do if silent:
  ```
  Route: Chimgan → Big Chimgan, camp by the stream
  Contact: every 9 h
  Back by: 20:00 15.12
  If silent: call Anna +998…, then mountain rescue
  ```
  Times are in `TIME_ZONE`; dates are day.month. «Back by» is required, at most 30 days ahead. «Contact» is «every N h» or «every N min» (10 minutes to 48 hours) or «by HH:MM»; without it the bot watches only the return time. At rest the device sends a point about every 4 hours: with a night out take 9 h, less than 5 h gives false alarms. The Russian labels (`Маршрут`, `Связь`, `Вернусь`, `Если тишина`) work too. The bot replies with the time it expects contact by; a mistake gets the reason and the template.
- **✅ I'm back** closes the plan and tells the group quietly. It also keeps the track's alarm quiet until the next point, and 10 minutes later the bot cleans the group. Without a plan it does the same. Pressed by mistake: a new plan or the next track point within these 10 minutes cancels the clean-up.
- **📍 Status** shows the plan, the last contact and when the bot expects the next one, or says that there is no plan; while tracking is on, also when the track's alarm is due.

The Russian buttons are in [README.ru.md](README.ru.md); a button from either language works whichever language is on.

The Worker reads the bot's updates with `getUpdates` once a minute (no webhook, so no public URL).

## Before a trip

Set up once on [explore.garmin.com](https://explore.garmin.com), then sync the device (with the Garmin Explore app):

1. **Check-ins to the group.** *Messages* → the three check-in messages (start of trip, «I'm checking in», end of trip) → recipients: the contact with the Worker's address. Check-ins are free on the author's plan; quick texts and typed messages are paid. Garmin does not let you edit a check-in's text; `CHECKIN_TEXTS` in `wrangler.toml` must hold the same three texts as your account.
2. **Emergency contacts.** *Account* → emergency contacts: real people with a phone number, who know your route. SOS goes to them through Garmin's response center, not through this bot.
3. **Cheap tracking.** On the device set the tracking *send interval* to 2 hours and *Activity Recording* to High Detail, once, for every trip: the detailed track stays on the device for free, and each sent point costs $0.10. At 2 hours a 12-hour day is about 6 points ($0.60). `LIVE_STOP_AFTER_MIN` (300) must stay above the send interval, and `TRACK_SILENCE_HOURS` (5) above two of them.

On an ordinary trip there is only *Start Tracking* when you leave and *Stop Tracking* when you are back: the group sees the live location, and the alarm watches by itself. Before a serious one:

4. Send the plan to the bot («🧭 Plan»).
5. Send a test from the device: a check-in to the group's contact. It should appear in the group within a few minutes, and «📍 Status» should show the new contact time.
6. Turn tracking on when you set off; the live location appears in the group within minutes of the start reaching Garmin (start under open sky: without a GPS fix it waits for the first track point). *Share With* is not needed for the group: the live location is already there, and the estimate counts an invitation as a paid message. The start-of-trip check-in is free.
7. Back home: «✅ I'm back».

## Tech stack

- A Cloudflare Worker with two handlers: `email` (Email Routing) and `scheduled` (a cron every minute), in plain JavaScript (ES modules), no build step.
- [postal-mime](https://github.com/postalsys/postal-mime) to parse the mail; Workers KV for the state; the Telegram Bot API over `fetch`.
- Tests on `node:test`, no network; [wrangler](https://developers.cloudflare.com/workers/wrangler/) for the dry-run bundle and the deploy. Node.js LTS, as in CI.

## Setup

The list of what you need is [above](#what-you-need). The examples use the domain `example.com` and the address `inreach@sat.example.com`; make the part before the `@` of yours hard to guess (step 6). `wrangler.toml` holds the author's values — the time zone, the MapShare map's name, the KV namespace id, the plan's prices: replace them with yours.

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
   npx wrangler secret put OWNER_NAME
   npm run deploy
   ```
   `OWNER_NAME` is your name as Garmin writes it: take it from the mail's subject, «inReach message from <name>», or from your Garmin account. The group's card shows it after «inReach ·» too, but may change it there (a dot becomes `[.]`, the map's access code `•••`). Upper and lower case do not matter. Garmin signs the mail of every inReach, so without this setting the Worker takes any of them for yours. If you rename your Garmin account, change the setting too: until then your own messages come marked and are not a sign of life. The name is read from Garmin's English and Russian mails (in a MapShare invitation, only the English wording); if your account writes in another language, leave `OWNER_NAME` unset, or every message of yours will come marked.

   To hear when the bot itself breaks, make a check at [healthchecks.io](https://healthchecks.io) (period 5 minutes, grace 15) or a heartbeat job in another bot, and give its address with `npx wrangler secret put HEARTBEAT_URL`. Optional.

   The cron starts by itself. Right after the deploy, send the bot `/start` in a private chat: the first person to do so becomes its owner (or set `TELEGRAM_OWNER_ID` in `[vars]`), and the bot takes the language of their Telegram app (or `BOT_LANG`, if set). The bot pins the estimate and the live location: in a basic group every member may pin by default; otherwise give the bot the «Pin messages» right.
6. **Email Routing.** If the domain's own mail lives elsewhere (another provider's MX records), put routing on a subdomain so those records stay untouched:
   - Cloudflare → your domain → Email → Email Routing → Settings → *Subdomains* → add `sat`. This adds MX and SPF records for `sat.example.com` only;
   - the address: take a random part before the `@`, for example `inreach-` and the output of `openssl rand -hex 8`, and keep it to yourself. A name can be copied by another inReach user, so the unknown address is the real lock ([SECURITY.md](SECURITY.md));
   - the route to the Worker:
     ```bash
     npx wrangler email routing rules create example.com \
       --name inreach-telegram --match-type literal --match-field to \
       --match-value inreach@sat.example.com \
       --action-type worker --action-value inreach-telegram
     ```
7. **Garmin.** On [explore.garmin.com](https://explore.garmin.com):
   - *Contacts* → add a contact, e.g. «Telegram Group», with the e-mail `inreach@sat.example.com`;
   - *Messages* → set that contact as the recipient of the three check-ins, and of the presets if your account has them;
   - sync the device once, with the Garmin Explore app. After that no phone is needed in the field.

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

By hand: `npm run deploy` from `main`. The output's *Current Version ID* proves the deploy. The end-to-end check is a real message from the device: it shows up in the group a minute or two after the device says *Sent*. `npx wrangler tail inreach-telegram` shows `delivered …` or `refused: …` as it happens, and the cron's lines (the feed every 5 minutes, the bot's chat every minute). With tracking on, the live location appears in the group within 5 minutes of the start reaching the feed, if it has a GPS fix.

## What it creates outside the repo

| Resource | Where | How to delete |
|---|---|---|
| Telegram bot | @BotFather | `/deletebot` |
| Private Telegram group with the bot | Telegram | remove the bot or delete the group |
| Worker `inreach-telegram` with secrets `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `MAPSHARE_PASSWORD`, `OWNER_NAME`, `HEARTBEAT_URL` and a cron every minute | Cloudflare → Workers & Pages | `npx wrangler delete inreach-telegram` (the cron goes with it) |
| KV namespace `inreach-telegram-state` | Cloudflare → Storage & Databases → KV | `npx wrangler kv namespace delete --namespace-id <id from wrangler.toml>` |
| Email Routing on the subdomain (its MX and SPF records) | Cloudflare → your domain → Email Routing → Settings → Subdomains | remove the subdomain; its DNS records go with it |
| Routing rule `inreach@sat.example.com` → Worker | Cloudflare → your domain → Email Routing → Routes | `npx wrangler email routing rules delete example.com <rule-id>` |
| Garmin contact with the Worker's address, recipient of the presets and the three check-ins | explore.garmin.com | delete the contact, sync the device |
| MapShare on, with an access code (it replaced LiveTrack) | explore.garmin.com → Social | turn MapShare off, or *Switch to LiveTrack* |
| The pinned post, live locations, plans and alerts in the group; the owner's private chat with the bot, with the estimate and the tracks | Telegram | unpin and delete the messages |
| The watchdog's check, if `HEARTBEAT_URL` is set (the author's: the check `inreach-telegram` at healthchecks.io) | healthchecks.io, or a bot that takes heartbeats | delete the check or the job |
| SonarQube Cloud: the project `morgunovtech_inreach-telegram` (automatic analysis, no token here) and its GitHub App on this repository | sonarcloud.io; GitHub → Settings → Applications | delete the project on sonarcloud.io, remove the repository from the app's installation |

## How to delete the project completely

1. Go through the table above and delete each resource.
2. Revoke the bot token (@BotFather → `/revoke`) and delete `.dev.vars`.
3. Delete your fork or copy of the repository.

## Further reading

[docs/how-it-works.md](docs/how-it-works.md) · [CHANGELOG.md](CHANGELOG.md) · [SECURITY.md](SECURITY.md) · [CONTRIBUTING.md](CONTRIBUTING.md) · [CLAUDE.md](CLAUDE.md) (the rules for coding agents)

Not affiliated with Garmin or Telegram. Garmin, inReach and MapShare are trademarks of Garmin Ltd.

---
Built by [Semyon Morgunov](https://s.morgunov.tech) with Claude Code as pair programmer.
