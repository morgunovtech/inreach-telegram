# CLAUDE.md

General rules for every project (branches and PRs, worktrees, no twins, repos in `~`, secrets) live in `~/CLAUDE.md`. This file holds only what is specific to this project.

## Commands

- Install: `npm ci --ignore-scripts`
- Test / check (the same as CI): `npm test`, `npm run check` (wrangler dry-run), `npm audit --audit-level=high`
- Chat id for a new group: `npm run chat-id` (token from `.dev.vars`); the deployed cron reads the bot's updates every minute, so run it before the Worker does

## Deploy

Cloudflare Email Worker `inreach-telegram`, deployed by hand by the owner: `npm run deploy` from `main` — an agent deploys only after the owner's explicit «да» (`autoMode.soft_deny`). Proof: the *Current Version ID* wrangler prints, then a real message from the device in the group and, with tracking on, the live location moving there. Email Routing (in the docs: subdomain `sat.example.com`, rule `inreach@sat.example.com` → Worker) is a zone change: owner's «да» first. The real address is a secret like a token: never in git, a PR, an issue, a log or a report; find it with `npx wrangler email routing rules list <zone>`. Never touch the zone's apex MX — the owner's mail is at Proton.

## Conventions

- Logs never hold the text of a message, a position or an address: only what happened (`delivered …`, `refused: <check>`, Telegram's error).
- Text from a mail is data: escaped, direction marks cut, typed links defanged, previews off (`~/BOT_PRINCIPLES.md`, «Чужой текст»). Only links the Worker builds, plus Garmin's reply link matched by a strict pattern, are clickable.
- Telegram failure on the text → throw (Garmin retries); failure on the pin → log only (a retry would duplicate the text).
- Garmin's signature is not the owner's: only mail that `checkOwner` did not answer «no» to may count as a sign of life. A mail that fails it is delivered marked, never dropped. Docs say plainly that a name can be copied and the address is the lock.
- No public page: MapShare stays behind its access code, viewers cannot message or locate. The live location goes only to the private group. No Telegram → device channel through Garmin's reply page (scraping); MapShare is read only through its documented KML feed, never by scraping explore.garmin.com. SOS is not touched.
- The silence watch, the track's alarm and the SOS signal only post to the group; every alarm says it is not SOS and does not reach Garmin's response center (the SOS message: that the bot calls nobody), and a loud one names the number to call (`RESCUE_PHONE`). The bot answers only its owner, only in a private chat; in the group no keyboard and no answers (`~/BOT_PRINCIPLES.md`), except the button «👁 Вижу» under an alarm (the owner's word, 2027-01-01). Only an alarm has the button and repeats (`src/alarm.js`), one reminder at a time; the presser's name never goes to KV or a log.
- The cron's state is read and saved only through `withState` (`src/memory.js`). The cron writes KV only when the state changed (the free plan allows 1000 writes a day). KV holds only the last contact's time and position, the trip plan, whether tracking is on, when the trip began and the last one ended, the last SOS's times, the pinned post's text, message ids (with the alarm each belongs to) and counters; never message text. The watchdog's address (`HEARTBEAT_URL`) is a secret: never logged, not even inside an error.
- The group has one pin and is clean after a trip (`src/tidy.js`). Whatever posts to the group notes the message's id there. Nothing but an alarm's old reminder is deleted while a plan, an alarm or an SOS is open, the last known place is never deleted before the pinned post has it, and people's messages are never touched.
- The track of a trip (`src/route.js`) goes only to the owner's private chat, never to the group: it shows where the trip began and ended. KV and the logs get its times at most, never a point.
- Plan prices live in `wrangler.toml` `[vars]`, never in code. The estimate always says that Garmin's bill is the truth.
- Test fixtures use made-up names and positions, never the owner's real ones.
- Every text the chat sees lives in `src/i18n.js`, in Russian and English under the same keys; logs stay English. The owner's deployment speaks Russian: never change a Russian text as a side effect of an English one.

## Outside the repo

Keep the "What it creates outside the repo" table in README.md current whenever the project gains a bot, key, server, DNS record or hosted project.
