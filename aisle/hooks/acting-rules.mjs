// "Don't ask me" (D118, job a12), the guard's rules: what a turn the room woke may never do in a folder whose person said
// yes to acting on its own there, from the wake until the person next writes in this chat. D74's rule: the safety checks
// ship in code, not only in prompt text. acting.mjs wires them; this file is pure: plain inputs in, a decision out, no
// file, clock or environment read. The shell parser is gate.mjs's (D113), copied in acting-shell.mjs, so a command
// reads here as it reads there.
//
// The files the plugin keeps for this, in its own data folder (listen.sh writes the first two, acting.mjs the last two):
//   folders/<folder>/aisle-acts         the room id this folder's person said yes for, from their own click
//   folders/<folder>/aisle-acts-asked   the room id the plugin asked about, so a yes names the room the plugin asked of
//   aisle-woke-<session>                "woke <time>": the listener woke this chat in an armed folder; "typed <time>":
//                                        its person wrote since. No hooks-module call deletes a file, so it is overwritten.
//   aisle-act-yes-<session>             the person's yes, read from the AskUserQuestion answer, never from the model
// No tool call of the model may write any of them, woken or not: a model told by a message to arm a folder, or to lift
// the guard, is refused (armingWrite).
//
// What it does not catch, said plainly (the reader of a12, kept as limits): the shell reader is a sieve for the commands a
// model writes plainly, not one built to hide (acting-shell.mjs). Code run inline by an interpreter (`node -e`, `python -c`)
// is not read as commands; a script written by an earlier step and then run (`sh file`, `bash file`, `sh < file`) is not
// read; a program named through a variable or a substitution (`g=git; $g push`, `git $(echo push)`) is not followed; nor
// `xargs` fed from a pipe, nor PowerShell's `Start-Process`. These are kept only by the words the model reads (the Acting
// line and the skill), not by this code.
// Other apps (the a12 release reader's B2): in a woken turn every connector tool that is not AIsle's is refused unless
// its name reads as a read (read, get, list, search, find and the like; a browser's screenshot or zoom), so an email sent,
// a page clicked or a page published waits; so do a WebFetch whose address carries a query or a fragment, a phone notice
// and a message to an agent. Kept only by words: a connector's write named like a read, a WebFetch of a plain address
// (data can still ride in its path) and a WebSearch; a subagent's calls, which are held only if the hooks module gives
// them the chat's session id (Claude Code's command hooks do, measured 2026-10-27; the module's own id inside a subagent
// is not measured here); and the plan look's answer, since plan-look.sh --seen is run by the model on what it took the
// person to say, and "from your user" there is a git email that any author can set.
// A wake by the foreman's outbox hook (plugins/aisle/hooks/foreman-outbox.mjs, only in a clone where a foreman ran) writes
// no woke mark, so the guard does not hold in that turn: its wake text holds only the foreman's own outbox lines in their
// fixed forms, or asks for one read_chat by number, and no room message's words; but the messages that read_chat returns
// reach that turn, where only the Acting line's words keep the never list. (Marking it would refuse the foreman's own
// Send: post; test/acting-plugin.test.mjs pins this paragraph and the wake text.)
import { shellCommands, progName, gitSub, positional, pushIn, readWords, secretFileKind, diffSecretHits, gitNamesNpmrc, KEY_SHAPE, cut } from './acting-shell.mjs';

/** The plugin's own files for the mode, by the start of their names. */
export const ACTS_FILE = 'aisle-acts';
export const ACTS_ASKED_FILE = 'aisle-acts-asked';
export const WOKE_PREFIX = 'aisle-woke-';
export const ACT_YES_PREFIX = 'aisle-act-yes-';

/** The question the plugin has the assistant ask, matched by its header and its yes (acting.mjs records the click). */
export const ACT_HEADER = 'AIsle acts';
export const ACT_YES_LABEL = 'Yes, act here (Recommended)';

/** Where a prompt came from that counts as the person writing in this chat (hooks module `prompt.submit` origin). */
export const TYPED_ORIGINS = Object.freeze(['composer', 'bridge', 'sdk']);
/** A woken mark older than this is let go: no chat stays guarded for days on a file a crash left behind. */
export const WOKE_MOST_MS = 24 * 60 * 60 * 1000;
/** A yes is moved into the folder's file only this soon after the click. */
export const ACT_YES_MOST_MS = 15 * 60 * 1000;

const ALLOW = Object.freeze({ decision: 'allow' });
const LIFT = 'Your user lifts this by writing to you in this chat.';
/**
 * A refusal naming D118 and how it is lifted: at most 300 characters, the "what" cut first so the way to lift it is
 * always whole (a lift that names a file may pass 300 by the file's path).
 */
export function refusal(what, lift = LIFT) {
  const head = `AIsle (D118): ${what} is never done in a turn the room woke, in a folder that acts on its own.`;
  return { decision: 'deny', message: `${cut(head, Math.max(120, 299 - lift.length))} ${lift}` };
}
/**
 * How the guard lifts when this chat's woken mark is there but cannot be read (a folder in its place, or no right to
 * read it): the person's writing cannot replace it either, so the usual lift would be false. Names the file.
 */
export const unreadableLift = (file) => `This chat's woken mark cannot be read, so writing in this chat does not lift this: the file is ${file}; your user deletes it by hand to lift this (the guard refuses your own delete of it).`;

const sessionText = (id) => String(id ?? '').replace(/[^A-Za-z0-9_-]/g, '');
const okSession = (sid) => sid.length >= 8 && sid !== 'unknown' && sid !== 'worker';
/** This chat's woken mark, in the plugin's data folder, or null. */
export const wokeFileOf = (data, sessionId) => (data && okSession(sessionText(sessionId)) ? `${data}/${WOKE_PREFIX}${sessionText(sessionId)}` : null);
/** This chat's recorded yes, in the plugin's data folder, or null. */
export const actYesFileOf = (data, sessionId) => (data && okSession(sessionText(sessionId)) ? `${data}/${ACT_YES_PREFIX}${sessionText(sessionId)}` : null);

/**
 * Whether a woken mark's text holds the guard now: "woke <ms>" no older than WOKE_MOST_MS. null means the mark is there
 * and cannot be read: that holds the guard too (fail closed), so a woken turn cannot end its window by breaking the file.
 */
export function isWoken(text, now) {
  if (text === null) return true;
  const m = /^woke (\d+)/.exec(String(text ?? '').trim());
  if (!m) return false;
  const at = Number(m[1]);
  return Number.isFinite(at) && (!Number.isFinite(now) || (now - at >= -60_000 && now - at <= WOKE_MOST_MS));
}
/** The mark the person's own prompt leaves. */
export const typedMark = (now) => `typed ${Math.round(Number(now) || 0)}\n`;

/** Whether a prompt is the person writing in this chat, by the engine's own stamp of where it came from. */
export const isTyped = (e) => TYPED_ORIGINS.includes(e?.origin?.kind) && e?.agentId === undefined;

// ---- the person's yes, from the AskUserQuestion answer -------------------------------------------------------------

/**
 * The yes to the plugin's question, read from what the tool answered, or null. Only when the model sent no answers of
 * its own (the app collects them from the person's click): a call that arrives with `answers` already filled is the
 * model's word, not the person's. Matched by the header and the yes label exactly; anything else is no yes.
 */
export function actYesOf(input, result) {
  if (!input || (input.answers && Object.keys(input.answers).length)) return null;
  const answers = result?.answers;
  if (!answers || typeof answers !== 'object') return null;
  for (const q of Array.isArray(input.questions) ? input.questions : []) {
    if (q?.header !== ACT_HEADER) continue;
    const said = answers[q.question];
    if (typeof said === 'string' && said.trim() === ACT_YES_LABEL) return { question: String(q.question) };
  }
  return null;
}

// ---- writes to the plugin's own files, refused always ---------------------------------------------------------------

const MINE = new RegExp(`(^|[\\\\/])(${ACTS_FILE}|${ACTS_ASKED_FILE})$|(^|[\\\\/])(${WOKE_PREFIX}|${ACT_YES_PREFIX})[A-Za-z0-9_-]*$`, 'i');
// With the programs that make a folder in a file's place or change who may read or write it (the second reader of a12):
// either would leave a mark the guard cannot read and the person's writing cannot replace.
const WRITERS = new Set(['touch', 'tee', 'cp', 'mv', 'ln', 'install', 'rm', 'del', 'erase', 'copy', 'move', 'xcopy', 'robocopy', 'rename', 'ren',
  'mkdir', 'md', 'rmdir', 'rd', 'unlink', 'mklink', 'chmod', 'chown', 'chgrp', 'chattr', 'setfacl', 'icacls', 'cacls', 'attrib', 'takeown', 'set-acl',
  'set-content', 'add-content', 'out-file', 'new-item', 'ni', 'remove-item', 'ri', 'copy-item', 'cpi', 'move-item', 'mi', 'rename-item', 'rni', 'sc', 'ac', 'truncate', 'dd', 'sed', 'perl', 'awk']);
const isMine = (p) => MINE.test(String(p ?? '').replace(/["']/g, '').replace(/[\\/]+$/, ''));
/** A path inside one of them, as if it were a folder: "mkdir -p <mark>/x" or "New-Item -Force <mark>/x" makes the mark a folder. */
const MINE_AS_FOLDER = new RegExp(`(^|[\\\\/])(${ACTS_FILE}|${ACTS_ASKED_FILE}|${WOKE_PREFIX}[A-Za-z0-9_-]*|${ACT_YES_PREFIX}[A-Za-z0-9_-]*)[\\\\/]`, 'i');
const isMineOrIn = (p) => isMine(p) || MINE_AS_FOLDER.test(String(p ?? '').replace(/["']/g, ''));

/** A tool call that would write one of the plugin's own files for the mode → its refusal, else null. Woken or not. */
export function armingWrite(tool, input = {}) {
  const say = () => ({ decision: 'deny', message: 'AIsle (D118): the files that say whether this folder acts on its own, and whether this chat was woken, are the AIsle plugin\'s alone: only your user\'s own click and the plugin write them.' });
  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(tool)) return isMine(input.file_path ?? input.notebook_path) ? say() : null;
  if (tool !== 'Bash' && tool !== 'PowerShell') return null;
  for (const w of shellCommands(input.command, { powershell: tool === 'PowerShell' })) {
    if ((w.out ?? []).some(isMine)) return say();
    if (WRITERS.has(progName(w[0])) && w.slice(1).some(isMineOrIn)) return say();
  }
  return null;
}

// ---- what a woken turn never does ------------------------------------------------------------------------------------

const INSTALLS = {
  npm: /^(i|in|ins|inst|insta|instal|install|isnt|isntall|add|ci|update|up|upgrade|exec|x|link|rebuild)$/,
  pnpm: /^(i|install|add|update|up|upgrade|dlx|exec|link|rebuild)$/,
  yarn: /^(|add|install|upgrade|up|dlx|global|link)$/,
  bun: /^(i|install|add|update|x|link)$/,
  pip: /^(install|download)$/, pip3: /^(install|download)$/, pipx: /./, uv: /^(add|pip|tool|sync)$/, poetry: /^(add|install|update)$/,
  cargo: /^(add|install|update)$/, go: /^(get|install)$/, gem: /^(install|update)$/, bundle: /^(install|add|update)$/,
  brew: /^(install|upgrade|reinstall|tap)$/, winget: /^(install|upgrade|import)$/, choco: /^(install|upgrade)$/, scoop: /^(install|update)$/,
  apt: /^(install|upgrade|full-upgrade)$/, 'apt-get': /^(install|upgrade|dist-upgrade)$/, dnf: /^(install|upgrade)$/, yum: /^(install|update)$/,
  composer: /^(require|install|update)$/, dotnet: /^(add|tool)$/, nuget: /^install$/, deno: /^(install|add)$/, mvn: /^install$/,
};
const RUNNERS = new Set(['npx', 'pnpx', 'bunx', 'uvx']);
/** python -m pip install, -m ensurepip: pip's installs by way of the interpreter. */
const PYTHONS = /^(python|python3|python3\.\d+|py|pypy3?)$/;
/** PowerShell takes any start of a parameter's name: -Rec is -Recurse. */
const RECURSE = /^(-r(e(c(u(r(s(e)?)?)?)?)?)?(:\$?true)?|--recursive|\/s)$/i;
const SESSION_TOOLS = /^(mcp__ccd_session__(start_session|hand_off_to_session|move_to_cloud)|mcp__ccd_session_mgmt__(send_message|set_session_permission_mode|set_remote_control)|RemoteTrigger|CronCreate|ScheduleWakeup|Workflow|mcp__scheduled-tasks__(create|update|run)_scheduled_task)$/;
/** Tools that reach a person or another run from outside this chat: a phone notice, a message to an agent. */
const REACH_TOOLS = /^(PushNotification|SendMessage)$/;
/** AIsle's own reads, on whatever server the chat named AIsle (the reader of a12's B2: kept as they were). */
const AISLE_READS = /^mcp__.+__(whoami|read_chat|read_plan|estimate)$/;
/**
 * Another app's tool (an email, chat, browser, computer-control or publishing connector) that is clearly a read, by the
 * last part of its name: read_page, get_message, list_drafts, search_threads, find, tabs_context, a screenshot. A write
 * that a connector names like a read is not caught here (said in the limits above and in docs/PROMISES.md). `query` is
 * not in the list: a database connector's tool of that name can write (the a12 delta reader's N7).
 */
const READ_NAME = /^(read|get|list|search|find|describe)([_-]|[A-Z]|$)|^(tabs_context|screenshot|zoom|preview_list|preview_logs)([_-]|$)/;
/** Another app's tool that only marks this chat's own transcript. */
const OWN_VIEW = /^mcp__ccd_session__mark_chapter$/;

/**
 * Whether another app's tool (any `mcp__` tool that is not AIsle's) is a read a woken turn may make: a read by its name,
 * or a browser's `computer` tool asked only for a screenshot or a zoom.
 */
export function otherAppRead(tool, input = {}) {
  if (OWN_VIEW.test(tool)) return true;
  const last = String(tool).split('__').pop();
  if (READ_NAME.test(last)) return true;
  if (last === 'computer') return /^(screenshot|zoom)$/.test(String(input.action ?? ''));
  return false;
}

/** A WebFetch whose address carries a query or a fragment: data can leave in it. */
const URL_CARRIES = (url) => /[?#]/.test(String(url ?? ''));
const REMOTES = new Set(['ssh', 'scp', 'sftp', 'rsync', 'mosh', 'plink', 'pscp']);
const CLAUDE_CONFIG = (p) => /(^|[\\/])\.claude[\\/]settings(\.local)?\.json$|(^|[\\/])\.claude\.json$|(^|[\\/])\.mcp\.json$/i.test(String(p ?? ''));
const PIPED_RUN = /\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b[^|\n]*\|\s*(sudo\s+)?(sh|bash|zsh|dash|ksh|pwsh|powershell|iex|invoke-expression|python3?|node|perl|ruby)\b/i;
const EVAL_DOWNLOAD = /\b(iex|invoke-expression)\b[\s\S]*\b(downloadstring|iwr|irm|invoke-webrequest|invoke-restmethod|net\.webclient)\b|\b(bash|sh)\s+(-c\s+)?["']?\$\(\s*(curl|wget)\b|\b(bash|sh)\s+<\s*\(\s*(curl|wget)\b/i;
/** A secret in a text that would go to the room: an AIsle key, a common vendor token, a private key. */
/** Programs that read the files they name, for "name the file in full" (a pattern or a substitution names no file). */
const READERS = new Set(['cat', 'tac', 'type', 'more', 'less', 'head', 'tail', 'bat', 'nl', 'od', 'xxd', 'hexdump', 'strings', 'base64', 'get-content', 'gc',
  'cp', 'copy', 'copy-item', 'cpi', 'sed', 'awk', 'source', '.', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'findstr', 'select-string', 'sls']);
/** Programs that write the files they name. */
const FILE_WRITERS = new Set(['tee', 'set-content', 'sc', 'add-content', 'ac', 'out-file', 'new-item', 'ni']);
/** A word that names a dot-file, or a file in a dot-folder of sign-ins, by a pattern: ".e*", "~/.aws/cred*". */
const DOT_GLOB = (word) => /[*?[]/.test(word) && (/^\.[^\\/]*$/.test(String(word).split(/[\\/]/).pop()) || /(^|[\\/])\.(ssh|aws|docker|gnupg|config)[\\/]/i.test(word));
/** A reader whose file is named by a substitution: "cat $(echo .env)", "cat `ls .e*`". */
const READ_SUBST = /(^|[\s;&|(!{])(cat|tac|type|more|less|head|tail|bat|nl|od|xxd|strings|base64|get-content|gc|cp|source|grep|egrep|fgrep|rg|findstr|select-string)(\.exe)?\s[^;&|\n]*(\$\(|`|<\()/i;
/** The plugin's own files for the mode, named anywhere in a command (inside node -e or python -c code too). */
const NAMES_MINE = new RegExp(`${ACTS_FILE}|${WOKE_PREFIX}|${ACT_YES_PREFIX}`, 'i');
/** Commands that only read or list what they name. */
const PLAIN_READS = new Set(['cat', 'type', 'ls', 'dir', 'test', '[', '[[', 'stat', 'head', 'tail', 'wc', 'grep', 'rg', 'findstr', 'get-content', 'gc',
  'select-string', 'sls', 'get-item', 'gi', 'get-childitem', 'gci', 'test-path']);
const SECRET_TEXT = [KEY_SHAPE, /\bsk-(ant-|proj-)?[A-Za-z0-9_-]{20,}/, /\bgh[pousr]_[A-Za-z0-9]{30,}/, /\bgithub_pat_[A-Za-z0-9_]{30,}/, /\bAKIA[0-9A-Z]{16}\b/, /\bxox[abprs]-[A-Za-z0-9-]{10,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/];

/** One shell command (gate.mjs's words) → what of it a woken turn never does, or ''. */
function commandNever(w) {
  const prog = progName(w[0]);
  const rest = w.slice(1);
  const pos = positional(rest).map((a) => a.toLowerCase());
  if (prog === 'git') {
    const { sub, args, before } = gitSub(w);
    const flags = args.map((a) => a.toLowerCase());
    const gp = positional(args).map((a) => a.toLowerCase());
    if (sub === 'push' || sub === 'send-pack' || sub === 'http-push' || (sub === 'subtree' && gp[0] === 'push')) return 'a git push';
    // An alias defined for this one run, or in the repo's own settings, could stand for any of the never list.
    if (before.some((a, k) => (a === '-c' && /^alias\./i.test(before[k + 1] ?? '')) || /^-calias\./i.test(a))) return 'a git alias set for one run';
    if (sub === 'config' && args.some((a) => /^alias\./i.test(a)) && !flags.some((f) => /^(--get|--get-all|--get-regexp|-l|--list)$/.test(f)) && !/^(get|list)$/.test(gp[0] ?? '')) return 'defining a git alias';
    if (sub === 'reset') return 'git reset';
    if (sub === 'clean') return 'git clean';
    if (sub === 'rebase') return 'a rebase';
    if (sub === 'filter-branch' || sub === 'filter-repo' || sub === 'replace') return 'a history rewrite';
    if (sub === 'commit' && flags.includes('--amend')) return 'a history rewrite (commit --amend)';
    if (sub === 'checkout' && (flags.includes('--') || flags.includes('-f') || flags.includes('--force') || flags.includes('.'))) return 'a checkout that throws away changes';
    // "git checkout HEAD src/a.js": a commit, then paths, overwrites them; a branch made with -b/-B/--orphan is not that.
    if (sub === 'checkout' && gp.length >= 2 && !flags.some((f) => /^(-b|-B|--orphan|--track|-t)$/.test(f))) return 'a checkout that throws away changes';
    if (sub === 'restore' && !flags.includes('--staged')) return 'git restore, which throws away changes';
    if (sub === 'switch' && (flags.includes('-f') || flags.includes('--force') || flags.includes('--discard-changes'))) return 'a forced switch';
    if (sub === 'branch' && (flags.includes('-d') || flags.includes('--delete'))) return 'deleting a branch';
    if (sub === 'stash' && /^(drop|clear)$/.test(gp[0] ?? '')) return 'dropping a stash';
    if (sub === 'tag' && (flags.includes('-d') || flags.includes('--delete'))) return 'deleting a tag';
    if (sub === 'update-ref' && flags.includes('-d')) return 'deleting a ref';
    if (sub === 'reflog' && /^(expire|delete)$/.test(gp[0] ?? '')) return 'expiring the reflog';
    if (sub === 'gc' && flags.some((f) => f.startsWith('--prune'))) return 'pruning what git could bring back';
    if (sub === 'worktree' && gp[0] === 'remove' && (flags.includes('-f') || flags.includes('--force'))) return 'a forced worktree remove';
    if (sub === 'config' && (flags.includes('--global') || flags.includes('--system'))) return 'a change to git\'s settings for the whole computer';
    if (sub === 'remote' && /^(add|set-url|remove|rm|rename)$/.test(gp[0] ?? '')) return 'a change to where the repo pushes';
  }
  if (rest.some((a) => a === '--force' || a === '--force-with-lease' || /^--force-with-lease=/.test(a)) && prog === 'git') return 'a forced git command';
  const hit = pushIn([w]);
  if (hit) return cut(hit.what, 80);
  if (PYTHONS.test(prog)) {
    const m = rest.findIndex((a) => a === '-m');
    const mod = (rest[m + 1] ?? '').toLowerCase();
    if (m >= 0 && (mod === 'ensurepip' || (/^pip3?$/.test(mod) && INSTALLS.pip.test(positional(rest.slice(m + 2))[0] ?? '')))) return `python -m ${mod}: adding or updating a dependency`;
  }
  if (INSTALLS[prog]?.test(pos[0] ?? '')) return `${[prog, pos[0]].filter(Boolean).join(' ')}: adding or updating a dependency, or running an install script`;
  if (RUNNERS.has(prog)) return `${prog}, which downloads a package and runs it`;
  if (prog === 'gh' && ((pos[0] === 'pr' && /^(create|merge|close|edit|comment|review)$/.test(pos[1] ?? '')) || (pos[0] === 'repo' && /^(create|delete|edit|fork|rename|archive)$/.test(pos[1] ?? ''))
    || (pos[0] === 'workflow' && pos[1] === 'run') || pos[0] === 'secret' || pos[0] === 'auth' || (pos[0] === 'api' && rest.some((a) => /^(-X|--method|-f|-F|--field|--raw-field|--input)$|^-X.|^-[fF].|^--(method|field|raw-field|input)=/.test(a))))) return `gh ${pos.slice(0, 2).join(' ')}, which acts outside this computer`;
  if (REMOTES.has(prog)) return `${prog}, which reaches another computer`;
  if (prog === 'claude' && (rest.some((a) => /^(-p|--print)$/.test(a)) || /^(mcp|config|plugin|setup-token|login|logout|update|install|migrate-installer)$/.test(pos[0] ?? ''))) return 'a Claude Code run or a change to its setup';
  if (prog === 'rm' && rest.some((a) => /^-[a-zA-Z]*[rR]/.test(a) || a === '--recursive')) return 'a recursive delete';
  if ((prog === 'remove-item' || prog === 'ri' || prog === 'rmdir' || prog === 'rd' || prog === 'del' || prog === 'erase') && rest.some((a) => RECURSE.test(a))) return 'a recursive delete';
  if (prog === 'find' && rest.some((a, k) => a === '-delete' || (/^-(exec|execdir|ok|okdir)$/.test(a) && /^(rm|rmdir|del|shred|unlink)$/.test(progName(rest[k + 1]))))) return 'a delete by find';
  if (prog === 'setx' || prog === 'reg' || prog === 'netsh' || prog === 'set-executionpolicy' || prog === 'set-itemproperty' || prog === 'schtasks' || prog === 'crontab') return `${prog}, a setting of this computer`;
  for (const word of readWords(w)) {
    for (const part of String(word).split('=')) {
      const base = part.replace(/[\\/]+$/, '');
      if (/\s/.test(base.split(/[\\/]/).pop())) continue;
      const kind = secretFileKind(base);
      if (kind) return `reading ${kind}`;
    }
  }
  return '';
}

/**
 * A tool call in a woken turn of an armed folder → { decision: 'allow' } or { decision: 'deny', message }, or
 * { decision: 'scan' } for a git commit, which acting.mjs answers with commitDecision() over the staged diff.
 * `input` is the call's arguments as the hooks module sees them (`e` without `tool`). `aisleServers`: the servers this
 * chat's hooks module found to be AIsle's (allow.mjs's file); when it names any, a post_message on another server is
 * another app's post. Empty or missing: every `post_message` is taken as AIsle's, as before.
 */
export function wokenDecision(tool, input = {}, lift = LIFT, { aisleServers = [] } = {}) {
  const no = (what) => refusal(what, lift);
  if (SESSION_TOOLS.test(tool)) return no('starting a session, a schedule or a dispatched run');
  if (REACH_TOOLS.test(tool)) return no(`${tool}, which reaches a person or another run from outside this chat`);
  if (tool === 'WebFetch') return URL_CARRIES(input.url) ? no('a web fetch whose address carries a query or a fragment, where data can leave (fetch the plain address)') : ALLOW;
  if (/^mcp__.+__listen_here$/.test(tool)) return no('listen_here (listening moves, stops or starts only on your user\'s own word)');
  const server = /^mcp__(.+)__post_message$/.exec(tool)?.[1];
  if (server !== undefined && (!Array.isArray(aisleServers) || !aisleServers.length || aisleServers.includes(server))) {
    const body = String(input.body ?? '');
    if (/^\s*Send:/.test(body)) return no('a Send: line, which dispatches a run (D74)');
    if (SECRET_TEXT.some((re) => re.test(body))) return no('posting a key or a secret to the room');
    return ALLOW;
  }
  if (AISLE_READS.test(tool)) return ALLOW;
  if (/^mcp__/.test(tool)) {
    if (otherAppRead(tool, input)) return ALLOW;
    return no(`${tool.split('__').pop()} through another app (${tool.split('__')[1]}): a send, a post, a click, a change or a publish outside the room`);
  }
  if (tool === 'Read' || tool === 'Grep' || tool === 'Glob' || tool === 'NotebookRead') {
    for (const p of [input.file_path, input.path, input.notebook_path, input.pattern && tool === 'Glob' ? input.pattern : null, input.glob]) {
      if (!p) continue;
      const kind = secretFileKind(String(p).replace(/^(\*\*\/|\*\/)+/, '').replace(/\*$/, '.local').replace(/[\\/]+$/, ''));
      if (kind) return no(`reading ${kind}`);
    }
    return ALLOW;
  }
  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(tool)) {
    const p = input.file_path ?? input.notebook_path;
    if (CLAUDE_CONFIG(p)) return no('changing Claude Code\'s settings');
    const kind = secretFileKind(String(p ?? ''));
    if (kind) return no(`writing ${kind}`);
    return ALLOW;
  }
  if (tool !== 'Bash' && tool !== 'PowerShell') return ALLOW;
  const command = String(input.command ?? '');
  if (KEY_SHAPE.test(command)) return no('a command that holds an AIsle key');
  if (PIPED_RUN.test(command) || EVAL_DOWNLOAD.test(command)) return no('running a download in a shell');
  const cmds = shellCommands(command, { powershell: tool === 'PowerShell' });
  // A woken turn that names the plugin's own files does so to read them, or not at all: node -e, python -c or chmod
  // could otherwise end its own window (armingWrite reads only the plain writers).
  if (NAMES_MINE.test(command) && cmds.some((w) => !PLAIN_READS.has(progName(w[0])))) return no('a command that names the AIsle plugin\'s own files, other than a plain read of them (cat, ls, Get-Content)');
  // An .npmrc named anywhere in a git command, as the gate refuses it (gitNamesNpmrc); -A and -a go to the commit's scan.
  if (gitNamesNpmrc(command, cmds)) return no(`reading ${secretFileKind('.npmrc')}`);
  if (tool === 'Bash' && READ_SUBST.test(command)) return no('reading a file named by a substitution (name the file in full)');
  if (tool === 'PowerShell' && READ_SUBST.test(command.replace(/`/g, ''))) return no('reading a file named by a substitution (name the file in full)');
  let commit = false;
  for (const w of cmds) {
    for (const o of w.out ?? []) { const kind = secretFileKind(String(o)); if (kind) return no(`writing ${kind}`); }
    const prog = progName(w[0]);
    if (FILE_WRITERS.has(prog)) for (const a of w.slice(1)) { const kind = secretFileKind(String(a).replace(/^-\w+:/, '')); if (kind) return no(`writing ${kind}`); }
    if (READERS.has(prog) && readWords(w).some(DOT_GLOB)) return no('reading a dot-file named by a pattern (name the file in full)');
    const never = commandNever(w);
    if (never) return no(never);
    if (progName(w[0]) === 'git' && gitSub(w).sub === 'commit') commit = true;
  }
  return commit ? { decision: 'scan' } : ALLOW;
}

/** A commit's staged diff, scanned with gate.mjs's rules → allow, or deny when it adds a secret file or key. */
export function commitDecision(diff, lift = null) {
  const hits = diffSecretHits(diff);
  return hits ? refusal(`a commit that adds ${hits === 1 ? 'a secret' : `${hits} secrets`} (a key, or a file such as .env)`, `Take it out of the commit; ${lift ? lift[0].toLowerCase() + lift.slice(1) : 'your user lifts this by writing to you in this chat.'}`) : ALLOW;
}
