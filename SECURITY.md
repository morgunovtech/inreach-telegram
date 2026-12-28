# Security

Please report vulnerabilities privately: on GitHub open **Security → Report a vulnerability** in this repository. Don't open a public issue for them. Fixes go to the latest `main`; there are no maintained older versions.

## What the Worker holds and how it treats it

- **Secrets.** The bot token, the group's id and the MapShare access code and the owner's name are Worker secrets (`npx wrangler secret put`), never in the repository; locally the token lives in `.dev.vars`, which is gitignored. CI scans every PR for secrets with gitleaks.
- **Who may post.** Only mail whose header From is `no.reply.inreach@garmin.com` and whose first `Authentication-Results` header — the one Cloudflare adds — shows DMARC or DKIM passing for garmin.com. Anything else gets a permanent SMTP reject.
- **Whose device.** Garmin's signature proves that the mail came from an inReach, not from yours: every inReach user's mail passes it. Two things narrow it down.
  - **The address is the lock.** Use a hard-to-guess one (README, «Setup», step 6), give it only to your Garmin contact and never publish it. If it became known, make a new one, move the Garmin contact to it, and delete the old routing rule.
  - **`OWNER_NAME` is the second check.** A mail under another name, or without one, comes marked as possibly someone else's device, without a pin, and does not count as a sign of life. It stops a stranger's or a mistaken message from passing for yours. It does not stop someone who knows both the address and your name: a Garmin account can be given any name, and a text can imitate an invitation. Nothing else in the mail identifies the device. Without the setting, every mail Garmin signed counts as yours.
- **Text from the mail is data.** It is escaped, direction marks are cut, typed links are defanged and link previews are off. Only the links the Worker builds (maps) and Garmin's reply link, matched by a strict pattern, are clickable. Positions and the reply link are read from Garmin's own lines at the end of the mail, so coordinates typed in a message stay text.
- **The map's access code stays out of the chat.** Garmin's MapShare invitation carries it in plain text: the Worker drops the link and the password line (in a wording it does not know, it hides the value), and replaces the code set in `MAPSHARE_PASSWORD` with `•••` in the text and the sender's name of any mail.
- **Who the bot answers.** One owner, in a private chat: the first `/start`, or `TELEGRAM_OWNER_ID` when set. Everyone else, and everything in the group, gets no answer.
- **No public surface.** The Worker answers no HTTP requests (`workers_dev = false`, no routes, no webhook: the bot's updates are pulled with `getUpdates`). MapShare stays behind its access code; viewers can neither message nor locate the device.
- **Logs and storage.** Logs say what happened (`delivered …`, `refused: <check>`), never the text, a position or an address; invocation logs are off. KV holds the last contact's time and position, the trip plan, whether tracking is on, the last SOS's times, message ids and counters, never message text.
- **Not SOS.** The SOS message, the silence watch and the track's alarm only post to the Telegram group. They call nobody, never reach Garmin's response center and do not replace the device's SOS button.
- **Supply chain.** One runtime dependency (`postal-mime`, pinned), `npm audit` in CI, Dependabot for npm and the Actions, all Actions pinned to a commit.
