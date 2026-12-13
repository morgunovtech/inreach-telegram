# inreach-telegram

Messages and positions from a Garmin inReach arrive in a private Telegram chat. The Garmin Messenger app and the phone are not involved. The device sends the message over the satellite network, Garmin mails it to an address on our domain, and a Cloudflare Email Worker turns the mail into a Telegram message plus a map pin.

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
```

The device's firmware is not modified. SOS, tracking and the Garmin subscription stay exactly as they were. This project only reads the mail Garmin already sends to any e-mail recipient.

## What it does

- **Garmin mail only.** It accepts a mail only when the header From is `no.reply.inreach@garmin.com` *and* Cloudflare's own `Authentication-Results` header (the first one; lower ones are written by the sender) shows DMARC or DKIM passing for garmin.com. Anything else is refused with a permanent SMTP error, so nobody who learns the address can post a fake position.
- **One message, one pin.** The chat gets the text, the send time in `TIME_ZONE`, the coordinates, links to Google Maps, Yandex Maps and OpenStreetMap, and Garmin's reply link, then a silent map pin under it. Text from the mail is treated as data (the owner's bot rules for foreign text): it is escaped, direction marks are cut, typed links are defanged and link previews are off.
- **Nothing is lost when Telegram fails.** If Telegram rejects the message with a 429 or 5xx, or cannot be reached, the Worker throws. Cloudflare then answers Garmin with a temporary 4xx and Garmin delivers the mail again later. A 400 (markup) is resent as plain text. A failed pin is only logged, because throwing then would send the text twice.
- **Logs without content.** Workers Logs keep `delivered (dmarc pass): text=yes position=yes pin=yes reply-link=yes` or `refused: <which check failed>`, never the text, the coordinates or the addresses. Invocation logs are off.

**What it does not do:**
- It does not replace SOS. An SOS goes to Garmin's response center as before. Keep real people as emergency contacts on explore.garmin.com.
- There is no public page and no track: the position goes only to the private chat.
- There is no Telegram → device channel run by the bot. Garmin's terms give recipients one way to answer: the reply page linked in every message («Ответить на устройство»), which anyone in the group can open. Driving that page from the bot would be scraping Garmin's site, so it is not done.
- Live position (MapShare feed → Telegram live location) is not part of v1.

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

## Check

```bash
npm ci --ignore-scripts
npm test               # node:test, no network
npm run check          # bundles the Worker as `wrangler deploy` would, uploads nothing
npm audit --audit-level=high
```

CI runs the same commands on every PR.

## Deploy

By hand, by the owner: `npm run deploy` from `main`. The output's *Current Version ID* proves the deploy. The end-to-end check is a real message from the device: it shows up in the group a minute or two after the device says *Sent*. `npx wrangler tail inreach-telegram` shows `delivered …` or `refused: …` as it happens.

## What it creates outside the repo

| Resource | Where | How to delete |
|---|---|---|
| Telegram bot | @BotFather | `/deletebot` |
| Private Telegram group with the bot | Telegram | remove the bot or delete the group |
| Worker `inreach-telegram` with secrets `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | Cloudflare → Workers & Pages | `npx wrangler delete inreach-telegram` |
| Email Routing on the subdomain `sat.morgunov.tech` (its MX and SPF records) | Cloudflare → morgunov.tech → Email Routing → Settings → Subdomains | remove the subdomain; its DNS records go with it |
| Routing rule `inreach@sat.morgunov.tech` → Worker | Cloudflare → morgunov.tech → Email Routing → Routes | `npx wrangler email routing rules delete morgunov.tech <rule-id>` |
| Contact and preset recipients `inreach@sat.morgunov.tech` | explore.garmin.com | delete the contact, sync the device |

## How to delete the project completely

1. Go through the table above and delete each resource.
2. Revoke the bot token (@BotFather → `/revoke`) and delete `.dev.vars`.
3. Delete the GitHub repository and the local copy in `~`.
4. Remove the project from `~/PROJECTS.md` and run `projects-map --update ~/PROJECTS.md`.
