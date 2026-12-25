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
// knows the chat was woken, a commit it cannot scan is refused, and so is a call it cannot judge, or a plain "git pull"
// when git's settings, which say whether it rebases, cannot be read. A guard that breaks, or that takes longer than the app
// gives a hook for its own work (10 seconds, by the app's reference), is asked once more by its catch, and then such a call waits too.
import { dataFolderFromRoot, onWindows, hostPath } from './reopen-rules.mjs';
import { shellCommands, gitSub, gitFolder, foldersTold, POINTED, positional, progName, withCwd, commitTakes, makesCommit, ignoredFirst, lookSteps, LOOK_MS, MARK_MS } from './acting-shell.mjs';
import { serversFileOf, parseServers } from './allow-rules.mjs';
import {
  wokeFileOf, actYesFileOf, isWoken, typedMark, isTyped, actYesOf, armingWrite, wokenDecision, commitDecision, unreadableLift,
  pullAsks, pullRefusal, settingsRebase, PULL_SETTINGS,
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

/**
 * The git commands of a line, each with the folder it runs in and a way to ask git there; `none`: the exit code that says "nothing found". `stands`: whether that folder is there yet.
 * `takes` and `paths`: what a commit of the line takes beside what is staged (commitTakes). Git is started without the shell here, so on Windows Git Bash's "/c/..." is told as "C:/...".
 * A folder that a git command names by itself (-C, --git-dir) and that the line does not tell is null and never the chat's own: a commit there cannot be checked, so it waits, and a pull there is asked nothing.
 * `sure`: whether nothing before the command leaves it open where the shell stands by then (foldersTold).
 */
async function gitsOf($, tool, command) {
  const cwd = await $.session.cwd(), told = (p) => hostPath(p, tool !== 'PowerShell' && onWindows($.plugin.root));
  const cmds = withCwd(shellCommands(command, { powershell: tool === 'PowerShell' }), { event: { cwd }, state: {} }), words = cmds.map((c) => c.w), sure = foldersTold(command, words), pointed = POINTED.test(command), gits = [];
  cmds.forEach(({ w, cwd: from }, at) => {
    if (progName(w[0]) !== 'git') return;
    const git = gitSub(w), to = gitFolder(git, from, pointed), dir = to === null ? null : told(to);
    const stands = async () => { try { return dir !== null && (dir === cwd || (await $.fs.exists(dir))); } catch { return true; } };
    gits.push({ w, at, dir, sure: sure[at], ...git, stands, ask: async (argv, none = 0) => {
      const r = await $.process.run(['git', '-c', 'core.quotePath=false', '-C', dir, ...argv], { timeoutMs: LOOK_MS });
      if (r.exitCode !== 0 && r.exitCode !== none) throw new Error(`git ${argv[0]} failed`);
      return String(r.stdout ?? '');
    } });
  });
  const { takes, paths, ended } = commitTakes(words);
  // (Windows PowerShell writes behind a .gitignore in letters that git cannot read.)
  return { gits, takes, ended, paths: paths.map((p) => ({ ...p, path: told(p.path) })), cwd, ignored: tool === 'PowerShell' ? [] : ignoredFirst(command, words) };
}

/** lookSteps run in one folder until `end`, by the app's hands: git, and the files read piece by piece. */
async function lookIn($, dir, end, what) {
  let top = null;
  const run = async (until, ...args) => {
    const ask = async () => $.process.run(['git', '-c', 'core.quotePath=false', '-C', dir, ...args], { timeoutMs: Math.max(1, until - (await nowOf($))) });
    let r = await ask().catch(() => null);
    // A busy Windows does not always start a program, or it ends one with a code that git never has: once more.
    if (!r || (!r.isStdoutTruncated && !(r.exitCode !== null && r.exitCode >= 0 && r.exitCode < 256))) r = await ask();
    return r.isStdoutTruncated ? { much: true } : { code: r.exitCode, out: String(r.stdout ?? '') };
  };
  const answer = async ({ git, head, file, from, size, brief }) => {
    const until = end + (brief ? MARK_MS : 0);
    if ((await nowOf($)) >= until) return { late: true };
    // The folder that git's names start from. Without it no file can be read, so nobody could look.
    if (file && top === null) { const a = await run(until, 'rev-parse', '--show-toplevel'); if (a.code !== 0) throw new Error('git rev-parse failed'); top = a.out.trim(); }
    try {
      if (!file) return await run(until, ...(git ?? ['rev-parse', '-q', '--verify', `${head}^{}`]));
      return { code: 0, out: String(await $.fs.read(`${top}/${file}`, { offset: from, length: size })) };
    } catch { return (await nowOf($)) >= until ? { late: true } : {}; }
  };
  const steps = lookSteps(what);
  let step = steps.next();
  while (!step.done) step = steps.next(await answer(step.value));
  return step.value;
}

/** What the commits of a line would take, looked through for secrets as the worker's gate does it, in one time for all: the first answer of lookSteps that is not clean, else { hits: 0 }; undefined: nobody can tell. */
async function commitLook($, { gits, takes, paths, ended, cwd, ignored }) {
  const end = (await nowOf($)) + LOOK_MS, made = gits.filter((g) => makesCommit(g)), places = new Map();
  if (made.some((g) => g.dir === null)) return undefined;
  const place = (dir) => places.get(dir) ?? places.set(dir, { commit: false, takes: '', paths: [] }).get(dir);
  // A commit whose folder the line leaves open is looked at where its words lead and where the line starts.
  const spots = new Set(made.flatMap((g) => (g.sure ? [g.dir] : [g.dir, cwd])));
  for (const dir of spots) place(dir).commit = true;
  let all = takes;
  // Where nobody can tell the folder of a path, or it is not there, all of the disk; and what is forced in is looked for where the line starts and where its words lead.
  const by = new Map(gits.map((g) => [g.at, g])), stood = new Map();
  for (const p of made.length ? paths : []) {
    const { dir, sure, stands } = by.get(p.at), there = stood.get(dir) ?? stood.set(dir, await stands()).get(dir);
    if (!sure || !there) all = 'disk';
    for (const to of sure && there ? [dir] : p.forced ? new Set([cwd, there ? dir : cwd]) : []) place(to).paths.push(p);
  }
  for (const dir of spots) Object.assign(place(dir), { takes: all, ended, ignored: dir === cwd ? ignored : [] });
  for (const [dir, what] of places) { const said = await lookIn($, dir, end, what); if (said?.hits !== 0) return said; }
  return { hits: 0 };
}

/** Whether git's settings make a plain "git pull" of this line a rebase, on the branch it is on or the line goes to first. */
async function pullRebases(gits) {
  let to = null;
  for (const { w, sub, args, before, stands, ask } of gits) {
    if (sub === 'checkout' || sub === 'switch') to = positional(args)[0] ?? to;
    // A folder that is not there yet has no settings to read.
    if (!pullAsks(w) || !(await stands())) continue;
    const own = before.map((a) => a.replace(/^-c(?=\w)/, '')).filter((a) => /^(pull|branch)\./i.test(a)).map((a) => a.replace(/(\.(rebase|ff))=/i, '$1 '));
    // The command's own "--ff" or "--no-ff" goes before the setting pull.ff.
    if (args.some((a) => /^--(no-)?ff$/.test(a))) own.push('pull.ff true');
    const lines = [await ask(['config', '--get-regexp', PULL_SETTINGS], 1), ...own].join('\n');
    if (lines.trim() && settingsRebase(lines, to ?? (await ask(['symbolic-ref', '-q', '--short', 'HEAD'], 1)).trim())) return true;
  }
  return false;
}

/** The refusal of a call that could not be checked; `again` for a guard that broke or was late, where a second try may go through. */
const unchecked = (lift, again = '') => `AIsle (D118): this call could not be checked, so it waits, in a turn the room woke, in a folder that acts on its own. ${again}${lift ?? 'Your user lifts this by writing to you in this chat.'}`;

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
  if (!judged) return unchecked(lift);
  if (d.decision === 'deny') return d.message;
  if (d.decision !== 'scan') return null;
  let what = 'the commit could not be checked for secrets';
  try {
    const line = await gitsOf($, tool, input.command);
    if (line.gits.some((g) => g.dir === null && makesCommit(g))) what += ', as the line does not tell its folder (write the folder itself behind -C)';
    const c = commitDecision(await commitLook($, line), lift, input.command);
    if (c.decision === 'deny') return c.message;
    what = 'git\'s settings could not be read, and they may make this "git pull" a rebase (--no-rebase or --ff-only goes ahead)';
    return (await pullRebases(line.gits)) ? pullRefusal(lift).message : null;
  } catch {
    return `AIsle (D118): ${what}, so it waits, in a turn the room woke, in a folder that acts on its own. ${lift ?? 'Your user lifts this by writing to you in this chat.'}`;
  }
}

/** What the app asks when the guard broke or outran its time: in a turn the room woke the call waits; in every other, and when the guard had let it go already, it goes. */
async function guardFailed($, e, next) {
  if (next.called) return next(e);
  const { woken, unreadable } = await wokenState($);
  return woken ? { deny: unchecked(unreadable ? unreadableLift(unreadable) : undefined, 'Try it once more. ') } : next(e);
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
  // The guard. When it fails, its catch asks again whether the room woke this chat: if so the call waits, and where that
  // cannot be told it goes as it came, as the other modules' do.
  on('tool.call', { tool: GUARDED_TOOLS }, async ($, e, next) => {
    const deny = await guardOf($, e);
    return deny ? { deny } : next(e);
  }).catch(guardFailed);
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
