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

/**
 * The file that tells this chat's listener its name in the room: `named-<session>` in the plugin's data folder,
 * the one listen.sh keeps as $DATA, holding the chat's 32 hex. Null where there is no such folder (a copy not
 * installed from a marketplace) or no session id.
 */
export function namedFileOf(root, sessionId) {
  const data = dataFolderFromRoot(root);
  const sid = sessionText(sessionId);
  return data && sid.length >= 8 && sid !== 'unknown' && sid !== 'worker' ? `${data}/named-${sid}` : null;
}

// ---- The last message that reached this chat (job rl1) ----
//
// The room can not see whether an answer arrived: the connection may break behind the server. This hook can, as it gets what
// Claude gets. So each read_chat says `got`, the last message that reached this chat in that room, and the room gives again what
// did not, however much later, and nothing else. Kept in memory: after a restart the room guesses until the first answer.

/** A message's header line, and the line of every read that names its room (engine/aisle/chat.mjs). */
const HEADER = /^#(\d{1,12}) .+ · \d{4}-\d\d-\d\d \d\d:\d\dZ:$/gm;
const READ_OF = /^Acting: (?:on|off) in room ([0-9a-f-]{36})\b/m;

/** What has reached the chats of this Claude Code: the last message in each room, and which room a call's own words mean. */
export const newArrivals = () => ({ last: new Map(), rooms: new Map() });

/**
 * An answer longer than Claude Code gives Claude in one piece is saved to a file, and Claude is told so (2.1.355: "Error: result
 * (131,020 characters across 1,214 lines) exceeds maximum allowed tokens. Output has been saved to ...", handed to this hook as
 * the result itself, with no isError; other tools' long results open with <persisted-output>). It arrived, though no number can be
 * read from it: all that this read gave counts as here, until the next answer says its own number or is lost.
 */
const SAVED = /^(?:Error: result \([\d,]+ characters[^\n]* exceeds maximum allowed tokens|<persisted-output>)/;
const ALL = Number.MAX_SAFE_INTEGER;

const wordsOf = (call) => `${call.chat} ${chatToolOf(call.tool)?.server} ${call.room ?? ''}`;

/** The named read with `got` on it, once something is known of its room; never one the model wrote. */
export function withGot(call, seen) {
  const { got: _guessed, ...rest } = call;
  const words = wordsOf(rest);
  const got = seen.last.get(seen.rooms.get(words) ?? words);
  return got === undefined ? rest : { ...rest, got };
}

/**
 * Learn from what came back, as Claude Code hands it on: `{ result: [{ type: 'text', text }] }`, or `isError` when the
 * connection broke or the time ran out. A failed read leaves the last number as it was, so the next one says so; the first of a
 * room says 0. An answer in a form not known here teaches nothing.
 */
export function noteArrival(call, out, seen) {
  const words = wordsOf(call);
  const at = seen.rooms.get(words) ?? words;
  const text = typeof out?.result === 'string' ? out.result : (Array.isArray(out?.result) ? out.result : []).map((b) => (typeof b?.text === 'string' ? b.text : '')).join('\n');
  if (SAVED.test(text)) { seen.last.set(at, ALL); return; }
  if (!out || out.isError) { if ((seen.last.get(at) ?? ALL) === ALL) seen.last.set(at, 0); return; }
  const room = READ_OF.exec(text)?.[1];
  if (!room) return;
  const key = `${call.chat} ${chatToolOf(call.tool)?.server} id ${room}`;
  seen.rooms.set(words, key);
  seen.last.delete(words);
  const last = Math.max(0, ...[...text.matchAll(HEADER)].map((m) => Number(m[1])));
  const had = seen.last.get(key) ?? 0;
  if (last) seen.last.set(key, Math.max(last, had === ALL ? 0 : had));
}
