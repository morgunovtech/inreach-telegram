# inreach-telegram

Messages and positions from a Garmin inReach arrive in a private Telegram chat. The Garmin Messenger app and the phone are not involved. The device sends the message over the satellite network, Garmin mails it to an address on our domain, and a Cloudflare Email Worker turns the mail into a Telegram message plus a map pin.

Since 1.1 the same Worker also reads the account's password-protected MapShare feed every 5 minutes. While tracking is on, the group sees one Telegram live location that follows the track, and a pinned message estimates what the month costs.

```
inReach Mini 2 ──satellite──▶ Garmin ──mail──▶ inreach@sat.morgunov.tech
                                                │  Cloudflare Email Routing
                                                ▼
                                    Email Worker «inreach-telegram»
                                    checks Garmin's signature, reads text + Lat/Lon
                                                │  Bot API
                                                ▼
                                    private Telegram group: text · time · coordinates
                                    · Google / Yandex / OSM links · map pin
                                    · «Ответить на устройство» (Garmin's reply page)

MapShare feed (password) ──every 5 min──▶ same Worker (cron)
                                                │  KV «state»: newest point time, message ids, month's counts
                                                ▼
                                    the same group: one live location while tracking
                                    · a pinned spending estimate, edited in place
```

The device's firmware is not modified. SOS, tracking and the Garmin subscription stay exactly as they were. This project only reads the mail Garmin already sends to any e-mail recipient, and the MapShare feed Garmin documents for polling («About inReach KML Feeds» on support.garmin.com).

## What it does

- **Garmin mail only.** It accepts a mail only when the header From is `no.reply.inreach@garmin.com` *and* Cloudflare's own `Authentication-Results` header (the first one; lower ones are written by the sender) shows DMARC or DKIM passing for garmin.com. Anything else is refused with a permanent SMTP error, so nobody who learns the address can post a fake position.
- **One message, one pin.** The chat gets the text, the send time in `TIME_ZONE`, the coordinates, links to Google Maps, Yandex Maps and OpenStreetMap, and Garmin's reply link, then a silent map pin under it. Text from the mail is treated as data (the owner's bot rules for foreign text): it is escaped, direction marks are cut, typed links are defanged and link previews are off.
- **Nothing is lost when Telegram fails.** If Telegram rejects the message with a 429 or 5xx, or cannot be reached, the Worker throws. Cloudflare then answers Garmin with a temporary 4xx and Garmin delivers the mail again later. A 400 (markup) is resent as plain text. A failed pin is only logged, because throwing then would send the text twice.
- **Live location while tracking.** A cron reads the feed every 5 minutes. The first new track point opens one live location in the group (it rings once). Each new point moves it; nothing moves it otherwise. It stops when tracking is turned off on the device, or when no point came for `LIVE_STOP_AFTER_MIN` minutes (60; keep it above twice the device's tracking interval). If Telegram refuses to move it, the bot stops it and starts a new one, silently. A point without a GPS fix is counted but not shown. A message alone does not open a live location: it has its own pin from the mail.
- **A pinned spending estimate.** One message in the group, pinned silently and then only edited, so it never notifies. It shows the current month: track points × $0.10, text messages against the 50 included and $0.50 for each one over, check-ins (free) apart, the total over the plan and the plan price, plus last month's total over the plan. The feed names check-ins apart from free text (Garmin's event types «Text quick message received» and «Quick Text to MapShare received» against «Text message received» and «Msg to shared map received»), so check-ins are not counted as messages. Prices live in `wrangler.toml` `[vars]`. **It is an estimate; Garmin's bill is the truth**, and the message says so:
  - only what the device sends reaches the feed: messages received on the device are not in it, whether or not the plan counts them;
  - the month is the UTC month, while the plan renews on the 1st in Garmin's own time;
  - a reply to a MapShare «Locate» is counted as a track point (viewers cannot locate: that option is off);
  - each run reads the last 6 hours, and once a day the whole month is read again and replaces the count;
  - if the feed stops answering, the estimate says since when.
- **Logs without content.** Workers Logs keep `delivered (dmarc pass): text=yes position=yes pin=yes reply-link=yes` or `refused: <which check failed>`, never the text, the coordinates or the addresses. The cron logs `live: started | moved | restarted | stopped (…)`, `estimate: edited | sent and pinned`, `feed: HTTP <status>`, the month's counts by kind once a day, and the names of event types it does not know. Invocation logs are off. KV keeps no positions and no text.

**What it does not do:**
- It does not replace SOS. An SOS goes to Garmin's response center as before. Keep real people as emergency contacts on explore.garmin.com.
- There is no public page: the MapShare map and its feed need the access code, viewers can neither message nor locate the device, and the live location goes only to the private group.
- There is no Telegram → device channel run by the bot. Garmin's terms give recipients one way to answer: the reply page linked in every message («Ответить на устройство»), which anyone in the group can open. Driving that page from the bot would be scraping Garmin's site, so it is not done.

## Setup

Once, in this order. Steps 3 and 4 change Cloudflare and are done by the owner, or by an agent after the owner's explicit «да».

1. **Bot.** In @BotFather: `/newbot`, then put the token in `.dev.vars` (gitignored) as `TELEGRAM_BOT_TOKEN=…`. Leave the bot's privacy mode on: it reads nothing in the group.
2. **Group.** Create a private group with the people who should get the messages and add the bot. Send `/start@<bot_username>` there (the bot does not see ordinary messages in privacy mode), then run `npm run chat-id`. It prints the group's id (a negative number).
3. **Secrets and deploy.**
   ```bash
   npx wrangler secret put TELEGRAM_BOT_TOKEN
   npx wrangler secret put TELEGRAM_CHAT_ID
   npm run deploy
   ```
4. **Email Routing on the subdomain.** The apex `morgunov.tech` receives mail at Proton Mail, and its MX records must not change. Routing lives on the subdomain `sat.morgunov.tech`:
   - Cloudflare → morgunov.tech → Email → Email Routing → Settings → *Subdomains* → add `sat`. This adds MX and SPF records for `sat.morgunov.tech` only (API: `POST /zones/<zone>/email/routing/dns` with `{"name": "sat.morgunov.tech"}`);
   - the route:
     ```bash
     npx wrangler email routing rules create morgunov.tech \
       --name inreach-telegram --match-type literal --match-field to \
       --match-value inreach@sat.morgunov.tech \
       --action-type worker --action-value inreach-telegram
     ```
5. **Garmin.** On [explore.garmin.com](https://explore.garmin.com):
   - *Contacts* → add a contact, e.g. «Telegram», with the e-mail `inreach@sat.morgunov.tech`;
   - *Messages* → *Preset Messages* → set the recipients of the presets to that contact;
   - sync the device once, with Garmin Express over USB or the Garmin Explore app. After that no phone is needed in the field.

   From the device: *Messages* → *New Message* → «Telegram» → type or pick a quick text, or send a preset. Each message carries the position when the device has a GPS fix. Whether presets and typed messages count against the plan's message allowance depends on the plan: see explore.garmin.com → Account.
6. **MapShare, for the live location and the estimate.** On explore.garmin.com → *Social*: switch from LiveTrack to MapShare (only one can be on), open *MapShare Settings*, set an *Access Code* of 12+ characters and leave «Allow map viewers to send you messages» and «… to locate you» off (both cost money). Then turn MapShare on. The map's id (the end of `share.garmin.com/<id>`) goes in `MAPSHARE_NAME` in `wrangler.toml`, the access code in a secret:
   ```bash
   npx wrangler secret put MAPSHARE_PASSWORD
   ```
   The KV namespace for the state, once: `npx wrangler kv namespace create inreach-telegram-state`, its id in `wrangler.toml`. The bot pins the estimate: in a basic group every member may pin by default; otherwise give the bot the «Pin messages» right. Then `npm run deploy`; the cron starts by itself.

## Check

```bash
npm ci --ignore-scripts
npm test               # node:test, no network
npm run check          # bundles the Worker as `wrangler deploy` would, uploads nothing
npm audit --audit-level=high
```

CI runs the same commands on every PR.

## Deploy

By hand, by the owner: `npm run deploy` from `main`. The output's *Current Version ID* proves the deploy. The end-to-end check is a real message from the device: it shows up in the group a minute or two after the device says *Sent*. `npx wrangler tail inreach-telegram` shows `delivered …` or `refused: …` as it happens, and the cron's lines every 5 minutes. With tracking on, the live location appears in the group within 5 minutes of the first point reaching the feed.

## What it creates outside the repo

| Resource | Where | How to delete |
|---|---|---|
| Telegram bot | @BotFather | `/deletebot` |
| Private Telegram group with the bot | Telegram | remove the bot or delete the group |
| Worker `inreach-telegram` with secrets `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `MAPSHARE_PASSWORD` and a cron every 5 minutes | Cloudflare → Workers & Pages | `npx wrangler delete inreach-telegram` (the cron goes with it) |
| KV namespace `inreach-telegram-state` | Cloudflare → Storage & Databases → KV | `npx wrangler kv namespace delete --namespace-id b63dcad4780f46958927e70471d639d3` |
| Email Routing on the subdomain `sat.morgunov.tech` (its MX and SPF records) | Cloudflare → morgunov.tech → Email Routing → Settings → Subdomains | remove the subdomain; its DNS records go with it |
| Routing rule `inreach@sat.morgunov.tech` → Worker | Cloudflare → morgunov.tech → Email Routing → Routes | `npx wrangler email routing rules delete morgunov.tech <rule-id>` |
| Contact and preset recipients `inreach@sat.morgunov.tech` | explore.garmin.com | delete the contact, sync the device |
| MapShare on, with an access code (it replaced LiveTrack) | explore.garmin.com → Social | turn MapShare off, or *Switch to LiveTrack* |
| Pinned estimate and live locations in the group | Telegram | unpin and delete the messages |

## How to delete the project completely

1. Go through the table above and delete each resource.
2. Revoke the bot token (@BotFather → `/revoke`) and delete `.dev.vars`.
3. Delete the GitHub repository and the local copy in `~`.
4. Remove the project from `~/PROJECTS.md` and run `projects-map --update ~/PROJECTS.md`.
