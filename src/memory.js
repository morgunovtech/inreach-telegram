// The state lives in one KV key, and KV has bad hours: a write can be refused
// (the free plan takes 1000 a day), and a read can answer with the value of a
// minute ago. Either would make the next run say again what the group has just
// heard. So this copy of the Worker remembers what it saved last, and while KV
// still answers with something older, that counts. Cloudflare usually runs the
// next minute in the same copy; in a new one KV is all there is.
//
// Two runs at once would do everything twice, and the slower one would save an
// old state over a newer one: while one is at work, the next one does nothing.
// One that hangs longer than STUCK is taken over, and saves nothing after that.

export const STATE_KEY = "state";
const MINUTE = 60_000;
// KV's reads are at most a minute behind.
const STALE = 3 * MINUTE;
// A run that was cut off must not stop the bot for good.
const STUCK = 5 * MINUTE;

const copies = new WeakMap();

function memoryOf(kv) {
  if (!copies.has(kv)) copies.set(kv, { older: [] });
  return copies.get(kv);
}

function parse(text) {
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return {};
  }
}

export const loadState = async (kv) => parse(await kv.get(STATE_KEY));

// `work(state)` changes the state; it is saved only when it did. Throws when it
// could not be saved.
export async function withState(kv, now, work) {
  const memory = memoryOf(kv);
  if (memory.busy && Date.now() - memory.busy.since < STUCK) {
    console.log("cron: the run before is still at work");
    return;
  }
  const run = { since: Date.now() };
  memory.busy = run;
  try {
    const raw = await kv.get(STATE_KEY);
    memory.older = memory.older.filter((o) => now - o.at < STALE);
    const before = memory.older.some((o) => o.text === raw) ? memory.text : raw;
    const state = parse(before);
    const start = JSON.stringify(state);
    await work(state);
    stillOurs(memory, run);
    const text = JSON.stringify(state);
    if (text === start && !memory.unsaved) return;
    memory.older.push(...[...new Set([raw, before])].map((old) => ({ text: old, at: now })));
    memory.older = memory.older.filter((o) => o.text !== text);
    memory.text = text;
    await save(kv, text, memory, run);
  } finally {
    if (memory.busy === run) memory.busy = undefined;
  }
}

function stillOurs(memory, run) {
  if (memory.busy !== run) throw new Error("cron: another run took over, nothing is saved");
}

async function save(kv, text, memory, run) {
  try {
    await kv.put(STATE_KEY, text);
  } catch (err) {
    console.log(`state: not saved (${err.message})`);
    // The first time it may be one write too many in a second.
    const again = !memory.unsaved;
    memory.unsaved = true;
    if (!again) throw err;
    await new Promise((resolve) => setTimeout(resolve, 1100));
    stillOurs(memory, run);
    await kv.put(STATE_KEY, text);
  }
  memory.unsaved = false;
}
