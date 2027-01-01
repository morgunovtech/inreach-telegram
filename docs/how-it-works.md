# How it works

The engineering detail behind the [README](../README.md): what the Worker does with a mail, with the MapShare feed and with the owner's messages, and what it does when something fails. The values in capitals are settings in [`wrangler.toml`](../wrangler.toml); the numbers in brackets are the ones set there.

```
inReach ──satellite──▶ Garmin ──mail──▶ inreach@sat.example.com
                                         │  Cloudflare Email Routing
                                         ▼
                             Email Worker «inreach-telegram»
                             checks Garmin's signature and the sender's
                             name, reads text + Lat/Lon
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
                             · its buttons are the guide for the group
                             · after the trip: one pinned post, the rest deleted
                             · the plan, and an alert if contact is overdue
                             · an alarm when the track goes silent
                             · a reminder until somebody presses its button
                             · an SOS seen in the feed
```

The device's firmware is not modified. SOS, tracking and the Garmin subscription stay as they were. The Worker only reads the mail Garmin already sends to any e-mail recipient, and the MapShare feed Garmin documents for polling («About inReach KML Feeds» on support.garmin.com).

Contents: [the mail](#the-mail) · [a MapShare invitation](#a-mapshare-invitation) · [the live location](#the-live-location) · [the clean-up](#the-clean-up) · [the spending estimate](#the-spending-estimate) · [the rough track](#the-rough-track) · [an SOS in the feed](#an-sos-in-the-feed) · [the track's alarm](#the-tracks-alarm) · [the silence watch](#the-silence-watch) · [the reminders](#the-reminders) · [the watchdog](#the-watchdog) · [a bad hour](#when-kv-or-garmin-has-a-bad-hour) · [the language](#the-language) · [what it does not do, and why](#what-it-does-not-do-and-why)

## The mail

**Garmin mail only.** A mail is accepted only when the header From is `no.reply.inreach@garmin.com` (`ALLOWED_SENDERS`) *and* Cloudflare's own `Authentication-Results` header (the first one; lower ones are written by the sender) shows DMARC or DKIM passing for garmin.com. Anything else is refused with a permanent SMTP error.

**Whose device.** Garmin signs the mail of every inReach the same way, so the signature does not say who wrote. The only thing in a mail that names the sender is the name on the Garmin account, in the subject («inReach message from …») or in the first line of a MapShare invitation in English; the reply link is new for every message and the position proves nothing. The Worker compares that name with the secret `OWNER_NAME`: the whole name, ignoring case and extra spaces. It finds the name in Garmin's English and Russian mails; in another language there is no name to compare, so leave the setting out.

| `OWNER_NAME` | The group gets | Sign of life, month's count | Log |
|---|---|---|---|
| matches | the message and its pin | yes | `owner=yes` |
| does not match, or the mail has no name | the message under a warning that it may be someone else's device, no pin | no | `owner=no` |
| not set | the message and its pin | yes | `owner=unset` |

A message that does not match is delivered on purpose: the setting may be misspelled, or the Garmin account renamed, and a real message must not vanish because of that. It does not count as contact, so a mistake in the setting can bring a false silence alarm rather than hide a real one. Without the setting the Worker behaves as it did before 1.4.0. A name can be copied, so the check does not replace a hard-to-guess address: [SECURITY.md](../SECURITY.md).

**One message, one pin.** The group gets the text, the send time in `TIME_ZONE`, the coordinates, links to Google Maps, Yandex Maps and OpenStreetMap, and Garmin's reply link, then a silent map pin under it. A mail without a GPS position says so and gets no pin. Text from the mail is treated as data: it is escaped, direction marks are cut, typed links are defanged and link previews are off.

**When Telegram fails.** If Telegram rejects the message with a 429 or 5xx, or cannot be reached, the Worker throws, so that Cloudflare answers Garmin with a temporary 4xx and Garmin delivers the mail again later. A 400 (markup) is resent as plain text. A failed pin is only logged, because throwing then would send the text twice.

## A MapShare invitation

The device's *Tracking → Share With* mails the map's link and its access code in plain text. The group gets only the text typed with it, the time and, while a live location is running, a line that points to it. The code set in `MAPSHARE_PASSWORD` is replaced with `•••` in the text and the sender's name of any mail.

## The live location

A cron runs every minute and reads the feed every 5 minutes. The first event that shows tracking is on («Tracking turned on», a changed interval or a track point) opens one live location in the group (it rings once) and pins it silently; the previous trip's one is unpinned then. Each new event with a position moves it; nothing moves it otherwise.

A device that is not moving sends points more rarely: owners report one in 4 hours until it moves again, and Garmin does not document it. The live location then stands still. If it stops after `LIVE_STOP_AFTER_MIN`, the next point opens a new one, silently.

The device stamps its events in coarse steps (15 seconds, as seen here), so «Tracking turned off» and «turned on» pressed one after the other can carry one time. Garmin's event ids then tell which came last.

It stops when tracking is turned off on the device, or when no point came for `LIVE_STOP_AFTER_MIN` minutes (300: above the 4 hours of a device at rest, and the same as the silence alarm; keep it above the interval you use). If Telegram refuses to move it, the bot stops it and starts a new one, silently.

A point without a GPS fix is counted but not shown. A start without a fix opens nothing: the first track point with a fix does. A message alone does not open a live location: it has its own pin from the mail.

### The guide for the group

A live location cannot carry a text, but it can carry buttons, so the guide is on the map itself: three short lines (the point updates by itself, still at night is normal, still for 4 hours in the daytime means call) and one for the rest. Each opens the full page, [guide.md](guide.md) or [guide.ru.md](guide.ru.md). When the map stops, its buttons say so. If Telegram refuses the buttons, the map goes out, moves and stops without them.

**An injured person can look like a camp.** A device that lies still but works goes on sending its rare points, so no alarm comes. The bot cannot tell the two apart; the guide asks the group to call when the point has not moved for about four hours in the daytime and nobody spoke of a stop. A plan with a return time covers it too.

## The clean-up

The group has one pinned message at a time: the live location in a trip, otherwise a post that says there is no trip now. The bot also removes the «pinned a message» lines of its own pins.

A trip is over when the owner pressed «✅ I'm back» (10 minutes later, so that a tap by mistake can be undone: a new track point or a new plan cancels it), or, if that was forgotten, 12 hours after tracking was turned off on the device. Nothing is cleaned while a plan, an alarm or an SOS is open, or while the feed does not answer. While an SOS is open, the post says so. An SOS whose cancel never reached the feed holds the clean-up for a day after its last sign.

Then the post is written first, and only after that the maps, the alarms, the plans and the device's messages go. If «I'm back» was not pressed, the post keeps the last known position.

- What people wrote is never deleted: the bot deletes only by the ids of its own messages.
- Telegram lets a bot delete only messages younger than 48 hours. So in a long trip the map is replaced silently by a new one every 30 hours, and old alarms go before they are two days old. A plan, an SOS message and the device's messages stay as long as the trip lasts: on a trip longer than two days the older ones stay for good, unless you delete them by hand.
- «Is back» goes too: the pinned post says the same, with the time. What came after it stays for up to two days, so that everybody has time to read it.
- When the next trip's map is pinned, the post goes as well, so the map is the one message of the bot. A post older than two days cannot be deleted: the bot unpins it, and it says that a trip is on.
- After a clean-up, points older than the end of the trip open no new map.

## The spending estimate

One message in the owner's private chat with the bot, pinned silently and then only edited, so it never notifies. (Until 1.6.0 it was pinned in the group.) Without an owner there is no estimate. It shows the current month: track points × $0.10, text messages against the 50 included and $0.50 for each one over, check-ins on a line of their own (free), the total over the plan and the plan price, plus last month's total over the plan.

Track points are counted from the MapShare feed. Messages and check-ins are counted from the mail that reaches the Worker, because the feed holds only what was sent to MapShare: a message to an e-mail contact never appears in it. A mail is a check-in when its text is one of the three check-in texts in `CHECKIN_TEXTS` (Garmin does not let them be edited); anything else is a paid message. Quick texts are paid messages, even the one that reads like a check-in; so is a MapShare invitation.

The prices live in `wrangler.toml` `[vars]` and are the ones of the author's Essential plan; set yours. **It is an estimate; Garmin's bill is the truth**, and the message says so:

- messages received on the device, and messages sent only to other recipients (not to the Worker's address), are not counted, whether or not the plan counts them;
- weather requests never reach the Worker, so they are missing from the estimate although Garmin counts them as messages;
- the month is the UTC month, while the plan renews on the 1st in Garmin's own time;
- a reply to a MapShare «Locate» is counted as a track point (keep that option off for viewers);
- each run reads the last 48 hours, and once a day the whole month is read again and replaces the count;
- if the feed stops answering, the estimate says since when.

## The rough track

After a trip the owner gets, in the private chat, a GPX file of the points that went by satellite. The group gets nothing: a track shows where the trip started and ended, which may be the owner's door.

- **When.** 15 minutes after the last «Tracking turned off», so that late points arrive. Tracking turned on again within that time goes on with the same trip; later, it starts a new one. «✅ I'm back» with the track still on ends the trip too, and so does a week of silence, at the last point. A new «Tracking turned on» with no stop before it (the battery died) closes the old trip at its last point.
- **What is kept.** Times only: when the trip began, its newest point, when the last trip ended. The points are read from the feed when the file is made, for a trip over 47 hours with a request of its own.
- **What is in the file.** The points with a GPS fix, in the order of time, without heights. With one point or none there is no file, and the owner is told so.
- **When it fails.** Telegram or Garmin is down: the next reading of the feed tries again, for a day. Telegram refuses the file (400 or 403): no second try. An alarm never waits for it: the track goes last. An answer lost on the way from Telegram can bring the same file twice.
- **Why it is rough.** The feed has only what was paid for and sent, one point in 2 hours with the author's settings. The device records the path in detail, but Garmin gives that recording away only by cable, or by hand from the Garmin Explore app. [inreach-usb](https://github.com/morgunovtech/inreach-usb) takes it off by cable and can send it to the same chat. `DETAILED_BY_USB = "1"` adds a line about it to the message; leave it out if you do not use that tool.

## An SOS in the feed

When the MapShare feed shows an SOS from the device, the group gets one loud message: the last position, the number to call (`RESCUE_PHONE`, 112) and a ready text to read out to the rescuers. One more comes when the SOS is cancelled, or when the feed stops showing it without a cancel (which, the message says, is no all-clear). The live location keeps following the points.

**Do not count on it.** Garmin documents the events «Emergency initiated / confirmed / canceled», but also says that messages sent in SOS mode are omitted from ordinary feeds, and no real SOS has been seen here. No message does not mean no SOS.

## The track's alarm

It needs no plan. While tracking is on and no signal of any kind (a track point, a message, a check-in) came for `TRACK_SILENCE_HOURS` (5; `0` turns the alarm off) hours, the bot posts one alarm to the group ([with reminders](#the-reminders)): when the device was last heard from, the last known position with map links, what to do, the number to call and a text for the rescuers. The next signal gets one more message.

- «Tracking turned off» from the device ends the watch; so does «✅ I'm back», until the next point. After a week of silence the watch ends by itself.
- With a plan that expects contact more rarely than `TRACK_SILENCE_HOURS`, the alarm waits for the plan's interval plus its grace. A silence the plan's alert has already reported is not reported twice.
- If Garmin's feed itself has not answered, the bot says quietly that it cannot check, which is not an alarm. An empty feed counts as no answer while the last point must still be in it: points do not leave the map by themselves. (After you clear the map's history the bot says so too, for two days at most.)
- A point sent after the last known place can come late, when the alarm is out, and still be too old to end it. If it is more than about 200 m from the place in the alarm, the group gets the newer place, once for each. After «not back in time» the same goes for points sent before that alert; the later ones only move the map.
- A false alarm is possible: in a deep gorge, at a long rest when one of the rare points is lost, or when the device is switched off before «tracking turned off» has been sent. Stop tracking first and leave the device on under open sky for a few minutes.
- With the send interval off no points come, so the alarm does not work then.
- With no track on, or with `TRACK_SILENCE_HOURS` at `0`, a feed that has not answered for 30 minutes is told to the owner in the private chat, silently, once, and once more when it is back: until then the bot would miss the start of a track.

## The silence watch

A dead-man's switch for a trip that needs more than the track's alarm. The owner sends the bot, in a private chat, a plan: the route, how often to expect contact (every N hours, or once by a given time), the return time, and what the group should do if the device goes silent. The bot posts the plan to the group. If Telegram refuses that post, the plan is not accepted and the owner is told, as soon as Telegram takes that message.

At rest the device sends a point about every 4 hours, so for a trip with a night out «every 9 h» survives one lost point, and less than 5 hours gives false alarms in camp.

Any sign of life counts as contact: a mail from the owner's device ([whose device](#the-mail)), a check-in, a track point. If none arrives by the expected time plus `SILENCE_GRACE_MIN` (30) minutes, the bot posts one alarm to the group ([with reminders](#the-reminders)): when the device was last heard from, the last known position with map links, the plan, the number to call and a text for the rescuers. When contact returns it posts once more, with how long the silence lasted.

If nobody has pressed «✅ I'm back» by the return time (plus the same grace), the group gets one more alert. A plan nobody closed is dropped a week after its return time.

## The reminders

One notification at night is easily slept through. So every loud alarm (the track's, the two of a plan, an SOS) has a button, «👁 I see it», and while nobody has pressed it, the group gets a loud reminder every `ALARM_REPEAT_MIN` (15; `0` turns the button and the reminders off) minutes, for 24 hours. After that the last reminder goes, and the button on the alarm stays.

- There is one reminder at a time: the new one answers the alarm, and the one before it is deleted.
- Anybody in the group may press, on the alarm or on the reminder. The reminder goes, and the button turns into the name of whoever pressed, so the others know who has taken it. The bot reads presses once a minute: the name appears within a minute, and Telegram's own spinner may run out before that. The name stays in the group: it is neither stored nor logged, so if Telegram does not take it at once, the button says only that the alarm was seen.
- A press answers the alarms up to that message. An alarm that comes later starts its own reminders.
- The reminders also end when the alarm does: a signal came, tracking was turned off, the SOS was cancelled, or the owner pressed «✅ I'm back».
- What is not an alarm (contact is back, the feed is down, an SOS that is over) comes once, without a button.
- If Telegram refuses the button, the alarm goes out without it, once.

## The watchdog

A broken bot looks like a quiet trip. With the secret `HEARTBEAT_URL` set, the Worker sends an empty GET to that address every 5 minutes, and the service behind it ([healthchecks.io](https://healthchecks.io), or a bot that takes heartbeats) writes to the owner when the requests stop. It is sent at the end of a run only if, in that run, Telegram gave the bot its updates, the group got every alarm and reminder there was to send, the bot may still write in the group, and the state was saved. A Worker that no longer runs, a revoked token, a bot removed or muted in the group and a state that could not be saved (KV's daily limit is used up; seen once there is something to save) all look the same from there: silence.

If the service does not take the requests for half an hour, the bot tells the owner once (if the message does not go out, it tries again in an hour), and once more when it does again: a watchdog that lost its check would stay silent when the bot breaks. A `200` alone is not enough: healthchecks.io answers a deleted check with `200` and «OK (not found)», and a web page or a redirect instead of a check's address is no report either.

It does not see two things: that Garmin's mail has stopped reaching the Worker, and that Garmin's feed does not answer. The second has [its own messages](#the-tracks-alarm). And it writes to the owner, who may be out of reach on a trip: the group does not learn of it.

## When KV or Garmin has a bad hour

- KV can refuse a write (the free plan takes 1000 a day) or answer with a value of a minute ago. The Worker remembers what it saved last and goes on from there, so the group does not hear one alarm every minute. This lives in the memory of the running copy: if Cloudflare starts a new one while KV still refuses, an alarm can be repeated.
- Two runs at once would do everything twice. In one copy of the Worker the second one does nothing; two copies at the same minute are still possible, and rare.
- One request waits at most 20 seconds for Garmin and 30 for Telegram. A run that still hangs for more than 5 minutes is taken over by the next one and saves nothing after that; what it has sent can then be sent again.
- At the turn of the month an empty feed does not wipe the old month. It is closed when the feed has points again, or after two days with the points counted so far.

## The language

Everything the bot says (its private chat, the plans and alerts in the group, the device messages, the buttons under the map, the estimate) is in the chat's language, English or Russian. The first `/start` takes the owner's Telegram language (Russian stays Russian, anything else gets English); `/lang` switches at any time, and the estimate, the pinned post and the buttons are edited into the new language in place. `BOT_LANG` in `[vars]` (`en` or `ru`) sets the language for a new deployment instead; with neither, the bot speaks Russian. Buttons and plans are understood in both languages.

## What it does not do, and why

- **It does not replace SOS.** The SOS message, the silence watch and the track's alarm only post to the Telegram group. They call nobody, and never reach Garmin's response center (IERCC). An SOS goes to Garmin's response center as before, from the device's SOS button only. An alert also depends on the group reading Telegram, and on Garmin, Cloudflare and Telegram being up.
- **There is no public page.** The Worker answers no HTTP requests, and the live location goes only to the private group. With the settings from the README's [Setup](../README.md#setup), the MapShare map and its feed need the access code, and viewers can neither message nor locate the device.
- **There is no Telegram → device channel run by the bot.** Recipients answer on Garmin's reply page, linked in the message, which anyone in the group can open. Driving that page from the bot would be scraping Garmin's site, so it is not done.
