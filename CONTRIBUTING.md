# Contributing

Thanks for looking. This is a small Cloudflare Worker; issues and pull requests are welcome.

## Before you open an issue

- **A bug**: say what the device sent, what reached the group (or didn't), and the `npx wrangler tail inreach-telegram` lines around it. Never paste the bot token, the group's id, the MapShare access code or real positions.
- **A feature**: the Worker reads only what Garmin already sends — the mail and the documented MapShare KML feed. A proposal that needs scraping explore.garmin.com, driving Garmin's reply page, or touching SOS is out of scope.
- **A security problem**: don't open an issue, see [SECURITY.md](SECURITY.md).

## Working on the code

```bash
npm ci --ignore-scripts
npm test               # node:test, no network
npm run check          # bundles the Worker as `wrangler deploy` would, uploads nothing
npm audit --audit-level=high
```

CI runs the same, plus a gitleaks scan.

- `src/index.js` is the entry: `email` (Garmin's mail) and `scheduled` (the cron, `src/scheduled.js`: the live location and the estimate). The mail is checked in `src/auth.js`, parsed in `src/parse.js` and posted in `src/telegram.js`; the feed is `src/feed.js`, the estimate `src/estimate.js`, the trip plan `src/plan.js`, the track's alarm `src/track.js`, the SOS signal `src/sos.js`, the pinned post and the clean-up `src/tidy.js`, the saved state `src/memory.js`, the bot's private chat `src/bot.js`; every text the chat sees is in `src/i18n.js`.
- Text from a mail is data: escape it, cut direction marks, defang links, keep previews off.
- Telegram failing on the text throws (Garmin retries the mail); failing on the pin only logs (a retry would duplicate the text).
- Logs never hold message text, a position or an address. KV is written only when the state changed.
- Every message the bot posts to the group is noted (`noteSent` in `src/tidy.js`, or a `sent:` key from the mail handler), or it stays there after the trip.
- Plan prices live in `wrangler.toml` `[vars]`, never in code; the estimate always says that Garmin's bill is the truth.
- Every alarm of the silence watch and of the track says it is not SOS; the SOS message says the bot calls nobody.
- The bot speaks English and Russian: a new text goes into `src/i18n.js` in both languages, under the same key (`test/i18n.test.js` checks the keys and that no English text has a Cyrillic letter). README.md shows the English button texts, README.ru.md the Russian ones; keep both in step with the code.
- Test fixtures use made-up names and positions.

Open the pull request against `main`; CI must be green. Keep README.md and README.ru.md in step with what you change, and add a `CHANGELOG.md` entry for a change in behaviour.
