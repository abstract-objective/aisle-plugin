// AIsle's gate, its rules (D113, job cl4a). The design is research/R30-core-loop/part1b-gate-overseer-evidence.md §1,
// as research/R30-core-loop/revise.md changed it; the plan is research/R30-core-loop/cl4a/00-plan.md; the rules file a
// person edits is aisle/GATE.md, whose line numbers every refusal names.
//
// Every rule is a pure function: plain inputs in, { decision: 'allow' | 'deny', message } out. Its inputs are
//   event  the hook's JSON fields it needs (hook_event_name, tool_name, tool_input, cwd, agent_id, stop_hook_active);
//   job    the worktree's .aisle-job, read by readJob() (or its text, read here), or null;
//   state  the counts and facts the caller gathered (tokens, workers running, the plan before an edit, ...);
//   gate   aisle/GATE.md read by parseGate(), or null for the defaults (the same numbers as AO's file, pinned by a test).
// No rule reads a file, the clock or the environment: the hook (job cl4) and the foreman (job cl6) read them and pass
// what they found. When the job is missing or names no job, every rule allows before it reads anything else: the gate
// does nothing in a chat with no .aisle-job (D113).
//
// Wired by job cl4: hooks.json runs this file's runner (section 12) on SessionStart, SubagentStart, SubagentStop,
// PreToolUse and Stop, and only in a folder that holds an .aisle-job; nothing imports the file for its rules. It serves
// gate() and startContext(). editLine() and resumeNote() wait: their carrier, additionalContext on PreToolUse and
// PostToolUse, is not among the facts job cl1 measured (research/R30-core-loop/hooks-measured.md). Job cl6's foreman
// calls foremanStart() and foremanTick(). "Don't ask me" (D118, job a12) keeps copies of its shell reader and secret
// checks in acting-shell.mjs, pinned here by test/acting-shell.test.mjs: the hooks module may not load this file.
//
// Above section 12 it imports nothing. The plugin ships alone, from its own repository, so it cannot reach engine/, and
// node:path's resolve reads the process's folder. What it needs from engine/aisle/chain.mjs (the job file) and
// engine/aisle/oversee.mjs (what "under owns" means, a path in .git, the plan's own files) is copied below, and
// test/gate.test.mjs pins every copy to its source.

// ---- 1. Copies, each pinned to its source by test/gate.test.mjs --------------------------------------------------------

/** The file a worker's worktree holds while it works on one job (chain.mjs JOB_FILE). */
export const JOB_FILE = '.aisle-job';
/** `chain: every` re-delivers the packet at every start (arm A); `chain: once` leaves it to the brief (arm B). */
export const CHAIN_MODES = Object.freeze(['every', 'once']);
/** The packet is always shorter than this (chain.mjs CHAIN_MOST). */
export const CHAIN_MOST = 1940;
/** The caps per job until aisle/GATE.md says otherwise (chain.mjs GATE_CAPS). */
export const GATE_CAPS = Object.freeze({ turns: 150, minutes: 60 });
/** A worker's own files at the repo root, never merged (oversee.mjs WORKER_FILES). */
export const WORKER_FILES = Object.freeze(['RESUME.md', '.aisle-job', '.aisle-job.log', '.aisle-job.usage']);

/** The rules file, as every refusal names it. */
export const GATE_FILE = 'aisle/GATE.md';
/** A refusal is at most this long (part 1b §1c). */
export const MESSAGE_MOST = 300;

const dirOf = (p) => (String(p).includes('/') ? String(p).slice(0, String(p).lastIndexOf('/')) : '');
/** The plan's own files, which no worker writes whatever its owns say (oversee.mjs planFiles). */
export function planFiles(planPath = 'aisle/PLAN.md') {
  const d = dirOf(planPath);
  const at = (x) => [d, x].filter(Boolean).join('/');
  return { files: [planPath, at('GATE.md')], folders: [at('frames')] };
}
/** The plan's archive beside it (D192, job pl9): aisle/PLAN.md → aisle/PLAN-DONE.md (tools/plan-load.mjs doneFileOf). */
export const doneFileOf = (file) => String(file).replace(/(\.md)?$/i, '-DONE.md');
/**
 * The files the gate keeps from a worker (job pl9c): planFiles's, with the plan's archive right after the plan, since the
 * done jobs moved there are the plan's still. The copy above stays oversee.mjs's, which names no archive yet (job pl9b).
 */
export function gatePlanFiles(planPath = 'aisle/PLAN.md') {
  const { files, folders } = planFiles(planPath);
  return { files: [files[0], doneFileOf(planPath), ...files.slice(1)], folders };
}

const GLOB = /[*?[\]{}]/;
/** The "[…]" at `i` of a glob → { end, src }, or null when it is no class ("[post-id]"). A verbatim copy of plan.mjs's, pinned by gate.test.mjs. */
export function globClassAt(g, i) {
  const end = i + 1 + g.slice(i + 1, i + 101).indexOf(']');
  if (end <= i) return null;
  const src = `[${g.slice(i + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\')}]`;
  // The one thing no RegExp takes here is a range written backwards, looked for by hand.
  for (let k = src[1] === '^' ? 2 : 1, last = src.length - 1; k < last; k++) {
    if (src[k] === '\\') k++;
    const from = src[k];
    if (src[k + 1] === '-' && k + 2 < last) { k += 2; if (src[k] === '\\') k++; if (from > src[k]) return null; }
  }
  return { end, src };
}
/** A glob as owns writes it → a RegExp over a whole path (oversee.mjs globRegExp). */
export function globRegExp(glob) {
  let re = '', i = 0, brace = 0;
  const g = String(glob);
  while (i < g.length) {
    const c = g[i];
    if (c === '*') {
      if (g[i + 1] === '*') { i += 2; if (g[i] === '/') { re += '(?:.*/)?'; i++; } else re += '.*'; continue; }
      re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '[') { const cls = globClassAt(g, i); if (!cls) re += '\\['; else { re += `(?!/)${cls.src}`; i = cls.end; } }
    else if (c === '{') { re += '(?:'; brace++; }
    else if (c === '}' && brace) { re += ')'; brace--; }
    else if (c === ',' && brace) re += '|';
    else re += c.replace(/[.+^$|()\\]/g, '\\$&');
    i++;
  }
  return new RegExp(`^${re}${')'.repeat(brace)}$`);
}

/**
 * A folder name that is git's own (job bh6): ".git" in any case, as Windows reads it ("." and blanks at the end dropped,
 * a ":" stream taken off), or its 8.3 short name "GIT~1". A worktree's ".git" is a file; the same name covers it.
 * Since job bh9 its source is oversee.mjs gitName, which the overseer's scope check reads.
 */
export const gitName = (seg) => { const n = seg.split(':')[0].replace(/[. ]+$/, '').toLowerCase(); return n === '.git' || /^git~\d+$/.test(n); };
/** Whether a path has a ".git" folder or file in it, at any depth, with "/" or "\" (oversee.mjs inGitDir). */
export const inGitDir = (path) => String(path).split(/[\\/]/).some(gitName);

/** Whether `path` is under one owns item: the file, inside the folder it names, or matched by its glob (oversee.mjs inOwns). */
export function inOwns(path, ownsPaths = []) {
  const p = String(path);
  const parts = p.split('/');
  return ownsPaths.some((item) => {
    const o = String(item).replace(/\/$/, '');
    // The item as a name comes first: a file or folder may hold a glob's signs in its own ("app/blog/[slug]/page.tsx").
    if (p === o || p.startsWith(`${o}/`)) return true;
    if (!GLOB.test(o)) return false;
    const re = globRegExp(o);
    for (let k = parts.length; k >= 1; k--) if (re.test(parts.slice(0, k).join('/'))) return true;
    return false;
  });
}

/** A secret by its file name (oversee.mjs secretPathKind), plus where Claude Code keeps the AIsle key and its sign-in. */
export function secretFileKind(p) {
  const base = String(p).split(/[\\/]/).pop();
  if (/^\.env$/i.test(base) || (/^\.env\..+/i.test(base) && !/\.(example|sample|template|dist)$/i.test(base))) return 'a .env file';
  if (/\.(pem|p12|pfx|key)$/i.test(base)) return 'a private key file';
  if (/^id_(rsa|dsa|ecdsa|ed25519)([._-]|$)/i.test(base) && !/\.pub$/i.test(base)) return 'an SSH private key';
  // The repo's .gitignore: the AIsle key "is in ~/.claude.json"; Claude Code keeps its own sign-in in .credentials.json.
  if (/^\.claude\.json$/i.test(base)) return 'Claude Code\'s settings, which hold the AIsle key';
  if (/^\.credentials\.json$/i.test(base)) return 'Claude Code\'s sign-in';
  // Where git, npm, the AWS, GitHub, Docker and Google Cloud command lines keep a person's sign-in (the a12 reader).
  if (/^\.git-credentials$/i.test(base)) return 'git\'s saved sign-in';
  if (/^[._]netrc$/i.test(base)) return 'a .netrc file, which holds sign-ins';
  if (/^\.npmrc$/i.test(base)) return 'an .npmrc file, which may hold a registry token';
  if (/^\.pypirc$/i.test(base)) return 'a .pypirc file, which may hold a package index\'s sign-in';
  const path = String(p).replace(/\\/g, '/');
  if (/(^|\/)\.ssh\/[^/]+$/i.test(path) && !/^(config|known_hosts|authorized_keys)(\.|$)|\.pub$/i.test(base)) return 'a file of the SSH folder, where private keys are kept';
  if (/(^|\/)\.aws\/credentials$/i.test(path)) return 'the AWS sign-in';
  if (/(^|\/)gh\/hosts\.yml$/i.test(path)) return 'the GitHub command line\'s sign-in';
  if (/(^|\/)\.docker\/config\.json$/i.test(path)) return 'Docker\'s sign-in';
  if (/(^|\/)\.kube\/config$/i.test(path)) return 'the Kubernetes sign-in';
  if (/^application_default_credentials\.json$/i.test(base) || /(^|\/)gcloud\/(credentials\.db|access_tokens\.db|legacy_credentials)(\/|$)/i.test(path)) return 'the Google Cloud sign-in';
  // git names a file of a commit as "HEAD:.env": what stands after the last ":" is a name of its own.
  return path.includes(':') ? secretFileKind(path.slice(path.lastIndexOf(':') + 1)) : '';
}

/** The .aisle-job text → its fields (chain.mjs readJobFile), plus its owns and budget read, or null when it names no job. */
export function readJob(text) {
  const all = String(text ?? '').split(/\r?\n/);
  const fields = {};
  let i = 0;
  for (; i < all.length; i++) {
    const l = all[i];
    if (!l.trim()) { i++; break; }
    if (l.trim().startsWith('#')) continue;
    const m = /^([a-z][a-z -]*):\s?(.*)$/i.exec(l.trim());
    if (m) fields[m[1].toLowerCase()] = m[2].trim();
  }
  if (!fields.job) return null;
  const chain = CHAIN_MODES.includes(fields.chain) ? fields.chain : 'every';
  const packet = all.slice(i).filter((l) => l.trim()).join('\n');
  const owns = fields.owns || 'not set';
  const budget = fields.budget || '';
  return { id: fields.job, taken: fields.taken || '', chain, owns, budget, packet, scope: readOwnsLine(owns), limits: readBudget(budget) };
}

/**
 * An owns field's items, trimmed (job bh10, plan.mjs ownsItems): cut at each ";", and at each "," outside a "{…}", so
 * a brace glob ("{tools,test}/**") is one item, as globRegExp reads one glob. A verbatim copy, pinned by gate.test.mjs.
 */
export function ownsItems(text) {
  const s = String(text ?? ''), out = [];
  let from = 0, open = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '{') open++;
    else if (c === '}' && open) open--;
    else if (c === ';' || (c === ',' && !open)) { out.push(s.slice(from, i).trim()); from = i + 1; open = 0; }
  }
  out.push(s.slice(from).trim());
  return out;
}

/** The job file's owns line ("a, b", "see mission", "none", "not set") → { paths, mission, none, set }; cut by ownsItems. */
export function readOwnsLine(text) {
  const t = String(text ?? '').trim();
  if (!t || /^not set$/i.test(t)) return { paths: [], mission: false, none: false, set: false };
  const out = { paths: [], mission: false, none: false, set: true };
  for (const item of ownsItems(t).map((s) => s.replace(/^\.\//, '')).filter(Boolean)) {
    if (/^see\s+(?:the\s+)?mission$/i.test(item)) out.mission = true;
    else if (/^none$/i.test(item)) out.none = true;
    else out.paths.push(item);
  }
  return out;
}

/** The job file's budget line ("150t 60m") → { turns, minutes }, each only when written. */
export function readBudget(text) {
  const t = String(text ?? '');
  const turns = /(\d+)\s*t\b/i.exec(t), minutes = /(\d+)\s*m\b/i.exec(t);
  return { ...(turns ? { turns: Number(turns[1]) } : {}), ...(minutes ? { minutes: Number(minutes[1]) } : {}) };
}

// ---- 2. Text --------------------------------------------------------------------------------------------------------

/** Text as one line. */
export const flat = (text) => String(text ?? '').replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim();
/** Text cut to at most `n` characters, ending in "…" when cut. */
export function cut(text, n) {
  const s = flat(text);
  if (s.length <= n) return s;
  if (n < 2) return n === 1 ? '…' : '';
  let end = n - 1;
  const before = s.charCodeAt(end - 1);
  if (before >= 0xd800 && before <= 0xdbff) end--;
  return `${s.slice(0, end).trimEnd()}…`;
}
/** A whole number with commas: 2610000 → "2,610,000". */
export const commas = (n) => String(Math.round(Number(n))).replace(/\B(?=(\d{3})+(?!\d))/g, ',');

/**
 * A refusal in part 1b §1c's one shape, at most MESSAGE_MOST characters (the fact is cut first):
 * "AIsle gate, <rule>: <the fact> (<the limit>). Do instead: <one step>. Rule: aisle/GATE.md line <n>."
 */
export function denyMessage(rule, fact, limit, step, line) {
  const end = (s) => flat(s).replace(/[.\s]+$/, '');
  const head = `AIsle gate, ${rule}: `;
  const tail = ` (${cut(end(limit), 90)}). Do instead: ${end(cut(end(step), 110))}. Rule: ${GATE_FILE} line ${line}.`;
  return `${head}${end(cut(end(fact), Math.max(20, MESSAGE_MOST - head.length - tail.length)))}${tail}`;
}

// ---- 3. Paths -------------------------------------------------------------------------------------------------------

/**
 * A path → { lead, segs }: forward slashes, "." and ".." folded; lead is "c:/", "/", "//" or "" (relative). On a Windows
 * lead each name is cut as Windows cuts it: trailing dots and blanks dropped, and a ":" stream ("PLAN.md::$DATA") taken
 * off, so "aisle/PLAN.md." is aisle/PLAN.md (review R11).
 */
function splitPath(p) {
  let s = String(p ?? '').trim().replace(/\\/g, '/');
  const gitBash = /^\/([a-z])(?:\/|$)/i.exec(s);
  if (gitBash) s = `${gitBash[1]}:/${s.slice(3)}`;
  const lead = /^[a-z]:\//i.test(s) ? s.slice(0, 3).toLowerCase() : /^[a-z]:$/i.test(s) ? `${s.toLowerCase()}/` : s.startsWith('//') ? '//' : s.startsWith('/') ? '/' : '';
  const win = /^[a-z]:\/$/.test(lead) || lead === '//';
  const segs = [];
  for (let seg of s.slice(lead.length).split('/')) {
    if (/^[a-z]:$/i.test(seg)) continue;
    if (win && seg !== '.' && seg !== '..') seg = cutEnd(seg.split(':')[0], '. ');
    if (!seg || seg === '.') continue;
    if (seg === '..') { if (segs.length && segs.at(-1) !== '..') segs.pop(); else if (!lead) segs.push('..'); continue; }
    segs.push(seg);
  }
  return { lead, segs };
}

/**
 * Where a path falls against the project's root → { inside, rel, windows }: rel is the path inside the root with "/"
 * (case kept). A relative path is taken from `cwd`, else from the root. Throws when no root or cwd is absolute.
 */
export function placePath(path, { root = '', cwd = '' } = {}) {
  const base = splitPath(root || cwd);
  if (!base.lead) throw new Error('the gate was given no folder to place the path in');
  let p = splitPath(path);
  if (!p.lead) {
    const from = splitPath(cwd && splitPath(cwd).lead ? cwd : root);
    p = splitPath(`${from.lead}${[...from.segs, ...p.segs].join('/')}`);
  }
  const windows = /^[a-z]:\/$/.test(base.lead) || base.lead === '//';
  const same = (a, b) => (windows ? a.toLowerCase() === b.toLowerCase() : a === b);
  if (!same(p.lead, base.lead) || p.segs.length < base.segs.length) return { inside: false, rel: '', windows };
  for (let i = 0; i < base.segs.length; i++) if (!same(p.segs[i], base.segs[i])) return { inside: false, rel: '', windows };
  return { inside: true, rel: p.segs.slice(base.segs.length).join('/'), windows };
}

/**
 * inOwns, with Windows paths compared without case, and never a path in .git (job bh6): an owns glob that matches .git
 * (".gi?/**", "{.git,docs}/**", "**\/config", a folder holding a nested repo) gives no write there. inOwns stays the
 * overseer's verbatim copy (the pins test in test/gate.test.mjs), so the deny sits here, where every owns check passes,
 * as the overseer's sits in its scope check (oversee.mjs scopeResult, job bh9). Read as it is written first: in lower case
 * alone a class turns into another one, and a helper that owns "docs/[!A-Z]*.md" was refused its own docs/guide.md (job lt1).
 */
const owned = (rel, paths, windows) => !inGitDir(rel) && (inOwns(rel, paths) || (windows && inOwns(lowPath(rel), paths.map(lowPath))));
/** Lower case with one small letter for the Greek capital sigma, which has two, by the letter behind it (engine/aisle/sendable.mjs lower). */
const lowPath = (s) => s.toLowerCase().replace(/\u03c2/g, '\u03c3');
/** The path a file tool names. */
const toolPath = (event) => event?.tool_input?.file_path ?? event?.tool_input?.notebook_path ?? event?.tool_input?.path ?? '';
/** The project's root: the folder that holds .aisle-job, else the hook's cwd. */
const rootOf = (ctx) => ctx.state.root || ctx.event.cwd || '';

// ---- 4. Shell commands ----------------------------------------------------------------------------------------------

/** The tools that run a shell command. Monitor's runs as Bash's does. */
const SHELL_TOOLS = new Set(['Bash', 'PowerShell', 'Monitor']);
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const READ_TOOLS = new Set(['Read', 'Grep']);
// Words that run the command after them, and the options of theirs that take a value (review R3).
const WRAPPERS = new Set(['sudo', 'doas', 'env', 'command', 'builtin', 'exec', 'nohup', 'setsid', 'time', 'nice', 'ionice', 'timeout', 'stdbuf', 'xargs', 'busybox', 'winpty']);
const WRAPPER_ARGS = {
  nice: /^-n$/, timeout: /^-(s|k)$|^--(signal|kill-after)$/, sudo: /^-(u|g|C|D|h|p|r|t|U)$/, env: /^-(u|C)$|^--(unset|chdir)$/, doas: /^-(u|C)$/, ionice: /^-(c|n)$/,
  xargs: /^-(n|L|I|P|s|d|E|a)$|^--(max-args|max-lines|replace|max-procs|max-chars|delimiter|eof|arg-file)$/, stdbuf: /^-(i|o|e)$/,
};
// Shell words in front of a command: "if git push; then ...", "{ git push; }", "! git push".
const KEYWORDS = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', '{', '}', 'coproc']);
const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);
/** A file's name that stands for the input itself. */
const INPUT = /^(-|\/dev\/(stdin|fd\/\d+)|\/proc\/self\/fd\/\d+)$/;

/** Whether a comment starts at s[i]: a "#" where a word would start. What stands from it to the line's end is never run. */
const startsComment = (s, i, powershell) => s[i] === '#' && (i === 0 || (powershell ? ' \t\r\n;&|(){}' : ' \t\r\n;&|()').includes(s[i - 1]));
/** Where the comment at s[i] ends: at the line's end, or at `stop`. */
function commentEnd(s, i, stop) {
  while (i < stop && s[i] !== '\n' && s[i] !== '\r') i++;
  return i;
}

/** A text without the letters of `signs` that stand at its end. A pattern like "[. ]+$" starts anew at each of them, so a long row in the middle of a text takes it long. */
export function cutEnd(text, signs) {
  let k = text.length;
  while (k > 0 && signs.includes(text[k - 1])) k--;
  return k < text.length ? text.slice(0, k) : text;
}

/** A heredoc's word after "<<" or "<<-" at s[i] → { word, dash, quoted, end } (end: the index after the word), or null ("<<<"). */
function heredocWord(s, i) {
  if (s[i + 2] === '<') return null;
  let j = i + 2, quoted = false;
  const dash = s[j] === '-';
  if (dash) j++;
  while (s[j] === ' ' || s[j] === '\t') j++;
  let word = '';
  while (j < s.length && !/[\s;&|()<>]/.test(s[j])) {
    const c = s[j];
    if (c === "'" || c === '"') { const k = s.indexOf(c, j + 1); if (k < 0) break; word += s.slice(j + 1, k); j = k + 1; quoted = true; continue; }
    if (c === '\\') { word += s[j + 1] ?? ''; j += 2; quoted = true; continue; }
    word += c;
    j++;
  }
  return word ? { word, dash, quoted, end: j } : null;
}

/** A text's lines, read when first asked → (a heredoc's word, a tab before it for "<<-"; whether a ")" follows it) → where the last such line starts, or -1. */
function lastLines(s) {
  let alone = null, closed = null;
  const set = (map, line, i) => map.set(line, i).set(`\t${line.replace(/^\t+/, '')}`, i);
  return (word, byParen) => {
    if (!alone) {
      alone = new Map();
      closed = new Map();
      for (let i = 0; i < s.length;) {
        let j = s.indexOf('\n', i);
        if (j < 0) j = s.length;
        const line = s.slice(i, j).replace(/\r$/, ''), k = line.indexOf(')');
        set(alone, line, i);
        if (k >= 0) set(closed, line.slice(0, k), i);
        i = j + 1;
      }
    }
    return (byParen ? closed : alone).get(word) ?? -1;
  };
}

/**
 * Where a heredoc body starting at `from` ends: at the newline after the line equal to its word, or, straight inside a
 * "$( )" (`inSub`), at the word's last letter where a ")" follows it ("EOF)"). -1 when its word never comes: then the "<<"
 * was a shift ("$((1<<20))"), or the text has no end, and the lines under it are read.
 */
function heredocEnd(s, from, { word, dash }, lastOf, inSub) {
  const key = dash ? `\t${word}` : word;
  if (lastOf(key) < from && !(inSub && lastOf(key, true) >= from)) return -1;
  for (let i = from; i < s.length;) {
    let j = s.indexOf('\n', i);
    if (j < 0) j = s.length;
    if (dash) while (s[i] === '\t') i++;
    const line = s.slice(i, j).replace(/\r$/, '');
    if (line === word) return j;
    if (inSub && line.startsWith(`${word})`)) return i + word.length - 1;
    i = j + 1;
  }
  return -1;
}

/** Where the backtick at s[i] is closed: at the next one with no backslash before it, or -1. */
function tickEnd(s, i) {
  for (i++; i < s.length; i++) { if (s[i] === '`') return i; if (s[i] === '\\') i++; }
  return -1;
}

/** Whether PowerShell's escape stands before s[i]. */
function isEscaped(s, i) {
  let n = 0;
  while (s[i - 1 - n] === '`') n++;
  return n % 2 === 1;
}

/** Where each "(" of a text closes, by its parentheses alone: so PowerShell finds the end of a "$( )" in a quoted text. */
function parenEnds(s) {
  const ends = new Map(), open = [];
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '(') open.push(i);
    else if (s[i] === ')' && open.length) ends.set(open.pop(), i);
  }
  return ends;
}

/** A substitution that brings in a text from an address or a file. */
const BRINGS_TEXT = /\b(curl|wget|iwr|irm|cat|head|tail|base64)\b|</;

/** The operators of "[[ ]]" with a pattern behind them. */
const COMPARES = /^(=~|==?|!=)$/;
const NONE = Object.freeze([]);
const DIGITS = '0123456789';
/** The most here-texts one line may open; what stands under more of them is read as commands. */
const MOST_HERE = 100;
const AFTER_NOTE = /^<?#/;
/** What a shell fills in by running a command. */
const FILLED = /`|\$\(|\$\{[\s|]/;
/** What some letters mean behind the escape of a PowerShell text or in a "$'": the end of a line, a blank. */
const MEANT = new Map([['n', '\n'], ['r', '\n'], ['t', '\t']]);
/** Letters that are nothing else to a shell outside quotes, by their codes. */
const PLAIN = Array.from({ length: 128 }, (_, c) => /[\w./:,=+%^~-]/.test(String.fromCharCode(c)));
// Shell words that open a group of commands, that stand in front of one, and that close it.
const OPENS = new Set(['{', 'if', 'while', 'until', 'for', 'select', 'case']);
const BEFORE = new Set(['then', 'do', 'else', 'elif', '!', 'time', 'coproc']);
const CLOSES = new Set(['}', 'fi', 'done', 'esac']);
/** In "${x/a/b}" and its like, what stands behind the name is a pattern. */
const IN_PATTERN = /^\$\{[#!]?(?:\w+|[@*?$!#-])(?:\[[^\]]{0,99}\])?[/%#^,]/;
/** A value that may stand for one word. */
const ONE_WORD = /^[^\s'"`$\\]{1,300}$/;

const WRITERS_OF_TEXT = new Set(['echo', 'printf', 'print', 'yes', 'write-output', 'which', 'where', 'type', 'get-command', 'gcm']);
const NAMES_ITS_WORD = /^(which|where|type|get-command|gcm)$/;
/** What a command writes, when its words say it: an echo's text, a printf's, the name that "which" looks for; null for every other. */
function written(words, cmd, prog, powershell) {
  if (words[0] === 'command' && /^-[vV]$/.test(words[1] ?? '')) return words[2] ?? null;
  if (!WRITERS_OF_TEXT.has(prog) && !(powershell && prog === 'write')) return null;
  const rest = cmd.slice(1), lines = (text) => text.replace(/\\n/g, '\n').replace(/\\t/g, '\t');
  if (prog !== 'printf' && !NAMES_ITS_WORD.test(prog)) return lines(rest.filter((a) => !/^-([ner]+|inputobject)$/i.test(a)).join(' '));
  if (prog !== 'printf') return positional(rest.filter((_, k) => !/^-(erroraction|ea|commandtype|type|totalcount|module)$/i.test(rest[k - 1] ?? '') || prog === 'type')).at(-1) ?? null;
  if (rest[0] === '-v') return null;
  const [format = '', ...args] = rest[0] === '--' ? rest.slice(1) : rest, most = 4 * (rest.join(' ').length + 25);
  let text = '', k = 0, was, work = 5 * most;
  do {
    was = k;
    work -= format.length + 1;
    text += format.replace(/%(?:%|[-+ 0#]*(?:[1-9*][\d*]*)?(?:\.[\d*]+)?[a-zA-Z])/g, (x) => (x === '%%' ? '%' : args[k++] ?? ''));
  } while (k > was && k < args.length && text.length < most && work > 0);
  return lines(text);
}

/** Where the text for a shell stands behind its "-c" at rest[at]: other options may come between. */
export function behindC(rest, at) {
  for (at++; at < rest.length && /^[-+]/.test(rest[at]); at++) {
    if (rest[at] === '--' || rest[at] === '-') return at + 1;
    if (/^[-+][a-z]*o$/i.test(rest[at])) at++;
  }
  return at;
}
/** cmd's option with a command behind it, alone or behind others ("/s/c"), as Git Bash hands it on too. */
const CMD_TEXT = /^\/{1,2}(?:[a-z](?::[a-z]+)?\/)*[ckr]/i;
const PS_VALUES = ['executionpolicy', 'windowstyle', 'version', 'workingdirectory', 'configurationname', 'configurationfile', 'custompipename', 'settingsfile', 'outputformat', 'inputformat', 'psconsolefile', 'encodedcommand'];
/** An option of powershell or pwsh, which may be cut short: 'command', 'file', 'value' when it takes the next word, 'alone', or '' for no option. */
function psOption(word) {
  const name = /^(?:-|\/\/?)([a-z]+)$/i.exec(word)?.[1].toLowerCase();
  if (!name) return word.startsWith('-') && word !== '-' ? 'alone' : '';
  if ('command'.startsWith(name)) return 'command';
  if ('file'.startsWith(name)) return 'file';
  if (/^(ep|ec|of|if|wd)$/.test(name) || PS_VALUES.some((x) => x.startsWith(name))) return 'value';
  return word[0] === '-' || /^(no|sta$|mta$|login$|help$)/.test(name) ? 'alone' : '';
}

const RUNS_ITS_INPUT = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh', '.', 'source', 'iex', 'invoke-expression', 'cmd', 'wsl', 'powershell', 'pwsh']);
/** Programs that run a text they are given. */
const RUNS_A_TEXT = new Set([...RUNS_ITS_INPUT, 'eval']);
/** What a program takes for commands from its input: 'sh', 'ps' or 'cmd'; '' when its words name a script or a text, and for every other program. */
function takesInput(words, prog = progName(words[0])) {
  if (!RUNS_ITS_INPUT.has(prog)) return '';
  const rest = words.slice(1);
  if (prog === '.' || prog === 'source') return !rest.length || INPUT.test(rest[0]) || rest[0] === '<()' ? 'sh' : '';
  if (prog === 'iex' || prog === 'invoke-expression') return rest.every((a) => /^(-command|\$_|\$psitem|\$input)$/i.test(a)) ? 'ps' : '';
  if (prog === 'cmd') return rest.some((a) => CMD_TEXT.test(a)) ? '' : 'cmd';
  if (prog === 'wsl') { const at = wslCommand(rest); return at >= rest.length ? 'sh' : progName(rest[at]) === 'wsl' ? '' : takesInput(rest.slice(at)); }
  if (prog === 'powershell' || prog === 'pwsh') {
    for (let k = 0; k < rest.length; k++) {
      const option = psOption(rest[k]);
      if (option === 'command' || option === 'file') return rest[k + 1] === '-' ? 'ps' : '';
      if (option === 'value') k++;
      else if (rest[k] === '-' || !option) return rest[k] === '-' ? 'ps' : '';
    }
    return 'ps';
  }
  for (let k = 0; k < rest.length; k++) {
    if (/^-[a-z]*[cn]/i.test(rest[k])) return '';
    if (/^-[a-z]*s/i.test(rest[k])) return 'sh';
    if (/^[-+][a-z]*o$/i.test(rest[k]) || /^--(rcfile|init-file)$/.test(rest[k])) k++;
    else if (rest[k] === '-' || !/^[-+]/.test(rest[k])) return INPUT.test(rest[k]) || rest[k] === '<()' ? 'sh' : '';
  }
  return 'sh';
}

/** Where wsl's own options end and the command starts, after "--" or "-e" or plainly: "wsl git push". */
function wslCommand(rest) {
  for (let k = 0; k < rest.length; k++) {
    if (/^(-d|--distribution|-u|--user|--cd|--shell-type)$/.test(rest[k])) k++;
    else if (rest[k] === '--' || rest[k] === '-e' || rest[k] === '--exec') return k + 1;
    else if (!rest[k].startsWith('-')) return k;
  }
  return rest.length;
}

/** In PowerShell "$x = git status" runs a command, and so does "return git status": the words of that command, or the words as they are. */
function behindSet(words) {
  if (/^return$/i.test(words[0] ?? '')) return words.slice(1);
  if (!/^[$[]/.test(words[0] ?? '')) return words;
  for (let k = 0; k < words.length && k < 20; k++) {
    const set = /^(?:\[[^=$]*\])?(?:\$[^=]*?)?(?:[-+*/%]|\?\?)?=(?!=)([^]*)$/.exec(words[k]);
    if (set) return set[1] ? [set[1], ...words.slice(k + 1)] : words.slice(k + 1);
    if (!/^(?:,|(?:\[[^=$]*\])?(?:\$[^=]*)?)$/.test(words[k])) break;
  }
  return words;
}

/** Whether these first words of a command name no program yet. */
const unnamed = (words) => words.length < 50 && !unwrap(words).length;

/** Whether two lists hold the same commands. */
const sameCommands = (a, b) => a.length === b.length && a.every((x, k) => sameWords(x, b[k]) && sameWords(x.out, b[k].out) && sameWords(x.in, b[k].in) && x.here === b[k].here);
const sameWords = (a, b) => a.length === b.length && a.every((x, k) => x === b[k]);

/**
 * A command line → its simple commands, each as words: cut at ; & | ( ) newlines, $( and backticks (in PowerShell a
 * backtick escapes), quotes and comments taken off. A heredoc's body ("<<EOF ... EOF") and a PowerShell here-string
 * ("@' ... '@") are data, never commands (review R1), but for what the shell runs in them. What stands after a quote that
 * never closes is read as commands too. A "#" may start no comment, as in "[[ $a =~ ( #) ]]", so each comment's own text is
 * read as well, and then the whole text, both with `comments` false, where "#" is a letter. Their commands come last, the
 * whole text's only when they are not the same as before, and the first of them is marked `anew`. Bash and the older shells
 * (`posix`) do not take every quote alike: a text that holds such a one is read both ways. A redirect's file is no word of
 * the command: each command array carries it, not enumerable, as `out` (written by > or >>) or `in` (read by <), and `here`
 * when the command's input stands in the line: a heredoc, "<<<" and a text, or a file's name, with no text in it that the
 * shell brings in; "2>&1" is no file. A command inside "$( )" is a command of its own; the one around it is told in its
 * parts, and once more whole, with what the "$( )" gives in its place where the line says it ("$(which git) status"), else
 * "$()". The text that bash -c, sh -c, eval, Invoke-Expression, powershell (with or without -Command), cmd /c or wsl gets
 * is read too, from its words, a heredoc or a pipe ("echo ... | sh"), three deep at most.
 * A sieve, said so in part 1b: it reads the command a model writes plainly, not one built to hide.
 */
export function shellCommands(command, { powershell = false, comments = true, posix = false, dash = false, seen = null } = {}, depth = 0, part = null) {
  // PowerShell takes the curly quotes for quotes, so `s` says where one is; what is said of the text, and handed on, is cut out of it as it came (`raw`).
  const raw = String(command ?? ''), s = powershell ? raw.replace(/[\u201C-\u201E]/g, '"').replace(/[\u2018-\u201B]/g, "'") : raw;
  // `seen`, of the whole line: whether a comment was seen that a second look is worth (`note`), how much may still be read again behind a quote with no end
  // (`left`), and what stood in each backtick (`ticks`), so that the same text is read once.
  seen ??= { note: false, left: raw.length + 1000, ticks: null };
  const out = [], later = [], asides = [], held = [], lastOf = lastLines(s), esc = powershell ? '`' : '\\';
  const ends = powershell && s.includes('$(') ? parenEnds(s) : null;
  // A command while it is read. `words`: as they stand; `fulls`: with what each "$( )" in quotes gives in its place, once there is one. `own`: whether its input
  // stands in the line (`here`), the texts it gets by "<<<" or a heredoc (`texts`), and what the commands of a "<( )" write for it (`fed`). Of the word at hand
  // (`w`, `f`): `quoted`, whether it holds a quote (2: it starts with one), and `filled`, whether the shell fills in a part of it. `called`, `says`: in PowerShell,
  // whether it stands behind "&", and whether it is a text and no command. `told`: whether the whole of it is told beside its parts. `sets`: whether the word at hand is an
  // "x=...", once that was asked. `done`: no word comes to it any more.
  const fresh = () => ({ words: [], fulls: null, outs: NONE, ins: NONE, own: { here: false, texts: NONE, fed: null }, w: '', f: null, inWord: false, quoted: 0, filled: false, redir: null, called: false, says: false, told: false, input: null, sets: null, done: false });
  const copy = (x) => ({ ...x, words: x.words.slice(), fulls: x.fulls && x.fulls.slice(), outs: x.outs.length ? x.outs.slice() : NONE, ins: x.ins.length ? x.ins.slice() : NONE });
  // `cur`: the command, or its part since the last "$(". `join`: the whole of it, once it was cut, or once what a "$( )" gives is known. `sink`: where the finished
  // ones go. `held`: what is open, the innermost last (`top`); `behind`: where the text of a quote starts. `level`: the innermost group of commands: what its pipe
  // brings (`input`), the commands of this step of the pipe (`stage`), and what the group writes (`gives`).
  let cur = fresh(), join = null, sink = out, top = null, level = { kind: '', stage: [], from: null, input: null, gives: [], sub: false, up: null };
  // `verbatim`: 1 behind PowerShell's "--%", 2 in a quote there. `testing`: inside "[[ ]]". `doubt`: whether the older shells take a quote of this text otherwise.
  // `lost`: what stands behind a quote that never closes. `deep`: how many "$( )" in quotes are open. `forced`: those of PowerShell, whose end is known. `braces`: how many "${ command; }" are open.
  // `room`: how much may still be filled in, or looked at once more, so that a long line stays one pass. `walked`: what `textOf` has looked at, a finished command with what it
  // says: the first look is free. `ahead`: where a sign stands next, so that no part of the text is looked through twice for it.
  // `shifts`: the lines behind a "1<<2" in "(( ))", a shift and no here-text: no command's input.
  const walked = new Map(), ahead = new Map(), shifts = { here: false, texts: NONE, fed: null };
  let verbatim = 0, testing = false, doubt = false, pending = [], lost = -1, deep = 0, forced = [], braces = 0, room = 8 * s.length + 2000;
  const nextOf = (sign, i) => {
    let x = ahead.get(sign);
    if (!x || i < x.from || (x.at >= 0 && x.at < i)) ahead.set(sign, x = { from: i, at: s.indexOf(sign, i) });
    return x.at;
  };
  const hold = (entry) => { held.push(entry); top = entry; };
  const group = (kind) => ({ kind, group: true, stage: [], from: level.input, input: level.input, gives: [], sub: level.sub, up: level, naming: kind === 'case', behind: -1 });
  const open = (entry) => { level = entry; hold(entry); };
  const release = () => {
    const e = held.pop();
    top = held.length ? held[held.length - 1] : null;
    if (e === level) { if (e.stage.length) e.gives.push(e.stage); level = e.up; }
    return e;
  };
  const leave = () => { const e = release(); level.stage.push(e.gives); };
  const letters = (x, text, full = text) => {
    if (x.f !== null || full !== text) x.f = (x.f ?? x.w) + full;
    x.w += text;
    x.inWord = true;
  };
  const put = (text) => { letters(cur, text); if (join) letters(join, text); };
  const wordOf = (x) => {
    if (x.inWord) {
      const { w, f, redir } = x;
      if (redir === null) {
        if (f !== null) x.fulls ??= x.words.slice();
        x.words.push(w);
        if (x.fulls) x.fulls.push(f ?? w);
        if (x === cur) {
          if (powershell) { if (w === '--%' && !x.quoted) verbatim = 1; } else if (testing) testing = w !== ']]'; else if (w === '[[') testing = x.words.length < 50 && unwrap(x.words).length === 1;
        }
      } else if (redir === 'out') { if (x.outs === NONE) x.outs = []; x.outs.push(w); } else if (redir === 'in' || redir === 'aside') {
        if (x.ins === NONE) x.ins = [];
        x.ins.push(w);
        if (redir === 'in' && !INPUT.test(w) && w !== '<()') x.own.here = true;
      } else if (redir === 'text') { if (!x.filled) x.own.here = true; gets(x.own, { text: f ?? w, fills: false, late: false }); }
      x.redir = null;
    }
    x.w = '';
    x.f = null;
    x.inWord = x.filled = false;
    x.quoted = 0;
    x.sets = null;
  };
  const gets = (own, text) => { if (own.texts === NONE) own.texts = []; own.texts.push(text); };
  const endWord = () => { if (cur.inWord) wordOf(cur); if (join !== null && join.inWord) wordOf(join); };
  /** The end of a command, or with `cutting` of a part of it, which a "$(" ends. */
  const endCmd = (cutting = false) => {
    if (cutting) { if (cur.inWord) wordOf(cur); } else endWord();
    const texts = cur.own.texts.length;
    if (cur.words.length || cur.outs.length || cur.ins.length || texts) sink.push(cur);
    else if (join === null) { if (cur.redir !== null || cur.called) cur = fresh(); return; }
    if (!cutting) {
      const all = join ?? cur;
      if (join !== null && join.told) sink.push(join);
      if (all.words.length || all.own.texts.length || all.own.fed) {
        if (!powershell) groups(all.words);
        all.input = level.input;
        all.done = true;
        level.stage.push(all);
      }
      join = null;
    }
    cur = fresh();
  };
  /** Opens or closes the groups that a command's first words name: "{", "if", "for", "done". */
  const groups = (words) => {
    for (let k = 0; k < words.length; k++) {
      const word = words[k];
      if (OPENS.has(word)) { open(group(word)); if (word === 'for' || word === 'case') return; } else if (word === 'function' || (word === 'coproc' && !OPENS.has(words[k + 1]) && OPENS.has(words[k + 2]))) k++; else if (CLOSES.has(word)) { if (top !== null && top.group) leave(); return; } else if (!BEFORE.has(word)) return;
    }
  };
  /** Takes the number before a "<" or ">" off the word at hand, or the * of PowerShell's "*>". */
  const dropNumber = (of = DIGITS) => {
    for (const x of join ? [cur, join] : [cur]) { x.w = cutEnd(x.w, of); x.f = x.f === null ? null : cutEnd(x.f, of); if (!x.w) { x.f = null; x.inWord = false; } wordOf(x); }
  };
  /** What stands between two commands: a pipe hands what the one writes to the other, all else ends the row of pipes. */
  const separate = (pipe) => {
    if (pipe) { level.input = level.stage; level.stage = []; } else if (level.stage.length) {
      if (level.up !== null || part !== null) { level.gives.push(level.stage); level.stage = []; } else level.stage.length = 0;
      level.input = level.from;
    }
  };
  /** The text that these commands write, as far as the line says it, or null. `seen`, for a reader of commands: what was read before is left out. */
  const textOf = (node, seen = null) => {
    const texts = [], todo = [node];
    while (todo.length) {
      const x = todo.pop();
      if (!x || (seen ? seen.has(x) : walked.has(x) && (room -= 16 + (Array.isArray(x) ? x.length : 0)) < 0)) continue;
      seen?.add(x);
      let said = walked.get(x) ?? null;
      if (Array.isArray(x)) { walked.set(x, null); for (let k = x.length - 1; k >= 0; k--) todo.push(x[k]); continue; }
      if (said === null) {
        const words = x.fulls ?? x.words, cmd = unwrap(powershell && !x.says ? behindSet(words) : words), prog = progName(cmd[0]), text = x.says ? words.join('\n') : written(words, cmd, prog, powershell);
        // A shell writes what its commands write, not what it gets; every other program is taken to hand on what it gets.
        said = { text, hands: text === null && !SHELLS.has(prog) && !takesInput(cmd, prog) };
        if (!x.done) room -= words.length;
        walked.set(x, x.done ? said : null);
      }
      if (said.text !== null) { room -= said.text.length; if (said.text !== texts[texts.length - 1]) texts.push(said.text); continue; }
      if (!said.hands) continue;
      for (const t of x.own.texts) { room -= t.text.length; texts.push(t.text); }
      if (x.input) todo.push(x.input);
      if (x.own.fed) todo.push(x.own.fed);
    }
    return texts.length ? texts.join('\n') : null;
  };
  /** Puts what a substitution gives into the whole command: word by word where the shell splits it (not in "x=$(...)"), else as one; "$()" where the line does not say it. */
  const fill = (value, split) => {
    const known = value !== null && room >= 0;
    if (join.sets === null || join.w.length < 300) join.sets = /^[A-Za-z_]\w*\+?=/.test(join.w);
    if (known && split && !(join.sets && unnamed(join.words))) value.split(/\s+/, 500).forEach((x, k) => { if (k) wordOf(join); if (x) letters(join, x); });
    else {
      const one = known && ONE_WORD.test(value);
      letters(join, one ? value : '$()', known ? value : '$()');
      if (one) join.told = true;
    }
    join.filled = true;
  };
  /** Opens a "$(", "<(" or ">(" at s[at], or in PowerShell a "(": the command around it waits. */
  const openSub = (at, sign, quoted) => {
    // In PowerShell what a "( )" gives names a program only behind "&" or ".".
    if (!quoted && (!powershell || cur.called || cur.words.length || cur.inWord || join)) { join ??= copy(cur); join.told = true; }
    const e = { kind: '$(', group: false, stage: [], from: level.input, input: level.input, gives: [], sub: true, up: level, naming: false, behind: -1, at, sign, quoted, cur, join, sink, pending, end: -1, doubles: powershell && quoted && top !== null && !top.body, brace: false };
    if (quoted) { sink = later; deep++; if (powershell) { e.end = ends.get(at + 1) ?? -1; if (e.end >= 0) forced.push(e); } } else endCmd(true);
    pending = [];
    cur = fresh();
    join = null;
    if (sign === '>') e.input = e.from = [e.join];
    open(e);
  };
  /** Closes it at s[i] → where it ends. */
  const closeSub = (i) => {
    const e = release();
    // A heredoc whose "$( )" ends on its own line: not every shell takes the lines under it for its text.
    for (const h of pending) { h.late = true; if (e.pending.length < MOST_HERE) e.pending.push(h); }
    ({ pending, sink, join } = e);
    if (e.quoted) {
      deep--;
      cur = e.cur;
      if (part !== null && part.fills && level.up === null) part.texts.push(raw.slice(e.at + 2, i));
      given(textOf(e.gives), deep > 5 ? '$()' : raw.slice(e.at, i + 1));
      return i;
    }
    cur = fresh();
    if (join === null) { level.stage.push(e.gives); return i; }
    if (e.sign !== '$') { (join.own.fed ??= []).push(e.gives); letters(join, '<()'); return i; }
    fill(textOf(e.gives), !powershell);
    // "(Get-Command git).Source": the name still says it.
    const of = powershell ? /^(\.\w+(\(\))?|\[\d+\])+/.exec(s.slice(i + 1, i + 60)) : null;
    if (of) letters(cur, of[0]);
    return of ? i + of[0].length : i;
  };
  /** What a substitution in quotes gives; `whole`: how it stands there. */
  const given = (value, whole) => {
    const text = value === null ? null : cutEnd(value, '\n');
    if (join !== null || (text !== null && ONE_WORD.test(text))) { join ??= copy(cur); fill(text, false); }
    letters(cur, whole, text ?? '$()');
    cur.filled = true;
  };
  /** Reads the backtick at s[i] → where it ends, or -1 when it never does. */
  const tick = (i, quoted) => {
    const end = tickEnd(s, i);
    if (end < 0) return -1;
    const text = raw.slice(i + 1, end).replace(quoted ? /\\([`$\\"])/g : /\\([`$\\])/g, '$1'), key = `${+comments}${+posix}${+dash}${depth}${text}`;
    if (part !== null && part.fills && level.up === null) part.texts.push(text);
    let read = (seen.ticks ??= new Map()).get(key);
    if (!read) {
      const inside = { fills: false, value: null };
      read = { cmds: text.trim() ? shellCommands(text, { powershell, comments, posix, dash, seen }, depth, inside) : NONE, inside };
      seen.ticks.set(key, read);
    }
    if (!quoted) { join ??= copy(cur); join.told = true; endCmd(true); }
    for (const x of read.cmds) (quoted ? later : sink).push(x);
    if (quoted) given(read.inside.value, raw.slice(i, end + 1)); else fill(read.inside.value, true);
    return end;
  };
  /** The end of the plain quote at s[i], or with `escapes` of a "$'", or -1. */
  const quoteEnd = (i, escapes) => {
    if (!escapes) return s.indexOf("'", i + 1);
    for (i++; i < s.length; i++) { if (s[i] === "'") return i; if (s[i] === '\\') i++; }
    return -1;
  };
  /** In PowerShell a quoted text at a command's start, or right behind "$x =", is a value and names no program. */
  const saysSo = (i) => {
    if (cur.called || cur.words.length >= 20 || (cur.inWord && (s[i - 1] !== '=' || cur.w.length > 300))) return;
    if (!behindSet(cur.inWord ? [...cur.words, cur.w] : cur.words).length) cur.says = true;
  };
  const openBrace = (i, quoted) => {
    // "${ command; }": the newest Bash runs it, an older one takes the text to the next "}" for a name. Read both ways.
    if (!powershell && !posix && /[\s|]/.test(s[i + 2] ?? '')) { doubt = true; openSub(i, '$', quoted); top.brace = true; braces++; return; }
    hold({ kind: '}', behind: i + 2, quoted, pattern: IN_PATTERN.test(s.slice(i, i + 200)) });
    put('${');
    cur.filled = true;
  };
  if (part !== null && part.fills) hold({ kind: '"', body: true, behind: -1 });
  for (let i = 0; i < s.length; i++) {
    let c = s[i];
    const inner = forced.length ? forced[forced.length - 1] : null, stop = inner === null ? s.length : inner.end;
    if (i === stop) {
      const e = forced.pop();
      verbatim = 0;
      while (top !== e) release();
      endCmd();
      separate(false);
      closeSub(i);
      continue;
    }
    if (PLAIN[s.charCodeAt(i)] && !verbatim) {
      const from = i;
      while (PLAIN[s.charCodeAt(i + 1)]) i++;
      put(raw.slice(from, i + 1));
      continue;
    }
    // In PowerShell's quoted "$( )" a '`"' and a '""' stand for one '"'.
    if (inner !== null && inner.doubles && (c === '`' || c === '"') && s[i + 1] === '"' && i + 1 < stop) {
      // Whether every PowerShell takes the '""' so is not known: a text with one is read both ways.
      if (c === '"') doubt = true;
      if (c === '`' || !posix) { i++; c = '"'; }
    }
    const next = s[i + 1];
    // ---- in a quoted text, or in a "${ }"
    if (top !== null && (top.kind === '"' || top.kind === '}')) {
      const text = top.kind === '"', quoted = text || top.quoted;
      // In PowerShell a '""' in here is one '"'.
      if (c === '"' && powershell && text && !top.body && s.startsWith(inner !== null && inner.doubles && !posix ? '""' : '"', i + 1) && i + 1 < stop) { put(c); i += inner !== null && inner.doubles && !posix ? 2 : 1; continue; }
      if (c === '"' && !top.body && (text || !powershell)) {
        if (text) release(); else hold({ kind: '"', body: false, behind: i + 1 });
        cur.inWord = true;
        if (join) join.inWord = true;
        continue;
      }
      if (c === '}' && !text) { release(); put(c); continue; }
      // Inside "...", bash's backslash escapes only " \ $ ` and a newline (so "C:\Users" keeps its backslashes);
      // PowerShell's backtick escapes any character.
      if (c === esc && i + 1 < stop && (powershell || !text || '"\\$`\n'.includes(next))) { i++; put(powershell ? MEANT.get(next) ?? raw[i] : raw[i]); continue; }
      if (c === '$') {
        if (next === '$' && !powershell) { put('$$'); i++; continue; }
        if (next === '(' && (text || !powershell)) { openSub(i, '$', quoted); i++; continue; }
        if (next === '{' && (text || !powershell)) { openBrace(i, quoted); i++; continue; }
      }
      if (c === '`' && !powershell) { const end = tick(i, quoted); if (end >= 0) { i = end; continue; } }
      if (c === "'" && !text && !powershell) {
        if (top.quoted && !top.pattern) doubt = true;
        const end = !top.quoted || !posix || top.pattern ? quoteEnd(i, s[i - 1] === '$' && !posix) : -1;
        if (end >= 0) { put(raw.slice(i, end + 1)); i = end; continue; }
      }
      if (c === '$' || c === '`') { cur.filled = true; if (join) join.filled = true; }
      const from = i;
      if (text) while (i + 1 < stop && !'"\\`$'.includes(s[i + 1])) i++;
      put(raw.slice(from, i + 1));
      continue;
    }
    // ---- behind PowerShell's "--%": to the end of the line, or a pipe, only a '"' is a quote
    if (verbatim) {
      if (c !== '\n' && c !== '\r' && !(c === '|' && verbatim === 1)) {
        if (c === '"') verbatim = 3 - verbatim;
        if (verbatim === 1 && (c === ' ' || c === '\t')) endWord();
        else if (verbatim === 1 && (c === ';' || c === '&')) { endCmd(); separate(false); } else put(raw[i]);
        continue;
      }
      verbatim = 0;
    }
    if (c === ' ' || c === '\t') { if (top !== null && top.kind === ')') put(c); else endWord(); continue; }
    const glob = top !== null && top.kind === ')';
    if (powershell && c === '@' && next === '(' && !cur.inWord && !cur.words.length) continue;
    if (powershell && c === '@' && (next === "'" || next === '"')) {
      const head = /^@(['"])[ \t]*\r?\n/.exec(s.slice(i, i + 64));
      if (head) {
        const from = i + head[0].length, last = `\n${head[1]}@`;
        let close = nextOf(last, i);
        // Where the text may hold a "$( )", its end is not looked for in there.
        for (let k = head[1] === '"' ? nextOf('$(', i) : -1; k >= 0 && k < close && close <= stop; k = nextOf('$(', k)) { k = isEscaped(s, k) ? k + 2 : ends.get(k + 1) ?? k + 2; if (close < k) close = nextOf(last, k); }
        if (close < 0 || close > stop) close = stop;
        const text = raw.slice(from, close).replace(/\r$/, '');
        saysSo(i);
        cur.quoted = 2;
        put(text);
        if (head[1] === '"' && depth < 3 && text.includes('$(')) for (const x of shellCommands(text, { powershell, comments, seen }, depth + 1, { fills: true, texts: [] })) later.push(x);
        i = close === stop ? stop - 1 : close + 2;
        continue;
      }
    }
    // A comment; PowerShell's "<# ... #>" too, and there also right behind a quoted word or a value.
    const block = powershell && c === '<' && next === '#';
    if (comments && !glob && (block || (c === '#' && (cur.inWord ? powershell && (cur.quoted === 2 ? /['"@]/.test(s[i - 1]) : !cur.called && (cur.words.length || cur.w.length < 300) && (cur.words[0] ?? cur.w).startsWith('$')) : startsComment(s, i, powershell))))) {
      const k = block ? nextOf('#>', i + 2) : 0;
      const end = Math.min(stop, !block ? commentEnd(s, i, stop) : k < 0 ? s.length : k + 2);
      const note = s.slice(i + (block ? 2 : 0), end - (block ? 2 : 0));
      // Plain words in a comment name no command of their own, and hide none that follows. The first one, when it is long, is left to the whole text's second look.
      if (/[;&|(){}<>`$\n\r]/.test(note) && (posix || seen.note || depth || part !== null || note.length < 1000)) asides.push(raw.slice(i, end));
      if (/[;&|(){}<>`$\n\r'"\\]/.test(note)) seen.note = true;
      i = end - 1;
      continue;
    }
    if (block) { put(c); continue; }
    if (c === '$') {
      // "$$" is a number, and a quote after it is a plain one. In $'it\'s' a backslash escapes. $"..." is a quoted text.
      if (!powershell && next === '$') { put('$$'); i++; cur.filled = true; continue; }
      if (!powershell && !posix && next === "'") {
        const end = quoteEnd(i + 1, true);
        if (end < 0) { lost = i + 2; put(raw.slice(lost)); break; }
        const text = raw.slice(i + 2, end);
        if (dash && text.includes("\\'")) doubt = true;
        put(text.replace(/\\([^])/g, (_, x) => MEANT.get(x) ?? x));
        i = end;
        continue;
      }
      if (!powershell && !posix && next === '"') continue;
      if (next === '(') { openSub(i, '$', false); i++; continue; }
      if (next === '{') { openBrace(i, false); i++; continue; }
      cur.filled = true;
      if (join) join.filled = true;
      put(c);
      continue;
    }
    if (c === "'" || c === '"') {
      if (powershell) saysSo(i);
      cur.quoted ||= cur.inWord ? 1 : 2;
      if (c === '"') { hold({ kind: '"', body: false, behind: i + 1 }); cur.inWord = true; if (join) join.inWord = true; continue; }
      let end = quoteEnd(i, false);
      // In PowerShell a "''" in here is one "'".
      while (powershell && end >= 0 && end + 1 < stop && s[end + 1] === "'") { put(raw.slice(i + 1, end + 1)); i = end + 1; end = quoteEnd(i, false); }
      if (inner !== null && (end < 0 || end > stop)) { put(raw.slice(i + 1, stop)); i = stop - 1; continue; }
      if (end < 0) { lost = i + 1; put(raw.slice(lost)); break; }
      put(raw.slice(i + 1, end));
      i = end;
      continue;
    }
    if (c === esc && i + 1 < stop) {
      if (next === '\n') { i++; continue; }
      if (powershell && next === '\r' && s[i + 2] === '\n' && !cur.inWord) { i += 2; continue; }
      i++;
      put(powershell ? MEANT.get(next) ?? raw[i] : raw[i]);
      continue;
    }
    if (c === '`' && !powershell) { const end = tick(i, false); if (end >= 0) i = end; else { endCmd(); separate(false); } continue; }
    // A pattern, as in "[[ $a == @(b|c) ]]": its letters are letters, to its ")".
    if (c === '(' && !powershell && (glob || (testing ? COMPARES.test(cur.words[cur.words.length - 1] ?? '') : cur.inWord && '?*+@!'.includes(s[i - 1]) && !/^\([ \t]*\)/.test(s.slice(i, i + 20)) && !(cur.w === '!' && unnamed((join ?? cur).words))))) {
      hold({ kind: ')', behind: i + 1 });
      put(c);
      continue;
    }
    if (glob) { if (c === ')') release(); put(raw[i]); continue; }
    if (c === '(') {
      if (powershell) { openSub(i, '$', false); continue; }
      endCmd();
      if (top === null || !top.naming) { const e = group('('); e.group = e.sub = false; e.twice = s[i - 1] === '('; open(e); }
      continue;
    }
    if (c === '}' && braces && !cur.inWord && cur.words.length < 50 && cur.words.every((w) => CLOSES.has(w))) {
      endCmd();
      if (top !== null && top.brace) { separate(false); braces--; i = closeSub(i); continue; }
    }
    if (c === ')') {
      endCmd();
      if (top !== null && top.naming) { top.naming = false; separate(false); continue; }
      while (top !== null && top.group) leave();
      if (top !== null && top.kind === '$(' && top.end < 0 && !top.brace) { i = closeSub(i); continue; }
      if (top !== null && top.kind === '(') {
        if (top.twice) for (const h of pending) h.late = true;
        leave();
      } else separate(false);
      continue;
    }
    if (c === '\n' && pending.length) {
      endCmd();
      separate(false);
      for (const h of pending) {
        const from = i + 1, end = heredocEnd(s, from, h, lastOf, level.sub);
        if (end < 0) continue;
        for (const own of h.owns) gets(own, { text: s.slice(from, Math.max(from, s.lastIndexOf('\n', end - 1))), fills: !h.quoted, late: h.late });
        i = end;
      }
      pending = [];
      continue;
    }
    if (!powershell && c === '<' && next === '<') {
      const h = heredocWord(s, i);
      // "3<<EOF" is no input, in "(( ))" it is a shift.
      if (h) {
        const stream = cur.inWord && /^[1-9]\d*$/.test(cur.w) && /\d/.test(s[i - 1]);
        if (stream) dropNumber(); else { endWord(); cur.own.here = true; if (join) join.own.here = true; }
        if (pending.length < MOST_HERE) pending.push({ ...h, owns: stream && top?.twice ? [shifts] : join ? [cur.own, join.own] : [cur.own], late: false });
        i = h.end - 1;
        continue;
      }
      if (s[i + 2] === '<') { endWord(); cur.redir = 'text'; if (join) join.redir = 'text'; i += 2; continue; }
    }
    if (!powershell && (c === '<' || c === '>') && next === '(') { endWord(); openSub(i, c, false); i++; continue; }
    if (c === '>' || c === '<' || (c === '&' && next === '>')) {
      // "2>" and "2>&1": the 2 is a stream, no word, and so is the * of PowerShell's "*>"; "&>" sends both streams. "3<" is a file beside the command's input.
      let aside = false;
      if (cur.inWord && (/^\d+$/.test(cur.w) && /\d/.test(s[i - 1]) || (powershell && cur.w === '*' && s[i - 1] === '*'))) { aside = Number(cur.w) > 0; dropNumber(cur.w === '*' ? '*' : DIGITS); } else endWord();
      if (c === '&') i++;
      if (s[i] === '>' && s[i + 1] === '>') i++;
      if (s[i + 1] === '&') { i++; cur.redir = 'fd'; } else cur.redir = s[i] !== '<' ? 'out' : aside ? 'aside' : 'in';
      if (join) join.redir = cur.redir;
      continue;
    }
    if (';&|\n\r'.includes(c) || (powershell && (c === '{' || c === '}'))) {
      const pipe = c === '|' && next !== '|';
      if (testing && pipe && cur.words[cur.words.length - 1] === '=~') { put(c); continue; }
      endCmd();
      if (c === '|' && (next === '|' || next === '&')) i++;
      if (c === ';' && (next === ';' || next === '&') && top !== null && top.kind === 'case') { top.naming = true; i++; }
      if (c === '{') { open(group(c)); continue; }
      separate(pipe);
      if (c === '}' && top !== null && top.group) leave();
      if (powershell && c === '&') cur.called = true;
      continue;
    }
    put(raw[i]);
  }
  // What is still open at the end: a quote that never closes, and the commands around a "$(" that never does.
  lost = held.find((e) => e.behind >= 0)?.behind ?? lost;
  for (let e = null; ; e = null) {
    if (level.up !== null || part === null || !part.fills) endCmd();
    separate(false);
    while (held.length && (e === null || !e.quoted || e.kind !== '$(')) e = release();
    if (e === null || !e.quoted || e.kind !== '$(') break;
    ({ cur, join, sink } = e);
    cur.inWord = cur.w !== '';
  }
  if (part !== null && !part.fills) part.value = textOf(level.gives);
  const all = [], read = { sh: null, ps: null, cmd: null }, hidden = { value: null };
  let told = null;
  const add = (cmds) => { for (const x of cmds) all.push(x); };
  const tell = (words, x) => {
    hidden.value = x.outs;
    Object.defineProperty(words, 'out', hidden);
    hidden.value = x.ins;
    Object.defineProperty(words, 'in', hidden);
    hidden.value = x.own.here;
    all.push(Object.defineProperty(words, 'here', hidden));
  };
  /** The commands of a text that a shell gets: `kind` says how it reads it ('sh', 'ps', 'cmd'); `older`: whether an older sh may. */
  const more = (text, kind, older = dash) => {
    if (depth >= 3 || !text || told?.has(`${kind}${text}`)) return;
    (told ??= new Set()).add(`${kind}${text}`);
    // To cmd, "#" starts no comment, "'" is no quote and "\" escapes nothing.
    add(shellCommands(kind === 'cmd' ? text.replace(/[\\#']/g, '\\$&') : text, { powershell: kind === 'ps', comments, posix, dash: older, seen }, depth + 1));
  };
  const here = powershell ? 'ps' : 'sh';
  for (const list of [out, later]) for (const x of list) {
    if (Array.isArray(x)) { all.push(x); continue; }
    // With no comments known, the words right behind a "#" name no program.
    if (!comments && x.words.length && !x.outs.length && !x.own.texts.length && AFTER_NOTE.test(x.words[0])) continue;
    const set = powershell && !x.says ? behindSet(x.words) : x.words, words = unwrap(set), prog = progName(words[0]);
    if (set !== x.words) tell(x.words, x);
    for (const t of x.own.texts) if (t.fills) {
      t.fills = false;
      const texts = [];
      if (depth < 3 && FILLED.test(t.text)) t.runs = shellCommands(t.text, { powershell, comments, posix, dash, seen }, depth + 1, { fills: true, texts });
      if (texts.some((text) => BRINGS_TEXT.test(text))) x.own.here = false;
    }
    if ((words.length || x.outs.length) && (comments || x.outs.length || !AFTER_NOTE.test(words[0]))) {
      tell(words, x);
      if (powershell && prog === '.' && words.length > 1) tell(words.slice(1), x);
    }
    if (!words.length || !RUNS_A_TEXT.has(prog)) { for (const t of x.own.texts) { if (t.runs) add(t.runs); t.runs = null; if (t.late) more(t.text, 'sh', true); } continue; }
    const fulls = x.fulls && (set === x.words ? x.fulls : behindSet(x.fulls)), full = fulls ? fulls.slice(fulls.length - words.length) : words, rest = full.slice(1), older = prog === 'sh' || prog === 'dash', kind = takesInput(full, prog);
    if (SHELLS.has(prog)) {
      const at = rest.findIndex((y) => /^-[a-z]+$/i.test(y) && /c/i.test(y));
      if (at >= 0) more(rest[behindC(rest, at)], 'sh', older);
    } else if (prog === 'eval') more(rest.join(' '), here);
    else if (prog === 'iex' || prog === 'invoke-expression') more(rest.filter((y) => !/^-command$/i.test(y)).join(' '), 'ps');
    else if (prog === 'powershell' || prog === 'pwsh') {
      for (let k = 0; k < rest.length; k++) {
        const option = psOption(rest[k]);
        if (option === 'file') break;
        if (option === 'value') k++; else if (option === 'command' || !option) { more(rest.slice(option ? k + 1 : k).join(' '), 'ps'); break; }
      }
    } else if (prog === 'cmd') {
      const at = rest.findIndex((y) => CMD_TEXT.test(y));
      if (at >= 0) more([rest[at].replace(CMD_TEXT, ''), ...rest.slice(at + 1)].join(' ').trim(), 'cmd');
    } else if (prog === 'wsl') more(rest.slice(wslCommand(rest)).join(' ').replace(/#/g, '\\#'), 'sh');
    for (const t of x.own.texts) {
      if (SHELLS.has(prog) || kind) more(t.text, kind || 'sh', older); else if (t.runs) add(t.runs);
      if (t.late) more(t.text, 'sh', true);
    }
    if (kind) { const text = textOf([x.input, x.own.fed], read[kind] ??= new Set()); if (text !== null) more(text, kind, older); }
  }
  for (const t of shifts.texts) more(t.text, 'sh', true);
  if (lost >= 0 && comments && part === null && (seen.left -= raw.length - lost) >= 0) more(raw.slice(lost), here);
  const bare = (text) => shellCommands(text, { powershell, comments: false, posix, dash }, depth);
  const again = [];
  if (comments && !posix && !depth && part === null && seen.note) again.push(bare(raw));
  if (comments && !posix && doubt) again.push(shellCommands(raw, { powershell, comments, posix: true, dash }, depth, part && { ...part, texts: [] }));
  const once = again.length ? all.slice() : all;
  for (const text of asides) add(bare(text));
  for (const cmds of again) {
    if (!cmds.length || sameCommands(cmds, once)) continue;
    if (depth || part !== null) { add(cmds); continue; }
    const [first, ...others] = cmds;
    tell(first.slice(), { outs: first.out, ins: first.in, own: first });
    Object.defineProperty(all[all.length - 1], 'anew', { value: true });
    add(others);
  }
  return all;
}

/** A program's name: its file name, lowercase, without .exe, .cmd or .bat. */
export function progName(word) {
  const w = String(word ?? '');
  const name = w.slice(Math.max(w.lastIndexOf('/'), w.lastIndexOf('\\')) + 1).toLowerCase();
  return name[name.length - 4] === '.' ? name.replace(/\.(exe|cmd|bat)$/, '') : name;
}

/** A command's words without leading "X=1" settings, shell keywords and wrappers (sudo, env, timeout 900, nice -n 5, ...). */
function unwrap(words) {
  let i = 0;
  for (let guard = 0; guard < 20 && i < words.length; guard++) {
    if (words[i] === 'function' || (words[i] === 'coproc' && words[i + 2] === '{')) { i += 2; continue; }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]) || KEYWORDS.has(words[i])) { i++; continue; }
    const p = progName(words[i]);
    if (!WRAPPERS.has(p)) break;
    i++;
    while (i < words.length && (words[i].startsWith('-') || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[i]))) {
      if (WRAPPER_ARGS[p]?.test(words[i])) i++;
      i++;
    }
    if (p === 'timeout' && /^\d/.test(words[i] ?? '')) i++;
  }
  return i ? words.slice(i) : words;
}

/** git's words → { sub, args, before }, past -C <dir>, -c <k=v> and the other options before the subcommand (before). */
export function gitSub(words) {
  let i = 1;
  while (i < words.length && words[i].startsWith('-')) i += /^(-C|-c|--git-dir|--work-tree|--namespace|--exec-path)$/.test(words[i]) ? 2 : 1;
  return { sub: (words[i] || '').toLowerCase(), args: words.slice(i + 1), before: words.slice(1, i) };
}
/** The words that are not options. */
export const positional = (args) => args.filter((a) => !a.startsWith('-'));

/** Each command with the folder it runs in, following a "cd <dir>" (pushd, Set-Location) earlier in the line (review R5); one marked `anew` starts the line again. */
export function withCwd(cmds, ctx) {
  const start = ctx.event.cwd || rootOf(ctx);
  let cwd = start;
  return cmds.map((w) => {
    if (w.anew) cwd = start;
    const here = cwd;
    if (['cd', 'pushd', 'chdir', 'set-location', 'sl'].includes(progName(w[0]))) {
      const to = positional(w.slice(1))[0];
      if (to && !/^[$%~]/.test(to) && cwd.length < 5000) {
        const base = splitPath(cwd), p = splitPath(to);
        cwd = p.lead ? to : `${base.lead}${[...base.segs, ...p.segs].join('/')}`;
      }
    }
    return { w, cwd: here };
  });
}

// Programs that delete or move what they name, that write their last word, and that write every file they name.
const DELETES = new Set(['rm', 'rmdir', 'del', 'erase', 'rd', 'remove-item', 'ri', 'unlink', 'shred', 'mv', 'move', 'move-item', 'mi', 'ren', 'rename', 'rename-item', 'rni']);
const COPIES = new Set(['cp', 'copy', 'copy-item', 'cpi', 'install', 'ln', 'xcopy']);
const WRITES = new Set(['tee', 'tee-object', 'set-content', 'sc', 'add-content', 'ac', 'out-file', 'clear-content', 'clc', 'new-item', 'ni', 'touch', 'truncate']);

/**
 * The files a shell command writes or deletes, as { path, verb, del } (del: deleting or moving, so a folder above the file
 * counts too): a redirect's file, what rm, mv or Remove-Item names, cp's last word, what tee or Set-Content names, sed -i
 * and perl -i's files, git clean -x (it deletes ignored files, .aisle-job among them), git rm, mv, restore and checkout.
 */
function shellWrites(w) {
  const out = (w.out || []).map((path) => ({ path, verb: '>', del: false }));
  const prog = progName(w[0]);
  const rest = w.slice(1);
  const pos = positional(rest);
  const each = (verb, del, list = pos) => { for (const path of list) out.push({ path, verb, del }); };
  if (DELETES.has(prog)) each(prog, true);
  else if (COPIES.has(prog) && pos.length) each(prog, false, [pos.at(-1)]);
  else if (WRITES.has(prog)) each(prog, false);
  else if ((prog === 'sed' || prog === 'perl') && rest.some((a) => /^-[a-zA-Z]*i|^--in-place/.test(a))) each(`${prog} -i`, false);
  else if (prog === 'git') {
    const { sub, args } = gitSub(w);
    const gpos = positional(args);
    if (sub === 'clean' && args.some((a) => /^-[a-zA-Z]*[xX]/.test(a))) each('git clean -x', true, gpos.length ? gpos : ['.']);
    else if (sub === 'rm' || sub === 'mv') each(`git ${sub}`, true, gpos);
    else if (sub === 'restore') each('git restore', false, gpos);
    else if (sub === 'checkout') each('git checkout', false, args.includes('--') ? positional(args.slice(args.indexOf('--') + 1)) : gpos);
  }
  return out;
}

/** The job file and the files beside it that the gate reads. */
const JOB_FILE_RE = /^\.aisle-job(\..*)?$/i;
const JOB_FILES = [JOB_FILE, '.aisle-job.usage', '.aisle-job.log'];

/**
 * Which of the gate's own files a path a command names would write → { what, job } or null: the job file and its kin at
 * the root, the plan's own files and folder. A glob counts when it would match one; for a delete, a folder above one too.
 */
function gateFileHit(word, del, ctx, cwd) {
  if (/^[$%~]/.test(word)) return null;
  const at = placePath(word, { root: rootOf(ctx), cwd });
  if (!at.inside) return null;
  const low = (x) => (at.windows ? x.toLowerCase() : x);
  const rel = low(at.rel);
  const { files, folders } = gatePlanFiles(ctx.state.planPath || 'aisle/PLAN.md');
  const re = GLOB.test(rel) ? globRegExp(rel) : null;
  const is = (x) => (re ? re.test(x) : rel === x);
  if (!re && JOB_FILE_RE.test(rel)) return { what: at.rel, job: true };
  for (const f of [...JOB_FILES, ...files, ...folders]) {
    const g = low(f);
    const folder = folders.includes(f);
    if (is(g) || (folder && rel.startsWith(`${g}/`))) return { what: f, job: JOB_FILES.includes(f) };
    if (del) { const segs = g.split('/'); for (let k = 0; k < segs.length; k++) if (is(segs.slice(0, k).join('/'))) return { what: f, job: JOB_FILES.includes(f) }; }
  }
  return null;
}

// ---- 5. The plan, for the done rule ---------------------------------------------------------------------------------

const JOB_LINE = /^\s*(?:[-*]\s+)?Job\s+([A-Za-z0-9][\w.-]*)\s*:/;

// A path a "file" item may name, as engine/aisle/plan.mjs's goodPath and isRepoPath read it: inside the repo, one word,
// no ":", "$" or "%", no leading "-", no empty or "." folder, nothing in .git, no glob.
const goodPath = (p) => !/^(\/|[A-Za-z]:|~)/.test(p) && !p.split('/').includes('..') && !p.includes('\\');
const isRepoPath = (p) => Boolean(p) && !/[\s:$%]/.test(p) && p[0] !== '-' && goodPath(p)
  && p.replace(/\/$/, '').split('/').every((s) => s && s !== '.' && s.toLowerCase() !== '.git') && !/[*?[\]{}]/.test(p);

/**
 * An evidence field → the kind of each item, in order, read as engine/aisle/plan.mjs's readEvidence reads it ("commit
 * <7 to 40 hex>", "test <x>", "log <x>", "live: <x>", "seen: <x>", "file <repo path>", "none recorded"); null for an
 * item it marks bad (review R14; a test pins the two).
 */
export function evidenceKinds(text) {
  return String(text ?? '').split(';').map((x) => x.trim()).filter(Boolean).map((it) => {
    let m;
    if (/^commit\s+[0-9a-f]{7,40}$/i.test(it)) return 'commit';
    if ((m = /^(test|log)\s+\S/i.exec(it))) return m[1].toLowerCase();
    if ((m = /^(live|seen)\s*:?\s+\S/i.exec(it)) || (m = /^(live|seen)\s*:\s*\S/i.exec(it))) return m[1].toLowerCase();
    if (/^none recorded$/i.test(it)) return 'none recorded';
    if (/^file(?=[\s:])/i.test(it)) return isRepoPath(it.slice(4).replace(/^\s*:?\s*/, '').trim().replace(/^\.\//, '')) ? 'file' : null;
    return null;
  });
}

/**
 * A plan's text → Map of job id → { done, evidence }: fields split on " | " up to "Done when:", as plan.mjs does; evidence
 * counts the items plan.mjs reads as good, "none recorded" not among them.
 */
export function planJobs(text) {
  const out = new Map();
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const m = JOB_LINE.exec(line);
    if (!m) continue;
    let status = '', ev = '';
    for (const f of line.slice(m[0].length).split(' | ').slice(1).map((x) => x.trim())) {
      let g;
      if (/^done when(?![\w-])/i.test(f)) break;
      if ((g = /^status(?![\w-])\s*:?\s*(.*)$/i.exec(f))) status = g[1].trim().toLowerCase();
      else if ((g = /^evidence\s*:\s*(.*)$/i.exec(f))) ev = g[1];
    }
    const good = evidenceKinds(ev).filter((k) => k && k !== 'none recorded').length;
    out.set(m[1], { done: ['done', 'complete', 'completed', 'finished'].includes(status), evidence: good });
  }
  return out;
}

/** The jobs a change turns done with no evidence but "none recorded" (part 1b §1b, "done without evidence"). */
export function doneWithoutEvidence(before, after) {
  const was = planJobs(before);
  const out = [];
  for (const [id, j] of planJobs(after)) if (j.done && !j.evidence && !was.get(id)?.done) out.push(id);
  return out;
}

/**
 * A file's text after an Edit, MultiEdit or Write (revise.md T8: PreToolUse sees only old and new strings, so the file is
 * rebuilt before it is read), or null when an edit would not apply (Claude Code then refuses the edit itself).
 */
export function textAfterEdit(before, toolName, input = {}) {
  if (toolName === 'Write') return String(input.content ?? '');
  const lf = (s) => String(s ?? '').replace(/\r\n/g, '\n');
  let text = lf(before);
  for (const e of toolName === 'MultiEdit' ? input.edits || [] : [input]) {
    const from = lf(e?.old_string), to = lf(e?.new_string);
    if (!from) { if (!text) { text = to; continue; } return null; }
    if (!text.includes(from)) return null;
    text = e.replace_all ? text.split(from).join(to) : text.replace(from, () => to);
  }
  return text;
}

// ---- 6. aisle/GATE.md -----------------------------------------------------------------------------------------------

const num = (s) => { const m = /^\$?\s*([\d,]+(?:\.\d+)?)(?=\s|$|[,;])/.exec(String(s).trim()); if (!m) return undefined; const n = Number(m[1].replace(/,/g, '')); return Number.isFinite(n) && n >= 0 ? n : undefined; };
const whole = (s) => { const n = num(s); return Number.isInteger(n) ? n : undefined; };
const noneOr = (f) => (s) => (/^none\b/i.test(String(s).trim()) ? null : f(s));
const hhmm = (h, m) => Number(h) * 60 + Number(m);
const clock = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** The values a GATE.md line holds, read strictly: undefined means "cannot be read" (a problem; the default holds). */
const READ = {
  number: whole,
  tokens: (s) => { const m = /^([\d,]+)\s*context\s*\+\s*([\d,]+)\s*output\b/i.exec(String(s).trim()); return m ? { context: whole(m[1]), output: whole(m[2]) } : undefined; },
  price: noneOr((s) => { const m = /^\$?([\d.]+)\s*context\s*,\s*\$?([\d.]+)\s*output\b/i.exec(String(s).trim()); return m && Number.isFinite(+m[1]) && Number.isFinite(+m[2]) ? { context: +m[1], output: +m[2] } : undefined; }),
  dollars: noneOr(num),
  depth: (s) => { const m = /^(\d+)(?:\s*,\s*at most\s+(\d+)\s+alive)?\b/i.exec(String(s).trim()); return m ? { depth: Number(m[1]), alive: m[2] === undefined ? 3 : Number(m[2]) } : undefined; },
  night: (s) => {
    const t = String(s).trim();
    if (/^yes\b/i.test(t)) return { yes: true };
    const m = /(\d{1,2}):(\d{2})\s*-\s*(\d{1,2}):(\d{2})/.exec(t);
    return m && +m[1] < 24 && +m[3] <= 24 && +m[2] < 60 && +m[4] < 60 ? { yes: false, from: hhmm(m[1], m[2]), to: hhmm(m[3], m[4]) } : undefined;
  },
  stop: (s) => { const m = /(\d+)\s*minutes?/i.exec(String(s)); return { minutes: m ? Number(m[1]) : 10 }; },
  text: (s) => String(s).trim(),
  // D126's keep lines 25 to 28 (job kg4): "3 blocks or 1,500,000 tokens", "40 blocks", "10,000,000 tokens in 5 hours".
  keepNoProgress: (s) => { const m = /^([\d,]+)\s*blocks?\s+or\s+([\d,]+)\s*tokens\b/i.exec(String(s).trim()); return m && whole(m[1]) !== undefined && whole(m[2]) !== undefined ? { blocks: whole(m[1]), tokens: whole(m[2]) } : undefined; },
  keepBlocks: (s) => { const m = /^([\d,]+)\s*blocks?\b/i.exec(String(s).trim()); return m && whole(m[1]) !== undefined ? { blocks: whole(m[1]) } : undefined; },
  keepWindow: (s) => { const m = /^([\d,]+)\s*tokens\s+in\s+(\d+)\s*hours?\b/i.exec(String(s).trim()); return m && whole(m[1]) !== undefined && Number(m[2]) > 0 ? { tokens: whole(m[1]), hours: Number(m[2]) } : undefined; },
};

/**
 * aisle/GATE.md's text → { rules: { <key>: { line, value, kind, text, why, retired? } }, problems }. The rules block ends
 * at the first "## " heading; "#" lines are comments. A line the gate does not know, a rule twice, or a value it cannot
 * read is a problem, never a guess (part 1b §1e): the line is skipped, or its rule keeps its default. "guide" in the
 * second column makes the rule a note (kind 'guide'); anything else is 'stop'. "retired: <name>" takes the rule out: it
 * keeps its line and allows (kind 'retired', review R6). A rule missing from the file keeps its default and a problem
 * says so; its refusals then name AO's line for it, which in a project's own file may hold another rule (review R15:
 * the problems are for cl4 to show the keeper, cl4a/wishes.md 10).
 */
export function parseGate(text) {
  const rules = {}, problems = [];
  const lines = String(text ?? '').split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const t = lines[i].trim();
    const n = i + 1;
    if (/^##\s/.test(t)) break;
    if (!t || t.startsWith('#')) continue;
    const m = /^([^:|]+):\s*(.*)$/.exec(t);
    if (!m) { problems.push(`line ${n}: not "<name>: <value> | <stop or guide> | <why>"`); continue; }
    const name = m[1].trim().toLowerCase();
    if (name === 'retired') {
      const [gone = '', , why = ''] = m[2].split('|').map((x) => x.trim());
      const def = BY_NAME.get(gone.toLowerCase());
      if (!def) { problems.push(`line ${n}: retired "${cut(gone, 60)}" is not a rule the gate knows; not guessed`); continue; }
      if (rules[def.key]) { problems.push(`line ${n}: "${gone.toLowerCase()}" again; line ${rules[def.key].line} holds`); continue; }
      rules[def.key] = { line: n, value: def.value, kind: 'retired', text: '', why, retired: true };
      continue;
    }
    const def = BY_NAME.get(name);
    if (!def) { problems.push(`line ${n}: "${cut(name, 60)}" is not a rule the gate knows; not guessed`); continue; }
    if (rules[def.key]) { problems.push(`line ${n}: "${name}" again; line ${rules[def.key].line} holds`); continue; }
    const [valueText = '', kindText = '', why = ''] = m[2].split('|').map((x) => x.trim());
    let value = READ[def.read](valueText);
    if (value === undefined) { problems.push(`line ${n}: ${name}: "${cut(valueText, 40)}" cannot be read; the default holds`); value = def.value; }
    rules[def.key] = { line: n, value, kind: /^guide\b/i.test(kindText) ? 'guide' : 'stop', text: valueText, why };
  }
  for (const def of [...RULES, ...VALUES]) if (!rules[def.key] && text != null && String(text).trim()) problems.push(`"${def.gateName}" is not in the file; its default holds`);
  return { rules, problems };
}

const valueOf = (key, gate) => {
  const r = gate?.rules?.[key];
  if (r) return r.value;
  return [...RULES, ...VALUES].find((d) => d.key === key).value;
};
const lineOf = (rule, gate) => gate?.rules?.[rule.key]?.line ?? rule.line;

/** A job's caps: its budget line, never above the gate's turns and minutes per job (as chain.mjs jobBudget holds them). */
export function jobCaps(job, gate = null) {
  const turns = valueOf('turns', gate), minutes = valueOf('minutes', gate);
  const b = job?.limits || readBudget(job?.budget);
  return { turns: Math.min(b.turns ?? turns, turns), minutes: Math.min(b.minutes ?? minutes, minutes) };
}

/** Tokens as estimated dollars at a price per million tokens ({ context, output }). */
export const dollarsOf = (tokens, price) => (Number(tokens.context) / 1e6) * price.context + (Number(tokens.output) / 1e6) * price.output;

// ---- 7. The rules ---------------------------------------------------------------------------------------------------

/** A count the caller must pass; missing, it throws, and the runner holds the rule's mode (closed: deny; open: allow). */
function need(value, what) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  throw new Error(`the gate cannot count ${what} (no count was given)`);
}
const ALLOW = Object.freeze({ decision: 'allow', message: '' });
const onlyPath = (rel, full) => rel || flat(full);
const ownsText = (job, extra = []) => {
  const s = job.scope;
  const paths = [...s.paths, ...extra];
  return paths.length ? paths.join(', ') : s.mission ? 'what its mission file lists' : 'none';
};
const SAVE = 'commit, write RESUME.md, end';

/** A git add, commit, status, diff or log in this worktree: no -c, -C, --git-dir, --work-tree or --exec-path before it (R12). */
const gitSave = (w) => {
  if (progName(w[0]) !== 'git') return false;
  const { sub, before } = gitSub(w);
  return ['add', 'commit', 'status', 'diff', 'log'].includes(sub) && !before.some((a) => /^(-c|-C|--git-dir|--work-tree|--exec-path|--namespace)(=|$)/.test(a));
};

/**
 * Save steps still go through when a money rule refuses, so the worker can do what the refusal says (part 1b §1c:
 * "Do instead: commit, write RESUME.md, end"): a write of RESUME.md at the root, or shell commands that are all git add,
 * commit, status, diff or log, with a bare `cat` that feeds a commit its message from a heredoc (Claude Code's own
 * `git commit -m "$(cat <<'EOF' ... EOF)"`, review R1), and no redirect into a file.
 */
function isSaveStep(ctx) {
  const { event } = ctx;
  if (EDIT_TOOLS.has(event.tool_name)) {
    try { const at = placePath(toolPath(event), { root: rootOf(ctx), cwd: event.cwd }); return at.inside && at.rel === 'RESUME.md'; } catch { return false; }
  }
  if (SHELL_TOOLS.has(event.tool_name)) {
    const cmds = shellCommands(event.tool_input?.command, { powershell: event.tool_name === 'PowerShell' });
    const feed = (w) => progName(w[0]) === 'cat' && !positional(w.slice(1)).length && !w.in.length;
    return cmds.some(gitSave) && cmds.every((w) => !w.out.length && (gitSave(w) || feed(w)));
  }
  return false;
}

/**
 * The first new branch, worktree, session, app or folder a command makes → its words for the fact, or ''. A folder at the
 * top of the worktree is judged by its first name, for "mkdir newapp" and "mkdir -p newapp/src" alike: in the job's owns
 * (or under one of their top folders), or among the top folders the caller lists (state.topFolders), it is no new app;
 * with no list the gate cannot tell, and says so (the rule is open, so that is logged, not refused). Review R5.
 */
function newWorkIn(cmds, ctx) {
  const { job, state } = ctx;
  let unsure = '';
  const listOrDelete = /^(-d|-D|--delete|-l|--list|-a|--all|-r|--remotes|-v|-vv|--verbose|--show-current|--contains|--no-contains|--merged|--no-merged|--points-at|--format(=.*)?|--sort(=.*)?|--column|--no-column|-u|--set-upstream-to(=.*)?|--unset-upstream|--edit-description)$/;
  for (const { w, cwd } of withCwd(cmds, ctx)) {
    const prog = progName(w[0]);
    const rest = w.slice(1);
    if (prog === 'git') {
      const { sub, args } = gitSub(w);
      // A short flag may carry its name: "-bnew", "-cnew" (review R3).
      if (sub === 'checkout' && args.some((a) => /^-(?!-)[a-zA-Z]*[bB]|^--orphan(=|$)/.test(a))) return 'git checkout -b makes a new branch';
      if (sub === 'switch' && args.some((a) => /^-(?!-)[a-zA-Z]*[cC]|^--(create|force-create|orphan)(=|$)/.test(a))) return 'git switch -c makes a new branch';
      if (sub === 'worktree' && (args[0] || '').toLowerCase() === 'add') return 'git worktree add makes a new worktree';
      if (sub === 'branch' && positional(args).length && !args.some((a) => listOrDelete.test(a))) return `git branch ${cut(positional(args)[0], 40)} makes a new branch`;
      if (sub === 'init') return 'git init makes a new repository';
      if (sub === 'clone') return 'git clone makes a new copy of a repository';
      continue;
    }
    if (prog === 'claude' || prog === 'codex' || prog === 'code' || prog === 'cursor') {
      if (rest.length && rest.every((a) => /^(--version|-v|--help|-h)$/.test(a))) continue;
      return `${prog} starts a new ${prog === 'code' || prog === 'cursor' ? 'editor session' : 'AI session'}`;
    }
    if (['npm', 'pnpm', 'yarn', 'bun'].includes(prog)) {
      const first = (positional(rest)[0] || '').toLowerCase();
      if (first === 'init' || first === 'create') return `${prog} ${first} makes a new app`;
      if ((first === 'exec' || first === 'dlx') && /^create-/.test(positional(rest)[1] || '')) return `${prog} ${first} ${cut(positional(rest)[1], 30)} makes a new app`;
      continue;
    }
    if (['npx', 'pnpx', 'bunx'].includes(prog)) {
      const first = positional(rest)[0] || '';
      if (/^(create-|@[^/]+\/create)/.test(first) || /^(degit|giget|tiged)(@|$)/.test(first)) return `${prog} ${cut(first, 30)} makes a new app`;
      continue;
    }
    if (prog === 'gh' && (rest[0] || '').toLowerCase() === 'repo' && /^(create|fork)$/i.test(rest[1] || '')) return `gh repo ${rest[1].toLowerCase()} makes a new repository`;
    const mk = prog === 'mkdir' || prog === 'md' ? rest.filter((a, i) => !a.startsWith('-') && rest[i - 1] !== '-m' && rest[i - 1] !== '--mode')
      : prog === 'new-item' && rest.some((a, i) => /^-itemtype$/i.test(rest[i - 1] || '') && /^(directory|dir)$/i.test(a))
        ? rest.filter((a, i) => !a.startsWith('-') && !/^-(itemtype|name|value)$/i.test(rest[i - 1] || ''))
        : [];
    for (const target of mk) {
      if (/^[$%~]/.test(target)) continue;
      const at = placePath(target, { root: rootOf(ctx), cwd });
      const temp = (state.tempDirs || []).some((d) => { try { return placePath(target, { root: d, cwd }).inside; } catch { return false; } });
      if (!at.inside) { if (temp || /^\/tmp(\/|$)/.test(String(target).replace(/\\/g, '/'))) continue; return `mkdir ${cut(target, 50)} makes a new folder outside the worktree`; }
      if (!job.scope.set) continue;
      const segs = at.rel.split('/').filter(Boolean);
      if (!segs.length) continue;
      const tops = new Set(job.scope.paths.map((p) => p.split('/')[0]).filter((s) => !GLOB.test(s)).map((s) => (at.windows ? s.toLowerCase() : s)));
      const top = at.windows ? segs[0].toLowerCase() : segs[0];
      if (tops.has(top) || owned(at.rel, job.scope.paths, at.windows)) continue;
      if (!Array.isArray(state.topFolders)) { unsure = 'the gate was given no list of the top folders, so it cannot tell a new one'; continue; }
      if (!state.topFolders.map((s) => (at.windows ? String(s).toLowerCase() : String(s))).includes(top)) return `mkdir ${cut(at.rel, 50)} makes a new top-level folder outside the job's owns`;
    }
  }
  if (unsure) throw new Error(unsure);
  return '';
}

/** The first push, deploy, publish or global install in a command → { what, step } or null. */
export function pushIn(cmds) {
  for (const w of cmds) {
    const prog = progName(w[0]);
    const rest = w.slice(1);
    const pos = positional(rest).map((a) => a.toLowerCase());
    if (prog === 'git' && gitSub(w).sub === 'push') return { what: 'git push sends the work out of the worktree', step: 'commit only; the foreman pushes the job branch' };
    const script = SHELLS.has(prog) || prog === 'source' || prog === '.' || prog === 'node' ? positional(rest)[0] || '' : w[0];
    const scriptPath = String(script).replace(/\\/g, '/');
    if (/(^|\/)deploy\//.test(scriptPath) && /\.(sh|mjs|js)$/.test(scriptPath)) return { what: `${cut(script, 40)} deploys`, step: 'commit only; the keeper deploys after the merge' };
    if (/(^|\/)push\.sh$/.test(scriptPath)) return { what: `${cut(script, 40)} deploys`, step: 'commit only; the keeper deploys after the merge' };
    if (['npm', 'pnpm', 'yarn', 'bun'].includes(prog) && pos[0] === 'publish') return { what: `${prog} publish publishes a package`, step: 'commit only; a release is the keeper\'s' };
    if (prog === 'gh' && pos[0] === 'release' && !/^(list|view|download)$/.test(pos[1] || '')) return { what: 'gh release makes or changes a release', step: 'commit only; a release is the keeper\'s' };
    const global = rest.some((a) => /^(-g|--global|--location=global)$/.test(a));
    if ((prog === 'npm' && /^(i|in|ins|inst|insta|instal|install|isnt|isntall|add)$/.test(pos[0] || '') && global)
      || (['pnpm', 'bun'].includes(prog) && /^(add|install|i)$/.test(pos[0] || '') && global)
      || (prog === 'yarn' && pos[0] === 'global' && pos[1] === 'add')) return { what: `${prog} installs a package for the whole computer`, step: 'install inside the worktree only, or write "Need: <job> <package> <why>" in RESUME.md' };
  }
  return null;
}

/**
 * An AIsle key in its minted shape, as engine/aisle/secrets.mjs's ownShape reads it: prefix, an id of 16 to 64, ".", a
 * secret of exactly 43, and no more of the token after it. So the listener's fingerprint `watch_<id>.<64 hex>` is not one
 * (review R10), nor a bare prefix in code. Weaker than secrets.mjs, which also asks that the 43 look random; a test pins
 * the two on minted keys.
 */
export const KEY_SHAPE = /(?:aisle_|aisle-at_|aisle-rt_|aisle-ac_|watch_|inv_)[A-Za-z0-9_-]{16,64}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9]|[_-]+[A-Za-z0-9])/;

// Commands that name a file without reading it, and search programs whose first word is a pattern, not a file (R4).
const NO_READ = new Set(['ls', 'dir', 'test', '[', '[[', 'stat', 'file', 'test-path', 'get-item', 'gi', 'get-childitem', 'gci', 'echo', 'printf', 'write-output', 'write-host']);
const SEARCHES = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'ack', 'findstr', 'select-string', 'sls']);
/** A file glob read as the file it would match: ".env*" as ".env.local", "**\/.env" as ".env", "*.pem" as a key file. */
const globAsFile = (glob) => String(glob).replace(/^(\*\*\/|\*\/)+/, '').replace(/\*$/, '.local');

/**
 * The words of a command that may name a file it reads, for the secrets rule: every word and the file after "<", but not
 * the pattern of grep, rg, findstr or Select-String, not jq's filter, nothing of ls, test, echo or git check-ignore,
 * ls-files and status (they name a file without reading it). A search's glob is read as the file it would match.
 */
export function readWords(w) {
  const prog = progName(w[0]);
  const rest = w.slice(1);
  const git = prog === 'git' ? gitSub(w) : null;
  if (NO_READ.has(prog) || (git && ['check-ignore', 'ls-files', 'status'].includes(git.sub))) return [...w.in];
  if (SEARCHES.has(prog) || git?.sub === 'grep') {
    const args = git ? git.args : rest;
    const out = [...w.in];
    let pattern = false;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (/^(-e|--regexp|-pattern)$/i.test(a)) { pattern = true; i++; continue; }
      if (/^(-f|--file|-path|-literalpath)$/i.test(a)) { if (args[i + 1] !== undefined) out.push(args[i + 1]); i++; continue; }
      if (/^(-g|--glob|--iglob|--include)$/.test(a)) { if (args[i + 1] !== undefined) out.push(globAsFile(args[i + 1])); i++; continue; }
      if (/^--(glob|iglob|include)=/.test(a)) { out.push(globAsFile(a.slice(a.indexOf('=') + 1))); continue; }
      if (/^(-A|-B|-C|-m|-d|-D|-t|-T|-j|-M|--max-count|--context|--after-context|--before-context|--type|--type-not|--threads|--max-columns)$/.test(a)) { i++; continue; }
      if (a.startsWith('-') || (prog === 'findstr' && a.startsWith('/'))) continue;
      if (!pattern) { pattern = true; continue; }
      out.push(a);
    }
    return out;
  }
  if (prog === 'jq' || prog === 'yq' || prog === 'gojq') {
    const out = [...w.in];
    let filter = false;
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i];
      if (/^--(arg|argjson|slurpfile|rawfile)$/.test(a)) { if (/file$/.test(a) && rest[i + 2] !== undefined) out.push(rest[i + 2]); i += 2; continue; }
      if (/^(--indent|-L)$/.test(a)) { i++; continue; }
      if (/^(-f|--from-file)$/.test(a)) { filter = true; if (rest[i + 1] !== undefined) out.push(rest[i + 1]); i++; continue; }
      if (a.startsWith('-')) continue;
      if (!filter) { filter = true; continue; }
      out.push(a);
    }
    return out;
  }
  return [...w, ...w.in];
}

/** An .npmrc by its file name. */
export const NPMRC = /^\.npmrc$/i;
/** An .npmrc line that holds a sign-in: _authToken, _auth or _password, alone or after a //<host>/: scope, or any //<host>/:_ key. */
export const NPMRC_TOKEN = /^\s*(\/\/[^\s=]*:)?_(authtoken|auth|password)\s*=|^\s*\/\/[^\s=]*:_/i;

/** Such a line whose whole value is an environment reference, ${NAME} (npm's own form for CI): it holds no credential. */
export const NPMRC_ENV = /=\s*\$\{[A-Za-z_][A-Za-z0-9_]*\}\s*$/;

/** An .npmrc named as a word of a command's text: after a blank, =, :, a quote, a slash or a shell mark, and ending there. */
export const NPMRC_WORD = /(^|[\s=:'"`\/\\<>|;&(])\.npmrc(?=$|[\s'"`;&|)<>])/i;

/**
 * Whether a command line that runs git names an .npmrc anywhere in its text: a pathspec, an option or its file
 * (-F, --template, --pathspec-from-file), a -c value (commit.template, include.path), an environment assignment
 * (GIT_CONFIG_VALUE_0=~/.npmrc, which the shell reader drops) or a redirect. Git may read the file there and print it,
 * so the whole command is refused, as before a12-fix2: no spelling of it is skipped (two skips each left a bypass). An
 * .npmrc that git stages without naming it (add -A, add ., commit -a) is judged by its diff's lines (diffSecretHits).
 */
export function gitNamesNpmrc(command, cmds) {
  return NPMRC_WORD.test(String(command ?? '')) && cmds.some((w) => progName(w[0]) === 'git');
}

/**
 * A file's name as a difference has it → the name itself, as git gives it with `-z` and takes it in a command. With a quote, a backslash, a tab, a line end or another control character in it
 * git puts the name in quotes and writes each of these with a backslash; so it does with every letter outside ASCII, byte by byte in numbers, unless it was started with core.quotePath=false.
 */
export function ownName(said) {
  const byte = (n) => `%${n.toString(16).padStart(2, '0')}`, signs = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13 };
  try { return said.includes('\\') ? decodeURIComponent(said.replace(/%/g, '%25').replace(/\\([0-7]{3}|.)/gs, (_, x) => byte(x.length === 3 ? parseInt(x, 8) & 255 : signs[x] ?? x.charCodeAt(0)))) : said; } catch { return said; }
}
/** The other way, for a name that the look writes into a difference itself. */
const asGit = (name) => name.replace(/[\u0000-\u001f\u007f"\\]/g, (c) => `\\${c.charCodeAt(0).toString(8).padStart(3, '0')}`);

/**
 * The secrets that a difference adds, as diffSecretHits counts them → [{ file, line, made, adds }]: `line` is the added line that holds one, '' where the file's name says it. Of such a one
 * `made` tells whether the file is new under this name, and `adds` holds the lines that are added to it, null where the difference shows none (a binary file, or a name alone).
 */
export function diffSecrets(diff) {
  const found = [];
  let npmrc = false, file = '', counted = '', made = false, one = null, inside = false;
  for (const line of String(diff ?? '').split(/\r?\n/)) {
    if (/^diff --(?:git|cc|combined) /.test(line)) { made = false; one = null; inside = false; }
    if (line.startsWith('diff --git ')) { npmrc = false; counted = ''; continue; }
    if (!inside) made ||= /^(?:new file mode |(?:rename|copy) to |--- \/dev\/null|Binary files \/dev\/null )/.test(line);
    if (one && line.startsWith('@@')) { inside = true; one.adds ??= []; }
    if (inside && line.startsWith('+')) one.adds.push(line);
    const hidden = /^Binary files .+ and "?b\/(.+?)"? differ$/.exec(line), named = hidden ?? /^\+\+\+ "?b\/(.+?)"?\s*$/.exec(line) ?? /^(?:rename|copy) to "?(.+?)"?$/.exec(line);
    if (named) {
      file = ownName(named[1].trim());
      npmrc = NPMRC.test(file.split('/').pop());
      if (file !== counted && (!npmrc || hidden) && secretFileKind(file)) { one = { file, line: '', made, adds: null }; found.push(one); counted = file; }
      continue;
    }
    if (line.startsWith('+') && !line.startsWith('+++') && (KEY_SHAPE.test(line) || (npmrc && NPMRC_TOKEN.test(line.slice(1)) && !NPMRC_ENV.test(line.slice(1))))) found.push({ file, line });
  }
  return found;
}

/**
 * A staged diff (`git diff --cached`) → how many secrets it adds, by what the plugin can see without engine/: a file
 * added or changed whose name is a secret, and an added line holding an AIsle key in its minted shape. Weaker than
 * engine/aisle/secrets.mjs, which the overseer runs before it merges (closed there); a count for the secrets rule's
 * state.scan when the project has no scan of its own (cl4a/wishes.md 2). An .npmrc counts by its added lines, not its
 * name: a project's often sets only registry= or engine-strict=, and one line in a token form (NPMRC_TOKEN) is a secret,
 * unless its value is only an environment reference (NPMRC_ENV). A name may stand in quotes there: ownName. Of a file that only
 * moved, and of one that git takes for a binary file (a .pfx, or what .gitattributes calls so), there is its name alone: in the second case
 * an .npmrc counts too, as nobody saw its lines.
 */
export const diffSecretHits = (diff) => diffSecrets(diff).length;

/**
 * The diff that every scan for secrets reads: the gate's (gate.mjs), the foreman's before it commits, and the acting guard's (acting.mjs, by
 * its copy in acting-shell.mjs). Its names stand in it the same way whatever the owner's settings for git say (other letters before them, or
 * none), and no program shows a file in its own way (`textconv`) or looks into a folder that has a git of its own, whose settings are the
 * worker's.
 */
export const SCAN_DIFF = Object.freeze(['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--find-renames', '--submodule=short', '--ignore-submodules=dirty', '--src-prefix=a/', '--dst-prefix=b/']);

/**
 * git's commands that put nothing from the disk into the next commit: they only look, or what they stage stands in git already (rm, mv, reset, a merge). Any other one in a
 * line with a commit may stage a file first (add, update-index, a name that the owner's settings give to a command).
 */
const GIT_LOOKS = new Set(`commit status diff log show rev-parse rev-list branch tag config remote fetch push ls-files ls-tree cat-file blame grep describe shortlog reflog check-ignore help version
  switch checkout restore reset rm mv stash worktree merge pull cherry-pick revert rebase am apply clean submodule sparse-checkout lfs init clone bisect notes gc maintenance prune fsck rerere archive bundle format-patch
  merge-base symbolic-ref for-each-ref show-ref show-branch name-rev ls-remote cherry range-diff diff-tree diff-index diff-files whatchanged count-objects check-attr verify-commit verify-tag var
  difftool send-email check-mailmap hash-object write-tree interpret-trailers`.split(/\s+/).concat(''));
/** An option of git commit whose value is the next word: by itself (-m), or at the end of a few letters (-am); "-mfirst" has it in itself. */
const COMMIT_VALUE = /^(?:-(?!-)[^mFCctuS]*[mFCct]|--(?:message|file|reuse-message|reedit-message|template|author|date|fixup|squash|trailer|cleanup))$/;
/** The options of git add, and of update-index, that leave its paths as they are; behind any other one (-i, --pathspec-from-file, --cacheinfo) nobody can tell what it takes. */
const ADD_OPTION = /^(?:-[AufvNnp]+|--(?:all|no-ignore-removal|update|renormalize|force|verbose|ignore-errors|ignore-missing|sparse|refresh|intent-to-add|dry-run|patch|chmod=[+-]x))$/;
const INDEX_OPTION = /^(?:-q|--(?:add|chmod=[+-]x|(?:really-)?refresh|ignore-missing|verbose|(?:no-)?(?:assume-unchanged|skip-worktree)))$/;

/** Whether git makes a commit out of what is staged: `commit`, or going on with a merge, a cherry-pick, a revert, a rebase or an am after a conflict. */
export const makesCommit = ({ sub, args }) => sub === 'commit' || (/^(?:merge|cherry-pick|revert|rebase|am)$/.test(sub) && args.includes('--continue'));

/**
 * A path that git gets as it stands in the line. Not one with a letter that the shell may turn into something else, and none of git's own ":" forms; what *, ? and [ ] stand for git finds by
 * itself. A letter that ends a word (& ; | < > ' " and a bracket) stands in one only where it was quoted, and there it is a letter like any other.
 */
const plainPath = (word) => word !== '' && !/^[~-]|^@(?![\w.-]+\/)|^\((?![^()]+\)\/)|[$`,^!:\u0000-\u001f]|%[^%]+%|\{.*\.\..*\}|[*?+@]\(/.test(word.replace(/^[A-Za-z]:(?=[\\/])/, ''));

/**
 * Whether a git command ends the merge, the pick or the rebase that a folder stands in: what the other side brought, where it is there or comes back, goes into the next commit as that one's own.
 * A checkout, a reset and a stash do it where they name no file, and a word with no dot in it may be a branch. (git switch does nothing there.)
 */
function endsMerge({ sub, args }) {
  const dash = args.indexOf('--'), words = positional(dash < 0 ? args : args.slice(0, dash)), file = (dash >= 0 && dash < args.length - 1) || words.length > 1 || words.some((w) => /\.|^:/.test(w));
  return args.some((a) => /^(?:--quit|--abort|--skip)$/.test(a)) || (sub === 'checkout' && args.some((a) => /^(?:-[bB]|--orphan)$/.test(a)))
    || (/^(?:checkout|reset)$/.test(sub) && !file && !args.some((a) => /^(?:-p|--patch|--ours|--theirs|--pathspec-from-file.*)$/.test(a))) || (sub === 'stash' && /^(?:push|save|-.*|)$/.test(args[0] ?? ''));
}

/**
 * What the commits in a line could take beside what is staged before the line runs → { takes, paths, ended }. `takes`: '' (nothing more), 'tracked' (-a, add -u: every changed file that
 * git knows) or 'disk' (every new one too: add -A, and a line whose files nobody can tell). `paths`: what it gives to add, or to commit itself, by name → { path, at, fresh, forced }:
 * the word, the place of its command in `cmds`, and whether git takes a new file there, and one that .gitignore names. `ended`: whether the line ends a merge before its first commit.
 */
export function commitTakes(cmds) {
  let takes = '', again = false, made = false, ended = false;
  const paths = [];
  cmds.forEach((cmd, at) => {
    // In the second reading of a line (`anew`) a comment's words stand there too; and what find runs on its files stands behind its -exec.
    again ||= !!cmd.anew;
    const end = again ? cmd.findIndex((a) => /^<?#/.test(a)) : -1, from = progName(cmd[0]) === 'find' ? cmd.findIndex((a) => /^-(?:exec|ok)(?:dir)?$/.test(a)) + 1 : 0;
    const w = cmd.slice(from, end < 0 ? cmd.length : end);
    if (progName(w[0]) !== 'git') return;
    const { sub, args } = gitSub(w), index = sub === 'update-index', adds = index || sub === 'add' || sub === 'stage';
    made ||= makesCommit({ sub, args });
    ended ||= !made && endsMerge({ sub, args });
    if (sub !== 'commit' && makesCommit({ sub, args })) return;
    if (!adds && sub !== 'commit') { if (!GIT_LOOKS.has(sub)) takes = 'disk'; return; }
    const named = [];
    let every = false, known = false, hunks = false, forced = false, dry = false, untold = from > 0;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (a === '--') { named.push(...args.slice(i + 1)); break; }
      if (!a.startsWith('-')) { named.push(a); continue; }
      if (adds) {
        untold ||= !(index ? INDEX_OPTION : ADD_OPTION).test(a);
        hunks ||= /^(?:-[^-]*p|--patch$)/.test(a);
        every ||= /^(?:-[^-]*A|--all$|--no-ignore-removal$)/.test(a);
        known ||= /^(?:-[^-]*u|--update$|--renormalize$)/.test(a);
        forced ||= /^(?:-[^-]*f|--force$)/.test(a) || (index && a === '--add');
        dry ||= /^(?:-[^-]*n|--dry-run$|--refresh$)/.test(a);
        continue;
      }
      known ||= /^--(?:all|patch)$/.test(a) || /^-(?!-)[^mFCctuS]*[ap]/.test(a);
      if (COMMIT_VALUE.test(a)) i++; else untold ||= /^--(?:interactive|pathspec-from-file)/.test(a);
    }
    if ((dry || (index && !named.length)) && !untold) return;
    // Parts of a file that git knows (-p), and what update-index is not told to add: never a new one.
    if (hunks || (index && !forced)) { every = false; known = true; }
    if (adds && every && forced && !named.length) paths.push({ path: ':/', at, fresh: true, forced });
    if (untold || (adds && !named.length && (every || !known)) || !named.every(plainPath)) takes = 'disk';
    else if (known && !named.length) takes ||= 'tracked';
    for (const path of untold ? [] : named) if (plainPath(path)) paths.push({ path, at, fresh: adds && (every || !known), forced });
  });
  return { takes, paths, ended };
}

/**
 * The rules that a line puts behind those of .gitignore before it does anything else, each written out: `echo <rule> >> .gitignore` or `printf '<rule>\n' >> .gitignore`, once or more, at its
 * start. None where the line holds more than that and git's own steps to a commit: then nobody can tell what stands in the file by the time of the commit.
 */
const IGNORES_FIRST = /^\s*(?:(?:echo\s+(?!\d*>)(?:"[^"$`\\!]+"|'[^'\\!]+'|[^-\s"'$`\\!|&;<>(){}*?[\]#~][^\s"'$`\\!|&;<>(){}*?[\]]*)|printf\s+(?:"(?:[^"$`\\!%]|\\n)*\\n"|'(?:[^'\\!%]|\\n)*\\n'))[ \t]*>>[ \t]*(?:\.\/)?\.gitignore[ \t]*(?:&&|;|\r?\n)\s*)+/;
export function ignoredFirst(command, cmds) {
  const writes = [...(IGNORES_FIRST.exec(command)?.[0] ?? '').matchAll(/(?:echo|printf)\s+(["']?)([^]+?)\1[ \t]*>>/g)].map((m) => m[2].split(/\\n|\r?\n/));
  // (`cat` by itself gives a commit its message.)
  const known = (w) => /^(?:echo|printf)$/.test(progName(w[0])) || (w.length === 1 && w[0] === 'cat') || (progName(w[0]) === 'git' && /^(?:add|stage|rm|status|diff|commit|push)$/.test(gitSub(w).sub));
  if (!cmds.every(known) || cmds.filter((w) => w.out?.some((o) => o !== '/dev/null')).length !== writes.length) return [];
  return writes.flat().filter((rule) => rule && !/^#|^\s|\s$/.test(rule));
}

/** A file for a refusal, in 40 letters: of a long path its end, where the name stands. */
export const fileSaid = (file) => cut(file.length > 40 ? `…${file.slice(-39)}` : file, 40);

/** Whether a command of the line that is none of git's names .gitignore. The look is made before the line runs, so what the line writes there may not count yet. */
export const namesIgnores = (command) => /(?:^|[;&|\n])(?!\s*git\b)[^;&|\n]*\.gitignore\b/.test(command);

/**
 * The folder that a git command runs in, each "-C" going on from the one before it, the first from `cwd`; null when the line does not tell it: the shell alone knows ("$W", "~/other"), or git is
 * pointed at one in another way: --git-dir, or a variable (`pointed`, POINTED of the line). (Of a pull no more than git's settings is asked.)
 */
export const POINTED = /\bGIT_(?:DIR|WORK_TREE|INDEX_FILE)\s*=/;
export function gitFolder({ sub, before }, cwd, pointed = false) {
  const into = before.filter((_, k) => before[k - 1] === '-C').map((a) => ['cd', a]);
  return (sub !== 'pull' && (pointed || before.some((a) => /^--(?:git-dir|work-tree)(?:=|$)/.test(a)))) || into.some(([, a]) => /^~|[$`]|%[^%]+%/.test(a)) ? null : withCwd([...into, []], { event: { cwd }, state: {} }).at(-1).cwd;
}

const MOVES = /^(?:cd|chdir|set-location|sl|pushd|popd|push-location|pop-location)$/;
const CD_STEP = /(^|&&|;|\n)[ \t]*(?:cd|chdir|set-location|sl)[ \t]+([^\s"'`$~%*?[\]{}()<>|&;\\-][^\s"'`$%*?[\]{}()<>|&;\\]*)[ \t\r]*(?=&&|;|\n|$)/gi;
/**
 * Whether each folder that a line goes into holds for all that stands behind it: every "cd" is a step of its own into a folder that is written out, and none up to the last one stands in a
 * part of the line that has a folder or a condition of its own. One that hangs on the command before it ("a && cd b") holds for what hangs on it in turn, so nothing else may stand behind.
 * `bare`: the line without what is quoted in it.
 */
function stepsLast(bare, cmds) {
  const steps = [...bare.matchAll(CD_STEP)], last = steps.at(-1), moves = cmds.filter((w) => MOVES.test(progName(w[0]))), hangs = steps.find((s) => s[1] === '&&');
  if (!last || steps.length !== moves.length || !moves.every((w, k) => w.length === 2 && (steps[k][2].includes('Q') || steps[k][2] === w[1]))) return false;
  const head = bare.slice(0, last.index + last[0].length);
  return !/["'`(){}\\]|<<|(?:^|[\s;&|])(?:if|then|else|elif|for|while|until|do|case|select|function|time|eval)(?=\s)/.test(head) && !/(?:^|\s)#/.test(bare)
    && !(hangs && /[;\n]|\|\|/.test(bare.slice(hangs.index + hangs[0].length).trimEnd()));
}

/**
 * Of each command of a line, whether the line tells the folder it runs in: nothing before it goes into another one, or only a "cd" at the very start does, into a folder that is written out, or
 * every "cd" of the line holds (stepsLast). Of any other (in a part of the line that has a folder of its own or runs beside the rest, in a pipe, on a condition, back to where it was) nobody can
 * tell where the shell stands behind it. Of none, where the line has git read its paths in a way of their own, or spells one in letters that the shell alone reads. A line that stands whole in
 * one pair of brackets is read as the line in them, and what a program is given to read (<<EOF) is no part of it.
 */
export function foldersTold(command, cmds) {
  if (/--(?:icase|glob|noglob|literal)-pathspecs|GIT_[A-Z]+_PATHSPECS|\bgit\s[^\n;&|]*\$'/.test(command.replace(/\s-[a-z]*m\s*\$'(?:[^'\\]|\\[^])*'/g, ''))) return cmds.map(() => false);
  if (!cmds.some((w) => MOVES.test(progName(w[0])))) return cmds.map(() => true);
  // Without the text that a program is given (<<EOF), and as one letter what the shell leaves as it is in quotes, or a message that `cat` gives.
  let bare = command.replace(/"\$\(cat <<-?[ \t]*(['"]?)(\w+)\1[ \t]*\r?\n[^]*?\n[ \t]*\2\s*\)"/g, 'Q').replace(/<<-?[ \t]*(['"]?)([A-Za-z_]\w*)\1([^\n]*)\n(?:[^]*?\n)?[ \t]*\2[ \t\r]*(?=\n|$)/g, '<Q$3')
    .replace(/"(?:[^"$`\\]|\\[^"$`\\])*"|'[^']*'/g, 'Q').replace(/\d*>&\d|&>/g, '>');
  // All of it in one pair of brackets is a line of its own; behind them may stand what neither stages nor goes into a folder.
  const own = /^\s*\(([^()]*)\)([^()]*)$/.exec(bare);
  if (own && !/\bgit\s+(?!push\b|status\b|log\b)|\b(?:cd|chdir|set-location|sl|pushd|popd|push-location|pop-location)\b/i.test(own[2])) bare = own[1];
  const plain = /^\s*(?:cd|chdir|set-location|sl)\s+(?:"[^"$`]+"|[^\s"'$`~*?[\]{}()<>|&;-][^\s"'$`*?[\]{}()<>|&;]*)\s*(?:&&|;|\n)/i.test(bare);
  const beside = /[^\s&;|{(=][ \t]*&(?!&)/.test(bare), last = !beside && stepsLast(bare, cmds);
  let from = 0, moves = 0, first = false;
  return cmds.map((w, at) => {
    if (w.anew) { from = at; moves = 0; }
    const told = !moves || last || (moves === 1 && first && plain && !beside);
    if (MOVES.test(progName(w[0]))) first = ++moves === 1 && at === from;
    return told;
  });
}

/** A new file as git shows one in a difference: its name, and its lines as added ones; of a binary one (to git: a zero byte in the first 8,000) its name alone. */
export const asNewFile = (name, text) => `diff --git a/${asGit(name)} b/${asGit(name)}\n${text.slice(0, 8000).includes('\0') ? `Binary files /dev/null and b/${asGit(name)} differ` : `+++ b/${asGit(name)}\n${text.split(/\r?\n/).map((l) => `+${l}`).join('\n')}`}\n`;

/**
 * When the look at what a commit would take has to be done, in milliseconds from its start; how much text one answer holds (the app gives a hook no more of what a program writes),
 * how much of a new file is read at once, and how much of all new files together. hooks.json ends the worker's gate itself after 30 seconds, and then the commit would go through
 * with nobody having looked: on a busy computer the shell before that program and the words after the look take seconds of their own.
 */
export const LOOK_MS = 15_000, MARK_MS = 3_000, SAID_BYTES = 4 * 1024 * 1024, PIECE_BYTES = 256 * 1024, LOOK_BYTES = 64 * 1024 * 1024;
/** The lines that KEY_SHAPE and NPMRC_TOKEN find, and a few more, as a pattern of git's own. */
const KEY_LINES = '(aisle_|aisle-at_|aisle-rt_|aisle-ac_|watch_|inv_)[[:alnum:]_-]{16,64}[.][[:alnum:]_-]{43}|^[^[:alnum:]_/]*(//[^[:space:]=]*:)?_([Aa][Uu][Tt][Hh]([Tt][Oo][Kk][Ee][Nn])?|[Pp][Aa][Ss][Ss][Ww][Oo][Rr][Dd])[[:space:]]*=|^[^[:alnum:]_/]*//[^[:space:]=]*:_';

/**
 * The one look at what a commit would take, for both guards. It yields what it wants to know, and the guard that runs it answers by its own hands (gate.mjs by node, acting.mjs by the app):
 *   { git }               git's words → { code, out }, or { much } when it said more than SAID_BYTES
 *   { head }              the commit that stands under this name in the folder's own git (MERGE_HEAD) → { code: 0, out }, or another code when there is none
 *   { file, from, size }  a piece of a file, named from the top of the folder → { code: 0, out }, with '' behind its end, or another code when nobody can read it
 * Each may be { late } as well, once LOOK_MS are over, or {} when it could not be asked. One with `brief` has MARK_MS more: it is a short one, asked only when something was found, and which
 * step a refusal names hangs on it. `commit`: whether a commit is made in this folder, `takes`, `paths` and `ended`: commitTakes',
 * `ignored`: ignoredFirst's rules. It is made once, before the line runs.
 * → { hits, at, merge }: so many secrets in the staged change, the first of them in the file `at`; `merge`: what git stands in the middle of ('merge', 'cherry-pick', 'revert', 'rebase'), or
 * false. With `more` they are in what the line itself stages or names. `mine`: git's own step does not touch that file (asked with `more`, and of a key that is staged, where it may be `unsure` too). `first`: there is no commit yet. { hits: 0 }; { unfinished }: it was too much for the time, or with `much` too much text to read; undefined: git itself could not say.
 */
export function* lookSteps({ commit = true, takes = '', paths = [], ended = false, ignored = [] }) {
  let late = false, much = false, sure = true, sides = null, merge = false, theirs = [];
  const said = (a) => {
    if (a.late) late = true; else if (a.much) much = true; else if (a.code !== 0) sure = false; else return a.out;
    return null;
  };
  // Of a file that this side took away and the other one changed git says no more than that it is unmerged. Beside the last commit it is a new one.
  function* apart(names) {
    let text = '';
    for (let i = 0; i < names.length; i += 100) text += `${said(yield { git: [...SCAN_DIFF, 'HEAD', '--', ...names.slice(i, i + 100).map((f) => `:(top,literal)${f}`)] }) ?? ''}\n`;
    return text;
  }
  const each = (text) => { const once = new Map(); for (const x of diffSecrets(text)) { const id = `${x.file}\n${x.line}`; if (!once.has(id)) once.set(id, x); } return [...once.values()]; };
  // The secrets in a difference, or null. One that is too long for one answer is told by its files' names, and by those of its files where a changed line may hold a secret.
  function* differs(...args) {
    const whole = yield { git: [...SCAN_DIFF, ...args] }, disk = !args.length || args[0] === '--';
    if (!whole.much) {
      const out = said(whole), alone = out && disk ? [...out.matchAll(/^\* Unmerged path (.+)$/gm)].map((m) => m[1]) : [];
      return out === null ? null : alone.length ? each(`${out}\n${yield* apart(alone)}`) : diffSecrets(out);
    }
    const names = said(yield { git: [...SCAN_DIFF, '--numstat', '-z', '--diff-filter=d', ...args] })?.split('\0') ?? [];
    const own = [];
    let text = '', odd = false;
    for (let i = 0; i < names.length; i++) {
      const [, more, less, name] = /^(\S+)\t(\S+)\t([^]*)$/.exec(names[i]) ?? [];
      const file = name || names[i += more ? 2 : 0];
      if (more && (!name || `${more}${less}` !== '00')) { text += asNewFile(file, more === '-' ? '\0' : ''); if (secretFileKind(file)) own.push(`:(top,literal)${file}`); } else odd ||= Boolean(more && disk);
    }
    // One with no line of its own in the count is unmerged, or has only a new mode.
    if (odd) text = `${yield* apart([...new Set(said(yield { git: ['diff', '--name-only', '-z', '--diff-filter=U', ...args] })?.split('\0').filter(Boolean) ?? [])])}${text}`;
    // Of the files whose name says it, the difference itself: which of their lines are new is asked below (fresh).
    const dash = args.indexOf('--'), alone = own.length && own.length < 100 ? yield { git: [...SCAN_DIFF, ...(dash < 0 ? args : args.slice(0, dash)), '--', ...own] } : {};
    if (alone.code === 0) text = `${alone.out}\n${text}`;
    let a = yield { git: [...SCAN_DIFF, '-U0', `-G${KEY_LINES}`, ...args] };
    // Such a line in a file as long as that: of this file the lines of that kind that stand in it now.
    if (a.much) {
      const files = said(yield { git: [...SCAN_DIFF, '--name-only', '-z', `-G${KEY_LINES}`, ...args] })?.split('\0', 61).filter(Boolean) ?? [];
      much ||= files.length > 60;
      if (files.length) a = yield { git: ['grep', ...(args[0] === '--cached' ? ['--cached'] : []), '-I', '-z', '--full-name', '--no-line-number', '--no-column', '-E', '-e', KEY_LINES, '--', ...files.map((f) => `:(top,literal)${f}`)] };
      if (a.code === 0) a.out = [...a.out.matchAll(/([^\0]+)\0([^\n]*)\n?/g)].map(([, f, l]) => `+++ b/${asGit(f)}\n+${l}\n`).join('');
      else if (a.code === 1) a = { code: 0, out: '' };
    }
    const lines = said(a), found = each(`${text}${lines ?? ''}`);
    return found.length || lines !== null ? found : null;
  }
  // An added line without the marks before it: git puts two there in a file that is still in conflict.
  const bare = (line) => line.replace(/^[+ ]+/, '');
  // (`blind`: git was asked for one of its marks and gave no answer, which is not the answer that there is none.)
  let blind = false;
  const head = function* (name) { const a = yield { head: name, brief: true }; blind ||= a.code !== 0 && a.code !== 1; return a.code === 0 ? a.out.trim() : ''; };
  const within = function* (one, tip) { return Boolean(one && tip) && (yield { git: ['merge-base', '--is-ancestor', one, tip], brief: true }).code === 0; };
  // A name that git keeps in its folder and that is none of its own: in a linked worktree it is found by that one's name.
  function* kept(name) {
    const at = yield* head(name);
    if (at) return at;
    const own = /[\\/](worktrees[\\/][^\\/]+)$/.exec((yield { git: ['rev-parse', '--git-dir'], brief: true }).out?.trim() ?? '')?.[1];
    return own ? yield* head(`${own}/${name}`) : '';
  }
  // What git stands in the middle of: the commits whose content counts as held already (`sides`), its name for the refusal (`merge`), and git's words for what the other side changed (`theirs`).
  function* where() {
    if (sides) return;
    sides = [];
    const other = yield* head('MERGE_HEAD'), picked = yield* head('CHERRY_PICK_HEAD'), undone = yield* head('REVERT_HEAD'), stop = yield* head('REBASE_HEAD');
    // REBASE_HEAD stays behind when a rebase is over, and where git stops to have a commit changed it names that very one. The commit of a rebase is still to be made only while its folder is
    // there, and AUTO_MERGE, which git writes at a conflict and takes away with the next commit, reset or change of branch.
    // At a stop to have a commit changed git keeps that one in `amend`; there AUTO_MERGE may be of a stash that came back. A fixup or squash in conflict has `amend` too, but it is still to be made:
    // there git also keeps, in `rewritten-pending`, the commit that it goes into.
    const tree = stop ? yield* head('AUTO_MERGE') : '', tip = tree && (!(yield* kept('rebase-merge/amend')) || (yield* kept('rebase-merge/rewritten-pending'))) ? (yield* kept('rebase-merge/orig-head')) || (yield* kept('rebase-apply/orig-head')) : '', again = tip && stop;
    merge = other ? 'merge' : again ? 'rebase' : picked ? 'cherry-pick' : undone ? 'revert' : false;
    theirs = other ? [`HEAD...${other}`] : again ? [`${again}^`, again] : picked ? [`${picked}^`, picked] : [undone, `${undone}^`];
    if (ended) return;
    if (other) sides.push(other);
    // Where that commit was made by hand and a stash came back behind it, AUTO_MERGE is of the stash. So what that commit held has to stand in AUTO_MERGE, too (fresh).
    if (yield* within(again, tip)) sides.push([again, tree], yield* head('HEAD'));
    if (yield* within(picked, 'HEAD')) sides.push(picked);
    if (yield* within(undone, 'HEAD')) sides.push(`${undone}^`);
  }
  // Those of `found` that are new. What the other side of a merge brings is not: with this commit it becomes the branch's own history, and left out here, it would go there too. Nor is what a
  // commit of the branch itself held that is gone through again (a rebase, a cherry-pick, a revert). A commit that is picked from another branch brings what it holds here for the first time.
  // A file that counts by its name is not new either where one of the sides has it under this name and each of its lines stands in one of them: git put them together so.
  function* fresh(found, ...args) {
    if (!found?.length) return found ?? [];
    yield* where();
    const at = args[0] === '--cached' ? 1 : 0, safe = [late, much, sure];
    for (const side of sides) {
      const all = [];
      for (const one of [].concat(side)) {
        [late, much, sure] = [false, false, true];
        let there = one && found.length ? yield* differs(...args.slice(0, at), one, ...args.slice(at)) : null;
        // (Not what was in conflict or still is: of a film or a key file that both changed, git keeps ours in there.)
        if (there?.length && all.length) { const tried = new Set((yield { git: ['ls-files', '-u', '--resolve-undo', '--full-name', '-z', '--', ':/'], brief: true }).out?.split('\0').map((l) => l.slice(l.indexOf('\t') + 1))); there = there.filter((o) => !tried.has(o.file)); }
        // Only a whole answer takes one away: what half a one leaves out would count as held there.
        all.push(there && !late && !much && sure ? there : null);
      }
      if (all.every(Boolean)) found = found.flatMap((x) => {
        const left = all.flatMap((there) => {
          const y = there.find((o) => x.file === o.file && bare(x.line) === bare(o.line));
          if (!y || x.line || !x.adds || !y.adds || (x.made && y.made)) return y ? [x] : [];
          const lines = new Set(y.adds.map(bare)), adds = x.adds.filter((l) => bare(l).trim() && lines.has(bare(l)));
          return adds.length ? [{ ...x, adds }] : [];
        });
        return left.length > 1 && left[0].adds ? [{ ...x, adds: [...new Set(left.flatMap((y) => y.adds))] }] : left.slice(0, 1);
      });
    }
    // A side that git cannot say anything of takes nothing away, and is no reason to stop by itself.
    [late, much, sure] = safe;
    return found;
  }
  // How a file that is staged with a key in it stands to what git is in the middle of, by what git's own answers show. 'theirs': git wrote it itself at this stop, so nothing of our own that was not
  // saved stood in it. 'mine': nothing in it is of the other side; unstaged by its name it is whole on the disk, and all that they brought is still in the commit. '' where neither is shown:
  // AUTO_MERGE, what git made at a stop, may be of an earlier one, as some ways to merge write none; a file that .gitattributes keeps from being merged stands in it as in HEAD; one of theirs that is
  // staged no more was perhaps moved by hand, to this very name; a name like [id].js fits others too; of a file that is gone from the disk git's index has the only copy.
  function* stands(file) {
    const names = function* (...args) { const a = yield { git: ['diff', '--name-only', '--no-renames', '-z', ...args, '--'], brief: true }; return a.code === 0 ? new Set(a.out.split('\0').filter(Boolean)) : null; };
    const tree = yield* head('AUTO_MERGE'), now = (yield* head('HEAD')) || 'HEAD', changed = yield* names(...theirs), made = tree && (yield* names(now, tree));
    if (!changed || !made || ![...changed].some((f) => made.has(f))) return '';
    if (changed.has(file) || made.has(file)) return changed.has(file) && made.has(file) ? 'theirs' : '';
    const gone = yield* names('--cached', '--diff-filter=D', tree);
    if (!gone || [...gone].some((f) => made.has(f))) return '';
    // What the step takes in, asked as the step names it: this file alone. A rebase does not go on beside a change of a file that git holds, so there it has to be a new one.
    const step = (yield { git: ['diff', '--cached', '--name-status', '--no-renames', '-z', now, '--', `:(top)${file}`], brief: true }).out;
    return (step === `A\0${file}\0` || (merge !== 'rebase' && step === `M\0${file}\0`)) && (yield { file, from: 0, size: 1, brief: true }).code === 0 ? 'mine' : '';
  }
  // The answer on `hits`: `mine` where what git stands in the middle of does not touch the first of them, `unsure` where nobody can tell that of a staged one, `first` where there is no commit yet.
  function* told(hits, more) {
    yield* where();
    const said = { hits: hits.length, ...(more ? { more } : {}), at: hits[0].file, merge };
    // Nobody can tell whether git stands in the middle of something: then no step is named that would drop what another side brought.
    if (blind && !merge) return { ...said, merge: 'merge', unsure: true };
    if (merge && more) { const a = yield { git: ['diff', '--name-only', ...theirs, '--', `:(top,literal)${said.at}`], brief: true }; if (a.code === 0 && !a.out.trim()) said.mine = true; }
    if (merge && !more && hits[0].line) { const how = yield* stands(said.at); if (how !== 'theirs') said[how ? 'mine' : 'unsure'] = true; }
    if (!merge && !more && (yield { git: ['rev-parse', '-q', '--verify', 'HEAD'], brief: true }).code === 1) said.first = true;
    return said;
  }
  if (commit) {
    const hits = yield* fresh(yield* differs('--cached'), '--cached');
    if (hits.length) return yield* told(hits);
    if (!sure) return undefined;
  }
  // More names than a command holds: all of the disk is looked at.
  if ([...new Set(paths.map((p) => p.path))].join('   ').length > 16_000) { takes = 'disk'; paths = paths.some((p) => p.forced) ? [{ path: ':/', fresh: true, forced: true }] : []; }
  const named = takes ? [] : [...new Set(paths.map((p) => p.path))], hits = [];
  if (takes || named.length) hits.push(...yield* fresh(yield* differs(...(takes ? [] : ['--', ...named])), ...(takes ? [] : ['--', ...named])));
  // The line's own rules count where that .gitignore is the one at the top, where its last line has an end (else the first of them becomes a part of that one), and where no .gitignore
  // further down takes a file back in.
  if (ignored.length) {
    const file = yield { file: '.gitignore', from: 0, size: PIECE_BYTES }, down = yield { git: ['rev-parse', '--show-prefix'] };
    const back = yield { git: ['grep', '--untracked', '-q', '-G', '-e', '^!', '--', ':(glob)*/**/.gitignore'] };
    if (down.code !== 0 || down.out.trim() || back.code !== 1 || !/^(?:[^\0]*\n)?$/.test(file.code === 0 ? file.out : '')) ignored = [];
  }
  const news = new Set(), some = (forced) => [...new Set(paths.filter((p) => p.fresh && p.forced === forced).map((p) => p.path))];
  for (const [where, ...left] of [[takes === 'disk' ? [':/'] : some(false), '--exclude-standard', ...ignored.flatMap((rule) => ['-x', rule])], [some(true)]]) {
    for (const name of (where.length && said(yield { git: ['ls-files', '--others', ...left, '--full-name', '-z', '--', ...where] }) || '').split('\0')) {
      // A folder with a git of its own (its name ends in a slash) goes into a commit as one number.
      if (name && !name.endsWith('/')) news.add(name);
    }
  }
  let bytes = 0;
  for (const file of news) {
    // A film or a picture: git calls a file with a zero byte in its first 8,000 a binary one, and of that its name is all there is to look at. Any other is read piece by piece, a line that
    // two pieces share with the second one. One that is gone by now, or that nobody may read, counts by its name all the same.
    const npmrc = NPMRC.test(file.split('/').pop());
    for (let from = 0, rest = '', was = null, end = false; !end; from += PIECE_BYTES) {
      const a = bytes > LOOK_BYTES ? { much: true } : yield { file, from, size: PIECE_BYTES }, text = a.code === 0 ? a.out : '';
      late ||= !!a.late; much ||= !!a.much;
      // The same text once more: the file repeats itself, or the app knows no pieces and gives it whole each time.
      if (from && text === was && (yield { file, from: 0, size: 1 }).out?.length !== 1) break;
      was = text;
      const binary = !from && text.slice(0, 8000).includes('\0');
      // Its end: a letter takes three bytes at most.
      end = binary || 3 * text.length < PIECE_BYTES || text.length > PIECE_BYTES;
      if (!binary) bytes += text.length;
      const lines = `${rest}${text}`.split('\n');
      rest = end ? '' : lines.pop();
      if (rest.length > 1000) { lines.push(rest); rest = rest.slice(-1000); }
      const piece = lines.join('\n');
      hits.push(...diffSecrets(asNewFile(file, binary ? text : npmrc || KEY_SHAPE.test(piece) ? piece : '')).filter((x) => !from || x.line));
    }
  }
  if (hits.length) return yield* told(hits, true);
  return much ? { unfinished: true, much } : late ? { unfinished: true } : sure ? { hits: 0 } : undefined;
}

/**
 * The rules, in aisle/GATE.md's order. Each: key, name (in the refusal), gateName (its GATE.md name), line (its line in
 * AO's aisle/GATE.md, pinned by a test), event and tools (where it is meant to run), mode ('closed' or 'open'), waits (the
 * cl1 fact its wiring rests on, beyond "a claude -p run loads the plugin's hooks"), read and value (its GATE.md value and
 * default), and check(ctx) → { decision, message }, where ctx also holds limit (the value), line, id and say(fact, limit,
 * step) for a refusal.
 */
export const RULES = Object.freeze([
  {
    key: 'workers', name: 'workers', gateName: 'workers per machine', line: 7, read: 'number', value: 3,
    event: 'none: the foreman, before it starts a worker', tools: null, mode: 'closed', waits: '',
    check: ({ state, limit, say }) => {
      const n = need(state.running, 'the workers running on this machine');
      return n >= limit ? say(`this machine already runs ${n} worker${n === 1 ? '' : 's'}`, `at most ${limit} per machine`, 'leave the job queued; the next free slot takes it') : ALLOW;
    },
  },
  {
    key: 'turns', name: 'turns', gateName: 'turns per job', line: 8, read: 'number', value: GATE_CAPS.turns,
    event: 'none: --max-turns on the claude -p call; this answers the same question from a count', tools: null, mode: 'closed', waits: '',
    check: ({ state, job, gate, id, say }) => {
      const cap = jobCaps(job, gate).turns;
      const n = need(state.turns, `job ${id}'s turns`);
      return n >= cap ? say(`job ${id} has taken ${n} turns`, `cap ${cap} turns`, SAVE) : ALLOW;
    },
  },
  {
    key: 'minutes', name: 'minutes', gateName: 'minutes per job', line: 9, read: 'number', value: GATE_CAPS.minutes,
    event: 'none: the foreman\'s timer', tools: null, mode: 'closed', waits: '',
    check: ({ state, job, gate, id, say }) => {
      const cap = jobCaps(job, gate).minutes;
      const n = need(state.minutes, `job ${id}'s minutes`);
      return n >= cap ? say(`job ${id} has run ${Math.floor(n)} minutes`, `cap ${cap} minutes`, 'end now; the foreman commits what is on disk as unfinished') : ALLOW;
    },
  },
  {
    key: 'batchHours', name: 'batch hours', gateName: 'hours per batch', line: 10, read: 'number', value: 4,
    event: 'none: the foreman, before it starts a worker', tools: null, mode: 'closed', waits: '',
    check: ({ state, limit, say }) => {
      const h = need(state.batchHours, 'the batch\'s hours');
      return h >= limit ? say(`the batch has run ${Math.round(h * 10) / 10} hours`, `at most ${limit} hours per batch`, 'start nothing new until the keeper has checked every Done: line') : ALLOW;
    },
  },
  {
    key: 'tokens', name: 'budget', gateName: 'tokens per job', line: 11, read: 'tokens', value: Object.freeze({ context: 170000000, output: 480000 }),
    event: 'PreToolUse', tools: '*', mode: 'closed', waits: 'the hook\'s median milliseconds',
    check: (ctx) => {
      const { state, limit, id, say } = ctx;
      if (isSaveStep(ctx)) return ALLOW;
      if (state.tokensError) return say(`the gate cannot count your tokens (${cut(state.tokensError, 60)})`, 'fail-closed', `stop: ${SAVE}`);
      const t = state.tokens;
      if (!t || typeof t.context !== 'number' || typeof t.output !== 'number') return say('the gate cannot count your tokens (no count was given)', 'fail-closed', `stop: ${SAVE}`);
      if (t.context >= limit.context) return say(`job ${id} has used about ${commas(t.context)} context tokens`, `cap ${commas(limit.context)}`, SAVE);
      if (t.output >= limit.output) return say(`job ${id} has written about ${commas(t.output)} output tokens`, `cap ${commas(limit.output)}`, SAVE);
      return ALLOW;
    },
  },
  {
    key: 'dollars', name: 'dollars', gateName: 'dollars per job', line: 13, read: 'dollars', value: null,
    event: 'PreToolUse', tools: '*', mode: 'closed', waits: 'the rate, from the price page',
    check: (ctx) => {
      const { state, limit, gate, id, say } = ctx;
      const price = valueOf('price', gate);
      if (limit == null || price == null) return ALLOW;
      if (isSaveStep(ctx)) return ALLOW;
      const t = state.tokens;
      if (state.tokensError || !t || typeof t.context !== 'number' || typeof t.output !== 'number') return say('the gate cannot count your tokens, so not your dollars either', 'fail-closed', `stop: ${SAVE}`);
      const d = dollarsOf(t, price);
      return d >= limit ? say(`job ${id} has used about $${d.toFixed(2)} by list price, an estimate`, `cap $${limit}`, SAVE) : ALLOW;
    },
  },
  {
    key: 'batchDollars', name: 'batch dollars', gateName: 'dollars per batch', line: 14, read: 'dollars', value: null,
    event: 'none: the foreman, before it starts a worker', tools: null, mode: 'closed', waits: 'the rate, from the price page',
    check: ({ state, limit, gate, say }) => {
      if (limit == null || valueOf('price', gate) == null) return ALLOW;
      const d = need(state.batchDollars, 'the batch\'s dollars');
      return d >= limit ? say(`the batch has used about $${d.toFixed(2)} by list price, an estimate`, `cap $${limit} per batch`, 'start nothing new in this batch') : ALLOW;
    },
  },
  {
    key: 'fanout', name: 'fan-out', gateName: 'subagent depth', line: 15, read: 'depth', value: Object.freeze({ depth: 1, alive: 3 }),
    // "Task" is the same tool's name in older Claude Code (review R8).
    event: 'PreToolUse', tools: ['Agent', 'Task'], mode: 'closed', waits: 'a PreToolUse Agent matcher can deny a spawn',
    check: ({ event, state, limit, id, say }) => {
      if (limit.depth === 0) return say(`job ${id} may start no subagent`, 'depth 0', 'do the lookup yourself');
      if (event.agent_id && limit.depth <= 1) return say(`a subagent of ${id} may not start a subagent`, `depth ${limit.depth}`, 'do the lookup yourself');
      const n = need(state.subagentsAlive, `job ${id}'s running subagents`);
      return n >= limit.alive ? say(`job ${id} already has ${n} subagents running`, `at most ${limit.alive} alive`, 'wait for one to return, or do the lookup yourself') : ALLOW;
    },
  },
  {
    key: 'workflows', name: 'workflows', gateName: 'workflows in a worker', line: 16, read: 'number', value: 0,
    event: 'PreToolUse', tools: ['Workflow'], mode: 'closed', waits: 'a PreToolUse Workflow matcher can deny a run',
    check: ({ state, limit, id, say }) => {
      if (limit === 0) return say(`job ${id} may start no workflow`, 'workflows in a worker: 0', 'do the steps yourself, one at a time');
      const n = need(state.workflows, `job ${id}'s workflows`);
      return n >= limit ? say(`job ${id} has already started ${n} workflow${n === 1 ? '' : 's'}`, `at most ${limit}`, 'do the steps yourself, one at a time') : ALLOW;
    },
  },
  {
    key: 'newWork', name: 'new branch or app', gateName: 'new branch, worktree, session, app', line: 17, read: 'text', value: 'none beyond the job\'s owns',
    event: 'PreToolUse', tools: [...SHELL_TOOLS], mode: 'open', waits: '',
    check: (ctx) => {
      const { event, id, say } = ctx;
      const what = newWorkIn(shellCommands(event.tool_input?.command, { powershell: event.tool_name === 'PowerShell' }), ctx);
      return what ? say(what, 'none beyond the job\'s owns', 'stay in this branch and worktree, in your owns; for more, write "Need: <what> <why>" in RESUME.md') : ALLOW;
    },
  },
  {
    key: 'scope', name: 'scope', gateName: 'edits outside owns', line: 18, read: 'text', value: 'deny',
    event: 'PreToolUse', tools: ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'], mode: 'open', waits: '',
    check: (ctx) => {
      const { event, state, job, id, say } = ctx;
      const full = toolPath(event);
      if (!String(full).trim()) throw new Error('the call names no file');
      const at = placePath(full, { root: rootOf(ctx), cwd: event.cwd });
      const step = (p) => `write "Need: ${id} ${cut(p, 40)} <why>" in RESUME.md and go on without it; the keeper decides`;
      if (!at.inside) {
        // The temp folders the caller names (a worker's scratch files) are no app beside the job's.
        if ((state.tempDirs || []).some((d) => { try { return placePath(full, { root: d, cwd: event.cwd }).inside; } catch { return false; } })) return ALLOW;
        return say(`${cut(full, 90)} is outside job ${id}'s worktree`, `owns: ${cut(ownsText(job), 70)}`, step(full));
      }
      if (at.rel === 'RESUME.md') return ALLOW;
      const s = job.scope;
      if (!s.set) throw new Error(`job ${id} has no owns on its plan line, so the gate cannot scope it`);
      const rel = typeof state.onDisk === 'string' ? state.onDisk : at.rel;   // "docs/readme.md" may open the README.md that stands there
      if (owned(rel, s.paths, at.windows)) return ALLOW;
      if (s.mission) {
        if (!Array.isArray(state.missionOwns)) throw new Error(`job ${id}'s owns are in its mission file, which was not read`);
        if (owned(rel, state.missionOwns, at.windows)) return ALLOW;
      }
      const extra = s.mission ? state.missionOwns : [];
      return say(`${onlyPath(at.rel, full)}${rel === at.rel ? '' : ` is ${cut(rel, 60)} on this disk, which`} is not in job ${id}'s owns`, cut(ownsText(job, extra), 90), step(rel));
    },
  },
  {
    key: 'push', name: 'push or deploy', gateName: 'push, deploy, publish, install global', line: 19, read: 'text', value: 'deny in a worker',
    event: 'PreToolUse', tools: [...SHELL_TOOLS], mode: 'open', waits: '',
    check: ({ event, say }) => {
      const hit = pushIn(shellCommands(event.tool_input?.command, { powershell: event.tool_name === 'PowerShell' }));
      return hit ? say(hit.what, 'deny in a worker', hit.step) : ALLOW;
    },
  },
  {
    key: 'secrets', name: 'secrets', gateName: 'secrets', line: 20, read: 'text', value: 'no read of .env, key files, .claude.json, .credentials.json, .git-credentials, .netrc, .npmrc, .pypirc or the AWS, GitHub, Docker, Kubernetes and Google Cloud sign-ins; no aisle_, watch_ or inv_ key in a command; no commit with one (an .npmrc named in a git command is refused; one staged by -A or -a counts only when an added line carries a token)',
    event: 'PreToolUse', tools: ['Read', 'Grep', ...SHELL_TOOLS], mode: 'open', waits: '',
    check: ({ event, state, say }) => {
      const step = 'work without it; if the job needs the value, write "Need: <job> <what> <why>" in RESUME.md';
      if (READ_TOOLS.has(event.tool_name)) {
        const p = toolPath(event);
        const kind = p ? secretFileKind(cutEnd(String(p), '\\/')) : '';
        if (kind) return say(`${cut(String(p).split(/[\\/]/).pop(), 40)} is ${kind}`, 'no read of a secret', step);
        const glob = String(event.tool_input?.glob ?? '');
        const gkind = glob ? secretFileKind(globAsFile(glob)) : '';
        if (gkind) return say(`the search reads ${gkind} (${cut(glob, 30)})`, 'no read of a secret', step);
        return ALLOW;
      }
      const command = String(event.tool_input?.command ?? '');
      if (KEY_SHAPE.test(command)) return say('the command holds an AIsle key', 'no key in a command', 'take the key out of the command; the program reads it from where it is kept');
      const cmds = shellCommands(command, { powershell: event.tool_name === 'PowerShell' });
      // An .npmrc named anywhere in a git command, an environment assignment included (gitNamesNpmrc).
      if (gitNamesNpmrc(command, cmds)) return say(`the command names .npmrc, ${secretFileKind('.npmrc')}`, 'no read of a secret', step);
      for (const w of cmds) {
        for (const word of readWords(w)) {
          for (const part of word.split('=')) {
            // A file name holds no blank here, so a commit message that ends in ".key" is not taken for a key file.
            if (/\s/.test(cutEnd(part, '\\/').split(/[\\/]/).pop())) continue;
            const kind = secretFileKind(cutEnd(part, '\\/'));
            if (kind) return say(`the command names ${cut(part.split(/[\\/]/).pop(), 40)}, ${kind}`, 'no read of a secret', step);
          }
        }
      }
      if (cmds.some((w) => progName(w[0]) === 'git' && makesCommit(gitSub(w)))) {
        if (state.scan?.moved) return say('the .git of this folder is not the one the foreman made it with', 'a commit in the job\'s own git alone', 'put the file .git back as it was, or end: the foreman saves what is on the disk');
        const apart = 'stage the other files by name (git add <files>), and commit in a command of its own';
        if (state.scan?.much) return say('what this commit would take is too much text to look through for secrets', 'no commit that nobody looked through', 'stage some files by name (git add <files>), commit them in a command of its own, then the rest');
        if (state.scan?.unfinished) return say('what this commit would take could not be looked through for secrets in 15 seconds', 'no commit that nobody looked through', `try again, or ${apart.replace('the other', 'some')}`);
        const hits = state.scan?.hits;
        if (typeof hits !== 'number') throw new Error('the secret scan of the staged change gave no count');
        const { more, at, merge, mine, unsure, first: none } = state.scan, found = `the secret scan found ${hits} secret${hits === 1 ? '' : 's'}`, first = hits === 1 ? '' : 'the first in ', name = fileSaid(at ?? '');
        if (hits > 0 && more && (!merge || mine)) return say(`${found}${name && `${first ? `, ${first}` : ' in '}${name}`}, and this command stages or names files itself`, 'no commit with a secret', merge ? 'stage by name only the files you solve (git add <files>); then go on'
          : namesIgnores(command) ? 'write .gitignore in an earlier command, or stage the others by name (git add <files>)' : apart);
        // In the middle of a merge, a cherry-pick, a revert or a rebase nothing is unstaged: what the other side brought would be left out of the commit, and nobody would be told. But for a key in a
        // file that git's own step left alone (`mine`): that file alone, by its name. Where nobody can tell whose the file is (`unsure`), neither is it unstaged nor is anything cut out of it.
        if (hits > 0 && merge && (unsure || secretFileKind(at ?? ''))) return say(`${hits} secret${hits === 1 ? '' : 's'} in ${more ? 'what this command stages' : 'the staged change'} (${first}${name})`, 'taken out by hand, the other side\'s work can be lost',
          `leave the ${merge} as it is; write "Need: <job> <what> <why>" in RESUME.md`);
        if (hits > 0) return say(`${found} in ${more ? 'what this command stages' : 'the staged change'}${name && ` (${first}${name})`}`, 'no commit with a secret', merge ? (mine ? 'unstage that file (git restore --staged <file>) in a command of its own; then go on' : 'take it out and stage that file again; then go on')
          : `take it out, or unstage all (git ${none ? 'read-tree --empty' : 'restore --staged :/'}) and stage the others by name; then commit`);
      }
      return ALLOW;
    },
  },
  {
    key: 'night', name: 'night', gateName: 'night', line: 21, read: 'night', value: Object.freeze({ yes: false, from: 0, to: 420 }),
    event: 'none: the foreman, before it starts a worker', tools: null, mode: 'closed', waits: '',
    check: ({ state, limit, say }) => {
      if (limit.yes) return ALLOW;
      const m = /^(\d{1,2}):(\d{2})$/.exec(String(state.localTime ?? '').trim());
      if (!m || Number(m[1]) > 23 || Number(m[2]) > 59) throw new Error('the gate was given no local time it can read');
      const t = hhmm(m[1], m[2]);
      const inside = limit.from <= limit.to ? t >= limit.from && t < limit.to : t >= limit.from || t < limit.to;
      return inside ? say(`it is ${clock(t)} local, inside the night`, `no Send ${clock(limit.from)}-${clock(limit.to)} local`, `leave the job queued until ${clock(limit.to)}`) : ALLOW;
    },
  },
  {
    key: 'planFile', name: 'plan file', gateName: 'plan file', line: 22, read: 'text', value: 'a worker never writes aisle/PLAN.md, aisle/PLAN-DONE.md, aisle/GATE.md, aisle/frames/ or its .aisle-job',
    event: 'PreToolUse', tools: ['Edit', 'Write', 'MultiEdit', 'NotebookEdit', ...SHELL_TOOLS], mode: 'closed', waits: '',
    check: (ctx) => {
      const { event, state, id, say } = ctx;
      if (SHELL_TOOLS.has(event.tool_name)) {
        // The same files written from the shell: rm .aisle-job, git clean -x, sed -i on GATE.md, > aisle/PLAN.md (review R2).
        // A sieve like the other shell rules; the gate's own reading of its files is cl4's (cl4a/wishes.md 7 and 8).
        for (const { w, cwd } of withCwd(shellCommands(event.tool_input?.command, { powershell: event.tool_name === 'PowerShell' }), ctx)) {
          for (const t of shellWrites(w)) {
            const hit = gateFileHit(t.path, t.del, ctx, cwd);
            if (!hit) continue;
            const did = `${t.verb === '>' ? `> ${cut(t.path, 40)}` : `${t.verb} ${cut(t.path, 40)}`} ${t.del ? 'deletes' : 'writes'}`;
            if (hit.job) return say(`${did} ${hit.what}, the gate's own record of job ${id}`, 'plan file: a worker never writes its .aisle-job', 'leave it; the foreman writes it');
            const { files, folders } = gatePlanFiles(state.planPath || 'aisle/PLAN.md');
            return say(`${did} ${hit.what}, the plan's own file, which no worker writes`, `plan file: ${[...files, ...folders.map((f) => `${f}/`)].join(', ')}`, 'write the change you need in RESUME.md as "Plan: <change>"; the keeper writes the plan');
          }
        }
        return ALLOW;
      }
      const at = placePath(toolPath(event), { root: rootOf(ctx), cwd: event.cwd });
      if (!at.inside) return ALLOW;
      const rel = at.windows ? at.rel.toLowerCase() : at.rel;
      const { files, folders } = gatePlanFiles(state.planPath || 'aisle/PLAN.md');
      const low = (x) => (at.windows ? x.toLowerCase() : x);
      if (/^\.aisle-job(\..*)?$/i.test(rel)) return say(`${at.rel} is the gate's own record of job ${id}`, 'plan file: a worker never writes its .aisle-job', 'leave it; the foreman writes it');
      if (files.map(low).includes(rel) || folders.map(low).some((f) => rel === f || rel.startsWith(`${f}/`))) {
        return say(`${at.rel} is the plan's own file, which no worker writes`, `plan file: ${[...files, ...folders.map((f) => `${f}/`)].join(', ')}`, 'write the change you need in RESUME.md as "Plan: <change>"; the keeper writes the plan');
      }
      return ALLOW;
    },
  },
  {
    key: 'done', name: 'done', gateName: 'done', line: 23, read: 'text', value: 'no line turns done without an evidence item that is not "none recorded"',
    event: 'PreToolUse', tools: ['Edit', 'Write', 'MultiEdit'], mode: 'open', waits: '',
    check: (ctx) => {
      const { event, state, say } = ctx;
      const at = placePath(toolPath(event), { root: rootOf(ctx), cwd: event.cwd });
      const plan = state.planPath || 'aisle/PLAN.md';
      // Job pl9c (D192): the plan's archive is the plan's too. An edit of it reads the archive as it was (`doneBefore`),
      // and a job the plan had done already (`planBefore`, when given) is moved there, not turned done.
      const is = (p) => (at.windows ? at.rel.toLowerCase() === p.toLowerCase() : at.rel === p);
      if (!at.inside || (!is(plan) && !is(doneFileOf(plan)))) return ALLOW;
      const archive = !is(plan);
      const before = archive ? state.doneBefore : state.planBefore;
      if (typeof before !== 'string') throw new Error(`the gate was not given the ${archive ? 'archive' : 'plan'} as it is before the edit`);
      const after = textAfterEdit(before, event.tool_name, event.tool_input || {});
      if (after === null) return ALLOW;
      const ids = doneWithoutEvidence(archive && typeof state.planBefore === 'string' ? `${state.planBefore}\n${before}` : before, after);
      return ids.length ? say(`${ids.length === 1 ? 'job' : 'jobs'} ${cut(ids.join(', '), 60)} would turn done with no evidence`, 'evidence: commit, test, log, live, seen or file', 'add the evidence item, or leave the status as it is') : ALLOW;
    },
  },
  {
    key: 'stop', name: 'stop', gateName: 'stop', line: 24, read: 'stop', value: Object.freeze({ minutes: 10 }),
    event: 'Stop', tools: null, mode: 'open', waits: '',
    check: ({ event, state, limit, id, say }) => {
      if (event.stop_hook_active) return ALLOW;
      const { dirty, resumeAgeMinutes: age } = state;
      if (dirty === undefined && age === undefined) throw new Error('the gate was given no worktree state');
      const noResume = age === null || (typeof age === 'number' && age > limit.minutes);
      if (dirty !== true && !noResume) return ALLOW;
      const fact = dirty === true
        ? `job ${id} has uncommitted changes${noResume ? ` and no RESUME.md from the last ${limit.minutes} minutes` : ''}`
        : `job ${id} has no RESUME.md from the last ${limit.minutes} minutes`;
      return say(fact, 'commit and write RESUME.md before ending', 'commit your work, write RESUME.md (what is done, what is next), then end');
    },
  },
].map((r) => Object.freeze(r)));

/** The values a rule reads that are not rules themselves. */
export const VALUES = Object.freeze([Object.freeze({ key: 'price', gateName: 'price per million tokens', line: 12, read: 'price', value: null })]);
/**
 * D126's keep rule in GATE.md, lines 25 to 28, written by the keeper (job kg4). Not RULES: gate() never runs them, and a
 * file without them is no problem (their values are KEEP_LIMITS). keepStop (section 10) takes them through keepLimitsOf.
 */
export const KEEP_RULES = Object.freeze([
  { key: 'keepGoing', gateName: 'keep going', line: 25, read: 'text', value: '' },
  { key: 'keepNoProgress', gateName: 'keep without progress', line: 26, read: 'keepNoProgress', value: { blocks: 3, tokens: 1500000 } },
  { key: 'keepPerJob', gateName: 'keep per job', line: 27, read: 'keepBlocks', value: { blocks: 40 } },
  { key: 'keepPerChat', gateName: 'keep per chat', line: 28, read: 'keepWindow', value: { tokens: 10000000, hours: 5 } },
].map((d) => Object.freeze(d)));
const BY_NAME = new Map([...RULES, ...VALUES, ...KEEP_RULES].map((d) => [d.gateName, d]));
const BY_KEY = new Map(RULES.map((r) => [r.key, r]));

// ---- 8. Running the rules -------------------------------------------------------------------------------------------

/** Whether a job (as readJob reads it) names a job. */
const hasJob = (job) => Boolean(job && typeof job.id === 'string' && job.id.trim());
/** The job a caller passed: readJob's object, or the file's text. */
const jobOf = (job) => (typeof job === 'string' ? readJob(job) : job || null);

/**
 * One rule on one call → { decision, message, rule, line } (plus failed: true when its check could not run, guide: true
 * when the file made it a note, retired: true when the file took it out). No job: allow, before anything else is read. A check that throws holds the rule's mode:
 * closed denies ("the gate cannot check ..."), open allows with a note for the log. A "guide" line turns a deny into an
 * allow that keeps the message (not the stop rule, whose hold is the guidance).
 */
export function runRule(rule, { event = {}, job = null, state = {}, gate = null } = {}) {
  const j = jobOf(job);
  // No job: allow, before the gate's file or anything else is read (review R16).
  if (!hasJob(j)) return { ...ALLOW, rule: rule.key, line: rule.line };
  const line = lineOf(rule, gate);
  const base = { rule: rule.key, line };
  if (gate?.rules?.[rule.key]?.retired) return { ...ALLOW, retired: true, ...base };
  const id = cut(j.id, 40);
  const say = (fact, limit, step) => ({ decision: 'deny', message: denyMessage(rule.name, fact, limit, step, line), ...base });
  const ctx = { event: event || {}, job: j, state: state || {}, gate, limit: valueOf(rule.key, gate), line, id, say };
  let res;
  try {
    res = rule.check(ctx);
  } catch (e) {
    const why = cut(e?.message || String(e), 120);
    if (rule.mode === 'open') return { decision: 'allow', message: `AIsle gate, ${rule.name}: the check could not run (${why}); allowed and logged (fail-open).`, failed: true, ...base };
    return { ...say(why, 'fail-closed', rule.key === 'workers' || rule.key === 'batchHours' || rule.key === 'batchDollars' || rule.key === 'night' ? 'start nothing until the foreman can count it' : SAVE), failed: true };
  }
  if (res.decision === 'deny' && rule.key !== 'stop' && gate?.rules?.[rule.key]?.kind === 'guide') return { ...res, decision: 'allow', guide: true };
  return { ...res, ...base };
}

/** The rules a hook event and tool run, in the order they are asked: money first, then the fixed lists, then the sieves. */
const HOOK_ORDER = ['tokens', 'dollars', 'planFile', 'done', 'scope', 'secrets', 'push', 'newWork', 'fanout', 'workflows', 'stop'];
const runs = (rule, name, tool) => rule.event === name && (rule.tools === null || rule.tools === '*' || rule.tools.includes(tool));

/** The first refusal among `keys`, or allow with every note (fail-open checks and guide lines) for the log. */
function first(keys, ctx) {
  const notes = [];
  for (const key of keys) {
    const r = runRule(BY_KEY.get(key), ctx);
    if (r.decision === 'deny') return { ...r, notes };
    if (r.message) notes.push(r);
  }
  return { ...ALLOW, notes };
}

/**
 * The gate on one hook call (PreToolUse or Stop) → the first refusal, else allow with notes. Job cl4 turns a deny into
 * the hook's answer: PreToolUse permissionDecision "deny" with the message as its reason, Stop decision "block". Any other
 * event, or no job, allows.
 */
export function gate(ctx = {}) {
  const event = ctx.event || {};
  if (!hasJob(jobOf(ctx.job))) return { ...ALLOW, notes: [] };
  const keys = HOOK_ORDER.filter((k) => runs(BY_KEY.get(k), event.hook_event_name, event.tool_name));
  return first(keys, ctx);
}

/** The foreman, before it starts a worker on the job (cl6): workers per machine, hours per batch, dollars per batch, night. */
export const foremanStart = (ctx = {}) => first(['workers', 'batchHours', 'batchDollars', 'night'], ctx);
/** The foreman, while a worker runs (cl6): a deny means end the run at its cap. */
export const foremanTick = (ctx = {}) => first(['turns', 'minutes'], ctx);

// ---- 9. Not rules: what the hooks serve at a start, arm A's line before an edit, the RESUME.md note ----------------

/**
 * SessionStart (every source, compact included) and SubagentStart → the additionalContext to serve: the packet from
 * .aisle-job, and for a subagent one line more. Nothing with no job, and nothing on "chain: once" (arm B gets the chain in
 * its brief only, part 1a §3b, revise.md T1).
 */
export function startContext({ event = {}, job = null } = {}) {
  const j = jobOf(job);
  if (!hasJob(j) || j.chain === 'once' || !j.packet.trim()) return '';
  const sub = event.hook_event_name === 'SubagentStart';
  if (!sub && event.hook_event_name !== 'SessionStart') return '';
  // The whole answer, the subagent's line included, stays shorter than CHAIN_MOST (D113 (3), review R20).
  const line = `You are a subagent of job ${cut(j.id, 40)}: return a short answer; start no subagent and no workflow.`;
  const room = sub ? CHAIN_MOST - 2 - line.length : CHAIN_MOST - 1;
  const packet = j.packet.length > room ? `${j.packet.slice(0, room - 1)}…` : j.packet;
  return sub ? `${packet}\n${line}` : packet;
}

/** revise.md T6: after this many minutes with no fresh RESUME.md, PostToolUse serves a note; guidance, never a refusal. */
export const RESUME_NOTE_MINUTES = 5;

/**
 * PostToolUse → the note "write RESUME.md now" (revise.md T6, review R7), or '' when none is due: no job, another event,
 * RESUME.md younger than RESUME_NOTE_MINUTES, the last note younger than that (state.noteAgeMinutes, so it is said at most
 * once in that time), or no age gathered (a note is guidance, so nothing is said that the gate cannot back). The saving
 * itself is driven from outside: the foreman commits the worktree every 10 minutes (T6).
 */
export function resumeNote({ event = {}, job = null, state = {} } = {}) {
  const j = jobOf(job);
  if (!hasJob(j) || event.hook_event_name !== 'PostToolUse') return '';
  const age = state.resumeAgeMinutes;
  if (age !== null && typeof age !== 'number') return '';
  if (typeof age === 'number' && age < RESUME_NOTE_MINUTES) return '';
  if (typeof state.noteAgeMinutes === 'number' && state.noteAgeMinutes < RESUME_NOTE_MINUTES) return '';
  const fact = age === null ? 'there is no RESUME.md yet' : `RESUME.md is ${Math.floor(age)} minutes old`;
  return `AIsle job ${cut(j.id, 40)}: ${fact}; write RESUME.md now (what is done, what is next), then go on. A note (SAVE THE JOB), not a refusal.`;
}

/** Arm A's one line before an Edit or Write (part 1a §3b): whether the path is in the job's owns. '' when not served. */
export function editLine({ event = {}, job = null, state = {} } = {}) {
  const j = jobOf(job);
  if (!hasJob(j) || j.chain === 'once' || !EDIT_TOOLS.has(event.tool_name)) return '';
  try {
    const at = placePath(toolPath(event), { root: state.root || event.cwd, cwd: event.cwd });
    const extra = Array.isArray(state.missionOwns) ? state.missionOwns : [];
    const mine = at.inside && (at.rel === 'RESUME.md' || owned(at.rel, [...j.scope.paths, ...extra], at.windows));
    return `AIsle job ${cut(j.id, 40)}: you own ${cut(ownsText(j, extra), 160)}; ${cut(at.rel || toolPath(event), 80)} is ${mine ? 'in' : 'not in'} your owns.`;
  } catch {
    return '';
  }
}

// ---- 10. The keep rule and the person's-limit rule (D126 (3), job kg2) ---------------------------------------------
//
// research/d126-keep-going/design.md 3b to 3d, as its section 9 answered the tilt review; kg1-facts.md facts 4, 7 and 8;
// the choices design.md left open are in research/d126-keep-going/kg2-notes.md. Not one of RULES: it has its own entry
// point, keepStop(), since every gate rule allows at once with no .aisle-job, and this one acts on any known goal (3a).
// The caller (job kg4, with kg9's goal lookups) reads the files, the clock and the transcript and passes what it found;
// nothing here reads them. GATE.md lines 25 to 28, written by the keeper (kg4), are read by parseGate (KEEP_RULES) and
// passed in by keepLimitsOf; a file without them keeps the numbers below.
// Wired by job kg4 in its own runner, plugins/aisle/hooks/keep-hook.mjs; the gate's runner (section 12) does not call it.

/** The lines of aisle/GATE.md the keep rule's answers name (kg4 writes them after line 24). */
export const KEEP_LINES = Object.freeze({ keep: 25, noProgress: 26, perJob: 27, perChat: 28 });
/** D126 (3e): the caps. A cap lets the stop through and the job goes back to the queue. */
export const KEEP_LIMITS = Object.freeze({ blocksNoProgress: 3, tokensNoProgress: 1500000, blocksPerJob: 40, tokensPerWindow: 10000000, windowMinutes: 300, cronMinutes: 60 });
/** A wall's kinds (Ofir's list of what only a person can do); a decision is never one (D110). */
export const WALL_KINDS = Object.freeze(['hands', 'money', 'consent', 'irreversible']);
/** design.md 3d case 3: a typed prompt that starts with, or holds as a phrase, one of these sets a limit. */
export const LIMIT_PHRASES = Object.freeze(['stop', 'pause', 'hold on', 'wait', 'only part', 'and stop', 'until i say', 'don\'t continue', 'do not continue', 'dont continue', 'that\'s all', 'that is all', 'thats all']);
/** The proof tools/oversee.mjs --dry-run --proof writes at the worktree's root (job kg3). */
export const PROOF_FILE = '.aisle-job.proof';
/** parseGate()'s answer → keepStop's `limits`, from GATE.md lines 25 to 28 where the file has them, else KEEP_LIMITS. */
export function keepLimitsOf(gate) {
  const r = gate?.rules || {};
  const out = { ...KEEP_LIMITS };
  const v = (key) => (r[key] && !r[key].retired ? r[key].value : null);
  if (v('keepNoProgress')) Object.assign(out, { blocksNoProgress: v('keepNoProgress').blocks, tokensNoProgress: v('keepNoProgress').tokens });
  if (v('keepPerJob')) out.blocksPerJob = v('keepPerJob').blocks;
  if (v('keepPerChat')) Object.assign(out, { tokensPerWindow: v('keepPerChat').tokens, windowMinutes: v('keepPerChat').hours * 60 });
  return out;
}

// -- SHA-256 and HMAC-SHA256, written out: the rules import nothing, not even a node: module (test/gate.test.mjs).
const K256 = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01,
  0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc,
  0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08,
  0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);
const rotr = (x, n) => (x >>> n) | (x << (32 - n));
const utf8 = (s) => new TextEncoder().encode(String(s ?? ''));
const bytesOf = (x) => (x instanceof Uint8Array ? x : utf8(x));
const hex = (bytes) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

/** SHA-256 of bytes (a string is taken as UTF-8) → 32 bytes. */
function sha256Bytes(input) {
  const msg = bytesOf(input);
  const len = msg.length;
  const size = Math.ceil((len + 9) / 64) * 64;
  const m = new Uint8Array(size);
  m.set(msg);
  m[len] = 0x80;
  const bitsHigh = Math.floor(len / 0x20000000), bitsLow = (len * 8) >>> 0;
  for (let k = 0; k < 4; k++) { m[size - 8 + k] = (bitsHigh >>> (24 - 8 * k)) & 0xff; m[size - 4 + k] = (bitsLow >>> (24 - 8 * k)) & 0xff; }
  const H = Uint32Array.from([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const W = new Uint32Array(64);
  for (let off = 0; off < size; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = ((m[off + 4 * i] << 24) | (m[off + 4 * i + 1] << 16) | (m[off + 4 * i + 2] << 8) | m[off + 4 * i + 3]) >>> 0;
    for (let i = 16; i < 64; i++) {
      const a = W[i - 15], b = W[i - 2];
      W[i] = (W[i - 16] + (rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)) + W[i - 7] + (rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10))) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const t1 = (h + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K256[i] + W[i]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      h = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 8; i++) for (let k = 0; k < 4; k++) out[4 * i + k] = (H[i] >>> (24 - 8 * k)) & 0xff;
  return out;
}
/** SHA-256 as lowercase hex (a prompt's hash in its record). */
export const sha256Hex = (input) => hex(sha256Bytes(input));
/**
 * HMAC-SHA256 (RFC 2104) as lowercase hex. The key: the key file's bytes exactly as read (proof-format.md section 2, kg3:
 * `.aisle-keep/proof.key`, 32 raw bytes); a string is taken as its UTF-8 bytes.
 */
export function hmacHex(key, message) {
  let k = bytesOf(key);
  if (k.length > 64) k = sha256Bytes(k);
  const ipad = new Uint8Array(64), opad = new Uint8Array(64);
  for (let i = 0; i < 64; i++) { ipad[i] = (k[i] ?? 0) ^ 0x36; opad[i] = (k[i] ?? 0) ^ 0x5c; }
  const msg = bytesOf(message);
  const inner = new Uint8Array(64 + msg.length);
  inner.set(ipad); inner.set(msg, 64);
  const outer = new Uint8Array(96);
  outer.set(opad); outer.set(sha256Bytes(inner), 64);
  return sha256Hex(outer);
}
const sameHex = (a, b) => {
  const x = String(a ?? '').toLowerCase(), y = String(b ?? '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(x) || x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
};
const hasKey = (key) => (typeof key === 'string' ? key.length > 0 : key instanceof Uint8Array && key.length > 0);
/** A key's public name, as the proof's `key` field holds it: the first 16 hex of SHA-256 over the key's bytes (kg3). */
export const keyId = (key) => sha256Hex(bytesOf(key)).slice(0, 16);

/**
 * The one place a signature is made and checked, so it can be aligned with kg3's writer: HMAC-SHA256, hex, over
 * JSON.stringify of the object without its `hmac` field, keys in the order they were written (the order JSON.parse keeps).
 */
export function signRecord(key, record) {
  if (!hasKey(key)) throw new Error('no key to sign with');
  const { hmac: _drop, ...body } = record || {};
  return { ...body, hmac: hmacHex(key, JSON.stringify(body)) };
}
/** Whether a record (a proof, a typed prompt's record, the room's limit) carries a good signature made with `key`. */
export function verifyRecord(key, record) {
  if (!hasKey(key) || !record || typeof record !== 'object' || Array.isArray(record)) return false;
  const { hmac, ...body } = record;
  return typeof hmac === 'string' && sameHex(hmac, hmacHex(key, JSON.stringify(body)));
}

// -- Time without the clock: ISO text → milliseconds, and the calendar a cron reads.
const daysFromCivil = (y, m, d) => {
  const yy = y - (m <= 2 ? 1 : 0);
  const era = Math.floor(yy / 400), yoe = yy - era * 400;
  const doy = Math.floor((153 * (m + (m > 2 ? -3 : 9)) + 2) / 5) + d - 1;
  return era * 146097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719468;
};
const civilFromDays = (z0) => {
  const z = z0 + 719468;
  const era = Math.floor(z / 146097), doe = z - era * 146097;
  const yoe = Math.floor((doe - Math.floor(doe / 1460) + Math.floor(doe / 36524) - Math.floor(doe / 146096)) / 365);
  const doy = doe - (365 * yoe + Math.floor(yoe / 4) - Math.floor(yoe / 100));
  const mp = Math.floor((5 * doy + 2) / 153);
  const m = mp + (mp < 10 ? 3 : -9);
  return { y: yoe + era * 400 + (m <= 2 ? 1 : 0), m, d: doy - Math.floor((153 * mp + 2) / 5) + 1 };
};
/** An ISO 8601 time ("2026-10-27T12:39:08.911Z", or with an offset; none read as UTC) → milliseconds since 1970, or null. */
export function isoMs(text) {
  const t = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(String(text ?? '').trim());
  if (!t) return null;
  const [y, mo, d, h, mi, s] = [1, 2, 3, 4, 5, 6].map((i) => Number(t[i] ?? 0));
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 60) return null;
  const ms = Number(((t[7] ?? '') + '000').slice(0, 3));
  let off = 0;
  if (t[8] && t[8].toUpperCase() !== 'Z') { const o = /([+-])(\d{2}):?(\d{2})/.exec(t[8]); off = (o[1] === '-' ? -1 : 1) * (Number(o[2]) * 60 + Number(o[3])); }
  return (((daysFromCivil(y, mo, d) * 24 + h) * 60 + mi - off) * 60 + s) * 1000 + ms;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
/** One cron field → the Set of values it allows, null for "*", or undefined when it cannot be read. */
function cronField(text, lo, hi, names) {
  const t = String(text).toLowerCase();
  if (t === '*' || t === '?') return null;
  const val = (s) => { const i = names ? names.indexOf(s) : -1; if (i >= 0) return i + (names === MONTHS ? 1 : 0); return /^\d+$/.test(s) ? Number(s) : NaN; };
  const out = new Set();
  for (const part of t.split(',')) {
    const m = /^(\*|[a-z0-9]+(?:-[a-z0-9]+)?)(?:\/(\d+))?$/.exec(part);
    if (!m) return undefined;
    const step = m[2] ? Number(m[2]) : 1;
    let from = lo, to = hi;
    if (m[1] !== '*') { const [a, b] = m[1].split('-'); from = val(a); to = b === undefined ? (m[2] ? hi : from) : val(b); }
    if (!Number.isInteger(from) || !Number.isInteger(to) || step < 1 || from < lo || to > hi || from > to) return undefined;
    for (let v = from; v <= to; v += step) out.add(v);
  }
  return out;
}
/**
 * A five-field cron schedule (as session_crons gives it, in local time) and the local time now ("YYYY-MM-DDTHH:MM") →
 * the minutes until it is next due, 0 to `within`, or -1 (not due in that time, or not readable). A day of the month and
 * a weekday both set match either, as cron reads them.
 */
export function cronDueIn(schedule, localNow, within = KEEP_LIMITS.cronMinutes) {
  const f = String(schedule ?? '').trim().split(/\s+/);
  const now = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(localNow ?? ''));
  if (f.length !== 5 || !now) return -1;
  const [mi, h, dom, mon, dow] = [cronField(f[0], 0, 59), cronField(f[1], 0, 23), cronField(f[2], 1, 31), cronField(f[3], 1, 12, MONTHS), cronField(f[4], 0, 7, DAYS)];
  if ([mi, h, dom, mon, dow].includes(undefined)) return -1;
  if (dow?.has(7)) dow.add(0);
  const start = (daysFromCivil(Number(now[1]), Number(now[2]), Number(now[3])) * 24 + Number(now[4])) * 60 + Number(now[5]);
  for (let k = 0; k <= within; k++) {
    const t = start + k;
    const day = Math.floor(t / 1440);
    const { m, d } = civilFromDays(day);
    const wd = ((day % 7) + 11) % 7;
    const minute = t % 1440;
    if (mi && !mi.has(minute % 60)) continue;
    if (h && !h.has(Math.floor(minute / 60))) continue;
    if (mon && !mon.has(m)) continue;
    const dayOk = dom && dow ? dom.has(d) || dow.has(wd) : (!dom || dom.has(d)) && (!dow || dow.has(wd));
    if (dayOk) return k;
  }
  return -1;
}

// -- The proof (design.md 3b, 3c).

/** A check's name in a reason: its kind and its file only, never a grep's text or a judge's clause (design.md 3d). */
export function checkLabel(check, judgeNo = 0) {
  const kind = String(check?.kind ?? '').trim().toLowerCase();
  if (kind === 'judge') return judgeNo ? `judge ${judgeNo}` : 'judge';
  if (['test', 'file', 'grep', 'grep!'].includes(kind)) {
    let path = typeof check.path === 'string' ? check.path.trim() : '';
    if (!path) {
      // A name as the plan writes it: 'grep "<text>" <path>'. Drop the kind and every quoted part; the last word is the path.
      const rest = String(check.name ?? '').replace(/^\s*(test|file|grep!?)(?=\s|$)/i, '').replace(/(["“”'])(?:(?!\1)[\s\S])*\1?/g, ' ').trim().split(/\s+/).filter(Boolean);
      path = rest.at(-1) || '';
    }
    return path && !/["“”']/.test(path) ? `${kind} ${cut(path, 80)}` : kind;
  }
  return cut(kind.replace(/[^a-z!-]/g, ''), 20) || 'check';
}
const labels = (checks) => { let j = 0; return checks.map((c) => checkLabel(c, String(c?.kind).toLowerCase() === 'judge' ? ++j : 0)); };

/**
 * The proof's text as the caller read it at the root (proof-format.md section 3, kg3), with the key's bytes, HEAD and
 * whether the worktree is clean → { status, proven, count, total, open, commit }. status, in the order kg3's section 4
 * checks them: none, unreadable (not JSON, or not v 1), no key, unsigned, other key (its `key` names another key), forged
 * (edited, or signed without the key), stale (not HEAD), dirty, other job, ok. Only "ok" gives a count: the checks but
 * `live` passing at HEAD in a signed proof, the only progress there is (3d case 5). proven: ok, every check but `live`
 * passes, at least one `test` or `judge` check passes, the verdict is pass or pending, the proof's own `proven` is not
 * false, and every check the job's line names (`expected`, as engine/aisle/plan.mjs reads them) is there and passes.
 * The rule counts the checks itself rather than trusting `passing` and `proven` alone.
 */
export function proofState({ text = null, key = null, head = '', dirty, job = '', expected = [] } = {}) {
  const out = (status, more = {}) => ({ status, proven: false, count: null, total: 0, open: '', commit: '', ...more });
  if (text == null || !String(text).trim()) return out('none');
  let p;
  try { p = JSON.parse(String(text)); } catch { return out('unreadable'); }
  if (!p || typeof p !== 'object' || Array.isArray(p) || p.v !== 1) return out('unreadable');
  if (!hasKey(key)) return out('no key');
  if (typeof p.hmac !== 'string' || !p.hmac) return out('unsigned');
  if (p.key !== undefined && String(p.key).toLowerCase() !== keyId(key)) return out('other key');
  if (!verifyRecord(key, p)) return out('forged');
  const commit = String(p.commit ?? '').toLowerCase();
  const h = String(head ?? '').toLowerCase();
  if (!/^[0-9a-f]{7,64}$/.test(commit) || !h || !(commit === h || (commit.length >= 7 && h.startsWith(commit)) || (h.length >= 7 && commit.startsWith(h)))) return out('stale', { commit });
  if (dirty !== false) return out('dirty', { commit });
  if (String(p.job ?? '') !== String(job)) return out('other job', { commit });
  const checks = Array.isArray(p.checks) ? p.checks.filter((c) => c && typeof c === 'object') : [];
  const names = labels(checks);
  const passes = (c) => c.ok === true || String(c.verdict ?? '').toLowerCase() === 'pass';
  const counted = checks.map((c, i) => ({ c, label: names[i], kind: String(c.kind ?? '').toLowerCase() })).filter((x) => x.kind !== 'live');
  const passing = counted.filter((x) => passes(x.c)).length;
  const firstOpen = counted.find((x) => !passes(x.c));
  const strong = counted.some((x) => (x.kind === 'test' || x.kind === 'judge') && passes(x.c));
  const missing = (Array.isArray(expected) ? expected : []).filter((e) => e && String(e.kind).toLowerCase() !== 'live').find((e) => {
    const k = String(e.kind).toLowerCase();
    return !counted.some((x) => x.kind === k && passes(x.c) && (k === 'judge' || checkLabel(x.c) === checkLabel(e)));
  });
  const verdictOk = ['pass', 'pending'].includes(String(p.verdict?.outcome ?? p.verdict ?? '').toLowerCase());
  const proven = counted.length > 0 && !firstOpen && strong && !missing && verdictOk && p.proven !== false;
  const open = firstOpen ? firstOpen.label : missing ? checkLabel(missing) : !strong ? 'judge (a clause from the Done when)' : '';
  return out('ok', { proven, count: passing, total: counted.length, open, commit });
}

// -- The person's word (design.md 3d case 3; kg1-facts.md fact 4 and 8).

const NEGATIONS = new Set(['don\'t', 'dont', 'do not', 'never', 'no', 'not', 'without', 'can\'t', 'cannot', 'won\'t']);
/** Whether text sets a limit: it holds one of LIMIT_PHRASES as whole words, not right after a "don't", "never" or "no". */
export function holdsLimit(text) {
  const s = ` ${String(text ?? '').toLowerCase().replace(/[’‘]/g, '\'').replace(/\s+/g, ' ').trim()} `;
  for (const phrase of LIMIT_PHRASES) {
    const re = new RegExp(`(?<=[^a-z'])${phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[^a-z'])`, 'g');
    for (const m of s.matchAll(re)) {
      const before = s.slice(0, m.index).trim().split(' ');
      const last = before.at(-1)?.replace(/[^a-z']/g, '') ?? '';
      const two = before.slice(-2).join(' ').replace(/[^a-z' ]/g, '');
      if (NEGATIONS.has(last) || NEGATIONS.has(two)) continue;
      return true;
    }
  }
  return false;
}

const TASK_NOTE = /^\s*<task-notification>/i;
/**
 * UserPromptSubmit → the record to keep in the plugin's data (signed with the proof key), or null: no key, or a task
 * notification or a listener's wake (it starts with <task-notification>). It keeps the prompt's id, its hash and whether
 * it sets a limit, never its text. `at` is the caller's clock. Whether the prompt was typed is settled at Stop from the
 * transcript (personLimit), since the hook's input has no origin field (kg1 fact 4).
 */
export function promptRecord({ event = {}, key = null, at = '' } = {}) {
  if (!hasKey(key) || event.hook_event_name !== 'UserPromptSubmit') return null;
  const prompt = String(event.prompt ?? '');
  if (!prompt.trim() || TASK_NOTE.test(prompt)) return null;
  return signRecord(key, { session: String(event.session_id ?? ''), promptId: String(event.prompt_id ?? ''), at: String(at), limit: holdsLimit(prompt), hash: sha256Hex(prompt) });
}

/** A transcript (JSONL text or its parsed lines) → the lines, skipping any that do not parse. */
export function readJsonl(text) {
  if (Array.isArray(text)) return text;
  const out = [];
  for (const line of String(text ?? '').split(/\r?\n/)) { if (!line.trim()) continue; try { out.push(JSON.parse(line)); } catch { /* a torn last line */ } }
  return out;
}
const promptText = (p) => (typeof p === 'string' ? p : Array.isArray(p) ? p.map((b) => (typeof b === 'string' ? b : b?.text ?? '')).join('') : '');
/**
 * The transcript → who sent each prompt (kg1 fact 4): turns, a Map of promptId → 'typed' or 'other' from the user line
 * that starts its turn (turnOrigin human or sdk is typed; scheduled, system or task_notification is not), and queued, the
 * hashes of prompts typed mid-turn (a queued_command attachment with commandMode "prompt").
 */
export function typedOrigins(transcript) {
  const turns = new Map(), queued = new Set();
  for (const e of readJsonl(transcript)) {
    if (!e || typeof e !== 'object') continue;
    if (e.type === 'user' && e.promptId && !turns.has(e.promptId) && (e.turnOrigin || e.origin || e.promptSource)) {
      const turn = String(e.turnOrigin ?? '').toLowerCase(), kind = String(e.origin?.kind ?? '').toLowerCase();
      const typed = (turn === 'human' || turn === 'sdk' || (!turn && kind === 'human')) && kind !== 'task-notification';
      turns.set(e.promptId, typed ? 'typed' : 'other');
    }
    const a = e.type === 'attachment' ? e.attachment : null;
    if (a?.type === 'queued_command' && a.commandMode === 'prompt' && String(a.origin?.kind ?? '').toLowerCase() !== 'task-notification') {
      const t = promptText(a.prompt);
      if (t && !TASK_NOTE.test(t)) queued.add(sha256Hex(t));
    }
  }
  return { turns, queued };
}

/**
 * Whether the person's own word holds a limit now → { limit, from: 'typed' | 'room' | '', typedAt }. Only signed records
 * count. A record counts as typed only when the transcript shows it so: its hash among the prompts typed mid-turn, or it
 * is the first record of a turn whose user line is typed. The newest typed prompt decides; a signed `[your user]` record
 * ({ seq, limit, at }, kg1 fact 8) with a limit decides when it is newer. The hold stays off until the next typed prompt.
 */
export function personLimit({ records = [], transcript = [], room = null, key = null } = {}) {
  const origins = typedOrigins(transcript);
  const firsts = new Set();
  let newest = null;
  for (const r of Array.isArray(records) ? records : []) {
    if (!verifyRecord(key, r)) continue;
    const first = !firsts.has(r.promptId);
    firsts.add(r.promptId);
    if (origins.queued.has(r.hash) || (first && origins.turns.get(r.promptId) === 'typed')) newest = r;
  }
  const typedAt = newest ? isoMs(newest.at) : null;
  if (room && room.limit === true && verifyRecord(key, room)) {
    const at = isoMs(room.at);
    if (!newest || (at !== null && typedAt !== null && at > typedAt)) return { limit: true, from: 'room', typedAt };
  }
  if (newest?.limit === true) return { limit: true, from: 'typed', typedAt };
  return { limit: false, from: '', typedAt };
}

// -- Walls (3d case 2) and waiting on its own work (3d case 4).

const WALL_LINE = /^\s*Wall:\s*(\S+)\s+([A-Za-z-]+)\s*:\s*(\S.*)$/gim;
const NEED_LINE = /^\s*Need:\s*(\S+)\s+(\S+)\s+(\S.*)$/gim;
const ANY_WALL_LINE = /^\s*Wall:\s*(\S.*)$/gim;

// Job ub1b. Ofir's rule (room #1607, job ub1): "A usage or token limit is never a wall, nor a reason to stop, pace, hold
// work or wait for a reset." When a Claude account runs low the assistant posts one line, "Wall: Claude account N needs
// switching (X% used)", and keeps working until it really stops. PC 4 found (#1620, #1626) that the same words on a
// headless worker's `Wall: <own id> hands: <step>` line ended its hold. They no longer do: the line may still be posted,
// and the hold stays. The words are read narrowly, so a real wall's step (a sign-in, a credential to type, a payment, a
// console step, someone's consent, a new account to create) still ends the hold. Three readings, each one clause at most:
//   1. a limit of the assistant's own use, named: a usage, token, rate, weekly, 5-hour or session limit (cap, quota,
//      allowance), a token budget, extra usage, "rate limited", usage or tokens or quota reached, hit, exhausted, used up
//      or left, out of tokens, hit your limit, a reset to wait for or one at a time ("resets 7pm", "resets in 2h"), a share
//      used beside weekly, usage, tokens, 5-hour, session or Claude ("95% of the weekly limit", "Claude at 91%");
//   2. a Claude account (Claude, claude.ai or Anthropic, or one by its AIsle number, "account 3") with a switch, swap or
//      rotation, or with a share used ("Claude account 3 needs switching (95% used)");
//   3. a switch of accounts with no other service named beside the word "account": "switch accounts", "swap to the next
//      account", "the account needs switching", "sign in to another account". "Switch AO's Instagram to a Professional
//      account" and "switch to the bot account on GitHub" name another service, so they stay real walls.
// A bare share used ("the disk is 95% used"), a plan or a price ("a $20 Claude Pro plan"), a Claude sign-in on a machine
// ("sign in to Claude Code on pc3") and "reset the root password" read as none of these.
const QUALIFIER = '(?:weekly|daily|5-hour|five-hour|session|usage|token|claude|opus|sonnet)';
const LIMIT_OF_USE = Object.freeze([
  /\b(?:usage|tokens?|rate|weekly|(?:5|five)[- ]?(?:hours?|hr|h)|session|opus|sonnet|claude(?:'s)?|anthropic(?:'s)?)[- ](?:limits?|caps?|quotas?|allowance)\b/i,
  /\b(?:usage|tokens?)[- ]budgets?\b/i,
  /\brate[- ]?limit(?:ed|ing|s)?\b/i,
  /\bextra usage\b/i,
  /\b(?:usage|tokens|quota)\b[^.;]{0,25}?\b(?:reached|hit|exhausted|exceeded|ran out|runs out|running out|used up|spent|gone|maxed|left|remaining)\b/i,
  new RegExp(`\\b(?:hit|hits|hitting|reached|reaching|exhausted|exceeded|approaching|out of|ran out of|run out of|runs out of|running out of|used up|maxed out)\\s+(?:the\\s+|my\\s+|its\\s+|our\\s+|your\\s+|this\\s+|their\\s+)?(?:${QUALIFIER}\\s+)*(?:usage|tokens|quota|limits?)\\b`, 'i'),
  new RegExp(`\\b(?:wait|waits|waiting|until|till)\\s+(?:for\\s+)?(?:the\\s+|a\\s+|its\\s+|my\\s+|our\\s+)?(?:(?:${QUALIFIER}|quota|limit|limit's)\\s+)*resets?\\b`, 'i'),
  /\b(?:usage|tokens|quota|limits?|window)\s+(?:resets|refills|renews|reset\s+(?:at|on|in))\b/i,
  /\bresets?\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)\b/i,
  /\bresets?\s+at\s+\d{1,2}:\d{2}\b/i,
  /\bresets\s+(?:on\s+)?(?:mon|tues|wednes|thurs|fri|satur|sun)day\b/i,
  /\bresets?\s+in\s+\d+\s*(?:h|hrs?|hours?|m|mins?|minutes?|d|days?)\b/i,
  /\b\d{1,3}(?:[.,]\d+)?\s*%[^.;]{0,30}?\b(?:weekly|usage|tokens|5-hour|five-hour|session|claude|anthropic)\b/i,
  /\b(?:weekly|usage|tokens|5-hour|five-hour|session|claude|anthropic)\b[^.;]{0,30}?\d{1,3}(?:[.,]\d+)?\s*%/i,
]);
const CLAUDE_ACCOUNT = /\b(?:claude(?:\.ai)?|anthropic)(?:\s+(?:max|pro|team|code))?\s+(?:accounts?|plans?|subscriptions?|seats?|logins?)\b|\baccount\s*#?\d+\b/i;
const SWITCH_WORD = /\b(?:switch|swap|rotat)\w*/i;
const SHARE_USED = /\b\d{1,3}(?:[.,]\d+)?\s*%/;
const FILLER = '(?:to|from|the|a|an|another|other|next|spare|fresh|second|new|my|our|your|its|this|that|claude(?:\\.ai)?|anthropic|max|pro|team|code)';
const ACCOUNT_SWITCH = Object.freeze([
  new RegExp(`\\b(?:switch|swap|rotat)\\w*\\s+(?:${FILLER}\\s+)*accounts?\\b`, 'i'),
  /\baccounts?(?:\s*#?\d+)?\s+(?:(?:needs?|wants?|is|are|due|for|a|to|be)\s+)*(?:switch|swap|rotat)\w*/i,
  /\b(?:log|sign)(?:s|ging)?[- ]?(?:in|into|on)\s+(?:to\s+)?(?:the\s+)?(?:next|another|other|spare|fresh)\s+(?:claude\s+)?accounts?\b/i,
]);
const CLAUDE_WORD = /^(?:claude(?:\.ai)?|anthropic|max|pro|team|code)$/i;
const NOT_A_NAME = /^(?:the|a|an|this|that|my|our|your|its|their|next|another|other|spare|fresh|second|new|current|active|same|switch\w*|swap\w*|rotat\w*|to|into|onto|from|use|using|\d+|#\d+)$/i;
/** Whether a word "account" in `t` is another service's: a capitalised name or a web address right before it, or after "on", "at", "in", "for", "with" or "of". */
function otherAccount(t) {
  for (const m of t.matchAll(/\baccounts?\b/gi)) {
    const before = (t.slice(0, m.index).match(/(\S+)\s*$/)?.[1] ?? '').replace(/['’]s$/i, '');
    const after = t.slice(m.index + m[0].length).match(/^\s+(?:on|at|in|for|with|of)\s+(?:the\s+|a\s+|an\s+)?(\S+)/i)?.[1] ?? '';
    for (const raw of [before, after]) {
      const w = raw.replace(/^[^\w]+|[^\w]+$/g, '');
      if (!w || CLAUDE_WORD.test(w) || NOT_A_NAME.test(w)) continue;
      if (/^[A-Z]/.test(w) || /\w\.[a-z]{2,}$/i.test(w)) return true;
    }
  }
  return false;
}
/**
 * A wall's step → whether it is a usage limit or a Claude account to switch (job ub1b), which never ends a hold. Read
 * one clause at a time (a stop, a semicolon or a question mark ends one), so two steps on one line are read apart.
 */
export function usageWall(step) {
  for (const clause of flat(step).split(/[.;!?](?=\s|$)/)) {
    const t = clause.trim();
    if (!t) continue;
    if (LIMIT_OF_USE.some((r) => r.test(t))) return true;
    if (CLAUDE_ACCOUNT.test(t) && (SWITCH_WORD.test(t) || SHARE_USED.test(t))) return true;
    if (ACCOUNT_SWITCH.some((r) => r.test(t)) && !otherAccount(t)) return true;
  }
  return false;
}

/**
 * A wall the chat raised for its own job → { wall, how, kind, decision, usage }. A worker: a `Need: <own id> <machine>
 * <step>` this chat posted (posts: [{ text, self, at }], newer than the person's newest typed prompt), or, in a headless
 * run, `Wall: <own id> <hands|money|consent|irreversible>: <step>` in its last message. A decision is never a wall (D110),
 * and neither is a usage limit or a Claude account to switch (job ub1b): such a Wall: line is passed over, the hold stays,
 * and `usage` says why. The brain has no wall exit: a worker's Need: is a job to relay, never the end of its hold.
 */
export function wallOf({ goal = {}, posts = [], lastMessage = '', since = null } = {}) {
  if (goal.role === 'brain' || goal.kind === 'queue') return { wall: false, how: '', kind: '', decision: false, usage: false };
  const id = String(goal.id ?? '');
  for (const p of Array.isArray(posts) ? posts : []) {
    if (p?.self !== true) continue;
    const at = isoMs(p.at);
    if (since !== null && (at === null || at <= since)) continue;
    for (const m of String(p.text ?? '').matchAll(NEED_LINE)) if (m[1] === id) return { wall: true, how: 'need', kind: 'need', decision: false, usage: false };
  }
  let decision = false;
  let usage = false;
  for (const m of String(lastMessage ?? '').matchAll(WALL_LINE)) {
    if (m[1] !== id) continue;
    const kind = m[2].toLowerCase();
    if (WALL_KINDS.includes(kind)) {
      if (usageWall(m[3])) { usage = true; continue; }
      return { wall: true, how: 'wall', kind, decision: false, usage: false };
    }
    if (/^decision/.test(kind)) decision = true;
  }
  // The one line ub1 asks for ("Wall: Claude account 3 needs switching (95% used)") names no job: posted, and held.
  if (!usage) for (const m of String(lastMessage ?? '').matchAll(ANY_WALL_LINE)) if (usageWall(m[1])) { usage = true; break; }
  return { wall: false, how: '', kind: '', decision, usage };
}

/** background_tasks types that end by themselves and wake the chat; a shell or a monitor never frees a stop. */
const WAITS_FOR = new Set(['subagent', 'workflow', 'teammate', 'cloudsession', 'cloudtask', 'cloud']);
/**
 * The Stop input → what the chat waits on, { on, id, minutes } or null: its own running subagent, workflow, teammate or
 * cloud task, or its own cron due within `within` minutes (local time now, from the caller).
 */
export function waitingOn({ event = {}, localNow = '', within = KEEP_LIMITS.cronMinutes } = {}) {
  for (const t of Array.isArray(event.background_tasks) ? event.background_tasks : []) {
    const type = String(t?.type ?? '').toLowerCase().replace(/[\s_-]+/g, '');
    const status = String(t?.status ?? 'running').toLowerCase();
    if (WAITS_FOR.has(type) && ['running', 'pending', 'started', 'queued'].includes(status)) return { on: type, id: cut(t.id ?? '', 40), minutes: 0 };
  }
  for (const c of Array.isArray(event.session_crons) ? event.session_crons : []) {
    const k = cronDueIn(c?.schedule, localNow, within);
    if (k >= 0) return { on: 'cron', id: cut(c.id ?? '', 40), minutes: k };
  }
  return null;
}

/**
 * A transcript → tokens used, each message.id counted once (kg1 fact 7): input, cache creation, cache read and output.
 * → { total, window }, window being the part at or after `sinceMs` (by each line's timestamp). A chat's caps add its
 * subagents' own files (kg1 fact 7), which the caller reads and sums.
 */
export function transcriptUsage(transcript, { sinceMs = null } = {}) {
  const seen = new Set();
  let total = 0, window = 0;
  for (const e of readJsonl(transcript)) {
    if (e?.type !== 'assistant') continue;
    const u = e.message?.usage ?? e.usage;
    if (!u || typeof u !== 'object') continue;
    const id = e.message?.id ?? e.messageId;
    if (id) { if (seen.has(id)) continue; seen.add(id); }
    const n = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens'].reduce((s, k) => s + (Number.isFinite(Number(u[k])) ? Number(u[k]) : 0), 0);
    total += n;
    if (sinceMs !== null) { const t = isoMs(e.timestamp); if (t !== null && t >= sinceMs) window += n; }
  }
  return { total, window };
}

// -- The entry point.

/**
 * A queue goal (3a source 5) → its progress. The brain: queue.jobs [{ id, merged, wall }], proven when every listed job is
 * merged with evidence, progress the number merged. A worker with free slots: queue { freeSlots, next }, done when no slot
 * is free or tools/job.mjs next finds no job.
 */
function queueState(goal, queue = {}) {
  if (goal.role === 'brain') {
    const jobs = Array.isArray(queue?.jobs) ? queue.jobs : [];
    const merged = jobs.filter((j) => j?.merged === true).length;
    const open = jobs.find((j) => j?.merged !== true && j?.wall !== true);
    const walled = jobs.find((j) => j?.merged !== true && j?.wall === true);
    return { status: 'queue', proven: jobs.length > 0 && merged === jobs.length, count: merged, total: jobs.length, open: open ? cut(open.id, 40) : '', walled: walled ? cut(walled.id, 40) : '' };
  }
  const free = Number(queue?.freeSlots) > 0 && Boolean(queue?.next);
  return { status: 'queue', proven: !free, count: null, total: 0, open: free ? cut(queue.next, 40) : '', walled: '' };
}

const short = (c) => String(c ?? '').slice(0, 8);
/** The reason a held stop is given: at most MESSAGE_MOST characters; a check by its kind and name, never a value. */
function keepReason({ goal, p, state, wall }) {
  const id = cut(goal.id, 40);
  const head = `AIsle keep going (${GATE_FILE} line ${KEEP_LINES.keep}): `;
  const branch = cut(state.branch || '<branch>', 40);
  const run = `run node tools/oversee.mjs ${id} ${branch} --dry-run --proof`;
  // Job ub1b: after a usage Wall: line, the reason says why it held instead of naming the Wall: form again.
  const stopWhen = wall?.usage
    ? 'A usage limit or account switch is not a wall (ub1): keep working until the account really stops; a real wall takes its own Wall: line.'
    : state.headless
    ? `Stop only when the signed proof passes, or end with "Wall: ${id} <hands|money|consent|irreversible>: <step>" for a step only a person can take.`
    : `Stop only when the signed proof passes, or post Need: ${id} <machine> <step> for a step only a person can take.`;
  let fact, next;
  if (goal.role === 'brain') {
    fact = `your queue: ${p.count} of ${p.total} jobs merged`;
    next = p.walled ? `job ${p.walled} waits on a wall: tell Ofir in one line and send the next job${p.open ? ` (${p.open})` : ''}` : p.open ? `send or merge job ${p.open}` : 'merge the jobs that are done';
    return cut(`${head}${fact}; ${next}. Do it now. Stop only when every listed job is merged with evidence.`, MESSAGE_MOST);
  }
  if (goal.kind === 'queue') return cut(`${head}a slot is free and tools/job.mjs next gives job ${p.open}: post Claim: ${p.open} <machine> self, yield to an earlier claim, then work on it.`, MESSAGE_MOST);
  if (p.status === 'ok') { fact = `${p.count} of ${p.total} checks pass at HEAD`; next = `next open: ${p.open}`; }
  else if (p.status === 'none') { fact = 'no signed proof at HEAD'; next = run; }
  else if (p.status === 'stale') { fact = `the proof is for ${short(p.commit)}, not HEAD`; next = run; }
  else if (p.status === 'dirty') { fact = 'the worktree has uncommitted changes'; next = `commit, then ${run}`; }
  else if (p.status === 'goal edited') { fact = 'the goal record of this chat was edited by hand, so the hold stays'; next = 'go on with the job'; }
  else if (p.status === 'other key') { fact = 'the proof was made with another key'; next = run; }
  else if (p.status === 'forged' || p.status === 'unsigned') { fact = 'the proof\'s signature does not check'; next = `only the checker signs one: ${run}`; }
  else if (p.status === 'other job') { fact = 'the proof is for another job'; next = run; }
  else { fact = 'the proof cannot be read'; next = run; }
  const note = wall?.decision ? ' A decision is not a wall (D110): take the recommended one.' : '';
  const body = `job ${id}: ${fact}; ${next}. Do it now.${note} `;
  return cut(`${head}${body}${stopWhen}`, MESSAGE_MOST);
}

/**
 * The keep rule at Stop (design.md 3d) → { decision: 'allow' | 'block', case, message, line, next, log, stalled? }.
 *   event  the Stop hook's input (last_assistant_message, background_tasks, session_crons, session_id);
 *   goal   the known goal (3a, found by kg9): { kind: 'job' | 'typed' | 'queue', id, role: 'worker' | 'brain', expected?,
 *          standAside? (the built-in /goal holds this session), forged? (its signed record failed: hold) }, or null:
 *          no known goal, no hold;
 *   state  what the caller read: head, dirty, proof (the proof file's text), key (the proof key), branch, machine,
 *          headless, records (typed-prompt records), transcript, room (the signed [your user] record), posts (this
 *          room's posts, self marked), localNow ("YYYY-MM-DDTHH:MM"), now (ms), tokens { total, window } (window: the
 *          last 5 hours; both with the chat's subagents), queue (a queue goal's jobs or slots);
 *   hold   the record this function returned last time for the job (kept by the caller in plugin data), or null.
 * The stop goes through only: with no known goal; while the built-in /goal holds the session; on the person's limit;
 * proven; on a wall the chat raised for its own job (never a usage limit or a Claude account to switch, ub1b); while it waits on its own subagent, workflow, teammate, cloud task
 * or a cron due within 60 minutes; or on a cap, with the `Stalled:` line to post. Otherwise it blocks. stop_hook_active
 * frees nothing, and nothing the model writes ends a hold: not a commit, a rerun, a release, a deleted marker, an unsigned
 * or edited proof, a background shell or monitor, another chat's Need: line. `log` holds the case and counts, no text. A
 * check that cannot run lets the stop through (case 'error'), so a bug never traps a person's chat.
 */
export function keepStop({ event = {}, goal = null, state = {}, hold = null, limits = {} } = {}) {
  const L = { ...KEEP_LIMITS, ...(limits || {}) };
  const allow = (kase, line, more = {}, next = hold) => ({ decision: 'allow', case: kase, message: '', line, next, log: { case: kase, job: goal?.id ? cut(goal.id, 40) : '', ...(more.log || {}) }, ...(more.extra || {}) });
  try {
    if (!goal || typeof goal.id !== 'string' || !goal.id.trim()) return allow('no goal', 0);
    if (goal.standAside === true) return allow('stand aside', 0);
    const st = state || {};
    const now = Number.isFinite(st.now) ? st.now : null;
    const total = Number.isFinite(st.tokens?.total) ? st.tokens.total : null;
    const session = String(event?.session_id ?? '');
    const h = hold && hold.job === goal.id
      ? { ...hold }
      : { job: goal.id, best: 0, blocks: 0, jobBlocks: 0, session, tokensAtProgress: total ?? 0, progressAt: now };
    if (h.session !== session) { h.session = session; h.tokensAtProgress = total ?? 0; }
    const p = goal.forged === true ? { status: 'goal edited', proven: false, count: null, total: 0, open: '' }
      : goal.kind === 'queue'
      ? queueState(goal, st.queue)
      : proofState({ text: st.proof, key: st.key, head: st.head, dirty: st.dirty, job: goal.id, expected: goal.expected });
    if (typeof p.count === 'number' && p.count > (h.best ?? 0)) Object.assign(h, { best: p.count, blocks: 0, tokensAtProgress: total ?? h.tokensAtProgress, progressAt: now });
    const counts = { count: p.count, best: h.best, blocks: h.blocks, jobBlocks: h.jobBlocks };
    const limit = personLimit({ records: st.records, transcript: st.transcript, room: st.room, key: st.key });
    if (limit.limit) return allow('limit', KEEP_LINES.keep, { log: { from: limit.from, ...counts } }, h);
    if (p.proven) return allow('proven', KEEP_LINES.keep, { log: counts }, h);
    const wall = wallOf({ goal, posts: st.posts, lastMessage: event?.last_assistant_message, since: limit.typedAt });
    if (wall.wall) return allow('wall', KEEP_LINES.keep, { log: { how: wall.how, kind: wall.kind, ...counts } }, h);
    const wait = waitingOn({ event, localNow: st.localNow, within: L.cronMinutes });
    if (wait) return allow('waiting', KEEP_LINES.keep, { log: { on: wait.on, ...counts } }, h);
    const since = total !== null ? total - (h.tokensAtProgress ?? 0) : 0;
    const window = Number.isFinite(st.tokens?.window) ? st.tokens.window : 0;
    const cap = h.blocks >= L.blocksNoProgress ? ['blocks without progress', KEEP_LINES.noProgress]
      : since >= L.tokensNoProgress ? ['tokens without progress', KEEP_LINES.noProgress]
        : h.jobBlocks >= L.blocksPerJob ? ['blocks per job', KEEP_LINES.perJob]
          : window >= L.tokensPerWindow ? ['tokens per chat', KEEP_LINES.perChat] : null;
    if (cap) {
      const minutes = now !== null && Number.isFinite(h.progressAt) ? Math.max(0, Math.floor((now - h.progressAt) / 60000)) : 0;
      const stalled = `Stalled: ${cut(goal.id, 40)} ${cut(st.machine || 'here', 40).replace(/\s+/g, '-')} ${minutes} min no progress`;
      return allow('cap', cap[1], { log: { cap: cap[0], tokensSince: since, window, ...counts }, extra: { stalled } }, { ...h, capped: cap[0] });
    }
    const next = { ...h, blocks: h.blocks + 1, jobBlocks: (h.jobBlocks ?? 0) + 1 };
    delete next.capped;
    return { decision: 'block', case: 'held', message: keepReason({ goal, p, state: st, wall }), line: KEEP_LINES.keep, next, log: { case: 'held', job: cut(goal.id, 40), status: p.status, ...counts, blocks: next.blocks, jobBlocks: next.jobBlocks, ...(wall.usage ? { wall: 'usage' } : {}) } };
  } catch (e) {
    return allow('error', KEEP_LINES.keep, { log: { error: cut(e?.message || String(e), 120) } });
  }
}

// ---- 11. The hook's answers (job cl4) ------------------------------------------------------------------------------
//
// Job cl4 wires the rules above to Claude Code's hooks, as job cl1 measured them on Claude Code 2.1.308
// (research/R30-core-loop/hooks-measured.md): a PreToolUse deny stops an Agent spawn and a Workflow run (§1), SubagentStart's
// additionalContext reaches the subagent (§2), SessionStart fires after a compaction with source "compact" and its context
// reaches the next request (§4), and a claude -p run loads the plugin's hooks (§5). TaskCompleted blocks as well (§3), but
// no rule rides it (revise.md T8), so it is not wired. Pure, like the rest: the runner (12) reads and passes.

/**
 * The one command every gate hook in hooks.json runs. The shell looks for .aisle-job in the chat's project folder
 * (CLAUDE_PROJECT_DIR) and in the hook's own folder, and ends at once, printing nothing, when neither holds one: a chat
 * without a job pays only bash starting, and node never starts (D113). Where one is, node runs the runner below.
 */
export const HOOK_COMMAND = '[ -e "$CLAUDE_PROJECT_DIR/.aisle-job" ] || [ -e .aisle-job ] || exit 0; exec node "${CLAUDE_PLUGIN_ROOT}/hooks/gate.mjs" hook';
/** The events the gate's hooks run on; any other event, the runner leaves alone. */
export const HOOK_EVENTS = Object.freeze(['SessionStart', 'SubagentStart', 'SubagentStop', 'PreToolUse', 'Stop']);
/** The job's two files the runner writes, beside .aisle-job (both in WORKER_FILES: gitignored, never merged). */
export const USAGE_FILE = '.aisle-job.usage';
export const LOG_FILE = '.aisle-job.log';

const count = (n) => (typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : 0);
const USAGE_IDS = 64;

/**
 * A transcript's text (whole JSONL lines) → its tokens added to `prior` ({ context, output, ids }): one count per model
 * reply, as research/R20-aisle-system/sample-tokens.mjs counts (Claude Code writes one line per content block, each with
 * the reply's message.id and usage). Context is input + cache read + cache write, output is output: the units of
 * aisle/GATE.md line 11 (revise.md T9). A reply seen again with larger numbers adds only the difference; the last
 * USAGE_IDS replies are kept for that, so a tail read from a kept offset counts as a whole read does.
 */
export function tallyUsage(text, prior = {}) {
  let context = count(prior.context), output = count(prior.output);
  const ids = Array.isArray(prior.ids) ? prior.ids.filter(Array.isArray).map((x) => [String(x[0]), count(x[1]), count(x[2])]) : [];
  for (const line of String(text ?? '').split('\n')) {
    if (!line.includes('"assistant"')) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    const m = o && o.type === 'assistant' ? o.message : null;
    const u = m && m.usage;
    if (!u || typeof u !== 'object') continue;
    const c = count(u.input_tokens) + count(u.cache_read_input_tokens) + count(u.cache_creation_input_tokens);
    const out = count(u.output_tokens);
    const id = String(m.id || o.requestId || o.uuid || '');
    const seen = id ? ids.find((x) => x[0] === id) : null;
    if (seen) {
      if (c > seen[1]) { context += c - seen[1]; seen[1] = c; }
      if (out > seen[2]) { output += out - seen[2]; seen[2] = out; }
      continue;
    }
    context += c;
    output += out;
    if (id) { ids.push([id, c, out]); if (ids.length > USAGE_IDS) ids.shift(); }
  }
  return { context, output, ids };
}

/** The job log's lines (JSONL) → those of this job as it was taken now (a job taken again counts afresh). */
function jobLog(text, { job, taken }) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    let o;
    try { o = JSON.parse(line); } catch { continue; }
    if (o && o.job === job && o.taken === taken) out.push(o);
  }
  return out;
}

/**
 * How many of this job's subagents are alive in this session, from the SubagentStart and SubagentStop lines the hooks
 * logged (part 1b §1b). A stop with no start, the compaction's own forked agent (an agent_id and an empty agent_type, cl1
 * §4), counts nothing; a session's subagents are its own, so one that died leaves none alive in the next.
 */
export function subagentsAlive(logText, { job, taken, session }) {
  const live = new Set();
  for (const o of jobLog(logText, { job, taken })) {
    if (o.session !== session || !o.agent_id) continue;
    if (o.ev === 'subagent-start' && o.agent_type) live.add(o.agent_id);
    else if (o.ev === 'subagent-stop') live.delete(o.agent_id);
  }
  return live.size;
}

/** How many workflows this job has started (the Workflow calls the gate let through), for a GATE.md that allows some. */
export const workflowsStarted = (logText, { job, taken }) => jobLog(logText, { job, taken }).filter((o) => o.ev === 'workflow').length;

/** `git status --porcelain` → whether the worktree holds a change, the worker's own files (WORKER_FILES) aside. */
export function dirtyOf(porcelain) {
  return String(porcelain ?? '').split(/\r?\n/).some((l) => {
    if (l.length < 4) return false;
    let p = l.slice(3);
    if (p.includes(' -> ')) p = p.slice(p.lastIndexOf(' -> ') + 4);
    return !WORKER_FILES.includes(p.replace(/^"(.*)"$/, '$1'));
  });
}

/**
 * The gate's result → what the hook prints: PreToolUse's deny as JSON with exit 0 (cl1 §1: an exit 2 shows the model the
 * hook's own command line), Stop's hold as decision "block", and nothing at all for an allow. Never "allow": that would
 * skip the person's own permission prompt. A note (fail-open, or a "guide" line) goes to the log, not to the chat.
 */
export function hookAnswer(event, res) {
  if (!res || res.decision !== 'deny' || !res.message) return '';
  if (event?.hook_event_name === 'PreToolUse') return JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: res.message } });
  if (event?.hook_event_name === 'Stop') return JSON.stringify({ decision: 'block', reason: res.message });
  return '';
}

/** startContext()'s text → what SessionStart and SubagentStart print, as cl1 measured it reaching the model, or nothing. */
export function startAnswer(event, context) {
  const name = event?.hook_event_name;
  if (!context || (name !== 'SessionStart' && name !== 'SubagentStart')) return '';
  return JSON.stringify({ hookSpecificOutput: { hookEventName: name, additionalContext: context } });
}

/**
 * A hook's transcript_path → the session's own transcript and its subagents' folder (Claude Code 2.1 writes a subagent's
 * replies to <session>/subagents/agent-<id>.jsonl beside <session>.jsonl), with "/" for every separator.
 */
export function transcriptFilesOf(transcriptPath) {
  const p = String(transcriptPath ?? '').replace(/\\/g, '/');
  const main = /\/subagents\/agent-[^/]+\.jsonl$/.test(p) ? `${p.replace(/\/subagents\/agent-[^/]+\.jsonl$/, '')}.jsonl` : p;
  return { main, subagents: `${main.replace(/\.jsonl$/, '')}/subagents` };
}

// ---- 12. The hook's runner (job cl4): the one part of this file that reads files, the clock and the environment -----
//
// hooks.json's HOOK_COMMAND runs `node gate.mjs hook`, and only in a folder that holds an .aisle-job. It reads the
// event (stdin); .aisle-job, and from git whether it came with the repository; aisle/GATE.md from the keeper's clone, never the worktree's own copy (cl4a/wishes.md 7); the
// transcript's tail since the offset kept in .aisle-job.usage (wishes 3); the job log, for the live subagents; the
// worktree's top folders; the staged diff on a commit (wishes 2); git status and RESUME.md's age at a stop. It writes
// .aisle-job.usage and .aisle-job.log and nothing else. A fact it cannot read is passed as missing, so each rule holds
// its own mode, as part 1b §1b says (closed: deny; open: allow, and logged). Anything else that goes wrong ends the hook
// with exit 0 and no answer, so a crash never blocks a call. Nothing here runs when the file is imported.

if (typeof process === 'object' && process.argv[2] === 'hook' && /gate\.mjs$/i.test(String(process.argv[1] || ''))) {
  runHook().then((code) => { process.exitCode = code; }, () => { process.exitCode = 0; });
}

async function runHook() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  let event;
  try { event = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return 0; }
  if (!event || typeof event !== 'object' || Array.isArray(event) || !HOOK_EVENTS.includes(event.hook_event_name)) return 0;
  if (event.hook_event_name === 'PreToolUse' && typeof event.tool_name !== 'string') return 0;
  const tools = { fs: await import('node:fs'), path: await import('node:path'), os: await import('node:os'), cp: await import('node:child_process'), event };
  const found = findJob(tools, [event.cwd, process.cwd(), process.env.CLAUDE_PROJECT_DIR]);
  if (!found) return 0;
  const io = { ...tools, ...found, now: Date.now(), began: Math.floor(performance.timeOrigin), session: String(event.session_id ?? '') };
  try {
    const out = answer(io);
    if (out) process.stdout.write(`${out}\n`);
  } catch (e) {
    note(io, { ev: 'error', error: cut(e?.message || String(e), 120) });
  }
  return 0;
}

/** The first folder of `dirs` whose .aisle-job names a job taken on this computer → { root, job }, or null. */
function findJob(tools, dirs) {
  for (const d of dirs) {
    if (typeof d !== 'string' || !d.trim()) continue;
    const root = d.trim().replace(/(?<=[^:\\/])[\\/]+$/, '');
    let text;
    try { text = tools.fs.readFileSync(`${root}/${JOB_FILE}`, 'utf8'); } catch { continue; }
    const job = readJob(text);
    if (job && !cameAlong(tools, root)) return { root, job };
  }
  return null;
}

/**
 * Whether the job file in `root` came with the repository: git tracks it, or cannot say in a folder that has one. The file is
 * written on the computer that takes the job and never committed (tools/job.mjs), so one that came along is nobody's job
 * here, and is read as none. Asked of git at every start; at a call only when the job log holds nothing of this session,
 * whose id no committed file can know. With no git, and when git takes too long, the file is read as before.
 */
function cameAlong({ fs, path, cp, event }, root) {
  const id = String(event.session_id ?? '');
  if (id && !/Start$/.test(event.hook_event_name)) {
    try { if (fs.readFileSync(`${root}/${LOG_FILE}`, 'utf8').includes(`"session":${JSON.stringify(id)}`)) return false; } catch { /* no log yet: git is asked */ }
  }
  // Windows and macOS open ".Aisle-Job" by this name too.
  const name = process.platform === 'win32' || process.platform === 'darwin' ? `:(icase)${JOB_FILE}` : JOB_FILE;
  const env = gitEnv({ fs, path }, root);
  if (!env) return false;   // the foreman wrote the file, whatever git stands there by now
  const r = cp.spawnSync('git', ['-c', 'safe.bareRepository=explicit', '-c', 'core.fsmonitor=false', '-C', root, 'ls-files', '--error-unmatch', '--', name], { env, timeout: 5000, windowsHide: true, stdio: 'ignore' });
  if (r.status !== 128) return r.status === 0;
  for (let d = path.resolve(root), up = ''; d !== up; up = d, d = path.dirname(d)) if (fs.existsSync(path.join(d, '.git'))) return true;
  return false;
}

/**
 * What git is given for the gate's own looks into a job's folder (job a11a). The gate runs outside a worker's sandbox, so in a folder that
 * a foreman made git is asked as that foreman asks it (AISLE_GIT, set where the worker starts), whatever the worker left in the project's
 * .git. → the environment, or null where the folder's .git is not the file any more that it was made with: that git is not asked at all.
 */
function gitEnv({ fs, path }, root) {
  if (!process.env.AISLE_GIT) return process.env;
  const at = (p) => { let x = path.resolve(root, p); try { x = fs.realpathSync(x); } catch { /* as it is written */ } return process.platform === 'linux' ? x : x.toLowerCase(); };
  try {
    const look = JSON.parse(process.env.AISLE_GIT), to = /^gitdir: (.+?)\s*$/.exec(fs.readFileSync(`${root}/.git`, 'utf8'))[1];
    return at(to) === at(path.dirname(look.GIT_INDEX_FILE)) ? { ...process.env, ...look } : null;
  } catch { return null; }
}

/** One line in the job log: when, which job and session, what; never a tool's input or a message's text. */
function note(io, o) {
  try {
    io.fs.appendFileSync(`${io.root}/${LOG_FILE}`, `${JSON.stringify({ at: new Date(io.now).toISOString(), job: io.job.id, taken: io.job.taken, session: io.session, ...o })}\n`);
  } catch {
    // The log is the measurement's, not the gate's: a call is never refused for it.
  }
}

/** The event → what the hook prints. */
function answer(io) {
  const { event, job } = io;
  const name = event.hook_event_name;
  const agent = () => ({ agent_id: cut(event.agent_id ?? '', 80), agent_type: cut(event.agent_type ?? '', 80) });
  if (name === 'SessionStart') {
    const context = startContext({ event, job });
    const g = keeperGate(io);
    // The dose (revise.md T1): each start that served the packet; and the rules file's problems (cl4a/wishes.md 10).
    note(io, { ev: 'start', source: cut(event.source ?? '', 20), served: context.length, ...(g.problems.length ? { gateProblems: g.problems.map((p) => cut(p, 120)) } : {}) });
    return startAnswer(event, context);
  }
  if (name === 'SubagentStart') {
    note(io, { ev: 'subagent-start', ...agent() });
    return startAnswer(event, startContext({ event, job }));
  }
  if (name === 'SubagentStop') {
    note(io, { ev: 'subagent-stop', ...agent() });
    return '';
  }
  const state = name === 'Stop' ? stopState(io) : toolState(io);
  const res = gate({ event, job, state, gate: keeperGate(io).gate });
  const tool = name === 'Stop' ? 'Stop' : cut(event.tool_name, 80);
  for (const n of res.notes || []) note(io, { ev: 'note', rule: n.rule, line: n.line, tool, ...(n.failed ? { failed: true } : {}), ...(n.guide ? { guide: true } : {}) });
  if (res.decision === 'deny') note(io, { ev: 'deny', rule: res.rule, line: res.line, tool, ...(res.failed ? { failed: true } : {}), ...(event.agent_id ? agent() : {}) });
  else if (name === 'PreToolUse' && event.tool_name === 'Workflow') note(io, { ev: 'workflow' });
  return hookAnswer(event, res);
}

const NO_GATE = Object.freeze({ gate: null, problems: [] });
/**
 * The rules from the keeper's clone (cl4a/wishes.md 7: the worktree's own aisle/GATE.md is the worker's to touch): the
 * main clone the worktree's .git file points to, or the folder itself when it is that clone. None found: null, AO's
 * numbers (pinned by test/gate.test.mjs to AO's file).
 */
function keeperGate({ fs, path, root }) {
  try {
    const dotGit = path.join(root, '.git');
    let main = root;
    if (!fs.statSync(dotGit).isDirectory()) {
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(fs.readFileSync(dotGit, 'utf8'));
      if (!m) return NO_GATE;
      const gitdir = path.resolve(root, m[1]);
      const common = path.resolve(gitdir, fs.readFileSync(path.join(gitdir, 'commondir'), 'utf8').trim());
      if (path.basename(common) !== '.git') return NO_GATE;
      main = path.dirname(common);
    }
    const g = parseGate(fs.readFileSync(path.join(main, GATE_FILE), 'utf8'));
    return { gate: g, problems: g.problems };
  } catch {
    return NO_GATE;
  }
}

/**
 * A path inside `root` as the disk spells it, name by name; a name that is not there yet stays as it is written. A disk that opens
 * README.md for "readme.md" (Windows, most Macs) says that "readme.md" is there, while the folder's list has only the other spelling.
 */
export function asOnDisk({ fs }, root, rel) {
  let dir = root;
  return rel.split('/').map((seg) => {
    let on = seg;
    try {
      const names = fs.readdirSync(dir);
      if (!names.includes(seg) && fs.existsSync(`${dir}/${seg}`)) {
        // A short name of Windows (README~1.MD) is in no list: the disk says which name it stands for.
        on = names.find((n) => lowPath(n) === lowPath(seg)) ?? fs.realpathSync.native(`${dir}/${seg}`).split(/[\\/]/).pop();
        if (!names.includes(on)) on = seg;
      }
    } catch { /* a folder that is not there yet */ }
    dir = `${dir}/${on}`;
    return on;
  }).join('/');
}

/** What the rules need on a PreToolUse call (cl4a/wishes.md 4), each read only for the tools that use it. */
function toolState(io) {
  const { fs, os, event, root, job } = io;
  const tool = event.tool_name;
  const state = { root };
  const t = countTokens(io);
  if (t.error) state.tokensError = t.error;
  else state.tokens = t.tokens;
  if (SHELL_TOOLS.has(tool) || EDIT_TOOLS.has(tool)) {
    state.tempDirs = [...new Set([os.tmpdir(), process.env.TEMP, process.env.TMP, process.env.TMPDIR].filter((d) => typeof d === 'string' && d.trim()))];
  }
  if (EDIT_TOOLS.has(tool)) {
    try {
      const at = placePath(toolPath(event), { root, cwd: event.cwd });
      if (at.inside) state.onDisk = asOnDisk(io, root, at.rel);
    } catch { /* the rule says what is wrong with the path */ }
  }
  if (SHELL_TOOLS.has(tool)) {
    try { state.topFolders = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch { /* the rule logs it */ }
    const command = String(event.tool_input?.command ?? '');
    if (/\bcommit\b|--continue\b/.test(command)) {
      let what = { takes: 'disk' };
      try {
        const cmds = shellCommands(command, { powershell: tool === 'PowerShell' });
        what = takenHere(io, command, withCwd(cmds, { event: { cwd: event.cwd || root }, state }));
        // (Windows PowerShell writes behind that file in letters that git cannot read.)
        if (tool !== 'PowerShell' && placePath('.gitignore', { root, cwd: event.cwd || root }).rel === '.gitignore') what.ignored = ignoredFirst(command, cmds);
      } catch { /* a line that cannot be taken apart: all of it */ }
      const scan = commitLook(io, what);
      if (scan) state.scan = scan;
    }
  }
  if (tool === 'Agent' || tool === 'Task' || tool === 'Workflow') {
    let log = null;
    try { log = fs.readFileSync(`${root}/${LOG_FILE}`, 'utf8'); } catch (e) { if (e?.code === 'ENOENT') log = ''; }
    if (log !== null) {
      state.subagentsAlive = subagentsAlive(log, { job: job.id, taken: job.taken, session: io.session });
      state.workflows = workflowsStarted(log, { job: job.id, taken: job.taken });
    }
  }
  return state;
}

/** What the stop rule needs: whether the worktree holds a change (git status, the worker's files aside) and RESUME.md's age. */
function stopState({ fs, path, cp, root, now }) {
  const state = { root };
  try { state.resumeAgeMinutes = (now - fs.statSync(`${root}/RESUME.md`).mtimeMs) / 60000; } catch (e) { if (e?.code === 'ENOENT') state.resumeAgeMinutes = null; }
  const env = fs.existsSync(`${root}/.git`) && gitEnv({ fs, path }, root);
  if (env) {
    const r = cp.spawnSync('git', ['-c', 'core.fsmonitor=false', '-C', root, 'status', '--porcelain', '--untracked-files=normal', ...(process.env.AISLE_GIT ? ['--ignore-submodules=dirty'] : [])], { env, encoding: 'utf8', timeout: 15000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    if (r.status === 0) state.dirty = dirtyOf(r.stdout);
  }
  return state;
}

/**
 * commitTakes for the job's folder, `cmds` with the folder each runs in: a path as git reads it from the top. One that nobody can place in there makes it all of the disk; what git adds in
 * another folder, one that the line tells and that is there, is none of this one's files.
 */
function takenHere({ fs, root }, command, cmds) {
  const words = cmds.map((c) => c.w), told = foldersTold(command, words), pointed = POINTED.test(command), seen = new Map(), real = (dir) => fs.realpathSync.native(dir);
  const named = (to) => { const { lead, segs } = splitPath(to), dir = `${lead}${segs.join('/')}`; try { return fs.statSync(dir).isDirectory() ? real(dir) : ''; } catch { return ''; } };
  // The folder of a git command as this computer names it, '' when nobody can tell it or it is not there.
  const folder = (at) => { const to = told[at] ? gitFolder(gitSub(words[at]), cmds[at].cwd, pointed) : null; return to === null ? '' : seen.get(to) ?? seen.set(to, named(to)).get(to); };
  const top = real(root), away = (w, at) => { if (progName(w[0]) !== 'git' || makesCommit(gitSub(w))) return false; const dir = folder(at); return dir !== '' && !placePath(dir, { root: top }).inside; };
  const { takes, paths, ended } = commitTakes(words.map((w, at) => (away(w, at) ? Object.assign([], { anew: w.anew }) : w))), here = [];
  let all = takes;
  for (const { path, at, ...how } of paths) {
    const dir = folder(at);
    if (dir && !placePath(dir, { root: top }).inside) continue;
    if (!dir) all = 'disk';
    // Where nobody can tell the folder, what is forced in is looked for where the line starts and where its words lead.
    for (const cwd of dir ? [dir] : how.forced ? [cmds[0].cwd, cmds[at].cwd] : []) {
      const to = path === ':/' ? { inside: true, rel: '' } : [root, top].map((r) => placePath(path, { root: r, cwd })).find((p) => p.inside);
      if (to) here.push({ path: to.rel ? `:(top)${to.rel}` : ':/', ...how }); else all = 'disk';
    }
  }
  return { takes: all, paths: here, ended };
}

/**
 * What a commit would take, looked through for secrets by lookSteps, whose answers it gives; `what`: takenHere's. { moved }: see gitEnv. Under a foreman git is asked in a folder of the
 * foreman's own, which knows nothing of a merge in this one. Which commit stands on its other side is then read from the file in this folder's own git, and no git runs in there, as a
 * worker's settings for it could start a program. core.quotePath=false: git writes a name with letters outside ASCII as it is, in each answer the same.
 */
export function commitLook({ fs, path, cp, root, began = Date.now() }, what) {
  const env = gitEnv({ fs, path }, root);
  if (!env) return { moved: true };
  if (!fs.existsSync(`${root}/.git`)) return undefined;
  const own = process.env.AISLE_GIT && env.GIT_INDEX_FILE ? path.dirname(env.GIT_INDEX_FILE) : '';
  const answer = ({ git, head, file, from, size, brief }) => {
    const left = () => began + LOOK_MS + (brief ? MARK_MS : 0) - Date.now();
    if (left() <= 0) return { late: true };
    let h;
    try {
      if (file && !from && fs.lstatSync(`${root}/${file}`).isSymbolicLink()) return { code: 0, out: fs.readlinkSync(`${root}/${file}`) };
      if (file || (head && own)) {
        h = fs.openSync(file ? `${root}/${file}` : `${own}/${head}`, 'r');
        const b = Buffer.alloc(size ?? 200), out = b.toString('utf8', 0, fs.readSync(h, b, 0, b.length, from ?? 0)), commit = /^[0-9a-f]{40,64}(?=\s|$)/.exec(out)?.[0];
        return file ? { code: 0, out } : { code: commit ? 0 : 1, out: commit };
      }
    } catch { return { code: 1 }; } finally { if (h !== undefined) fs.closeSync(h); }
    const ask = () => cp.spawnSync('git', ['-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', '-C', root, ...(git ?? ['rev-parse', '-q', '--verify', `${head}^{}`])], { env, encoding: 'utf8', timeout: Math.max(1, left()), maxBuffer: SAID_BYTES, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let r = ask();
    // A busy Windows does not always start a program, or it ends one with a code that git never has: once more.
    if (!/^(?:ENOBUFS|ETIMEDOUT)$/.test(r.error?.code ?? '') && !(r.status >= 0 && r.status < 256 && r.status !== null)) r = ask();
    return r.error?.code === 'ENOBUFS' ? { much: true } : r.error?.code === 'ETIMEDOUT' ? { late: true } : { code: r.status, out: r.stdout };
  };
  const steps = lookSteps(what);
  let step = steps.next();
  while (!step.done) step = steps.next(answer(step.value));
  return step.value;
}

/**
 * The job's tokens so far → { tokens } or { error }: the session's transcript and its subagents', each read from the
 * offset .aisle-job.usage keeps for it (part 1b §1b), for this job as taken now. A transcript not written yet counts 0.
 */
function countTokens({ fs, event, root, job }) {
  const tp = event.transcript_path;
  if (typeof tp !== 'string' || !tp.trim()) return { error: 'the hook was given no transcript_path' };
  const { main, subagents } = transcriptFilesOf(tp);
  const files = [main];
  try {
    for (const f of fs.readdirSync(subagents)) if (/\.jsonl$/i.test(f)) files.push(`${subagents}/${f}`);
  } catch (e) {
    if (e?.code !== 'ENOENT' && e?.code !== 'ENOTDIR') return { error: `the subagents' transcripts cannot be listed (${cut(e?.code || e?.message, 30)})` };
  }
  const usagePath = `${root}/${USAGE_FILE}`;
  let usage = null;
  try { usage = JSON.parse(fs.readFileSync(usagePath, 'utf8')); } catch { /* none yet: from 0 */ }
  if (!usage || usage.job !== job.id || usage.taken !== job.taken || !usage.files || typeof usage.files !== 'object') usage = { job: job.id, taken: job.taken, files: {} };
  const fresh = () => ({ offset: 0, context: 0, output: 0, ids: [] });
  try {
    for (const f of files) {
      let rec = usage.files[f] && typeof usage.files[f].offset === 'number' ? usage.files[f] : fresh();
      let size;
      try { size = fs.statSync(f).size; } catch (e) { if (e?.code === 'ENOENT' && !rec.offset) continue; throw e; }
      if (size < rec.offset) rec = fresh();
      if (size > rec.offset) rec = readTail(fs, f, rec, size);
      usage.files[f] = rec;
    }
  } catch (e) {
    return { error: `the transcript cannot be read (${cut(e?.code || e?.message || String(e), 40)})` };
  }
  const tmp = `${usagePath}.${process.pid}.tmp`;
  try { fs.writeFileSync(tmp, JSON.stringify(usage)); fs.renameSync(tmp, usagePath); } catch { try { fs.unlinkSync(tmp); } catch { /* gone */ } }
  let context = 0, output = 0;
  for (const r of Object.values(usage.files)) { context += count(r.context); output += count(r.output); }
  return { tokens: { context, output } };
}

/** A transcript from `rec.offset` to `size` → the kept tally, moved on to the last whole line read. */
function readTail(fs, file, rec, size) {
  const fd = fs.openSync(file, 'r');
  try {
    let at = rec.offset, tally = rec, carry = Buffer.alloc(0);
    while (at < size) {
      const n = Math.min(8 * 1024 * 1024, size - at);
      const buf = Buffer.alloc(n);
      const got = fs.readSync(fd, buf, 0, n, at);
      if (got <= 0) break;
      at += got;
      const all = carry.length ? Buffer.concat([carry, buf.subarray(0, got)]) : buf.subarray(0, got);
      const nl = all.lastIndexOf(10);
      if (nl < 0) { carry = all; continue; }
      tally = tallyUsage(all.subarray(0, nl + 1).toString('utf8'), tally);
      carry = all.subarray(nl + 1);
    }
    return { offset: at - carry.length, context: tally.context, output: tally.output, ids: tally.ids };
  } finally {
    fs.closeSync(fd);
  }
}
