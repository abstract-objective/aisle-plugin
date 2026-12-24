// Each chat's own read mark (job d23): this names the chat in AIsle's read_chat and whoami, so a worker chat's
// read no longer takes the new messages out of the listening chat's next read. What it adds, and where, is decided
// in chat-mark-rules.mjs: only on the main loop, only to those two tools, and only where that server's read_chat
// says it takes `chat`; there a call never carries a `chat` the model wrote. A hooks module, like update.mjs and
// link.mjs: no Node, `$` reaches everything outside, and nothing here may throw or make the person wait. Anything
// that goes wrong sends the call as the model made it, which is how every call went before. It reaches no network,
// runs no program and changes no setting. It writes one file, in the plugin's own data folder: `named-<session>`,
// which tells this chat's listener (listen.sh) to name the chat to the room too, from then on. Its turn.start and its
// tool.call also run D161's part (allow.mjs), which writes `servers-<session>`.
import { CHAT_TOOLS, chatToolOf, takesChat, takesGot, anyTakesChat, chatIdOf, withChat, namedFileOf, newArrivals, withGot, noteArrival } from './chat-mark-rules.mjs';
import { computerAtTurn } from './computer.mjs';
import { allowAtTurn, allowServer } from './allow.mjs';

/** Tell this chat's listener that its reads are named, once: the file holds the chat's 32 hex. Never throws. */
async function tellListener($, sessionId, chat) {
  try {
    const file = chat ? namedFileOf($.plugin.root, sessionId) : null;
    if (file && !(await $.fs.exists(file))) await $.fs.write(file, `${chat}\n`);
  } catch {
    // The listener names no chat to /watch; the reads still name it.
  }
}

/** The call with this chat named, the chat, and whether its room takes `got`; or the call as it came, null and false. */
async function named($, e) {
  let aisle = false;
  try {
    const tools = await $.tool.list();
    aisle = takesChat(tools, e.tool);
    if (!aisle) return { call: e, chat: null, got: false };
    // D161: this server is AIsle's, so its reads may run with no prompt (allow.mjs).
    await allowServer($, e.tool);
    const sessionId = e.agentId === undefined ? await $.session.id() : null;
    const chat = sessionId ? await chatIdOf(sessionId) : null;
    if (chat) await tellListener($, sessionId, chat);
    return { call: withChat(e, chat), chat, got: takesGot(tools, e.tool) };
  } catch {
    // On an AIsle room that takes `chat`, never one the model wrote; anywhere else, the call as it came.
    return { call: aisle ? withChat(e, null) : e, chat: null, got: false };
  }
}

/**
 * At a main-loop turn's start, before the chat has called anything: if its AIsle room takes `chat`, its listener
 * may name it from now on, so a worker chat's read is kept from this chat's first wake, not only from its first
 * read. A file already there costs one look.
 */
async function atTurn($) {
  try {
    const sessionId = await $.session.id();
    const chat = await chatIdOf(sessionId);
    const file = chat ? namedFileOf($.plugin.root, sessionId) : null;
    if (!file || (await $.fs.exists(file))) return;
    if (anyTakesChat(await $.tool.list())) await $.fs.write(file, `${chat}\n`);
  } catch {
    // Then the chat's first named read tells its listener (tellListener).
  }
}

export const register = (on) => {
  // A hook that fails before it passed the call on lets the call go ahead as it came. The engine takes
  // `.catch` only chained where on() is called: a registration kept in a variable, or `?.catch`, makes it
  // refuse the whole hooks module, and with it the self-update, the way back and the link (measured with
  // `claude plugin validate` and a headless run, 2.1.299, 2026-10-21).
  const seen = newArrivals();
  on('tool.call', { tool: CHAT_TOOLS }, async ($, e, next) => {
    const { call, chat, got } = await named($, e);
    if (!chat || !got || chatToolOf(e.tool)?.tool !== 'read_chat') return next(call);
    // Job rl1: say which message reached this chat last, and see whether this answer comes.
    let out;
    try {
      out = await next(withGot(call, seen));
      return out;
    } finally {
      noteArrival(call, out, seen);
    }
  }).catch(($, e, next) => next(e));
  // Observe only: the turn goes ahead whatever this does. A subagent's turn is not this chat's.
  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined) return next(e);
    await atTurn($);
    // And its computer (D124, computer.mjs): one turn.start for all three, as the engine takes only one with no matcher.
    await computerAtTurn($);
    // And which of its servers are AIsle's, for listen.sh's read allow (D161, allow.mjs).
    await allowAtTurn($);
    return next(e);
  }).catch(($, e, next) => next(e));
};
