// "Don't ask me" (D118, job a12), the plugin's code half: what acting-rules.mjs decides, wired into the hooks module. A
// hooks module, like chat-mark.mjs and computer.mjs: no Node, `$` reaches everything outside. Three hooks:
//   - the person's yes: an AskUserQuestion with the plugin's own header, answered by the person's click (never answers
//     the model sent itself), leaves `aisle-act-yes-<session>` with the room the question named, which listen.sh moves
//     into the folder only when the plugin asked this folder about that room;
//   - the person writing: a prompt the engine stamps as theirs (composer, bridge, the SDK host) marks the chat "typed";
//   - the guard: in a chat the listener woke in a folder that acts on its own (`aisle-woke-<session>` says "woke"), a call
//     of the never list is refused until the person writes; and, woken or not, no call writes the plugin's own files.
// A guard that cannot tell whether the chat was woken lets the call go, as every call went before a12: a broken file
// read must not stop every chat that has the plugin. But a woken mark that is there and cannot be read holds the guard
// (a woken turn could make its own mark unreadable to end its window); its refusal then names the file and says to delete
// it, since the person's writing cannot replace a mark that cannot be written either (the second reader of a12). Once it
// knows the chat was woken, a commit it cannot scan is refused, and so is a call it cannot judge.
import { dataFolderFromRoot } from './reopen-rules.mjs';
import { shellCommands, gitSub, progName, withCwd } from './acting-shell.mjs';
import { serversFileOf, parseServers } from './allow-rules.mjs';
import {
  wokeFileOf, actYesFileOf, isWoken, typedMark, isTyped, actYesOf, armingWrite, wokenDecision, commitDecision, unreadableLift,
} from './acting-rules.mjs';

/**
 * The tools the guard looks at: the shell (Monitor runs a command there too), files, sessions and schedules, a phone notice and a message to an agent, web
 * fetches, and every app's connector tool (AIsle's own, email, chat, a browser, computer control, publishing), since the
 * reader of a12 (B2): a woken turn may read through another app, never send, click, change or publish through it.
 */
export const GUARDED_TOOLS = /^(Bash|PowerShell|Monitor|Read|Grep|Glob|Write|Edit|MultiEdit|NotebookEdit|NotebookRead|RemoteTrigger|CronCreate|ScheduleWakeup|Workflow|PushNotification|SendMessage|WebFetch|mcp__.+)$/;

const nowOf = async ($) => {
  try { return Number(await $.clock.now()); } catch { return Date.now(); }
};
/** A woken mark's text: '' when there is none, null when it is there and cannot be read. */
const markOf = async ($, file) => {
  let there = false;
  try { there = await $.fs.exists(file); } catch { return ''; }
  if (!there) return '';
  try { return String(await $.fs.read(file)); } catch { return null; }
};
const sessionOf = async ($) => {
  try { return await $.session.id(); } catch { return null; }
};

/**
 * Whether this chat is in a turn the room woke, in a folder that acts on its own → { woken, unreadable }, unreadable the
 * mark's path when it is there and cannot be read (it holds the guard). Not woken whenever it cannot tell.
 */
export async function wokenState($) {
  try {
    const file = wokeFileOf(dataFolderFromRoot($.plugin.root), await sessionOf($));
    if (!file) return { woken: false, unreadable: null };
    const text = await markOf($, file);
    return { woken: isWoken(text, await nowOf($)), unreadable: text === null ? file : null };
  } catch {
    return { woken: false, unreadable: null };
  }
}
/** Whether this chat is in a turn the room woke, in a folder that acts on its own. False whenever it cannot tell. */
export const wokenHere = async ($) => (await wokenState($)).woken;

/** The servers this chat's module found to be AIsle's (allow.mjs's file); [] when it cannot tell (then by name, as before). */
async function aisleServersHere($) {
  try {
    const file = serversFileOf($.plugin.root, await sessionOf($));
    if (!file || !(await $.fs.exists(file))) return [];
    return parseServers(String(await $.fs.read(file)));
  } catch {
    return [];
  }
}

/** A git commit's staged diff (with -a, the tracked changes too), read in the folder the command runs in. */
async function commitDiff($, tool, command) {
  const cwd = await $.session.cwd();
  const cmds = withCwd(shellCommands(command, { powershell: tool === 'PowerShell' }), { event: { cwd }, state: {} });
  let out = '';
  for (const { w, cwd: at } of cmds) {
    if (progName(w[0]) !== 'git' || gitSub(w).sub !== 'commit') continue;
    const { args, before } = gitSub(w);
    const dirAt = before.indexOf('-C');
    const dir = dirAt >= 0 && before[dirAt + 1] ? before[dirAt + 1] : at;
    const run = async (argv) => {
      const r = await $.process.run(['git', '-C', dir, ...argv], { timeoutMs: 15_000 });
      if (r.exitCode !== 0) throw new Error('git diff failed');
      return String(r.stdout ?? '');
    };
    out += await run(['diff', '--cached', '--no-color', '--no-ext-diff']);
    if (args.some((a) => a === '-a' || a === '--all' || /^-[a-zA-Z]*a[a-zA-Z]*$/.test(a))) out += await run(['diff', '--no-color', '--no-ext-diff']);
  }
  return out;
}

/** The guard: the refusal the call gets, or null when it goes ahead. */
async function guardOf($, e) {
  const { tool, ...input } = e;
  let arming = null, judged = true;
  try { arming = armingWrite(tool, input); } catch { judged = false; }
  if (arming) return arming.message;
  const { woken, unreadable } = await wokenState($);
  if (!woken) return null;
  const lift = unreadable ? unreadableLift(unreadable) : undefined;
  let d = null;
  try { d = wokenDecision(tool, input, lift, { aisleServers: /^mcp__.+__post_message$/.test(tool) ? await aisleServersHere($) : [] }); } catch { judged = false; }
  if (!judged) return `AIsle (D118): this call could not be checked, so it waits, in a turn the room woke, in a folder that acts on its own. ${lift ?? 'Your user lifts this by writing to you in this chat.'}`;
  if (d.decision === 'deny') return d.message;
  if (d.decision !== 'scan') return null;
  try {
    const c = commitDecision(await commitDiff($, tool, input.command), lift);
    return c.decision === 'deny' ? c.message : null;
  } catch {
    return `AIsle (D118): the commit could not be checked for secrets, so it waits, in a turn the room woke, in a folder that acts on its own. ${lift ?? 'Your user lifts this by writing to you in this chat.'}`;
  }
}

/** A room id as the plugin's question names it: 36 characters of hex and dashes, in the server's form. */
const ROOM_ID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
/**
 * The rooms the person said yes for (the a12 reader's B1): the room ids named in each 'AIsle acts' question they answered
 * yes to, in the order the questions came, each once. Each question goes through actYesOf alone, so the one rule for a
 * yes (the person's click, the header, the label) is the only one. A yes whose question names no room names none here,
 * and listen.sh then arms nothing.
 */
export function actYesRoomsOf(input, result) {
  if (!actYesOf(input, result)) return null;
  const rooms = [];
  for (const q of Array.isArray(input.questions) ? input.questions : []) {
    if (!actYesOf({ questions: [q] }, result)) continue;
    for (const m of String(q.question).matchAll(ROOM_ID)) {
      const id = m[0].toLowerCase();
      if (!rooms.includes(id)) rooms.push(id);
    }
  }
  return rooms;
}

/**
 * The person's yes to the plugin's question, kept for listen.sh, from the answer the tool gave: the click's time on the
 * first line, then each room the yes named, a line each. Never throws.
 */
async function keepYes($, e, ran) {
  try {
    const rooms = actYesRoomsOf(e, ran?.result);
    if (!rooms) return;
    const file = actYesFileOf(dataFolderFromRoot($.plugin.root), await sessionOf($));
    if (file) await $.fs.write(file, `${Math.round(await nowOf($))}\n${rooms.map((r) => `${r}\n`).join('')}`);
  } catch {
    // Then the folder is not armed: the mode fails closed, and the plugin asks again at the next AIsle call.
  }
}

/** The person wrote in this chat: whatever the room woke, the guard lifts. Never throws. */
async function typed($) {
  try {
    const file = wokeFileOf(dataFolderFromRoot($.plugin.root), await sessionOf($));
    if (file && (await $.fs.exists(file))) await $.fs.write(file, typedMark(await nowOf($)));
  } catch {
    // The mark stays as it was: a guard that holds a little longer, never one that lifts for a wake.
  }
}

export const register = (on) => {
  // The guard. A hook that fails before it knows whether the room woke this chat lets the call go as it came, as the other
  // modules' do.
  on('tool.call', { tool: GUARDED_TOOLS }, async ($, e, next) => {
    const deny = await guardOf($, e);
    return deny ? { deny } : next(e);
  }).catch(($, e, next) => next(e));
  // The person's own click, read after the app asked them.
  on('tool.call', { tool: 'AskUserQuestion' }, async ($, e, next) => {
    const ran = await next(e);
    await keepYes($, e, ran);
    return ran;
  }).catch(($, e, next) => next(e));
  // Observe only: the prompt goes ahead whatever this does.
  on('prompt.submit', async ($, e, next) => {
    if (isTyped(e)) await typed($);
    return next(e);
  }).catch(($, e, next) => next(e));
};
