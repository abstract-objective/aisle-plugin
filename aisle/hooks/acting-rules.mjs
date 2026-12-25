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
// read; a program named through a variable, or by a substitution whose text the line does not say, is not followed; nor
// `xargs` fed from a pipe, nor PowerShell's `Start-Process`; a `git checkout` of one name counts as a file only when the
// name looks like one ("src/app.js", not "src/app"). These are kept only by the words the model reads (the Acting line and
// the skill), not by this code.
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
import { shellCommands, behindC, cutEnd, progName, gitSub, makesCommit, positional, pushIn, readWords, secretFileKind, gitNamesNpmrc, namesIgnores, fileSaid, KEY_SHAPE, SHELLS, INPUT, cut } from './acting-shell.mjs';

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
const isMine = (p) => MINE.test(cutEnd(String(p ?? '').replace(/["']/g, ''), '\\/'));
/** A path inside one of them, as if it were a folder: "mkdir -p <mark>/x" or "New-Item -Force <mark>/x" makes the mark a folder. */
const MINE_AS_FOLDER = new RegExp(`(^|[\\\\/])(${ACTS_FILE}|${ACTS_ASKED_FILE}|${WOKE_PREFIX}[A-Za-z0-9_-]*|${ACT_YES_PREFIX}[A-Za-z0-9_-]*)[\\\\/]`, 'i');
const isMineOrIn = (p) => isMine(p) || MINE_AS_FOLDER.test(String(p ?? '').replace(/["']/g, ''));

/** The tools that run a shell command. Monitor's runs as Bash's does. */
const SHELL_TOOLS = /^(Bash|PowerShell|Monitor)$/;

/** A tool call that would write one of the plugin's own files for the mode → its refusal, else null. Woken or not. */
export function armingWrite(tool, input = {}) {
  const say = () => ({ decision: 'deny', message: 'AIsle (D118): the files that say whether this folder acts on its own, and whether this chat was woken, are the AIsle plugin\'s alone: only your user\'s own click and the plugin write them.' });
  if (/^(Write|Edit|MultiEdit|NotebookEdit)$/.test(tool)) return isMine(input.file_path ?? input.notebook_path) ? say() : null;
  if (!SHELL_TOOLS.test(tool)) return null;
  for (const w of shellCommands(input.command, { powershell: tool === 'PowerShell' })) {
    if ((w.out ?? []).some(isMine)) return say();
    if (WRITERS.has(progName(w[0])) && w.slice(1).some(isMineOrIn)) return say();
  }
  return null;
}

// ---- what a woken turn never does ------------------------------------------------------------------------------------

/** Each installer's verbs that add or update something. A Map, so a word that is no installer's name finds nothing. */
const INSTALLS = new Map(Object.entries({
  npm: /^(i|in|ins|inst|insta|instal|install|isnt|isntall|add|ci|cit|it|install-test|install-ci-test|clean-install|update|up|upgrade|dedupe|ddp|exec|x|create|link|rebuild)$/,
  pnpm: /^(i|install|add|update|up|upgrade|dlx|exec|create|link|rebuild)$/,
  yarn: /^(|add|install|upgrade|up|dlx|create|global|link)$/,
  bun: /^(i|install|add|a|update|x|create|c|link)$/,
  pip: /^(install|download)$/, pipx: /./, uv: /^(add|pip|tool|sync)$/, poetry: /^(add|install|update)$/,
  conda: /^(install|create|update|upgrade)$/, mamba: /^(install|create|update|upgrade)$/, micromamba: /^(install|create|update|upgrade)$/,
  cargo: /^(add|install|update)$/, go: /^(get|install)$/, gem: /^(install|update)$/, bundle: /^(install|add|update)$/,
  brew: /^(install|upgrade|reinstall|tap)$/, winget: /^(install|upgrade|import)$/, choco: /^(install|upgrade)$/, scoop: /^(install|update)$/,
  apt: /^(install|upgrade|full-upgrade)$/, 'apt-get': /^(install|upgrade|dist-upgrade)$/, dnf: /^(install|upgrade)$/, yum: /^(install|update)$/,
  apk: /^(add|upgrade)$/, zypper: /^(install|in|update|up|dist-upgrade|dup)$/, snap: /^(install|refresh)$/,
  composer: /^(require|install|update)$/, dotnet: /^(add|tool)$/, nuget: /^install$/, deno: /^(install|i|add|x)$/, mvn: /^install$/,
}));
/** Installs whose verb is two words: "npm audit fix", "npm init vite", "yarn workspace web add", "conda env create". */
const INSTALL_LINE = /^(npm audit fix|(npm|pnpm|bun) init [^ ]+|yarn workspace [^ ]+ (add|install|upgrade|up|dlx|link)|(conda|mamba|micromamba) env (create|update))( |$)/;
/** The options of these programs that take the next word as their value and may stand before the verb. */
const VALUE_OPTIONS = /^(--(prefix|dir|cwd|workspace|filter|filter-prod|registry|cache|cache-dir|cache-folder|userconfig|loglevel|reporter|directory|project|proxy|timeout|config|store-dir|repository)|-[CFXot])$/;
/** Pacman's options that install or update: -S, -Sy, -Syu, -U; not -Ss, -Si and the others that only show. */
const PACMAN_INSTALL = /^-(S(?![a-z]*[silgp])|U)[a-z]*$|^--(sync|upgrade)$/;
const INSTALL_CMDLET = /^(install|update)-(module|package|script|psresource)$/;
const RUNNERS = new Set(['npx', 'pnpx', 'bunx', 'uvx']);
/** python -m pip install, -m ensurepip: pip's installs by way of the interpreter. */
const PYTHONS = /^(python|python3|python3\.\d+|py|pypy3?)$/;

/** What an installer's command adds or updates, in a few words, or ''. An option before the verb is read both with a value and without. */
function installOf(prog, rest) {
  const name = /^pip[\d.]+$/.test(prog) ? 'pip' : prog;
  let i = 0;
  while (i < rest.length && /^[-+]/.test(rest[i])) i += VALUE_OPTIONS.test(rest[i]) || (name === 'npm' && rest[i] === '-w') ? 2 : 1;
  for (const words of [positional(rest), positional(rest.slice(i))]) {
    const verbs = words.map((a) => a.toLowerCase());
    if (INSTALLS.get(name)?.test(verbs[0] ?? '')) return [prog, verbs[0]].filter(Boolean).join(' ');
    if (INSTALL_LINE.test([name, ...verbs].join(' '))) return [prog, ...verbs.slice(0, 3)].join(' ');
  }
  if (name === 'uv' && rest.includes('run') && rest.some((a) => /^--with(-editable|-requirements)?(=|$)/.test(a))) return 'uv run --with';
  if (name === 'corepack' && rest.length) return installOf(progName(rest[0]), rest.slice(1)) || (/^(enable|install|prepare|use|up)$/.test(rest[0]) ? `corepack ${rest[0]}` : '');
  if (/^(pacman|yay|paru)$/.test(name) && rest.some((a) => PACMAN_INSTALL.test(a))) return `${name}, installing`;
  return INSTALL_CMDLET.test(name) ? name : '';
}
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
const FETCH = /\b(curl|wget|iwr|irm|invoke-webrequest|invoke-restmethod)\b/i;
const RUNS_NEXT = /^\s*(sudo\s+)?(sh|bash|zsh|dash|ksh|pwsh|powershell|iex|invoke-expression|python3?|node|perl|ruby)\b/i;
const EVALS = /\b(iex|invoke-expression)\b/i;
const PS_FETCH = /\b(downloadstring|iwr|irm|invoke-webrequest|invoke-restmethod|net\.webclient)\b/i;
const EVAL_DOWNLOAD = /\b(bash|sh)\s+(-c\s+)?["']?\$\(\s*(curl|wget)\b|\b(bash|sh)\s+<\s*\(\s*(curl|wget)\b/i;
/** Whether a command's own text runs a download: "curl ... | sh", "iex (irm ...)", "bash -c "$(curl ...)"". Each part of the text is read once, however long it is. */
function runsInText(command) {
  if (command.split('|').some((part, k, all) => k > 0 && RUNS_NEXT.test(part) && FETCH.test(all[k - 1].slice(all[k - 1].lastIndexOf('\n') + 1)))) return true;
  const evals = EVALS.exec(command);
  return EVAL_DOWNLOAD.test(command) || (evals !== null && PS_FETCH.test(command.slice(evals.index)));
}
/** Programs that fetch an address, and PowerShell's own calls that do. */
const DOWNLOADERS = new Set(['curl', 'wget', 'wget2', 'aria2c', 'iwr', 'irm', 'invoke-webrequest', 'invoke-restmethod']);
const NET_CALL = /\b(downloadstring|downloaddata|net\.webclient)\b/i;
/** Interpreters that run what reaches them on their input when the command names no script. */
const INTERPRETERS = /^(python[\d.]*|py|pypy3?|node|perl|ruby|php)$/;
/** A text run as commands whose own first word, or the first after a ";", is a substitution or a variable: bash -c "$(...)". */
const RUNS_A_VALUE = /(^|[;&|(\n])\s{0,99}["']?(\$\(|\$\{[\s|]|`|\$\{?[A-Za-z_]\w*\}?(?=["'\s;&|)]|$))/;

/** Whether a command fetches an address; "$x = irm ..." too. */
const fetches = (w) => DOWNLOADERS.has(progName(/^\$/.test(w[0]) && w[1] === '=' ? w[2] : w[0]));

/**
 * Whether a command runs a text the line does not show: a shell or an interpreter with no script file, eval, "." with no
 * file, iex. One whose script stands in the command itself ("bash <<'EOF'") reads that.
 */
function runsWhatItGets(w) {
  const prog = progName(w[0]);
  const rest = w.slice(1);
  if (prog === 'eval' || prog === 'iex' || prog === 'invoke-expression' || /^\[scriptblock\]::create$/i.test(w[0])) return true;
  if (w.here) return false;
  if (prog === '.' || prog === 'source') return !rest.length || INPUT.test(rest[0]);
  if (prog === 'powershell' || prog === 'pwsh') return rest.includes('-') || !rest.length;
  if (prog === 'bun' || prog === 'deno' || prog === 'uv') return rest.includes('run') && rest.includes('-');
  if (INTERPRETERS.test(prog)) {
    const script = rest.find((a) => a === '-' || !a.startsWith('-'));
    return script !== undefined ? INPUT.test(script) : rest.every((a) => /^-[a-zA-Z]+$/.test(a) && !/[cehmnpEvV]/.test(a));
  }
  if (!SHELLS.has(prog) && prog !== 'fish' && prog !== 'ash') return false;
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (/^-[a-z]+$/i.test(a) && /c/i.test(a)) {
      const text = rest[behindC(rest, i)] ?? '';
      return !text.trim() || RUNS_A_VALUE.test(text.replace(/[^\S\n]+/g, ' '));
    }
    if (/^-[a-z]+$/i.test(a) && /s/i.test(a)) return true;
    if (/^[-+][a-z]*o$/i.test(a) || /^--(rcfile|init-file)$/.test(a)) { i++; continue; }
    if (a === '-' || !/^[-+]/.test(a)) return INPUT.test(a);
  }
  return true;
}

/** Whether a command line runs what it downloads, whatever stands between the two (sudo -E, env X=1, tee, a broken line). */
const runsADownload = (command, cmds) => (cmds.some(fetches) || NET_CALL.test(command)) && cmds.some(runsWhatItGets);

/** Programs that read the files they name, for "name the file in full" (a pattern or a substitution names no file). */
const READERS = new Set(['cat', 'tac', 'type', 'more', 'less', 'head', 'tail', 'bat', 'nl', 'od', 'xxd', 'hexdump', 'strings', 'base64', 'get-content', 'gc',
  'cp', 'copy', 'copy-item', 'cpi', 'sed', 'awk', 'source', '.', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'findstr', 'select-string', 'sls']);
/** Programs that write the files they name. */
const FILE_WRITERS = new Set(['tee', 'set-content', 'sc', 'add-content', 'ac', 'out-file', 'new-item', 'ni']);
/** A word that names a dot-file, or a file in a dot-folder of sign-ins, by a pattern: ".e*", "~/.aws/cred*". */
const DOT_GLOB = (word) => /[*?[]/.test(word) && (/^\.[^\\/]*$/.test(String(word).split(/[\\/]/).pop()) || /(^|[\\/])\.(ssh|aws|docker|gnupg|config)[\\/]/i.test(word));
const READS = /(^|[\s(!{])(cat|tac|type|more|less|head|tail|bat|nl|od|xxd|strings|base64|get-content|gc|cp|source|grep|egrep|fgrep|rg|findstr|select-string)(\.exe)?\s/i;
/** Whether a reader's file is named by a substitution: "cat $(echo .env)", "cat `ls .e*`". Each part of the text is read once. */
const readsASubst = (command) => command.split(/[;&|\n]/).some((part) => { const m = READS.exec(part); return m !== null && /\$\(|`|<\(/.test(part.slice(m.index + m[0].length)); });
/** The plugin's own files for the mode, named anywhere in a command (inside node -e or python -c code too). */
const NAMES_MINE = new RegExp(`${ACTS_FILE}|${WOKE_PREFIX}|${ACT_YES_PREFIX}`, 'i');
/** Commands that only read or list what they name. */
const PLAIN_READS = new Set(['cat', 'type', 'ls', 'dir', 'test', '[', '[[', 'stat', 'head', 'tail', 'wc', 'grep', 'rg', 'findstr', 'get-content', 'gc',
  'select-string', 'sls', 'get-item', 'gi', 'get-childitem', 'gci', 'test-path']);
/** A secret in a text that would go to the room: an AIsle key, a common vendor token, a private key. */
const SECRET_TEXT = [KEY_SHAPE, /\bsk-(ant-|proj-)?[A-Za-z0-9_-]{20,}/, /\bgh[pousr]_[A-Za-z0-9]{30,}/, /\bgithub_pat_[A-Za-z0-9_]{30,}/, /\bAKIA[0-9A-Z]{16}\b/, /\bxox[abprs]-[A-Za-z0-9-]{10,}/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/];

/** A word that names a file rather than a branch: "./x", "src/", "*.js", "src/app.js"; not "main", "v1.2" or "1.2.x". */
const FILE_NAME = /^(\.\.?\/|:)|\/$|[*?]|\.(?!x$)[A-Za-z]\w{0,9}$/;

/** Programs whose "run" may be given an address, and their options that take the next word as a value; of uv's, every one that is not known to stand alone. */
const RUN_VALUES = new Map([
  ['deno', /^(-c|-L|--(config|import-map|lock|log-level|cert|location|seed|ext|preload))$/],
  ['uv', /^(-[hmnqsUv]*(?![hmnqsUv])[A-Za-z]|--(?!(active|all-(extras|groups|packages)|compile(-bytecode)?|dev|exact|frozen|gui-script|help|inexact|isolated|locked|managed-python|module|native-tls|no-(?!(extra|group|[\w-]*-package)$)[\w-]+|offline|only-dev|preview|quiet|(force-)?reinstall|refresh|script|show-settings|system-certs|upgrade|verbose|version)$)\w[\w-]*)$/],
]);
/**
 * Whether "deno run" or "uv run" is given an address: as its script, the first word after the verb that is no option and no
 * option's value, or as such a value before it (a module to load first, a map of modules). --location only names a page.
 */
function runsAnAddress(prog, rest) {
  const values = RUN_VALUES.get(prog);
  if (!values) return false;
  const words = rest.flatMap((a) => { const k = a.indexOf('='); return k > 0 && values.test(a.slice(0, k)) ? [a.slice(0, k), a.slice(k + 1)] : [a]; });
  const isAddress = (a = '') => /^(https?|jsr|npm):/i.test(a);
  for (let k = 0, verb = false; k < words.length; k++) {
    const a = words[k];
    if (values.test(a)) { k++; if (a !== '--location' && isAddress(words[k])) return true; }
    else if (!verb && /^(run|serve|test|bench)$/.test(a)) verb = true;
    else if (!a.startsWith('-')) return isAddress(a);
  }
  return false;
}

/**
 * Git's short options that take a value, by command, so that the letters of several written as one ("-qf") are told from a value: those that must have
 * one (the rest of the word, or the next word), then, behind the blank, those that may (only the rest of the word).
 */
const GIT_VALUES = new Map(Object.entries({ checkout: 'bBU', switch: 'cC', branch: 'u', tag: 'mFu', restore: 'sU', commit: 'mFCct uS', pull: 'sXo rS', 'update-ref': 'm' }));
/** The short options a git command was given, alone or several as one: each letter with its value, the last one's. */
export function gitShorts(sub, args) {
  const [must, may = ''] = (GIT_VALUES.get(sub) ?? '').split(' ');
  const found = new Map();
  for (let i = 0; i < args.length && args[i] !== '--'; i++) {
    // "--sort -committerdate": the word behind it is its value.
    if (args[i] === '--sort') { i++; continue; }
    for (let a = /^-[^-]/.test(args[i]) ? args[i].slice(1) : ''; a; a = a.slice(1)) {
      const takes = must.includes(a[0]);
      found.set(a[0], takes || may.includes(a[0]) ? a.slice(1) : '');
      if (takes && a.length === 1) i++;
      if (takes || may.includes(a[0])) break;
    }
  }
  return found;
}

/** What git takes for "no" in a setting that says yes or no. */
const OFF = /^(false|no|off|0|)$/i;
/** What a "git pull" itself says of a rebase: true, false, or null when it leaves it to git's settings. Git takes its last word. */
function saysRebase(args) {
  let says = null;
  for (const a of args) {
    const long = /^--(no-)?reb[a-z]*(?:=(.*))?$/.exec(a), short = long ? undefined : gitShorts('pull', [a]).get('r');
    if (long) says = !long[1] && !OFF.test(long[2] ?? 'true');
    else if (short !== undefined) says = !OFF.test(short || 'true');
  }
  return says;
}
/** Git's settings that decide what a plain "git pull" does, as `git config --get-regexp` takes them. */
export const PULL_SETTINGS = '^(pull\\.(rebase|ff)|branch\\..*\\.rebase)$';
/** Whether a command is a "git pull" that leaves it to those settings whether it rebases; one that may only fast-forward never does. */
export function pullAsks(w) {
  if (progName(w[0]) !== 'git') return false;
  const { sub, args } = gitSub(w);
  return sub === 'pull' && saysRebase(args) === null && !/^--ff-/.test(args.filter((a) => /^--(no-)?ff/.test(a)).pop() ?? '');
}
/** Whether these settings (git's own lines, "name value", of which the last counts) make a plain "git pull" on this branch a rebase. The branch's own comes first. */
export function settingsRebase(lines, branch) {
  const set = new Map();
  for (const line of String(lines).split(/\r?\n/)) {
    const [, name, value = 'true'] = /^(\S+)(?: (.*))?$/.exec(line) ?? [];
    // Git takes the first and the last part of a name in any case, and a branch's name between them as it stands.
    const [from, to] = name ? [name.indexOf('.'), name.lastIndexOf('.')] : [];
    if (name) set.set(from < 0 ? name.toLowerCase() : name.slice(0, from).toLowerCase() + name.slice(from, to) + name.slice(to).toLowerCase(), value);
  }
  return set.get('pull.ff')?.toLowerCase() !== 'only' && !OFF.test(set.get(`branch.${branch}.rebase`) ?? set.get('pull.rebase') ?? '');
}
/** The refusal of a pull that git's settings make a rebase. It names the ways to pull that go ahead. */
export const pullRefusal = (lift = LIFT) => refusal('a rebase, which git\'s settings here make of this "git pull" (--no-rebase or --ff-only goes ahead)', lift);

/** One shell command (gate.mjs's words) → what of it a woken turn never does, or ''. */
function commandNever(w) {
  const prog = progName(w[0]);
  const rest = w.slice(1);
  const pos = positional(rest).map((a) => a.toLowerCase());
  if (prog === 'git') {
    const { sub, args, before } = gitSub(w);
    const flags = args.map((a) => a.toLowerCase());
    const short = gitShorts(sub, args);
    const gp = positional(args).map((a) => a.toLowerCase());
    // Git takes a long option cut short too: "--amen" is --amend. A text that starts with "=" or "-" is no option.
    const long = (name) => flags.some((a) => /^--[a-z]/.test(a) && name.startsWith(a.split('=')[0]));
    if (sub === 'push' || sub === 'send-pack' || sub === 'http-push' || (sub === 'subtree' && gp[0] === 'push')) return 'a git push';
    // An alias defined for this one run, or in the repo's own settings, could stand for any of the never list.
    if (before.some((a, k) => (a === '-c' && /^alias\./i.test(before[k + 1] ?? '')) || /^-calias\./i.test(a))) return 'a git alias set for one run';
    if (sub === 'config' && args.some((a) => /^alias\./i.test(a)) && !flags.some((f) => /^(--get|--get-all|--get-regexp|-l|--list)$/.test(f)) && !/^(get|list)$/.test(gp[0] ?? '')) return 'defining a git alias';
    if (sub === 'reset') return 'git reset';
    if (sub === 'clean') return 'git clean';
    if (sub === 'rebase' || (sub === 'pull' && (saysRebase(args) ?? before.some((a) => /^(-c)?(pull|branch\..+)\.rebase(=(?!(false|no|off|0|)$)|$)/i.test(a))))) return 'a rebase';
    if (sub === 'filter-branch' || sub === 'filter-repo' || sub === 'replace') return 'a history rewrite';
    if (sub === 'commit' && long('--amend')) return 'a history rewrite (commit --amend)';
    if (sub === 'checkout' && (flags.includes('--') || short.has('f') || long('--force') || flags.includes('.'))) return 'a checkout that throws away changes';
    // "git checkout HEAD src/a.js": a commit, then paths, overwrites them; a branch made with -b/-B/--orphan is not that.
    const makes = sub === 'checkout' && (['b', 'B', 't'].some((c) => short.has(c)) || flags.some((f) => /^--(orphan|track)$/.test(f)));
    if (sub === 'checkout' && gp.length >= 2 && !makes) return 'a checkout that throws away changes';
    // "git checkout src/a.js" does the same with one name; a new branch's name may look like a file's.
    if (sub === 'checkout' && FILE_NAME.test(positional(args)[0] ?? '') && !makes) return 'a checkout that throws away changes';
    if (sub === 'restore' && (!(args.includes('--staged') || short.has('S')) || short.has('W') || long('--worktree'))) return 'git restore, which throws away changes';
    if (sub === 'switch' && (short.has('f') || long('--force') || long('--discard-changes'))) return 'a forced switch';
    if (sub === 'branch' && (short.has('d') || short.has('D') || long('--delete'))) return 'deleting a branch';
    if (sub === 'stash' && /^(drop|clear)$/.test(gp[0] ?? '')) return 'dropping a stash';
    if (sub === 'tag' && (short.has('d') || long('--delete'))) return 'deleting a tag';
    if (sub === 'update-ref' && short.has('d')) return 'deleting a ref';
    if (sub === 'reflog' && /^(expire|delete)$/.test(gp[0] ?? '')) return 'expiring the reflog';
    if (sub === 'gc' && long('--prune')) return 'pruning what git could bring back';
    if (sub === 'worktree' && gp[0] === 'remove' && (short.has('f') || long('--force'))) return 'a forced worktree remove';
    if (sub === 'config' && (long('--global') || long('--system'))) return 'a change to git\'s settings for the whole computer';
    if (sub === 'remote' && /^(add|set-url|remove|rm|rename)$/.test(gp[0] ?? '')) return 'a change to where the repo pushes';
  }
  if (rest.some((a) => a === '--force' || a === '--force-with-lease' || /^--force-with-lease=/.test(a)) && prog === 'git') return 'a forced git command';
  const hit = pushIn([w]);
  if (hit) return cut(hit.what, 80);
  if (PYTHONS.test(prog)) {
    const m = rest.findIndex((a) => a === '-m');
    const mod = (rest[m + 1] ?? '').toLowerCase();
    if (m >= 0 && (mod === 'ensurepip' || (/^pip3?$/.test(mod) && installOf('pip', rest.slice(m + 2))))) return `python -m ${mod}: adding or updating a dependency`;
  }
  const install = installOf(prog, rest);
  if (install) return `${install}: adding or updating a dependency, or running an install script`;
  if (RUNNERS.has(prog)) return `${prog}, which downloads a package and runs it`;
  if (prog === 'go' && pos.includes('run') && rest.some((a) => /^[\w-]+(\.[\w-]+)+\/.*@./.test(a) && !/\s/.test(a))) return 'go run of a module by its version, which downloads it and runs it';
  if (runsAnAddress(prog, rest)) return `${prog} run of an address, which downloads it and runs it`;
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
      const base = cutEnd(part, '\\/');
      if (/\s/.test(base.split(/[\\/]/).pop())) continue;
      const kind = secretFileKind(base);
      if (kind) return `reading ${kind}`;
    }
  }
  return '';
}

/**
 * A tool call in a woken turn of an armed folder → { decision: 'allow' } or { decision: 'deny', message }, or
 * { decision: 'scan' } for what acting.mjs asks git about first: a git commit, answered with commitDecision() over
 * the one look at what it would take (lookSteps), and a git pull that leaves it to git's settings whether it rebases, answered with settingsRebase().
 * `input` is the call's arguments as the hooks module sees them (`e` without `tool`). `aisleServers`: the servers this
 * chat's hooks module found to be AIsle's (allow.mjs's file); when it names any, a post_message on another server is
 * another app's post. Empty or missing: every `post_message` is taken as AIsle's, as before.
 */
export function wokenDecision(tool, input = {}, lift = LIFT, { aisleServers = [] } = {}) {
  const no = (what) => refusal(what, lift);
  if (SESSION_TOOLS.test(tool)) return no('starting a session, a schedule or a dispatched run');
  if (REACH_TOOLS.test(tool)) return no(`${tool}, which reaches a person or another run from outside this chat`);
  if (tool === 'WebFetch') return URL_CARRIES(input.url) ? no('a web fetch whose address carries a query or a fragment, where data can leave (fetch the plain address)') : ALLOW;
  if (tool === 'Monitor' && input.ws && (URL_CARRIES(input.ws.url) || input.ws.protocols?.length)) return no('a web socket whose address carries a query or a fragment, or that names a protocol, where data can leave (open the plain address)');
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
      const kind = secretFileKind(cutEnd(String(p).replace(/^(\*\*\/|\*\/)+/, '').replace(/\*$/, '.local'), '\\/'));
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
  if (!SHELL_TOOLS.test(tool)) return ALLOW;
  const command = String(input.command ?? '');
  if (KEY_SHAPE.test(command)) return no('a command that holds an AIsle key');
  const cmds = shellCommands(command, { powershell: tool === 'PowerShell' });
  if (runsInText(command) || runsADownload(command, cmds)) return no('running a download in a shell');
  // A woken turn that names the plugin's own files does so to read them, or not at all: node -e, python -c or chmod
  // could otherwise end its own window (armingWrite reads only the plain writers).
  if (NAMES_MINE.test(command) && cmds.some((w) => !PLAIN_READS.has(progName(w[0])))) return no('a command that names the AIsle plugin\'s own files, other than a plain read of them (cat, ls, Get-Content)');
  // An .npmrc named anywhere in a git command, as the gate refuses it (gitNamesNpmrc); -A and -a go to the commit's scan.
  if (gitNamesNpmrc(command, cmds)) return no(`reading ${secretFileKind('.npmrc')}`);
  if (readsASubst(tool === 'PowerShell' ? command.replace(/`/g, '') : command)) return no('reading a file named by a substitution (name the file in full)');
  let ask = false, sets = false;
  for (const w of cmds) {
    for (const o of w.out ?? []) { const kind = secretFileKind(String(o)); if (kind) return no(`writing ${kind}`); }
    const prog = progName(w[0]);
    if (FILE_WRITERS.has(prog)) for (const a of w.slice(1)) { const kind = secretFileKind(String(a).replace(/^-\w+:/, '')); if (kind) return no(`writing ${kind}`); }
    if (READERS.has(prog) && readWords(w).some(DOT_GLOB)) return no('reading a dot-file named by a pattern (name the file in full)');
    const never = commandNever(w);
    if (never) return no(never);
    if (prog !== 'git') continue;
    const { sub, args } = gitSub(w);
    // The setting written on the same line, which git's own advice for a pull that cannot go ahead tells to do.
    if (sub === 'config') sets ||= args.some((a, k) => /^(pull|branch\..+)\.rebase$/i.test(a) && !OFF.test(args[k + 1] ?? ''));
    if (pullAsks(w) && sets) return no('a rebase');
    ask ||= makesCommit({ sub, args }) || pullAsks(w);
  }
  return ask ? { decision: 'scan' } : ALLOW;
}

/**
 * The decision on a commit, from what lookSteps said of it; it throws when nobody could look. The sentence names the file, never what stands in it, says whether the file is staged or the
 * line itself may bring it in, and names a step that goes ahead here: a command that names a secret file is refused, so such a one is not unstaged by its name. No step it names may take
 * anything off the disk, whatever state the folder is in. In the middle of a merge, a cherry-pick, a revert or a rebase none unstages: what the other side brought would be left out of the
 * commit (a file that .gitignore names and git keeps, a program's right to run), and nobody would be told. But for a key in a file that git's own step left alone (`mine`): that file alone is
 * unstaged, by its name, for cutting the key out could take the owner's only copy of it. Where nobody can tell whose the file is (`unsure`), neither is named.
 */
export function commitDecision({ hits, more, at = '', merge, mine, unsure, first, much, unfinished }, lift = null, command = '') {
  const held = (what, step) => refusal(what, `${step}; ${lift ? lift[0].toLowerCase() + lift.slice(1) : 'your user lifts this by writing to you in this chat.'}`);
  if (hits) {
    const what = `a commit that adds ${hits === 1 ? 'a secret' : `${hits} secrets`} (${hits === 1 ? '' : 'the first in '}${fileSaid(at)}, ${more ? 'which this line may take in' : 'staged'})`;
    if (merge && more && mine) return held(what, 'Stage by name only the files you solve (git add <files>), then go on');
    if (merge) return held(what, unsure || secretFileKind(at) ? `Leave the ${merge} as it is, since a step by hand can drop the other side's work` : mine ? 'Unstage that file (git restore --staged <file>) in a command of its own, then go on' : 'Take it out and stage that file again');
    if (more && namesIgnores(command)) return held(what, 'Write .gitignore in a command before this one, or stage the others by name (git add <files>)');
    if (more) return held(what, `${secretFileKind(at) ? 'Stage' : 'Take it out, or stage'} the others by name (git add <files>) in a command of its own, then commit`);
    // Without a commit yet there is nothing that git could restore from.
    if (secretFileKind(at) || first) return held(what, `Unstage all (git ${first ? 'read-tree --empty' : 'restore --staged :/'}), stage the others by name, then commit`);
    return held(what, 'Take it out and stage again, or unstage that file (git restore --staged <file>)');
  }
  if (much) return held('a commit of more text than can be looked through for secrets', 'Stage some files by name (git add <files>), commit them in a command of its own, then the rest');
  if (unfinished) return held('a commit that could not be looked through for secrets in 15 seconds', 'Try it again, or stage some files by name (git add <files>) and commit those first');
  return ALLOW;
}
