# Changelog

## 1.8.0 — 2027-01-03

The track of a trip comes to you by itself.

- A quarter of an hour after tracking is turned off (or «✅ I'm back» is pressed) the owner gets, in the private chat, a GPX file of the points that went by satellite. It is a rough line: the detailed recording stays on the device. The group gets nothing.
- New optional setting `DETAILED_BY_USB`: with «1» the message reminds you to connect the device to the Mac, where [inreach-usb](https://github.com/morgunovtech/inreach-usb) 0.3.0 can send the detailed track to the same chat.
- After the update the bot may send the track of a trip that ended in the last two days.

## 1.7.2 — 2027-01-02

The small mistakes found by playing whole trips, all at once.

- After a trip one message is left, not two: «is back» goes at the clean-up, because the pinned post says the same. When the next trip starts, that post goes too, and the map is the one thing pinned.
- After an alarm, a late point with a newer place (over 200 m away) is passed on to the group at once. Before, the group kept the older place.
- KV that refuses a write or answers with an old value no longer makes the bot repeat an alarm every minute. Two runs at once no longer do everything twice. A slow answer from Garmin can no longer erase a plan: the bot waits 20 seconds at most for one request.
- An empty feed right after points is taken for an outage, not for the device's silence, and at the turn of the month it does not wipe the old month's points. A point dated in the future no longer puts the alarm off.
- A plan that Telegram did not let into the group is not armed, and the owner is told. Before, it was armed silently.
- The plan's example says «every 9 h», not «every 2 h»: at rest the device sends a point about every 4 hours, so the old example gave false alarms in camp.
- When two alerts are due at once and the second one fails, the first is not repeated.
- The watchdog: a message that did not reach the owner is tried again in an hour instead of every 5 minutes, and is not lost when KV fails too. A service that answers a bare «OK» as `text/html` counts as working.

## 1.7.1 — 2027-01-01

- The bot now sees when the watchdog does not take its reports: a check deleted at healthchecks.io answers `200` «OK (not found)», which 1.7.0 took for a yes. A web page, a redirect or an address without `https://` is no longer taken for a working watchdog either. After half an hour the owner gets one message, and one more when it works again.

## 1.7.0 — 2027-01-01

An alarm that is hard to sleep through, and a watchdog over the bot.

- Every loud alarm (the track's silence, a plan's silence and return time, an SOS) has a button, «👁 I see it». Until somebody in the group presses it, a loud reminder comes every 15 minutes (`ALARM_REPEAT_MIN`), for a day. There is one reminder at a time, and the alarm then shows who pressed. Before, an alarm came once.
- The reminders end by themselves when the alarm does, and on «✅ I'm back».
- Optional secret `HEARTBEAT_URL`: every 5 minutes the bot reports there that it works, and that service writes to the owner when the reports stop. It reports only when Telegram answers, every alarm went out, the bot may write in the group and its state was saved.
- The bot now also asks Telegram for presses (`callback_query`), and answers only those of its alarm button in its own group.

## 1.6.0 — 2026-12-31

One message to read in the group, and nothing left in it after a trip.

- The guide is on the live location itself: its buttons say what is normal and when to call, and open the full guide. The separate guide message is gone, so in a trip the group has one pinned message.
- After a trip the bot cleans the group: 10 minutes after «✅ I'm back», or 12 hours after tracking was turned off if that was forgotten. Its maps, alarms, plans and the device's messages go; one pinned post stays. Not while a plan, an alarm or an SOS is open. If «I'm back» was not pressed, the post keeps the last known position. What people wrote is never deleted.
- Telegram lets a bot delete only messages younger than 48 hours: on a longer trip the older plans and device messages stay, and the live location is replaced silently every 30 hours.
- The spending estimate moved to the owner's private chat. The message it had in the group becomes the post that stays.
- «✅ I'm back» tells the group also when there was no plan and no alarm.
- The «pinned a message» lines of the bot's own pins are removed.
- KV: new keys `sent:<id>` with the time and ids of a device message, gone after 48 hours.

## 1.5.0 — 2026-12-31

Found by replaying whole trips on a copy of the bot, and one by a real device.

- A stop and a new start pressed one after the other can carry one time. The bot believed the stop: tracking counted as off, so there was no live location and no silence alarm until the next point. Now the later press wins.
- Each run reads the last 48 hours of the feed, not 6: an SOS or a stop that reaches Garmin many hours late is seen at once instead of on the next daily recount.
- The feed does not answer for 30 minutes and no track is on (for example, the access code changed before the trip): the owner gets a quiet private message, one more when it is back, and «📍 Status» says so. Before, nobody was told.
- The plan's alert no longer sticks when points sent before it arrive after it: the group hears that contact is back, and the next silence is told again.
- With a plan of rare contact, one silence gives one alarm, not two a minute apart.
- At a rest the live location stays open for 5 hours (`LIVE_STOP_AFTER_MIN` is now 300), and one that was closed at a rest reopens silently. It rang at every rare point, at night too.
- A stop that comes late closes the live location also when a later message has been read already.
- New: at the start of a trip the bot pins a short guide for the group, as an answer to the live location: what is normal, when to call, what to do at an alarm, what not to do.
- The silence alarm names a long rest in camp among the harmless reasons.

## 1.4.1 — 2026-12-31

- The live location opens as soon as the device reports that tracking is on, with the position of that event. A start sent without a GPS fix opens nothing: then the first track point with a fix does, as before. Until now it always waited for the first track point, and a device that is not moving may send none for hours: the group saw nothing although tracking was on.
- Development only: `ws` inside wrangler is raised to 8.23.4 (four denial-of-service advisories). The Worker does not contain it.
- Docs: contacts and check-in recipients are synced with the Garmin Explore app; Garmin Express over USB was named without a check. The check of the owner's name has been seen in production.

## 1.4.0 — 2026-12-28

- The sender's name is checked. Garmin signs the mail of every inReach, so the signature alone does not say whose device wrote. With the new secret `OWNER_NAME` (the name as Garmin writes it, «inReach message from …»), a mail under another name, or without one, reaches the group under a warning that it may be someone else's device, without a map pin. It is not a sign of life for the silence watch and the track's alarm, and is not in the month's count.
- Such a mail is marked, not dropped: a misspelled setting must not lose a real message.
- Without `OWNER_NAME` nothing changes. To turn the check on: `npx wrangler secret put OWNER_NAME`.
- The log line gains `owner=yes | no | unset`, never the name.
- Docs: use a hard-to-guess address for the Worker, because a name can be copied. The address in the docs is an example one.

## 1.3.0 — 2026-12-19

- An SOS seen in the MapShare feed goes to the group: one loud message with the last position, the number to call and a text for the rescuers, and one more when it is cancelled. It is a best effort: Garmin says that messages sent in SOS mode are omitted from ordinary feeds. The live location now follows points sent during an SOS too.
- Every loud alarm (SOS, the track, the plan) names the number to call, `RESCUE_PHONE` (112), and has a ready text with the position to read out.
- An alarm when the track goes silent, without a plan: tracking is on and no track point, message or check-in came for `TRACK_SILENCE_HOURS` (5, `0` turns it off), so the group gets one loud message with the last signal, the last position and what to do, and one more when a signal comes. «Tracking turned off» from the device or «✅ I'm back» ends it. While the MapShare feed does not answer, a quiet «cannot check» is posted instead. A trip that ended before the update raises nothing. «📍 Status» says when the alarm is due.
- A new trip's live location is pinned in the group, silently; the previous trip's one is unpinned then. The spending estimate stays pinned.
- The feed is read back over an outage and over the start of a month, so a «tracking turned off» sent then is not missed.
- A MapShare invitation: a reply link typed into it no longer turns its parsing off and lets the access code through; a typed «Do not reply until tomorrow» is kept; the code is hidden also under a full-width colon and on the line after its label.
- The access code set in `MAPSHARE_PASSWORD` is hidden inside a longer word too. A check-in whose text contains it is still counted as free.

## 1.2.1 — 2026-12-19

- A MapShare invitation (*Tracking → Share With* on the device) no longer reaches the group as Garmin wrote it, with the map's link and its access code. The card has the sender's name, the typed text, the time and, while a live location is running, a line that points to it; «no coordinates in the mail» is not said, because an invitation never has them.
- The access code set in `MAPSHARE_PASSWORD` is replaced with `•••` in the text and the sender's name of any mail, so a mail of an unknown shape does not show it either.
- Garmin's closing paragraph «To learn more about MapShare…» is cut like its other closing lines.
- An invitation is counted as a paid message, also when its text is one of the check-in texts. The log line gains `mapshare-invite`.

## 1.2.0 — 2026-12-14

- English. Everything the bot says — its private chat and buttons (🧭 Plan, ✅ I'm back, 📍 Status), the plan and the silence alerts in the group, the device messages, the pinned estimate — is in English or Russian, from one dictionary, `src/i18n.js`, with the same keys in both; a test renders every English text and fails on the first Cyrillic letter. The Russian texts are unchanged; the Russian help gains one line, «🌐 English: /lang».
- The language belongs to the chat: the first `/start` takes the owner's Telegram language (Russian stays Russian, anything else gets English), `/lang` switches at any time (`/lang en`, `/lang ru` pick one), and it is kept in KV with the state. `BOT_LANG` in `[vars]` is only the default for a new deployment; with neither, the bot speaks Russian, so a deployment that ran 1.1 keeps speaking Russian. A switch edits the pinned estimate into the new language in place.
- Buttons and plans are understood in both languages, whichever is on: `Route:`, `Contact: every 2 h` or `by 14:00`, `Back by: 20:00 15.12`, `If silent:` work as their Russian twins do.

## 1.1.1 — 2026-12-13

- The estimate counts messages and check-ins from the mail that reaches the Worker, and only track points from the MapShare feed. The feed holds only what was sent to MapShare, so on production it showed 0 messages after a real one. A mail is a check-in when its text is one of the three check-in texts. One KV key a month, `mail:YYYY-MM`, holds the two numbers. Mail delivered before 1.1.1 is not in December's count.

## 1.1.0 — 2026-12-13

- Live location: a cron reads the account's password-protected MapShare KML feed every 5 minutes. While tracking is on, the group gets one Telegram live location that moves only when a new point arrives and stops when tracking is turned off or no point came for `LIVE_STOP_AFTER_MIN` (180) minutes, enough for a 1–2 hour send interval. A failed move stops it and starts a new one, silently.
- Spending estimate: one pinned message, edited in place (no notifications), with the current month's track points × $0.10, text messages against the 50 included ($0.50 each over), «Check-in: N, бесплатно» apart, the total over the plan, the plan price and last month's total. Check-ins are told from paid text by Garmin's event type, and by the owner's three check-in texts in `CHECKIN_TEXTS` when the feed calls them text messages. It says plainly that it is an estimate, that weather requests are not in it, and that Garmin's bill is the truth. Prices are `[vars]` in `wrangler.toml`.
- Silence watch (dead-man's switch): the owner sends the bot a trip plan in a private chat (route, contact interval or a time, return time, what to do); the bot posts it to the group. If no mail, check-in or track point arrives by the expected time plus `SILENCE_GRACE_MIN` (30), the group gets one alert with the last contact, the last position and the plan, and one more when contact returns or when the return time passes without «✅ Вернулся». It does not replace SOS and never reaches Garmin's response center.
- The bot answers its owner in a private chat (the first `/start`, or `TELEGRAM_OWNER_ID`) with three buttons: 🧭 План, ✅ Вернулся, 📍 Статус. Updates are read with `getUpdates` by the cron, once a minute; no webhook.
- State in KV `inreach-telegram-state`: one key with the newest point, message ids, the month's event ids by kind, the last contact (time and position) and the plan, plus one key with the newest mail's time and position. Written only when it changes; no message text.
- Logs carry what happened and Garmin's event type names, never positions or text.
- README: an owner guide for before a trip (check-ins to the group, emergency contacts, a cheap tracking interval, a test).

## 1.0.0 — 2026-12-13

- Cloudflare Email Worker: a message sent from a Garmin inReach to `inreach@sat.example.com` arrives in a private Telegram group with its text, send time, coordinates, links to Google Maps, Yandex Maps and OpenStreetMap, Garmin's reply link and a map pin.
- Only Garmin's mail is accepted: header From `no.reply.inreach@garmin.com` and DMARC or DKIM passing for garmin.com in Cloudflare's own `Authentication-Results`; anything else gets a permanent SMTP reject.
- Telegram down → temporary SMTP failure, Garmin delivers again; a markup error → resent as plain text.
- Position and reply link are read from Garmin's own lines at the end of the mail, so coordinates, links or a "Do not reply…" typed in the message stay text and never move the pin. Checked on real mail from an inReach Mini 2.
- Logs without text, positions or addresses.
- `npm run chat-id` prints the id of the group the bot was added to.
