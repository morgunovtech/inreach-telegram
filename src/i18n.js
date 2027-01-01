// Every text the chat sees, in Russian (the original) and English: one
// dictionary, the same keys in both (test/i18n.test.js checks it and renders
// every English text, failing on the first Cyrillic letter). Logs stay English
// and are not here.
//
// The language belongs to the chat (~/BOT_PRINCIPLES.md: the chat beats the
// config): the owner switches it with /lang, and the first /start takes the
// owner's Telegram language. It is kept in KV with the rest of the state.
// BOT_LANG in [vars] is only the default before that; without it the bot
// speaks Russian, as it did before 1.2.0.

export const LANGS = ["ru", "en"];
const FALLBACK = "ru";

export function validLang(lang) {
  const l = String(lang || "").trim().toLowerCase();
  return LANGS.includes(l) ? l : null;
}

export function langOf(env, state) {
  return validLang(state?.lang) || validLang(env?.BOT_LANG) || FALLBACK;
}

// Telegram's language_code («ru», «en», «pt-br»…) to one of ours.
export function fromTelegram(code) {
  return /^ru\b/i.test(String(code || "")) ? "ru" : "en";
}

export function t(lang, key, ...args) {
  const v = (STRINGS[lang] || STRINGS[FALLBACK])[key];
  return typeof v === "function" ? v(...args) : v;
}

const ru = {
  // Dates and times on every screen.
  locale: "ru-RU",
  months: [
    "Январь", "Февраль", "Март", "Апрель", "Май", "Июнь",
    "Июль", "Август", "Сентябрь", "Октябрь", "Ноябрь", "Декабрь",
  ],
  duration: (h, m) => {
    if (h && m) return `${h} ч ${m} мин`;
    return h ? `${h} ч` : `${m} мин`;
  },

  // A device message in the group.
  noText: "<i>Без текста — только место.</i>",
  sent: (when) => `Отправлено ${when}`,
  noCoords: "Координат в письме нет: устройство ещё не поймало GPS или место не отправлялось.",
  inviteNoText: "<i>Приглашение на карту MapShare, без текста.</i>",
  seeLive: "📍 Где сейчас — смотрите живую геопозицию в этом чате.",
  replyLink: "Ответить на устройство",
  replyNote: "(страница Garmin)",
  yandexMaps: "Яндекс Карты",
  notOwner:
    "⚠️ <b>Возможно, это чужой прибор.</b> Имя отправителя не совпало с тем, что записано в настройках бота. Пока не проверите, не считайте это вестью от своего человека: тревогу о тишине такое сообщение не снимает. Если оно настоящее, проверьте имя в настройках.",

  // The bot's private chat.
  btnPlan: "🧭 План",
  btnBack: "✅ Вернулся",
  btnStatus: "📍 Статус",
  help: [
    "Я пересылаю в группу сообщения с inReach, веду живую геопозицию, пока включён трек, а после похода убираю за собой. Оценка расходов закреплена здесь.",
    "",
    "Если трек включён, а сигнала нет несколько часов, я сам напишу группе. Закончил — останови трек на приборе.",
    "Для сложного выхода пришли план («🧭 План»): если связи не будет вовремя, я напишу группе. Вернулся — «✅ Вернулся».",
    "Это не SOS: я никого не вызываю. SOS — только кнопкой на устройстве.",
    "",
    "🌐 English: /lang",
  ].join("\n"),
  langSet: "Язык: русский.",
  noPlanToClose: "Плана и так нет.",
  closedToOwner: "План закрыт, группа знает.",
  accepted: "План принят и отправлен в группу.",
  planNotSent: "⚠️ План не принят: Telegram не пропустил его в группу. Пришли его ещё раз через минуту.",
  notUnderstood: "Не понял. План — кнопкой «🧭 План», возвращение — «✅ Вернулся».",
  owner: "Владелец",

  // The trip plan: the template and what is wrong with a plan.
  template: [
    "Пришли план одним сообщением, по строке на пункт:",
    "",
    "Маршрут: Чимган → Большой Чимган, ночёвка у ручья",
    "Связь: каждые 9 ч",
    "Вернусь: 20:00 15.12",
    "Если тишина: звонить Ане +998…, потом в МЧС",
    "",
    "«Связь:» — «каждые N ч» (сообщение, check-in или точка трека) или «до 14:00» (хоть раз до этого времени). Без неё бот следит только за временем возвращения. На стоянке прибор шлёт точку раз в 4 часа: с ночёвкой ставь 9 ч, меньше 5 ч даст ложную тревогу.",
  ].join("\n"),
  errNoDeadline: "Нет строки «Вернусь: …» — когда ты вернёшься.",
  errDeadlineTime: "Не понял время в «Вернусь:». Пример: «Вернусь: 20:00 15.12».",
  errDeadlineRange: "Время в «Вернусь:» должно быть в будущем и не дальше месяца.",
  errContact: "Не понял «Связь:». Пример: «Связь: каждые 9 ч» или «Связь: до 14:00».",
  errInterval: "Интервал связи — от 10 минут до 48 часов.",

  // The plan as the group and the owner see it.
  planTitle: (name) => `🧭 <b>План: ${name}</b>`,
  route: (route) => `Маршрут: ${route}`,
  contactEvery: (every) => `Связь: каждые ${every}`,
  contactBy: (when) => `Связь: хотя бы раз до ${when}`,
  contactNone: "Связь: без расписания, бот следит за временем возвращения",
  backBy: (when) => `Вернусь до: ${when}`,
  ifSilent: (what) => `Если тишина: ${what}`,
  planWillTell: "Если связи не будет вовремя, я напишу сюда.",
  notSos: "<i>Это сообщение группе, не SOS: бот никого не вызывает и до службы спасения Garmin не доходит.</i>",
  groupBack: (name) => `✅ <b>${name} вернулся.</b> План закрыт.`,
  noPlan: "Плана нет. Нажми «🧭 План», чтобы прислать его перед выходом.",
  lastContact: (when) => `Последняя связь: ${when ?? "начала плана"}.`,
  dueBy: (when) => `Жду связи до ${when}.`,
  noSchedule: "Расписания связи нет.",
  alreadyAlerted: "⚠️ Группа уже предупреждена о тишине.",

  // The silence watch's alerts.
  silence: (name, since) => `🔴 <b>${name} не выходит на связь с ${since ?? "начала плана"}</b>`,
  waitedUntil: (when) => `Ждали до ${when}.`,
  deadlineMissed: (name, when) => `🔴 <b>${name} не отметил «вернулся» к ${when}</b>`,
  contactBack: (name, when, silence) => `✅ <b>${name} снова на связи</b> — ${when}, тишина длилась ${silence}.`,
  noPlace: "Последнего места нет.",
  lastPlace: (when, coords) => `Последнее место${when ? ` (${when})` : ""}: ${coords}`,

  // The button under an alarm, and the reminder while nobody has pressed it.
  btnSeen: "👁 Вижу",
  alarmSeen: (every) => `Кто взялся звонить, нажмите «👁 Вижу»: здесь появится имя. Пока никто не нажал, буду напоминать каждые ${every}.`,
  alarmAgain: "🔔 <b>На тревогу никто не ответил.</b>\nОткройте сообщение с 🔴 и сделайте, что в нём написано. Кто взялся, нажмите «👁 Вижу», и я перестану напоминать.",
  seenBy: (name) => `👁 Тревогу видит: ${name}`,
  seenPlain: "👁 Тревогу уже видят",
  seenToast: "Принято. Больше не напоминаю.",

  // Whom to call, and the words for the rescuers.
  rescueDo: (phone) => `Если ответа нет и никто не знает, что всё в порядке, звоните <b>${phone}</b> и прочитайте:`,
  rescueSilent: (since, place) => `Человек со спутниковым маяком Garmin inReach не выходит на связь с ${since}. ${place}`,
  rescueSos: (when, place) => `Со спутникового маяка Garmin inReach подан сигнал SOS: ${when}. ${place}`,
  rescuePlace: (coords, when) => `Последнее известное место: широта и долгота ${coords}${when ? `, время ${when}` : ""}.`,
  rescueNoPlace: "Последнее место неизвестно.",

  // The device's SOS, seen in the feed.
  sos: (when) => `🔴 <b>SOS с inReach!</b> Сигнал подан ${when}`,
  sosDo: (phone) =>
    `Что делать: сразу звоните <b>${phone}</b> и прочитайте текст ниже. Garmin тоже передаёт вызов спасателям, но как быстро придёт помощь, неизвестно. Потом попробуйте связаться сами.`,
  sosNote: "<i>Бот никого не вызывает, он только увидел SOS на карте Garmin. Вызов с прибора принимает служба спасения Garmin.</i>",
  sosCanceled: (when, since) => `✅ <b>SOS с inReach отменён с прибора</b> — ${when}. Подан был ${since}.`,
  sosGone: (when, since) => `⚠️ <b>Garmin больше не показывает SOS</b> — ${when}. Подан был ${since}.`,
  sosEndDo: "Это ещё не значит, что всё в порядке: свяжитесь и убедитесь. Если уже вызвали спасателей, сообщите им.",

  // The feed, for the owner.
  ownerFeedDown: (quiet) =>
    `⚠️ <b>Не вижу карту Garmin</b> уже ${quiet}. Пока так, я не замечу ни старт трека, ни тишину, ни SOS. Сообщения с прибора приходят как обычно. Если это не пройдёт само, проверь карту MapShare: включена ли она и не менялся ли код доступа.`,
  ownerFeedBack: "✅ Снова вижу карту Garmin.",
  watchdogDeaf: (time) =>
    `⚠️ <b>Сторож не принимает мои отметки</b> уже ${time}. Пока так, о моей поломке тебе никто не напишет. Проверь, на месте ли моя проверка в healthchecks.io (или в другом сервисе, который ты выбрал) и не менялся ли её адрес.`,
  watchdogHears: "✅ Сторож снова принимает мои отметки.",

  // The guide on the live location's buttons; each opens the whole guide.
  liveButtons: ["🟢 Точка обновляется сама", "😴 Ночью стоит — это нормально", "📞 Днём стоит 4 часа — позвоните"],
  liveStopped: "⚪ Карта остановлена, точка последняя",
  guideButton: "📖 Что делать и чего не делать",
  guideUrl: "https://github.com/morgunovtech/inreach-telegram/blob/main/docs/guide.ru.md",

  // The one post that stays in the group between trips.
  restPlain: "🏠 <b>Сейчас похода нет.</b>\nТишина в этой группе — это нормально.",
  restTrip: "🏔 <b>Поход идёт.</b>\nГде сейчас — на закреплённой карте.",
  restSos: "🔴 <b>SOS с inReach.</b>",
  restSosHelp: "Что делать — в сообщении бота с 🔴.",
  restNoMap: "🏔 <b>Поход идёт.</b>\nКарта появится с первой точкой трека.",
  restBack: (name, when) => `✅ <b>${name} вернулся</b> — ${when}.\nСейчас похода нет, тишина в этой группе — это нормально.`,
  restStopped: (when) => `🏠 <b>Сейчас похода нет.</b>\nТрек выключен ${when}. Возвращение не отмечено.`,

  // The track's silence alarm.
  trackSilence: (when) => `🔴 <b>Давно нет сигнала с inReach</b>, последний — ${when}`,
  trackSilenceWhy: (quiet) =>
    `Трек включён, но прибор молчит уже ${quiet}. Так бывает в глухом ущелье, на долгой стоянке в лагере, или если прибор сел или его выключили, не остановив трек. Но это может быть и беда: сообщения в режиме SOS карта Garmin тоже не показывает.`,
  trackSilenceDo: (phone) =>
    `Что делать: позвоните и напишите. Если ответа нет и никто не знает, что всё в порядке, звоните <b>${phone}</b> и прочитайте:`,
  newerPlace: "📍 <b>С прибора дошла более поздняя точка</b>, но сигнала по-прежнему нет. Спасателям называйте это место.",
  newerPlaceLate: "📍 <b>С прибора дошла более поздняя точка.</b> Спасателям называйте это место.",
  trackBack: (when, silence) => `✅ <b>Сигнал с inReach снова есть</b> — ${when}, тишина длилась ${silence}.`,
  trackBlind: (when) => `⚠️ <b>Не могу проверить трек inReach</b>, последний сигнал — ${when}`,
  trackBlindWhy: "Карта Garmin мне не отвечает, поэтому я не вижу новых точек. О самом приборе это ничего не говорит.",
  trackSeenAgain: (when) => `✅ Снова вижу трек inReach. Последний сигнал — ${when}.`,
  trackArmed: (when) => `Трек включён. Если сигнала не будет до ${when}, я напишу группе.`,
  trackWasOff: (when) => `✅ Трек inReach был выключен в ${when}. Тревога снята.`,
  trackOverdue: (when) => `Трек включён, но сигнала не было до ${when}. Группа об этом ещё не знает: сообщение пока не ушло.`,
  trackStatusTold: "Трек включён, но прибор давно молчит. Группа уже знает.",
  trackStatusBlind: "Трек включён, но карта Garmin мне не отвечает, и новых точек я не вижу. Группа уже знает.",
  backTold: "Группа знает, что ты вернулся.",
  backClean: (min) => `Через ${min} минут уберу из группы всё, что относится к этому походу. Если нажал случайно, пришли новый план, и я ничего не удалю. Новая точка с прибора тоже это отменит.`,
  backTrackOn: "⚠️ Трек на приборе ещё включён. Выключи его, иначе карта появится снова.",
  backFeedDown: "Карта Garmin сейчас не отвечает. Уберу группу, когда она снова станет видна.",
  backSos: "⚠️ SOS ещё не отменён с прибора, поэтому в группе я пока ничего не удаляю.",
  backNotSent: "⚠️ Группа не получила, что вы вернулись: Telegram не принял сообщение. Нажмите «✅ Вернулся» ещё раз через минуту.",
  trackClosedToOwner: "Тревога снята, группа знает.",
  groupBackPlain: (name) => `✅ <b>${name} вернулся.</b>`,
  groupBackTrack: (name) => `✅ <b>${name} на связи.</b> Тревога по треку снята.`,

  // The rough track after a trip, for the owner (src/route.js).
  routeTitle: (when) => `Поход ${when}`,
  routeDraft: (n) => `Черновик по ${n} ${n % 10 === 1 && n % 100 !== 11 ? "точке" : "точкам"} со спутника.`,
  routeNoDraft: "Черновика не будет: со спутника пришло слишком мало точек.",
  routeDetailed: "Подключите прибор к Mac, и пришлю подробный маршрут.",

  // The pinned spending estimate.
  estimateTitle: (month) => `${month} · оценка расходов inReach`,
  trackPoints: (n, price, sum) => `Точки трека: ${n} × ${price} = ${sum}`,
  messages: (n, included) => `Сообщения: ${n} из ${included}`,
  messagesOver: (n, price, sum) => ` · сверх: ${n} × ${price} = ${sum}`,
  checkins: (n) => `Check-in: ${n}, бесплатно`,
  total: (over, plan, total) => `Сверх тарифа ≈ <b>${over}</b> · тариф ${plan} · всего ≈ ${total}`,
  prevMonth: (month, over) => `${month}: сверх тарифа ≈ ${over}`,
  feedDown: (since) => `⚠️ MapShare не отвечает с ${since} — цифры могут отставать.`,
  estimateNote:
    "<i>Оценка: точки — по ленте MapShare, сообщения и check-in — по письмам, дошедшим до бота; без запросов погоды и сообщений другим адресатам, месяц по UTC. Счёт Garmin — истина.</i>",
};

const en = {
  locale: "en-GB",
  months: [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ],
  duration: (h, m) => {
    if (h && m) return `${h} h ${m} min`;
    return h ? `${h} h` : `${m} min`;
  },

  noText: "<i>No text, only the place.</i>",
  sent: (when) => `Sent ${when}`,
  noCoords: "No coordinates in the mail: the device had no GPS fix yet, or the position was not sent.",
  inviteNoText: "<i>A MapShare invitation, no text.</i>",
  seeLive: "📍 Where now: see the live location in this chat.",
  replyLink: "Reply to the device",
  replyNote: "(Garmin's page)",
  yandexMaps: "Yandex Maps",
  notOwner:
    "⚠️ <b>This may be someone else's device.</b> The sender's name is not the one in the bot's settings. Until you have checked, do not take it as news from your person: it does not quiet the silence alarm. If the message is real, check the name in the settings.",

  btnPlan: "🧭 Plan",
  btnBack: "✅ I'm back",
  btnStatus: "📍 Status",
  help: [
    "I forward inReach messages to the group, keep a live location there while tracking is on, and clean up after the trip. The spending estimate is pinned here.",
    "",
    "If tracking is on and no signal comes for several hours, I tell the group by myself. When you finish, stop tracking on the device.",
    "For a serious trip, send a plan (“🧭 Plan”): if contact does not come in time, I will tell the group. Back home: “✅ I'm back”.",
    "This is not SOS: I call nobody. SOS is the button on the device only.",
    "",
    "🌐 Русский: /lang",
  ].join("\n"),
  langSet: "Language: English.",
  noPlanToClose: "There is no plan to close.",
  closedToOwner: "Plan closed; the group knows.",
  accepted: "Plan accepted and posted to the group.",
  planNotSent: "⚠️ The plan is not accepted: Telegram refused to post it to the group. Send it again in a minute.",
  notUnderstood: "I didn't understand. A plan: “🧭 Plan”; back home: “✅ I'm back”.",
  owner: "Owner",

  template: [
    "Send the plan as one message, a line per item:",
    "",
    "Route: Chimgan → Big Chimgan, camp by the stream",
    "Contact: every 9 h",
    "Back by: 20:00 15.12",
    "If silent: call Anna +998…, then mountain rescue",
    "",
    "“Contact:” is “every N h” (a message, a check-in or a track point) or “by 14:00” (at least once before then). Without it the bot watches only the return time. At rest the device sends a point every 4 hours: with a night out take 9 h, less than 5 h gives a false alarm. Dates are day.month.",
  ].join("\n"),
  errNoDeadline: "No “Back by: …” line: when will you be back?",
  errDeadlineTime: "I can't read the time in “Back by:”. Example: “Back by: 20:00 15.12”.",
  errDeadlineRange: "The time in “Back by:” must be in the future and at most a month ahead.",
  errContact: "I can't read “Contact:”. Example: “Contact: every 9 h” or “Contact: by 14:00”.",
  errInterval: "The contact interval is 10 minutes to 48 hours.",

  planTitle: (name) => `🧭 <b>Plan: ${name}</b>`,
  route: (route) => `Route: ${route}`,
  contactEvery: (every) => `Contact: every ${every}`,
  contactBy: (when) => `Contact: at least once by ${when}`,
  contactNone: "Contact: no schedule; the bot watches the return time",
  backBy: (when) => `Back by: ${when}`,
  ifSilent: (what) => `If silent: ${what}`,
  planWillTell: "If contact does not come in time, I will post here.",
  notSos: "<i>This is a message to the group, not SOS: the bot calls nobody and does not reach Garmin's response center.</i>",
  groupBack: (name) => `✅ <b>${name} is back.</b> The plan is closed.`,
  noPlan: "No plan. Press “🧭 Plan” to send one before you set off.",
  lastContact: (when) => (when ? `Last contact: ${when}.` : "Last contact: none since the plan was set."),
  dueBy: (when) => `Expecting contact by ${when}.`,
  noSchedule: "No contact schedule.",
  alreadyAlerted: "⚠️ The group has already been told about the silence.",

  silence: (name, since) => `🔴 <b>No contact from ${name} since ${since ?? "the plan was set"}</b>`,
  waitedUntil: (when) => `Expected by ${when}.`,
  deadlineMissed: (name, when) => `🔴 <b>${name} has not reported back by ${when}</b>`,
  contactBack: (name, when, silence) => `✅ <b>${name} is in touch again</b> — ${when}, after ${silence} of silence.`,
  noPlace: "No last position.",
  lastPlace: (when, coords) => `Last position${when ? ` (${when})` : ""}: ${coords}`,

  btnSeen: "👁 I see it",
  alarmSeen: (every) => `Whoever takes the call, press “👁 I see it”: your name will show here. Until somebody does, I will remind you every ${every}.`,
  alarmAgain: "🔔 <b>Nobody has answered the alarm.</b>\nOpen the message with 🔴 and do what it says. Whoever takes it, press “👁 I see it” and I will stop reminding.",
  seenBy: (name) => `👁 Seen by ${name}`,
  seenPlain: "👁 Already seen",
  seenToast: "Got it. No more reminders.",

  rescueDo: (phone) => `If there is no answer and nobody knows that all is well, call <b>${phone}</b> and read this out:`,
  rescueSilent: (since, place) => `A person with a Garmin inReach satellite beacon has not been in contact since ${since}. ${place}`,
  rescueSos: (when, place) => `A Garmin inReach satellite beacon has sent an SOS: ${when}. ${place}`,
  rescuePlace: (coords, when) => `Last known position: latitude and longitude ${coords}${when ? `, time ${when}` : ""}.`,
  rescueNoPlace: "The last position is unknown.",

  sos: (when) => `🔴 <b>SOS from the inReach!</b> Sent ${when}`,
  sosDo: (phone) =>
    `What to do: call <b>${phone}</b> now and read out the text below. Garmin passes the call to rescuers too, but nobody knows how fast help will come. Then try to get in touch yourselves.`,
  sosNote: "<i>The bot calls nobody; it only saw the SOS on Garmin's map. The device's call goes to Garmin's response center.</i>",
  sosCanceled: (when, since) => `✅ <b>The inReach SOS was cancelled on the device</b> — ${when}. It was sent ${since}.`,
  sosGone: (when, since) => `⚠️ <b>Garmin no longer shows the SOS</b> — ${when}. It was sent ${since}.`,
  sosEndDo: "It does not mean yet that all is well: get in touch and make sure. If you have called the rescuers, tell them.",

  // The feed, for the owner.
  ownerFeedDown: (quiet) =>
    `⚠️ <b>I can't see the Garmin map</b>, for ${quiet} now. Until it is back I will notice neither a start of tracking, nor silence, nor an SOS. Messages from the device arrive as usual. If it does not pass by itself, check your MapShare page: is it on, and has the access code changed?`,
  ownerFeedBack: "✅ I can see the Garmin map again.",
  watchdogDeaf: (time) =>
    `⚠️ <b>The watchdog does not take my reports</b>, for ${time} now. Until it does, nobody will tell you if I break. Look whether my check is still at healthchecks.io (or the service you chose) and whether its address has changed.`,
  watchdogHears: "✅ The watchdog takes my reports again.",

  liveButtons: ["🟢 The point updates by itself", "😴 Still at night: that is normal", "📞 Still for 4 h by day: call"],
  liveStopped: "⚪ The map stopped: the last point",
  guideButton: "📖 What to do and what not to",
  guideUrl: "https://github.com/morgunovtech/inreach-telegram/blob/main/docs/guide.md",

  restPlain: "🏠 <b>No trip now.</b>\nSilence in this group is normal.",
  restTrip: "🏔 <b>A trip is on.</b>\nWhere now: see the pinned map.",
  restSos: "🔴 <b>SOS from the inReach.</b>",
  restSosHelp: "What to do: see the bot's message with 🔴.",
  restNoMap: "🏔 <b>A trip is on.</b>\nThe map comes with the first track point.",
  restBack: (name, when) => `✅ <b>${name} is back</b> — ${when}.\nNo trip now, silence in this group is normal.`,
  restStopped: (when) => `🏠 <b>No trip now.</b>\nTracking was turned off ${when}. The return was not marked.`,

  trackSilence: (when) => `🔴 <b>No signal from the inReach for a long time</b>, the last one: ${when}`,
  trackSilenceWhy: (quiet) =>
    `Tracking is on, but the device has been silent for ${quiet}. It happens in a deep gorge, at a long rest in camp, or when the battery died or the device was switched off without stopping the track. It can also mean trouble: Garmin's map does not show messages sent in SOS mode either.`,
  trackSilenceDo: (phone) =>
    `What to do: call and write. If there is no answer and nobody knows that all is well, call <b>${phone}</b> and read this out:`,
  newerPlace: "📍 <b>A later point has come from the device</b>, but there is still no signal. Give the rescuers this place.",
  newerPlaceLate: "📍 <b>A later point has come from the device.</b> Give the rescuers this place.",
  trackBack: (when, silence) => `✅ <b>The inReach has a signal again</b> — ${when}, after ${silence} of silence.`,
  trackBlind: (when) => `⚠️ <b>I can't check the inReach track</b>, the last signal: ${when}`,
  trackBlindWhy: "Garmin's map does not answer me, so I see no new points. It says nothing about the device itself.",
  trackSeenAgain: (when) => `✅ I can see the inReach track again. The last signal: ${when}.`,
  trackArmed: (when) => `Tracking is on. If no signal comes by ${when}, I will tell the group.`,
  trackWasOff: (when) => `✅ The inReach track was turned off: ${when}. The alarm is cleared.`,
  trackOverdue: (when) => `Tracking is on, but no signal came by ${when}. The group does not know yet: the message has not been sent.`,
  trackStatusTold: "Tracking is on, but the device has been silent for a long time. The group already knows.",
  trackStatusBlind: "Tracking is on, but Garmin's map does not answer me, so I see no new points. The group already knows.",
  backTold: "The group knows you are back.",
  backClean: (min) => `In ${min} minutes I will remove everything of this trip from the group. Pressed by mistake? Send a new plan and nothing is deleted. A new point from the device cancels it too.`,
  backTrackOn: "⚠️ Tracking is still on in the device. Turn it off, or the map comes back.",
  backFeedDown: "The Garmin map does not answer now. I will clean the group when it is back.",
  backSos: "⚠️ The SOS is not cancelled on the device yet, so I delete nothing in the group for now.",
  backNotSent: "⚠️ The group did not get the news that you are back: Telegram refused the message. Press «✅ I'm back» again in a minute.",
  trackClosedToOwner: "Alarm cleared; the group knows.",
  groupBackPlain: (name) => `✅ <b>${name} is back.</b>`,
  groupBackTrack: (name) => `✅ <b>${name} is in touch.</b> The track alarm is cleared.`,

  routeTitle: (when) => `Trip ${when}`,
  routeDraft: (n) => `A rough track from ${n} satellite points.`,
  routeNoDraft: "No rough track: too few points came by satellite.",
  routeDetailed: "Connect the device to the Mac, and I will send the detailed one.",

  estimateTitle: (month) => `${month} · inReach spending estimate`,
  trackPoints: (n, price, sum) => `Track points: ${n} × ${price} = ${sum}`,
  messages: (n, included) => `Messages: ${n} of ${included}`,
  messagesOver: (n, price, sum) => ` · over: ${n} × ${price} = ${sum}`,
  checkins: (n) => `Check-ins: ${n}, free`,
  total: (over, plan, total) => `Over the plan ≈ <b>${over}</b> · plan ${plan} · total ≈ ${total}`,
  prevMonth: (month, over) => `${month}: over the plan ≈ ${over}`,
  feedDown: (since) => `⚠️ MapShare has not answered since ${since}; the numbers may lag.`,
  estimateNote:
    "<i>An estimate: track points from the MapShare feed, messages and check-ins from the mail that reached the bot; no weather requests or messages to other recipients; the month is UTC. Garmin's bill is the truth.</i>",
};

export const STRINGS = { ru, en };
