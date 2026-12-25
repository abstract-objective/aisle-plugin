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
    if (win && seg !== '.' && seg !== '..') seg = seg.split(':')[0].replace(/[. ]+$/, '');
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
const KEYWORDS = new Set(['then', 'do', 'else', 'elif', 'if', 'while', 'until', '!', '{', '}']);

export const SHELLS = new Set(['bash', 'sh', 'zsh', 'dash', 'ksh']);

// powershell's options that take a value, before its command.
const PS_ARGS = /^-(ExecutionPolicy|ep|ex|WindowStyle|w|win|Version|v|WorkingDirectory|wd|ConfigurationName|config|OutputFormat|of|o|InputFormat|if|inp|PSConsoleFile|psc|EncodedCommand|e|ec|enc)$/i;

/** A file's name that stands for the input itself. */
export const INPUT = /^(-|\/dev\/(stdin|fd\/\d+)|\/proc\/self\/fd\/\d+)$/;

/** Whether a comment starts at s[i]: a "#" where a word would start. What stands from it to the line's end is never run. */
const startsComment = (s, i) => s[i] === '#' && (i === 0 || ' \t\r\n;&|'.includes(s[i - 1]));
/** Where the comment at s[i] ends: at the line's end, or, inside backticks (`ticked`), at the one that closes them. */
function commentEnd(s, i, ticked) {
  while (i < s.length && s[i] !== '\n' && s[i] !== '\r' && !(ticked && s[i] === '`')) i++;
  return i;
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

/** The index of the ")" that closes the "(" at s[open] of a "$(", past quotes, comments (when `comments`) and heredoc bodies inside it, or the end. */
function substEnd(s, open, lastOf, comments) {
  let level = 0, braces = 0, ticked = false, escaped = -1, pending = [];
  for (let j = open; j < s.length; j++) {
    const c = s[j];
    if (c === '\\') { escaped = ++j; continue; }
    if (c === '$' && s[j + 1] === '$') { escaped = ++j; continue; }
    if (c === '$' && s[j + 1] === '{') braces++;
    else if (c === '}' && braces) braces--;
    else if (c === '`') ticked = !ticked;
    if (comments && !braces && j - 1 !== escaped && startsComment(s, j)) { j = commentEnd(s, j, ticked) - 1; continue; }
    if (c === "'" && s[j - 1] === '$' && j - 1 !== escaped) { for (j++; j < s.length && s[j] !== "'"; j++) if (s[j] === '\\') j++; continue; }
    if (c === "'") { const k = s.indexOf("'", j + 1); j = k < 0 ? s.length : k; continue; }
    if (c === '"') { let k = j + 1; while (k < s.length && s[k] !== '"') k += s[k] === '\\' ? 2 : 1; j = k; continue; }
    if (s.startsWith('<<<', j)) { j += 2; continue; }
    if (c === '<' && s[j + 1] === '<') { const h = heredocWord(s, j); if (h) { pending.push(h); j = h.end - 1; continue; } }
    if (c === '\n' && pending.length) { for (const h of pending) { const end = heredocEnd(s, j + 1, h, lastOf, true); if (end >= 0) j = end; } pending = []; continue; }
    if (c === '(') level++;
    else if (c === ')' && --level === 0) return j;
  }
  return s.length;
}

/** A substitution that brings in a text from an address or a file. */
const BRINGS_TEXT = /\b(curl|wget|iwr|irm|cat|head|tail|base64)\b|</;

/** What the shell runs inside a heredoc's body when the heredoc's word has no quotes: the text of each "$( )" and of each pair of backticks. */
function bodySubsts(body, comments) {
  const found = [], lastOf = lastLines(body);
  for (let i = 0; i < body.length; i++) {
    if (body[i] === '\\') { i++; continue; }
    const tick = body[i] === '`';
    const end = tick ? body.indexOf('`', i + 1) : body[i] === '$' && body[i + 1] === '(' ? substEnd(body, i + 1, lastOf, comments) : -1;
    if (end < 0) continue;
    found.push(body.slice(i + (tick ? 1 : 2), end));
    i = end;
  }
  return found;
}

/**
 * A command line → its simple commands, each as words: cut at ; & | ( ) newlines, $( and backticks (in PowerShell a
 * backtick escapes), quotes and comments taken off. A heredoc's body ("<<EOF ... EOF") and a PowerShell here-string
 * ("@' ... '@") are data, never commands (review R1), but for what the shell runs in it: bodySubsts. What stands after a
 * quote that never closes is read as commands too. A "#" may start no comment, as in "[[ $a =~ ( #) ]]", so each comment's
 * own text is read as well, and then the whole text, both with `comments` false, where "#" is a letter. Their commands come
 * last, the whole text's only when they are not the same as before, and the first of them is marked `anew`. A redirect's file
 * is no word of the command: each command array carries it, not enumerable, as `out` (written by > or >>) or `in` (read by <),
 * and `here` when the command's input stands in the line: a heredoc, "<<<" and a text, or a file's name, with no text in it
 * that the shell brings in; "2>&1" is no file. A command inside "$( )", bash -c, sh -c, eval, Invoke-Expression, powershell
 * (with or without -Command), cmd /c or wsl is read too, three deep at most.
 * A sieve, said so in part 1b: it reads the command a model writes plainly, not one built to hide.
 */
export function shellCommands(command, { powershell = false, comments = true } = {}, depth = 0) {
  // PowerShell takes the curly quotes for quotes, so `s` says where one is; what is said of the text, and handed on, is cut out of it as it came (`raw`).
  const raw = String(command ?? ''), s = powershell ? raw.replace(/[\u201C-\u201E]/g, '"').replace(/[\u2018-\u201B]/g, "'") : raw;
  const out = [], inner = [], asides = [], lastOf = lastLines(s);
  // `own`, of this command: whether its input stands in the line (`here`), the texts after "<<<", whether it is a shell, and whether a "--%" stands in it (`verbatim`).
  // `filled`: the shell fills in a part of this word. `opened`: where the quote `q` opened. `braces`: how many "${" are open; `ticked`: whether a backtick is;
  // `subs`: each open "(", and whether it is a "$(", "<(" or ">(".
  let words = [], outs = [], ins = [], own = { here: false, texts: [] }, w = '', inWord = false, filled = false, q = null, opened = 0, braces = 0, ticked = false, subs = [], redir = null, pending = [];
  const endWord = () => {
    if (inWord) {
      if (redir === 'out') outs.push(w);
      else if (redir === 'in' || redir === 'aside') { ins.push(w); if (redir === 'in' && !INPUT.test(w)) own.here = true; }
      else if (redir === 'text') { if (!filled) own.here = true; own.texts.push(w); }
      else if (redir !== 'fd') { words.push(w); if (w === '--%') own.verbatim = true; }
      redir = null;
    }
    w = '';
    inWord = filled = false;
  };
  const endCmd = () => {
    endWord();
    // A text after "<<<", given to a shell, is a script, as a heredoc is.
    own.shell = SHELLS.has(progName(unwrap(words)[0]));
    if (own.shell) for (const text of own.texts) inner.push(text);
    if (words.length || outs.length || ins.length) out.push({ words, outs, ins, own });
    words = [];
    outs = [];
    ins = [];
    own = { here: false, texts: [] };
    redir = null;
  };
  const esc = powershell ? '`' : '\\';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (q === "'") { if (c === "'") q = null; else w += raw[i]; continue; }
    if (q === '$') { if (c === '\\' && i + 1 < s.length) w += s[++i]; else if (c === "'") q = null; else w += c; continue; }
    if (q === '"') {
      if (c === '"') { q = null; continue; }
      // Inside "...", bash's backslash escapes only " \ $ ` and a newline (so "C:\Users" keeps its backslashes);
      // PowerShell's backtick escapes any character.
      if (c === esc && i + 1 < s.length && (powershell || '"\\$`\n'.includes(s[i + 1]))) { w += raw[++i]; continue; }
      if (c === '$' || c === '`') filled = true;
      if (c === '$' && s[i + 1] === '(') {
        const j = substEnd(s, i + 1, lastOf, comments);
        // Right behind the quote and with no end, it is read below: the quote has no end either.
        if (j < s.length || !comments || i > opened + 1) inner.push(raw.slice(i + 2, j));
        w += raw.slice(i, j + 1);
        i = j;
        continue;
      }
      if (c === '`' && !powershell) { const j = s.indexOf('`', i + 1); inner.push(s.slice(i + 1, j < 0 ? s.length : j)); i = j < 0 ? s.length : j; continue; }
      w += raw[i];
      continue;
    }
    if (powershell && c === '@' && (s[i + 1] === "'" || s[i + 1] === '"')) {
      const open = /^@(['"])[ \t]*\r?\n/.exec(s.slice(i, i + 64));
      if (open) {
        const close = s.indexOf(`\n${open[1]}@`, i);
        const end = close < 0 ? s.length : close;
        w += raw.slice(i + open[0].length, end).replace(/\r$/, '');
        inWord = true;
        i = close < 0 ? s.length : close + 2;
        continue;
      }
    }
    // A comment, but in "${x/ #/y}" and after PowerShell's "--%"; its "<# ... #>" too.
    if (c === '$' && s[i + 1] === '{') braces++;
    else if (c === '}' && braces) braces--;
    const block = powershell && c === '<' && s[i + 1] === '#';
    if (comments && (block || (!inWord && !braces && startsComment(s, i))) && !(powershell && own.verbatim)) {
      const k = block ? s.indexOf('#>', i + 2) : 0;
      const end = !block ? commentEnd(s, i, ticked) : k < 0 ? s.length : k + 2;
      asides.push(raw.slice(i, end));
      i = end - 1;
      continue;
    }
    if (block) { w += c; inWord = true; continue; }
    // In $'it\'s' a backslash escapes; "$$" is a number, and a quote after it is a plain one.
    if (!powershell && c === '$' && s[i + 1] === '$') { w += '$$'; i++; inWord = filled = true; continue; }
    if (!powershell && c === '$' && s[i + 1] === "'") { q = '$'; opened = ++i; inWord = true; continue; }
    if (c === "'" || c === '"') { q = c; opened = i; inWord = true; continue; }
    if (c === esc && i + 1 < s.length) { if (s[i + 1] === '\n') { i++; continue; } w += raw[++i]; inWord = true; continue; }
    if (c === '$' && s[i + 1] === '(') { endCmd(); subs.push(true); i++; continue; }
    if (c === '(') subs.push('<>'.includes(s[i - 1]));
    else if (c === ')') subs.pop();
    if (c === '\n' && pending.length) {
      endCmd();
      for (const h of pending) {
        const from = i + 1, end = heredocEnd(s, from, h, lastOf, subs.at(-1));
        if (end < 0) continue;
        const body = s.slice(from, end), runs = h.quoted ? [] : bodySubsts(body, comments);
        for (const text of h.own.shell ? [body] : runs) inner.push(text);
        if (runs.some((text) => BRINGS_TEXT.test(text))) h.own.here = false;
        i = end;
      }
      pending = [];
      continue;
    }
    if (!powershell && c === '<' && s[i + 1] === '<') {
      const h = heredocWord(s, i);
      // A heredoc fed to a shell ("bash <<'EOF'") is a script: its body is read as commands, not data. "3<<EOF" is no input.
      if (h) {
        if (inWord && /^[1-9]\d*$/.test(w) && /\d/.test(s[i - 1])) { w = ''; inWord = false; } else { endWord(); own.here = true; }
        pending.push({ ...h, own });
        i = h.end - 1;
        continue;
      }
      if (s[i + 2] === '<') { endWord(); redir = 'text'; i += 2; continue; }
    }
    if (c === '>' || c === '<' || (c === '&' && s[i + 1] === '>')) {
      // "2>" and "2>&1": the 2 is a stream, no word; "&>" sends both streams. "3<" is a file beside the command's input.
      let aside = false;
      if (inWord && /^\d+$/.test(w) && /\d/.test(s[i - 1])) { aside = Number(w) > 0; w = ''; inWord = false; } else endWord();
      if (c === '&') i++;
      if (s[i] === '>' && s[i + 1] === '>') i++;
      if (s[i + 1] === '&') { i++; redir = 'fd'; } else redir = s[i] !== '<' ? 'out' : aside ? 'aside' : 'in';
      continue;
    }
    if (c === '`' && !powershell) ticked = !ticked;
    if (';&|()\n\r'.includes(c) || (c === '`' && !powershell) || (powershell && (c === '{' || c === '}'))) { endCmd(); continue; }
    if (c === ' ' || c === '\t') { endWord(); continue; }
    if (c === '$') filled = true;
    w += raw[i];
    inWord = true;
  }
  if (q && comments) inner.push(raw.slice(opened + 1));
  endCmd();
  const all = [], add = (cmds) => { for (const x of cmds) all.push(x); };
  for (const cmd of out) {
    const words2 = unwrap(cmd.words);
    if (!words2.length && !cmd.outs.length) continue;
    Object.defineProperty(words2, 'out', { value: cmd.outs });
    Object.defineProperty(words2, 'in', { value: cmd.ins });
    Object.defineProperty(words2, 'here', { value: cmd.own.here });
    all.push(words2);
    if (depth >= 3 || !words2.length) continue;
    const prog = progName(words2[0]);
    const rest = words2.slice(1);
    const more = (text, ps = false) => add(shellCommands(text, { powershell: ps, comments }, depth + 1));
    if (SHELLS.has(prog)) {
      const at = rest.findIndex((x) => /^-[a-z]*c[a-z]*$/i.test(x));
      if (at >= 0 && rest[at + 1] !== undefined) more(rest[at + 1]);
    } else if (prog === 'eval') more(rest.join(' '), powershell);
    else if (prog === 'iex' || prog === 'invoke-expression') more(rest.filter((x) => !/^-command$/i.test(x)).join(' '), true);
    else if (prog === 'powershell' || prog === 'pwsh') {
      for (let k = 0; k < rest.length; k++) {
        if (/^-(c|command)$/i.test(rest[k])) { more(rest.slice(k + 1).join(' '), true); break; }
        if (/^-(f|file)$/i.test(rest[k])) break;
        if (PS_ARGS.test(rest[k])) { k++; continue; }
        if (!rest[k].startsWith('-')) { more(rest.slice(k).join(' '), true); break; }
      }
    } else if (prog === 'cmd') {
      // To cmd, "#" starts no comment, "'" is no quote and "\" escapes nothing.
      const at = rest.findIndex((x) => /^\/[ck]$/i.test(x));
      if (at >= 0) more(rest.slice(at + 1).join(' ').replace(/[\\#']/g, '\\$&'));
    } else if (prog === 'wsl') {
      // wsl's own options, then the command, after "--" or "-e" or plainly: "wsl git push". A "#" that is still here stood in quotes.
      const run = (from) => more(rest.slice(from).join(' ').replace(/#/g, '\\#'));
      for (let k = 0; k < rest.length; k++) {
        if (/^(-d|--distribution|-u|--user|--cd|--shell-type)$/.test(rest[k])) { k++; continue; }
        if (rest[k] === '--' || rest[k] === '-e' || rest[k] === '--exec') { run(k + 1); break; }
        if (!rest[k].startsWith('-')) { run(k); break; }
      }
    }
  }
  for (const text of inner) if (depth < 3) add(shellCommands(text, { powershell, comments }, depth + 1));
  // With no comments known; the words right behind a "#" name no program.
  const bare = (text) => shellCommands(text, { powershell, comments: false }, depth).filter((x) => x.out.length || !/^<?#/.test(x[0]));
  const whole = comments && !depth && s.includes('#') ? bare(raw) : [];
  const told = (cmds) => JSON.stringify(cmds.map((x) => [x, x.out, x.in, x.here]));
  const same = !whole.length || told(whole) === told(all);
  for (const text of asides) add(bare(text));
  if (same) return all;
  Object.defineProperty(whole[0], 'anew', { value: true });
  add(whole);
  return all;
}

/** A program's name: its file name, lowercase, without .exe, .cmd or .bat. */
export const progName = (word) => String(word ?? '').split(/[\\/]/).pop().toLowerCase().replace(/\.(exe|cmd|bat)$/, '');

/** A command's words without leading "X=1" settings, shell keywords and wrappers (sudo, env, timeout 900, nice -n 5, ...). */
function unwrap(words) {
  let i = 0;
  for (let guard = 0; guard < 20 && i < words.length; guard++) {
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
  return words.slice(i);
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
      if (to && !/^[$%~]/.test(to)) {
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
 * A staged diff (`git diff --cached`) → how many secrets it adds, by what the plugin can see without engine/: a file
 * added or changed whose name is a secret, and an added line holding an AIsle key in its minted shape. Weaker than
 * engine/aisle/secrets.mjs, which the overseer runs before it merges (closed there); a count for the secrets rule's
 * state.scan when the project has no scan of its own (cl4a/wishes.md 2). An .npmrc counts by its added lines, not its
 * name: a project's often sets only registry= or engine-strict=, and one line in a token form (NPMRC_TOKEN) is a secret,
 * unless its value is only an environment reference (NPMRC_ENV). A name with a letter outside ASCII in it stands in quotes. Of a file that only
 * moved, and of one that git takes for a binary file (a .pfx, or what .gitattributes calls so), there is its name alone: in the second case
 * an .npmrc counts too, as nobody saw its lines.
 */
export function diffSecretHits(diff) {
  let hits = 0;
  let npmrc = false, counted = '';
  for (const line of String(diff ?? '').split(/\r?\n/)) {
    if (line.startsWith('diff --git ')) { npmrc = false; counted = ''; continue; }
    const hidden = /^Binary files .+ and "?b\/(.+?)"? differ$/.exec(line), file = hidden ?? /^\+\+\+ "?b\/(.+?)"?\s*$/.exec(line) ?? /^(?:rename|copy) to "?(.+?)"?$/.exec(line);
    if (file) {
      const name = file[1].trim();
      npmrc = NPMRC.test(name.split('/').pop());
      if (name !== counted && (!npmrc || hidden) && secretFileKind(name)) { hits++; counted = name; }
      continue;
    }
    if (line.startsWith('+') && !line.startsWith('+++') && (KEY_SHAPE.test(line) || (npmrc && NPMRC_TOKEN.test(line.slice(1)) && !NPMRC_ENV.test(line.slice(1))))) hits++;
  }
  return hits;
}

/**
 * The diff that every scan for secrets reads: the gate's (gate.mjs), the foreman's before it commits, and the acting guard's (acting.mjs, by
 * its copy in acting-shell.mjs). Its names stand in it the same way whatever the owner's settings for git say (other letters before them, or
 * none), and no program shows a file in its own way (`textconv`) or looks into a folder that has a git of its own, whose settings are the
 * worker's.
 */
export const SCAN_DIFF = Object.freeze(['diff', '--no-color', '--no-ext-diff', '--no-textconv', '--find-renames', '--submodule=short', '--ignore-submodules=dirty', '--src-prefix=a/', '--dst-prefix=b/']);
