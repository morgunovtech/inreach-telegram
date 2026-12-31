// The group's guide: what the live location shows, what is normal, when to
// call, what not to do. One message for each live location, sent silently as an
// answer to it (a location cannot carry a text) and pinned: the newest pinned
// message is the one on top and a tap on the quote opens the map.
import { call, esc } from "./telegram.js";
import { langOf, t } from "./i18n.js";

export function formatGuide(lang, phone) {
  return t(lang, "guide", esc(phone));
}

// `guideFor`: the live location that still needs its guide; `guide`: the one
// sent last (`unpinned` until its pin worked, `old`: the guides to unpin).
export async function postGuide(state, env, fetchImpl) {
  const chat = env.TELEGRAM_CHAT_ID;
  // A live location opened before the guide existed gets one too.
  if (!state.guide && state.live) state.guideFor ??= state.live.messageId;
  if (state.guideFor) {
    try {
      const sent = await call(
        env,
        "sendMessage",
        {
          chat_id: chat,
          text: formatGuide(langOf(env, state), String(env.RESCUE_PHONE || "").trim() || "112"),
          parse_mode: "HTML",
          disable_notification: true,
          link_preview_options: { is_disabled: true },
          reply_parameters: { message_id: state.guideFor, allow_sending_without_reply: true },
        },
        fetchImpl,
      );
      const old = [...(state.guide?.old || []), state.guide?.messageId].filter(Boolean);
      state.guide = { messageId: sent.message_id, unpinned: true, old };
      state.guideFor = null;
      console.log("guide: sent");
    } catch (err) {
      console.log(`guide: not sent (${err.message})`);
      return;
    }
  }
  const g = state.guide;
  if (g?.unpinned) {
    try {
      await call(env, "pinChatMessage", { chat_id: chat, message_id: g.messageId, disable_notification: true }, fetchImpl);
      console.log("guide: pinned");
    } catch (err) {
      console.log(`guide: pin failed (${err.message})`);
      // Deleted in the group: nothing left to pin.
      if (!/not found/i.test(err.description || "")) return;
    }
    delete g.unpinned;
  }
  // Each run tries again until the guides before it are gone from the pins.
  const left = [];
  for (const id of g?.old || []) {
    try {
      await call(env, "unpinChatMessage", { chat_id: chat, message_id: id }, fetchImpl);
    } catch (err) {
      console.log(`guide: unpin failed (${err.message})`);
      // A 400: already unpinned or deleted.
      if (err.status !== 400) left.push(id);
    }
  }
  if (left.length) g.old = left;
  else if (g) delete g.old;
}
