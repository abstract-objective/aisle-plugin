// "Don't ask me" (D118, job a12): the shell reader and the secret checks the acting guard needs, copied from gate.mjs
// (sections 2 to 4 and 7), each one byte for byte, blanks and the word export aside; test/acting-shell.test.mjs pins
// every copy to its source. Why a copy: the hooks module (index.mjs, which loads acting.mjs and acting-rules.mjs) may
// import only files with no dynamic import(), and gate.mjs's runner (section 12, job cl4) has them. This file imports
// nothing, names no process, clock, environment or file system, and serves only acting.mjs and acting-rules.mjs.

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

/** Text as one line. */
const flat = (text) => String(text ?? '').replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').replace(/\s+/g, ' ').trim();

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

/** The project's root: the folder that holds .aisle-job, else the hook's cwd. */
const rootOf = (ctx) => ctx.state.root || ctx.event.cwd || '';

// Words that run the command after them, and the options of theirs that take a value (review R3).
const WRAPPERS = new Set(['sudo', 'doas', 'env', 'command', 'builtin', 'exec', 'nohup', 'setsid', 'time', 'nice', 'ionice', 'timeout', 'stdbuf', 'xargs', 'busybox', 'winpty']);

const WRAPPER_ARGS = {
  nice: /^-n$/, timeout: /^-(s|k)$|^--(signal|kill-after)$/, sudo: /^-(u|g|C|D|h|p|r|t|U)$/, env: /^-(u|C)$|^--(unset|chdir)$/, doas: /^-(u|C)$/, ionice: /^-(c|n)$/,
  xargs: /^-(n|L|I|P|s|d|E|a)$|^--(max-args|max-lines|replace|max-procs|max-chars|delimiter|eof|arg-file)$/, stdbuf: /^-(i|o|e)$/,
};

// Shell words in front of a command: "if git push; then ...", "{ git push; }", "! git push".
const KEYWORDS = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', '{', '}', 'coproc']);

export const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);

/** A file's name that stands for the input itself. */
export const INPUT = /^(-|\/dev\/(stdin|fd\/\d+)|\/proc\/self\/fd\/\d+)$/;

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
