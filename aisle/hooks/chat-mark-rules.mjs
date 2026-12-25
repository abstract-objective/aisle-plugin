// What the AIsle plugin's chat marks decide (job d23), kept apart from Claude Code so node can test it. The module
// beside it, chat-mark.mjs, runs inside Claude Code and names the chat in AIsle's read_chat and whoami.
//
// Why: a read mark was the connection's, one per sign-in and room, so a worker chat's read took the new messages
// out of the listening chat's next read, and the listener still woke that chat for them (the steering run's case
// s15). Each chat now keeps its own mark in the room, and the room needs to know which chat is reading.
//
// What leaves the computer is not the session id: sha256("aisle-chat:" + session id), its first 32 hex. The
// listener (scripts/listen.sh) sends the same value as `chat=` on /watch, read from the file this module writes
// (namedFileOf) once it names the chat, so the room can match a chat's reads to its wakes, and a chat whose reads
// go unnamed is never given a place of its own by its listener alone (the d23 review's finding 2).

import { dataFolderFromRoot } from './reopen-rules.mjs';

/**
 * The words AIsle's read_chat description carries once the room keeps a mark per chat (server/mcp.mjs
 * CHAT_MARK_WORDS; a test holds the two equal). A tool list is the only thing the plugin can read about a server
 * (names, descriptions, nothing of a schema, no server name it can trust), and these words say both that the server
 * is AIsle and that it declares `chat`. A server without them (another vendor's read_chat, or an AIsle room from
 * before d23) is called exactly as the model called it: the engine checks a call against the tool's schema, and an
 * older AIsle schema is closed.
 */
export const CHAT_MARK_WORDS = 'each chat keeps its own place';

/**
 * The words of a read_chat that takes `got` too (job rl1; server/mcp.mjs GOT_WORDS, held equal by a test). A chat keeps the tool
 * list it began with, also when its room's server is newer by now or was put back to an older one: `got` goes only where that
 * list says these words, or the engine would refuse the read.
 */
export const GOT_WORDS = 'gets again what did not arrive';

/** The two tools that take `chat`, by the name the model calls them: `mcp__<server>__read_chat`, `..._whoami`. */
export const CHAT_TOOLS = /^mcp__.+__(read_chat|whoami)$/;

/** The server part of an MCP tool's name and the tool, or null for any other tool. */
export function chatToolOf(name) {
  const m = /^mcp__(.+)__(read_chat|whoami)$/.exec(String(name ?? ''));
  return m ? { server: m[1], tool: m[2] } : null;
}

/**
 * Whether the server behind this tool takes `chat`: its read_chat, in the chat's own tool list, says
 * CHAT_MARK_WORDS. Anything else (no list, a list without that tool, other words) is no.
 */
export const takesChat = (tools, name) => readSays(tools, name, CHAT_MARK_WORDS);
/** The same for `got`. */
export const takesGot = (tools, name) => readSays(tools, name, GOT_WORDS);
function readSays(tools, name, words) {
  const t = chatToolOf(name);
  if (!t || !Array.isArray(tools)) return false;
  const read = tools.find((x) => x?.name === `mcp__${t.server}__read_chat`);
  return typeof read?.description === 'string' && read.description.includes(words);
}

/**
 * Whether any AIsle room in this tool list takes `chat`: some server's read_chat says CHAT_MARK_WORDS. What a
 * chat's first turn checks, before it has called anything, so its listener can name it from then on.
 */
export function anyTakesChat(tools) {
  return Array.isArray(tools) && tools.some((x) => /^mcp__.+__read_chat$/.test(String(x?.name ?? '')) && typeof x.description === 'string' && x.description.includes(CHAT_MARK_WORDS));
}

/** The characters listen.sh keeps of a session id (`${FV//[!A-Za-z0-9-]/}`), so both sides hash the same text. */
export const sessionText = (id) => String(id ?? '').replace(/[^A-Za-z0-9-]/g, '');

/** sha256 as hex, through the environment's own Web Crypto (Claude Code's module environment, and node). */
async function sha256hex(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  let hex = '';
  for (const b of bytes) hex += b.toString(16).padStart(2, '0');
  return hex;
}

/** What names this chat to the room: 32 hex of sha256("aisle-chat:" + session id), or null without an id. */
export async function chatIdOf(sessionId) {
  const sid = sessionText(sessionId);
  if (sid.length < 8 || sid === 'unknown' || sid === 'worker') return null;
  return (await sha256hex(`aisle-chat:${sid}`)).slice(0, 32);
}

/**
 * The call as it goes to an AIsle room that takes `chat`. On the main loop, every argument the model gave and
 * `chat` set to this chat's (a `chat` the model guessed is replaced). Anywhere else (inside a subagent, where
 * `agentId` is set and which is not the chat the listener wakes, or with no session id) the same call without any
 * `chat`, so it reads from the connection's mark, as before, and a value a model wrote never reaches the room
 * (the d23 review's finding 5). A call with nothing to change is passed on as it came.
 */
export function withChat(e, chat) {
  if (!e) return e;
  if (e.agentId === undefined && chat) return { ...e, chat };
  if (!Object.hasOwn(e, 'chat')) return e;
  const { chat: _guessed, ...rest } = e;
  return rest;
}

/** A small file of this chat's own, in the plugin's data folder, the one listen.sh keeps as $DATA. Null where there is no such
 *  folder (a copy not installed from a marketplace) or no session id. */
function chatFileOf(kind, root, sessionId) {
  const data = dataFolderFromRoot(root);
  const sid = sessionText(sessionId);
  return data && sid.length >= 8 && sid !== 'unknown' && sid !== 'worker' ? `${data}/${kind}-${sid}` : null;
}

/** The file that tells this chat's listener its name in the room: `named-<session>`, holding the chat's 32 hex. */
export const namedFileOf = (root, sessionId) => chatFileOf('named', root, sessionId);

/** The file that keeps, over a restart of Claude Code, which message reached this chat last in each of its rooms (below). */
export const gotFileOf = (root, sessionId) => chatFileOf('got', root, sessionId);

// ---- The last message that reached this chat (job rl1) ----
//
// The room can not see whether an answer arrived: the connection may break behind the server. This hook can, as it gets what
// Claude gets. So each read_chat says `got`, the last message that reached this chat in that room, and the room gives again what
// did not, however much later, and nothing else. Kept in memory and in a file of the chat's own, `got-<session>`: a chat goes on
// with the same id when Claude Code is closed and opened again, and with nothing to say it would lose the answer that broke
// before that without a word. What is sent stays the same; the file never leaves the computer, and goes with the chat's others.
// Of a room are kept, under its id, or under a call's own words until an answer has named the room they mean: the last message that
// reached this chat (ALL after an answer that was saved to a file: it is here, but no number can be read from it), and whether
// something broke there that no answer since has made good (a name that the room itself refuses broke nothing). A number is sure once an answer to this Claude Code gave it: one from
// before may be another room's by now. So a read that breaks where the number is not sure makes it 0, and a call says 0 while
// something is missing that may be its room's: with words that have no number (whatever name of the server it broke under), with ALL,
// and with a number that is not sure, unless the call says the room's id. Where the sign-in is changed while Claude Code runs, a sure
// number is another room's too; the first answer that names that room shows it, and the room begins at 0 if something had broken. 0
// costs a page that is shown twice; a number too high costs messages that nobody sees. What can still go without a word: what breaks
// of two reads at once, in a second window of the same chat, around a change of the sign-in or of its rooms, or after the server's data
// went back to an older copy; what broke before this file was swept away (a chat closed for a week), or under an older plugin in
// between; and what others of its sign-in have read in the meantime, where such a 0 is said to a server that keeps no place for this
// chat, or where its listener asked before it.

/** A message's header line, and the line of every read that names its room (engine/aisle/chat.mjs). */
const HEADER = /^#(\d{1,12}) .+ · \d{4}-\d\d-\d\d \d\d:\d\dZ:$/gm;
const READ_OF = /^Acting: (?:on|off) in room ([0-9a-f-]{36})\b/m;

/**
 * What has reached the chats of this Claude Code. `last`: the last message of each room; `rooms`: which room a call's own words mean;
 * `sure`: whose number an answer to this Claude Code gave; `broke` and `came`: the step at which something last broke, or came whole,
 * in a room; `out`: how many reads of it are on their way. And of each chat: its look at its file, whether that has ended, what the
 * file holds now, and the last writing of it.
 */
export const newArrivals = () => ({ last: new Map(), rooms: new Map(), sure: new Set(), step: 0, broke: new Map(), came: new Map(), out: new Map(), looked: new Map(), known: new Set(), kept: new Map(), writing: new Map() });

/** At most this many rooms, and ways to name them, are kept of a chat: those that brought something last. */
const KEPT_MAX = 64;
const put = (map, key, value) => { map.delete(key); map.set(key, value); };

/** What the file of one chat holds. A read on its way counts as broken there: when Claude Code is closed now, its answer never comes. */
export function arrivalsText(seen, chat) {
  const own = (entries) => entries.filter(([key]) => key.startsWith(`${chat} `)).slice(-KEPT_MAX);
  const open = [...seen.out.keys()].filter((at) => !seen.sure.has(at));
  const last = [...seen.last].filter(([key]) => !open.includes(key)).concat(open.map((at) => [at, 0]));
  const broke = [...new Set([...seen.broke.keys(), ...seen.out.keys()])].map((key) => [key]);
  return `${JSON.stringify({ last: own(last), rooms: own([...seen.rooms]), broke: own(broke).flat() })}\n`;
}

/** And back again: what this Claude Code has seen itself stands, and what is not in this form counts for nothing. */
export function recallArrivals(text, chat, seen) {
  let held;
  try { held = JSON.parse(text); } catch { return; }
  const own = (key) => typeof key === 'string' && key.startsWith(`${chat} `);
  const list = (name) => (Array.isArray(held?.[name]) ? held[name] : []);
  for (const [name, fits] of [['last', (n) => Number.isSafeInteger(n) && n >= 0], ['rooms', own]]) {
    for (const [key, value] of list(name).filter(Array.isArray)) if (own(key) && fits(value) && !seen[name].has(key)) seen[name].set(key, value);
  }
  for (const key of list('broke')) if (own(key) && !seen.broke.has(key)) seen.broke.set(key, 0);
}

/**
 * An answer longer than Claude Code gives Claude in one piece is saved to a file, and Claude is told so (2.1.355: "Error: result
 * (131,020 characters across 1,214 lines) exceeds maximum allowed tokens. Output has been saved to ...", handed to this hook as
 * the result itself, with no isError; other tools' long results open with <persisted-output>). It arrived, though no number can be
 * read from it: all that this read gave counts as here, until the next answer says its own number or is lost. Only what says where
 * it was saved: with "Failed to save output to file" in that place nothing of it is anywhere, so it is a lost one.
 */
const SAVED = /^(?:Error: result \([\d,]+ characters[^\n]* exceeds maximum allowed tokens[^\n]* saved to |<persisted-output>)/;
const TOO_LONG = /^Error: result \([\d,]+ characters[^\n]* exceeds maximum allowed tokens/;
const ALL = Number.MAX_SAFE_INTEGER;
/** The room's own refusals of a name (server/mcp.mjs pickRoom): nothing was given, so nothing broke. Other words count as broken, which costs a page. */
const REFUSED = /^(?:Error: )?(?:No room of this sign-in is called |This sign-in (?:covers \d+ rooms: |is not in the room |no longer reaches that room)|More than one of your rooms is called )/;

const hereOf = (call) => `${call.chat} ${chatToolOf(call.tool)?.server}`;
const roomKey = (call, id) => `${hereOf(call)} id ${id}`;
/** The words of a call for its room, as a number: a file on the disk needs no room's name, and nothing else that was written there. */
const wordsOf = (call) => (call.room === undefined ? hereOf(call) : `${hereOf(call)} ~${numberOf(String(call.room))}`);
/** 53 bits of a text (cyrb53): enough to tell the few names of one chat's rooms apart. */
function numberOf(text) {
  let a = 0xdeadbeef, b = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) { const c = text.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

/** Where a call's room is kept: under the room's id, which an answer to the same words told, or which is the word itself. */
function placeOf(call, seen) {
  const words = wordsOf(call), id = String(call.room ?? '').trim().toLowerCase();
  return seen.rooms.get(words) ?? (/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) ? roomKey(call, id) : words);
}

/** The named read with `got` on it, once something is known of its room; never one the model wrote. */
export function withGot(call, seen) {
  const { got: _guessed, ...rest } = call, here = hereOf(rest), at = placeOf(rest, seen);
  const n = seen.last.get(at), came = seen.came.get(at) ?? -1;
  const missing = [...seen.broke].filter(([key, step]) => step > came && (key === here || key.startsWith(`${here} `))).map(([key]) => key);
  // A number from before the restart may be another room's, unless the call says the id: not while something is missing, here or in another place.
  const mayBeAnothers = !seen.sure.has(at) && at !== roomKey(rest, String(rest.room ?? '').trim().toLowerCase()) && missing.length > 0;
  const elsewhere = n === undefined && [...seen.broke.keys()].some((key) => key.startsWith(`${rest.chat} `));   // the same room under another name of the server
  const got = mayBeAnothers || elsewhere || ((n === undefined || n === ALL) && missing.length) ? 0 : n;
  return got === undefined ? rest : { ...rest, got };
}

/** This read is on its way now → what to call when it is over. */
export function onItsWay(call, seen) {
  const at = placeOf(call, seen);
  seen.out.set(at, (seen.out.get(at) ?? 0) + 1);
  return () => { const left = seen.out.get(at) - 1; if (left > 0) seen.out.set(at, left); else seen.out.delete(at); };
}

/** What an answer says: its `result`, or, where nothing known here stands in that (Claude Code leaves its form open), its `text`, what Claude reads. */
const textOf = (out) => [out?.result, out?.text]
  .map((x) => (typeof x === 'string' ? x : (Array.isArray(x) ? x : []).map((b) => (typeof b?.text === 'string' ? b.text : '')).join('\n')))
  .find((x) => [SAVED, TOO_LONG, READ_OF, HEADER].some((known) => x.search(known) >= 0)) ?? '';

/**
 * Learn from what came back, as Claude Code hands it on: `{ result: [{ type: 'text', text }] }`, or `isError` when the
 * connection broke or the time ran out. A failed read leaves a number that is sure as it was, so the next one says so.
 * One that was cut off at its end has no last line that names the room, and maybe half a last message: it brought all before that
 * one, and its end is missing. A look back (`since`) brings nothing again that broke. An answer that says nothing known here (another
 * plugin kept it back, say) teaches nothing, and takes no number away: what it held may be missing.
 */
export function noteArrival(call, out, seen) {
  const words = wordsOf(call), at = placeOf(call, seen), step = (seen.step += 1), text = textOf(out);
  const upTo = (key, whole) => {
    const had = seen.last.get(key), before = had === ALL ? undefined : had;
    if (!whole.length && before === undefined) return;
    put(seen.last, key, Math.max(...whole, before ?? 0));
    seen.sure.add(key);
  };
  const madeGood = (key, ...places) => { if (call.since !== undefined) return; seen.came.set(key, step); for (const place of [key, ...places]) seen.broke.delete(place); };
  if (SAVED.test(text)) { put(seen.last, at, ALL); seen.sure.delete(at); madeGood(at); return; }
  if (out?.isError && [out.text, out.result].some((x) => REFUSED.test(typeof x === 'string' ? x : x?.[0]?.text ?? ''))) return;
  if (!out || out.isError || TOO_LONG.test(text)) { put(seen.broke, at, step); if (!seen.sure.has(at)) put(seen.last, at, 0); return; }
  const given = [...text.matchAll(HEADER)].map((m) => Number(m[1]));
  const room = READ_OF.exec(text)?.[1];
  if (!room) { if (given.length) { put(seen.broke, at, step); if (!seen.sure.has(at)) put(seen.last, at, 0); upTo(at, given.slice(0, -1)); } return; }
  // These words meant another room, whose number the call said, and something broke: that may have been here, and settled by that number.
  const key = roomKey(call, room), notItsOwn = at !== words && at !== key && call.since === undefined && seen.broke.has(at) && withGot(call, seen).got > 0;
  put(seen.rooms, words, key);
  seen.last.delete(words);
  madeGood(key, words, at);
  upTo(key, given);
  if (notItsOwn) { put(seen.last, key, 0); seen.sure.delete(key); }
}
