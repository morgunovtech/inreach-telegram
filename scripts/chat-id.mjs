#!/usr/bin/env node
// Prints the chats the bot was added to, with their ids, so TELEGRAM_CHAT_ID
// can be set without guessing:
//
//   1. add the bot to the private group (or press Start in a chat with it);
//   2. send /start@<bot_username> in that group (a bot in privacy mode does not
//      see ordinary messages, and Telegram keeps updates for 24 hours only);
//   3. TELEGRAM_BOT_TOKEN=… npm run chat-id   (or put the token in .dev.vars)
//
// Reads the token from the environment or from .dev.vars (gitignored); prints
// only chat ids, types and titles — never the token or the messages.
import { readFileSync } from "node:fs";

function token() {
  if (process.env.TELEGRAM_BOT_TOKEN) return process.env.TELEGRAM_BOT_TOKEN.trim();
  try {
    const line = readFileSync(".dev.vars", "utf8")
      .split("\n")
      .find((l) => l.startsWith("TELEGRAM_BOT_TOKEN="));
    return line ? unquote(line.slice("TELEGRAM_BOT_TOKEN=".length).trim()) : "";
  } catch {
    return "";
  }
}

// dotenv rules, as wrangler reads .dev.vars: 'single' or "double" quotes go.
function unquote(v) {
  const q = v[0];
  return (q === '"' || q === "'") && v.length > 1 && v.endsWith(q) ? v.slice(1, -1) : v;
}

const t = token();
if (!t) {
  console.error("No token: set TELEGRAM_BOT_TOKEN or put TELEGRAM_BOT_TOKEN=… in .dev.vars");
  process.exit(3);
}

const res = await fetch(`https://api.telegram.org/bot${t}/getUpdates?allowed_updates=${encodeURIComponent('["message","my_chat_member"]')}`);
const data = await res.json().catch(() => ({}));
if (!data.ok) {
  // Telegram's text goes to the terminal: one line, printable characters only.
  const said = String(data.description || "no answer").replace(/[^\x20-\x7E]/g, " ").slice(0, 200);
  console.error(`Telegram said ${res.status}: ${said}`);
  process.exit(1);
}

const chats = new Map();
for (const u of data.result) {
  const chat = u.message?.chat || u.my_chat_member?.chat;
  if (chat) chats.set(chat.id, chat);
}
if (chats.size === 0) {
  console.log("No chats yet: send /start@<bot_username> in the group, then run again.");
  process.exit(4);
}
// A title is whatever whoever added the bot typed: control and direction
// characters (terminal escapes, a tab or a line break) become spaces.
const printable = (s) => String(s).replace(/[\p{Cc}\p{Cf}]/gu, " ");
for (const c of chats.values()) {
  console.log(`${c.id}\t${c.type}\t${printable(c.title || [c.first_name, c.last_name].filter(Boolean).join(" "))}`);
}
